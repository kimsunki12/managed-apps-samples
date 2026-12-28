<#
.SYNOPSIS
  Fabrikam 현장경품 솔루션 — 타 테넌트(Contoso / CDX) 에이전트·스킬·워크플로 5개 무클릭 일괄 이관 스크립트
.DESCRIPTION
  사전 준비:
    1) 대상 SharePoint 사이트에서 F12 콘솔로 create_fabrikam_lists.js, seed_fabrikam_master.js 실행 완료
    2) npx ms auth login --device-code 로 대상 테넌트 로그인 완료
    3) npx ms app init 및 SharePoint 연결 1개 생성 완료
#>
param(
  [Parameter(Mandatory=$true)][string]$TenantId,
  [Parameter(Mandatory=$true)][string]$EnvironmentId,      # 예: Default-<TENANT_ID_CDX>
  [Parameter(Mandatory=$true)][string]$DataverseUrl,       # 예: https://contoso-org1.crm.dynamics.com
  [Parameter(Mandatory=$true)][string]$SharePointSiteUrl,  # 예: https://contosocdx.sharepoint.com/sites/Contoso_Demo
  [Parameter(Mandatory=$true)][string]$SpConnectionId,     # 예: <ID_083>
  [Parameter(Mandatory=$true)][string]$EventsListId,
  [Parameter(Mandatory=$true)][string]$EventSitesListId,
  [Parameter(Mandatory=$true)][string]$ActivityLogListId,
  [Parameter(Mandatory=$true)][string]$IntakeMailsListId
)

$ErrorActionPreference = "Stop"
$ExportDir = $PSScriptRoot
$WorkflowsDir = Join-Path (Split-Path $ExportDir -Parent) "workflows"

# 1. MSAL 캐시(DPAPI)에서 대상 테넌트 Refresh Token 추출
Add-Type -AssemblyName System.Security
$cachePath = "$env:USERPROFILE\.ms-cli\cache\auth\msal_cache.json"
$bytes = [System.IO.File]::ReadAllBytes($cachePath)
$msal = [System.Text.Encoding]::UTF8.GetString(
  [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
) | ConvertFrom-Json
$rt = ($msal.RefreshToken.PSObject.Properties | Where-Object { $_.Value.home_account_id -like "*$TenantId*" } | Select-Object -First 1).Value.secret
if (-not $rt) { throw "MSAL 캐시에서 테넌트($TenantId) 토큰을 찾을 수 없습니다. 먼저 npx ms auth login --device-code 를 실행하세요." }

function Get-Token($scope) {
  (Invoke-RestMethod -Method Post -Uri "https://login.microsoftonline.com/$TenantId/oauth2/v2.0/token" -Body @{
    client_id = "<TENANT_ID_1>"
    grant_type = "refresh_token"
    refresh_token = $rt
    scope = "$scope offline_access"
  }).access_token
}

$tokPp     = Get-Token "https://api.powerplatform.com/.default"
$tokApihub = Get-Token "https://apihub.azure.com/.default"
$tokPa     = Get-Token "https://service.powerapps.com/.default"
$tokDv     = Get-Token "$DataverseUrl/.default"

$headersPp     = @{ Authorization = "Bearer $tokPp"; "Content-Type" = "application/json" }
$headersApihub = @{ Authorization = "Bearer $tokApihub"; "Content-Type" = "application/json" }
$headersPa     = @{ Authorization = "Bearer $tokPa"; "Content-Type" = "application/json" }
$headersDv     = @{ Authorization = "Bearer $tokDv"; "Content-Type" = "application/json; charset=utf-8"; "OData-MaxVersion" = "4.0"; "OData-Version" = "4.0" }

# 환경 호스트 계산 (예: <ENV_ID>.environment.api.powerplatform.com)
$cleanEnv = $EnvironmentId.Replace("-", "").ToLower()
$envHost = "$($cleanEnv.Substring(0, $cleanEnv.Length - 2)).$($cleanEnv.Substring($cleanEnv.Length - 2)).environment.api.powerplatform.com"

# 2. 커넥터 3종 생성 및 First-Party OBO 무브라우저 자동 인증
$connsToCreate = @(
  @{ api = "shared_agentnode";          connId = "<ID_091>";                     display = "Copilot Studio Agent" },
  @{ api = "shared_wordonlinebusiness"; connId = "shared-wordonlinebus-<CONNECTION_ID_1>"; display = "Word Online (Business)" },
  @{ api = "shared_workiqsharepoint";   connId = "<ID_082>";                     display = "SharePoint MCP" }
)
foreach ($item in $connsToCreate) {
  $putBody = @{
    properties = @{
      displayName = $item.display
      connectionParameters = @{}
      environment = @{ name = $EnvironmentId }
      consentInfo = @{ redirectUrl = "https://www.microsoft.com/" }
    }
  } | ConvertTo-Json -Depth 5
  $putRes = Invoke-RestMethod -Method Put -Uri "https://$envHost/connectivity/connectors/$($item.api)/connections/$($item.connId)?api-version=1&`$expand=ConsentLink" -Headers $headersPp -Body $putBody
  $fpUri = $putRes.properties.consentInfo.firstPartyLoginUri
  if ($fpUri) {
    Invoke-RestMethod -Method Post -Uri $fpUri -Headers $headersApihub -Body (@{ accessToken = $tokApihub } | ConvertTo-Json) | Out-Null
    Write-Host "[OK] 커넥터 자동 인증 완료: $($item.api)"
  }
}

# 3. 런타임 URL 확인 후 Word 양식(guide_template.docx) 업로드 및 사이트/드라이브 ID 조회
$connList = Invoke-RestMethod -Uri "https://api.powerapps.com/providers/Microsoft.PowerApps/connections?api-version=2016-11-01&`$filter=environment eq '$EnvironmentId'" -Headers $headersPa
$spConnObj = $connList.value | Where-Object { $_.name -eq $SpConnectionId } | Select-Object -First 1
$runtimeBase = $spConnObj.properties.testLinks[0].requestUri -replace "/apis/sharepointonline/connections/.*$", ""
$spRuntime   = "$runtimeBase/apis/sharepointonline/connections/$SpConnectionId"
$wordRuntime = "$runtimeBase/apis/wordonlinebusiness/connections/shared-wordonlinebus-<CONNECTION_ID_1>"

$dataset = [uri]::EscapeDataString([uri]::EscapeDataString($SharePointSiteUrl))
$docxBytes = [System.IO.File]::ReadAllBytes((Join-Path $WorkflowsDir "업무가이드_양식.docx"))
Invoke-RestMethod -Method Post -Uri "$spRuntime/datasets/$dataset/files?folderPath=/GuideImages/template&name=guide_template.docx" -Headers @{ Authorization = "Bearer $tokApihub"; "Content-Type" = "application/octet-stream" } -Body $docxBytes | Out-Null
Write-Host "[OK] /GuideImages/template/guide_template.docx 업로드 완료"

$siteUri = [uri]$SharePointSiteUrl
$spHost = $siteUri.Host
$spPath = $siteUri.AbsolutePath.TrimStart("/")
$siteName = ($spPath -split "/")[-1]

$sources = Invoke-RestMethod -Uri "$wordRuntime/codeless/v1.0/sources" -Headers $headersApihub
$targetSource = ($sources.value | Where-Object { ($_.PSObject.Properties.Value -join " ") -like "*$siteName*" } | Select-Object -First 1).id
$drives = Invoke-RestMethod -Uri "$wordRuntime/codeless/v1.0/drives?source=$([uri]::EscapeDataString($targetSource))" -Headers $headersApihub
$targetDrive = ($drives.value | Where-Object { $_.name -eq "GuideImages" } | Select-Object -First 1).id
Write-Host "[OK] Word Online 대상 Source=$targetSource / Drive=$targetDrive"

# 4. Dataverse 연결 참조(Connection References) 생성 및 바인딩
$connRefs = @(
  @{ logical = "new_sharedsharepointonline_1b473664"; api = "/providers/Microsoft.PowerApps/apis/shared_sharepointonline"; connId = $SpConnectionId; name = "SharePoint" },
  @{ logical = "cr75a_fabrikam_9t8aWJ.cr.shared_sharepointonline.<CONNECTION_ID_2>"; api = "/providers/Microsoft.PowerApps/apis/shared_sharepointonline"; connId = $SpConnectionId; name = "SharePoint" },
  @{ logical = "new_sharedagentnode_2f65beea"; api = "/providers/Microsoft.PowerApps/apis/shared_agentnode"; connId = "<ID_091>"; name = "Copilot Studio Agent" },
  @{ logical = "new_sharedwordonlinebusiness_2f817dde"; api = "/providers/Microsoft.PowerApps/apis/shared_wordonlinebusiness"; connId = "shared-wordonlinebus-<CONNECTION_ID_1>"; name = "Word Online (Business)" },
  @{ logical = "cr75a_fabrikam_9t8aWJ.cr.shared_workiqsharepoint.<ID_082>"; api = "/providers/Microsoft.PowerApps/apis/shared_workiqsharepoint"; connId = "<ID_082>"; name = "SharePoint MCP" }
)
foreach ($cr in $connRefs) {
  $existing = Invoke-RestMethod -Uri "$DataverseUrl/api/data/v9.2/connectionreferences?`$filter=connectionreferencelogicalname eq '$($cr.logical)'" -Headers $headersDv
  $body = [System.Text.Encoding]::UTF8.GetBytes((@{
    connectionreferencelogicalname = $cr.logical
    connectionreferencedisplayname = $cr.name
    connectorid = $cr.api
    connectionid = $cr.connId
  } | ConvertTo-Json))
  if ($existing.value.Count -eq 0) {
    Invoke-RestMethod -Method Post -Uri "$DataverseUrl/api/data/v9.2/connectionreferences" -Headers $headersDv -Body $body | Out-Null
  } else {
    Invoke-RestMethod -Method Patch -Uri "$DataverseUrl/api/data/v9.2/connectionreferences($($existing.value[0].connectionreferenceid))" -Headers $headersDv -Body $body | Out-Null
  }
}
Write-Host "[OK] Dataverse Connection References 5종 바인딩 완료"

# 5. 에이전트(Bot) + 스킬 3종 + 파일 9종 + 도구 2종 생성 및 게시
$botSrc = Get-Content (Join-Path $ExportDir "bot.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$botId = $botSrc.botid
$botCreate = [System.Text.Encoding]::UTF8.GetBytes((@{
  botid = $botId
  name = $botSrc.name
  schemaname = $botSrc.schemaname
  language = $botSrc.language
  runtimeprovider = $botSrc.runtimeprovider
  authenticationmode = $botSrc.authenticationmode
  authenticationtrigger = $botSrc.authenticationtrigger
  accesscontrolpolicy = $botSrc.accesscontrolpolicy
  configuration = $botSrc.configuration
  synchronizationstatus = $botSrc.synchronizationstatus
} | ConvertTo-Json -Depth 10))
try { Invoke-RestMethod -Method Post -Uri "$DataverseUrl/api/data/v9.2/bots" -Headers $headersDv -Body $botCreate | Out-Null } catch {}

# 자동 생성된 기본 템플릿 토픽 정리
$autoComps = Invoke-RestMethod -Uri "$DataverseUrl/api/data/v9.2/botcomponents?`$filter=_parentbotid_value eq $botId&`$select=botcomponentid,schemaname" -Headers $headersDv
foreach ($ac in $autoComps.value) {
  if ($ac.schemaname -notlike "cr75a_fabrikam_9t8aWJ.skill.*" -and $ac.schemaname -notlike "cr75a_fabrikam_9t8aWJ.action.*" -and $ac.schemaname -notlike "cr75a_fabrikam_9t8aWJ.gpt.*") {
    try { Invoke-RestMethod -Method Delete -Uri "$DataverseUrl/api/data/v9.2/botcomponents($($ac.botcomponentid))" -Headers $headersDv | Out-Null } catch {}
  }
}

$comps = (Get-Content (Join-Path $ExportDir "botcomponents.json") -Raw -Encoding UTF8 | ConvertFrom-Json).value
foreach ($c in ($comps | Sort-Object { if ($null -eq $_._parentbotcomponentid_value) { 0 } else { 1 } })) {
  $data = $c.data
  if ($data) {
    $data = $data.Replace("contoso.sharepoint.com", $spHost).Replace("teams/Contoso_Demo", $spPath)
  }
  $rec = @{
    botcomponentid = $c.botcomponentid
    name = $c.name
    componenttype = $c.componenttype
    schemaname = $c.schemaname
    "parentbotid@odata.bind" = "/bots($botId)"
  }
  if ($data) { $rec["data"] = $data }
  if ($c.description) { $rec["description"] = $c.description }
  if ($c.category) { $rec["category"] = $c.category }
  if ($c._parentbotcomponentid_value) { $rec["parentbotcomponentid@odata.bind"] = "/botcomponents($($c._parentbotcomponentid_value))" }
  $body = [System.Text.Encoding]::UTF8.GetBytes(($rec | ConvertTo-Json -Depth 10))
  try { Invoke-RestMethod -Method Post -Uri "$DataverseUrl/api/data/v9.2/botcomponents" -Headers $headersDv -Body $body | Out-Null }
  catch { Invoke-RestMethod -Method Patch -Uri "$DataverseUrl/api/data/v9.2/botcomponents($($c.botcomponentid))" -Headers $headersDv -Body $body | Out-Null }
}

# 스킬 파일 9종 업로드 후 에이전트 게시
$agentRoot = Join-Path (Split-Path $ExportDir -Parent) "agent"
$skillMap = @{
  "<ID_084>" = "fabrikam-allocation"
  "<ID_085>" = "fabrikam-cos-register"
  "<ID_086>" = "fabrikam-mail-intake"
}
foreach ($c in ($comps | Where-Object { $_.componenttype -eq 14 })) {
  $folder = $skillMap[$c._parentbotcomponentid_value]
  $localFile = Join-Path $agentRoot "skills\$folder\$($c.name -replace '/', '\')"
  if (Test-Path $localFile) {
    $fBytes = [System.IO.File]::ReadAllBytes($localFile)
    $leaf = Split-Path $localFile -Leaf
    Invoke-RestMethod -Method Patch -Uri "$DataverseUrl/api/data/v9.2/botcomponents($($c.botcomponentid))/filedata" -Headers @{
      Authorization = "Bearer $tokDv"; "Content-Type" = "application/octet-stream"; "x-ms-file-name" = $leaf
    } -Body $fBytes | Out-Null
  }
}
Invoke-RestMethod -Method Post -Uri "$DataverseUrl/api/data/v9.2/bots($botId)/Microsoft.Dynamics.CRM.PvaPublish" -Headers $headersDv -Body "{}" | Out-Null
Write-Host "[OK] Fabrikam 경품 이벤트 에이전트 생성 및 게시 완료"

# 6. 워크플로 5종 생성 및 활성화
$wfs = (Get-Content (Join-Path $ExportDir "workflows.json") -Raw -Encoding UTF8 | ConvertFrom-Json).value
$orderedWfs = @($wfs | Where-Object { $_.name -eq "COS_판촉이벤트_등록" }) + @($wfs | Where-Object { $_.name -ne "COS_판촉이벤트_등록" })
foreach ($w in $orderedWfs) {
  $cd = $w.clientdata
  $cd = $cd.Replace("https://contoso.sharepoint.com/teams/Contoso_Demo", $SharePointSiteUrl)
  $cd = $cd.Replace("<ID_087>", $EventsListId)
  $cd = $cd.Replace("<ID_088>", $EventSitesListId)
  $cd = $cd.Replace("<ID_089>", $ActivityLogListId)
  $cd = $cd.Replace("<ID_090>", $IntakeMailsListId)
  $cd = $cd.Replace("shared-sharepointonl-<CONNECTION_ID_2>", $SpConnectionId)
  $cd = $cd.Replace("groups/<ID_028>", $targetSource)
  $cd = $cd.Replace("b!pZDx6Fsdw0OLXkpKTpRHhthBX1nkmDFKn2KhU56mAZo3wgtLwBqjTrOq6VKgXReU", $targetDrive)

  $rec = @{
    workflowid = $w.workflowid
    name = $w.name
    category = $w.category
    type = $w.type
    primaryentity = $w.primaryentity
    clientdata = $cd
  }
  if ($null -ne $w.modernflowtype) { $rec["modernflowtype"] = $w.modernflowtype }
  $body = [System.Text.Encoding]::UTF8.GetBytes(($rec | ConvertTo-Json -Depth 10))
  try { Invoke-RestMethod -Method Post -Uri "$DataverseUrl/api/data/v9.2/workflows" -Headers $headersDv -Body $body | Out-Null }
  catch { Invoke-RestMethod -Method Patch -Uri "$DataverseUrl/api/data/v9.2/workflows($($w.workflowid))" -Headers $headersDv -Body $body | Out-Null }

  $actBody = [System.Text.Encoding]::UTF8.GetBytes((@{ statecode = 1; statuscode = 2 } | ConvertTo-Json))
  Invoke-RestMethod -Method Patch -Uri "$DataverseUrl/api/data/v9.2/workflows($($w.workflowid))" -Headers $headersDv -Body $actBody | Out-Null
  Write-Host "[OK] 워크플로 생성 및 게시됨: $($w.name)"
}
Write-Host "=== 전체 이관 및 활성화 완료! ==="
