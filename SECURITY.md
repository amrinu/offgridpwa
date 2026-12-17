# Security Policy

## Reporting a Vulnerability

If you identify a security issue in OffgridPWA (authentication bypass, CSRF/XSS, cookie tampering, SQL injection, RBAC privilege escalation, SSRF, or secret leakage), do not open a public issue.

Report it privately through **GitHub Security Advisories** ("Report a vulnerability" in the repository's **Security** tab) with:

1. A concise description of the issue and affected files or endpoints.
2. Minimal reproduction steps or proof-of-concept.
3. Estimated impact and any suggested fix.

Reports are acknowledged within 48 hours and coordinated for disclosure once a fix is verified.

## Security Design Summary

- **Fail-closed production auth:** Under `NODE_ENV=production`, omitting `AUTH_MODE` defaults to `oauth` (when OIDC credentials are configured) or `iap`, and `ADMIN_AUTH_MODE` defaults to `db-rbac`.
- **Encrypted stateless sessions:** Session and OAuth state cookies use `AES-256-GCM` with HKDF-SHA256 subkeys, `HttpOnly`, `SameSite=Lax`, and `__Host-` prefix on HTTPS.
- **OIDC & SSRF enforcement:** Enforces PKCE `S256`, replay-checked `state` and `nonce`, strict `iss`/`aud`/`azp`/`nbf`/`exp` verification, optional domain/email allowlists, and anti-SSRF blocking on private/metadata hosts and redirects.
- **CSRF & origin controls:** State-mutating API calls enforce same-origin headers anchored to `PUBLIC_URL` and reject cross-site `Sec-Fetch-Site` requests; logout requires a timing-safe `X-OffgridPWA-CSRF` token.
- **Isolation & headers:** Enforces strict CSP (`script-src 'self'`, `object-src 'none'`, `form-action 'self'`), `COOP: same-origin`, `COEP: credentialless`, `CORP: same-origin`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, and `HSTS` over HTTPS.
- **Input, cache & export hygiene:** Prototype-pollution and depth-capped JSON parsing (`<= 32`), strict allowlist SVG logo sanitization, bounded rate limiters and SSE connection caps, Service Worker isolation of `/api/admin/*` and `/api/auth/*`, and spreadsheet formula escaping on CSV exports.
