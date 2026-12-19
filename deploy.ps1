# Deploy Escape From Eric game site to Cloudflare Pages (project: titel-site).
# Publishes files and functions/ to titel-site.pages.dev. Run only when ready.
param([string]$Branch = "main")
$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot
Write-Host "Deploying EfeGameSite -> Cloudflare Pages / titel-site ($Branch)"
cmd /c "npx --yes wrangler pages deploy . --project-name=titel-site --branch=$Branch"
exit $LASTEXITCODE
