#!/usr/bin/env bash
set -euo pipefail

BUNDLE_ID="dev.assetdeck.panel"
LEGACY_ID="local.assetdeck"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CEP_DIR="$HOME/Library/Application Support/Adobe/CEP/extensions"
TARGET_DIR="$CEP_DIR/$BUNDLE_ID"
LEGACY_DIR="$CEP_DIR/$LEGACY_ID"

SOURCE_DIR="${1:-}"
if [[ -z "$SOURCE_DIR" ]]; then
  if [[ -f "$SCRIPT_DIR/extension/CSXS/manifest.xml" ]]; then
    SOURCE_DIR="$SCRIPT_DIR/extension"
  elif [[ -f "$SCRIPT_DIR/../../dist/CSXS/manifest.xml" ]]; then
    SOURCE_DIR="$SCRIPT_DIR/../../dist"
  else
    echo "Error: Could not find built extension files. Run 'npm run build' or extract the full macOS release archive." >&2
    exit 1
  fi
fi

echo "Installing Asset Deck ($BUNDLE_ID)..."
mkdir -p "$CEP_DIR"

if [[ -d "$LEGACY_DIR" ]]; then
  echo "Removing previous prototype extension ($LEGACY_ID)..."
  rm -rf "$LEGACY_DIR"
fi

rm -rf "$TARGET_DIR"
cp -R "$SOURCE_DIR" "$TARGET_DIR"

# Enable PlayerDebugMode for unsigned open-source CEP extensions (Premiere Pro 2022-2026+)
for ver in 10 11 12 13 14 15 16; do
  defaults write "com.adobe.CSXS.${ver}" PlayerDebugMode 1
done

# Flush preferences cache on macOS
killall cfprefsd >/dev/null 2>&1 || true

echo ""
echo "Asset Deck installed successfully to:"
echo "  $TARGET_DIR"
echo ""
echo "Restart Adobe Premiere Pro, then open: Window -> Extensions -> Asset Deck"
