param(
  [switch]$RemoveData
)

$ErrorActionPreference = "Stop"

$BundleId = "dev.assetdeck.panel"
$CepDir = Join-Path $env:APPDATA "Adobe\CEP\extensions"
$TargetDir = Join-Path $CepDir $BundleId

if (Test-Path $TargetDir) {
  Remove-Item -Recurse -Force $TargetDir
  Write-Host "Removed extension: $TargetDir" -ForegroundColor Green
} else {
  Write-Host "Asset Deck is not installed in $CepDir."
}

if ($RemoveData) {
  $AppDataDir = Join-Path $env:LOCALAPPDATA "AssetDeck"
  if (Test-Path $AppDataDir) {
    Remove-Item -Recurse -Force $AppDataDir
    Write-Host "Removed local settings pointer: $AppDataDir"
  }
}

Write-Host "Restart Adobe Premiere Pro to complete removal."
