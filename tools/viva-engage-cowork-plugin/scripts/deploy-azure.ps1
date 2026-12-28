<#
.SYNOPSIS
  Builds the MCP server image in ACR and deploys it to Azure Container Apps (infra/main.bicep). Idempotent.

.DESCRIPTION
  1. Resource group
  2. Azure Container Registry (created if missing) + cloud build of ./server (az acr build, no local Docker)
  3. User-assigned managed identity with AcrPull (avoids the first-deploy chicken-and-egg)
  4. Bicep deployment (Log Analytics, Container Apps environment, container app)
  5. Prints MCP_SERVER_URL and verifies /healthz

  Re-run with a new -ImageTag to update the server. Customers need no action for server-only updates.

.EXAMPLE
  ./scripts/deploy-azure.ps1 -ResourceGroup rg-viva-engage-mcp -Location koreacentral -ClientId <appId> -TenantId <tenantId>
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ResourceGroup,
    [string]$Location = 'koreacentral',
    [Parameter(Mandatory)][string]$ClientId,
    [Parameter(Mandatory)][string]$TenantId,
    [securestring]$ClientSecret,
    [string]$KeyVaultName,
    [string]$KeyVaultSecretName = 'viva-engage-mcp-client-secret',
    [string]$AcrName,
    [string]$ContainerAppName = 'viva-engage-mcp',
    [string]$ImageTag = (Get-Date -Format 'yyyyMMddHHmmss'),
    [switch]$EnableWriteTools,
    [switch]$AllowAnyTenant
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repoRoot = Split-Path -Parent $PSScriptRoot

function Invoke-Az {
    $out = & az @args
    if ($LASTEXITCODE -ne 0) { throw "az $($args[0..([Math]::Min(2, $args.Count - 1))] -join ' ') failed (exit $LASTEXITCODE)" }
    return $out
}

if (-not (Get-Command az -ErrorAction SilentlyContinue)) { throw 'Azure CLI (az) is required: https://aka.ms/azcli' }
$account = Invoke-Az account show -o json | ConvertFrom-Json
Write-Host "Subscription: $($account.name) ($($account.id))" -ForegroundColor Cyan

# Secret: Key Vault > parameter > prompt
if ($KeyVaultName) {
    $plain = Invoke-Az keyvault secret show --vault-name $KeyVaultName --name $KeyVaultSecretName --query value -o tsv
} else {
    if (-not $ClientSecret) { $ClientSecret = Read-Host 'Entra client secret' -AsSecureString }
    $plain = [System.Net.NetworkCredential]::new('', $ClientSecret).Password
}
if (-not $plain) { throw 'Client secret is empty.' }

# 1. Resource group
Invoke-Az group create -n $ResourceGroup -l $Location -o none | Out-Null

# 2. ACR + image build
if (-not $AcrName) {
    $AcrName = az acr list -g $ResourceGroup --query '[0].name' -o tsv 2>$null
    if (-not $AcrName) {
        $rgId = Invoke-Az group show -n $ResourceGroup --query id -o tsv
        $hash = [System.Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($rgId.ToLowerInvariant()))
        $suffix = ([Convert]::ToHexString($hash)).Substring(0, 8).ToLowerInvariant()
        $AcrName = "vivaengagemcp$suffix"
    }
}
$acrId = az acr show -n $AcrName --query id -o tsv 2>$null
if (-not $acrId) {
    Write-Host "Creating ACR $AcrName"
    $acrId = Invoke-Az acr create -n $AcrName -g $ResourceGroup -l $Location --sku Basic --admin-enabled false --query id -o tsv
}
$acrServer = Invoke-Az acr show -n $AcrName --query loginServer -o tsv
$image = "$acrServer/viva-engage-mcp:$ImageTag"
Write-Host "Building $image in ACR (this takes a few minutes)..."
Invoke-Az acr build -r $AcrName -t "viva-engage-mcp:$ImageTag" (Join-Path $repoRoot 'server') --no-logs -o none | Out-Null

# 3. Pull identity
$identityName = "$ContainerAppName-acrpull"
$identity = Invoke-Az identity create -n $identityName -g $ResourceGroup -l $Location -o json | ConvertFrom-Json
$hasRole = Invoke-Az role assignment list --assignee $identity.principalId --scope $acrId --role AcrPull --query 'length(@)' -o tsv
if ([int]$hasRole -eq 0) {
    for ($i = 1; $i -le 6; $i++) {
        az role assignment create --assignee-object-id $identity.principalId --assignee-principal-type ServicePrincipal --role AcrPull --scope $acrId -o none 2>$null
        if ($LASTEXITCODE -eq 0) { break }
        if ($i -eq 6) { throw 'Failed to assign AcrPull (need Owner or User Access Administrator on the resource group).' }
        Start-Sleep -Seconds 10
    }
    Write-Host 'Granted AcrPull; waiting for RBAC propagation...'
    Start-Sleep -Seconds 30
}

# 4. Deploy
$allowed = if ($AllowAnyTenant) { '' } else { $TenantId }
$params = [ordered]@{
    '$schema'      = 'https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#'
    contentVersion = '1.0.0.0'
    parameters     = [ordered]@{
        name              = @{ value = $ContainerAppName }
        location          = @{ value = $Location }
        image             = @{ value = $image }
        acrServer         = @{ value = $acrServer }
        acrPullIdentityId = @{ value = $identity.id }
        entraClientId     = @{ value = $ClientId }
        entraClientSecret = @{ value = $plain }
        allowedTenantIds  = @{ value = $allowed }
        enableWriteTools  = @{ value = [bool]$EnableWriteTools }
    }
}
$tmp = Join-Path ([IO.Path]::GetTempPath()) "viva-engage-params-$([guid]::NewGuid()).json"
try {
    $params | ConvertTo-Json -Depth 5 | Set-Content -Path $tmp -Encoding utf8
    Write-Host 'Deploying infra/main.bicep...'
    $outputs = Invoke-Az deployment group create -g $ResourceGroup -n "viva-engage-mcp-$ImageTag" `
        -f (Join-Path $repoRoot 'infra/main.bicep') -p "@$tmp" --query properties.outputs -o json | ConvertFrom-Json
} finally {
    Remove-Item $tmp -ErrorAction SilentlyContinue
    $plain = $null
}

$mcpUrl = $outputs.mcpServerUrl.value
$baseUrl = $mcpUrl -replace '/mcp$', ''

# 5. Health check
$healthy = $false
for ($i = 1; $i -le 12 -and -not $healthy; $i++) {
    try { $r = Invoke-RestMethod "$baseUrl/healthz" -TimeoutSec 10; $healthy = $true } catch { Start-Sleep -Seconds 10 }
}

Write-Host ''
Write-Host '=== Deployed ===' -ForegroundColor Cyan
Write-Host "MCP_SERVER_URL : $mcpUrl"
Write-Host "Base URL (Teams Developer Portal OAuth registration): $baseUrl"
Write-Host "Write tools    : $([bool]$EnableWriteTools)"
Write-Host "Allowed tenants: $(if ($allowed) { $allowed } else { 'any' })"
if ($healthy) { Write-Host "Health         : OK ($(($r | ConvertTo-Json -Compress)))" -ForegroundColor Green }
else { Write-Warning "Health check did not succeed yet. Try: curl $baseUrl/healthz" }
Write-Host ''
Write-Host '=== Next ===' -ForegroundColor Cyan
Write-Host "0. ./scripts/setup-entra.ps1 -ServerUrl $baseUrl -SkipSecret   (registers $baseUrl/consent-complete for the admin consent URL)"
Write-Host '1. Teams Developer Portal > Tools > OAuth client registration (values printed by setup-entra.ps1) -> copy the registration ID'
Write-Host "2. npm run build:plugin -- --mcp-url $mcpUrl --reference-id <registration ID>"
