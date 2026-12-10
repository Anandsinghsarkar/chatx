import { apiRequest } from '../api/client.js';
import { store } from '../state/store.js';
import {
  confirmDialog,
  esc,
  formatBytes,
  formatFullTimestamp,
  formatLastSeen,
  icon,
  initials,
  openModal,
  showToast,
} from '../utils/dom.js';

function statusBadgeClass(status) {
  if (status === 'active') return 'admin-badge admin-badge-green';
  if (status === 'suspended') return 'admin-badge admin-badge-red';
  return 'admin-badge admin-badge-muted';
}

function renderAvatar(u) {
  if (u.avatarUrl) {
    return `<img src="${esc(u.avatarUrl)}" alt="${esc(u.displayName || 'User')}" />`;
  }
  return `<span>${esc(initials(u.displayName || u.username || 'CX'))}</span>`;
}

async function openUserManageModal(userId, meId, onChanged) {
  let detail;
  try {
    detail = await apiRequest(`/api/admin/users/${encodeURIComponent(userId)}`);
  } catch (err) {
    showToast(err.message || 'Failed to load user details.', 'error');
    return;
  }

  const u = detail.user;
  const st = detail.stats || {};
  const isSelf = u.id === meId;
  const isDeleted = u.accountStatus === 'deleted';
  const isSuspended = u.accountStatus === 'suspended';

  openModal({
    title: `Manage User: ${u.displayName || u.chatmail || u.id}`,
    contentHtml: `
      <div class="admin-modal-stack">
        <div class="admin-modal-header-card">
          <div class="avatar" style="width:52px;height:52px;font-size:1.1rem">
            ${renderAvatar(u)}
            ${u.isOnline ? `<span class="online-dot"></span>` : ''}
          </div>
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <strong>${esc(u.displayName || 'Unnamed User')}</strong>
              <span class="${statusBadgeClass(u.accountStatus)}">${esc(u.accountStatus)}</span>
              <span class="admin-badge ${u.role === 'admin' ? 'admin-badge-blue' : 'admin-badge-muted'}">${esc(u.role)}</span>
              ${u.emailVerified ? `<span class="admin-badge admin-badge-green">Verified</span>` : `<span class="admin-badge admin-badge-amber">Unverified</span>`}
            </div>
            <div style="font-size:0.84rem;color:var(--cx-blue);margin-top:2px">${esc(u.chatmail || 'no-chatmail')}</div>
            <div style="font-size:0.8rem;color:var(--cx-text-muted)">${esc(u.email)}${u.phoneNumber ? ` · ${esc(u.phoneNumber)}` : ''}</div>
            <div style="font-size:0.75rem;color:var(--cx-text-subtle);margin-top:2px">ID: <code>${esc(u.id)}</code> · UID: <code>${esc(u.firebaseUid)}</code></div>
          </div>
        </div>

        <div class="admin-stats-grid" style="margin:0">
          <div class="admin-stat-mini"><strong>${st.messagesSent || 0}</strong><span>Messages</span></div>
          <div class="admin-stat-mini"><strong>${st.conversations || 0}</strong><span>Chats</span></div>
          <div class="admin-stat-mini"><strong>${st.groups || 0}</strong><span>Groups</span></div>
          <div class="admin-stat-mini"><strong>${formatBytes(st.mediaBytes || 0)}</strong><span>Media (${st.mediaCount || 0})</span></div>
        </div>

        ${
          !isDeleted
            ? `
          <form id="admin-edit-user-form" class="card" style="margin:0">
            <div style="font-weight:700;margin-bottom:8px">Edit Account & Permissions</div>
            <div class="field">
              <label>Display Name</label>
              <input class="input" type="text" name="displayName" maxlength="50" required value="${esc(u.displayName || '')}" />
            </div>
            <div class="field">
              <label>Bio (max 150 chars)</label>
              <input class="input" type="text" name="bio" maxlength="150" value="${esc(u.bio || '')}" />
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
              <div class="field">
                <label>Role</label>
                <select class="input" name="role" ${isSelf ? 'disabled' : ''}>
                  <option value="user" ${u.role === 'user' ? 'selected' : ''}>User</option>
                  <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Administrator</option>
                </select>
              </div>
              <div class="field">
                <label>Email Verification</label>
                <select class="input" name="emailVerified">
                  <option value="1" ${u.emailVerified ? 'selected' : ''}>Verified</option>
                  <option value="0" ${!u.emailVerified ? 'selected' : ''}>Unverified</option>
                </select>
              </div>
            </div>
            <button class="btn btn-primary btn-block" type="submit">Save User Changes</button>
          </form>

          <div class="card" style="margin:0">
            <div style="font-weight:700;margin-bottom:8px">Security & Moderation Actions</div>
            ${
              !isSelf
                ? `
              <div class="field" style="margin-bottom:8px">
                <label>Suspension Reason (optional)</label>
                <input class="input" type="text" id="admin-susp-reason" placeholder="Policy violation / spam / abuse" value="${esc(u.suspensionReason || '')}" />
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn ${isSuspended ? 'btn-secondary' : 'btn-danger'} btn-sm" id="modal-toggle-susp">
                  ${isSuspended ? 'Unsuspend Account' : 'Suspend Account'}
                </button>
                <button class="btn btn-secondary btn-sm" id="modal-revoke-sessions">Force Logout All Devices</button>
                <button class="btn btn-danger btn-sm" id="modal-delete-user">Delete User Account</button>
              </div>
            `
                : `<div style="font-size:0.84rem;color:var(--cx-text-muted)">You cannot suspend, demote, or delete your own signed-in admin account from here.</div>`
            }
          </div>
        `
            : `<div class="banner-notice">This user account was soft-deleted on ${esc(formatFullTimestamp(u.deletedAt))}. Its old ChatMail addresses remain permanently reserved.</div>`
        }

        <div class="card" style="margin:0">
          <div style="font-weight:700;margin-bottom:6px">Devices (${detail.devices?.length || 0}) & Presence</div>
          <div style="font-size:0.82rem;color:var(--cx-text-muted);margin-bottom:6px">
            Status: ${u.isOnline ? '<strong style="color:var(--cx-green)">Online Now</strong>' : esc(formatLastSeen(u.lastSeenAt))} · Joined ${esc(formatFullTimestamp(u.createdAt))}
          </div>
          ${
            detail.devices?.length
              ? detail.devices
                  .slice(0, 6)
                  .map(
                    (d) => `
                <div class="setting-row" style="padding:6px 0;font-size:0.82rem">
                  <span>${esc(d.platform)} · ${esc(d.device_label)}</span>
                  <span class="admin-badge ${d.is_active ? 'admin-badge-green' : 'admin-badge-muted'}">${d.is_active ? 'Active' : 'Revoked'}</span>
                </div>
              `,
                  )
                  .join('')
              : `<div style="font-size:0.82rem;color:var(--cx-text-muted)">No recorded device sessions.</div>`
          }
        </div>

        <div class="card" style="margin:0">
          <div style="font-weight:700;margin-bottom:6px">ChatMail History (${detail.chatmailHistory?.length || 0}) & Groups (${detail.groups?.length || 0})</div>
          ${
            detail.chatmailHistory?.length
              ? detail.chatmailHistory
                  .map(
                    (c) => `
                <div class="setting-row" style="padding:5px 0;font-size:0.82rem">
                  <span>${esc(c.chatmail)}</span>
                  <span class="admin-badge ${c.is_current ? 'admin-badge-blue' : 'admin-badge-muted'}">${c.is_current ? 'Current' : 'Reserved Legacy'}</span>
                </div>
              `,
                  )
                  .join('')
              : `<div style="font-size:0.82rem;color:var(--cx-text-muted)">No ChatMail reservations.</div>`
          }
          ${
            detail.groups?.length
              ? `<div style="margin-top:8px;font-size:0.82rem">Groups: ${detail.groups
                  .map((g) => `<span class="admin-badge admin-badge-muted">${esc(g.name)} (${esc(g.role)})</span>`)
                  .join(' ')}</div>`
              : ''
          }
        </div>
      </div>
    `,
    onMount(card, close) {
      card.querySelector('#admin-edit-user-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const payload = {
          displayName: String(fd.get('displayName') || ''),
          bio: String(fd.get('bio') || ''),
          emailVerified: fd.get('emailVerified') === '1',
        };
        if (!isSelf && fd.get('role')) {
          payload.role = String(fd.get('role'));
        }
        try {
          await apiRequest(`/api/admin/users/${encodeURIComponent(u.id)}`, { method: 'PATCH', json: payload });
          showToast('User updated successfully.', 'success');
          close();
          await onChanged();
        } catch (err) {
          showToast(err.message || 'Update failed.', 'error');
        }
      });

      card.querySelector('#modal-toggle-susp')?.addEventListener('click', async () => {
        const reason = card.querySelector('#admin-susp-reason')?.value?.trim() || '';
        const actionLabel = isSuspended ? 'Unsuspend' : 'Suspend';
        const ok = await confirmDialog({
          title: `${actionLabel} User?`,
          message: isSuspended
            ? `Restore active access for ${u.displayName || u.chatmail}?`
            : `Suspend ${u.displayName || u.chatmail}? They will be blocked from messages and calls immediately.`,
          confirmText: actionLabel,
          danger: !isSuspended,
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/admin/users/${encodeURIComponent(u.id)}/suspension`, {
            method: 'POST',
            json: { suspended: !isSuspended, reason },
          });
          showToast(isSuspended ? 'User unsuspended.' : 'User suspended.', 'success');
          close();
          await onChanged();
        } catch (err) {
          showToast(err.message || 'Action failed.', 'error');
        }
      });

      card.querySelector('#modal-revoke-sessions')?.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Force Logout User?',
          message: `Disconnect all active sessions and close realtime connections for ${u.displayName || u.chatmail}?`,
          confirmText: 'Force Logout',
          danger: true,
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/admin/users/${encodeURIComponent(u.id)}/revoke-sessions`, { method: 'POST' });
          showToast('All user sessions revoked.', 'success');
          close();
          await onChanged();
        } catch (err) {
          showToast(err.message || 'Failed to revoke sessions.', 'error');
        }
      });

      card.querySelector('#modal-delete-user')?.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Delete User Account?',
          message: `Permanently deactivate ${u.displayName || u.chatmail} (${u.email})? Old ChatMail addresses remain reserved so nobody can impersonate them.`,
          confirmText: 'Delete Account',
          danger: true,
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/admin/users/${encodeURIComponent(u.id)}`, { method: 'DELETE' });
          showToast('User account deleted.', 'success');
          close();
          await onChanged();
        } catch (err) {
          showToast(err.message || 'Failed to delete user.', 'error');
        }
      });
    },
  });
}

/**
 * Role-gated Administrative, All-Users Management & Moderation Console (Section 26).
 * Strictly accessible only to users whose role === 'admin'.
 */
export async function renderAdminPage(root, { onBack }) {
  const uiState = {
    activeTab: 'users',
    q: '',
    status: 'all',
    role: 'all',
    offset: 0,
    limit: 25,
  };

  async function loadAndDraw() {
    let health;
    let userPage;
    let reports = [];
    let jobs = [];
    let auditLogs = [];

    const qs = new URLSearchParams({
      q: uiState.q,
      status: uiState.status,
      role: uiState.role,
      limit: String(uiState.limit),
      offset: String(uiState.offset),
    });

    try {
      const [h, u, r, j, a] = await Promise.all([
        apiRequest('/api/admin/health'),
        apiRequest(`/api/admin/users?${qs.toString()}`),
        apiRequest('/api/admin/reports'),
        apiRequest('/api/admin/jobs'),
        apiRequest('/api/admin/audit-logs?limit=50'),
      ]);
      health = h;
      userPage = u;
      reports = r.reports || [];
      jobs = j.jobs || [];
      auditLogs = a.logs || [];
    } catch (err) {
      showToast(err.message || 'Admin access denied.', 'error');
      onBack();
      return;
    }

    const meId = store.state.me?.id || '';
    const users = userPage.users || [];
    const summary = userPage.summary || { totalAll: users.length, active: 0, suspended: 0, deleted: 0, admins: 0 };
    const hf = health.providers?.huggingfaceData || {};

    let tabBody = '';
    if (uiState.activeTab === 'users') {
      const startNum = userPage.total === 0 ? 0 : uiState.offset + 1;
      const endNum = uiState.offset + users.length;
      tabBody = `
        <div class="card">
          <div class="admin-filter-bar">
            <form id="admin-user-search-form" style="display:flex;gap:8px;flex:1;min-width:220px">
              <input class="input" type="search" id="admin-user-search" placeholder="Search name, username, ChatMail, email, phone, or ID..." value="${esc(uiState.q)}" />
              <button class="btn btn-primary btn-sm" type="submit">Search</button>
              ${uiState.q ? `<button class="btn btn-ghost btn-sm" type="button" id="admin-search-clear">Clear</button>` : ''}
            </form>
            <select class="input" id="admin-role-filter" style="width:auto;min-width:130px">
              <option value="all" ${uiState.role === 'all' ? 'selected' : ''}>All Roles</option>
              <option value="user" ${uiState.role === 'user' ? 'selected' : ''}>Users Only</option>
              <option value="admin" ${uiState.role === 'admin' ? 'selected' : ''}>Admins Only</option>
            </select>
            <button class="btn btn-secondary btn-sm" type="button" id="admin-refresh-btn">Refresh</button>
          </div>

          <div class="chip-row" style="padding:8px 0 12px">
            ${[
              ['all', `All (${summary.totalAll})`],
              ['active', `Active (${summary.active})`],
              ['suspended', `Suspended (${summary.suspended})`],
              ['deleted', `Deleted (${summary.deleted})`],
            ]
              .map(
                ([val, label]) =>
                  `<button class="chip ${uiState.status === val ? 'active' : ''}" data-user-status="${val}">${label}</button>`,
              )
              .join('')}
          </div>

          ${
            users.length
              ? users
                  .map(
                    (u) => `
              <div class="admin-user-row">
                <div class="avatar">
                  ${renderAvatar(u)}
                  ${u.isOnline ? `<span class="online-dot"></span>` : ''}
                </div>
                <div style="flex:1;min-width:0">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                    <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(u.displayName || 'Unnamed User')}</strong>
                    <span class="${statusBadgeClass(u.accountStatus)}">${esc(u.accountStatus)}</span>
                    ${u.role === 'admin' ? `<span class="admin-badge admin-badge-blue">Admin</span>` : ''}
                    ${u.emailVerified ? `<span class="admin-badge admin-badge-green">Verified</span>` : `<span class="admin-badge admin-badge-amber">Unverified</span>`}
                  </div>
                  <div style="font-size:0.84rem;color:var(--cx-blue);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                    ${esc(u.chatmail || 'no-username')} · <span style="color:var(--cx-text-muted)">${esc(u.email)}</span>
                  </div>
                  <div style="font-size:0.78rem;color:var(--cx-text-subtle);margin-top:2px">
                    ${u.messageCount} msgs · ${u.conversationCount} chats · ${u.groupCount} groups · ${u.activeDeviceCount} active devices · ${formatBytes(u.mediaBytes)} media
                    · ${u.isOnline ? '<span style="color:var(--cx-green)">Online</span>' : esc(formatLastSeen(u.lastSeenAt))}
                  </div>
                  ${u.suspensionReason ? `<div style="font-size:0.78rem;color:var(--cx-red);margin-top:2px">Suspended: ${esc(u.suspensionReason)}</div>` : ''}
                </div>
                <div class="admin-user-actions">
                  <button class="btn btn-primary btn-sm" data-manage-uid="${esc(u.id)}">Manage</button>
                  ${
                    u.id !== meId && u.accountStatus !== 'deleted'
                      ? `<button class="btn ${u.accountStatus === 'suspended' ? 'btn-secondary' : 'btn-danger'} btn-sm" data-susp-uid="${esc(u.id)}" data-suspended="${u.accountStatus === 'suspended' ? '1' : '0'}" data-uname="${esc(u.displayName || u.chatmail || u.id)}">
                          ${u.accountStatus === 'suspended' ? 'Unsuspend' : 'Suspend'}
                         </button>`
                      : ''
                  }
                </div>
              </div>
            `,
                  )
                  .join('')
              : `<div class="empty-state"><h3>No matching users</h3><p>Try clearing filters or search keywords.</p></div>`
          }

          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:12px;border-top:1px solid var(--cx-border);margin-top:8px;font-size:0.84rem;color:var(--cx-text-muted)">
            <span>Showing ${startNum}–${endNum} of ${userPage.total} user(s)</span>
            <div style="display:flex;gap:8px">
              <button class="btn btn-secondary btn-sm" id="admin-prev-page" ${uiState.offset <= 0 ? 'disabled' : ''}>Prev</button>
              <button class="btn btn-secondary btn-sm" id="admin-next-page" ${!userPage.hasMore ? 'disabled' : ''}>Next</button>
            </div>
          </div>
        </div>
      `;
    } else if (uiState.activeTab === 'reports') {
      tabBody = `
        <div class="card">
          <h3 style="margin-top:0">Abuse & Moderation Reports (${reports.length})</h3>
          ${
            reports.length
              ? reports
                  .map(
                    (rep) => `
                <div class="setting-row">
                  <div style="min-width:0">
                    <strong>${esc(rep.category)}</strong> — ${esc(rep.target_chatmail || rep.reported_user_id || 'Content')}
                    <div style="font-size:0.82rem;color:var(--cx-text-muted)">
                      Reporter: ${esc(rep.reporter_chatmail || rep.reporter_user_id)} · ${esc(rep.details || 'No details')}
                    </div>
                    <div style="font-size:0.78rem;color:var(--cx-text-subtle)">Status: <strong>${esc(rep.status)}</strong> · ${esc(formatFullTimestamp(rep.created_at))}</div>
                  </div>
                  <div style="display:flex;gap:6px;flex-wrap:wrap">
                    ${rep.reported_user_id ? `<button class="btn btn-primary btn-sm" data-manage-uid="${esc(rep.reported_user_id)}">Inspect User</button>` : ''}
                    <button class="btn btn-secondary btn-sm" data-rep-id="${esc(rep.id)}" data-rep-status="resolved">Resolve</button>
                    <button class="btn btn-ghost btn-sm" data-rep-id="${esc(rep.id)}" data-rep-status="dismissed">Dismiss</button>
                  </div>
                </div>
              `,
                  )
                  .join('')
              : `<div style="color:var(--cx-text-muted)">No reports in queue.</div>`
          }
        </div>
      `;
    } else if (uiState.activeTab === 'storage') {
      tabBody = `
        <div class="card">
          <h3 style="margin-top:0">Hugging Face Chat & Media Backup</h3>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-bottom:12px">
            <div class="admin-stat-mini"><strong>${esc(health.providers?.storageMode || 'local')}</strong><span>Media Backend</span></div>
            <div class="admin-stat-mini"><strong>${hf.configured ? esc(hf.repoId) : 'Disabled'}</strong><span>HF Chat Repo</span></div>
            <div class="admin-stat-mini"><strong>${hf.commitCount || 0}</strong><span>HF Commits</span></div>
            <div class="admin-stat-mini"><strong>${hf.lastSyncAt ? esc(formatFullTimestamp(hf.lastSyncAt)) : 'Never'}</strong><span>Last Sync</span></div>
          </div>
          ${hf.lastError ? `<div class="banner-notice banner-warn">Last sync error: ${esc(hf.lastError)}</div>` : ''}
          <button class="btn btn-primary btn-sm" id="admin-hf-sync-tab">Sync All Users & Chats to Hugging Face Now</button>
        </div>
        <div class="card">
          <h3 style="margin-top:0">24h Media Expiry Queue (${jobs.length})</h3>
          ${
            jobs.length
              ? jobs
                  .slice(0, 30)
                  .map(
                    (j) => `
                <div class="setting-row">
                  <span style="font-size:0.84rem">${esc(j.object_key)} · attempts: ${j.attempts}</span>
                  <strong>${esc(j.status)}</strong>
                </div>
              `,
                  )
                  .join('')
              : `<div style="color:var(--cx-text-muted)">No expiry jobs queued.</div>`
          }
        </div>
      `;
    } else {
      tabBody = `
        <div class="card">
          <h3 style="margin-top:0">Feature Configuration</h3>
          <form id="admin-config-form" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
            <input class="input" style="flex:1;min-width:150px" type="text" name="key" placeholder="Config key (e.g. maintenance_banner)" required />
            <input class="input" style="flex:2;min-width:200px" type="text" name="value" placeholder="Value" />
            <button class="btn btn-primary btn-sm" type="submit">Save Config</button>
          </form>
          ${
            health.featureConfig?.length
              ? health.featureConfig
                  .map(
                    (c) => `
                <div class="setting-row" style="font-size:0.84rem">
                  <code>${esc(c.key)}</code>
                  <span>${esc(c.value)}</span>
                </div>
              `,
                  )
                  .join('')
              : `<div style="color:var(--cx-text-muted);font-size:0.84rem">No custom feature flags configured.</div>`
          }
        </div>
        <div class="card">
          <h3 style="margin-top:0">Admin Audit Log (${auditLogs.length})</h3>
          ${
            auditLogs.length
              ? auditLogs
                  .map(
                    (log) => `
                <div class="setting-row" style="font-size:0.83rem">
                  <div>
                    <strong>${esc(log.action)}</strong> on <code>${esc(log.target_type)}:${esc(log.target_id)}</code>
                    <div style="font-size:0.78rem;color:var(--cx-text-muted)">By ${esc(log.admin_name || log.admin_chatmail || log.admin_user_id)} · ${esc(log.metadata_json || '{}')}</div>
                  </div>
                  <span style="color:var(--cx-text-subtle)">${esc(formatFullTimestamp(log.created_at))}</span>
                </div>
              `,
                  )
                  .join('')
              : `<div style="color:var(--cx-text-muted)">No moderation actions logged yet.</div>`
          }
        </div>
      `;
    }

    root.innerHTML = `
      <div class="settings-page admin-page">
        <div class="top-header">
          <div class="header-brand">
            <button class="icon-btn" id="admin-back" aria-label="Back">${icon('back')}</button>
            <span>${icon('shield', 20)} ChatX Admin Panel</span>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-secondary btn-sm" id="admin-hf-sync">Sync Chat Data to HF</button>
            <button class="btn btn-secondary btn-sm" id="admin-run-cleanup">Run 24h Cleanup</button>
          </div>
        </div>
        <div class="settings-list admin-container">
          <div class="admin-stats-grid">
            <div class="card admin-stat-card"><strong>${health.metrics.totalUsers}</strong><div>Total Users</div></div>
            <div class="card admin-stat-card"><strong>${health.metrics.activeUsers ?? summary.active}</strong><div>Active</div></div>
            <div class="card admin-stat-card"><strong>${health.metrics.suspendedUsers}</strong><div>Suspended</div></div>
            <div class="card admin-stat-card"><strong>${health.metrics.onlineUsers}</strong><div>Online Now</div></div>
            <div class="card admin-stat-card"><strong>${health.metrics.totalMessages}</strong><div>Messages</div></div>
            <div class="card admin-stat-card"><strong>${health.metrics.openReports}</strong><div>Open Reports</div></div>
            <div class="card admin-stat-card"><strong>${health.metrics.activeMediaObjects}</strong><div>Media (${formatBytes(health.metrics.activeMediaBytes)})</div></div>
            <div class="card admin-stat-card"><strong>${hf.configured ? `${hf.commitCount || 0} syncs` : 'Off'}</strong><div>HF Backup</div></div>
          </div>

          <div class="admin-tabs">
            ${[
              ['users', `All Users (${summary.totalAll})`],
              ['reports', `Reports (${reports.length})`],
              ['storage', `Storage & HF (${jobs.length})`],
              ['audit', `Audit & Config (${auditLogs.length})`],
            ]
              .map(
                ([id, label]) =>
                  `<button class="btn btn-sm ${uiState.activeTab === id ? 'btn-primary' : 'btn-secondary'}" data-admin-tab="${id}">${label}</button>`,
              )
              .join('')}
          </div>

          ${tabBody}
        </div>
      </div>
    `;

    root.querySelector('#admin-back').addEventListener('click', onBack);

    const runHfSync = async () => {
      try {
        const res = await apiRequest('/api/admin/hf-sync', { method: 'POST' });
        const s = res.sync || {};
        showToast(`Hugging Face sync done: ${s.conversationsSynced || 0} chats, ${s.filesCommitted || 0} files`, 'success');
        await loadAndDraw();
      } catch (err) {
        showToast(err.message || 'Hugging Face sync failed.', 'error');
      }
    };
    root.querySelector('#admin-hf-sync')?.addEventListener('click', runHfSync);
    root.querySelector('#admin-hf-sync-tab')?.addEventListener('click', runHfSync);

    root.querySelector('#admin-run-cleanup').addEventListener('click', async () => {
      const res = await apiRequest('/api/admin/jobs/run-cleanup', { method: 'POST' });
      showToast(`Cleanup sweep done: ${res.stats.deletedExpired} expired deleted, ${res.stats.retried} retried`, 'success');
      await loadAndDraw();
    });

    root.querySelectorAll('[data-admin-tab]').forEach((b) => {
      b.addEventListener('click', () => {
        uiState.activeTab = b.getAttribute('data-admin-tab');
        loadAndDraw();
      });
    });

    root.querySelector('#admin-user-search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      uiState.q = root.querySelector('#admin-user-search')?.value?.trim() || '';
      uiState.offset = 0;
      loadAndDraw();
    });

    root.querySelector('#admin-search-clear')?.addEventListener('click', () => {
      uiState.q = '';
      uiState.offset = 0;
      loadAndDraw();
    });

    root.querySelector('#admin-role-filter')?.addEventListener('change', (e) => {
      uiState.role = e.target.value;
      uiState.offset = 0;
      loadAndDraw();
    });

    root.querySelector('#admin-refresh-btn')?.addEventListener('click', () => loadAndDraw());

    root.querySelectorAll('[data-user-status]').forEach((b) => {
      b.addEventListener('click', () => {
        uiState.status = b.getAttribute('data-user-status');
        uiState.offset = 0;
        loadAndDraw();
      });
    });

    root.querySelector('#admin-prev-page')?.addEventListener('click', () => {
      uiState.offset = Math.max(0, uiState.offset - uiState.limit);
      loadAndDraw();
    });

    root.querySelector('#admin-next-page')?.addEventListener('click', () => {
      if (userPage.hasMore) {
        uiState.offset += uiState.limit;
        loadAndDraw();
      }
    });

    root.querySelectorAll('[data-manage-uid]').forEach((b) => {
      b.addEventListener('click', () => {
        openUserManageModal(b.getAttribute('data-manage-uid'), meId, loadAndDraw);
      });
    });

    root.querySelectorAll('[data-susp-uid]').forEach((b) => {
      b.addEventListener('click', async () => {
        const uid = b.getAttribute('data-susp-uid');
        const currentlySusp = b.getAttribute('data-suspended') === '1';
        const uname = b.getAttribute('data-uname') || 'this user';
        const ok = await confirmDialog({
          title: currentlySusp ? 'Unsuspend User?' : 'Suspend User?',
          message: currentlySusp
            ? `Restore account access for ${uname}?`
            : `Suspend ${uname}? They will immediately lose access to messaging and calls.`,
          confirmText: currentlySusp ? 'Unsuspend' : 'Suspend',
          danger: !currentlySusp,
        });
        if (!ok) return;
        await apiRequest(`/api/admin/users/${encodeURIComponent(uid)}/suspension`, {
          method: 'POST',
          json: { suspended: !currentlySusp, reason: currentlySusp ? '' : 'Moderation review' },
        });
        showToast(currentlySusp ? 'User unsuspended' : 'User suspended', 'success');
        await loadAndDraw();
      });
    });

    root.querySelectorAll('[data-rep-id]').forEach((b) => {
      b.addEventListener('click', async () => {
        await apiRequest(`/api/admin/reports/${encodeURIComponent(b.getAttribute('data-rep-id'))}`, {
          method: 'PATCH',
          json: { status: b.getAttribute('data-rep-status') },
        });
        await loadAndDraw();
      });
    });

    root.querySelector('#admin-config-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await apiRequest('/api/admin/config', {
        method: 'PUT',
        json: { key: fd.get('key'), value: fd.get('value') },
      });
      showToast('Configuration updated.', 'success');
      await loadAndDraw();
    });
  }

  await loadAndDraw();
}
