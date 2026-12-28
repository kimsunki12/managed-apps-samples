@echo off
rem Consumption Central App - static build launcher (needs Node.js). Opens http://localhost:4173/
cd /d "%~dp0"
if not exist dist\index.html (
  echo dist\ not found. Run "npm install" and "npm run build" first.
  pause
  exit /b 1
)
node serve-dist.mjs
