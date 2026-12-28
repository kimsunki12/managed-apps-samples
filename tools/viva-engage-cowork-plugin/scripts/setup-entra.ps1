<#
.SYNOPSIS
  Creates (or updates) the Entra app registration for the Viva Engage MCP server. Idempotent.

.DESCRIPTION
  - App registration (single-tenant by default; -MultiTenant for SaaS)
  - Redirect URI for Teams Developer Portal OAuth (OAuthPluginVault)
  - Exposed API: api://<appId>/access_as_user (v2 tokens)
  - Delegated permissions: Yammer user_impersonation, Graph Community.Read.All/openid/profile/offline_access
  - Service principal + admin consent + client secret

  Requires: Azure CLI (az login as Application Administrator or Cloud Application Administrator).
  Admin consent for these delegated permissions needs Application Administrator / Cloud Application
  Administrator or higher (Global Administrator is not required).

.EXAMPLE
  ./scripts/setup-entra.ps1
  ./scripts/setup-entra.ps1 -DisplayName "Contoso Viva Engage MCP" -KeyVaultName contoso-kv
  # After deploy-azure.ps1: register the consent landing page without creating another secret
  ./scripts/setup-entra.ps1 -ServerUrl https://<app>.<region>.azurecontainerapps.io -SkipSecret
#>
[CmdletBinding()]
param(
    [string]$DisplayName = 'Viva Engage MCP',
    [switch]$MultiTenant,
    [string]$KeyVaultName,
    [string]$KeyVaultSecretName = 'viva-engage-mcp-client-secret',
    [switch]$CopySecretToClipboard,
    [switch]$SkipAdminConsent,
    # MCP server base URL (with or without /mcp). Adds <ServerUrl>/consent-complete as a web redirect URI
    # and uses it as redirect_uri in the printed admin consent URL.
    [string]$ServerUrl,
    # Don't create a new client secret (e.g. when re-running only to add -ServerUrl).
    [switch]$SkipSecret,
    [int]$SecretYears = 1
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$YammerAppId = '00000005-0000-0ff1-ce00-000000000000'
$GraphAppId = '00000003-0000-0000-c000-000000000000'
$RedirectUri = 'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect'
$Fallback = @{
    user_impersonation = '5db81a03-0de0-432b-b31e-71d57c8d2e0b'
    openid             = '37f7f235-527c-4136-accd-4a02d197296e'
    profile            = '14dad69e-099b-42c9-810b-d002981feec1'
    offline_access     = '7427e0e9-2fba-42fe-b0c0-848c9e6a8182'
    'Community.Read.All' = '12ae2e92-14b5-47b2-babb-4e890bbedc0a'
}

function Invoke-Az {
    $out = & az @args
    if ($LASTEXITCODE -ne 0) { throw "az $($args -join ' ') failed (exit $LASTEXITCODE)" }
    return $out
}

function Get-ScopeId([string]$ResourceAppId, [string]$Value) {
    $id = $null
    try {
        $id = az ad sp show --id $ResourceAppId --query "oauth2PermissionScopes[?value=='$Value'].id | [0]" -o tsv 2>$null
    } catch { }
    if (-not $id -and $Fallback.ContainsKey($Value)) { $id = $Fallback[$Value] }
    if (-not $id) { throw "Could not resolve delegated permission '$Value' on $ResourceAppId." }
    return $id.Trim()
}

function Invoke-GraphPatch([string]$Url, $Body) {
    $tmp = New-TemporaryFile
    try {
        $Body | ConvertTo-Json -Depth 10 | Set-Content -Path $tmp -Encoding utf8
        Invoke-Az rest --method PATCH --url $Url --headers 'Content-Type=application/json' --body "@$tmp" | Out-Null
    } finally { Remove-Item $tmp -ErrorAction SilentlyContinue }
}

if (-not (Get-Command az -ErrorAction SilentlyContinue)) { throw 'Azure CLI (az) is required: https://aka.ms/azcli' }
$account = Invoke-Az account show -o json | ConvertFrom-Json
$TenantId = $account.tenantId
Write-Host "Tenant: $TenantId ($($account.user.name))" -ForegroundColor Cyan

$audience = if ($MultiTenant) { 'AzureADMultipleOrgs' } else { 'AzureADMyOrg' }

$ConsentRedirectUri = $null
if ($ServerUrl) {
    $base = ($ServerUrl.Trim() -replace '/+$', '') -replace '/mcp$', ''
    if ($base -notmatch '^https://') { throw '-ServerUrl must be an https:// URL.' }
    $ConsentRedirectUri = "$base/consent-complete"
}
$consentAuthority = if ($MultiTenant) { 'organizations' } else { $TenantId }

function Get-ConsentUrl([string]$ClientId) {
    $url = "https://login.microsoftonline.com/$consentAuthority/adminconsent?client_id=$ClientId"
    if ($ConsentRedirectUri) { $url += "&redirect_uri=$([uri]::EscapeDataString($ConsentRedirectUri))" }
    return $url
}

# 1. App registration (reuse by display name)
$existing = Invoke-Az ad app list --display-name $DisplayName --query '[].{appId:appId,id:id}' -o json | ConvertFrom-Json
if (@($existing).Count -gt 1) { throw "Multiple apps named '$DisplayName' exist. Use a unique -DisplayName." }
if (@($existing).Count -eq 1) {
    $AppId = $existing[0].appId; $ObjectId = $existing[0].id
    Write-Host "Reusing app registration $AppId"
} else {
    $created = Invoke-Az ad app create --display-name $DisplayName --sign-in-audience $audience --web-redirect-uris $RedirectUri -o json | ConvertFrom-Json
    $AppId = $created.appId; $ObjectId = $created.id
    Write-Host "Created app registration $AppId"
}
$appUrl = "https://graph.microsoft.com/v1.0/applications/$ObjectId"
$app = Invoke-Az rest --method GET --url $appUrl -o json | ConvertFrom-Json

# 2. Exposed API scope (keep the existing scope id so re-runs don't break consent)
$scopeId = ($app.api.oauth2PermissionScopes | Where-Object value -eq 'access_as_user' | Select-Object -First 1).id
if (-not $scopeId) { $scopeId = [guid]::NewGuid().ToString() }
$otherScopes = @($app.api.oauth2PermissionScopes | Where-Object value -ne 'access_as_user')
$scope = [ordered]@{
    id                      = $scopeId
    value                   = 'access_as_user'
    type                    = 'User'
    isEnabled               = $true
    adminConsentDisplayName = 'Access Viva Engage MCP as the signed-in user'
    adminConsentDescription = 'Allows Copilot Cowork to call the Viva Engage MCP server on behalf of the signed-in user.'
    userConsentDisplayName  = 'Access Viva Engage on your behalf'
    userConsentDescription  = 'Allows Copilot Cowork to read and act in Viva Engage as you.'
}

$redirects = @($app.web.redirectUris) + $RedirectUri + $ConsentRedirectUri | Where-Object { $_ } | Select-Object -Unique

# 3. Delegated permissions
$resourceAccess = @(
    [ordered]@{
        resourceAppId  = $YammerAppId
        resourceAccess = @(@{ id = (Get-ScopeId $YammerAppId 'user_impersonation'); type = 'Scope' })
    },
    [ordered]@{
        resourceAppId  = $GraphAppId
        resourceAccess = @(
            foreach ($p in 'Community.Read.All', 'openid', 'profile', 'offline_access') { @{ id = (Get-ScopeId $GraphAppId $p); type = 'Scope' } }
        )
    }
)
$otherResources = @($app.requiredResourceAccess | Where-Object { $_.resourceAppId -notin $YammerAppId, $GraphAppId })

# identifierUris must be set before/with the scope; do it in one PATCH.
Invoke-GraphPatch $appUrl ([ordered]@{
    signInAudience         = $audience
    identifierUris         = @("api://$AppId")
    web                    = @{ redirectUris = @($redirects) }
    api                    = [ordered]@{ requestedAccessTokenVersion = 2; oauth2PermissionScopes = @($otherScopes + $scope) }
    requiredResourceAccess = @($otherResources + $resourceAccess)
})
Write-Host 'Configured identifier URI, access_as_user scope, redirect URI and API permissions.'

# 4. Service principal
$sp = az ad sp show --id $AppId --query id -o tsv 2>$null
if (-not $sp) { Invoke-Az ad sp create --id $AppId -o none | Out-Null; Write-Host 'Created service principal.' }

# 5. Admin consent (SP replication may lag; retry)
if (-not $SkipAdminConsent) {
    $ok = $false
    for ($i = 1; $i -le 6 -and -not $ok; $i++) {
        az ad app permission admin-consent --id $AppId 2>$null
        if ($LASTEXITCODE -eq 0) { $ok = $true } else { Start-Sleep -Seconds 10 }
    }
    if ($ok) { Write-Host 'Admin consent granted.' -ForegroundColor Green }
    else { Write-Warning "Admin consent failed. An Application Administrator / Cloud Application Administrator (or higher) can grant it at: $(Get-ConsentUrl $AppId)" }
}

# 6. Client secret (never printed)
if ($SkipSecret) {
    Write-Host 'Skipping client secret creation (-SkipSecret).'
} else {
$secret = Invoke-Az ad app credential reset --id $AppId --append --display-name 'viva-engage-mcp' --years $SecretYears --query password -o tsv
$secretHandled = $false
if ($KeyVaultName) {
    Invoke-Az keyvault secret set --vault-name $KeyVaultName --name $KeyVaultSecretName --value $secret -o none | Out-Null
    Write-Host "Client secret stored in Key Vault '$KeyVaultName' as '$KeyVaultSecretName'." -ForegroundColor Green
    $secretHandled = $true
}
if ($CopySecretToClipboard) {
    Set-Clipboard -Value $secret
    Write-Host 'Client secret copied to the clipboard.' -ForegroundColor Green
    $secretHandled = $true
}
if (-not $secretHandled) {
    $answer = Read-Host 'Copy the new client secret to the clipboard? [Y/n]'
    if ($answer -notmatch '^[nN]') { Set-Clipboard -Value $secret; Write-Host 'Client secret copied to the clipboard.' -ForegroundColor Green }
    else { Write-Warning 'Secret was not stored. Re-run this script to create a new one (old secrets remain valid until expiry).' }
}
$secret = $null
}

$usage = if ($MultiTenant) { 'Any Microsoft 365 organization' } else { 'My organization only' }
$authority = "https://login.microsoftonline.com/$(if ($MultiTenant) { 'common' } else { $TenantId })/oauth2/v2.0"

Write-Host ''
Write-Host '=== Entra app ready ===' -ForegroundColor Cyan
Write-Host "ClientId (ENTRA_CLIENT_ID): $AppId"
Write-Host "TenantId                  : $TenantId"
Write-Host "Admin consent URL         : $(Get-ConsentUrl $AppId)"
if (-not $ConsentRedirectUri) {
    Write-Host '  (After deploy-azure.ps1, re-run with -ServerUrl <MCP base URL> -SkipSecret so the consent URL returns to <server>/consent-complete.)' -ForegroundColor Yellow
}
Write-Host ''
Write-Host '=== Teams Developer Portal > Tools > OAuth client registration ===' -ForegroundColor Cyan
Write-Host "Base URL                  : $(if ($ConsentRedirectUri) { $ConsentRedirectUri -replace '/consent-complete$', '' } else { 'https://<your MCP host>  (from deploy-azure.ps1 output, without /mcp)' })"
Write-Host "Restrict usage by org     : $usage"
Write-Host "Client ID                 : $AppId"
Write-Host 'Client secret             : (the secret stored above)'
Write-Host "Authorization endpoint    : $authority/authorize"
Write-Host "Token endpoint            : $authority/token"
Write-Host "Refresh endpoint          : $authority/token"
Write-Host "Scope                     : api://$AppId/access_as_user,offline_access"
Write-Host ''
Write-Host '=== Next ===' -ForegroundColor Cyan
Write-Host "./scripts/deploy-azure.ps1 -ResourceGroup rg-viva-engage-mcp -Location koreacentral -ClientId $AppId -TenantId $TenantId$(if ($MultiTenant) { ' -AllowAnyTenant' })"
