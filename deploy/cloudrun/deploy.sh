#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# OffgridPWA — Parameterized Google Cloud Run Deployment Template
# All project IDs, domains, emails, and secrets are supplied via environment variables.
#
# Required env vars:
#   GCP_PROJECT_ID     Your Google Cloud project ID
#   ADMIN_SEED_EMAILS  Comma-separated initial Super Admin email(s)
# Optional env vars:
#   GCP_REGION         Cloud Run region (default: us-central1)
#   SERVICE_NAME       Cloud Run service name (default: offgridpwa)
#   AUTH_MODE          oauth | iap (default: oauth)
#   AI_PROVIDER        auto | offline-only | gemini | vertex | openai-compatible (default: vertex)
#   PUBLIC_URL         Canonical HTTPS origin of the service
#   CLOUDSQL_INSTANCE  Optional Cloud SQL instance connection name (project:region:instance)
# ==============================================================================

PROJECT_ID="${GCP_PROJECT_ID:?Set GCP_PROJECT_ID before running deploy.sh}"
REGION="${GCP_REGION:-us-central1}"
SERVICE_NAME="${SERVICE_NAME:-offgridpwa}"
AR_REPO="${AR_REPO:-offgridpwa}"
AUTH_MODE="${AUTH_MODE:-oauth}"
AI_PROVIDER="${AI_PROVIDER:-vertex}"
ADMIN_AUTH_MODE="${ADMIN_AUTH_MODE:-db-rbac}"
ADMIN_SEED_EMAILS="${ADMIN_SEED_EMAILS:?Set ADMIN_SEED_EMAILS before running deploy.sh}"
OAUTH_ALLOWED_DOMAINS="${OAUTH_ALLOWED_DOMAINS:-}"
OAUTH_ALLOWED_EMAILS="${OAUTH_ALLOWED_EMAILS:-}"
IMAGE_TAG="${IMAGE_TAG:-$(date +%Y%m%d-%H%M%S)}"
IMAGE_URI="${REGION}-docker.pkg.dev/${PROJECT_ID}/${AR_REPO}/${SERVICE_NAME}:${IMAGE_TAG}"

echo "[deploy] Ensuring Artifact Registry repository '${AR_REPO}' exists..."
if ! gcloud artifacts repositories describe "${AR_REPO}" \
  --project="${PROJECT_ID}" \
  --location="${REGION}" >/dev/null 2>&1; then
  gcloud artifacts repositories create "${AR_REPO}" \
    --project="${PROJECT_ID}" \
    --repository-format=docker \
    --location="${REGION}" \
    --description="Container repository for OffgridPWA PWA"
fi

echo "[deploy] Building container image ${IMAGE_URI} via Cloud Build..."
gcloud builds submit \
  --project="${PROJECT_ID}" \
  --tag="${IMAGE_URI}" \
  .

ENV_VARS=(
  "NODE_ENV=production"
  "AUTH_MODE=${AUTH_MODE}"
  "ADMIN_AUTH_MODE=${ADMIN_AUTH_MODE}"
  "ADMIN_SEED_EMAILS=${ADMIN_SEED_EMAILS}"
  "AI_PROVIDER=${AI_PROVIDER}"
  "GCP_PROJECT_ID=${PROJECT_ID}"
  "VERTEX_LOCATION=${VERTEX_LOCATION:-global}"
)

if [[ -n "${OAUTH_ALLOWED_DOMAINS}" ]]; then
  ENV_VARS+=("OAUTH_ALLOWED_DOMAINS=${OAUTH_ALLOWED_DOMAINS}")
fi
if [[ -n "${OAUTH_ALLOWED_EMAILS}" ]]; then
  ENV_VARS+=("OAUTH_ALLOWED_EMAILS=${OAUTH_ALLOWED_EMAILS}")
fi
if [[ -n "${PUBLIC_URL:-}" ]]; then
  ENV_VARS+=("PUBLIC_URL=${PUBLIC_URL}")
fi

# Use '|' delimiter so comma-separated values (e.g., ADMIN_SEED_EMAILS) pass cleanly to gcloud
ENV_VARS_ARG="^|^$(IFS='|'; echo "${ENV_VARS[*]}")"

DEPLOY_ARGS=(
  run deploy "${SERVICE_NAME}"
  --project="${PROJECT_ID}"
  --region="${REGION}"
  --image="${IMAGE_URI}"
  --memory=1Gi
  --cpu=2
  --min-instances=0
  --max-instances=5
  --concurrency=80
  --set-env-vars="${ENV_VARS_ARG}"
)

if [[ -n "${CLOUDSQL_INSTANCE:-}" ]]; then
  DEPLOY_ARGS+=(--add-cloudsql-instances="${CLOUDSQL_INSTANCE}")
fi

echo "[deploy] Deploying ${SERVICE_NAME} to Cloud Run (${REGION})..."
gcloud "${DEPLOY_ARGS[@]}"

SERVICE_URL="$(gcloud run services describe "${SERVICE_NAME}" --project="${PROJECT_ID}" --region="${REGION}" --format='value(status.url)')"
echo "[deploy] Live URL: ${SERVICE_URL}"
echo "[deploy] Verify liveness:  curl -sS ${SERVICE_URL}/healthz"
echo "[deploy] Verify readiness: curl -sS ${SERVICE_URL}/readyz"
