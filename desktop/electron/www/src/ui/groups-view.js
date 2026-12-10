import { apiRequest, uploadImageFile } from '../api/client.js';
import { store } from '../state/store.js';
import { confirmDialog, esc, icon, initials, openModal, showToast } from '../utils/dom.js';
import { callManager } from '../webrtc/call-manager.js';
import { refreshConversations } from './chats-list.js';

/**
 * Groups Section: My Groups, Search Groups, Create Group, Group Invitations,
 * Group Profile, Admin/Member Controls, and Group Calls.
 */
export function renderGroupsView(container, { onOpenChat }) {
  const groups = store.state.groups || [];
  const invitations = store.state.groupInvitations || [];

  container.innerHTML = `
    <div class="pane-scroll">
      <div style="display:flex;gap:8px;margin-bottom:10px">
        <div class="search-box" style="flex:1;margin-bottom:0">
          ${icon('search', 18)}
          <input type="text" id="groups-search-input" placeholder="Search groups..." />
        </div>
        <button class="btn btn-primary btn-sm" id="btn-new-group">${icon('plus', 16)} New Group</button>
      </div>

      ${
        invitations.length
          ? `
        <div style="font-weight:700;font-size:0.84rem;color:var(--cx-blue);margin:10px 4px 6px;text-transform:uppercase">
          Group Invitations (${invitations.length})
        </div>
        ${invitations
          .map(
            (inv) => `
          <div class="card">
            <div style="font-weight:700">${esc(inv.groupName)}</div>
            <div style="font-size:0.84rem;color:var(--cx-text-muted)">Invited by ${esc(inv.invitedByName)} (${esc(inv.invitedByChatmail)})</div>
            <div style="display:flex;gap:8px;margin-top:10px">
              <button class="btn btn-primary btn-sm" data-inv-accept="${esc(inv.id)}">Accept</button>
              <button class="btn btn-ghost btn-sm" data-inv-decline="${esc(inv.id)}">Decline</button>
            </div>
          </div>
        `,
          )
          .join('')}
      `
          : ''
      }

      <div style="font-weight:700;font-size:0.84rem;color:var(--cx-text-muted);margin:10px 4px 6px;text-transform:uppercase">
        My Groups (${groups.length})
      </div>
      ${
        groups.length
          ? groups
              .map(
                (g) => `
            <div class="chat-row" data-group-id="${esc(g.id)}" data-conv-id="${esc(g.conversationId)}">
              <div class="avatar-wrap">
                <div class="avatar">${g.avatarUrl ? `<img src="${esc(g.avatarUrl)}" alt=""/>` : esc(initials(g.name))}</div>
              </div>
              <div class="chat-row-body">
                <div class="chat-row-top">
                  <div class="chat-name">${esc(g.name)}</div>
                  <span style="font-size:0.75rem;color:var(--cx-blue);font-weight:600">${esc(g.myRole)}</span>
                </div>
                <div class="chat-last-msg">${g.memberCount} member(s) · ${esc(g.description || 'Tap to open chat')}</div>
              </div>
              <button class="btn btn-secondary btn-sm" data-group-info="${esc(g.id)}">Info</button>
            </div>
          `,
              )
              .join('')
          : `<div class="empty-state"><h3>No groups yet</h3><p>Create a group to chat or start group audio/video calls.</p></div>`
      }
    </div>
  `;

  container.querySelector('#btn-new-group').addEventListener('click', () => openCreateGroupModal(onOpenChat));
  let searchTimer = null;
  container.querySelector('#groups-search-input').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => refreshGroups(e.target.value), 200);
  });

  container.querySelectorAll('[data-inv-accept]').forEach((b) => {
    b.addEventListener('click', async () => {
      await apiRequest(`/api/groups/invitations/${encodeURIComponent(b.getAttribute('data-inv-accept'))}/accept`, {
        method: 'POST',
      });
      showToast('Joined group!', 'success');
      await refreshGroups();
      await refreshConversations();
    });
  });
  container.querySelectorAll('[data-inv-decline]').forEach((b) => {
    b.addEventListener('click', async () => {
      await apiRequest(`/api/groups/invitations/${encodeURIComponent(b.getAttribute('data-inv-decline'))}/decline`, {
        method: 'POST',
      });
      await refreshGroups();
    });
  });

  container.querySelectorAll('[data-group-id]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-group-info]')) return;
      onOpenChat(row.getAttribute('data-conv-id'));
    });
  });
  container.querySelectorAll('[data-group-info]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openGroupProfileModal(btn.getAttribute('data-group-info'), () => refreshGroups());
    });
  });
}

export function openCreateGroupModal(onOpenChat) {
  openModal({
    title: 'Create New Group',
    contentHtml: `
      <form id="create-group-form">
        <div class="field">
          <label>Group Name</label>
          <input class="input" type="text" name="name" required maxlength="60" placeholder="Engineering Team" />
        </div>
        <div class="field">
          <label>Group Description</label>
          <textarea class="input" name="description" maxlength="300" placeholder="What is this group about?"></textarea>
        </div>
        <div class="field">
          <label>Group Image (Optional)</label>
          <input class="input" type="file" name="avatar" accept="image/jpeg,image/png,image/webp" />
        </div>
        <div class="field">
          <label>Invite Users (comma-separated usernames or ChatMails)</label>
          <input class="input" type="text" name="invites" placeholder="rahul@chatx, priya" />
        </div>
        <div class="field">
          <label>Who Can Send Messages</label>
          <select class="input" name="whoCanSend">
            <option value="all">All Members</option>
            <option value="admins">Admins Only</option>
          </select>
        </div>
        <button class="btn btn-primary btn-block" type="submit">Create Group</button>
      </form>
    `,
    onMount(card, close) {
      card.querySelector('#create-group-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          let avatarMediaId = null;
          const file = fd.get('avatar');
          if (file && file.size > 0) {
            const up = await uploadImageFile(file, { purpose: 'group_avatar' });
            avatarMediaId = up.mediaId;
          }
          const memberUserIds = [];
          const rawInv = String(fd.get('invites') || '');
          for (const token of rawInv.split(',').map((s) => s.trim()).filter(Boolean)) {
            const res = await apiRequest(`/api/users/search?q=${encodeURIComponent(token)}&limit=3`);
            if (res.users[0]) memberUserIds.push(res.users[0].id);
          }

          const created = await apiRequest('/api/groups', {
            method: 'POST',
            json: {
              name: fd.get('name'),
              description: fd.get('description'),
              avatarMediaId,
              memberUserIds,
              whoCanSend: fd.get('whoCanSend'),
            },
          });
          showToast('Group created!', 'success');
          close();
          await refreshGroups();
          await refreshConversations();
          if (onOpenChat && created.group?.conversationId) {
            onOpenChat(created.group.conversationId);
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}

export async function openGroupProfileModal(groupId, onUpdated) {
  let group;
  try {
    const res = await apiRequest(`/api/groups/${encodeURIComponent(groupId)}`);
    group = res.group;
  } catch (err) {
    showToast(err.message, 'error');
    return;
  }

  const me = store.state.me;
  const isAdmin = group.myRole === 'owner' || group.myRole === 'admin';
  const canEditInfo = isAdmin || group.whoCanEditInfo === 'all';
  const canAdd = isAdmin || group.whoCanAddMembers === 'all';

  openModal({
    title: 'Group Profile',
    contentHtml: `
      <div style="text-align:center;margin-bottom:14px">
        <div class="avatar" style="width:76px;height:76px;margin:0 auto 8px;font-size:1.3rem">
          ${group.avatarUrl ? `<img src="${esc(group.avatarUrl)}" alt=""/>` : esc(initials(group.name))}
        </div>
        <div style="font-size:1.2rem;font-weight:700">${esc(group.name)}</div>
        <div style="color:var(--cx-text-muted);font-size:0.86rem">${esc(group.description || 'No description')}</div>
        <div style="display:flex;gap:8px;justify-content:center;margin-top:10px">
          <button class="btn btn-primary btn-sm" id="gp-call-audio">${icon('calls', 15)} Group Audio Call</button>
          <button class="btn btn-secondary btn-sm" id="gp-call-video">${icon('video', 15)} Group Video Call</button>
        </div>
      </div>

      ${
        canEditInfo
          ? `
        <form id="gp-edit-form" class="card">
          <div style="font-weight:700;margin-bottom:8px">Group Settings & Permissions</div>
          <div class="field"><label>Group Name</label><input class="input" name="name" value="${esc(group.name)}" required maxlength="60" /></div>
          <div class="field"><label>Description</label><input class="input" name="description" value="${esc(group.description)}" maxlength="300" /></div>
          ${
            isAdmin
              ? `
            <div class="field"><label>Who Can Send Messages</label>
              <select class="input" name="whoCanSend">
                <option value="all" ${group.whoCanSend === 'all' ? 'selected' : ''}>All Members</option>
                <option value="admins" ${group.whoCanSend === 'admins' ? 'selected' : ''}>Admins Only</option>
              </select>
            </div>
            <div class="field"><label>Who Can Edit Group Info</label>
              <select class="input" name="whoCanEditInfo">
                <option value="admins" ${group.whoCanEditInfo === 'admins' ? 'selected' : ''}>Admins Only</option>
                <option value="all" ${group.whoCanEditInfo === 'all' ? 'selected' : ''}>All Members</option>
              </select>
            </div>
            <div class="field"><label>Who Can Add Members</label>
              <select class="input" name="whoCanAddMembers">
                <option value="admins" ${group.whoCanAddMembers === 'admins' ? 'selected' : ''}>Admins Only</option>
                <option value="all" ${group.whoCanAddMembers === 'all' ? 'selected' : ''}>All Members</option>
              </select>
            </div>
          `
              : ''
          }
          <button class="btn btn-primary btn-sm" type="submit">Save Group Info</button>
        </form>
      `
          : ''
      }

      ${
        canAdd
          ? `
        <form id="gp-add-member" class="card">
          <div style="font-weight:700;margin-bottom:8px">Add or Invite Member</div>
          <div style="display:flex;gap:8px">
            <input class="input" name="query" placeholder="Search ChatMail or username" required />
            <button class="btn btn-secondary btn-sm" type="submit" data-mode="invite">Invite</button>
            <button class="btn btn-primary btn-sm" type="button" id="gp-direct-add">Add</button>
          </div>
        </form>
      `
          : ''
      }

      <div class="card">
        <div style="font-weight:700;margin-bottom:8px">Members (${group.members.length})</div>
        ${group.members
          .map(
            (m) => `
          <div class="setting-row">
            <div>
              <strong>${esc(m.displayName)}</strong>
              <div style="font-size:0.78rem;color:var(--cx-blue)">${esc(m.chatmail)} · ${esc(m.role)}</div>
            </div>
            ${
              isAdmin && m.id !== me?.id && m.role !== 'owner'
                ? `
              <div style="display:flex;gap:6px">
                <button class="btn btn-secondary btn-sm" data-toggle-admin="${esc(m.id)}" data-role="${m.role}">
                  ${m.role === 'admin' ? 'Remove Admin' : 'Make Admin'}
                </button>
                <button class="btn btn-danger btn-sm" data-remove-member="${esc(m.id)}">Remove</button>
              </div>
            `
                : ''
            }
          </div>
        `,
          )
          .join('')}
      </div>

      <div style="display:flex;gap:8px;margin-top:12px">
        <button class="btn btn-secondary" style="flex:1" id="gp-leave">Leave Group</button>
        ${isAdmin ? `<button class="btn btn-danger" style="flex:1" id="gp-delete">Delete Group</button>` : ''}
      </div>
    `,
    onMount(card, close) {
      card.querySelector('#gp-call-audio').addEventListener('click', () => {
        close();
        callManager.startOrJoinGroupCall(group, 'audio');
      });
      card.querySelector('#gp-call-video').addEventListener('click', () => {
        close();
        callManager.startOrJoinGroupCall(group, 'video');
      });

      card.querySelector('#gp-edit-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await apiRequest(`/api/groups/${encodeURIComponent(groupId)}`, {
            method: 'PATCH',
            json: {
              name: fd.get('name'),
              description: fd.get('description'),
              ...(isAdmin
                ? {
                    whoCanSend: fd.get('whoCanSend'),
                    whoCanEditInfo: fd.get('whoCanEditInfo'),
                    whoCanAddMembers: fd.get('whoCanAddMembers'),
                  }
                : {}),
            },
          });
          showToast('Group updated', 'success');
          close();
          if (onUpdated) onUpdated();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      const addOrInvite = async (mode) => {
        const q = card.querySelector('#gp-add-member input[name="query"]').value.trim();
        if (!q) return;
        try {
          const found = await apiRequest(`/api/users/search?q=${encodeURIComponent(q)}&limit=3`);
          if (!found.users[0]) throw new Error('User not found.');
          const endpoint = mode === 'invite' ? 'invitations' : 'members';
          await apiRequest(`/api/groups/${encodeURIComponent(groupId)}/${endpoint}`, {
            method: 'POST',
            json: { userId: found.users[0].id },
          });
          showToast(mode === 'invite' ? 'Invitation sent!' : 'Member added!', 'success');
          close();
          openGroupProfileModal(groupId, onUpdated);
        } catch (err) {
          showToast(err.message, 'error');
        }
      };

      card.querySelector('#gp-add-member')?.addEventListener('submit', (e) => {
        e.preventDefault();
        addOrInvite('invite');
      });
      card.querySelector('#gp-direct-add')?.addEventListener('click', () => addOrInvite('direct'));

      card.querySelectorAll('[data-toggle-admin]').forEach((b) => {
        b.addEventListener('click', async () => {
          const uid = b.getAttribute('data-toggle-admin');
          const nextRole = b.getAttribute('data-role') === 'admin' ? 'member' : 'admin';
          try {
            await apiRequest(`/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(uid)}`, {
              method: 'PATCH',
              json: { role: nextRole },
            });
            close();
            openGroupProfileModal(groupId, onUpdated);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      card.querySelectorAll('[data-remove-member]').forEach((b) => {
        b.addEventListener('click', async () => {
          const uid = b.getAttribute('data-remove-member');
          await apiRequest(`/api/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(uid)}`, {
            method: 'DELETE',
          });
          close();
          openGroupProfileModal(groupId, onUpdated);
        });
      });

      card.querySelector('#gp-leave').addEventListener('click', async () => {
        const ok = await confirmDialog({ title: 'Leave Group', message: `Leave "${group.name}"?`, confirmText: 'Leave' });
        if (!ok) return;
        await apiRequest(`/api/groups/${encodeURIComponent(groupId)}/leave`, { method: 'POST' });
        close();
        await refreshGroups();
        await refreshConversations();
      });

      card.querySelector('#gp-delete')?.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Delete Group',
          message: `Permanently delete "${group.name}" for all members?`,
          confirmText: 'Delete Group',
          danger: true,
        });
        if (!ok) return;
        await apiRequest(`/api/groups/${encodeURIComponent(groupId)}`, { method: 'DELETE' });
        close();
        await refreshGroups();
        await refreshConversations();
      });
    },
  });
}

export async function refreshGroups(q = '') {
  try {
    const [gRes, iRes] = await Promise.all([
      apiRequest(`/api/groups?q=${encodeURIComponent(q)}`),
      apiRequest('/api/groups/invitations'),
    ]);
    store.patch({ groups: gRes.groups || [], groupInvitations: iRes.invitations || [] }, 'groups');
  } catch {
    // ignore
  }
}
