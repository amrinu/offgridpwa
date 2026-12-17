import React, { useCallback, useEffect, useState } from 'react';
import {
  assignAdminRbacUser,
  fetchAdminAuditLogs,
  fetchAdminRbacUsers,
  removeAdminRbacUser,
  updateAdminRbacUser,
} from '../storage/adminClient';
import type {
  AdminAuditLogEntry,
  AdminConsoleState,
  AdminRole,
  AdminUserRecord,
  StorageBackendKind,
} from '../types';
import { IconPlus, IconRefresh, IconShield, IconTrash } from './Icons';

interface AdminAccessTabProps {
  adminState: AdminConsoleState;
  effectiveOffline: boolean;
  onNotify: (msg: string) => void;
  onAdminCountChange?: (count: number) => void;
}

const ROLE_LABELS: Record<AdminRole, string> = {
  super_admin: 'Super Admin',
  editor: 'Policy Editor',
  auditor: 'Auditor (Read-Only)',
};

function formatShortUtc(iso?: string | null): string {
  if (!iso) return 'Never';
  return iso.slice(0, 16).replace('T', ' ') + ' UTC';
}

export const AdminAccessTab: React.FC<AdminAccessTabProps> = ({
  adminState,
  effectiveOffline,
  onNotify,
  onAdminCountChange,
}) => {
  const currentRole = adminState.auth.role;
  const currentEmail = (adminState.auth.operatorEmail || '').trim().toLowerCase();
  const canManage = currentRole === 'super_admin';
  const canReadRoster = currentRole === 'super_admin' || currentRole === 'auditor';

  const [users, setUsers] = useState<AdminUserRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogEntry[]>([]);
  const [storageBackend, setStorageBackend] = useState<StorageBackendKind>(
    adminState.auth.storageBackend || 'memory'
  );
  const [loading, setLoading] = useState<boolean>(canReadRoster);
  const [busyEmail, setBusyEmail] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmRemoveEmail, setConfirmRemoveEmail] = useState<string | null>(null);

  // Add admin form state
  const [emailInput, setEmailInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [roleInput, setRoleInput] = useState<AdminRole>('editor');
  const [departmentInput, setDepartmentInput] = useState('');
  const [notesInput, setNotesInput] = useState('');

  const loadRbacData = useCallback(async () => {
    if (!canReadRoster) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const [roster, audit] = await Promise.all([
        fetchAdminRbacUsers(),
        fetchAdminAuditLogs(35),
      ]);
      setUsers(roster.users);
      setStorageBackend(roster.storageBackend);
      onAdminCountChange?.(roster.activeCount);
      setAuditLogs(audit.logs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load admin access list.');
    } finally {
      setLoading(false);
    }
  }, [canReadRoster, onAdminCountChange]);

  useEffect(() => {
    void loadRbacData();
  }, [loadRbacData]);

  const activeSuperAdminCount = users.filter(
    (u) => u.isActive && u.role === 'super_admin'
  ).length;
  const activeTotalCount = users.filter((u) => u.isActive).length;

  const handleAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || effectiveOffline) return;
    const trimmedEmail = emailInput.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMsg('Please enter a valid work email address.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await assignAdminRbacUser({
        email: trimmedEmail,
        displayName: nameInput.trim() || undefined,
        role: roleInput,
        department: departmentInput.trim() || undefined,
        notes: notesInput.trim() || undefined,
      });
      setUsers(res.users);
      onAdminCountChange?.(res.activeCount);
      setEmailInput('');
      setNameInput('');
      setRoleInput('editor');
      setDepartmentInput('');
      setNotesInput('');
      onNotify(`Assigned ${res.user.email} as ${ROLE_LABELS[res.user.role]}.`);
      const audit = await fetchAdminAuditLogs(35).catch(() => null);
      if (audit) setAuditLogs(audit.logs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not assign admin role.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRoleChange = async (user: AdminUserRecord, nextRole: AdminRole) => {
    if (!canManage || effectiveOffline || nextRole === user.role) return;
    setBusyEmail(user.email);
    setErrorMsg(null);
    try {
      const res = await updateAdminRbacUser(user.email, { role: nextRole });
      setUsers(res.users);
      onAdminCountChange?.(res.activeCount);
      onNotify(`Changed ${user.email} to ${ROLE_LABELS[nextRole]}.`);
      const audit = await fetchAdminAuditLogs(35).catch(() => null);
      if (audit) setAuditLogs(audit.logs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update role.');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleToggleActive = async (user: AdminUserRecord) => {
    if (!canManage || effectiveOffline) return;
    setBusyEmail(user.email);
    setErrorMsg(null);
    try {
      const nextActive = !user.isActive;
      const res = await updateAdminRbacUser(user.email, { isActive: nextActive });
      setUsers(res.users);
      onAdminCountChange?.(res.activeCount);
      onNotify(
        nextActive
          ? `Restored admin access for ${user.email}.`
          : `Paused admin access for ${user.email}.`
      );
      const audit = await fetchAdminAuditLogs(35).catch(() => null);
      if (audit) setAuditLogs(audit.logs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update account status.');
    } finally {
      setBusyEmail(null);
    }
  };

  const handleConfirmRemove = async (user: AdminUserRecord) => {
    if (!canManage || effectiveOffline) return;
    setBusyEmail(user.email);
    setErrorMsg(null);
    try {
      const res = await removeAdminRbacUser(user.email);
      setUsers(res.users);
      setConfirmRemoveEmail(null);
      onAdminCountChange?.(res.activeCount);
      onNotify(`Removed ${user.email} from Admin access.`);
      const audit = await fetchAdminAuditLogs(35).catch(() => null);
      if (audit) setAuditLogs(audit.logs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not remove admin user.');
    } finally {
      setBusyEmail(null);
    }
  };

  const modeLabel =
    adminState.auth.authMode === 'bypass-prepared'
      ? 'Open Preview Mode'
      : 'Role-Based Access Active';
  const dbLabel =
    storageBackend === 'postgres'
      ? 'Saved in PostgreSQL'
      : 'Local Test Storage';

  return (
    <div id="admin-access-panel" className="vault-modal-stack">
      {/* Status Summary */}
      <section className="admin-panel-card" aria-label="Admin Access Status">
        <div className="vault-section-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <IconShield size={16} />
            <h3 className="vault-section-title">Your Access &amp; Security Mode</h3>
          </div>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <span className="status-chip ready">{modeLabel}</span>
            <span className={`status-chip ${storageBackend === 'postgres' ? 'ready' : 'instant'}`}>
              {dbLabel}
            </span>
          </div>
        </div>

        <div className="kv-metrics">
          <div className="kv-metric-box">
            <div className="kv-metric-label">Signed-In Account</div>
            <div className="kv-metric-value">
              {adminState.auth.operatorName
                ? `${adminState.auth.operatorName} (${currentEmail || 'N/A'})`
                : currentEmail || 'N/A'}
            </div>
          </div>
          <div className="kv-metric-box">
            <div className="kv-metric-label">Your Role</div>
            <div className="kv-metric-value">{ROLE_LABELS[currentRole]}</div>
          </div>
          {canReadRoster && (
            <div className="kv-metric-box">
              <div className="kv-metric-label">Active Admins</div>
              <div className="kv-metric-value" id="rbac-active-count">
                {activeTotalCount} ({activeSuperAdminCount} Super Admin
                {activeSuperAdminCount === 1 ? '' : 's'})
              </div>
            </div>
          )}
        </div>

        {errorMsg && (
          <div id="rbac-error-banner" className="admin-inline-error" role="alert">
            {errorMsg}
          </div>
        )}
      </section>

      {/* Assign New Admin Form (Super Admin Only) */}
      {canManage && (
        <form
          id="rbac-assign-form"
          className="admin-panel-card"
          onSubmit={(e) => void handleAssignSubmit(e)}
        >
          <div className="vault-section-header">
            <h3 className="vault-section-title">Assign Admin Access</h3>
            <span className="setting-hint">
              Only people listed below can open the Admin console
            </span>
          </div>

          <div className="setting-row-2col">
            <div className="setting-field">
              <label htmlFor="rbac-input-email" className="setting-label">
                Email Address *
              </label>
              <input
                id="rbac-input-email"
                type="email"
                required
                className="setting-input"
                placeholder="e.g., alex.rivera@example.org"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                disabled={submitting || effectiveOffline}
              />
            </div>

            <div className="setting-field">
              <label htmlFor="rbac-select-role" className="setting-label">
                Assigned Role *
              </label>
              <select
                id="rbac-select-role"
                className="setting-select"
                value={roleInput}
                onChange={(e) => setRoleInput(e.target.value as AdminRole)}
                disabled={submitting || effectiveOffline}
              >
                <option value="super_admin">Super Admin (Full control + manage admins)</option>
                <option value="editor">Policy Editor (Edit policies &amp; review feedback)</option>
                <option value="auditor">Auditor (View-only access)</option>
              </select>
            </div>
          </div>

          <div className="setting-row-2col">
            <div className="setting-field">
              <label htmlFor="rbac-input-name" className="setting-label">
                Full Name (Optional)
              </label>
              <input
                id="rbac-input-name"
                type="text"
                className="setting-input"
                placeholder="e.g., Alex Rivera"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                disabled={submitting || effectiveOffline}
              />
            </div>

            <div className="setting-field">
              <label htmlFor="rbac-input-office" className="setting-label">
                Department / Team (Optional)
              </label>
              <input
                id="rbac-input-office"
                type="text"
                className="setting-input"
                placeholder="e.g., Operations / Compliance Team"
                value={departmentInput}
                onChange={(e) => setDepartmentInput(e.target.value)}
                disabled={submitting || effectiveOffline}
              />
            </div>
          </div>

          <div className="setting-field">
            <label htmlFor="rbac-input-notes" className="setting-label">
              Note (Optional)
            </label>
            <input
              id="rbac-input-notes"
              type="text"
              className="setting-input"
              placeholder="e.g., Policy reviewer for regional rollout"
              value={notesInput}
              onChange={(e) => setNotesInput(e.target.value)}
              disabled={submitting || effectiveOffline}
            />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <span className="setting-hint">
              Note: Users still need to sign in with an approved account domain.
            </span>
            <button
              id="btn-rbac-assign"
              type="submit"
              className="btn-primary"
              disabled={submitting || effectiveOffline}
            >
              <IconPlus size={14} />
              <span>{submitting ? 'Saving...' : 'Assign Admin'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Assigned Admins Roster */}
      {canReadRoster ? (
        <section className="admin-panel-card" aria-labelledby="rbac-roster-heading">
          <div className="admin-toolbar">
            <h3 id="rbac-roster-heading" className="vault-section-title">
              Assigned Administrators ({users.length})
            </h3>
            <button
              id="btn-refresh-rbac"
              type="button"
              className="btn-secondary compact"
              disabled={loading || effectiveOffline}
              onClick={() => void loadRbacData()}
            >
              <IconRefresh size={13} />
              <span>{loading ? 'Loading...' : 'Refresh'}</span>
            </button>
          </div>

          <div className="analytics-table-wrap">
            {users.length === 0 ? (
              <p className="vault-desc">
                {loading ? 'Loading administrator list...' : 'No administrator accounts found.'}
              </p>
            ) : (
              <table className="rbac-table" id="rbac-users-table">
                <thead>
                  <tr>
                    <th>Person &amp; Email</th>
                    <th>Office / Team</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Last Active</th>
                    {canManage && <th>Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {users.map((user) => {
                    const isSelf = user.email.toLowerCase() === currentEmail;
                    const isLastSuper =
                      user.isActive && user.role === 'super_admin' && activeSuperAdminCount <= 1;
                    const lockRoleOrRemove = isSelf || isLastSuper || busyEmail === user.email || effectiveOffline;
                    const isConfirming = confirmRemoveEmail === user.email;

                    return (
                      <tr key={user.email} data-admin-email={user.email}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 600, color: 'var(--ink-primary)' }}>
                              {user.displayName || user.email}
                            </span>
                            {isSelf && <span className="status-chip instant">You</span>}
                            {user.isSeed && <span className="starter-lang-tag">Starter</span>}
                          </div>
                          <div
                            className="setting-hint"
                            style={{ fontFamily: 'var(--font-mono)', fontSize: '0.74rem', marginTop: '2px' }}
                          >
                            {user.email}
                          </div>
                          {user.notes && (
                            <div className="setting-hint" style={{ marginTop: '2px' }}>
                              {user.notes}
                            </div>
                          )}
                        </td>
                        <td>{user.department || '—'}</td>
                        <td>
                          {canManage ? (
                            <select
                              aria-label={`Role for ${user.email}`}
                              className="setting-select compact-select"
                              value={user.role}
                              disabled={lockRoleOrRemove}
                              onChange={(e) =>
                                void handleRoleChange(user, e.target.value as AdminRole)
                              }
                            >
                              <option value="super_admin">Super Admin</option>
                              <option value="editor">Policy Editor</option>
                              <option value="auditor">Auditor (Read-Only)</option>
                            </select>
                          ) : (
                            <span>{ROLE_LABELS[user.role]}</span>
                          )}
                        </td>
                        <td>
                          <span className={`status-chip ${user.isActive ? 'ready' : 'superseded'}`}>
                            {user.isActive ? 'ACTIVE' : 'PAUSED'}
                          </span>
                        </td>
                        <td
                          style={{
                            whiteSpace: 'nowrap',
                            fontFamily: 'var(--font-mono)',
                            fontSize: '0.72rem',
                          }}
                        >
                          {formatShortUtc(user.lastAdminAccessAt)}
                        </td>
                        {canManage && (
                          <td>
                            <div className="admin-row-actions">
                              {isSelf ? (
                                <span className="setting-hint">Current account</span>
                              ) : isConfirming ? (
                                <>
                                  <button
                                    type="button"
                                    className="btn-danger-ghost"
                                    disabled={busyEmail === user.email}
                                    onClick={() => void handleConfirmRemove(user)}
                                  >
                                    Confirm Remove
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-secondary compact"
                                    onClick={() => setConfirmRemoveEmail(null)}
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="btn-secondary compact"
                                    disabled={lockRoleOrRemove}
                                    onClick={() => void handleToggleActive(user)}
                                  >
                                    {user.isActive ? 'Pause' : 'Restore'}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-danger-ghost"
                                    aria-label={`Remove ${user.email}`}
                                    disabled={lockRoleOrRemove}
                                    onClick={() => setConfirmRemoveEmail(user.email)}
                                  >
                                    <IconTrash size={12} />
                                    <span>Remove</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </section>
      ) : (
        <section className="admin-panel-card">
          <h3 className="vault-section-title">Managing Admin Users</h3>
          <p className="vault-desc">
            Your role ({ROLE_LABELS[currentRole]}) can manage policy guides and review reported
            answers. Ask a Super Admin to add, pause, or remove administrator accounts.
          </p>
        </section>
      )}

      {/* Role Permissions Guide */}
      <section className="admin-panel-card" aria-labelledby="rbac-guide-heading">
        <h3 id="rbac-guide-heading" className="vault-section-title">
          Role Permissions Guide
        </h3>
        <div className="md-table-wrap">
          <table className="rbac-table" aria-label="Role Permissions">
            <thead>
              <tr>
                <th>Role</th>
                <th>What They Can Do</th>
              </tr>
            </thead>
            <tbody>
              {adminState.auth.rbacMatrix.map((row) => (
                <tr key={row.role}>
                  <td style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{row.label}</td>
                  <td>{row.permissions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recent Admin Activity Log */}
      {canReadRoster && (
        <section className="admin-panel-card" aria-labelledby="rbac-audit-heading">
          <h3 id="rbac-audit-heading" className="vault-section-title">
            Recent Admin Activity ({auditLogs.length})
          </h3>
          {auditLogs.length === 0 ? (
            <p className="vault-desc">
              No admin changes recorded yet. Role assignments, policy edits, and feedback reviews
              appear here automatically.
            </p>
          ) : (
            <div className="analytics-table-wrap">
              <table className="rbac-table" id="rbac-audit-table">
                <thead>
                  <tr>
                    <th>Time (UTC)</th>
                    <th>Admin</th>
                    <th>Change Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td
                        style={{
                          whiteSpace: 'nowrap',
                          fontFamily: 'var(--font-mono)',
                          fontSize: '0.72rem',
                        }}
                      >
                        {log.createdAt.slice(0, 19).replace('T', ' ')}
                      </td>
                      <td
                        style={{
                          whiteSpace: 'nowrap',
                          fontFamily: 'var(--font-mono)',
                          fontSize: '0.73rem',
                        }}
                      >
                        {log.actorEmail}
                      </td>
                      <td>{log.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
