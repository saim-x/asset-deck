#!/usr/bin/env bash
set -euo pipefail

BUNDLE_ID="dev.assetdeck.panel"
TARGET_DIR="$HOME/Library/Application Support/Adobe/CEP/extensions/$BUNDLE_ID"
DATA_DIR="$HOME/Library/Application Support/AssetDeck"

if [[ -d "$TARGET_DIR" ]]; then
  rm -rf "$TARGET_DIR"
  echo "Removed extension: $TARGET_DIR"
else
  echo "Asset Deck is not installed at $TARGET_DIR."
fi

if [[ "${1:-}" == "--remove-data" ]]; then
  if [[ -d "$DATA_DIR" ]]; then
    rm -rf "$DATA_DIR"
    echo "Removed local settings directory: $DATA_DIR"
  fi
fi

echo "Restart Adobe Premiere Pro to complete removal."
