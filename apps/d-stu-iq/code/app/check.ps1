# 타입 · 빌드 · lint 를 한 번에 검사한다.
Push-Location (Join-Path $PSScriptRoot "src")
try {
    Write-Host "[1/3] 타입" -ForegroundColor Cyan
    npm run typecheck
    if ($LASTEXITCODE -ne 0) { exit 1 }

    Write-Host "[2/3] 빌드" -ForegroundColor Cyan
    npm run build 2>&1 | Select-Object -Last 2
    if ($LASTEXITCODE -ne 0) { exit 1 }

    Write-Host "[3/3] lint" -ForegroundColor Cyan
    npm run lint

    Write-Host ""
    Write-Host "이상 없습니다." -ForegroundColor Green
}
finally { Pop-Location }
