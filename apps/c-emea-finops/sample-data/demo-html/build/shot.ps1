# Headless Edge screenshot of a demo page: shot.ps1 <html file> <hash/query suffix> <png> [width] [height]
param([string]$File, [string]$Suffix, [string]$Out, [int]$Width = 1440, [int]$Height = 1400)
$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$url = 'file:///' + ((Resolve-Path $File).Path -replace '\\', '/') + $Suffix
$prof = Join-Path $env:TEMP ("edge-shot-" + [guid]::NewGuid())
& $edge --headless=new --disable-gpu --hide-scrollbars --no-first-run --user-data-dir="$prof" --window-size="$Width,$Height" --virtual-time-budget=9000 --screenshot="$Out" $url 2>$null | Out-Null
Remove-Item $prof -Recurse -Force -ErrorAction SilentlyContinue
if (Test-Path $Out) { "saved $Out" } else { "FAILED $Out" }
