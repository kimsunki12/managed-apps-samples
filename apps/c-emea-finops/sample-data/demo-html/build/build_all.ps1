# Build both demo HTMLs (All-Org view + entity manager view) into the demo_v4 folder.
param([string]$Entity = 'ENT01')
$ErrorActionPreference = 'Stop'
$m = Split-Path $PSScriptRoot -Parent
$env:VITE_FINOPS_TODAY = '2026-11-23'
$env:VITE_FINOPS_SP_SITE = 'https://contoso-demo.sharepoint.com/sites/consumption-demo'
foreach ($v in @(@{ view = 'allorg'; out = 'Consumption_Central_Demo_AllOrg_View.html' }, @{ view = 'entity'; out = 'Consumption_Central_Demo_Entity_View.html' })) {
  $env:VITE_DEMO_VIEW = $v.view; $env:VITE_DEMO_ENTITY = $Entity
  Push-Location $PSScriptRoot; node node_modules\vite\bin\vite.js build --config vite.config.ts --logLevel error; $code = $LASTEXITCODE; Pop-Location
  if ($code) { throw "vite build failed ($($v.view))" }
  Push-Location $m; node build\inline.mjs build\dist $v.out; Pop-Location
}
