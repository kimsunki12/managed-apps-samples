# 고친 것을 올리고 배포까지 한다.
#
#   .\push.ps1 "코멘트 탭에 날짜 열 추가"
#   .\push.ps1 "..." -Force     # 원격의 Sync model 커밋을 덮어쓸 때
#
# Copilot Studio designer 로는 게시하지 말 것. designer 가 코드를 되돌린다.

param(
    [Parameter(Mandatory = $true)][string]$Message,
    [switch]$Force
)

. (Join-Path $PSScriptRoot "_git.ps1")

Write-Host "검사부터 합니다..." -ForegroundColor Cyan
Push-Location (Join-Path $PSScriptRoot "src")
try {
    npm run typecheck
    if ($LASTEXITCODE -ne 0) { Write-Host "타입 오류 — 올리지 않습니다." -ForegroundColor Red; exit 1 }

    # ⚠ 파이프(| Select-Object)를 걸면 $LASTEXITCODE 가 파이프 끝 명령의 것이 되어
    #   빌드가 깨져도 0 으로 보인다. 출력을 변수에 받아 마지막 줄만 보여 준다.
    $buildLog = npm run build 2>&1
    $buildRc = $LASTEXITCODE
    $buildLog | Select-Object -Last 3
    if ($buildRc -ne 0) { Write-Host "빌드 실패 — 올리지 않습니다." -ForegroundColor Red; exit 1 }
}
finally { Pop-Location }

Invoke-RepoGit @("add", "-A")
Invoke-RepoGit @("commit", "-m", $Message)
if ($LASTEXITCODE -ne 0) { Write-Host "커밋할 것이 없거나 커밋에 실패했습니다." -ForegroundColor Yellow }

Invoke-RepoGit @("push")
if ($LASTEXITCODE -ne 0) {
    # 대개 designer 가 "Sync model" 커밋을 원격에 밀어 넣어 갈라진 것이다.
    # 그 커밋은 우리 작업을 통째로 되돌리므로 살릴 것이 없다 — 확인 후 덮어쓴다.
    Write-Host ""
    Write-Host "push 가 거절됐습니다. 원격에 내가 모르는 커밋이 있습니다." -ForegroundColor Yellow
    Write-Host "designer 로 앱을 연 적이 있으면 'Sync model' 자동 커밋일 가능성이 큽니다." -ForegroundColor Yellow
    Write-Host ""
    Write-Host "확인: 아래를 받아 무엇이 바뀌었는지 먼저 보세요." -ForegroundColor DarkGray
    Write-Host "  git clone <cloneUrl> `$env:TEMP\stuiq-probe; cd `$env:TEMP\stuiq-probe; git log --oneline -5" -ForegroundColor DarkGray
    Write-Host ""
    Write-Host "덮어써도 되면:  .\push.ps1 `"$Message`" -Force" -ForegroundColor DarkGray
    if (-not $Force) { exit 1 }

    Write-Host ""
    Write-Host "원격을 덮어씁니다..." -ForegroundColor Yellow
    Invoke-RepoGit @("push", "--force", "origin", "main")
    if ($LASTEXITCODE -ne 0) { Write-Host "강제 push 실패." -ForegroundColor Red; exit 1 }
}

# git push 는 소스만 올린다. 화면에 반영하려면 배포를 따로 해야 한다.
# Copilot Studio designer 의 「게시」는 쓰지 말 것 — designer 로 앱을 열면
# "Sync model" 커밋이 원격을 덮어써 작업이 통째로 되돌아간다
# (8/24 · 8/26 · 9/10 세 번. 9/10 에는 데모 모드 2,831 줄이 지워졌다).
Write-Host ""
Write-Host "배포합니다..." -ForegroundColor Cyan
Push-Location (Join-Path $PSScriptRoot "src")
try {
    # ⚠ 명령 이름은 `ms` 다 (@microsoft/managed-apps-cli 의 bin).
    # `pa` 로 적으면 npm 공개 저장소의 관계없는 pa 패키지가 깔려서 돌아가고,
    # 종료 코드가 0 이라 「배포했다」고 잘못 나온다 (2026-09-09 실측).
    #
    # ⚠ 하위 명령은 `deploy` 다. 예전 `push` 는 ms v0.20.0 에서 없어졌다
    #   ("Unknown command 'push' under 'ms app'", 2026-09-13 실측).
    #   repoType 이 native 라 **원격에 올라간 커밋**을 배포한다 — 위 git push 가
    #   먼저 성공해야 한다.
    npx --no-install ms app deploy --non-interactive
    if ($LASTEXITCODE -ne 0) {
        Write-Host "배포 실패 — 소스는 올라갔습니다. src 에서 'npx --no-install ms app deploy' 를 다시 실행하세요." -ForegroundColor Red
        exit 1
    }
}
finally { Pop-Location }

Write-Host ""
Write-Host "올리고 배포까지 마쳤습니다." -ForegroundColor Green
Write-Host "https://play.preview.managedapps.cloud.microsoft/apps/<APP_ID>" -ForegroundColor DarkGray
Write-Host "데모 화면은 주소 끝에 ?demo=1 을 붙이세요." -ForegroundColor DarkGray
