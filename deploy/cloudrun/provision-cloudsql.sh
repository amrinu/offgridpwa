#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# OffgridPWA — Parameterized Cloud SQL (PostgreSQL 16) Provisioning Template
#
# Required env vars:
#   GCP_PROJECT_ID    Your Google Cloud project ID
# Optional env vars:
#   GCP_REGION        Region (default: us-central1)
#   INSTANCE_NAME     Cloud SQL instance name (default: offgridpwa-db)
#   DB_NAME           Database name (default: offgridpwa)
#   DB_USER           Application DB user (default: offgridpwa)
#   DB_SECRET_NAME    Secret Manager secret name (default: offgridpwa-db-password)
# ==============================================================================

PROJECT_ID="${GCP_PROJECT_ID:?Set GCP_PROJECT_ID before running provision-cloudsql.sh}"
REGION="${GCP_REGION:-us-central1}"
INSTANCE_NAME="${INSTANCE_NAME:-offgridpwa-db}"
DB_NAME="${DB_NAME:-offgridpwa}"
DB_USER="${DB_USER:-offgridpwa}"
DB_SECRET_NAME="${DB_SECRET_NAME:-offgridpwa-db-password}"

echo "[cloudsql] Enabling sqladmin and secretmanager APIs..."
gcloud services enable sqladmin.googleapis.com secretmanager.googleapis.com --project="${PROJECT_ID}"

if ! gcloud sql instances describe "${INSTANCE_NAME}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  echo "[cloudsql] Creating PostgreSQL 16 instance '${INSTANCE_NAME}' in ${REGION}..."
  gcloud sql instances create "${INSTANCE_NAME}" \
    --project="${PROJECT_ID}" \
    --region="${REGION}" \
    --database-version=POSTGRES_16 \
    --tier=db-f1-micro \
    --storage-size=10GB \
    --storage-auto-increase \
    --backup-start-time=18:00
fi

if ! gcloud sql databases describe "${DB_NAME}" --instance="${INSTANCE_NAME}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  echo "[cloudsql] Creating database '${DB_NAME}'..."
  gcloud sql databases create "${DB_NAME}" --instance="${INSTANCE_NAME}" --project="${PROJECT_ID}"
fi

if ! gcloud secrets describe "${DB_SECRET_NAME}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  DB_PASSWORD="$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 28)"
  printf '%s' "${DB_PASSWORD}" | gcloud secrets create "${DB_SECRET_NAME}" \
    --project="${PROJECT_ID}" \
    --replication-policy="automatic" \
    --data-file=-
  gcloud sql users create "${DB_USER}" \
    --instance="${INSTANCE_NAME}" \
    --project="${PROJECT_ID}" \
    --password="${DB_PASSWORD}" 2>/dev/null || \
  gcloud sql users set-password "${DB_USER}" \
    --instance="${INSTANCE_NAME}" \
    --project="${PROJECT_ID}" \
    --password="${DB_PASSWORD}"
else
  echo "[cloudsql] Secret '${DB_SECRET_NAME}' already exists; keeping existing password intact."
fi

CONNECTION_NAME="$(gcloud sql instances describe "${INSTANCE_NAME}" --project="${PROJECT_ID}" --format='value(connectionName)')"
echo "[cloudsql] Provisioned ${CONNECTION_NAME} (db=${DB_NAME}, user=${DB_USER}, secret=${DB_SECRET_NAME})"
