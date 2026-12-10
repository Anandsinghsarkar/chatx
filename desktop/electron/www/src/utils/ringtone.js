/**
 * Lightweight Web Audio synthesizer for ringtones & message chimes.
 */

let ringTimer = null;

function playTone(freq, durationMs, gainPeak = 0.08) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;
  try {
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(gainPeak, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + durationMs / 1000 + 0.02);
    setTimeout(() => ctx.close().catch(() => {}), durationMs + 100);
  } catch {
    // Ignore autoplay blocks
  }
}

export function playNotificationChime(sound = 'chime') {
  if (sound === 'silent') return;
  if (sound === 'soft') {
    playTone(587.33, 140, 0.05);
    return;
  }
  if (sound === 'pulse') {
    playTone(784, 100, 0.06);
    setTimeout(() => playTone(987.77, 130, 0.06), 120);
    return;
  }
  playTone(659.25, 110, 0.06);
  setTimeout(() => playTone(880, 160, 0.06), 110);
}

export function startRingtone() {
  stopRingtone();
  const pulse = () => {
    playTone(440, 260, 0.08);
    setTimeout(() => playTone(480, 260, 0.08), 280);
  };
  pulse();
  ringTimer = setInterval(pulse, 2000);
}

export function stopRingtone() {
  if (ringTimer) {
    clearInterval(ringTimer);
    ringTimer = null;
  }
}
