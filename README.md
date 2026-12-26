<p align="center">
  <a href="https://assetdeck.vercel.app">
    <img src="docs/branding/hero-banner.png" alt="Asset Deck — Local asset browser and audition deck for Adobe Premiere Pro" />
  </a>
</p>

<p align="center">
  <a href="https://assetdeck.vercel.app">Website</a> ·
  <a href="#install">Install</a> ·
  <a href="#preview-and-timeline">Features</a> ·
  <a href="#shortcuts">Shortcuts</a> ·
  <a href="#compatibility">Compatibility</a> ·
  <a href="#build-from-source">Develop</a>
</p>

Point the panel at any folder on your drives. It indexes sound effects, music, overlays, and raw footage locally, previews clips on hover, and drops them onto the active timeline with no cloud login or item cap.

On launch it reads an index from disk in under 70 ms, then diffs directories in the background so mechanical drives stay responsive. An OS filesystem watcher tracks linked roots in real time, picking up newly saved files right away.

---

## Showcase

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/grid-view.png" alt="Grid view with video thumbnails" />
      <p align="center"><sub>Video grid with duration tags and hover scrubbing</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/command-palette.png" alt="Command palette opened with Ctrl+K" />
      <p align="center"><sub>Command palette (Ctrl+K / ⌘K)</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/settings-storage.png" alt="Storage and cache drive settings" />
      <p align="center"><sub>Configurable cache drive and size limit</sub></p>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/narrow-dock.png" alt="Narrow docked panel column at 360px" width="225" />
      <p align="center"><sub>Narrow side-dock layout (360 px)</sub></p>
    </td>
  </tr>
</table>

---

## Preview and timeline

### Audio auditioning and WAV baking

Hovering any sound effect auditions it through Web Audio with 5 ms gain ramps so rapid sweeping does not click or pop. You can adjust volume (`0–200%`), pitch (`-12` to `+12` semitones), reverse, loop, and drag In/Out trim handles directly on the dock waveform.

When pitch, reverse, or trim is active during insertion, the deck renders a 16-bit PCM WAV offline into your chosen cache directory and places that processed file onto the timeline. Tracks larger than `6 MB` compressed or `24 MB` uncompressed stream through HTML5 audio under `5 MB` RAM instead of decoding multi-gigabyte PCM buffers, while the Web Audio decode cache stays capped at `48 MB`.

### Video scrubbing and broad format support

Hover over video clips in **Scrub** mode (horizontal cursor tracking) or **Loop** mode (continuous playback, toggle hover audio with `M`). Videos larger than `80 MB` stream metadata-only on hover and tear down their decoders on pointer leave.

Asset Deck detects existing `_Mister Horse Previews` 10-frame vertical sprite sheets (`320×1800`) and slices them with no re-encoding. For raw clips and non-HTML5 containers (`.wmv`, `.avi`, `.flv`, `.mxf`, `.mts`, `.mpg`, or ProRes `.mov`), the cache worker generates compact 8-frame vertical scrub sprites and on-demand H.264 hover proxies via `ffmpeg`, falling back to Windows Shell (`IShellItemImageFactory`) or macOS QuickLook (`qlmanage`) when `ffmpeg` is absent.

Supported extensions:

- **Video:** `.mp4`, `.mov`, `.wmv`, `.avi`, `.mkv`, `.webm`, `.mxf`, `.m4v`, `.flv`, `.f4v`, `.ts`, `.mts`, `.m2ts`, `.mpg`, `.mpeg`, `.vob`, `.3gp`, `.3g2`, `.ogv`, `.asf`, `.divx`, `.rmvb`, `.r3d`, `.braw`, `.dng`, `.gifv`
- **Audio:** `.mp3`, `.wav`, `.m4a`, `.aac`, `.ogg`, `.oga`, `.flac`, `.aif`, `.aiff`, `.opus`, `.wma`, `.amr`, `.ac3`, `.mka`, `.caf`, `.au`, `.m4b`, `.m4r`, `.alac`, `.wv`, `.ape`, `.mp2`
- **Image:** `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.bmp`, `.tif`, `.tiff`, `.svg`, `.avif`, `.jfif`, `.ico`, `.heic`, `.heif`, `.psd`, `.ai`, `.eps`, `.tga`, `.exr`, `.dpx`, `.hdr`

### Premiere Pro timeline controls

- Choose **Overwrite** or **Ripple Insert** from the dock or Settings.
- Insert onto the **Safe Free Track** (skips locked tracks and avoids overwriting existing edits) or your targeted track.
- Apply optional **Fit to frame** or **Fill frame** motion scaling for mixed-resolution overlays and vertical clips.
- Keep or strip linked audio tracks when inserting video clips.
- Mirror your disk folders inside the project's `Asset Deck` bin or import into a flat bin, deduplicated by path.
- Select multiple items with `Ctrl/Cmd+Click` or `Shift+Click` and insert them sequentially or stacked.

### Large libraries and disk cache

Windowed virtualization keeps only 30–39 cards in the DOM whether a folder holds 50 clips or 100,000, compressing virtual scroll height below Chromium's layout limit so you can scroll all the way to the last item. Background thumbnail and waveform generation only processes cards currently visible in the viewport, dropping scrolled-past items immediately.

Ranked fuzzy search handles multi-token queries across filenames, folder names, extensions, and custom tags. Point the storage folder in **Settings → Storage** to any secondary SSD with an automatic LRU cap (`250 MB` to `2 GB`) to keep your OS drive clean.

---

## Install

Download the package for your OS from [Releases](https://github.com/saim-x/asset-deck/releases).

### Windows

Download `asset-deck-v1.0.0-windows.zip`, extract it, and run `install.bat` (or `powershell -ExecutionPolicy Bypass -File install.ps1`). Restart Premiere Pro and open **Window → Extensions → Asset Deck**.

### macOS

Download `asset-deck-v1.0.0-macos.zip`, extract it, and run the installer from Terminal:

```bash
chmod +x install.sh && ./install.sh
```

Restart Premiere Pro and open **Window → Extensions → Asset Deck**.

### ZXP package

Drag `asset-deck-v1.0.0.zxp` into [ZXPInstaller](https://zxpinstaller.com/) or [Anastasiy's Extension Manager](https://install.anastasiy.com/). Because open-source releases are unsigned, enable CEP `PlayerDebugMode` if prompted (the Windows and macOS installer scripts configure this automatically).

Drag any folder from Explorer or Finder onto the panel to link your first library.

---

## Compatibility

| Environment | Status | Details |
| --- | --- | --- |
| Adobe Premiere Pro 2022–2026+ | Supported | CSXS 11 / 12 (`PPRO [22.0, 99.9]`) |
| Windows 10 / 11 (x64) | Supported | Native folder dialog and Explorer reveal |
| macOS 12+ (Apple Silicon & Intel) | Supported | Native Finder dialog and `open -R` reveal |

This release targets Adobe CEP so it supports Premiere Pro 2022 through 2026+ with direct filesystem access and ExtendScript timeline APIs. The host script (`jsx/host.jsx`) stays isolated from the client code so a UXP adapter can be added once Adobe's UXP timeline APIs reach parity.

---

## Shortcuts

| Key | Action |
| --- | --- |
| `Ctrl+K` / `⌘K` | Open command palette |
| `/` or `Ctrl+F` / `⌘F` | Focus search |
| `Space` | Play or pause selected audio |
| `Enter` | Insert selected item(s) at playhead |
| `[` / `]` | Set In or Out trim point at current playhead |
| `\` | Clear trim range |
| `M` | Toggle hover video audio |
| `F` | Star or unstar selection |
| `B` | Toggle sidebar |
| `Backspace` | Up to parent folder |
| `Arrow keys` | Move selection across grid or list |
| `Ctrl/⌘+Click`, `Shift+Click` | Multi-select for batch insert |
| `Ctrl+,` / `⌘,` | Open Settings |
| `?` | Show shortcuts |
| `Esc` | Stop audio, clear search, or close dialog |

---

## Benchmarks

Measured locally against `dist/` with the Playwright QA harness (`npm test`):

| Check | Result |
| --- | --- |
| Built CEP extension (`dist/`) | `229.9 KB` (offline bundle, includes fallback font) |
| Packaged `.zxp` archive | `85.4 KB` |
| Cold start from cache | `~50–70 ms` |
| External network requests | `0` |
| Mounted DOM nodes (100,000 items) | `30–39` cards max |
| Ranked fuzzy search (100,000 items) | `< 150 ms` |
| ExtendScript host verification | Pure ES3 enforced via Acorn AST check |

---

## Build from source

Requires Node.js 20+.

```bash
npm install
npm test          # ES3 check, TypeScript, esbuild, 25 unit tests, 100k Playwright QA
npm run package   # Produces .zxp, Windows zip, macOS zip, and SHA256SUMS in release/
npm run sync      # Local Windows dev sync into Adobe CEP extensions
```

```text
CSXS/manifest.xml       CEP 11/12 manifest (dev.assetdeck.panel)
jsx/host.jsx            Pure ES3 ExtendScript host adapter
src/client/core/        Directory indexing, search, media storage, Web Audio
src/client/state/       Storage pointer and schema migration
src/client/ui/          Virtual list, scrub controller, dock, command palette
installers/             Windows (.bat/.ps1) and macOS (.sh) installers
website/                Static landing page deployed at assetdeck.vercel.app
tests/                  Node unit suite and Playwright E2E harness
```

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/branding/wordmark-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/branding/wordmark-light.png" />
    <img src="assets/branding/wordmark-light.png" width="144" alt="Asset Deck" />
  </picture>
  <br />
  <sub><a href="https://assetdeck.vercel.app">assetdeck.vercel.app</a> · Released under the <a href="LICENSE">MIT License</a>.</sub>
</p>
