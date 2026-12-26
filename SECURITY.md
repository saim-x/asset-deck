# Security Policy

## Local-First Security Posture

Asset Deck is designed to run **100% locally and offline**:
- Zero external network requests (verified automatically in CI).
- Zero telemetry, crash uploads, analytics, or account logins.
- All file paths passed from the CEP panel to Premiere Pro ExtendScript (`jsx/host.jsx`) are double-JSON-encoded with explicit `U+2028`/`U+2029` escaping, and filenames rendered in the DOM use text nodes / HTML escaping to prevent script injection from untrusted downloaded media names.
- OS file-manager reveal spawns `explorer.exe` / `open` using argument arrays rather than shell string concatenation.

## Supported Versions

| Version | Supported |
| --- | --- |
| 1.x | Yes |

## Reporting a Vulnerability

If you discover a security issue (such as command injection via malicious filenames, path traversal, or ExtendScript escaping bugs), please report it privately through GitHub's **Security → Report a vulnerability** advisory form rather than opening a public issue.

Please include:
- Premiere Pro version and OS
- Minimal reproduction steps (e.g., triggering filename or payload)
- Observed vs. expected behavior

We will acknowledge reports within 72 hours and coordinate a fix before public disclosure.
