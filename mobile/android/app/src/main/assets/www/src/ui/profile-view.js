import { apiRequest, uploadImageFile } from '../api/client.js';
import { store } from '../state/store.js';
import { confirmDialog, esc, formatLastSeen, icon, initials, openModal, showToast } from '../utils/dom.js';
import { decodeQrFromImageFile } from '../utils/qr-decoder.js';
import { renderQrSvg, renderQrToCanvas } from '../utils/qr-encoder.js';
import { callManager } from '../webrtc/call-manager.js';
import { openConversation } from './nav-actions.js';

async function startDirectChat(targetUserId, closeModal, onOpenChat, triggerBtn = null) {
  if (!targetUserId) return;
  const prevLabel = triggerBtn?.textContent;
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Opening...';
  }
  try {
    const res = await apiRequest('/api/conversations/direct', {
      method: 'POST',
      json: { targetUserId },
    });
    if (closeModal) closeModal();
    if (onOpenChat) await onOpenChat(res.conversation);
    else await openConversation(res.conversation);
  } catch (err) {
    showToast(err.message || 'Unable to start conversation.', 'error');
    if (triggerBtn && triggerBtn.isConnected) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = prevLabel || 'Message';
    }
  }
}

/**
 * My QR, QR Scanner (Camera + Gallery), Public Profile, Edit Profile (Camera/Gallery/Remove,
 * live Username->ChatMail check, 150-char Bio), and Find Users modals.
 */

export function openMyQrModal(profile) {
  const qrPayload = profile.qrUrl || `${location.origin}/#/u/${profile.qrToken}`;
  openModal({
    title: 'My ChatX QR',
    contentHtml: `
      <div style="text-align:center">
        <div style="font-weight:700;font-size:1.15rem">${esc(profile.displayName)}</div>
        <div style="color:var(--cx-blue);font-weight:600;margin-bottom:14px">${esc(profile.chatmail)}</div>
        <div style="display:inline-block;padding:14px;background:#fff;border-radius:18px;border:1px solid var(--cx-border)">
          ${renderQrSvg(qrPayload, 220)}
        </div>
        <div style="font-size:0.78rem;color:var(--cx-text-muted);margin-top:10px;word-break:break-all">
          ${esc(qrPayload)}
        </div>
        <div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap;justify-content:center">
          <button class="btn btn-primary btn-sm" id="qr-share">Share QR</button>
          <button class="btn btn-secondary btn-sm" id="qr-download">Download QR</button>
          <button class="btn btn-secondary btn-sm" id="qr-copy">Copy ChatMail</button>
        </div>
      </div>
    `,
    onMount(card) {
      card.querySelector('#qr-copy').addEventListener('click', async () => {
        await navigator.clipboard?.writeText(profile.chatmail).catch(() => {});
        showToast(`Copied ${profile.chatmail}`, 'success');
      });
      card.querySelector('#qr-download').addEventListener('click', () => {
        const canvas = document.createElement('canvas');
        renderQrToCanvas(qrPayload, canvas, 10, 4);
        const a = document.createElement('a');
        a.href = canvas.toDataURL('image/png');
        a.download = `chatx-qr-${profile.username}.png`;
        a.click();
        showToast('QR image downloaded', 'success');
      });
      card.querySelector('#qr-share').addEventListener('click', async () => {
        if (navigator.share) {
          await navigator.share({
            title: `${profile.displayName} on ChatX`,
            text: `Message me on ChatX: ${profile.chatmail}`,
            url: qrPayload,
          }).catch(() => {});
        } else {
          await navigator.clipboard?.writeText(qrPayload).catch(() => {});
          showToast('Profile QR link copied to clipboard', 'success');
        }
      });
    },
  });
}

export function openQrScannerModal(onOpenChat) {
  let stream = null;
  let scanTimer = null;

  const stopCamera = () => {
    clearInterval(scanTimer);
    if (stream) {
      for (const t of stream.getTracks()) t.stop();
      stream = null;
    }
  };

  openModal({
    title: 'Scan ChatX QR Code',
    contentHtml: `
      <div>
        <div id="qr-cam-box" style="position:relative;border-radius:16px;overflow:hidden;background:#0f172a;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;color:#fff">
          <video id="qr-video" autoplay playsinline muted style="width:100%;height:100%;object-fit:cover;display:none"></video>
          <div id="qr-cam-placeholder" style="padding:20px;text-align:center;font-size:0.9rem">
            Start camera to scan a ChatX QR code, or select a QR image from your gallery.
          </div>
        </div>
        <div style="display:flex;gap:8px;margin-top:12px">
          <button class="btn btn-primary" style="flex:1" id="btn-start-cam">Start Camera</button>
          <label class="btn btn-secondary" style="flex:1;cursor:pointer">
            Select from Gallery
            <input type="file" id="qr-gallery-input" accept="image/png,image/jpeg,image/webp" class="hidden" />
          </label>
        </div>
      </div>
    `,
    onMount(card, close) {
      const video = card.querySelector('#qr-video');
      const placeholder = card.querySelector('#qr-cam-placeholder');

      const handleDecodedCode = async (rawCode) => {
        stopCamera();
        try {
          const res = await apiRequest(`/api/users/qr-resolve?code=${encodeURIComponent(rawCode)}`);
          close();
          openPublicProfileModal(res.user.id, onOpenChat);
        } catch (err) {
          showToast(err.message || 'Unrecognized ChatX QR code.', 'error');
        }
      };

      card.querySelector('#btn-start-cam').addEventListener('click', async () => {
        if (window.ChatXNative?.openQrScanner) {
          window.__chatxNativeQrCallback = async (rawCode) => {
            window.__chatxNativeQrCallback = null;
            if (rawCode) await handleDecodedCode(rawCode);
          };
          window.ChatXNative.openQrScanner();
          return;
        }
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          video.srcObject = stream;
          video.style.display = 'block';
          placeholder.style.display = 'none';

          if ('BarcodeDetector' in window) {
            const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
            scanTimer = setInterval(async () => {
              if (video.readyState >= 2) {
                try {
                  const found = await detector.detect(video);
                  if (found?.[0]?.rawValue) {
                    await handleDecodedCode(found[0].rawValue);
                  }
                } catch {
                  // continue scanning
                }
              }
            }, 350);
          } else {
            showToast('Live BarcodeDetector is unavailable in this browser; use Select from Gallery to decode QR PNGs.', 'info');
          }
        } catch (err) {
          showToast('Camera permission denied or unavailable.', 'error');
        }
      });

      card.querySelector('#qr-gallery-input').addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const raw = await decodeQrFromImageFile(file);
          await handleDecodedCode(raw);
        } catch (err) {
          showToast(err.message || 'Could not detect a valid QR code in that image.', 'error');
        }
      });

      const obs = new MutationObserver(() => {
        if (!document.body.contains(card)) {
          stopCamera();
          obs.disconnect();
        }
      });
      obs.observe(document.getElementById('modal-root'), { childList: true });
    },
  });
}

export async function openPublicProfileModal(userId, onOpenChat) {
  let profile;
  try {
    const res = await apiRequest(`/api/users/${encodeURIComponent(userId)}`);
    profile = res.user;
  } catch (err) {
    showToast(err.message || 'Could not load profile.', 'error');
    return;
  }

  const isMe = store.state.me?.id === profile.id;
  const presenceLine = profile.presenceHidden
    ? 'Status hidden'
    : profile.isOnline
      ? '<span class="status-online">● Online</span>'
      : esc(formatLastSeen(profile.lastSeenAt));

  openModal({
    title: 'User Profile',
    contentHtml: `
      <div style="text-align:center;margin-bottom:16px">
        <div class="avatar" style="width:84px;height:84px;margin:0 auto 10px;font-size:1.5rem">
          ${profile.avatarUrl ? `<img src="${esc(profile.avatarUrl)}" alt="Avatar"/>` : esc(initials(profile.displayName))}
        </div>
        <div style="font-size:1.25rem;font-weight:700">${esc(profile.displayName)}</div>
        <div style="color:var(--cx-text-muted);font-size:0.9rem">@${esc(profile.username)}</div>
        <div style="color:var(--cx-blue);font-weight:600;margin:2px 0">${esc(profile.chatmail)}</div>
        <div style="font-size:0.84rem;margin-top:4px">${presenceLine}</div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <div style="font-size:0.78rem;font-weight:700;color:var(--cx-text-muted);text-transform:uppercase">About / Bio</div>
        <div style="margin-top:4px">${profile.bio ? esc(profile.bio) : '<span style="color:var(--cx-text-subtle)">No bio set</span>'}</div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:8px">
        ${
          !isMe
            ? `
          <button class="btn btn-primary" id="prof-msg">${icon('chats', 17)} Message</button>
          <button class="btn btn-secondary" id="prof-audio">${icon('calls', 17)} Audio Call</button>
          <button class="btn btn-secondary" id="prof-video">${icon('video', 17)} Video Call</button>
        `
            : `<button class="btn btn-primary" id="prof-edit" style="grid-column:span 2">Edit My Profile</button>`
        }
        <button class="btn btn-secondary" id="prof-qr">${icon('qr', 17)} My QR</button>
        <button class="btn btn-secondary" id="prof-share">Share Profile</button>
        <button class="btn btn-secondary" id="prof-copy">Copy ChatMail</button>
        <button class="btn btn-secondary" id="prof-about">About</button>
        ${
          !isMe
            ? `
          <button class="btn btn-danger" id="prof-block">${profile.blockedByMe ? 'Unblock User' : 'Block User'}</button>
          <button class="btn btn-ghost" style="color:var(--cx-red)" id="prof-report">Report User</button>
        `
            : ''
        }
      </div>
    `,
    onMount(card, close) {
      card.querySelector('#prof-qr')?.addEventListener('click', () => openMyQrModal(profile));
      card.querySelector('#prof-copy')?.addEventListener('click', async () => {
        await navigator.clipboard?.writeText(profile.chatmail).catch(() => {});
        showToast(`Copied ${profile.chatmail}`, 'success');
      });
      card.querySelector('#prof-share')?.addEventListener('click', async () => {
        if (navigator.share) {
          await navigator.share({ title: profile.displayName, text: profile.chatmail, url: profile.qrUrl }).catch(() => {});
        } else {
          await navigator.clipboard?.writeText(profile.qrUrl).catch(() => {});
          showToast('Profile link copied', 'success');
        }
      });
      card.querySelector('#prof-about')?.addEventListener('click', () => {
        showToast(`${profile.displayName} (${profile.chatmail}) — ${profile.bio || 'No bio'}`, 'info');
      });
      card.querySelector('#prof-edit')?.addEventListener('click', () => {
        close();
        openEditProfileModal();
      });
      card.querySelector('#prof-msg')?.addEventListener('click', (e) => {
        e.stopPropagation();
        startDirectChat(profile.id, close, onOpenChat, card.querySelector('#prof-msg'));
      });
      card.querySelector('#prof-audio')?.addEventListener('click', () => {
        close();
        callManager.startDirectCall(profile, 'audio');
      });
      card.querySelector('#prof-video')?.addEventListener('click', () => {
        close();
        callManager.startDirectCall(profile, 'video');
      });
      card.querySelector('#prof-block')?.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: profile.blockedByMe ? 'Unblock User' : 'Block User',
          message: profile.blockedByMe
            ? `Allow ${profile.displayName} to message and call you again?`
            : `Block ${profile.displayName} (${profile.chatmail})? They will not be able to message or call you.`,
          confirmText: profile.blockedByMe ? 'Unblock' : 'Block',
          danger: !profile.blockedByMe,
        });
        if (!ok) return;
        try {
          await apiRequest(`/api/users/${encodeURIComponent(profile.id)}/block`, {
            method: profile.blockedByMe ? 'DELETE' : 'POST',
          });
          showToast(profile.blockedByMe ? 'User unblocked' : 'User blocked', 'success');
          close();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      card.querySelector('#prof-report')?.addEventListener('click', () => {
        openReportModal({ reportedUserId: profile.id, targetLabel: profile.chatmail });
      });
    },
  });
}

export function openReportModal({ reportedUserId = null, reportedMessageId = null, reportedGroupId = null, targetLabel = '' }) {
  openModal({
    title: `Report ${targetLabel || 'Content'}`,
    contentHtml: `
      <form id="report-form">
        <div class="field">
          <label>Reason</label>
          <select class="input" name="category">
            <option value="spam">Spam or unwanted messages</option>
            <option value="harassment">Harassment or abuse</option>
            <option value="impersonation">Impersonation</option>
            <option value="inappropriate_media">Inappropriate media</option>
            <option value="other">Other</option>
          </select>
        </div>
        <div class="field">
          <label>Additional Details</label>
          <textarea class="input" name="details" maxlength="1000" placeholder="Describe what happened..."></textarea>
        </div>
        <button class="btn btn-danger btn-block" type="submit">Submit Report</button>
      </form>
    `,
    onMount(card, close) {
      card.querySelector('#report-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          await apiRequest('/api/reports', {
            method: 'POST',
            json: {
              reportedUserId,
              reportedMessageId,
              reportedGroupId,
              category: fd.get('category'),
              details: fd.get('details'),
            },
          });
          showToast('Report submitted for moderation review.', 'success');
          close();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}

export function openEditProfileModal(onSaved) {
  const me = store.state.me;
  if (!me) return;
  let pendingAvatarMediaId = undefined;
  let removeAvatar = false;
  let unameTimer = null;

  openModal({
    title: 'Edit Profile',
    contentHtml: `
      <form id="edit-profile-form">
        <div style="display:flex;align-items:center;gap:14px;margin-bottom:14px">
          <div class="avatar" id="ep-avatar-preview" style="width:68px;height:68px;font-size:1.3rem">
            ${me.avatarUrl ? `<img src="${esc(me.avatarUrl)}" alt="Profile"/>` : esc(initials(me.displayName))}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px">
            <label class="btn btn-secondary btn-sm" style="cursor:pointer">
              Camera
              <input type="file" id="ep-camera" accept="image/jpeg,image/png,image/webp" capture="user" class="hidden" />
            </label>
            <label class="btn btn-secondary btn-sm" style="cursor:pointer">
              Gallery
              <input type="file" id="ep-gallery" accept="image/jpeg,image/png,image/webp" class="hidden" />
            </label>
            <button type="button" class="btn btn-ghost btn-sm" style="color:var(--cx-red)" id="ep-remove-photo">Remove Photo</button>
          </div>
        </div>
        <div class="field">
          <label>Name</label>
          <input class="input" type="text" name="displayName" value="${esc(me.displayName)}" required maxlength="50" />
        </div>
        <div class="field">
          <label>Username (updates your ChatMail automatically)</label>
          <input class="input" type="text" name="username" id="ep-username" value="${esc(me.username)}" required minlength="3" maxlength="24" />
          <div id="ep-uname-status" style="font-size:0.8rem;margin-top:4px;color:var(--cx-blue)">
            Current ChatMail: ${esc(me.chatmail)}
          </div>
        </div>
        <div class="field">
          <label>About / Bio (<span id="ep-bio-count">${(me.bio || '').length}</span>/150)</label>
          <textarea class="input" name="bio" id="ep-bio" maxlength="150" placeholder="Write a short bio...">${esc(me.bio || '')}</textarea>
        </div>
        <button class="btn btn-primary btn-block" type="submit">Save Changes</button>
      </form>
    `,
    onMount(card, close) {
      const preview = card.querySelector('#ep-avatar-preview');
      const handlePhoto = async (file) => {
        if (!file) return;
        try {
          const uploaded = await uploadImageFile(file, { purpose: 'avatar' });
          pendingAvatarMediaId = uploaded.mediaId;
          removeAvatar = false;
          preview.innerHTML = `<img src="${esc(uploaded.downloadUrl)}" alt="Preview"/>`;
          showToast('Profile photo ready — click Save Changes to apply.', 'info');
        } catch (err) {
          showToast(err.message, 'error');
        }
      };

      card.querySelector('#ep-camera').addEventListener('change', (e) => handlePhoto(e.target.files?.[0]));
      card.querySelector('#ep-gallery').addEventListener('change', (e) => handlePhoto(e.target.files?.[0]));
      card.querySelector('#ep-remove-photo').addEventListener('click', () => {
        removeAvatar = true;
        pendingAvatarMediaId = null;
        preview.textContent = initials(me.displayName);
      });

      const bioEl = card.querySelector('#ep-bio');
      const countEl = card.querySelector('#ep-bio-count');
      bioEl.addEventListener('input', () => {
        countEl.textContent = String(bioEl.value.length);
      });

      const unameEl = card.querySelector('#ep-username');
      const statusEl = card.querySelector('#ep-uname-status');
      unameEl.addEventListener('input', () => {
        clearTimeout(unameTimer);
        const val = unameEl.value.trim().toLowerCase();
        unameTimer = setTimeout(async () => {
          try {
            const res = await apiRequest(`/api/identity/check-username?username=${encodeURIComponent(val)}`);
            if (res.available) {
              statusEl.textContent = `Available ChatMail: ${res.chatmail}`;
              statusEl.style.color = 'var(--cx-green)';
            } else {
              statusEl.textContent = `${res.chatmail} is taken or permanently reserved`;
              statusEl.style.color = 'var(--cx-red)';
            }
          } catch (err) {
            statusEl.textContent = err.message;
            statusEl.style.color = 'var(--cx-red)';
          }
        }, 250);
      });

      card.querySelector('#edit-profile-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
          const payload = {
            displayName: fd.get('displayName'),
            username: fd.get('username'),
            bio: fd.get('bio'),
          };
          if (removeAvatar) payload.removeAvatar = true;
          else if (pendingAvatarMediaId !== undefined) payload.avatarMediaId = pendingAvatarMediaId;

          const res = await apiRequest('/api/profile/me', {
            method: 'PATCH',
            json: payload,
          });
          store.patch({ me: { ...store.state.me, ...res.profile } }, 'me');
          showToast('Profile saved!', 'success');
          close();
          if (onSaved) onSaved(res.profile);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    },
  });
}

export function openFindUsersModal(onOpenChat) {
  openModal({
    title: 'Find ChatX Users',
    contentHtml: `
      <div class="search-box">
        ${icon('search', 18)}
        <input type="text" id="find-users-input" placeholder="Search by name, username, or rahul@chatx..." />
      </div>
      <div id="find-users-results"></div>
    `,
    onMount(card, close) {
      const input = card.querySelector('#find-users-input');
      const resultsEl = card.querySelector('#find-users-results');
      let timer = null;

      const load = async (q = '') => {
        resultsEl.innerHTML = '<div class="skeleton"></div>';
        try {
          const res = await apiRequest(`/api/users/search?q=${encodeURIComponent(q)}`);
          if (!res.users.length) {
            resultsEl.innerHTML = '<div class="empty-state">No matching ChatX users found.</div>';
            return;
          }
          resultsEl.innerHTML = res.users
            .map(
              (u) => `
            <div class="chat-row" data-uid="${esc(u.id)}">
              <div class="avatar-wrap">
                <div class="avatar">${u.avatarUrl ? `<img src="${esc(u.avatarUrl)}" alt=""/>` : esc(initials(u.displayName))}</div>
                ${u.isOnline ? '<span class="online-dot"></span>' : ''}
              </div>
              <div class="chat-row-body">
                <div class="chat-name">${esc(u.displayName)}</div>
                <div class="chat-mail-sub">${esc(u.chatmail)}</div>
              </div>
              <button class="btn btn-secondary btn-sm" data-msg-uid="${esc(u.id)}">Message</button>
            </div>
          `,
            )
            .join('');

          resultsEl.querySelectorAll('[data-uid]').forEach((row) => {
            row.addEventListener('click', (e) => {
              if (e.target.closest('[data-msg-uid]')) return;
              close();
              openPublicProfileModal(row.getAttribute('data-uid'), onOpenChat);
            });
          });
          resultsEl.querySelectorAll('[data-msg-uid]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              e.preventDefault();
              startDirectChat(btn.getAttribute('data-msg-uid'), close, onOpenChat, btn);
            });
          });
        } catch (err) {
          resultsEl.innerHTML = `<div class="empty-state">${esc(err.message)}</div>`;
        }
      };

      input.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(() => load(input.value), 200);
      });
      load();
    },
  });
}
