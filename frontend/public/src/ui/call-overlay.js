import { store } from '../state/store.js';
import { esc, formatDuration, icon, initials } from '../utils/dom.js';
import { callManager } from '../webrtc/call-manager.js';

/**
 * Renders Incoming Call screen, Active Audio Call screen, Active Video Call screen,
 * Group Call SFU screen, and Minimized Floating Call Bar.
 */
export function renderCallOverlay(root) {
  const { incomingCall, activeCall, callMinimized } = store.state;

  if (!incomingCall && !activeCall) {
    root.innerHTML = '';
    return;
  }

  if (incomingCall && !activeCall) {
    const c = incomingCall.caller;
    root.innerHTML = `
      <div class="call-fullscreen" style="align-items:center;text-align:center">
        <div style="margin-top:32px">
          <div style="font-size:0.9rem;opacity:0.8">Incoming ${incomingCall.callType === 'video' ? 'Video' : 'Audio'} Call</div>
          <div class="avatar" style="width:104px;height:104px;margin:20px auto;font-size:2rem">
            ${c.avatarUrl ? `<img src="${esc(c.avatarUrl)}" alt=""/>` : esc(initials(c.displayName))}
          </div>
          <h2 style="margin:0">${esc(c.displayName)}</h2>
          <div style="color:#93c5fd;margin-top:4px">${esc(c.chatmail)}</div>
        </div>
        <div class="call-controls-bar" style="margin-bottom:28px;gap:48px">
          <button class="call-action-btn end" id="inc-decline" title="Decline">${icon('close', 26)}</button>
          <button class="call-action-btn accept" id="inc-accept" title="Accept">${icon(incomingCall.callType === 'video' ? 'video' : 'calls', 26)}</button>
        </div>
      </div>
    `;
    root.querySelector('#inc-decline').addEventListener('click', () => callManager.declineIncomingCall());
    root.querySelector('#inc-accept').addEventListener('click', () => callManager.acceptIncomingCall());
    return;
  }

  // Minimized floating call bar while browsing chats
  if (activeCall && callMinimized) {
    const label = activeCall.callMode === 'group' ? activeCall.groupName : activeCall.peer?.displayName;
    root.innerHTML = `
      <div class="call-mini-bar">
        <div style="cursor:pointer" id="mini-expand">
          <div style="font-weight:700;font-size:0.9rem">${esc(label)}</div>
          <div style="font-size:0.78rem;opacity:0.85">${esc(activeCall.state)} · ${formatDuration(activeCall.elapsedSec)}</div>
        </div>
        <button class="icon-btn" id="mini-mute" title="Mute">${icon(activeCall.muted ? 'micOff' : 'mic', 18)}</button>
        <button class="btn btn-danger btn-sm" id="mini-end">End</button>
      </div>
      <audio id="call-remote-media" autoplay class="hidden"></audio>
    `;
    attachMediaStreams();
    root.querySelector('#mini-expand').addEventListener('click', () => store.patch({ callMinimized: false }, 'call'));
    root.querySelector('#mini-mute').addEventListener('click', () => callManager.toggleMute());
    root.querySelector('#mini-end').addEventListener('click', () => callManager.endCall());
    return;
  }

  // Active Group Call UI
  if (activeCall.callMode === 'group') {
    const sfuBadge = activeCall.sfu?.configured
      ? `SFU Connected (${activeCall.sfu.provider})`
      : 'SFU Signaling Ready (Configure LIVEKIT_* or CF_CALLS_* for multi-party media relay)';
    root.innerHTML = `
      <div class="call-fullscreen">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <div>
            <div style="font-weight:700;font-size:1.15rem">${esc(activeCall.groupName)}</div>
            <div style="font-size:0.82rem;color:#93c5fd">Group ${activeCall.callType} Call · ${formatDuration(activeCall.elapsedSec)}</div>
            <div style="font-size:0.76rem;opacity:0.8;margin-top:2px">${esc(sfuBadge)}</div>
          </div>
          <button class="icon-btn" id="call-minimize" title="Minimize">${icon('minimize')}</button>
        </div>

        <div style="flex:1;overflow-y:auto;margin:16px 0;display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px">
          ${(activeCall.participants || [])
            .map(
              (p) => `
            <div class="card" style="background:rgba(255,255,255,0.08);border-color:rgba(255,255,255,0.16);color:#fff;text-align:center">
              <div class="avatar" style="width:56px;height:56px;margin:0 auto 8px">${esc(initials(p.displayName))}</div>
              <div style="font-weight:700">${esc(p.displayName)}</div>
              <div style="font-size:0.76rem;color:#93c5fd">${esc(p.chatmail)}</div>
              <div style="font-size:0.75rem;margin-top:4px">${p.audioMuted ? '🔇 Muted' : '🎤 Mic On'} · ${p.videoEnabled ? '📷 Video' : 'Camera Off'}</div>
            </div>
          `,
            )
            .join('')}
        </div>

        <div class="call-controls-bar">
          <button class="call-action-btn ${activeCall.muted ? 'active' : ''}" id="call-mute" title="Mute">${icon(activeCall.muted ? 'micOff' : 'mic')}</button>
          <button class="call-action-btn ${activeCall.cameraOff ? 'active' : ''}" id="call-cam" title="Camera">${icon('video')}</button>
          <button class="call-action-btn end" id="call-end" title="Leave Group Call">${icon('close', 24)}</button>
        </div>
      </div>
    `;
    root.querySelector('#call-minimize').addEventListener('click', () => store.patch({ callMinimized: true }, 'call'));
    root.querySelector('#call-mute').addEventListener('click', () => callManager.toggleMute());
    root.querySelector('#call-cam').addEventListener('click', () => callManager.toggleCamera());
    root.querySelector('#call-end').addEventListener('click', () => callManager.endCall());
    return;
  }

  // Active 1-to-1 Audio or Video Call
  const peer = activeCall.peer;
  const isVideo = activeCall.callType === 'video';
  const qualityColor =
    activeCall.networkQuality === 'poor'
      ? '#fca5a5'
      : activeCall.networkQuality === 'fair'
        ? '#fcd34d'
        : '#86efac';
  const outputs = activeCall.audioOutputs || [];

  root.innerHTML = `
    <div class="call-fullscreen">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>
          <div style="font-weight:700;font-size:1.15rem">${esc(peer.displayName)}</div>
          <div style="font-size:0.84rem;color:#93c5fd">${esc(peer.chatmail)}</div>
          <div style="font-size:0.8rem;margin-top:2px">
            <span style="text-transform:capitalize">${esc(activeCall.state)}</span>
            ${activeCall.connectedAt ? ` · ${formatDuration(activeCall.elapsedSec)}` : ''}
            · <span style="color:${qualityColor}">Signal: ${esc(activeCall.networkQuality)}${activeCall.statsSummary?.rttMs ? ` (${activeCall.statsSummary.rttMs}ms)` : ''}</span>
          </div>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          ${
            outputs.length > 1
              ? `<select id="call-audio-output" class="input" style="width:auto;padding:5px 8px;background:rgba(255,255,255,0.14);color:#fff;border-color:rgba(255,255,255,0.2)">
                   ${outputs.map((d, i) => `<option value="${esc(d.deviceId)}" style="color:#000">${esc(d.label || `Audio Output ${i + 1}`)}</option>`).join('')}
                 </select>`
              : ''
          }
          <button class="icon-btn" id="call-minimize" title="Picture-in-Picture / Minimize">${icon('minimize')}</button>
        </div>
      </div>

      ${
        isVideo
          ? `
        <div class="call-video-stage">
          <video id="call-remote-media" class="remote-video" autoplay playsinline></video>
          <video id="call-local-video" class="local-video-pip" autoplay playsinline muted></video>
        </div>
      `
          : `
        <div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center">
          <div class="avatar" style="width:124px;height:124px;font-size:2.3rem">
            ${peer.avatarUrl ? `<img src="${esc(peer.avatarUrl)}" alt=""/>` : esc(initials(peer.displayName))}
          </div>
          <audio id="call-remote-media" autoplay class="hidden"></audio>
        </div>
      `
      }

      <div class="call-controls-bar">
        <button class="call-action-btn ${activeCall.muted ? 'active' : ''}" id="call-mute" title="Mute / Unmute">${icon(activeCall.muted ? 'micOff' : 'mic')}</button>
        <button class="call-action-btn ${activeCall.speakerOn ? 'active' : ''}" id="call-speaker" title="Speaker">${icon('speaker')}</button>
        ${
          isVideo
            ? `
          <button class="call-action-btn ${activeCall.cameraOff ? 'active' : ''}" id="call-cam" title="Camera On/Off">${icon('video')}</button>
          <button class="call-action-btn" id="call-flip" title="Flip Front/Back Camera">${icon('cameraSwitch')}</button>
        `
            : `<button class="call-action-btn" id="call-upgrade-video" title="Switch to Video Call">${icon('video')}</button>`
        }
        <button class="call-action-btn" id="call-bt-hint" title="Bluetooth / Audio Route">${icon('bluetooth')}</button>
        <button class="call-action-btn end" id="call-end" title="End Call">${icon('close', 24)}</button>
      </div>
    </div>
  `;

  attachMediaStreams();

  root.querySelector('#call-mute').addEventListener('click', () => callManager.toggleMute());
  root.querySelector('#call-speaker').addEventListener('click', () => callManager.toggleSpeaker());
  root.querySelector('#call-cam')?.addEventListener('click', () => callManager.toggleCamera());
  root.querySelector('#call-flip')?.addEventListener('click', () => callManager.flipCamera());
  root.querySelector('#call-upgrade-video')?.addEventListener('click', () => callManager.switchAudioVideo('video'));
  root.querySelector('#call-minimize').addEventListener('click', () => callManager.togglePictureInPicture());
  root.querySelector('#call-end').addEventListener('click', () => callManager.endCall());
  root.querySelector('#call-audio-output')?.addEventListener('change', (e) => {
    callManager.setAudioOutputDevice(e.target.value);
  });
  root.querySelector('#call-bt-hint').addEventListener('click', async () => {
    if (window.ChatXNative?.setAudioRoute) {
      await callManager.setAudioOutputDevice('bluetooth');
      return;
    }
    const bt = (activeCall.audioOutputs || []).find((d) => /bluetooth|headset|airpods|buds/i.test(d.label));
    if (bt) {
      await callManager.setAudioOutputDevice(bt.deviceId);
    } else {
      callManager._refreshAudioOutputs();
    }
  });
}

function attachMediaStreams() {
  const remoteEl = document.getElementById('call-remote-media');
  if (remoteEl && callManager.remoteStream && remoteEl.srcObject !== callManager.remoteStream) {
    remoteEl.srcObject = callManager.remoteStream;
  }
  const localEl = document.getElementById('call-local-video');
  if (localEl && callManager.localStream && localEl.srcObject !== callManager.localStream) {
    localEl.srcObject = callManager.localStream;
  }
}
