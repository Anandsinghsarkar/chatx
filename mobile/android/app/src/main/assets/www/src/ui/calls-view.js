import { apiRequest } from '../api/client.js';
import { store } from '../state/store.js';
import { confirmDialog, esc, formatDuration, formatFullTimestamp, icon, initials, showToast } from '../utils/dom.js';
import { callManager } from '../webrtc/call-manager.js';

/**
 * Calls Tab: All Calls, Audio Calls, Video Calls, Incoming, Outgoing, Missed,
 * Call Back action, and Clear Call History.
 */
export function renderCallsView(container) {
  const { callFilter, callHistory } = store.state;
  const filters = [
    { id: 'all', label: 'All Calls' },
    { id: 'audio', label: 'Audio Calls' },
    { id: 'video', label: 'Video Calls' },
    { id: 'incoming', label: 'Incoming' },
    { id: 'outgoing', label: 'Outgoing' },
    { id: 'missed', label: 'Missed' },
  ];

  container.innerHTML = `
    <div class="pane-scroll">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <div style="font-weight:700;font-size:1.05rem">Call History</div>
        ${callHistory.length ? `<button class="btn btn-ghost btn-sm" style="color:var(--cx-red)" id="btn-clear-calls">Clear Call History</button>` : ''}
      </div>

      <div class="chips-row">
        ${filters
          .map(
            (f) =>
              `<button class="chip ${callFilter === f.id ? 'active' : ''}" data-cfilter="${f.id}">${esc(f.label)}</button>`,
          )
          .join('')}
      </div>

      <div>
        ${
          callHistory.length
            ? callHistory
                .map((c) => {
                  const statusColor = c.status === 'missed' || c.status === 'declined' ? 'var(--cx-red)' : 'var(--cx-green)';
                  const dirArrow = c.direction === 'incoming' ? '↙ Incoming' : '↗ Outgoing';
                  return `
                    <div class="chat-row">
                      <div class="avatar-wrap">
                        <div class="avatar">${esc(initials(c.displayName))}</div>
                      </div>
                      <div class="chat-row-body">
                        <div class="chat-row-top">
                          <div class="chat-name">${esc(c.displayName)}</div>
                          <div class="chat-time">${esc(formatFullTimestamp(c.startedAt))}</div>
                        </div>
                        <div class="chat-mail-sub">${esc(c.chatmail)}</div>
                        <div class="chat-last-msg" style="color:${statusColor}">
                          ${dirArrow} · ${c.callType === 'video' ? 'Video' : 'Audio'} · ${esc(c.status)}${c.durationSeconds > 0 ? ` (${formatDuration(c.durationSeconds)})` : ''}
                        </div>
                      </div>
                      ${
                        c.peerUserId
                          ? `<button class="btn btn-secondary btn-sm" data-callback="${esc(c.peerUserId)}" data-ctype="${esc(c.callType)}" data-name="${esc(c.displayName)}" data-mail="${esc(c.chatmail)}">
                               ${icon(c.callType === 'video' ? 'video' : 'calls', 16)}
                             </button>`
                          : ''
                      }
                    </div>
                  `;
                })
                .join('')
            : `<div class="empty-state"><h3>No calls yet</h3><p>Audio and video calls you place or receive appear here.</p></div>`
        }
      </div>
    </div>
  `;

  container.querySelectorAll('[data-cfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.patch({ callFilter: btn.getAttribute('data-cfilter') }, 'calls');
      refreshCallHistory();
    });
  });

  container.querySelector('#btn-clear-calls')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Clear Call History',
      message: 'Clear all call history entries from your account?',
      confirmText: 'Clear History',
      danger: true,
    });
    if (!ok) return;
    await apiRequest('/api/calls/history', { method: 'DELETE' });
    await refreshCallHistory();
    showToast('Call history cleared', 'success');
  });

  container.querySelectorAll('[data-callback]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callManager.startDirectCall(
        {
          id: btn.getAttribute('data-callback'),
          displayName: btn.getAttribute('data-name'),
          chatmail: btn.getAttribute('data-mail'),
        },
        btn.getAttribute('data-ctype'),
      );
    });
  });
}

export async function refreshCallHistory() {
  try {
    const res = await apiRequest(`/api/calls/history?filter=${encodeURIComponent(store.state.callFilter)}`);
    store.patch({ callHistory: res.history || [] }, 'calls');
  } catch {
    // ignore
  }
}
