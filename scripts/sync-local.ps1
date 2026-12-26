param(
  [string]$DataDir = ""
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path $PSScriptRoot -Parent
Push-Location $RepoRoot
try {
  Write-Host "Running ES3 check and building Asset Deck..." -ForegroundColor Cyan
  npm run check:es3
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  npm run build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  $InstallScript = Join-Path $RepoRoot "installers\windows\install.ps1"
  $DistDir = Join-Path $RepoRoot "dist"
  & $InstallScript -SourceDir $DistDir

  if ($DataDir) {
    $AppLocalDir = Join-Path $env:LOCALAPPDATA "AssetDeck"
    New-Item -ItemType Directory -Force -Path $AppLocalDir | Out-Null
    $PointerPath = Join-Path $AppLocalDir "config.json"
    $payload = @{ dataDir = $DataDir } | ConvertTo-Json
    [System.IO.File]::WriteAllText($PointerPath, $payload, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "Configured storage pointer -> $DataDir" -ForegroundColor Green
  }
} finally {
  Pop-Location
}
