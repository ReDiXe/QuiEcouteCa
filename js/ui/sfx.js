// Effets sonores synthétisés en WebAudio (aucun fichier audio à héberger).
// Le contexte n'est créé/réveillé qu'après un geste de l'utilisateur.

let ctx = null;
let muted = false;
try {
  muted = localStorage.getItem('btsoc.muted') === '1';
} catch {
  /* ignore */
}

function ac() {
  if (muted) return null;
  if (!ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    try {
      ctx = new C();
    } catch {
      return null;
    }
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx.state === 'running' ? ctx : null;
}

function tone(freq, start, len, { type = 'sine', gain = 0.12, slide = 0 } = {}) {
  const c = ac();
  if (!c) return;
  const t0 = c.currentTime + start;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t0 + len);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
  o.connect(g).connect(c.destination);
  o.start(t0);
  o.stop(t0 + len + 0.05);
}

export const sfx = {
  get muted() {
    return muted;
  },
  setMuted(v) {
    muted = v;
    try {
      localStorage.setItem('btsoc.muted', v ? '1' : '0');
    } catch {
      /* ignore */
    }
  },
  /** à appeler depuis un geste utilisateur pour réveiller le contexte */
  wake() {
    ac();
  },
  click: () => tone(520, 0, 0.07, { type: 'triangle', gain: 0.08 }),
  join: () => {
    tone(660, 0, 0.1, { type: 'triangle' });
    tone(880, 0.09, 0.12, { type: 'triangle' });
  },
  vote: () => {
    tone(440, 0, 0.08, { type: 'square', gain: 0.05 });
    tone(660, 0.07, 0.12, { type: 'square', gain: 0.05 });
  },
  tick: () => tone(900, 0, 0.05, { type: 'square', gain: 0.04 }),
  start: () => [392, 523, 659, 784].forEach((f, i) => tone(f, i * 0.09, 0.18, { type: 'triangle' })),
  success: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.08, 0.22, { type: 'triangle', gain: 0.14 })),
  fail: () => {
    tone(300, 0, 0.25, { type: 'sawtooth', gain: 0.07, slide: -120 });
    tone(220, 0.22, 0.35, { type: 'sawtooth', gain: 0.07, slide: -90 });
  },
  fanfare: () => {
    [523, 523, 523, 659, 784, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.13, 0.3, { type: 'square', gain: 0.07 }));
    [262, 330, 392, 523].forEach((f, i) => tone(f, 1.1 + i * 0.02, 0.9, { type: 'triangle', gain: 0.1 }));
  },
};
