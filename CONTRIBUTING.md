# Contributing to Asset Deck

Thank you for helping make Asset Deck faster and more reliable for Premiere Pro editors.

## Development Setup

Requirements:
- Node.js 20+
- Adobe Premiere Pro 2022–2026+ (for live host testing; unit and Playwright UI tests run without Premiere installed)

```bash
git clone https://github.com/saim-x/asset-deck.git
cd asset-deck
npm install
npm run build
```

## Non-Negotiable Engineering Rules

1. **ExtendScript ES3 Strictness (`jsx/host.jsx`)**:
   Premiere Pro's ExtendScript engine is pure ES3. Never use `let`, `const`, arrow functions, classes, template literals, trailing commas, `Array.prototype.map/filter/forEach`, `Object.keys`, or `String.prototype.trim`. Verify with:
   ```bash
   npm run check:es3
   ```
2. **Zero Runtime Bloat & Offline-First**:
   Keep the built extension (`dist/`) under **250 KB** with **0 external network requests** (no CDN fonts, analytics, or telemetry).
3. **Never Commit Personal Paths or Media**:
   Run `npm run check:privacy` before opening a pull request.
4. **UI Restraint**:
   Asset Deck follows a quiet matte graphite aesthetic native to Premiere Pro. Avoid decorative gradients, glowing shadows, emoji icons, or animations on 100+/day keyboard actions (such as Command Palette open/close).

## Verification Before Submitting a PR

Run the full check suite locally:

```bash
npm run check:privacy
npm run check:es3
npm run check:types
npm run build
npm run test:unit
npm run test:e2e
```

## Commit Style

Use [Conventional Commits](https://www.conventionalcommits.org/):
- `feat:` new user-facing capability
- `fix:` bug fix
- `perf:` performance or memory improvement
- `refactor:` internal restructuring without behavior change
- `test:` unit or Playwright QA additions
- `docs:` documentation updates
- `chore:` build, packaging, or CI updates
