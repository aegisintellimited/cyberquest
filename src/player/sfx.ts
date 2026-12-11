// Zero-dependency subtle Web Audio SFX for CyberQuest player feedback (mutable)

const MUTE_KEY = 'bq_sfx_muted';

export function isSfxMuted(): boolean {
  if (typeof window === 'undefined') return true;
  return localStorage.getItem(MUTE_KEY) === 'true';
}

export function setSfxMuted(muted: boolean): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(MUTE_KEY, muted ? 'true' : 'false');
}

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined' || isSfxMuted()) return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function tone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  gainPeak: number,
  type: OscillatorType = 'sine'
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ctx.currentTime + startOffset);
  gain.gain.setValueAtTime(0.0001, ctx.currentTime + startOffset);
  gain.gain.exponentialRampToValueAtTime(gainPeak, ctx.currentTime + startOffset + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + startOffset + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(ctx.currentTime + startOffset);
  osc.stop(ctx.currentTime + startOffset + duration + 0.02);
}

export function playClick(): void {
  const ctx = getCtx();
  if (!ctx) return;
  tone(ctx, 560, 0, 0.045, 0.035, 'triangle');
  window.setTimeout(() => ctx.close().catch(() => {}), 150);
}

export function playCorrect(): void {
  const ctx = getCtx();
  if (!ctx) return;
  tone(ctx, 523.25, 0, 0.14, 0.06, 'sine'); // C5
  tone(ctx, 783.99, 0.09, 0.22, 0.07, 'sine'); // G5
  window.setTimeout(() => ctx.close().catch(() => {}), 450);
}

export function playPartial(): void {
  const ctx = getCtx();
  if (!ctx) return;
  tone(ctx, 440, 0, 0.12, 0.05, 'triangle');
  tone(ctx, 523.25, 0.11, 0.16, 0.05, 'triangle');
  window.setTimeout(() => ctx.close().catch(() => {}), 400);
}

export function playWrong(): void {
  const ctx = getCtx();
  if (!ctx) return;
  tone(ctx, 220, 0, 0.16, 0.05, 'sawtooth');
  tone(ctx, 185, 0.11, 0.2, 0.045, 'sawtooth');
  window.setTimeout(() => ctx.close().catch(() => {}), 450);
}

export function playVictory(): void {
  const ctx = getCtx();
  if (!ctx) return;
  tone(ctx, 523.25, 0, 0.14, 0.055, 'sine'); // C5
  tone(ctx, 659.25, 0.08, 0.16, 0.055, 'sine'); // E5
  tone(ctx, 783.99, 0.16, 0.18, 0.06, 'sine'); // G5
  tone(ctx, 1046.5, 0.25, 0.32, 0.065, 'sine'); // C6
  window.setTimeout(() => ctx.close().catch(() => {}), 700);
}
