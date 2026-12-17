import type { Sql } from 'postgres';

export interface SeedAdminSpec {
  email: string;
  displayName: string;
  department: string;
  notes: string;
}

/**
 * Zero hardcoded personal or organizational emails in open-source code.
 * Initial Super Admins are provisioned exclusively via `ADMIN_SEED_EMAILS` (or `ADMIN_ALLOWED_EMAILS`).
 */
export const DEFAULT_STARTER_ADMINS: readonly SeedAdminSpec[] = [];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeAdminEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 254 || /[\r\n\0|<>]/.test(cleaned)) return null;
  if (!EMAIL_RE.test(cleaned)) return null;
  return cleaned;
}

export function resolveSeedAdmins(seedCsv?: string): SeedAdminSpec[] {
  const byEmail = new Map<string, SeedAdminSpec>();
  for (const seed of DEFAULT_STARTER_ADMINS) {
    byEmail.set(seed.email, { ...seed });
  }
  if (seedCsv) {
    for (const part of seedCsv.split(',')) {
      const email = normalizeAdminEmail(part);
      if (email && !byEmail.has(email)) {
        const local = email.split('@')[0] || email;
        byEmail.set(email, {
          email,
          displayName: local,
          department: email.split('@')[1] || '',
          notes: 'Bootstrap Super Admin',
        });
      }
    }
  }
  return Array.from(byEmail.values());
}

const MIGRATION_LOCK_KEY = 77420261;

export async function ensureDatabaseSchema(
  sql: Sql,
  options: { seedEmailsCsv?: string } = {}
): Promise<void> {
  const seeds = resolveSeedAdmins(options.seedEmailsCsv);

  // Serialize schema creation + seeding across concurrent container cold starts
  await sql.begin(async (tx) => {
    const q = tx as unknown as Sql;
    await q`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_KEY})`;
    await q.unsafe(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version     INTEGER PRIMARY KEY,
        name        TEXT NOT NULL,
        applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS chat_interactions (
        id                    BIGSERIAL PRIMARY KEY,
        event_id              TEXT NOT NULL UNIQUE,
        thread_id             TEXT,
        turn_index            INTEGER NOT NULL DEFAULT 1 CHECK (turn_index >= 1),

        user_email            TEXT,
        user_name             TEXT,
        user_domain           TEXT,
        auth_provider         TEXT,

        question_text         TEXT NOT NULL,
        question_normalized   TEXT NOT NULL,
        category_filter       TEXT NOT NULL DEFAULT 'all',
        matched_category      TEXT NOT NULL DEFAULT 'all',
        detected_language     TEXT NOT NULL DEFAULT 'English',
        intent_tier           TEXT NOT NULL DEFAULT 'in-scope'
                                CHECK (intent_tier IN ('in-scope', 'smalltalk', 'out-of-scope')),

        response_text         TEXT,
        response_status       TEXT NOT NULL DEFAULT 'ok'
                                CHECK (response_status IN ('ok', 'error', 'refused')),
        error_message         TEXT,
        cited_documents       TEXT[] NOT NULL DEFAULT '{}',
        citations_json        JSONB NOT NULL DEFAULT '[]'::jsonb,
        follow_up_prompts     TEXT[] NOT NULL DEFAULT '{}',

        execution_mode        TEXT NOT NULL DEFAULT 'cloud-hybrid'
                                CHECK (execution_mode IN ('cloud-hybrid', 'local-offline', 'auto-failover')),
        engine_tier           TEXT,
        model_label           TEXT NOT NULL,
        compute_backend       TEXT,
        routing_mode          TEXT,
        grounding_mode        TEXT,
        response_length_mode  TEXT,
        latency_ms            INTEGER NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
        tokens_generated      INTEGER,
        tokens_per_sec        NUMERIC(10, 2),
        network_bytes_used    INTEGER,
        top_retrieval_score   NUMERIC(10, 4),
        origin_offline        BOOLEAN NOT NULL DEFAULT FALSE,
        failover_from_cloud   BOOLEAN NOT NULL DEFAULT FALSE,
        offline_packs_mounted INTEGER NOT NULL DEFAULT 0,
        kb_revision           INTEGER,
        app_version           TEXT,
        device_platform       TEXT,
        is_installed_pwa      BOOLEAN,

        asked_at              TIMESTAMPTZ NOT NULL,
        synced_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_chat_interactions_asked_at
        ON chat_interactions (asked_at DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_interactions_user_email
        ON chat_interactions (user_email, asked_at DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_interactions_category
        ON chat_interactions (matched_category, asked_at DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_interactions_origin_offline
        ON chat_interactions (origin_offline, asked_at DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_interactions_exec_mode
        ON chat_interactions (execution_mode, asked_at DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_interactions_qnorm
        ON chat_interactions (question_normalized);
      CREATE INDEX IF NOT EXISTS idx_chat_interactions_thread
        ON chat_interactions (thread_id, turn_index);
      CREATE INDEX IF NOT EXISTS idx_chat_interactions_response_status
        ON chat_interactions (response_status, asked_at DESC);

      CREATE TABLE IF NOT EXISTS interaction_feedback (
        id                  BIGSERIAL PRIMARY KEY,
        event_id            TEXT NOT NULL UNIQUE
                              REFERENCES chat_interactions(event_id) ON DELETE CASCADE,
        rating              TEXT NOT NULL CHECK (rating IN ('up', 'down')),
        reason_category     TEXT,
        note                TEXT,
        submitted_by_email  TEXT,
        submitted_by_name   TEXT,
        submitted_offline   BOOLEAN NOT NULL DEFAULT FALSE,
        submitted_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),

        review_status       TEXT NOT NULL DEFAULT 'open'
                              CHECK (review_status IN ('open', 'in_review', 'resolved', 'dismissed')),
        review_note         TEXT,
        reviewed_by_email   TEXT,
        reviewed_at         TIMESTAMPTZ,
        updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_interaction_feedback_rating
        ON interaction_feedback (rating, submitted_at DESC);
      CREATE INDEX IF NOT EXISTS idx_interaction_feedback_review
        ON interaction_feedback (review_status, rating, submitted_at DESC);

      CREATE TABLE IF NOT EXISTS admin_users (
        email                 TEXT PRIMARY KEY,
        display_name          TEXT NOT NULL DEFAULT '',
        role                  TEXT NOT NULL
                                CHECK (role IN ('super_admin', 'editor', 'auditor')),
        is_active             BOOLEAN NOT NULL DEFAULT TRUE,
        is_seed               BOOLEAN NOT NULL DEFAULT FALSE,
        department            TEXT,
        notes                 TEXT,
        assigned_by_email     TEXT NOT NULL,
        created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_admin_access_at  TIMESTAMPTZ
      );

      CREATE INDEX IF NOT EXISTS idx_admin_users_active_role
        ON admin_users (is_active, role, email);

      CREATE TABLE IF NOT EXISTS admin_audit_logs (
        id            BIGSERIAL PRIMARY KEY,
        actor_email   TEXT NOT NULL,
        actor_role    TEXT NOT NULL,
        action        TEXT NOT NULL,
        target_type   TEXT NOT NULL,
        target_id     TEXT,
        summary       TEXT NOT NULL,
        metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_at
        ON admin_audit_logs (created_at DESC);

      CREATE TABLE IF NOT EXISTS app_state_snapshots (
        state_key         TEXT PRIMARY KEY,
        schema_version    INTEGER NOT NULL DEFAULT 1,
        revision          INTEGER NOT NULL DEFAULT 1,
        snapshot_json     JSONB NOT NULL,
        updated_by_email  TEXT,
        updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    for (const seed of seeds) {
      await q`
        INSERT INTO admin_users (
          email, display_name, role, is_active, is_seed, department, notes, assigned_by_email
        )
        VALUES (
          ${seed.email},
          ${seed.displayName},
          'super_admin',
          TRUE,
          TRUE,
          ${seed.department},
          ${seed.notes},
          'system-bootstrap'
        )
        ON CONFLICT (email) DO NOTHING
      `;
    }

    await q`
      INSERT INTO schema_migrations (version, name)
      VALUES (1, 'initial_offgridpwa_schema')
      ON CONFLICT (version) DO NOTHING
    `;
  });
}
