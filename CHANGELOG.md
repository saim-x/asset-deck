# Changelog

All notable changes to Asset Deck are documented in this file.
This project adheres to [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-26

### Added
- **Windowed virtualized asset viewport** for Grid, Compact, and List views supporting 100,000+ local assets with virtual scroll compression and a constant DOM node count (30–39 cards mounted).
- **Non-blocking async directory indexer** with chunked traversal, live OS filesystem watching, and BOM-safe JSON config/state loaders.
- **Ranked fuzzy search** with multi-token scoring, match highlighting, and instant filters (type, format, duration bucket, starred, tags).
- **Universal media previews and audio engine**:
  - Broad format classification across standard, legacy, and pro containers including `.wmv`, `.avi`, `.mxf`, `.flv`, `.mts`, `.wma`, `.ac3`, `.psd`, `.heic`, and `.exr`.
  - Dual video hover modes (**Scrub** on cursor X and **Loop** playback) plus hover video audio (`M`), metadata-only streaming on videos above `80 MB`, and strict decoder teardown on pointer leave.
  - Compatibility with Mister Horse `_Mister Horse Previews` including 10-frame vertical sprite sheet detection and frame-accurate scrubbing.
  - Viewport-only background thumbnailer (HTML5 canvas, `ffmpeg` 8-frame scrub sprites and H.264/MP3 hover proxies, plus Windows Shell / macOS QuickLook fallbacks) and 96-peak HiDPI audio waveform generator stored in a size-capped LRU cache.
  - Click-and-drag directly on card waveforms to scrub, plus draggable In/Out trim handles (`[` / `]` / `\`) in the bottom dock.
  - 5 ms anti-click Web Audio gain ramps, real-time volume/pitch/reverse/loop, lossless 16-bit PCM WAV baking via `OfflineAudioContext`, automatic HTML5 streaming fallback for large audio tracks (`> 6 MB` compressed or `> 24 MB` uncompressed), and a hard `48 MB` Web Audio decode cache cap.
- **Premiere Pro ExtendScript host bridge (`jsx/host.jsx`, ES3 strict)**:
  - Overwrite and Ripple insert modes, Safe Free Track vs. Targeted Track placement with locked-track protection.
  - Auto Frame Scaling (`Off` / `Fit to frame` / `Fill frame`) via localized-safe Motion Scale `matchName`.
  - Video-only audio stripping using pre-insert audio track snapshots so unrelated clips stay intact.
  - Mirror folder tree or Flat bin organization inside `Asset Deck`, duplicate-free by normalized path.
  - Multi-select sequential and stacked batch timeline insertion and batch bin import.
- **Command Palette (`Ctrl/Cmd+K`)** for folders, collections, recent assets, and actions.
- **Collections and Tags** for cross-folder local organization.
- **Minimal monochrome brand identity & SF Pro Display typography** across panel icons, topbar lockup, and UI (with bundled offline Instrument Sans fallback).
- **Settings and Shortcuts modal** including cross-platform **Storage and Cache Location** switching, live disk usage/free-space readout, LRU cache cap, and cache reset.
- **Cross-platform distribution and QA**:
  - Native Windows and macOS folder pickers, drag-and-drop folder linking, and Explorer/Finder reveal.
  - Windows (`install.bat` / `install.ps1`) and macOS (`install.sh`) installers plus `.zxp` packaging.
  - Automated ES3 validator, privacy auditor, 25-test Node unit suite, Playwright 100,000-item / responsive / break-ui QA harness, and GitHub Actions CI and Release workflows.
