param(
  [string]$SourceDir = ""
)

$ErrorActionPreference = "Stop"

$BundleId = "dev.assetdeck.panel"
$LegacyId = "local.assetdeck"
$CepDir = Join-Path $env:APPDATA "Adobe\CEP\extensions"
$TargetDir = Join-Path $CepDir $BundleId
$LegacyDir = Join-Path $CepDir $LegacyId

if (-not $SourceDir) {
  $LocalExt = Join-Path $PSScriptRoot "extension"
  $RepoDist = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) "dist"
  if (Test-Path (Join-Path $LocalExt "CSXS\manifest.xml")) {
    $SourceDir = $LocalExt
  } elseif (Test-Path (Join-Path $RepoDist "CSXS\manifest.xml")) {
    $SourceDir = $RepoDist
  } else {
    Write-Error "Could not locate built extension files. Run 'npm run build' first or extract the full Windows release archive."
    exit 1
  }
}

Write-Host "Installing Asset Deck ($BundleId)..." -ForegroundColor Cyan

New-Item -ItemType Directory -Force -Path $CepDir | Out-Null

if (Test-Path $LegacyDir) {
  Write-Host "Removing previous prototype extension ($LegacyId)..."
  Remove-Item -Recurse -Force $LegacyDir
}

if (Test-Path $TargetDir) {
  Remove-Item -Recurse -Force $TargetDir
}

Copy-Item -Recurse -Force $SourceDir $TargetDir

# Enable PlayerDebugMode for unsigned open-source CEP extensions (Premiere Pro 2022–2026+)
$CsxsVersions = @("10", "11", "12", "13", "14", "15", "16")
foreach ($ver in $CsxsVersions) {
  $regPath = "HKCU:\Software\Adobe\CSXS.$ver"
  if (-not (Test-Path $regPath)) {
    New-Item -Path $regPath -Force | Out-Null
  }
  New-ItemProperty -Path $regPath -Name "PlayerDebugMode" -Value "1" -PropertyType String -Force | Out-Null
}

Write-Host ""
Write-Host "Asset Deck installed successfully to:" -ForegroundColor Green
Write-Host "  $TargetDir"
Write-Host ""
Write-Host "Restart Adobe Premiere Pro, then open: Window -> Extensions -> Asset Deck" -ForegroundColor White
