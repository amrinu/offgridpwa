# Changelog

All notable changes to OffgridPWA are documented here. This project follows [Semantic Versioning](https://semver.org/).

## [1.0.0] — 2026-12-17

### Initial Release
- **Offline-First PWA Architecture:** Installable React 19 PWA with 2-build atomic Service Worker caching (`public/sw.js`), strict dynamic API cache isolation, Window Controls Overlay support, OPFS `.ogpack` topic vault, resumable 16 MB on-device Gemma 3 1B-IT shards, and automatic WebGPU-to-WASM fallback.
- **Pluggable Knowledge Packs:** Dynamic `TopicCategory[]` taxonomy, active vs. superseded policy exclusion, built-in Field Operations & Policy Handbook sample pack (15 active + 2 superseded guides across 5 categories), runtime `KNOWLEDGE_PACK_DIR` loading, live Admin Console editing, and CLI compiler (`npm run pack:build`).
- **Pluggable AI Providers:** Supports `offline-only`, Google Gemini API, Google Vertex AI, and OpenAI-compatible endpoints (OpenAI, Ollama, vLLM, LiteLLM, Azure OpenAI) with hybrid server-side RAG and streaming SSE responses.
- **Authentication & RBAC:** Supports `local`, Google OAuth 2.0 / generic OIDC discovery (PKCE S256, AES-256-GCM cookies, SSRF-checked endpoints), and Google Cloud IAP (ES256), with PostgreSQL-backed RBAC (`super_admin`, `editor`, `auditor`) and audit logs.
- **Production Operations:** Pre-auth `/healthz` and `/readyz` probes, graceful `SIGTERM`/`SIGINT` draining, bounded sliding-window rate limiters, same-origin CSRF enforcement, redacted structured JSON logging, PostgreSQL 16 migrations, Docker Compose stack, and parameterized Cloud Run deployment templates.
