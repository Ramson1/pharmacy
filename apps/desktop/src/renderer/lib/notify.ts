/** Play a short two-tone chime for a new order and show a system notification. */
export function playAlertChime(): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    const now = ctx.currentTime;
    for (const [at, freq] of [[0, 880], [0.18, 1175], [0.36, 880]] as const) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + at);
      gain.gain.exponentialRampToValueAtTime(0.28, now + at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.16);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + at);
      osc.stop(now + at + 0.18);
    }
    setTimeout(() => void ctx.close().catch(() => {}), 900);
  } catch { /* sound is best effort */ }
}

export async function notifyNewOrder(title: string, body: string): Promise<void> {
  playAlertChime();
  try { await window.vitarx.notify(title, body); } catch { /* notification is best effort */ }
}
