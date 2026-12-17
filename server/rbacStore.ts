import type { Sql } from 'postgres';
import type {
  AdminAuditLogEntry,
  AdminRole,
  AdminUserRecord,
  StorageBackendKind,
} from '../src/types';
import { normalizeAdminEmail, resolveSeedAdmins } from './db/schema';

export const VALID_ADMIN_ROLES = new Set<AdminRole>([
  'super_admin',
  'editor',
  'auditor',
]);

const MAX_LAST_TOUCH_ENTRIES = 2048;
const TOUCH_DEBOUNCE_MS = 60_000;

export interface RbacActor {
  email: string;
  role: AdminRole;
}

export interface AssignAdminInput {
  email: unknown;
  displayName?: unknown;
  role: unknown;
  department?: unknown;
  notes?: unknown;
}

export interface UpdateAdminInput {
  displayName?: unknown;
  role?: unknown;
  isActive?: unknown;
  department?: unknown;
  notes?: unknown;
}

export interface RecordAuditInput {
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface RbacStore {
  getStorageBackend: () => StorageBackendKind;
  getActiveUser: (email: string | null | undefined) => Promise<AdminUserRecord | null>;
  countActiveUsers: () => Promise<number>;
  touchLastAccess: (email: string) => Promise<void>;
  listUsers: () => Promise<AdminUserRecord[]>;
  assignUser: (input: AssignAdminInput, actor: RbacActor) => Promise<AdminUserRecord>;
  updateUser: (
    targetEmail: string,
    patch: UpdateAdminInput,
    actor: RbacActor
  ) => Promise<AdminUserRecord>;
  removeUser: (targetEmail: string, actor: RbacActor) => Promise<void>;
  recordAudit: (entry: RecordAuditInput) => Promise<void>;
  listAuditLogs: (limit?: number) => Promise<AdminAuditLogEntry[]>;
}

function httpError(statusCode: number, message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode });
}

function sanitizeShortText(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\r\n\0]/g, ' ').trim().slice(0, maxLen);
}

function validateRole(val: unknown): AdminRole {
  if (typeof val === 'string' && VALID_ADMIN_ROLES.has(val as AdminRole)) {
    return val as AdminRole;
  }
  throw httpError(400, 'Invalid admin role. Allowed roles: super_admin, editor, auditor.');
}

function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string' && val) return val;
  return new Date().toISOString();
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return null;
}

const ROLE_SORT_ORDER: Record<AdminRole, number> = {
  super_admin: 0,
  editor: 1,
  auditor: 2,
};

function sortUsers(list: AdminUserRecord[]): AdminUserRecord[] {
  return [...list].sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    const rd = ROLE_SORT_ORDER[a.role] - ROLE_SORT_ORDER[b.role];
    if (rd !== 0) return rd;
    return a.email.localeCompare(b.email);
  });
}

function formatRoleTitle(role: AdminRole): string {
  if (role === 'super_admin') return 'Super Admin';
  if (role === 'editor') return 'Policy Editor';
  return 'Auditor';
}

export function createMemoryRbacStore(
  options: { seedEmailsCsv?: string } = {}
): RbacStore {
  const users = new Map<string, AdminUserRecord>();
  const auditLogs: AdminAuditLogEntry[] = [];
  let nextAuditId = 1;
  const nowIso = new Date().toISOString();

  for (const seed of resolveSeedAdmins(options.seedEmailsCsv)) {
    users.set(seed.email, {
      email: seed.email,
      displayName: seed.displayName,
      role: 'super_admin',
      isActive: true,
      isSeed: true,
      department: seed.department,
      notes: seed.notes,
      assignedByEmail: 'system-bootstrap',
      createdAt: nowIso,
      updatedAt: nowIso,
      lastAdminAccessAt: null,
    });
  }

  const pushAudit = (entry: RecordAuditInput): void => {
    auditLogs.unshift({
      id: nextAuditId++,
      actorEmail: entry.actorEmail,
      actorRole: entry.actorRole,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId ?? null,
      summary: entry.summary.slice(0, 320),
      metadata: entry.metadata ?? {},
      createdAt: new Date().toISOString(),
    });
    if (auditLogs.length > 500) {
      auditLogs.length = 500;
    }
  };

  return {
    getStorageBackend: () => 'memory',
    getActiveUser: async (rawEmail) => {
      const email = normalizeAdminEmail(rawEmail);
      if (!email) return null;
      const found = users.get(email);
      return found && found.isActive ? { ...found } : null;
    },
    countActiveUsers: async () => {
      let count = 0;
      for (const u of users.values()) {
        if (u.isActive) count += 1;
      }
      return count;
    },
    touchLastAccess: async (rawEmail) => {
      const email = normalizeAdminEmail(rawEmail);
      if (!email) return;
      const found = users.get(email);
      if (found) {
        users.set(email, { ...found, lastAdminAccessAt: new Date().toISOString() });
      }
    },
    listUsers: async () => sortUsers(Array.from(users.values()).map((u) => ({ ...u }))),
    assignUser: async (input, actor) => {
      const email = normalizeAdminEmail(input.email);
      if (!email) {
        throw httpError(400, 'Please enter a valid email address.');
      }
      const role = validateRole(input.role);
      const existing = users.get(email);
      const actorNorm = actor.email.trim().toLowerCase();
      if (existing && email === actorNorm && role !== 'super_admin') {
        throw httpError(400, 'You cannot downgrade your own Super Admin role.');
      }
      if (existing && existing.isActive && existing.role === 'super_admin' && role !== 'super_admin') {
        const activeSupers = Array.from(users.values()).filter(
          (u) => u.isActive && u.role === 'super_admin'
        ).length;
        if (activeSupers <= 1) {
          throw httpError(400, 'At least one active Super Admin must remain assigned.');
        }
      }

      const displayName =
        sanitizeShortText(input.displayName, 120) ||
        existing?.displayName ||
        email.split('@')[0];
      const department = sanitizeShortText(input.department, 120) || existing?.department || '';
      const notes = sanitizeShortText(input.notes, 320);
      const now = new Date().toISOString();
      const rec: AdminUserRecord = {
        email,
        displayName,
        role,
        isActive: true,
        isSeed: existing?.isSeed ?? false,
        ...(department ? { department } : {}),
        ...(notes ? { notes } : {}),
        assignedByEmail: actorNorm || 'system',
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastAdminAccessAt: existing?.lastAdminAccessAt ?? null,
      };
      users.set(email, rec);
      pushAudit({
        actorEmail: actorNorm,
        actorRole: actor.role,
        action: existing ? 'rbac.update' : 'rbac.assign',
        targetType: 'admin_user',
        targetId: email,
        summary: existing
          ? `Updated ${email} to ${formatRoleTitle(role)} (active)`
          : `Assigned ${email} as ${formatRoleTitle(role)}`,
        metadata: { role, department: department || undefined },
      });
      return { ...rec };
    },
    updateUser: async (rawTargetEmail, patch, actor) => {
      const email = normalizeAdminEmail(rawTargetEmail);
      if (!email) throw httpError(400, 'Invalid email address.');
      const existing = users.get(email);
      if (!existing) throw httpError(404, 'Admin user not found.');

      const actorNorm = actor.email.trim().toLowerCase();
      const nextRole = patch.role !== undefined ? validateRole(patch.role) : existing.role;
      const nextActive =
        typeof patch.isActive === 'boolean' ? patch.isActive : existing.isActive;

      if (email === actorNorm) {
        if (!nextActive) {
          throw httpError(400, 'You cannot pause or disable your own admin account.');
        }
        if (existing.role === 'super_admin' && nextRole !== 'super_admin') {
          throw httpError(400, 'You cannot downgrade your own Super Admin role.');
        }
      }

      const losesSuperAdmin =
        existing.isActive &&
        existing.role === 'super_admin' &&
        (!nextActive || nextRole !== 'super_admin');
      if (losesSuperAdmin) {
        const activeSupers = Array.from(users.values()).filter(
          (u) => u.isActive && u.role === 'super_admin'
        ).length;
        if (activeSupers <= 1) {
          throw httpError(400, 'At least one active Super Admin must remain assigned.');
        }
      }

      const nextName =
        patch.displayName !== undefined
          ? sanitizeShortText(patch.displayName, 120) || existing.displayName
          : existing.displayName;
      const nextDepartment =
        patch.department !== undefined
          ? sanitizeShortText(patch.department, 120)
          : (existing.department ?? '');
      const nextNotes =
        patch.notes !== undefined
          ? sanitizeShortText(patch.notes, 320)
          : (existing.notes ?? '');

      const updated: AdminUserRecord = {
        ...existing,
        displayName: nextName,
        role: nextRole,
        isActive: nextActive,
        department: nextDepartment || undefined,
        notes: nextNotes || undefined,
        updatedAt: new Date().toISOString(),
      };
      users.set(email, updated);

      pushAudit({
        actorEmail: actorNorm,
        actorRole: actor.role,
        action: 'rbac.update',
        targetType: 'admin_user',
        targetId: email,
        summary: `Updated ${email}: ${formatRoleTitle(nextRole)} (${nextActive ? 'active' : 'paused'})`,
        metadata: {
          previousRole: existing.role,
          role: nextRole,
          previousActive: existing.isActive,
          isActive: nextActive,
        },
      });
      return { ...updated };
    },
    removeUser: async (rawTargetEmail, actor) => {
      const email = normalizeAdminEmail(rawTargetEmail);
      if (!email) throw httpError(400, 'Invalid email address.');
      const existing = users.get(email);
      if (!existing) throw httpError(404, 'Admin user not found.');

      const actorNorm = actor.email.trim().toLowerCase();
      if (email === actorNorm) {
        throw httpError(400, 'You cannot remove your own admin access.');
      }
      if (existing.isActive && existing.role === 'super_admin') {
        const activeSupers = Array.from(users.values()).filter(
          (u) => u.isActive && u.role === 'super_admin'
        ).length;
        if (activeSupers <= 1) {
          throw httpError(400, 'At least one active Super Admin must remain assigned.');
        }
      }
      users.delete(email);
      pushAudit({
        actorEmail: actorNorm,
        actorRole: actor.role,
        action: 'rbac.revoke',
        targetType: 'admin_user',
        targetId: email,
        summary: `Removed admin access for ${email} (${formatRoleTitle(existing.role)})`,
        metadata: { previousRole: existing.role },
      });
    },
    recordAudit: async (entry) => {
      pushAudit(entry);
    },
    listAuditLogs: async (limit = 50) => {
      const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));
      return auditLogs.slice(0, safeLimit).map((a) => ({ ...a }));
    },
  };
}

function mapAdminUserRow(row: Record<string, unknown>): AdminUserRecord {
  const department =
    typeof row.department === 'string' && row.department ? row.department : undefined;
  const notes = typeof row.notes === 'string' && row.notes ? row.notes : undefined;
  return {
    email: String(row.email || '').toLowerCase(),
    displayName: String(row.display_name || ''),
    role: row.role as AdminRole,
    isActive: Boolean(row.is_active),
    isSeed: Boolean(row.is_seed),
    ...(department ? { department } : {}),
    ...(notes ? { notes } : {}),
    assignedByEmail: String(row.assigned_by_email || 'system'),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    lastAdminAccessAt: toIsoOrNull(row.last_admin_access_at),
  };
}

function mapAuditRow(row: Record<string, unknown>): AdminAuditLogEntry {
  return {
    id: Number(row.id),
    actorEmail: String(row.actor_email || ''),
    actorRole: String(row.actor_role || ''),
    action: String(row.action || ''),
    targetType: String(row.target_type || ''),
    targetId: row.target_id ? String(row.target_id) : null,
    summary: String(row.summary || ''),
    metadata:
      row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
        ? (row.metadata as Record<string, unknown>)
        : {},
    createdAt: toIso(row.created_at),
  };
}

export function createPostgresRbacStore(sql: Sql): RbacStore {
  const lastTouchMap = new Map<string, number>();

  async function insertAudit(q: Sql, entry: RecordAuditInput): Promise<void> {
    const metaJson = JSON.stringify(entry.metadata ?? {});
    await q`
      INSERT INTO admin_audit_logs (
        actor_email, actor_role, action, target_type, target_id, summary, metadata
      )
      VALUES (
        ${entry.actorEmail.slice(0, 254)},
        ${entry.actorRole.slice(0, 64)},
        ${entry.action.slice(0, 80)},
        ${entry.targetType.slice(0, 80)},
        ${entry.targetId ? entry.targetId.slice(0, 254) : null},
        ${entry.summary.slice(0, 320)},
        ${metaJson}::text::jsonb
      )
    `;
  }

  return {
    getStorageBackend: () => 'postgres',

    getActiveUser: async (rawEmail) => {
      const email = normalizeAdminEmail(rawEmail);
      if (!email) return null;
      const rows = await sql`
        SELECT email, display_name, role, is_active, is_seed, department, notes,
               assigned_by_email, created_at, updated_at, last_admin_access_at
        FROM admin_users
        WHERE email = ${email} AND is_active = TRUE
        LIMIT 1
      `;
      if (rows.length === 0) return null;
      return mapAdminUserRow(rows[0] as Record<string, unknown>);
    },

    countActiveUsers: async () => {
      const rows = await sql`SELECT COUNT(*)::int AS cnt FROM admin_users WHERE is_active = TRUE`;
      return Number(rows[0]?.cnt ?? 0);
    },

    touchLastAccess: async (rawEmail) => {
      const email = normalizeAdminEmail(rawEmail);
      if (!email) return;
      const now = Date.now();
      const prev = lastTouchMap.get(email) ?? 0;
      if (now - prev < TOUCH_DEBOUNCE_MS) return;

      // Bound memory strictly under long uptime
      if (lastTouchMap.size >= MAX_LAST_TOUCH_ENTRIES) {
        const cutoff = now - TOUCH_DEBOUNCE_MS * 2;
        for (const [k, ts] of lastTouchMap) {
          if (ts < cutoff) lastTouchMap.delete(k);
        }
        if (lastTouchMap.size >= MAX_LAST_TOUCH_ENTRIES) {
          const oldest = lastTouchMap.keys().next().value;
          if (oldest !== undefined) lastTouchMap.delete(oldest);
        }
      }

      lastTouchMap.set(email, now);
      await sql`
        UPDATE admin_users
        SET last_admin_access_at = NOW()
        WHERE email = ${email}
      `.catch(() => {});
    },

    listUsers: async () => {
      const rows = await sql`
        SELECT email, display_name, role, is_active, is_seed, department, notes,
               assigned_by_email, created_at, updated_at, last_admin_access_at
        FROM admin_users
      `;
      return sortUsers(rows.map((r) => mapAdminUserRow(r as Record<string, unknown>)));
    },

    assignUser: async (input, actor) => {
      const email = normalizeAdminEmail(input.email);
      if (!email) {
        throw httpError(400, 'Please enter a valid email address.');
      }
      const role = validateRole(input.role);
      const actorNorm = actor.email.trim().toLowerCase();

      return sql.begin(async (tx) => {
        const q = tx as unknown as Sql;
        // Serialize RBAC role mutations across concurrent transactions to eliminate lock-order deadlocks
        await q`SELECT pg_advisory_xact_lock(74291038)`;
        const existingRows = await q`
          SELECT email, display_name, role, is_active, is_seed, department, notes
          FROM admin_users
          WHERE email = ${email}
          FOR UPDATE
        `;
        const existing = existingRows[0] as Record<string, unknown> | undefined;

        if (existing && email === actorNorm && role !== 'super_admin') {
          throw httpError(400, 'You cannot downgrade your own Super Admin role.');
        }
        if (
          existing &&
          Boolean(existing.is_active) &&
          existing.role === 'super_admin' &&
          role !== 'super_admin'
        ) {
          const superRows = await q`
            SELECT email FROM admin_users
            WHERE is_active = TRUE AND role = 'super_admin'
            ORDER BY email ASC
            FOR UPDATE
          `;
          if (superRows.length <= 1) {
            throw httpError(400, 'At least one active Super Admin must remain assigned.');
          }
        }

        const displayName =
          sanitizeShortText(input.displayName, 120) ||
          (typeof existing?.display_name === 'string' && existing.display_name
            ? existing.display_name
            : email.split('@')[0]);
        const department =
          sanitizeShortText(input.department, 120) ||
          (typeof existing?.department === 'string' ? existing.department : '') ||
          null;
        const notes = sanitizeShortText(input.notes, 320) || null;

        const saved = await q`
          INSERT INTO admin_users (
            email, display_name, role, is_active, is_seed, department, notes, assigned_by_email, updated_at
          )
          VALUES (
            ${email}, ${displayName}, ${role}, TRUE, FALSE, ${department}, ${notes}, ${actorNorm || 'system'}, NOW()
          )
          ON CONFLICT (email) DO UPDATE SET
            display_name = EXCLUDED.display_name,
            role = EXCLUDED.role,
            is_active = TRUE,
            department = EXCLUDED.department,
            notes = EXCLUDED.notes,
            assigned_by_email = EXCLUDED.assigned_by_email,
            updated_at = NOW()
          RETURNING email, display_name, role, is_active, is_seed, department, notes,
                    assigned_by_email, created_at, updated_at, last_admin_access_at
        `;

        await insertAudit(q, {
          actorEmail: actorNorm,
          actorRole: actor.role,
          action: existing ? 'rbac.update' : 'rbac.assign',
          targetType: 'admin_user',
          targetId: email,
          summary: existing
            ? `Updated ${email} to ${formatRoleTitle(role)} (active)`
            : `Assigned ${email} as ${formatRoleTitle(role)}`,
          metadata: { role, department: department || undefined },
        });

        return mapAdminUserRow(saved[0] as Record<string, unknown>);
      });
    },

    updateUser: async (rawTargetEmail, patch, actor) => {
      const email = normalizeAdminEmail(rawTargetEmail);
      if (!email) throw httpError(400, 'Invalid email address.');
      const actorNorm = actor.email.trim().toLowerCase();

      return sql.begin(async (tx) => {
        const q = tx as unknown as Sql;
        await q`SELECT pg_advisory_xact_lock(74291038)`;
        const rows = await q`
          SELECT email, display_name, role, is_active, is_seed, department, notes,
                 assigned_by_email, created_at, updated_at, last_admin_access_at
          FROM admin_users
          WHERE email = ${email}
          FOR UPDATE
        `;
        if (rows.length === 0) throw httpError(404, 'Admin user not found.');
        const existing = mapAdminUserRow(rows[0] as Record<string, unknown>);

        const nextRole = patch.role !== undefined ? validateRole(patch.role) : existing.role;
        const nextActive =
          typeof patch.isActive === 'boolean' ? patch.isActive : existing.isActive;

        if (email === actorNorm) {
          if (!nextActive) {
            throw httpError(400, 'You cannot pause or disable your own admin account.');
          }
          if (existing.role === 'super_admin' && nextRole !== 'super_admin') {
            throw httpError(400, 'You cannot downgrade your own Super Admin role.');
          }
        }

        const losesSuper =
          existing.isActive &&
          existing.role === 'super_admin' &&
          (!nextActive || nextRole !== 'super_admin');
        if (losesSuper) {
          const superRows = await q`
            SELECT email FROM admin_users
            WHERE is_active = TRUE AND role = 'super_admin'
            ORDER BY email ASC
            FOR UPDATE
          `;
          if (superRows.length <= 1) {
            throw httpError(400, 'At least one active Super Admin must remain assigned.');
          }
        }

        const nextName =
          patch.displayName !== undefined
            ? sanitizeShortText(patch.displayName, 120) || existing.displayName
            : existing.displayName;
        const nextDepartment =
          patch.department !== undefined
            ? sanitizeShortText(patch.department, 120) || null
            : (existing.department ?? null);
        const nextNotes =
          patch.notes !== undefined
            ? sanitizeShortText(patch.notes, 320) || null
            : (existing.notes ?? null);

        const updated = await q`
          UPDATE admin_users
          SET display_name = ${nextName},
              role = ${nextRole},
              is_active = ${nextActive},
              department = ${nextDepartment},
              notes = ${nextNotes},
              updated_at = NOW()
          WHERE email = ${email}
          RETURNING email, display_name, role, is_active, is_seed, department, notes,
                    assigned_by_email, created_at, updated_at, last_admin_access_at
        `;

        await insertAudit(q, {
          actorEmail: actorNorm,
          actorRole: actor.role,
          action: 'rbac.update',
          targetType: 'admin_user',
          targetId: email,
          summary: `Updated ${email}: ${formatRoleTitle(nextRole)} (${nextActive ? 'active' : 'paused'})`,
          metadata: {
            previousRole: existing.role,
            role: nextRole,
            previousActive: existing.isActive,
            isActive: nextActive,
          },
        });

        return mapAdminUserRow(updated[0] as Record<string, unknown>);
      });
    },

    removeUser: async (rawTargetEmail, actor) => {
      const email = normalizeAdminEmail(rawTargetEmail);
      if (!email) throw httpError(400, 'Invalid email address.');
      const actorNorm = actor.email.trim().toLowerCase();

      await sql.begin(async (tx) => {
        const q = tx as unknown as Sql;
        await q`SELECT pg_advisory_xact_lock(74291038)`;
        const rows = await q`
          SELECT email, role, is_active
          FROM admin_users
          WHERE email = ${email}
          FOR UPDATE
        `;
        if (rows.length === 0) throw httpError(404, 'Admin user not found.');
        const existing = rows[0] as Record<string, unknown>;
        const prevRole = existing.role as AdminRole;

        if (email === actorNorm) {
          throw httpError(400, 'You cannot remove your own admin access.');
        }
        if (Boolean(existing.is_active) && prevRole === 'super_admin') {
          const superRows = await q`
            SELECT email FROM admin_users
            WHERE is_active = TRUE AND role = 'super_admin'
            ORDER BY email ASC
            FOR UPDATE
          `;
          if (superRows.length <= 1) {
            throw httpError(400, 'At least one active Super Admin must remain assigned.');
          }
        }

        await q`DELETE FROM admin_users WHERE email = ${email}`;
        await insertAudit(q, {
          actorEmail: actorNorm,
          actorRole: actor.role,
          action: 'rbac.revoke',
          targetType: 'admin_user',
          targetId: email,
          summary: `Removed admin access for ${email} (${formatRoleTitle(prevRole)})`,
          metadata: { previousRole: prevRole },
        });
      });
    },

    recordAudit: async (entry) => {
      await insertAudit(sql, entry);
    },

    listAuditLogs: async (limit = 50) => {
      const safeLimit = Math.max(1, Math.min(200, Math.round(limit)));
      const rows = await sql`
        SELECT id, actor_email, actor_role, action, target_type, target_id, summary, metadata, created_at
        FROM admin_audit_logs
        ORDER BY created_at DESC, id DESC
        LIMIT ${safeLimit}
      `;
      return rows.map((r) => mapAuditRow(r as Record<string, unknown>));
    },
  };
}
