/**
 * Web Audio synthesis for the sounds without a fitting CC0 file (gunshots, explosion, fire, engine,
 * yelp, countdown beeps, final horn). Plain sample maths into an AudioBuffer: no assets, no licences.
 */

export const SYNTH_NAMES = ['shot1', 'shot2', 'shot3', 'explosion', 'fire', 'engine', 'yelp', 'beep', 'go', 'horn'] as const;
export type SynthName = (typeof SYNTH_NAMES)[number];

/** Small deterministic PRNG so a rebuilt buffer is identical. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296) * 2 - 1;
}

const clamp1 = (v: number): number => Math.max(-1, Math.min(1, v));

function render(ctx: BaseAudioContext, seconds: number, fn: (t: number, i: number) => number): AudioBuffer {
  const rate = ctx.sampleRate;
  const n = Math.max(1, Math.floor(seconds * rate));
  const buf = ctx.createBuffer(1, n, rate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = clamp1(fn(i / rate, i));
  return buf;
}

/** Noise burst through a one-pole low-pass whose cutoff falls with the envelope, plus a low thump. */
function shot(ctx: BaseAudioContext, seed: number, crack: number, thump: number): AudioBuffer {
  const r = lcg(seed);
  let lp = 0;
  return render(ctx, 0.28, (t) => {
    const env = Math.exp(-t * 28);
    const a = 0.25 + 0.7 * Math.exp(-t * 40) * crack;
    lp += a * (r() - lp);
    return (lp * 1.6 + Math.sin(2 * Math.PI * (thump - t * 220) * t) * 0.6 * Math.exp(-t * 35)) * env;
  });
}

function explosion(ctx: BaseAudioContext): AudioBuffer {
  const r = lcg(7);
  let lp = 0;
  return render(ctx, 1.4, (t) => {
    const a = 0.02 + 0.3 * Math.exp(-t * 5);
    lp += a * (r() - lp);
    const env = Math.min(1, t * 200) * Math.exp(-t * 3.2);
    return (lp * 2.4 + Math.sin(2 * Math.PI * 55 * t) * 0.5 * Math.exp(-t * 6)) * env;
  });
}

/** Seamless-ish crackling loop: low rumble noise with random pops; both ends fade through zero. */
function fire(ctx: BaseAudioContext): AudioBuffer {
  const r = lcg(11);
  const len = 1.6;
  let lp = 0;
  let pop = 0;
  return render(ctx, len, (t) => {
    lp += 0.06 * (r() - lp);
    if (Math.abs(r()) > 0.9985) pop = 0.7 + 0.3 * Math.abs(r());
    pop *= 0.985;
    const edge = Math.min(1, t / 0.05, (len - t) / 0.05);
    return (lp * 1.8 + r() * pop * 0.5) * 0.7 * edge;
  });
}

/** One second of a rough two-oscillator engine note; `playbackRate` 0.7..1.6 sets the pitch. Integer cycles loop cleanly. */
function engine(ctx: BaseAudioContext): AudioBuffer {
  const f = 60;
  return render(ctx, 1, (t) => {
    const saw = ((t * f) % 1) * 2 - 1;
    const rumble = Math.sin(2 * Math.PI * f * 2 * t) * 0.5 + Math.sin(2 * Math.PI * f * 3 * t) * 0.25;
    const wobble = 0.85 + 0.15 * Math.sin(2 * Math.PI * 8 * t);
    return (saw * 0.35 + rumble * 0.5) * wobble * 0.7;
  });
}

function yelp(ctx: BaseAudioContext): AudioBuffer {
  let ph = 0;
  return render(ctx, 0.32, (t) => {
    const f = 420 + 520 * Math.sin(Math.PI * Math.min(1, t / 0.32)) ** 1.5;
    ph += (2 * Math.PI * f) / ctx.sampleRate;
    const env = Math.min(1, t * 60) * Math.exp(-t * 4);
    return (Math.sin(ph) * 0.6 + Math.sin(ph * 2) * 0.25 + Math.sin(ph * 3) * 0.1) * env;
  });
}

function tone(ctx: BaseAudioContext, hz: number, seconds: number, wave: 'sine' | 'square'): AudioBuffer {
  return render(ctx, seconds, (t) => {
    const s = Math.sin(2 * Math.PI * hz * t);
    const v = wave === 'square' ? Math.sign(s) * 0.5 + s * 0.2 : s;
    const env = Math.min(1, t * 400) * Math.min(1, (seconds - t) * 80);
    return v * env * 0.7;
  });
}

function horn(ctx: BaseAudioContext): AudioBuffer {
  return render(ctx, 1.3, (t) => {
    const env = Math.min(1, t * 60) * Math.min(1, (1.3 - t) * 8);
    const s = Math.sin(2 * Math.PI * 233 * t) + Math.sin(2 * Math.PI * 311 * t) + 0.4 * Math.sin(2 * Math.PI * 466 * t);
    return Math.sign(s) * 0.25 * env + s * 0.15 * env;
  });
}

export function synthBuffer(ctx: BaseAudioContext, name: SynthName): AudioBuffer {
  switch (name) {
    case 'shot1': return shot(ctx, 1, 1.0, 140);
    case 'shot2': return shot(ctx, 2, 0.8, 120);
    case 'shot3': return shot(ctx, 3, 1.2, 160);
    case 'explosion': return explosion(ctx);
    case 'fire': return fire(ctx);
    case 'engine': return engine(ctx);
    case 'yelp': return yelp(ctx);
    case 'beep': return tone(ctx, 880, 0.18, 'sine');
    case 'go': return tone(ctx, 1320, 0.55, 'sine');
    case 'horn': return horn(ctx);
  }
}
