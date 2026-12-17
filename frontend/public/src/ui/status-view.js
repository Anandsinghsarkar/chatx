import { apiRequest, uploadImageFile } from '../api/client.js';
import { store } from '../state/store.js';
import { saveDeviceStatuses } from '../utils/device-vault.js';
import { confirmDialog, esc, formatShortTime, icon, initials, openModal, showToast } from '../utils/dom.js';
import { ensureLocalMediaCached, getLocalMediaRecord, saveLocalMedia } from '../utils/media-cache.js';

/**
 * Status Section (24-hour image status updates, Recent/Viewed/Muted updates,
 * Status Privacy, Viewers list, and Delete own status).
 */
export function renderStatusView(container) {
  const me = store.state.me;
  const feed = store.state.statusFeed || {
    myStatuses: [],
    recentUpdates: [],
    viewedUpdates: [],
    mutedUpdates: [],
  };

  const renderBucketList = (buckets, emptyMsg) =>
    buckets.length
      ? buckets
          .map(
            (b) => `
          <div class="chat-row" data-view-bucket="${esc(b.user.id)}">
            <div class="avatar-wrap">
              <div class="status-avatar-ring ${b.hasUnviewed ? '' : 'viewed'}">
                <div class="avatar">${b.user.avatarUrl ? `<img src="${esc(b.user.avatarUrl)}" alt=""/>` : esc(initials(b.user.displayName))}</div>
              </div>
            </div>
            <div class="chat-row-body">
              <div class="chat-name">${esc(b.user.displayName)}</div>
              <div class="chat-mail-sub">${esc(b.user.chatmail)}</div>
              <div class="chat-last-msg">${b.items.length} update(s) · ${esc(formatShortTime(b.latestAt))}</div>
            </div>
            <button class="btn btn-ghost btn-sm" data-mute-status="${esc(b.user.id)}" data-muted="${b.isMuted ? '1' : '0'}">
              ${b.isMuted ? 'Unmute' : 'Mute'}
            </button>
          </div>
        `,
          )
          .join('')
      : `<div style="color:var(--cx-text-muted);font-size:0.88rem;padding:6px 2px">${esc(emptyMsg)}</div>`;

  container.innerHTML = `
    <div class="pane-scroll">
      <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px">
        <div style="display:flex;align-items:center;gap:12px;cursor:pointer" id="my-status-open">
          <div class="avatar-wrap">
            <div class="status-avatar-ring ${feed.myStatuses.length ? '' : 'viewed'}">
              <div class="avatar">${me?.avatarUrl ? `<img src="${esc(me.avatarUrl)}" alt=""/>` : esc(initials(me?.displayName))}</div>
            </div>
          </div>
          <div>
            <div style="font-weight:700">My Status</div>
            <div style="font-size:0.84rem;color:var(--cx-text-muted)">
              ${feed.myStatuses.length ? `${feed.myStatuses.length} active update(s) · expires in 24h` : 'Tap Add Status to share an image update'}
            </div>
          </div>
        </div>
        <button class="btn btn-primary btn-sm" id="btn-add-status">${icon('plus', 16)} Add Status</button>
      </div>

      <div style="font-weight:700;font-size:0.84rem;color:var(--cx-text-muted);margin:12px 4px 6px;text-transform:uppercase">Recent Updates</div>
      ${renderBucketList(feed.recentUpdates, 'No new status updates.')}

      <div style="font-weight:700;font-size:0.84rem;color:var(--cx-text-muted);margin:16px 4px 6px;text-transform:uppercase">Viewed Updates</div>
      ${renderBucketList(feed.viewedUpdates, 'No viewed updates yet.')}

      <div style="font-weight:700;font-size:0.84rem;color:var(--cx-text-muted);margin:16px 4px 6px;text-transform:uppercase">Muted Updates</div>
      ${renderBucketList(feed.mutedUpdates, 'No muted status updates.')}
    </div>
  `;

  container.querySelector('#btn-add-status').addEventListener('click', openAddStatusModal);
  container.querySelector('#my-status-open').addEventListener('click', () => {
    if (feed.myStatuses.length > 0) {
      openMyStatusesModal(feed.myStatuses);
    } else {
      openAddStatusModal();
    }
  });

  container.querySelectorAll('[data-mute-status]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const targetId = btn.getAttribute('data-mute-status');
      const currentlyMuted = btn.getAttribute('data-muted') === '1';
      await apiRequest(`/api/statuses/users/${encodeURIComponent(targetId)}/mute`, {
        method: 'POST',
        json: { muted: !currentlyMuted },
      });
      await refreshStatusFeed();
    });
  });

  container.querySelectorAll('[data-view-bucket]').forEach((row) => {
    row.addEventListener('click', () => {
      const uid = row.getAttribute('data-view-bucket');
      const allBuckets = [...feed.recentUpdates, ...feed.viewedUpdates, ...feed.mutedUpdates];
      const bucket = allBuckets.find((b) => b.user.id === uid);
      if (bucket) openStatusViewerModal(bucket);
    });
  });
}

function openAddStatusModal() {
  openModal({
    title: 'Add Image Status (24h)',
    contentHtml: `
      <form id="add-status-form">
        <div class="field">
          <label>Select Image (JPG, PNG, WEBP · auto-optimized)</label>
          <input class="input" type="file" name="image" accept="image/*" required />
        </div>
        <div class="field">
          <label>Caption (Optional)</label>
          <input class="input" type="text" name="caption" maxlength="200" placeholder="What's happening?" />
        </div>
        <div class="field">
          <label>Status Privacy</label>
          <select class="input" name="privacyMode" id="st-priv-mode">
            <option value="everyone">Everyone</option>
            <option value="contacts">My Chat Contacts Only</option>
            <option value="except">Contacts Except Specific Users</option>
            <option value="only">Only Share With Specific Users</option>
          </select>
        </div>
        <div class="field hidden" id="st-targets-wrap">
          <label>Target User ChatMails or User IDs (comma-separated)</label>
          <input class="input" type="text" name="targetQuery" placeholder="e.g. rahul@chatx" />
        </div>
        <button class="btn btn-primary btn-block" type="submit">Post Status</button>
      </form>
    `,
    onMount(card, close) {
      const privSelect = card.querySelector('#st-priv-mode');
      const targetsWrap = card.querySelector('#st-targets-wrap');
      privSelect.addEventListener('change', () => {
        const v = privSelect.value;
        targetsWrap.classList.toggle('hidden', v !== 'except' && v !== 'only');
      });

      card.querySelector('#add-status-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const file = fd.get('image');
        const privacyMode = fd.get('privacyMode');
        const targetRaw = String(fd.get('targetQuery') || '');

        let targetUserIds = [];
        if ((privacyMode === 'except' || privacyMode === 'only') && targetRaw.trim()) {
          for (const token of targetRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
            const res = await apiRequest(`/api/users/search?q=${encodeURIComponent(token)}&limit=5`);
            if (res.users[0]) targetUserIds.push(res.users[0].id);
          }
        }

        try {
          const submitBtn = card.querySelector('button[type="submit"]');
          if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Posting Status...';
          }
          const uploaded = await uploadImageFile(file, { purpose: 'status_image' });
          const savedFile = uploaded.preparedFile || file;
          await saveLocalMedia(uploaded.mediaId, savedFile, {
            filename: savedFile.name || 'status.jpg',
            mimeType: savedFile.type || 'image/jpeg',
            saveToGallery: false,
          }).catch(() => {});
          await apiRequest('/api/statuses', {
            method: 'POST',
            json: {
              mediaId: uploaded.mediaId,
              caption: fd.get('caption'),
              privacyMode,
              targetUserIds,
            },
          });
          showToast('Status posted (expires in 24h)', 'success');
          close();
          await refreshStatusFeed();
        } catch (err) {
          showToast(err.message, 'error');
          const submitBtn = card.querySelector('button[type="submit"]');
          if (submitBtn && submitBtn.isConnected) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Post Status';
          }
        }
      });
    },
  });
}

function openMyStatusesModal(items) {
  openModal({
    title: 'My Status Updates',
    contentHtml: items
      .map(
        (s) => `
      <div class="card">
        <img src="${esc(s.imageUrl)}" alt="Status" style="width:100%;max-height:240px;object-fit:cover;border-radius:12px" />
        ${s.caption ? `<div style="margin-top:8px">${esc(s.caption)}</div>` : ''}
        <div style="font-size:0.8rem;color:var(--cx-text-muted);margin-top:4px">
          Privacy: ${esc(s.privacyMode)} · ${s.viewersCount} viewer(s)
        </div>
        ${
          s.viewers.length
            ? `<div style="margin-top:6px;font-size:0.82rem"><strong>Viewers:</strong> ${s.viewers.map((v) => esc(v.displayName)).join(', ')}</div>`
            : ''
        }
        <button class="btn btn-danger btn-sm" style="margin-top:10px" data-del-status="${esc(s.id)}">Delete Status</button>
      </div>
    `,
      )
      .join(''),
    onMount(card, close) {
      card.querySelectorAll('[data-del-status]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ok = await confirmDialog({
            title: 'Delete Status',
            message: 'Remove this status update immediately?',
            confirmText: 'Delete',
            danger: true,
          });
          if (!ok) return;
          await apiRequest(`/api/statuses/${encodeURIComponent(btn.getAttribute('data-del-status'))}`, {
            method: 'DELETE',
          });
          close();
          await refreshStatusFeed();
          showToast('Status deleted', 'success');
        });
      });
    },
  });
}

async function openStatusViewerModal(bucket) {
  let idx = 0;
  const drawItem = async (card) => {
    const item = bucket.items[idx];
    if (!item) return;
    await apiRequest(`/api/statuses/${encodeURIComponent(item.id)}/view`, { method: 'POST' }).catch(() => {});
    const cached = item.mediaId ? await getLocalMediaRecord(item.mediaId).catch(() => null) : null;
    const imgSrc = cached?.blob ? URL.createObjectURL(cached.blob) : item.imageUrl;
    card.querySelector('.modal-body').innerHTML = `
      <div>
        <div style="font-size:0.84rem;color:var(--cx-text-muted);margin-bottom:8px">
          ${esc(bucket.user.displayName)} (${esc(bucket.user.chatmail)}) · ${idx + 1} / ${bucket.items.length}
          ${cached?.blob ? ' · <span style="color:var(--cx-green)">Saved on device</span>' : ''}
        </div>
        <img src="${esc(imgSrc)}" alt="Status" style="width:100%;max-height:360px;object-fit:contain;border-radius:14px;background:#0f172a" />
        ${item.caption ? `<div style="margin-top:10px;text-align:center">${esc(item.caption)}</div>` : ''}
        <div style="display:flex;justify-content:space-between;margin-top:14px">
          <button class="btn btn-secondary btn-sm" id="st-prev" ${idx === 0 ? 'disabled' : ''}>Previous</button>
          <button class="btn btn-primary btn-sm" id="st-next">${idx + 1 < bucket.items.length ? 'Next' : 'Done'}</button>
        </div>
      </div>
    `;
    card.querySelector('#st-prev').addEventListener('click', () => {
      if (idx > 0) { idx--; drawItem(card); }
    });
    card.querySelector('#st-next').addEventListener('click', () => {
      if (idx + 1 < bucket.items.length) { idx++; drawItem(card); }
      else {
        document.getElementById('modal-root').innerHTML = '';
        refreshStatusFeed();
      }
    });
  };

  openModal({
    title: `${bucket.user.displayName}'s Status`,
    contentHtml: '<div>Loading…</div>',
    onMount(card) {
      drawItem(card);
    },
  });
}

export async function refreshStatusFeed() {
  try {
    const feed = await apiRequest('/api/statuses');
    store.patch({ statusFeed: feed }, 'status');
    const meId = store.state.me?.id;
    if (meId) await saveDeviceStatuses(meId, feed);
    if (store.state.settings?.app?.mediaAutoDownload !== false) {
      const allItems = [
        ...(feed.myStatuses || []),
        ...(feed.recentUpdates || []).flatMap((b) => b.items || []),
        ...(feed.viewedUpdates || []).flatMap((b) => b.items || []),
      ];
      for (const st of allItems.slice(0, 20)) {
        if (st?.mediaId && st?.imageUrl) {
          ensureLocalMediaCached(st.mediaId, st.imageUrl, { filename: `status-${st.id}.jpg` }).catch(() => {});
        }
      }
    }
  } catch {
    // ignore transient error
  }
}
