# Architecture & PWA Internals

OffgridPWA pairs a zero-CDN React 19 Progressive Web App with a dependency-light Node.js 20 server built directly on `node:http`. Both online and offline execution share the same retrieval, policy-filtering, and guardrail logic so answers stay consistent regardless of connectivity.

## System Topology

```mermaid
flowchart LR
  subgraph PWA["Client PWA (Browser / Installed Standalone)"]
    direction TB
    Boot["boot.js<br/>Pre-paint theme &amp; brand CSS"]
    Shell["React 19 Shell<br/>Chat · Policy Reader · Admin Console"]
    SW["Service Worker (sw.js)<br/>2-build atomic precache"]
    Worker["AI Web Worker<br/>BM25F + MiniLM RRF<br/>Gemma 3 1B-IT (q4)"]
    Store["Browser Storage<br/>OPFS Vault · Gemma Shards<br/>Outbox · localStorage"]
    Boot --> Shell
    Shell <--> Worker
    Shell <--> Store
    Worker <--> Store
    Shell --- SW
  end

  subgraph Edge["HTTP &amp; Security Boundary (server/index.ts)"]
    direction TB
    Health["/healthz · /readyz"]
    L1["Layer 1: Optional Cloud IAP<br/>ES256 JWT + audience check"]
    L2["Layer 2: OAuth 2.0 / OIDC<br/>PKCE S256 + AES-256-GCM cookie"]
    L3["Layer 3: Session, CSRF &amp; Rate Limits<br/>Same-origin + Sec-Fetch-Site + bounded windows"]
    L1 --> L2 --> L3
  end

  subgraph Services["Server Modules"]
    direction TB
    Chat["Hybrid Chat &amp; RAG<br/>(hybridChat.ts + aiProvider.ts)"]
    Admin["Admin API &amp; RBAC<br/>(adminStore.ts + rbacStore.ts)"]
    Stream["Pack Streamer &amp; SSE<br/>(corpusStreamer.ts + updateManifest.ts)"]
    Tel["Telemetry &amp; Feedback<br/>(telemetryStore.ts)"]
  end

  subgraph Data["External &amp; Storage Backends"]
    direction TB
    PG["PostgreSQL 16 / Local DATA_DIR"]
    CloudAI["Gemini / OpenAI-Compat / Vertex / None"]
    Packs["Starter Pack or KNOWLEDGE_PACK_DIR"]
  end

  Shell <-->|"HTTPS / SSE / Range"| Edge
  L3 --> Services
  Chat --> CloudAI
  Admin --> PG
  Tel --> PG
  Stream --> Packs
```

## PWA Lifecycle & Offline Design

### 1. Pre-Paint Bootstrap (`public/boot.js`)
Before React mounts, `boot.js` reads cached theme and organization branding tokens from `localStorage`, validates CSS color syntax and `data:image/` icon payloads, and writes custom properties onto `<html>`. This prevents light/dark flash and preserves custom branding while offline.

### 2. Service Worker Caching Boundaries (`public/sw.js`)
The build step (`scripts/inject-sw-manifest.mjs`) hashes the client bundle and injects a deterministic `CACHE_VERSION` and precache list into `dist/client/sw.js`.
- **2-build atomic retention:** `activate` retains the current and immediately preceding `offgridpwa-shell-*` caches (`KEEP_BUILDS = 2`) and removes older shell caches. `transformers-cache` and OPFS directories are never touched during shell rotation.
- **Controlled updates:** Subsequent SW versions remain in `waiting` until the user confirms an update (`SKIP_WAITING`). Same-origin checks guard all `message` handlers.
- **Strict API isolation:** Only five lightweight offline-needed JSON endpoints (`/api/kb/manifest`, `/api/gemma-shards/manifest`, `/api/workspace/state`, `/api/admin/state`, `/api/updates/manifest`) use network-first with cache fallback, and cached workspace entries are purged immediately on `401`, `403`, or sign-out (`CLEAR_AUTH_CACHES`). All other `/api/*` paths — including `/api/auth/*`, `/api/me`, `/api/updates/stream`, `/api/admin/telemetry*`, `/api/admin/users`, `/api/admin/audit-logs`, and `/api/admin/backup` — bypass the Service Worker completely.
- **Asset integrity:** Static cache writes reject HTML error pages returned for `.js`, `.css`, or `.wasm` requests.

### 3. OPFS Vault & Resumable Model Storage (`src/storage/opfsVault.ts`, `src/lib/gemmaResumeHelper.ts`)
- **Topic packs (`.ogpack`):** Server `corpusStreamer.ts` builds deterministic NDJSON packs per topic category supporting `HEAD`, `Range`, and SHA-256 verification. Clients download only changed shards into OPFS (`offgridpwa-vault-v1`) and preserve prior valid shards if a refresh fails mid-flight.
- **On-device Gemma 3 (`q4`):** Quantized weights (~860 MB) are split into `<= 16 MB` chunks (`scripts/fetch-local-model.mjs`), downloaded into `partial/part-XX.bin` with `resume-state.json`, and atomically assembled into OPFS (`offgridpwa-gemma3-weights`). Downloads survive tab closes, weak links, and screen lock (with Screen Wake Lock while active).
- **WebGPU resilience (`src/lib/webgpuRecovery.ts`):** If WebGPU throws `Device is lost` or buffer download errors during inference, the worker quarantines WebGPU locally and seamlessly retries the turn on WASM SIMD.

### 4. Dedicated AI Web Worker (`src/worker/`)
- **Hybrid retrieval (`retrievalEngine.ts`):** Combines BM25F lexical scoring with 384-dimensional cosine embeddings (`all-MiniLM-L6-v2` INT8) via Reciprocal Rank Fusion (RRF), plus script/language detection across major global languages.
- **Dynamic scope guardrails (`intentGuardrail.ts`):** Derives domain boundaries from the active Knowledge Pack's categories and policies. Supports `warm-smart-pivot`, `strict-refusal`, and `open` modes.
- **Active-only policy enforcement:** `isPolicySectionActiveForRag()` is shared between client and server. Only policies with `enabled !== false && policyStatus === 'active'` enter retrieval. Superseded policies stay visible in Admin for audit trails without leaking outdated guidance into answers.

## Five Independent Update Planes

Updates propagate over a single SSE stream (`/api/updates/stream`) plus cross-tab `BroadcastChannel` synchronization without forcing full reloads or redownloading unchanged weights:

1. **App Shell (`sw.js`):** New client bundle hash triggers a controlled update prompt on both `/` and `/admin`.
2. **Knowledge Base (`kbRevision`):** Policy edits, category updates, or supersessions hot-reload the worker retrieval index in place.
3. **Branding (`brandingRevision`):** Organization name, sanitized logo, WCAG AA accent color, banner notice, and starter prompts apply immediately and persist offline.
4. **Offline Topic Packs (`shardRevisions`):** Bumping a topic shard invalidates only that pack's OPFS file.
5. **On-Device Model (`gemma-3-1b-it-ONNX`):** Managed independently from app shell releases.

Separately, authenticated admins receive `event: telemetry_updated` notifications over `/api/updates/stream` (never emitted to non-admin clients), paired with silent 5-second background polling for multi-instance deployments so `/admin` -> **Usage & Feedback** updates live without manual refresh.

## Request & Security Pipeline

1. **Pre-auth probes:** `GET|HEAD /healthz` (liveness) and `GET|HEAD /readyz` (draining state + PostgreSQL `SELECT 1`) execute before auth middleware with `Cache-Control: no-store`.
2. **Authentication:**
   - `AUTH_MODE=iap`: Cryptographically verifies Google Cloud IAP ES256 JWTs (`IAP_AUDIENCE` fail-closed) with optional Layer-2 OIDC binding.
   - `AUTH_MODE=oauth`: Confidential OAuth 2.0 / OIDC client supporting `.well-known/openid-configuration` discovery, strict `iss`/`aud`/`azp`/`nbf`/`exp` verification, PKCE `S256`, replay-tracked `state`/`nonce`, SSRF-filtered outbound endpoints, and HKDF + `AES-256-GCM` sealed `HttpOnly` cookies (`__Host-offgridpwa_session` over HTTPS).
   - `AUTH_MODE=local`: Development-only local identity; production (`NODE_ENV=production`) fails closed if `AUTH_MODE` is omitted.
3. **Mutation & DoS controls:**
   - Same-origin validation (`Origin` / `Referer` / `Sec-Fetch-Site`) anchored to `PUBLIC_URL` on all state-mutating API requests, plus timing-safe `X-OffgridPWA-CSRF` on logout.
   - Prototype-pollution and nesting-depth (`<= 32`) safe JSON parsing (`server/safeJson.ts`), bounded body sizes, bounded sliding-window rate limiters (`server/rateLimiter.ts`), and global/per-principal SSE caps with live RBAC revocation.
   - Role-based Admin capabilities (`super_admin`, `editor`, `auditor`) with transactional advisory locks (`pg_advisory_xact_lock`) preventing last-admin lockout races.

## Graceful Shutdown

On `SIGTERM` or `SIGINT`, the server executes an ordered drain:
1. Switches `/readyz` to HTTP `503` so load balancers stop sending traffic.
2. Closes open SSE update streams (`sseBroadcaster.closeAll()`).
3. Aborts active upstream cloud AI streams.
4. Stops accepting new connections and closes idle keep-alive sockets.
5. Drains the PostgreSQL pool (`sql.end({ timeout: 5 })`) before exiting.
