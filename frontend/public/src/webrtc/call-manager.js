import { apiRequest } from '../api/client.js';
import { realtimeClient } from '../api/realtime.js';
import { store } from '../state/store.js';
import { showToast } from '../utils/dom.js';
import { startRingtone, stopRingtone } from '../utils/ringtone.js';

/**
 * Real WebRTC 1-to-1 Audio/Video Call Manager + Group SFU Call Coordinator.
 * Handles media permissions, SDP/ICE signaling, network stats quality monitoring,
 * adaptive bitrate adjustment, ICE restart reconnection, camera flip, audio output routing
 * (speaker/Bluetooth), audio<->video upgrade, and Picture-in-Picture.
 */
class CallManager {
  constructor() {
    this.pc = null;
    this.localStream = null;
    this.remoteStream = null;
    this.pendingIce = [];
    this.statsTimer = null;
    this.durationTimer = null;
    this.facingMode = 'user';
    this.autoQuality = true;
    this.speakerEnabled = true;
    this.selectedOutputDeviceId = '';
    this.lastPacketsLost = 0;
    this.lastPacketsReceived = 0;
  }

  async _acquireMedia({ audio = true, video = false }) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('WebRTC media devices are unavailable in this browser context (HTTPS or localhost required).');
    }
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: audio
          ? { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
          : false,
        video: video
          ? { facingMode: this.facingMode, width: { ideal: 1280 }, height: { ideal: 720 } }
          : false,
      });
    } catch (err) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        throw new Error('Microphone or camera permission denied. Grant access in your device settings.');
      }
      if (name === 'NotFoundError') {
        throw new Error('No microphone or camera hardware detected on this device.');
      }
      throw new Error(err?.message || 'Failed to access media hardware.');
    }
  }

  async startDirectCall(peer, callType = 'audio', conversationId = null) {
    if (store.state.activeCall) {
      showToast('You are already in an active call.', 'error');
      return;
    }

    let localStream;
    try {
      localStream = await this._acquireMedia({ audio: true, video: callType === 'video' });
    } catch (err) {
      showToast(err.message, 'error');
      return;
    }

    try {
      const res = await apiRequest('/api/calls/direct', {
        method: 'POST',
        json: { targetUserId: peer.id, callType, conversationId },
      });
      const call = res.call;
      this.localStream = localStream;
      this.remoteStream = new MediaStream();
      this.pendingIce = [];

      store.patch(
        {
          callMinimized: false,
          activeCall: {
            callId: call.callId,
            callMode: 'direct',
            callType,
            direction: 'outgoing',
            state: 'ringing',
            peer: call.peer,
            ice: call.ice,
            startedAt: call.startedAt,
            connectedAt: null,
            elapsedSec: 0,
            muted: false,
            cameraOff: callType !== 'video',
            speakerOn: true,
            networkQuality: 'good',
            statsSummary: null,
            audioOutputs: [],
          },
        },
        'call',
      );

      this._createPeerConnection(call.callId, call.peer.id, call.ice?.iceServers || []);
      await this._refreshAudioOutputs();
    } catch (err) {
      this._stopStream(localStream);
      showToast(err.message || 'Unable to start call.', 'error');
    }
  }

  handleIncomingCallEvent(evt) {
    if (store.state.activeCall || store.state.incomingCall) {
      // Busy: auto-decline if already in another call
      apiRequest(`/api/calls/direct/${encodeURIComponent(evt.callId)}/respond`, {
        method: 'POST',
        json: { action: 'busy' },
      }).catch(() => {});
      return;
    }

    startRingtone();
    store.patch(
      {
        incomingCall: {
          callId: evt.callId,
          callMode: evt.callMode || 'direct',
          callType: evt.callType,
          caller: evt.caller,
          startedAt: evt.startedAt,
        },
      },
      'call',
    );
  }

  async acceptIncomingCall() {
    const inc = store.state.incomingCall;
    if (!inc) return;
    stopRingtone();

    let localStream;
    try {
      localStream = await this._acquireMedia({ audio: true, video: inc.callType === 'video' });
    } catch (err) {
      showToast(err.message, 'error');
      await this.declineIncomingCall();
      return;
    }

    try {
      const res = await apiRequest(`/api/calls/direct/${encodeURIComponent(inc.callId)}/respond`, {
        method: 'POST',
        json: { action: 'accept' },
      });
      this.localStream = localStream;
      this.remoteStream = new MediaStream();
      this.pendingIce = [];

      store.patch(
        {
          incomingCall: null,
          callMinimized: false,
          activeCall: {
            callId: inc.callId,
            callMode: 'direct',
            callType: inc.callType,
            direction: 'incoming',
            state: 'connecting',
            peer: inc.caller,
            ice: res.ice,
            startedAt: inc.startedAt,
            connectedAt: null,
            elapsedSec: 0,
            muted: false,
            cameraOff: inc.callType !== 'video',
            speakerOn: true,
            networkQuality: 'good',
            statsSummary: null,
            audioOutputs: [],
          },
        },
        'call',
      );

      this._createPeerConnection(inc.callId, inc.caller.id, res.ice?.iceServers || []);
      await this._refreshAudioOutputs();
    } catch (err) {
      this._stopStream(localStream);
      store.patch({ incomingCall: null }, 'call');
      showToast(err.message || 'Failed to accept call.', 'error');
    }
  }

  async declineIncomingCall() {
    const inc = store.state.incomingCall;
    if (!inc) return;
    stopRingtone();
    store.patch({ incomingCall: null }, 'call');
    await apiRequest(`/api/calls/direct/${encodeURIComponent(inc.callId)}/respond`, {
      method: 'POST',
      json: { action: 'decline' },
    }).catch(() => {});
  }

  _createPeerConnection(callId, peerUserId, iceServers) {
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }

    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;

    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        pc.addTrack(track, this.localStream);
      }
    }

    pc.ontrack = (event) => {
      if (!this.remoteStream) this.remoteStream = new MediaStream();
      if (event.streams && event.streams[0]) {
        for (const t of event.streams[0].getTracks()) {
          if (!this.remoteStream.getTracks().some((x) => x.id === t.id)) {
            this.remoteStream.addTrack(t);
          }
        }
      } else if (event.track) {
        this.remoteStream.addTrack(event.track);
      }
      store.emit('call-streams');
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this._sendSignal(callId, peerUserId, 'ice-candidate', event.candidate.toJSON());
      }
    };

    pc.oniceconnectionstatechange = async () => {
      const st = pc.iceConnectionState;
      const ac = store.state.activeCall;
      if (!ac || ac.callId !== callId) return;

      if (st === 'connected' || st === 'completed') {
        const now = Date.now();
        const connectedAt = ac.connectedAt || now;
        store.patch({ activeCall: { ...ac, state: 'connected', connectedAt } }, 'call');
        this._startTimers(callId);
        apiRequest(`/api/calls/direct/${encodeURIComponent(callId)}/state`, {
          method: 'POST',
          json: { state: 'connected' },
        }).catch(() => {});
      } else if (st === 'disconnected') {
        store.patch({ activeCall: { ...ac, state: 'reconnecting' } }, 'call');
        apiRequest(`/api/calls/direct/${encodeURIComponent(callId)}/state`, {
          method: 'POST',
          json: { state: 'reconnecting' },
        }).catch(() => {});
        // Attempt ICE restart to recover after temporary network drop
        try {
          const offer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(offer);
          this._sendSignal(callId, peerUserId, 'offer', pc.localDescription.toJSON());
        } catch {
          // ignore
        }
      } else if (st === 'failed') {
        await this.endCall('connection_failed');
      }
    };
  }

  async handleCallAccepted(evt) {
    const ac = store.state.activeCall;
    if (!ac || ac.callId !== evt.callId || !this.pc) return;
    store.patch({ activeCall: { ...ac, state: 'connecting' } }, 'call');
    try {
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);
      this._sendSignal(ac.callId, ac.peer.id, 'offer', this.pc.localDescription.toJSON());
    } catch (err) {
      showToast('Failed to negotiate call audio/video.', 'error');
    }
  }

  async handleSignal(evt) {
    const ac = store.state.activeCall;
    if (!ac || ac.callId !== evt.callId || !this.pc) return;

    try {
      if (evt.signalType === 'offer') {
        await this.pc.setRemoteDescription(new RTCSessionDescription(evt.payload));
        await this._flushPendingIce();
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        this._sendSignal(ac.callId, evt.fromUserId, 'answer', this.pc.localDescription.toJSON());
      } else if (evt.signalType === 'answer') {
        await this.pc.setRemoteDescription(new RTCSessionDescription(evt.payload));
        await this._flushPendingIce();
      } else if (evt.signalType === 'ice-candidate') {
        if (this.pc.remoteDescription) {
          await this.pc.addIceCandidate(new RTCIceCandidate(evt.payload));
        } else {
          this.pendingIce.push(evt.payload);
        }
      }
    } catch (err) {
      console.error('WebRTC signaling error:', err);
    }
  }

  async _flushPendingIce() {
    while (this.pendingIce.length > 0 && this.pc?.remoteDescription) {
      const cand = this.pendingIce.shift();
      await this.pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
    }
  }

  _sendSignal(callId, targetUserId, signalType, payload) {
    const sent = realtimeClient.send({
      type: 'call.signal',
      callId,
      targetUserId,
      signalType,
      payload,
    });
    if (!sent) {
      apiRequest(`/api/calls/direct/${encodeURIComponent(callId)}/signal`, {
        method: 'POST',
        json: { targetUserId, signalType, payload },
      }).catch(() => {});
    }
  }

  handleRemoteEnded(evt) {
    stopRingtone();
    if (store.state.incomingCall?.callId === evt.callId) {
      store.patch({ incomingCall: null }, 'call');
      showToast('Call ended', 'info');
      return;
    }
    if (store.state.activeCall?.callId === evt.callId) {
      this._cleanupLocalCall();
      showToast(`Call ${evt.state || 'ended'}`, 'info');
    }
  }

  handleRemoteTypeChanged(evt) {
    const ac = store.state.activeCall;
    if (ac && ac.callId === evt.callId) {
      store.patch({ activeCall: { ...ac, callType: evt.callType } }, 'call');
    }
  }

  async endCall(reason = 'hangup') {
    const ac = store.state.activeCall;
    if (!ac) return;
    if (ac.callMode === 'group') {
      await apiRequest(`/api/calls/group/${encodeURIComponent(ac.callId)}/participant`, {
        method: 'POST',
        json: { leave: true },
      }).catch(() => {});
      this._cleanupLocalCall();
      return;
    }

    const callId = ac.callId;
    this._cleanupLocalCall();
    await apiRequest(`/api/calls/direct/${encodeURIComponent(callId)}/state`, {
      method: 'POST',
      json: { state: 'ended', endReason: reason },
    }).catch(() => {});
  }

  toggleMute() {
    const ac = store.state.activeCall;
    if (!ac || !this.localStream) return;
    const nextMuted = !ac.muted;
    for (const track of this.localStream.getAudioTracks()) {
      track.enabled = !nextMuted;
    }
    store.patch({ activeCall: { ...ac, muted: nextMuted } }, 'call');
    if (ac.callMode === 'group') {
      apiRequest(`/api/calls/group/${encodeURIComponent(ac.callId)}/participant`, {
        method: 'POST',
        json: { audioMuted: nextMuted },
      }).catch(() => {});
    }
  }

  async toggleCamera() {
    const ac = store.state.activeCall;
    if (!ac || !this.localStream) return;
    let videoTracks = this.localStream.getVideoTracks();
    if (videoTracks.length === 0) {
      await this.switchAudioVideo('video');
      return;
    }
    const nextOff = !ac.cameraOff;
    for (const t of videoTracks) t.enabled = !nextOff;
    store.patch({ activeCall: { ...ac, cameraOff: nextOff } }, 'call');
    if (ac.callMode === 'group') {
      apiRequest(`/api/calls/group/${encodeURIComponent(ac.callId)}/participant`, {
        method: 'POST',
        json: { videoEnabled: !nextOff },
      }).catch(() => {});
    }
  }

  async flipCamera() {
    const ac = store.state.activeCall;
    if (!ac || !this.localStream) return;
    this.facingMode = this.facingMode === 'user' ? 'environment' : 'user';
    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: this.facingMode },
      });
      const newTrack = nextStream.getVideoTracks()[0];
      if (!newTrack) return;

      for (const old of this.localStream.getVideoTracks()) {
        this.localStream.removeTrack(old);
        old.stop();
      }
      this.localStream.addTrack(newTrack);

      const sender = this.pc?.getSenders().find((s) => s.track?.kind === 'video');
      if (sender) await sender.replaceTrack(newTrack);
      store.emit('call-streams');
    } catch {
      showToast('Unable to switch camera on this device.', 'error');
    }
  }

  async switchAudioVideo(targetType) {
    const ac = store.state.activeCall;
    if (!ac || ac.callMode !== 'direct' || !this.pc) return;
    if (targetType === 'video' && this.localStream.getVideoTracks().length === 0) {
      try {
        const vidStream = await this._acquireMedia({ audio: false, video: true });
        const vTrack = vidStream.getVideoTracks()[0];
        this.localStream.addTrack(vTrack);
        this.pc.addTrack(vTrack, this.localStream);
        const offer = await this.pc.createOffer();
        await this.pc.setLocalDescription(offer);
        this._sendSignal(ac.callId, ac.peer.id, 'offer', this.pc.localDescription.toJSON());
        store.patch({ activeCall: { ...ac, callType: 'video', cameraOff: false } }, 'call');
      } catch (err) {
        showToast(err.message, 'error');
        return;
      }
    } else if (targetType === 'audio') {
      for (const vt of this.localStream.getVideoTracks()) vt.enabled = false;
      store.patch({ activeCall: { ...ac, callType: 'audio', cameraOff: true } }, 'call');
    }

    await apiRequest(`/api/calls/direct/${encodeURIComponent(ac.callId)}/state`, {
      method: 'POST',
      json: { callType: targetType },
    }).catch(() => {});
  }

  async _refreshAudioOutputs() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const outputs = devs.filter((d) => d.kind === 'audiooutput');
    const ac = store.state.activeCall;
    if (ac) {
      store.patch({ activeCall: { ...ac, audioOutputs: outputs } }, 'call');
    }
  }

  async setAudioOutputDevice(deviceId) {
    this.selectedOutputDeviceId = deviceId;
    if (window.ChatXNative?.setAudioRoute && ['speaker', 'earpiece', 'bluetooth'].includes(deviceId)) {
      const ok = window.ChatXNative.setAudioRoute(deviceId);
      showToast(ok ? `Audio routed to ${deviceId}` : 'Requested audio route unavailable.', ok ? 'success' : 'error');
      return;
    }
    const mediaEl = document.getElementById('call-remote-media');
    if (mediaEl && typeof mediaEl.setSinkId === 'function') {
      try {
        await mediaEl.setSinkId(deviceId);
        showToast('Audio output updated', 'success');
      } catch {
        showToast('Audio output routing is restricted by your browser.', 'error');
      }
    }
  }

  toggleSpeaker() {
    const ac = store.state.activeCall;
    if (!ac) return;
    const next = !ac.speakerOn;
    if (window.ChatXNative?.setAudioRoute) {
      try {
        window.ChatXNative.setAudioRoute(next ? 'speaker' : 'earpiece');
      } catch {
        // ignore
      }
    }
    const mediaEl = document.getElementById('call-remote-media');
    if (mediaEl) {
      mediaEl.volume = next ? 1.0 : 0.45;
    }
    store.patch({ activeCall: { ...ac, speakerOn: next } }, 'call');
  }

  async togglePictureInPicture() {
    const videoEl = document.getElementById('call-remote-media');
    if (videoEl && videoEl.tagName === 'VIDEO' && document.pictureInPictureEnabled) {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else {
          await videoEl.requestPictureInPicture();
          return;
        }
      } catch {
        // Fallback to in-app minimized floating bar
      }
    }
    store.patch({ callMinimized: !store.state.callMinimized }, 'call');
  }

  // Group Call SFU Coordinator
  async startOrJoinGroupCall(group, callType = 'video') {
    if (store.state.activeCall) {
      showToast('End your current call first.', 'error');
      return;
    }
    let localStream;
    try {
      localStream = await this._acquireMedia({ audio: true, video: callType === 'video' });
    } catch (err) {
      showToast(err.message, 'error');
      return;
    }

    try {
      const res = await apiRequest('/api/calls/group', {
        method: 'POST',
        json: { groupId: group.id, callType },
      });
      const call = res.call;
      this.localStream = localStream;
      store.patch(
        {
          callMinimized: false,
          activeCall: {
            callId: call.callId,
            callMode: 'group',
            callType: call.callType,
            groupId: call.groupId,
            groupName: call.groupName,
            maxParticipants: call.maxParticipants,
            participants: call.participants || [],
            sfu: call.sfu,
            state: 'connected',
            connectedAt: Date.now(),
            elapsedSec: 0,
            muted: false,
            cameraOff: call.callType !== 'video',
            speakerOn: true,
            networkQuality: 'good',
          },
        },
        'call',
      );
      this._startTimers(call.callId);
    } catch (err) {
      this._stopStream(localStream);
      showToast(err.message || 'Unable to join group call.', 'error');
    }
  }

  _startTimers(callId) {
    clearInterval(this.durationTimer);
    this.durationTimer = setInterval(() => {
      const ac = store.state.activeCall;
      if (!ac || ac.callId !== callId || !ac.connectedAt) return;
      const elapsedSec = Math.floor((Date.now() - ac.connectedAt) / 1000);
      store.patch({ activeCall: { ...ac, elapsedSec } }, 'call-tick');
    }, 1000);

    clearInterval(this.statsTimer);
    if (this.pc) {
      this.statsTimer = setInterval(() => this._pollStats(callId), 2500);
    }
  }

  async _pollStats(callId) {
    const ac = store.state.activeCall;
    if (!ac || ac.callId !== callId || !this.pc) return;
    try {
      const stats = await this.pc.getStats();
      let rttMs = null;
      let lossPct = 0;

      stats.forEach((report) => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.currentRoundTripTime !== undefined) {
          rttMs = Math.round(report.currentRoundTripTime * 1000);
        }
        if (report.type === 'inbound-rtp' && typeof report.packetsLost === 'number') {
          const deltaLost = Math.max(0, report.packetsLost - this.lastPacketsLost);
          const deltaRecv = Math.max(1, (report.packetsReceived || 0) - this.lastPacketsReceived);
          lossPct = Math.round((deltaLost / (deltaLost + deltaRecv)) * 100);
          this.lastPacketsLost = report.packetsLost;
          this.lastPacketsReceived = report.packetsReceived || 0;
        }
      });

      let quality = 'excellent';
      if ((rttMs && rttMs > 320) || lossPct > 6) quality = 'poor';
      else if ((rttMs && rttMs > 180) || lossPct > 3) quality = 'fair';
      else if (rttMs && rttMs > 90) quality = 'good';

      if (this.autoQuality) {
        const videoSender = this.pc.getSenders().find((s) => s.track?.kind === 'video');
        if (videoSender) {
          const params = videoSender.getParameters();
          if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
          const targetBitrate = quality === 'poor' ? 250_000 : quality === 'fair' ? 600_000 : 1_500_000;
          if (params.encodings[0].maxBitrate !== targetBitrate) {
            params.encodings[0].maxBitrate = targetBitrate;
            videoSender.setParameters(params).catch(() => {});
          }
        }
      }

      store.patch(
        {
          activeCall: {
            ...ac,
            networkQuality: quality,
            statsSummary: { rttMs, lossPct },
          },
        },
        'call-stats',
      );
    } catch {
      // ignore stats failures
    }
  }

  _stopStream(stream) {
    if (!stream) return;
    for (const t of stream.getTracks()) {
      try {
        t.stop();
      } catch {
        // ignore
      }
    }
  }

  _cleanupLocalCall() {
    clearInterval(this.durationTimer);
    clearInterval(this.statsTimer);
    stopRingtone();
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
    this._stopStream(this.localStream);
    this.localStream = null;
    this.remoteStream = null;
    this.pendingIce = [];
    try {
      window.ChatXNative?.resetAudioRoute?.();
    } catch {
      // ignore
    }
    store.patch({ activeCall: null, callMinimized: false }, 'call');
  }
}

export const callManager = new CallManager();
