# 최신 소스를 받는다. Copilot Studio 대화로 고친 것도 여기로 내려온다.
. (Join-Path $PSScriptRoot "_git.ps1")
Invoke-RepoGit @("pull", "--rebase")
