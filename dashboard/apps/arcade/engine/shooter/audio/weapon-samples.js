// The gun sounds, made here from noise and sine waves: no recordings, so nothing to license or download. Every sample is
// computed once per weapon class into a plain Float32Array (a few variants, so automatic fire does not repeat itself).
//   own      what the shooter hears: full body, low thump and the action cycling right by the ear
//   near     somebody else's shot close by: the sharp crack and body
//   far      the same shot from a distance: a dull boom with a slap back off the streets

const VARIANTS = 3;

// Seconds are decay times, `tone` scales the theme's frequency for the class (define-weapons.js, gunTones)
const RECIPES = {
  pistol: { length: 0.32, crack: 0.012, body: 0.05, tone: 1, q: 1.1, thumpFrom: 190, thumpTo: 65, thump: 0.06, tail: 0.09,
    far: 0.6, mech: [[0.055, 3400], [0.095, 2600]] },
  smg: { length: 0.22, crack: 0.007, body: 0.03, tone: 1.15, q: 1.6, thumpFrom: 230, thumpTo: 100, thump: 0.035, tail: 0.05,
    far: 0.45, mech: [[0.03, 4200], [0.05, 3100]] },
  rifle: { length: 0.6, crack: 0.018, body: 0.11, tone: 0.75, q: 0.7, thumpFrom: 140, thumpTo: 48, thump: 0.12, tail: 0.22,
    far: 1.1, mech: [[0.05, 2400], [0.085, 1900]] },
  // A single heavy crack that rolls on
  sniper: { length: 1.1, crack: 0.03, body: 0.2, tone: 0.55, q: 0.55, thumpFrom: 120, thumpTo: 30, thump: 0.26, tail: 0.42,
    far: 1.9, mech: [[0.45, 1700], [0.75, 2300]] },
  shotgun: { length: 0.85, crack: 0.024, body: 0.19, tone: 0.4, q: 0.5, thumpFrom: 100, thumpTo: 34, thump: 0.22, tail: 0.3,
    far: 1.4, mech: [[0.36, 1300], [0.52, 1700]] }
};

/** A small seeded generator, so a sample is the same on every run. */
function seeded(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** A band-pass biquad (RBJ cookbook) run over the samples in place. */
function bandpass(data, rate, frequency, q) {
  const w = (2 * Math.PI * Math.min(frequency, rate * 0.45)) / rate;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha, a1 = -2 * Math.cos(w), a2 = 1 - alpha;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i];
    const y = (alpha * x - alpha * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    data[i] = y;
  }
  return data;
}

/** One-pole low-pass, in place. */
function lowpass(data, rate, frequency) {
  const k = 1 - Math.exp((-2 * Math.PI * frequency) / rate);
  let y = 0;
  for (let i = 0; i < data.length; i++) data[i] = y += (data[i] - y) * k;
  return data;
}

function noise(length, random, rate, decay, attack = 0) {
  const data = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    data[i] = (random() * 2 - 1) * Math.exp(-t / decay) * (attack ? Math.min(1, t / attack) : 1);
  }
  return data;
}

function mix(into, from, gain, offset = 0) {
  for (let i = 0; i < from.length && i + offset < into.length; i++) into[i + offset] += from[i] * gain;
}

/** A sine falling from one frequency to another. */
function thump(data, rate, from, to, decay, gain) {
  let phase = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / rate;
    phase += (2 * Math.PI * (to + (from - to) * Math.exp(-t / (decay * 0.6)))) / rate;
    data[i] += Math.sin(phase) * Math.exp(-t / decay) * gain;
  }
}

/** A metal click: a burst of noise ringing at one pitch. */
function click(rate, random, frequency, decay = 0.006) {
  return bandpass(noise(Math.floor(rate * decay * 8), random, rate, decay), rate, frequency, 6);
}

/** Scales to `peak`, and fades the last few milliseconds so no sample ends on a step. */
function finish(data, rate, peak) {
  let max = 0;
  for (const v of data) max = Math.max(max, Math.abs(v));
  const scale = max ? peak / max : 0;
  const fade = Math.floor(rate * 0.006);
  for (let i = 0; i < data.length; i++) data[i] *= scale * Math.min(1, (data.length - 1 - i) / fade);
  return data;
}

/** The report of a weapon class: `layer` is 'own', 'near' or 'far'; `tone` the theme's frequency for the class. */
function gunSample(kind, layer, rate, tone, variant = 0) {
  const r = RECIPES[kind] ?? RECIPES.pistol;
  const random = seeded(kind.length * 977 + layer.length * 131 + variant * 7919 + kind.charCodeAt(0));
  const pitch = 1 + (variant - 1) * 0.05;
  if (layer === 'far') {
    const out = new Float32Array(Math.floor(rate * (r.length + r.far * 0.5)));
    const cut = tone * r.tone * 0.45 * pitch;
    // Twice through: the air takes the top off a long way
    const boom = lowpass(lowpass(noise(out.length, random, rate, r.body * 2 + r.far * 0.12, 0.012), rate, cut), rate, cut);
    mix(out, boom, 1);
    mix(out, boom, 0.45, Math.floor(rate * 0.11)); // off the buildings across the way
    mix(out, boom, 0.22, Math.floor(rate * 0.27));
    thump(out, rate, r.thumpFrom * 0.6, r.thumpTo, r.thump * 1.8, 0.12);
    return finish(out, rate, 0.8);
  }
  const length = Math.floor(rate * (layer === 'own' ? Math.max(r.length, r.mech.at(-1)[0] + 0.08) : r.length));
  const out = new Float32Array(length);
  mix(out, noise(length, random, rate, r.crack), layer === 'own' ? 0.7 : 1);
  mix(out, bandpass(noise(length, random, rate, r.body), rate, tone * r.tone * pitch, r.q), 2.2);
  mix(out, lowpass(noise(length, random, rate, r.tail, 0.01), rate, 900), layer === 'own' ? 0.7 : 0.45);
  thump(out, rate, r.thumpFrom * pitch, r.thumpTo, r.thump, layer === 'own' ? 1.1 : 0.55);
  // Soft clipping packs the energy the way a muzzle blast does
  for (let i = 0; i < length; i++) out[i] = Math.tanh(out[i] * 2);
  if (layer !== 'own') return finish(out, rate, 0.85);
  finish(out, rate, 0.9);
  for (const [at, frequency] of r.mech) mix(out, click(rate, random, frequency * pitch), 1.1, Math.floor(rate * at));
  return finish(out, rate, 0.98);
}

/** Sines gliding, each [start, from, to, decay, gain], for the markers. */
function tones(rate, seconds, notes) {
  const out = new Float32Array(Math.floor(rate * seconds));
  for (const [at, from, to, decay, gain] of notes) {
    const part = new Float32Array(out.length - Math.floor(rate * at));
    thump(part, rate, from, to, decay, gain);
    mix(out, part, 1, Math.floor(rate * at));
  }
  return out;
}

const CUES = {
  // Markers: a short tick for a hit, a bright ding for the head, two falling notes for a takedown
  hit: (rate) => finish(tones(rate, 0.07, [[0, 1900, 1700, 0.012, 1]]), rate, 0.5),
  head: (rate) => finish(tones(rate, 0.22, [[0, 3100, 3050, 0.06, 1], [0, 4650, 4600, 0.03, 0.5]]), rate, 0.55),
  kill: (rate) => finish(tones(rate, 0.34, [[0, 1250, 1200, 0.05, 1], [0.09, 830, 780, 0.09, 1]]), rate, 0.65),
  // The player being hit
  hurt: (rate) => finish(tones(rate, 0.2, [[0, 130, 55, 0.06, 1]]), rate, 0.8),
  empty: (rate) => finish(click(rate, seeded(11), 1600), rate, 0.45),
  magOut: (rate) => finish(click(rate, seeded(23), 900, 0.012), rate, 0.5),
  magIn: (rate) => finish(click(rate, seeded(37), 1500, 0.012), rate, 0.6),
  // A round passing: a band of air falling in pitch, loudest as it goes by
  whizz: (rate) => {
    const out = new Float32Array(Math.floor(rate * 0.24));
    const random = seeded(41);
    let low = 0, band = 0;
    for (let i = 0; i < out.length; i++) {
      const u = i / out.length;
      const f = 2 * Math.sin((Math.PI * Math.min(5200 - 4000 * u, rate * 0.2)) / rate);
      low += f * band;
      band += f * (random() * 2 - 1 - low - 0.18 * band);
      out[i] = band * Math.sin(Math.PI * u) ** 3;
    }
    return finish(out, rate, 0.8);
  },
  // Frightened voices, by formants: a buzzing source shaped by the mouth. Two men and two women, and short gasps
  scream0: (rate) => voice(rate, { seconds: 0.75, pitch: 290, peak: 470, formants: [730, 1100, 2450], seed: 97 }),
  scream1: (rate) => voice(rate, { seconds: 0.6, pitch: 340, peak: 520, formants: [660, 1200, 2550], seed: 103 }),
  scream2: (rate) => voice(rate, { seconds: 0.8, pitch: 560, peak: 900, formants: [850, 1400, 2800], seed: 107 }),
  scream3: (rate) => voice(rate, { seconds: 0.65, pitch: 640, peak: 980, formants: [780, 1550, 3000], seed: 109 }),
  gasp0: (rate) => voice(rate, { seconds: 0.22, pitch: 210, peak: 300, formants: [600, 1050, 2400], seed: 113, breath: 0.9 }),
  gasp1: (rate) => voice(rate, { seconds: 0.2, pitch: 390, peak: 540, formants: [700, 1350, 2800], seed: 127, breath: 0.9 }),
  // A car going up: the crack of it, then a deep thump and the air rushing after
  explosion: (rate) => {
    const out = new Float32Array(Math.floor(rate * 1.4));
    thump(out, rate, 90, 28, 0.35, 1.4);
    mix(out, lowpass(noise(out.length, seeded(131), rate, 0.32), rate, 2400), 1.5);
    mix(out, bandpass(noise(out.length, seeded(137), rate, 0.03), rate, 3200, 0.8), 1.2);
    return finish(out, rate, 0.95);
  },
  // What rolls back off the buildings afterwards
  rumble: (rate) => finish(lowpass(noise(Math.floor(rate * 2.4), seeded(139), rate, 0.9), rate, 260), rate, 0.7),
  // The snap of a supersonic round
  snap: (rate) => finish(noise(Math.floor(rate * 0.02), seeded(53), rate, 0.0018), rate, 0.9),
  // Where a round lands
  thud: (rate) => finish(bandpass(noise(Math.floor(rate * 0.09), seeded(61), rate, 0.016), rate, 650, 0.8), rate, 0.6),
  ping: (rate) => finish(tones(rate, 0.2, [[0, 2500, 2100, 0.05, 1], [0, 3900, 3300, 0.025, 0.6]]), rate, 0.55),
  soft: (rate) => finish(lowpass(noise(Math.floor(rate * 0.08), seeded(71), rate, 0.02), rate, 450), rate, 0.55),
  splash: (rate) => finish(bandpass(noise(Math.floor(rate * 0.25), seeded(83), rate, 0.07, 0.01), rate, 2200, 0.5), rate, 0.5)
};

/** A one-off sound by name. */
/** A shout: the pitch jumps to `peak`, wavers and falls; three resonances make it an open "ah", with breath in it. */
function voice(rate, { seconds, pitch, peak, formants, seed, breath = 0.25 }) {
  const source = new Float32Array(Math.floor(rate * seconds));
  const air = noise(source.length, seeded(seed), rate, seconds, 0.03);
  const waver = seeded(seed + 1);
  let phase = 0, jitter = 0;
  for (let i = 0; i < source.length; i++) {
    const u = i / source.length;
    jitter = jitter * 0.995 + (waver() - 0.5) * 0.004;
    const rise = Math.sin(Math.PI * Math.min(1, u * 1.5));
    const hz = (pitch + (peak - pitch) * rise) * (1 + jitter + 0.025 * Math.sin((2 * Math.PI * 7 * i) / rate));
    phase = (phase + hz / rate) % 1;
    // A falling sawtooth is close to what the throat gives
    source[i] = (1 - 2 * phase + air[i] * breath) * Math.sin(Math.PI * u) ** 0.7;
  }
  const out = new Float32Array(source.length);
  formants.forEach((hz, k) => mix(out, bandpass(source.slice(), rate, hz, 7), [1, 0.7, 0.35][k]));
  return finish(out, rate, 0.75);
}

function cueSample(name, rate) {
  return CUES[name](rate);
}

export { RECIPES, VARIANTS, cueSample, gunSample };
