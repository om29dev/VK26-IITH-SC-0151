import React, { useCallback, useEffect, useState } from 'react';
import {
  Shield,
  RefreshCw,
  Pencil,
  Check,
  X,
  LogOut,
  Monitor,
  Trash2,
  UserCheck,
} from 'lucide-react';
import {
  discardMySession,
  discardOtherSessions,
  getMe,
  listMySessions,
  listUsers,
  listUserSessions,
  revokeUserSessions,
  setUserDisabled,
  updateMe,
  updateUser,
  type AppUser,
  type UserRole,
  type UserSession,
} from '../../api/users';
import { Badge, Button, Callout } from '../ui/primitives';

function formatTimestamp(iso?: string | null): string {
  if (!iso) return 'Unknown';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export const UsersView: React.FC = () => {
  const [me, setMe] = useState<AppUser | null>(null);
  const [myDisplayName, setMyDisplayName] = useState('');
  const [savingMe, setSavingMe] = useState(false);

  const [mySessions, setMySessions] = useState<UserSession[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);

  const [users, setUsers] = useState<AppUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('viewer');

  const [inspectedUserId, setInspectedUserId] = useState<string | null>(null);
  const [inspectedSessions, setInspectedSessions] = useState<UserSession[]>([]);
  const [inspectedLoading, setInspectedLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setSessionsLoading(true);
    setError(null);
    try {
      const [meRes, usersRes, sessRes] = await Promise.allSettled([
        getMe(),
        listUsers(),
        listMySessions(),
      ]);
      if (meRes.status === 'fulfilled' && meRes.value?.user) {
        setMe(meRes.value.user);
        setMyDisplayName(meRes.value.user.display_name ?? '');
      }
      if (usersRes.status === 'fulfilled') {
        setUsers(usersRes.value.users ?? []);
      } else {
        setError(usersRes.reason instanceof Error ? usersRes.reason.message : 'Failed to load users');
      }
      if (sessRes.status === 'fulfilled') {
        setMySessions(sessRes.value.sessions ?? []);
      }
    } finally {
      setLoading(false);
      setSessionsLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void load();
    });
  }, [load]);

  const handleSaveMe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myDisplayName.trim()) {
      setError('Display name cannot be empty.');
      return;
    }
    setSavingMe(true);
    setError(null);
    setNotice(null);
    try {
      const res = await updateMe({ display_name: myDisplayName.trim() });
      setMe(res.user);
      setMyDisplayName(res.user.display_name);
      setNotice('Your profile details were updated.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update your profile');
    } finally {
      setSavingMe(false);
    }
  };

  const startEdit = (user: AppUser) => {
    setEditingUserId(user.id);
    setEditName(user.display_name);
    setEditRole(user.role);
    setError(null);
    setNotice(null);
  };

  const handleSaveEdit = async (userId: string) => {
    if (!editName.trim()) {
      setError('Display name cannot be empty.');
      return;
    }
    setError(null);
    setNotice(null);
    try {
      await updateUser(userId, { display_name: editName.trim(), role: editRole });
      setEditingUserId(null);
      setNotice('User details updated.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user');
    }
  };

  const handleToggleDisabled = async (user: AppUser) => {
    setError(null);
    setNotice(null);
    try {
      await setUserDisabled(user.id, !user.disabled);
      setNotice(user.disabled ? `Restored access for ${user.display_name}.` : `Restricted access for ${user.display_name}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update user');
    }
  };

  const handleDiscardMySession = async (sessionId: string) => {
    setError(null);
    setNotice(null);
    try {
      await discardMySession(sessionId);
      setNotice('Session discarded.');
      const res = await listMySessions();
      setMySessions(res.sessions ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to discard session');
    }
  };

  const handleDiscardOtherSessions = async () => {
    setError(null);
    setNotice(null);
    try {
      const res = await discardOtherSessions();
      setNotice(`Discarded ${res.discarded} old session${res.discarded === 1 ? '' : 's'}.`);
      const sess = await listMySessions();
      setMySessions(sess.sessions ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to discard old sessions');
    }
  };

  const handleInspectSessions = async (userId: string) => {
    if (inspectedUserId === userId) {
      setInspectedUserId(null);
      return;
    }
    setInspectedUserId(userId);
    setInspectedLoading(true);
    setError(null);
    try {
      const res = await listUserSessions(userId);
      setInspectedSessions(res.sessions ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load user sessions');
      setInspectedSessions([]);
    } finally {
      setInspectedLoading(false);
    }
  };

  const handleRevokeUserSessions = async (user: AppUser) => {
    setError(null);
    setNotice(null);
    try {
      const res = await revokeUserSessions(user.id);
      setNotice(`Signed out ${user.display_name} (${res.revoked} session${res.revoked === 1 ? '' : 's'} revoked).`);
      if (inspectedUserId === user.id) {
        setInspectedSessions([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke user sessions');
    }
  };

  return (
    <div className="nk-stack">
      <div className="nk-card nk-toolbar">
        <div>
          <h3 style={{ fontSize: '15px', fontWeight: 700, margin: 0 }}>Users &amp; Access</h3>
          <span className="nk-muted" style={{ fontSize: '12px' }}>
            Manage user details, restrict access, and discard old sessions
          </span>
        </div>
        <Button variant="secondary" onClick={() => void load()} disabled={loading} icon={<RefreshCw size={14} />}>
          Refresh
        </Button>
      </div>

      {error && <Callout tone="critical">{error}</Callout>}
      {notice && <Callout tone="info">{notice}</Callout>}

      {me && (
        <section className="nk-card nk-section" style={{ padding: '20px' }}>
          <div className="nk-section__head" style={{ justifyContent: 'space-between', borderBottom: '1px solid #f1f5f9', paddingBottom: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span className="nk-hazard__icon" style={{ width: '28px', height: '28px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', color: '#2563eb' }} aria-hidden="true">
                <UserCheck size={16} />
              </span>
              <div>
                <h3 className="nk-section__title">Your Account</h3>
                <span className="nk-muted" style={{ fontSize: '11.5px' }}>Profile details and role</span>
              </div>
            </div>
            <Badge tone="neutral">{me.role}</Badge>
          </div>
          <form onSubmit={handleSaveMe} className="nk-stack" style={{ gap: '12px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
              <div className="nk-field">
                <label className="nk-label" htmlFor="me-display-name">Display Name</label>
                <input
                  id="me-display-name"
                  className="nk-input"
                  value={myDisplayName}
                  onChange={(e) => setMyDisplayName(e.target.value)}
                  placeholder="Your name"
                />
              </div>
              <div className="nk-field">
                <label className="nk-label" htmlFor="me-email">Email</label>
                <input
                  id="me-email"
                  className="nk-input"
                  value={me.email ?? ''}
                  disabled
                />
              </div>
              <div className="nk-field">
                <label className="nk-label" htmlFor="me-phone">Phone Number</label>
                <input
                  id="me-phone"
                  className="nk-input"
                  value={me.phone ?? (me.phone_last4 ? `**** ${me.phone_last4}` : 'Not set')}
                  disabled
                />
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button type="submit" disabled={savingMe}>
                {savingMe ? 'Saving...' : 'Save Details'}
              </Button>
            </div>
          </form>
        </section>
      )}

      <section className="nk-card nk-section" style={{ padding: '20px' }}>
        <div className="nk-section__head" style={{ justifyContent: 'space-between', borderBottom: '1px solid #f1f5f9', paddingBottom: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span className="nk-hazard__icon" style={{ width: '28px', height: '28px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', color: '#2563eb' }} aria-hidden="true">
              <Monitor size={16} />
            </span>
            <div>
              <h3 className="nk-section__title">Your Active Sessions</h3>
              <span className="nk-muted" style={{ fontSize: '11.5px' }}>Signed-in browsers and devices</span>
            </div>
          </div>
          <Button
            variant="secondary"
            onClick={() => void handleDiscardOtherSessions()}
            disabled={sessionsLoading || mySessions.length <= 1}
            icon={<LogOut size={14} />}
          >
            Discard Old Sessions
          </Button>
        </div>
        {sessionsLoading ? (
          <p className="nk-muted" style={{ fontSize: '12px', margin: 0 }}>Loading sessions...</p>
        ) : mySessions.length === 0 ? (
          <p className="nk-muted" style={{ fontSize: '12px', margin: 0 }}>Not logged in with any tracked sessions.</p>
        ) : (
          <div className="nk-table-wrap">
            <table className="nk-table">
              <thead>
                <tr>
                  <th>Device / Browser</th>
                  <th>IP Address</th>
                  <th>Last Active</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {mySessions.map((s) => (
                  <tr key={s.id}>
                    <td style={{ maxWidth: '340px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={s.user_agent || 'Browser session'}>
                      {s.user_agent || 'Browser session'}
                    </td>
                    <td className="nk-mono" style={{ fontSize: '12px' }}>{s.ip_address || 'Unknown'}</td>
                    <td className="nk-muted" style={{ fontSize: '12px', whiteSpace: 'nowrap' }}>{formatTimestamp(s.last_seen_at)}</td>
                    <td>
                      <Badge tone={s.is_current ? 'normal' : 'neutral'}>
                        {s.is_current ? 'Current' : 'Active'}
                      </Badge>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <Button
                        variant="secondary"
                        onClick={() => void handleDiscardMySession(s.id)}
                        disabled={s.is_current}
                        title={s.is_current ? 'Current session' : 'Discard this session'}
                        icon={<Trash2 size={13} />}
                      >
                        Discard
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="nk-card nk-section" style={{ padding: '20px' }}>
        <div className="nk-section__head" style={{ justifyContent: 'flex-start', borderBottom: '1px solid #f1f5f9', paddingBottom: '10px' }}>
          <span className="nk-hazard__icon" style={{ width: '28px', height: '28px', backgroundColor: '#eff6ff', border: '1px solid #bfdbfe', color: '#2563eb' }} aria-hidden="true">
            <Shield size={16} />
          </span>
          <div>
            <h3 className="nk-section__title">All Users ({users.length})</h3>
            <span className="nk-muted" style={{ fontSize: '11.5px' }}>Manage roles, access, and active sessions</span>
          </div>
        </div>
        {loading ? (
          <p className="nk-muted" style={{ fontSize: '12px', margin: 0 }}>Loading users...</p>
        ) : users.length === 0 ? (
          <p className="nk-muted" style={{ fontSize: '12px', margin: 0 }}>No users registered.</p>
        ) : (
          <div className="nk-table-wrap">
            <table className="nk-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Role</th>
                  <th>Access</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => {
                  const isEditing = editingUserId === u.id;
                  const isSelf = me?.id === u.id;
                  return (
                    <React.Fragment key={u.id}>
                      <tr>
                        <td>
                          {isEditing ? (
                            <input
                              className="nk-input"
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              aria-label="Edit display name"
                            />
                          ) : (
                            <span>
                              {u.display_name}
                              {isSelf ? ' (You)' : ''}
                            </span>
                          )}
                        </td>
                        <td className="nk-mono nk-muted" style={{ fontSize: '12px' }}>{u.email || '-'}</td>
                        <td>
                          {isEditing ? (
                            <select
                              className="nk-select"
                              value={editRole}
                              onChange={(e) => setEditRole(e.target.value as UserRole)}
                              aria-label="Edit role"
                            >
                              <option value="viewer">viewer</option>
                              <option value="operator">operator</option>
                              <option value="admin">admin</option>
                            </select>
                          ) : (
                            <Badge tone="neutral">{u.role}</Badge>
                          )}
                        </td>
                        <td>
                          <Badge tone={u.disabled ? 'critical' : 'normal'}>
                            {u.disabled ? 'Restricted' : 'Active'}
                          </Badge>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'nowrap', justifyContent: 'flex-end' }}>
                            {isEditing ? (
                              <>
                                <Button variant="secondary" onClick={() => void handleSaveEdit(u.id)} icon={<Check size={13} />}>
                                  Save
                                </Button>
                                <Button variant="secondary" onClick={() => setEditingUserId(null)} icon={<X size={13} />}>
                                  Cancel
                                </Button>
                              </>
                            ) : (
                              <>
                                <Button variant="secondary" onClick={() => startEdit(u)} icon={<Pencil size={13} />}>
                                  Edit
                                </Button>
                                <Button
                                  variant="secondary"
                                  onClick={() => void handleToggleDisabled(u)}
                                  disabled={isSelf}
                                >
                                  {u.disabled ? 'Restore Access' : 'Restrict Access'}
                                </Button>
                                <Button variant="secondary" onClick={() => void handleInspectSessions(u.id)} icon={<Monitor size={13} />}>
                                  Sessions
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                      {inspectedUserId === u.id && (
                        <tr style={{ background: 'var(--bg-subtle, #f8fafc)' }}>
                          <td colSpan={5} style={{ padding: '10px 12px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                              <strong style={{ fontSize: '12px' }}>
                                {inspectedLoading
                                  ? 'Loading sessions...'
                                  : inspectedSessions.length === 0
                                    ? 'Not logged in (0 active sessions)'
                                    : `${inspectedSessions.length} active session(s)`}
                              </strong>
                              <Button
                                variant="secondary"
                                onClick={() => void handleRevokeUserSessions(u)}
                                disabled={inspectedLoading || inspectedSessions.length === 0}
                                icon={<LogOut size={13} />}
                              >
                                Revoke All Sessions
                              </Button>
                            </div>
                            {inspectedSessions.length > 0 && (
                              <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '12px' }} className="nk-muted">
                                {inspectedSessions.map((s) => (
                                  <li key={s.id}>
                                    {s.user_agent || 'Browser session'} - {s.ip_address || 'Unknown IP'} (last active {formatTimestamp(s.last_seen_at)})
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
