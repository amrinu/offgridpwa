import type { Sql } from 'postgres';

const PRIMARY_STATE_KEY = 'primary';

export async function loadAdminSnapshotFromDb<T>(sql: Sql): Promise<T | null> {
  const rows = await sql`
    SELECT snapshot_json
    FROM app_state_snapshots
    WHERE state_key = ${PRIMARY_STATE_KEY}
    LIMIT 1
  `;
  if (rows.length === 0) return null;
  const raw = rows[0]?.snapshot_json;
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  return raw as T;
}

let snapshotWriteQueue: Promise<void> = Promise.resolve();

export async function saveAdminSnapshotToDb(
  sql: Sql,
  snapshot: unknown,
  revision: number,
  updatedByEmail?: string | null
): Promise<void> {
  const payload = JSON.stringify(snapshot);
  const safeRevision = Math.max(1, Math.round(revision));
  const actor = updatedByEmail ? updatedByEmail.trim().toLowerCase().slice(0, 254) : null;

  const task = snapshotWriteQueue.then(async () => {
    await sql`
      INSERT INTO app_state_snapshots (
        state_key, schema_version, revision, snapshot_json, updated_by_email, updated_at
      )
      VALUES (
        ${PRIMARY_STATE_KEY},
        1,
        ${safeRevision},
        ${payload}::text::jsonb,
        ${actor},
        NOW()
      )
      ON CONFLICT (state_key) DO UPDATE SET
        schema_version = EXCLUDED.schema_version,
        revision = EXCLUDED.revision,
        snapshot_json = EXCLUDED.snapshot_json,
        updated_by_email = EXCLUDED.updated_by_email,
        updated_at = NOW()
      WHERE app_state_snapshots.revision <= EXCLUDED.revision
    `;
  });
  snapshotWriteQueue = task.catch(() => {});
  await task;
}
