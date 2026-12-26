# Changelog

All notable changes to Asset Deck are documented in this file.
This project adheres to [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-26

### Added
- **Windowed virtualized asset viewport** for Grid, Compact, and List views supporting 50,000+ local assets with constant DOM node count (~30–40 cards mounted).
- **Sub-10 ms ranked fuzzy search** with multi-token scoring, match highlighting, and instant filters (type, format, duration bucket, starred, tags).
- **Universal media previews & audio engine**:
  - Dual video hover modes (**Scrub** on cursor X and **Loop** playback) plus optional hover video audio (`M`) with strict decoder teardown on pointer leave.
  - Full compatibility with Mister Horse `_Mister Horse Previews` including 10-frame vertical sprite sheet detection and frame-accurate scrubbing.
  - Polite viewport-prioritized background video thumbnailer (HTML5 canvas + optional `ffmpeg` fallback) and 96-peak HiDPI audio waveform generator stored in a size-capped LRU cache.
  - Click-and-drag directly on card waveforms to scrub, plus draggable In/Out trim handles (`[` / `]` / `\`) in the bottom dock.
  - 5 ms anti-click Web Audio gain ramps, real-time volume/pitch/reverse/loop, and lossless 16-bit PCM WAV baking via `OfflineAudioContext` on timeline insert.
- **Pro-grade Premiere Pro ExtendScript bridge (`jsx/host.jsx`, ES3 strict)**:
  - Overwrite and Ripple insert modes, Safe Free Track vs. Targeted Track placement with locked-track protection.
  - Auto Frame Scaling (`Off` / `Fit to frame` / `Fill frame`) via localized-safe Motion Scale `matchName`.
  - Clean video-only audio stripping using pre-insert audio track snapshots so unrelated clips are never touched.
  - Mirror folder tree or Flat bin organization inside `Asset Deck`, duplicate-free by normalized path.
  - Multi-select sequential and stacked batch timeline insertion and batch bin import.
- **Zero-latency Command Palette (`Ctrl/Cmd+K`)** for folders, collections, recent assets, and actions.
- **Collections & Tags** for cross-folder local organization.
- **Minimal Settings & Shortcuts modal** including cross-platform **Storage & Cache Location** switching, live disk usage/free-space readout, LRU cache cap, and cache reset.
- **Cross-platform distribution & QA**:
  - Native Windows and macOS folder pickers, drag-and-drop folder linking, Explorer/Finder reveal.
  - One-click Windows (`install.bat` / `install.ps1`) and macOS (`install.sh`) installers plus `.zxp` packaging.
  - Automated ES3 validator, privacy auditor, Node unit suite, Playwright visual/responsive/break-ui/10k-item QA harness, and GitHub Actions CI/Release pipelines.
