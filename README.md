# OffgridPWA

OffgridPWA is an offline-first Progressive Web App (PWA) for querying organizational policies, manuals, and standard operating procedures. Answers are grounded in active policy documents with inline citations and verbatim clauses. When online, queries can route through a configured AI provider; when offline or configured in `offline-only` mode, retrieval and generation run locally in the browser via a dedicated Web Worker using `Gemma 3 1B-IT` (WebGPU with WASM fallback) and an Origin Private File System (OPFS) document vault.

## Architecture

```mermaid
flowchart TB
  subgraph Client["Browser / Installed PWA (Zero-CDN)"]
    UI["React 19 UI<br/>Chat Workspace &amp; Admin Console"]
    SW["Service Worker (public/sw.js)<br/>2-build atomic shell cache · strict /api bypass"]
    Worker["Dedicated AI Web Worker<br/>BM25F + 384-d RRF retrieval<br/>Gemma 3 1B-IT (q4, WebGPU -> WASM)"]
    OPFS["Origin Private File System (OPFS)<br/>Topic packs (.ogpack) · Resumable 16 MB model shards<br/>Offline telemetry outbox"]
    UI --> SW
    UI --> Worker
    UI --> OPFS
    Worker --> OPFS
  end

  subgraph Server["Node.js 20 HTTP &amp; SSE Server (node:http)"]
    Probes["/healthz · /readyz"]
    Auth["Auth &amp; Security Pipeline<br/>Optional Cloud IAP (ES256) · OAuth 2.0 / OIDC (PKCE S256)<br/>AES-256-GCM cookies · Same-Origin CSRF · Bounded rate limits"]
    Core["Core Services<br/>Hybrid RAG &amp; SSE streaming · Admin API &amp; RBAC<br/>Pack streamer (HTTP Range / SHA-256) · Live SSE broadcast"]
    Auth --> Core
  end

  subgraph Backends["Pluggable Backends"]
    AI["Cloud AI (Optional)<br/>offline-only · Gemini API<br/>OpenAI-compatible · Vertex AI"]
    DB["Persistence<br/>PostgreSQL 16 (DATABASE_URL / Cloud SQL)<br/>or local DATA_DIR JSON files"]
    Pack["Knowledge Pack<br/>Built-in starter pack or<br/>KNOWLEDGE_PACK_DIR"]
  end

  UI <-->|"HTTPS · Cookies · SSE"| Auth
  Core --> AI
  Core --> DB
  Core --> Pack
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the complete request pipeline, retrieval scoring, five-plane live update model, and shutdown behavior.

## PWA & Repository Structure

```text
offgridpwa/
├── index.html                        # PWA entry point (strict CSP, zero external CDNs)
├── public/
│   ├── manifest.webmanifest          # Installable PWA manifest, shortcuts, share_target, WCO
│   ├── sw.js                         # 2-build atomic Service Worker (shell precache, /api bypass)
│   ├── boot.js                       # Pre-paint theme & cached branding bootstrap (no flash)
│   ├── version.json                  # Release metadata & changelog baseline
│   └── icons/                        # Geometric SVG & PNG app icons (standard + maskable)
├── src/
│   ├── App.tsx                       # App shell, routing (/ & /admin), SSE sync, offline state
│   ├── auth/session.ts               # Client auth state, OIDC flow, SW cache purge on sign-out
│   ├── components/                   # Chat workspace, policy reader, settings, 6-tab Admin Console
│   ├── data/
│   │   ├── knowledgePack.ts          # Runtime Knowledge Pack loader & types
│   │   ├── starterPack.json          # Universal Field Operations & Policy Handbook sample pack
│   │   └── starterPrompts.ts         # Category-aware starter prompts
│   ├── hooks/                        # Window Controls Overlay (WCO) hook
│   ├── lib/                          # Brand theme & SVG sanitizer, PDF/doc parser, WebGPU recovery
│   ├── storage/                      # OPFS vault, resumable sharder, SW updater, telemetry outbox
│   ├── styles/                       # Design tokens (light/dark), app shell, and admin styles
│   └── worker/
│       ├── ai.worker.ts              # Off-main-thread ONNX Runtime Web / Transformers.js worker
│       ├── retrievalEngine.ts        # Hybrid BM25F + cosine vector RRF retriever & language detection
│       └── intentGuardrail.ts        # Dynamic domain scope & active-policy prompt builder
├── server/
│   ├── index.ts                      # Dependency-light node:http server, routing, SIGTERM drain
│   ├── aiProvider.ts                 # Pluggable adapters: offline-only, Gemini, OpenAI-compat, Vertex
│   ├── hybridChat.ts                 # Server-side RAG + streaming SSE response handler
│   ├── oidcAuth.ts                   # Google OAuth 2.0 & generic OIDC (.well-known) + SSRF guard
│   ├── iapAuth.ts                    # Google Cloud IAP ES256 JWT verification
│   ├── authCookie.ts                 # HKDF-SHA256 + AES-256-GCM sealed cookie helpers
│   ├── authRoutes.ts                 # /api/auth/* routes (start, callback, session, logout, avatar)
│   ├── adminStore.ts                 # Policy library, dynamic categories, branding, backup & SSE
│   ├── adminAuth.ts                  # RBAC capability enforcement (super_admin, editor, auditor)
│   ├── rbacStore.ts                  # PostgreSQL & memory RBAC + audit log stores
│   ├── telemetryStore.ts             # Q&A, model answer, and feedback persistence & search
│   ├── corpusStreamer.ts             # Deterministic .ogpack topic shard generator (Range / SHA-256)
│   ├── packLoader.ts                 # External KNOWLEDGE_PACK_DIR loader
│   ├── documentConverter.ts          # PDF/image/text ingestion (local parser + optional multimodal OCR)
│   ├── updateManifest.ts             # 5-plane update manifest & admin-scoped SSE broadcaster
│   ├── rateLimiter.ts                # Bounded sliding-window rate limiter
│   ├── safeJson.ts                   # Prototype-pollution & nesting-depth safe JSON parser
│   ├── logger.ts                     # Structured JSON logger with automatic secret redaction
│   └── db/                           # PostgreSQL 16 client & advisory-locked idempotent migrations
├── scripts/
│   ├── stage-assets.mjs              # Copies ONNX WASM runtimes & generates icons locally
│   ├── inject-sw-manifest.mjs        # Stamps hashed precache list & build ID into dist/client/sw.js
│   ├── fetch-local-model.mjs         # Downloads & shards Gemma 3 1B-IT + MiniLM into <=16 MB chunks
│   └── build-knowledge-pack.mjs      # Compiles PDF/MD/TXT/CSV/JSON folders into Knowledge Packs
├── deploy/
│   ├── postgres/schema.sql           # Reference PostgreSQL 16 DDL
│   └── cloudrun/                     # Parameterized Cloud Run & Cloud SQL shell templates
├── docs/                             # Architecture, deployment, and Knowledge Pack guides
├── Dockerfile                        # Multi-stage, non-root Node 20 container image
├── docker-compose.yml                # Self-hosted stack (OffgridPWA + PostgreSQL 16)
└── .env.example                      # Documented environment variable reference
```

## PWA Storage & Caching Model

OffgridPWA separates shell assets, offline AI data, and live API state into distinct browser storage layers so updates never erase downloaded offline weights or serve stale administrative data:

| Layer | Storage Mechanism | Contents | Update / Invalidation Policy |
|---|---|---|---|
| **App Shell** | Cache Storage (`offgridpwa-shell-<hash>`) | HTML, hashed JS/CSS bundles, fonts, icons | 2-build atomic retention; controlled `SKIP_WAITING` activation; rejects HTML fallback poisoning |
| **Offline Metadata** | Cache Storage (network-first) | `/api/workspace/state`, `/api/updates/manifest`, `/api/kb/manifest`, `/version.json` | Network-first with offline fallback; purged immediately on `401`/`403` or sign-out |
| **Dynamic Admin & Auth APIs** | Bypassed by `sw.js` (network-only) | `/api/auth/*`, `/api/me`, `/api/updates/stream`, `/api/admin/telemetry*`, `/api/admin/users`, `/api/admin/audit-logs`, `/api/admin/backup` | Never cached by Service Worker |
| **Offline Document Vault** | OPFS (`offgridpwa-vault-v1`) | Full-text `.ogpack` topic shards & active policy overlay | Per-shard revisioning + SHA-256 verification; only modified shards re-download |
| **On-Device AI Model** | OPFS (`offgridpwa-gemma3-weights`) + `transformers-cache` | Gemma 3 1B-IT (`q4`, ~860 MB in 16 MB resumable shards) & MiniLM INT8 embedder | Persists across app shell updates; resumable on weak connections; automatic WebGPU-to-WASM fallback |
| **Offline Telemetry Outbox** | `localStorage` + OPFS mirror | Offline Q&A turns and user ratings | Syncs silently via `POST /api/telemetry/sync` when connectivity returns |

## Quickstart

### Docker Compose (App + PostgreSQL 16)

```bash
cp .env.example .env
# Optional: configure GEMINI_API_KEY or OPENAI_COMPAT_BASE_URL in .env
# Leave cloud AI keys blank to run in offline-only mode
docker compose up --build
```

Open `http://localhost:8080` for the chat workspace and `http://localhost:8080/admin` for the Admin Console.

### Node.js 20 (Build & Run)

```bash
npm ci
npm run stage:assets
npm run build
npm start
```

### Optional: Self-Host On-Device Gemma 3 Weights

To serve quantized Gemma 3 1B-IT (`q4`) and `all-MiniLM-L6-v2` weights directly from your own server with no third-party model CDN requests:

```bash
npm run fetch:model
```

Weights are staged under `public/models/` (gitignored) and split into `<= 16 MB` shards for proxy and mobile compatibility. For containers, pass `--build-arg FETCH_LOCAL_MODEL=true` or mount `/app/public/models:ro` at runtime.

## Custom Knowledge Packs

OffgridPWA includes a sample **Field Operations & Policy Handbook** (`src/data/starterPack.json`) with 15 active and 2 superseded guides across 5 categories. Replace it with your organization's content in two ways:

1. **Admin Console (`/admin` -> Policy Library):** Define custom topic categories, upload `.pdf`, `.png`, `.jpg`, `.webp`, `.md`, `.txt`, `.csv`, or `.json` files, mark superseded policies, and publish updates live over SSE.
2. **CLI Compiler (`npm run pack:build`):**

```bash
npm run pack:build -- \
  --input ./org-policies \
  --output ./org-pack \
  --name "Operations Policy Manual" \
  --version "2026.1.0"

KNOWLEDGE_PACK_DIR=./org-pack npm start
```

See [docs/KNOWLEDGE_PACKS.md](docs/KNOWLEDGE_PACKS.md) for directory layout, YAML frontmatter, and `pack.config.json` options.

## Configuration Overview

Complete variable documentation is in [`.env.example`](.env.example). Core production variables:

| Variable | Purpose | Default |
|---|---|---|
| `PORT` / `HOST` | HTTP bind port and interface | `8080` / `0.0.0.0` |
| `AUTH_MODE` | `local` \| `oauth` \| `iap` (production fails closed if omitted) | `local` (dev) / `oauth` or `iap` (prod) |
| `AUTH_SECRET` | `>= 32`-byte random key for AES-256-GCM session cookies and CSRF | Required in prod with `oauth` |
| `PUBLIC_URL` | Canonical HTTPS origin (e.g. `https://offgridpwa.example.org`) | Required in prod with `oauth` |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | Generic OpenID Connect provider credentials | — |
| `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET` | Google OAuth 2.0 shorthand | — |
| `OAUTH_ALLOWED_DOMAINS` / `OAUTH_ALLOWED_EMAILS` | Domain and/or explicit email allowlists | — |
| `ADMIN_AUTH_MODE` | `db-rbac` \| `iap-rbac` \| `session-token` \| `bypass-prepared` | `db-rbac` (prod) |
| `ADMIN_SEED_EMAILS` | Comma-separated bootstrap `super_admin` emails | — |
| `AI_PROVIDER` | `auto` \| `offline-only` \| `gemini` \| `vertex` \| `openai-compatible` | `auto` |
| `GEMINI_API_KEY` | Google Gemini API key | — |
| `OPENAI_COMPAT_BASE_URL` / `OPENAI_COMPAT_MODEL` | OpenAI, Ollama, vLLM, LiteLLM, or Azure OpenAI endpoint | — |
| `DATABASE_URL` | Standard PostgreSQL 16 connection string (`sslmode` auto-detected) | Local `DATA_DIR` fallback |
| `KNOWLEDGE_PACK_DIR` | Directory produced by `npm run pack:build` | Built-in starter pack |
| `TRUST_PROXY` | Set `true` behind a trusted reverse proxy for `X-Forwarded-*` | `false` |

## Documentation

- [Architecture & PWA Internals](docs/ARCHITECTURE.md)
- [Custom Knowledge Packs](docs/KNOWLEDGE_PACKS.md)
- [Production Deployment Guide](docs/DEPLOYMENT.md)
- [Security Policy](SECURITY.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## License

Apache License 2.0 — see [LICENSE](LICENSE).
