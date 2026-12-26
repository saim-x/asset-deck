<p align="center">
  <img src="assets/icons/logo-128.png" width="72" height="72" alt="Asset Deck" />
</p>

<h1 align="center">Asset Deck</h1>

<p align="center">
  Local-first, zero-limit asset browser and auditioning deck for Adobe Premiere Pro.<br />
  Free, open source, 100% offline, and built for editors who live on the keyboard.
</p>

<p align="center">
  <a href="#installation">Install in 30 seconds</a> ·
  <a href="#features">Features</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#compatibility">Premiere Pro compatibility</a> ·
  <a href="#development">Development</a>
</p>

![Asset Deck Compact View](docs/screenshots/hero-compact.png)

---

## Why Asset Deck

Most Premiere Pro asset plugins cap local folders behind a 500-item paywall, run background cloud daemons, require account logins, or bog down timelines once libraries pass a few thousand files.

**Asset Deck** stays out of your way:

- **Zero limits, zero accounts, zero network requests.** Everything stays on your local drives with an offline bundle under 235 KB (`85 KB` `.zxp`).
- **100,000+ asset ready.** Windowed virtualization with automatic virtual scroll compression keeps mounted DOM nodes constant (~30–40 cards) from item `#1` to `#100,000+`, paired with a non-blocking async chunked scanner and viewport-only dynamic thumbnail/waveform loading.
- **Instant cold start & live OS sync.** Boots straight from disk cache (~45–60 ms), silently diffs in the background without blocking Premiere Pro, and watches your folders live via OS filesystem events so newly downloaded clips appear immediately.
- **What you audition is what hits the timeline.** Preview audio with real-time volume, pitch (`-12` to `+12` semitones), reverse, loop, and draggable In/Out trim handles — with automatic lightweight streaming fallback on huge multi-hour tracks so RAM stays flat, and lossless 16-bit WAV baking for processed clips.

---

## Features

### Universal Media Preview & Audio Engine
- **Broad Premiere Pro format support:** Indexes and previews standard and legacy/pro formats alike — Video (`.mp4`, `.mov`, `.wmv`, `.avi`, `.mkv`, `.webm`, `.mxf`, `.flv`, `.ts`, `.mts`, `.m2ts`, `.mpg`, `.mpeg`, `.vob`, `.3gp`, `.ogv`, `.r3d`, `.braw`), Audio (`.mp3`, `.wav`, `.m4a`, `.aac`, `.ogg`, `.flac`, `.aif`, `.aiff`, `.opus`, `.wma`, `.ac3`, `.amr`, `.caf`, `.wv`, `.ape`), and Images (`.png`, `.jpg`, `.webp`, `.gif`, `.svg`, `.avif`, `.heic`, `.psd`, `.tga`, `.tif`, `.exr`, `.ai`).
- **Dual video hover modes:** **Scrub** (horizontal cursor tracking smoothly across clip duration) or **Loop** (continuous playback with optional hover audio via `M`), with header-only seeking (`preload="metadata"`) for huge multi-GB videos and strict decoder teardown on pointer leave.
- **Mister Horse `_Mister Horse Previews` & legacy format scrubbing:** Automatically detects and slices 10-frame vertical preview sprite sheets (`320×1800`) cleanly at rest and scrubs across all frames with zero re-encoding. For non-HTML5 clips like `.wmv`, `.avi`, `.flv`, `.mxf`, or ProRes `.mov`, Asset Deck generates cached 8-frame vertical scrub sprites and on-demand H.264 hover proxies via `ffmpeg` (with zero-install Windows Shell / macOS QuickLook fallbacks).
- **Viewport-only dynamic caching & RAM protection:** Lazily generates thumbnails and 96-peak HiDPI audio waveforms strictly for currently visible cards (dropping scrolled-past items immediately), caps Web Audio PCM memory at 48 MB, and routes large tracks (>6 MB MP3 / >24 MB WAV) to `<5 MB` streaming playback.
- **Click-to-scrub & In/Out range trimming:** Click or drag directly on any audio card waveform to audition from that exact millisecond, or drag the dock's In/Out handles (`[` / `]`) to insert only a trimmed slice.
- **Studio-grade Web Audio:** 5 ms anti-click gain ramps prevent pops when sweeping rapidly across dozens of sound effects.

### Pro-Grade Premiere Pro Timeline Integration
- **Overwrite or Ripple Insert:** Toggle directly from the dock or Settings.
- **Safe Free Track vs. Targeted Track:** Automatically skips locked tracks and avoids clobbering existing clips on your timeline.
- **Auto Frame Scaling:** Optional `Fit to frame` (Set to Frame Size math) or `Fill frame` via Motion Scale for mixed-resolution overlays, vertical clips, and stills.
- **Include or strip linked video audio** cleanly without touching unrelated clips on audio tracks.
- **Watchtower-style bin mirroring:** Mirror your disk folder hierarchy inside the `Asset Deck` bin or keep a flat bin — always duplicate-free by normalized media path.
- **Multi-select batch insert:** `Ctrl/Cmd+Click` and `Shift+Click` to select multiple clips and insert them sequentially (end-to-end) or stacked across tracks.

### Speed, Organization & Storage Hygiene
- **Sub-10 ms ranked fuzzy search:** Multi-token queries with exact > prefix > word-boundary > acronym > subsequence ranking, match highlighting, and instant filters (type, format, duration bucket, starred, tags).
- **Zero-latency Command Palette (`Ctrl/Cmd+K`):** Jump to any folder, collection, recent asset, or action without touching the mouse.
- **Collections & Tags:** Organize cross-folder packs locally without duplicating files on disk.
- **Drag-and-drop folders** straight from Explorer or Finder onto the panel to link libraries.
- **Configurable Storage & Cache Drive:** Keep your OS drive clean by pointing index cache, waveforms, video thumbnails, and baked WAV renders to any secondary SSD with an automatic LRU size cap (`250 MB` – `2 GB`) and one-click cache reset.

---

## Visual Tour

<table>
  <tr>
    <td><strong>Grid view &amp; synced waveform playhead</strong><br /><img src="docs/screenshots/grid-view.png" alt="Asset Deck Grid View" /></td>
    <td><strong>Instant Command Palette (Ctrl/Cmd+K)</strong><br /><img src="docs/screenshots/command-palette.png" alt="Asset Deck Command Palette" /></td>
  </tr>
  <tr>
    <td><strong>Storage &amp; cache drive management</strong><br /><img src="docs/screenshots/settings-storage.png" alt="Asset Deck Storage Settings" /></td>
    <td><strong>Razor-narrow docked column (360px)</strong><br /><img src="docs/screenshots/narrow-dock.png" alt="Asset Deck Narrow Dock" width="260" /></td>
  </tr>
</table>

---

## Installation

Download the latest release from the [Releases](../../releases) page.

### Windows (One-Click Installer)
1. Download `asset-deck-v1.0.0-windows.zip` and extract the archive.
2. Double-click **`install.bat`** (or run `powershell -ExecutionPolicy Bypass -File install.ps1`).
3. Restart Adobe Premiere Pro and open **Window → Extensions → Asset Deck**.

### macOS (One-Click Installer)
1. Download `asset-deck-v1.0.0-macos.zip` and extract the archive.
2. Open Terminal inside the extracted folder and run:
   ```bash
   chmod +x install.sh && ./install.sh
   ```
3. Restart Adobe Premiere Pro and open **Window → Extensions → Asset Deck**.

### `.zxp` Package (Anastasiy's Extension Manager / ZXPInstaller)
1. Download `asset-deck-v1.0.0.zxp`.
2. Drag the `.zxp` into [ZXPInstaller](https://zxpinstaller.com/) or [Anastasiy's Extension Manager](https://install.anastasiy.com/).
3. Because open-source builds are unsigned, enable CEP debug mode if needed (included automatically in the Windows and macOS installer scripts above).

> **Tip:** On first launch, drag any folder from Explorer or Finder directly into Asset Deck, or click **Add folder**. To keep your system drive light, open **Settings → Storage** and choose a cache folder on a secondary drive.

---

## Compatibility

| Host / OS | Status | Notes |
| --- | --- | --- |
| Adobe Premiere Pro 2022 – 2026+ | Supported | CSXS 11 / 12 (`PPRO [22.0, 99.9]`) |
| Windows 10 / 11 (x64) | Supported | Native modern folder picker + Explorer reveal |
| macOS 12+ (Apple Silicon & Intel) | Supported | Native Finder folder picker + `open -R` reveal |

**Note on CEP and Adobe UXP:** Asset Deck ships as a CEP (Common Extensibility Platform) extension so it works across Premiere Pro 2022–2026+ with direct local filesystem access, zero-latency `fs.watch`, and full ExtendScript timeline APIs. Adobe is gradually introducing UXP for Premiere Pro; CEP remains supported in Premiere Pro 2025/2026, and Asset Deck's modular architecture separates the UI/search/cache core from the ExtendScript bridge (`jsx/host.jsx`) to support a future UXP host adapter when Adobe's UXP timeline APIs reach parity.

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+K` / `⌘K` | Open instant Command Palette |
| `/` or `Ctrl+F` / `⌘F` | Focus search |
| `Space` | Play or pause selected audio |
| `Enter` | Insert selected item(s) at playhead |
| `[` / `]` | Set In / Out trim point at current playhead |
| `\` | Clear In / Out trim range |
| `M` | Toggle hover video audio |
| `F` | Star or unstar selected item(s) |
| `B` | Toggle sidebar |
| `Backspace` | Navigate to parent folder |
| `Arrow keys` | Navigate items (2D grid-aware) |
| `Ctrl/⌘+Click`, `Shift+Click` | Multi-select for sequential or stacked batch insert |
| `Ctrl+,` / `⌘,` | Open Settings |
| `?` | Open Keyboard Shortcuts sheet |
| `Esc` | Stop audio, clear search, or close overlay |

---

## Architecture & Performance

Measured locally with our automated Playwright QA harness and build verifier:

| Metric | Measured Result |
| --- | --- |
| Built CEP extension bundle (`dist/`) | **229.5 KB** (includes 29.4 KB offline Instrument Sans font) |
| Release `.zxp` archive | **~85 KB** |
| Cold boot latency | **~45 ms** |
| External network requests | **0** (100% offline) |
| 100,000-item mounted DOM nodes | **30–39 cards max** (windowed virtualization + scroll compression) |
| 100,000-item fuzzy search | **~75 ms** (ranked across full 100k dataset) |
| ExtendScript host safety | **Pure ES3** enforced on every commit via Acorn AST validator |

```text
CSXS/manifest.xml       CEP 11/12 manifest (dev.assetdeck.panel, PPRO 22-99)
jsx/host.jsx            Strict ES3 Premiere Pro ExtendScript bridge
src/client/
  core/                 Fuzzy search, scanner/watcher, waveform renderer, LRU cache, Web Audio + WAV baker
  state/                Cross-platform storage pointer & v0->v2 state migration
  ui/                   Windowed virtualizer, card/hover controller, dock, command palette, settings modal
installers/             Windows (.bat/.ps1) & macOS (.sh) installers and uninstallers
tests/                  Node unit suite + Playwright visual/responsive/break-ui/10k-item QA harness
```

---

## Development

Requires **Node.js 20+**.

```bash
# Install dev dependencies
npm install

# Validate ExtendScript ES3 strictness, TypeScript types, and build dist/
npm run check:es3
npm run check:types
npm run build

# Run unit tests + headless Playwright QA suite
npm run test:unit
npm run test:e2e

# Build release .zxp + Windows & macOS installer zips into release/
npm run package

# Windows local Premiere Pro dev sync (builds & copies dist/ into CEP extensions)
npm run sync
```

---

## License

MIT License — see [LICENSE](LICENSE).
