#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# OffgridPWA — Cloud Run Deployment & Health Verification Script
#
# Required env vars:
#   SERVICE_URL   Deployed HTTPS URL (e.g. https://offgridpwa.example.org)
# ==============================================================================

SERVICE_URL="${SERVICE_URL:?Set SERVICE_URL before running verify-iap.sh}"
SERVICE_URL="${SERVICE_URL%/}"

echo "[verify] Checking liveness probe (${SERVICE_URL}/healthz)..."
HEALTH_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' "${SERVICE_URL}/healthz")"
echo "  /healthz -> HTTP ${HEALTH_STATUS}"
[[ "${HEALTH_STATUS}" == "200" ]]

echo "[verify] Checking readiness probe (${SERVICE_URL}/readyz)..."
READY_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' "${SERVICE_URL}/readyz")"
echo "  /readyz -> HTTP ${READY_STATUS}"
[[ "${READY_STATUS}" == "200" ]]

echo "[verify] Confirming unauthenticated /api/me fails closed (401 or 302)..."
UNAUTH_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' "${SERVICE_URL}/api/me")"
echo "  /api/me (unauthenticated) -> HTTP ${UNAUTH_STATUS}"
[[ "${UNAUTH_STATUS}" == "401" || "${UNAUTH_STATUS}" == "302" ]]

echo "[verify] All health and fail-closed auth checks passed."
