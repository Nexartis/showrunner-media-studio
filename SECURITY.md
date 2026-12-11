<!-- SPDX-License-Identifier: MIT -->
# Security Policy

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately via [GitHub Security Advisories](https://github.com/Nexartis/showrunner-media-studio/security/advisories/new) or by emailing **security@nexartis.com**. Do not open public GitHub issues for sensitive security reports.

## Security Boundaries

- **Loopback-Only Desktop Transport:** The bundled desktop shell and local server bind strictly to `127.0.0.1`, enforcing `Host`, `Origin`, and `Sec-Fetch-Site` checks on API and MCP mutations.
- **Zero-Secret-in-D1 Ephemeral AEAD Pairing:** 1-click pairing delivers its 256-bit ephemeral decryption key exclusively in the URL `#fragment` (immediately scrubbed from browser history), exchanges a single-use `pairCode`, verifies `siteOrigin` + freshness bounds, and stores tokens owner-only (`0600`).
- **Fail-Closed Plane & SSRF Validation:** Remote Sentinel/RIC endpoints and Showrunner origins undergo strict HTTPS/FQDN/loopback validation before outbound calls.
