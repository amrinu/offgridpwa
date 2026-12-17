# Production Deployment Guide

OffgridPWA builds into a self-contained Node.js 20 server (`dist/server/index.mjs`) and static PWA client (`dist/client/`). It runs as a single container backed by PostgreSQL 16 or local persistent disk (`DATA_DIR`).

## 1. Docker Compose

```bash
cp .env.example .env
```

Set production values in `.env`:

```env
AUTH_MODE=oauth
ADMIN_AUTH_MODE=db-rbac
ADMIN_SEED_EMAILS=admin@example.org
AUTH_SECRET=<output of `openssl rand -hex 32`>
PUBLIC_URL=https://offgridpwa.example.org
TRUST_PROXY=true
POSTGRES_PASSWORD=<strong random password>

# Configure Generic OIDC or Google OAuth 2.0
OIDC_ISSUER=https://idp.example.org/realms/main
OIDC_CLIENT_ID=offgridpwa-web
OIDC_CLIENT_SECRET=<secret>
OIDC_PROVIDER_NAME=Organization SSO
OAUTH_ALLOWED_DOMAINS=example.org

# Configure a cloud AI provider, or use offline-only
AI_PROVIDER=gemini
GEMINI_API_KEY=<api-key>
```

Deploy behind a TLS-terminating reverse proxy (Caddy, Nginx, Traefik, or cloud load balancer):

```bash
docker compose up -d --build
```

Verify probes:

```bash
curl -fsS https://offgridpwa.example.org/healthz
curl -fsS https://offgridpwa.example.org/readyz
```

## 2. Cloud AI Providers

### Offline-Only (No Cloud API Keys)
```env
AI_PROVIDER=offline-only
```
Run `npm run fetch:model` (or build with `--build-arg FETCH_LOCAL_MODEL=true`) so browsers download quantized Gemma 3 1B-IT shards directly from your server.

### Google Gemini API
```env
AI_PROVIDER=gemini
GEMINI_API_KEY=<key>
GEMINI_MODEL=gemini-2.5-flash-lite
GEMINI_FALLBACK_MODEL=gemini-2.0-flash-lite
```

### OpenAI-Compatible Endpoints (OpenAI, Ollama, vLLM, LiteLLM, Azure OpenAI)
```env
AI_PROVIDER=openai-compatible
OPENAI_COMPAT_BASE_URL=https://api.openai.com/v1
OPENAI_COMPAT_API_KEY=<key>
OPENAI_COMPAT_MODEL=gpt-4o-mini
OPENAI_COMPAT_FALLBACK_MODEL=gpt-4o-mini
```

### Google Cloud Vertex AI (Workload Identity ADC)
```env
AI_PROVIDER=vertex
GCP_PROJECT_ID=<gcp-project-id>
VERTEX_LOCATION=global
VERTEX_MODEL=gemini-2.5-flash-lite
```

## 3. Authentication Providers

### Generic OpenID Connect (Okta, Microsoft Entra ID, Keycloak, Auth0, Authentik)
Register redirect URI `<PUBLIC_URL>/api/auth/callback`:

```env
AUTH_MODE=oauth
PUBLIC_URL=https://offgridpwa.example.org
AUTH_SECRET=<32+ random bytes>
OIDC_ISSUER=https://your-tenant.example.com/oauth2/default
OIDC_CLIENT_ID=<client-id>
OIDC_CLIENT_SECRET=<client-secret>
OIDC_PROVIDER_NAME=Single Sign-On
OAUTH_ALLOWED_DOMAINS=example.org
```

To restrict access strictly to named users instead of whole domains, leave `OAUTH_ALLOWED_DOMAINS` blank and set `OAUTH_ALLOWED_EMAILS=alice@example.org,bob@example.org`.

### Google OAuth 2.0
Register redirect URI `<PUBLIC_URL>/api/auth/callback`:

```env
AUTH_MODE=oauth
PUBLIC_URL=https://offgridpwa.example.org
AUTH_SECRET=<32+ random bytes>
GOOGLE_OAUTH_CLIENT_ID=<id>.apps.googleusercontent.com
GOOGLE_OAUTH_CLIENT_SECRET=<secret>
OAUTH_ALLOWED_DOMAINS=example.org
```

### Google Cloud Run + Cloud IAP + Cloud SQL
Parameterized shell templates are provided under `deploy/cloudrun/`:

```bash
export GCP_PROJECT_ID="<gcp-project-id>"
export GCP_REGION="us-central1"
export ADMIN_SEED_EMAILS="admin@example.org"
export PUBLIC_URL="https://offgridpwa.example.org"

bash deploy/cloudrun/provision-cloudsql.sh
bash deploy/cloudrun/deploy.sh
SERVICE_URL="https://offgridpwa.example.org" bash deploy/cloudrun/verify-iap.sh
```

## 4. Database & Migrations

- **PostgreSQL 16 (`DATABASE_URL`):** Supports Docker Postgres, Cloud SQL, RDS, Supabase, Neon, and Azure Flexible Server. TLS is enabled automatically when `?sslmode=require`, `verify-ca`, or `verify-full` is present, or when `DB_SSL=true`.
- **Startup migrations:** Tables (`chat_interactions`, `interaction_feedback`, `admin_users`, `admin_audit_logs`, `app_state_snapshots`) are created idempotently inside a PostgreSQL advisory transaction lock. Reference DDL is in [deploy/postgres/schema.sql](../deploy/postgres/schema.sql).
- **Single-node local storage:** Omit `DATABASE_URL` and set `DATA_DIR=/app/data` to persist snapshots and telemetry as atomic `0600` JSON files on disk.
