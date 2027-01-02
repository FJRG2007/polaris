// Gunfire you can read by ear. Your own shot is not spatial: louder, fuller, with the action cycling. Everybody else's
// comes from where it was fired (HRTF), a sharp crack up close that turns into a dull late boom with distance, muffled
// when something stands in between. Rounds passing close whizz or snap by, and hits, takedowns and damage have cues.
// The graph is built once: a fixed set of spatial voices and buses. A shot only creates the buffer source nodes that
// WebAudio requires for each play.
import { rayBox } from '../combat/hit-resolution.js';
import { VARIANTS, cueSample, gunSample } from './weapon-samples.js';

const SOUND_SPEED = 343;
const HEARING_RANGE = 450;
const WHIZZ_RADIUS = 3; // metres from the head within which a round is heard going by
const REPORT_VOICES = 10;
const SMALL_VOICES = 6;
// Nothing in a gunshot needs more, and it is a third less to compute than at the usual 48 kHz
const SYNTH_RATE = 32000;

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** How a shot `distance` metres away is mixed: the close and far layers, the air's low-pass and the travel time. */
function distanceMix(distance, blocked = false, out = {}) {
  out.near = 1 / (1 + (distance / 16) ** 1.5);
  out.far = (0.9 * clamp01((distance - 8) / 45)) / (1 + distance / 160);
  out.cutoff = 500 + 17000 * Math.exp(-distance / 80);
  out.delay = Math.min(0.9, distance / SOUND_SPEED);
  if (blocked) {
    out.near *= 0.45;
    out.far *= 0.65;
    out.cutoff = Math.min(out.cutoff * 0.12, 1100);
  }
  return out;
}

/** True when one of the colliders stands between two points. */
function occluded(a, b, colliders) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const length = Math.hypot(dx, dy, dz);
  if (length < 3) return false;
  for (const c of colliders) {
    // Half a metre short at both ends, so whoever leans on a wall is not heard through it
    const t = rayBox(a.x, a.y, a.z, dx / length, dy / length, dz / length, c, length - 0.5);
    if (t > 0.5 && t < length - 0.5) return true;
  }
  return false;
}

/**
 * Where a round from `from` to `to` passes nearest `point`, written into `out`: its distance to the point and how far
 * along the round's path that is.
 */
function closestApproach(from, to, point, out) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  const lengthSq = dx * dx + dy * dy + dz * dz;
  const t = lengthSq ? clamp01(((point.x - from.x) * dx + (point.y - from.y) * dy + (point.z - from.z) * dz) / lengthSq) : 0;
  out.x = from.x + dx * t;
  out.y = from.y + dy * t;
  out.z = from.z + dz * t;
  out.along = t * Math.sqrt(lengthSq);
  out.distance = Math.hypot(point.x - out.x, point.y - out.y, point.z - out.z);
  return out;
}

// How each kind of short sound carries: `near` metres until it is half as loud, and no further than `reach`
const SHAPES = {
  small: { near: 12, reach: 80 },
  shatter: { near: 10, reach: 90 },
  scream: { near: 9, reach: 70 },
  gasp: { near: 4, reach: 25 }
};

class WeaponAudio {
  /**
   * @param {object} options
   * @param {() => boolean} options.soundOn
   * @param {() => number} [options.volume]   0..1
   * @param {Record<string, number>} options.tones  the theme's frequency per weapon class
   * @param {() => object[]} [options.colliders]    what muffles a shot
   */
  constructor({ soundOn, volume = () => 1, tones, colliders = () => [] }) {
    this.soundOn = soundOn;
    this.volume = volume;
    this.tones = tones;
    this.colliders = colliders;
    this.context = null;
    this.buffers = new Map();
    // Samples computed ahead of time (warm), and what is still to compute
    this.samples = new Map();
    this.cold = [];
    for (const kind of Object.keys(tones)) {
      for (const layer of ['own', 'near', 'far']) {
        for (let variant = 0; variant < VARIANTS; variant++) this.cold.push([kind, layer, variant]);
      }
    }
    this.cold.reverse();
    this.frames = 0;
    this.ears = { x: 0, y: 0, z: 0 };
    this.mix = {};
    this.pass = { x: 0, y: 0, z: 0, along: 0, distance: 0 };
    this.shots = 0;
  }

  /** The context, built on the first sound (after the click that fired it, as browsers require); null when muted. */
  ready() {
    if (!this.soundOn()) return null;
    if (!this.context) {
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Context) return null;
      this.build(new Context({ latencyHint: 'interactive' }));
    }
    if (this.context.state === 'suspended') this.context.resume().catch(() => {});
    this.master.gain.value = 0.8 * this.volume();
    return this.context;
  }

  build(context) {
    this.context = context;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -12;
    compressor.knee.value = 8;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.18;
    this.master = context.createGain();
    compressor.connect(this.master);
    this.master.connect(context.destination);
    this.own = context.createGain();
    this.own.connect(compressor);
    this.ui = context.createGain();
    this.ui.gain.value = 0.7;
    this.ui.connect(compressor);
    const voice = () => {
      const near = context.createGain(), far = context.createGain();
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 0.5;
      const panner = context.createPanner();
      panner.panningModel = 'HRTF';
      // Loudness is set per layer from distanceMix, so the panner only places the sound
      panner.rolloffFactor = 0;
      near.connect(filter);
      far.connect(filter);
      filter.connect(panner);
      panner.connect(compressor);
      return { near, far, filter, panner, sources: [null, null] };
    };
    this.reports = Array.from({ length: REPORT_VOICES }, voice);
    this.smalls = Array.from({ length: SMALL_VOICES }, voice);
  }

  /** Computes one gun sample every few frames, so the first shot does not wait for all of them. */
  warm() {
    if (!this.cold.length || this.frames++ % 4) return;
    const [kind, layer, variant] = this.cold.pop();
    const name = `${kind}:${layer}:${variant}`;
    if (!this.buffers.has(name)) this.samples.set(name, gunSample(kind, layer, SYNTH_RATE, this.tones[kind], variant));
  }

  buffer(name, make) {
    let buffer = this.buffers.get(name);
    if (!buffer) {
      const data = this.samples.get(name) ?? make(SYNTH_RATE);
      this.samples.delete(name);
      buffer = this.context.createBuffer(1, data.length, SYNTH_RATE);
      buffer.getChannelData(0).set(data);
      this.buffers.set(name, buffer);
    }
    return buffer;
  }

  gun(kind, layer, variant) {
    return this.buffer(`${kind}:${layer}:${variant}`, (rate) => gunSample(kind, layer, rate, this.tones[kind], variant));
  }

  cue(name) {
    return this.buffer(name, (rate) => cueSample(name, rate));
  }

  play(buffer, into, delay = 0, rate = 1) {
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    source.connect(into);
    source.start(this.context.currentTime + delay);
    return source;
  }

  /** The ears follow the camera. */
  listen(camera) {
    const p = camera.position;
    this.ears.x = p.x; this.ears.y = p.y; this.ears.z = p.z;
    if (!this.context) return;
    const m = camera.matrixWorld.elements;
    const l = this.context.listener;
    if (l.positionX) {
      l.positionX.value = p.x; l.positionY.value = p.y; l.positionZ.value = p.z;
      l.forwardX.value = -m[8]; l.forwardY.value = -m[9]; l.forwardZ.value = -m[10];
      l.upX.value = m[4]; l.upY.value = m[5]; l.upZ.value = m[6];
    } else {
      l.setPosition(p.x, p.y, p.z);
      l.setOrientation(-m[8], -m[9], -m[10], m[4], m[5], m[6]);
    }
  }

  /**
   * A spatial voice set where `at` is: one that has fallen silent, else the one farthest from the ears gives way.
   * Null when everything playing is nearer than this new sound.
   */
  voice(pool, at) {
    const now = this.context.currentTime ?? 0;
    const distance = this.distance(at);
    let v = pool.find((entry) => (entry.until ?? 0) <= now);
    if (!v) {
      v = pool.reduce((far, entry) => (entry.distance > far.distance ? entry : far));
      if (v.distance < distance) return null;
    }
    v.distance = distance;
    v.until = now;
    for (let i = 0; i < 2; i++) {
      v.sources[i]?.stop();
      v.sources[i] = null;
    }
    const p = v.panner;
    if (p.positionX) {
      p.positionX.value = at.x; p.positionY.value = at.y; p.positionZ.value = at.z;
    } else p.setPosition(at.x, at.y, at.z);
    return v;
  }

  distance(at) {
    return Math.hypot(at.x - this.ears.x, at.y - this.ears.y, at.z - this.ears.z);
  }

  /** A weapon of class `kind` fired: yours, or somebody's at `at`. */
  report(kind, at, own = false) {
    if (!this.ready()) return;
    const variant = this.shots++ % VARIANTS;
    const rate = 0.97 + Math.random() * 0.06;
    if (own) {
      this.play(this.gun(kind, 'own', variant), this.own, 0, rate);
      return;
    }
    const distance = this.distance(at);
    if (distance > HEARING_RANGE) return;
    const mix = distanceMix(distance, occluded(this.ears, at, this.colliders()), this.mix);
    const v = this.voice(this.reports, at);
    if (!v) return;
    v.filter.frequency.value = mix.cutoff;
    v.near.gain.value = mix.near;
    v.far.gain.value = mix.far;
    v.until = (this.context.currentTime ?? 0) + mix.delay + 1.2;
    v.sources[0] = this.play(this.gun(kind, 'near', variant), v.near, mix.delay, rate);
    if (mix.far > 0.02) v.sources[1] = this.play(this.gun(kind, 'far', variant), v.far, mix.delay, rate);
  }

  /** A short spatial sound: a round landing or passing, a window, a voice. */
  at(name, point, gain = 1, delay = 0) {
    if (!this.ready()) return;
    const distance = this.distance(point);
    const { near, reach } = SHAPES[name.replace(/\d+$/, '')] ?? SHAPES.small;
    if (distance > reach) return;
    const v = this.voice(this.smalls, point);
    if (!v) return;
    // Behind a wall it comes through dull: one ray, asked once as the sound starts
    const muffled = occluded(this.ears, point, this.colliders());
    v.filter.frequency.value = (500 + 17000 * Math.exp(-distance / reach)) * (muffled ? 0.12 : 1);
    v.near.gain.value = (gain * (muffled ? 0.6 : 1)) / (1 + distance / near);
    v.far.gain.value = 0;
    const buffer = this.cue(name);
    v.sources[0] = this.play(buffer, v.near, delay, 0.92 + Math.random() * 0.16);
    v.until = (this.context.currentTime ?? 0) + delay + (buffer.duration ?? 1);
  }

  /** An explosion: close it is a crack and a thump; from far off it arrives late, dull, with its tail rolling. */
  boom(point) {
    if (!this.ready()) return;
    const distance = this.distance(point);
    if (distance > HEARING_RANGE) return;
    const delay = Math.min(1.5, distance / 340);
    for (const [name, gain, later, cutoff] of [
      ['explosion', 1.6 / (1 + distance / 30), 0, 500 + 17000 * Math.exp(-distance / 90)],
      ['rumble', 0.9 / (1 + distance / 90), 0.12, 420]
    ]) {
      const v = this.voice(this.reports, point);
      if (!v) continue;
      v.until = (this.context.currentTime ?? 0) + delay + later + 2.4;
      v.filter.frequency.value = cutoff;
      v.near.gain.value = gain;
      v.far.gain.value = 0;
      v.sources[0] = this.play(this.cue(name), v.near, delay + later, 0.9 + Math.random() * 0.2);
    }
  }

  /** The whizz of a round going past `head`, with the snap of a fast one. True when it was close enough. */
  passing(from, to, head, supersonic) {
    const pass = closestApproach(from, to, head, this.pass);
    if (pass.distance > WHIZZ_RADIUS || pass.along < 2) return false;
    const delay = Math.min(0.5, pass.along / 600);
    const gain = 1.4 - pass.distance / WHIZZ_RADIUS;
    this.at('whizz', pass, gain, delay);
    if (supersonic) this.at('snap', pass, gain, delay);
    return true;
  }

  /**
   * The air rushing past somebody dropping, 0..1. It fades by itself unless asked again at once, so a paused game or a
   * landing leaves no noise behind.
   */
  wind(level) {
    if (!this.ready()) return;
    const context = this.context;
    if (!this.rush) {
      const noise = context.createBuffer(1, SYNTH_RATE, SYNTH_RATE);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const source = context.createBufferSource();
      source.buffer = noise;
      source.loop = true;
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      const gain = context.createGain();
      gain.gain.value = 0;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(this.ui);
      source.start();
      this.rush = { filter, gain };
    }
    const now = context.currentTime;
    const { filter, gain } = this.rush;
    filter.frequency.value = 300 + 1300 * level;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(0.22 * level, now, 0.15);
    gain.gain.setTargetAtTime(0, now + 0.3, 0.12);
  }

  /** Yours alone, not placed anywhere: markers, the reload, being hit. */
  feedback(name, delay = 0) {
    if (this.ready()) this.play(this.cue(name), this.ui, delay);
  }
}

export { HEARING_RANGE, WHIZZ_RADIUS, WeaponAudio, closestApproach, distanceMix, occluded };
