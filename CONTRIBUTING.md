# Contributing to OffgridPWA

Contributions are welcome, including bug fixes, documentation updates, localization improvements, and Knowledge Pack adapters.

## Local Setup

1. Install **Node.js 20+**.
2. Install dependencies, stage local WASM/icon assets, and verify the build:
   ```bash
   npm ci
   npm run stage:assets
   npm run typecheck
   npm run build
   ```
3. Run the compiled server locally:
   ```bash
   npm start
   ```

## Guidelines

- **Domain-agnostic core:** Keep organization-specific policies, domains, emails, and cloud IDs out of core code. Supply them via Knowledge Packs (`KNOWLEDGE_PACK_DIR`) or environment variables.
- **Fail-closed security:** Production defaults must fail closed. State-mutating API endpoints must validate input size and schema, enforce authorization, and preserve same-origin CSRF checks.
- **No secrets or personal data:** Never commit `.env` files, API keys, OAuth secrets, database credentials, or internal hostnames.
- **Commit messages:** Use [Conventional Commits](https://www.conventionalcommits.org/) (for example, `feat(auth): support custom OIDC scope`, `fix(server): drain SSE connections on SIGTERM`).

## Pull Request Checklist

- [ ] `npm run stage:assets` completes cleanly
- [ ] `npm run typecheck` passes with 0 errors
- [ ] `npm run build` succeeds cleanly
- [ ] Relevant documentation (`README.md`, `.env.example`, `docs/`) is updated
- [ ] Participation follows the [Code of Conduct](CODE_OF_CONDUCT.md)
