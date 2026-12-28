# 토큰을 받아 git 명령에 붙인다.
#
# 이 저장소는 GitHub 가 아니라 Power Platform 환경 API 라
# 매번 Authorization 헤더가 필요하다. 토큰은 저장하지 않는다.

$ErrorActionPreference = "Stop"

function Get-RepoToken {
    $t = az account get-access-token --resource "https://service.powerapps.com/" --query accessToken -o tsv 2>$null
    if (-not $t -or $t.Length -lt 100) {
        Write-Host "az 로그인이 풀렸습니다. 아래를 먼저 실행하세요." -ForegroundColor Yellow
        Write-Host "    az login" -ForegroundColor Cyan
        exit 1
    }
    return $t
}

function Invoke-RepoGit {
    # -A 같은 인자를 PowerShell 이 파라미터로 오해하지 않도록 배열로 받는다
    param([string[]]$GitArgs)
    $tok = Get-RepoToken
    Push-Location (Join-Path $PSScriptRoot "src")
    try {
        & git -c http.extraHeader="Authorization: Bearer $tok" @GitArgs
    }
    finally { Pop-Location }
}
