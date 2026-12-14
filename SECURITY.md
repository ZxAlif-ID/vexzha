# Security Policy

## Reporting a Vulnerability

Please report security vulnerabilities privately via **GitHub Security Advisories (GHSA)** on `ZxAlif-ID/vexzha` instead of opening a public issue.

## Security Design Invariants

- **Zero-Credential Storage:** No API keys, signing keystores, cookies, or tokens are embedded in the repository.
- **Path Traversal Guard:** All filename templates and download targets sanitize `..`, path separators, control characters, and reserved OS filenames before writing to storage.
- **Pin Lockout Protection:** Local Vault PINs are hashed with per-device salt + SHA-256 and enforce exponential backoff after repeated failed attempts.
- **Safe HTML Escaping:** Extracted remote titles, captions, polls, and URLs are sanitized before rendering in the DOM.
