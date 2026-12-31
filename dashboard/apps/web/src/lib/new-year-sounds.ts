/**
 * What the New Year sounds like: a tick for each of the last ten seconds,
 * twelve bells at midnight, a chord, and a bang for every firework.
 *
 * Synthesized, like the call sounds and the alert chime: nothing to fetch, so
 * nothing that could arrive after midnight. A bell is a handful of inharmonic
 * partials that fade at their own rates, which is what makes it a bell rather
 * than a beep; a firework is filtered noise, a rising whistle and a crackle.
 *
 * Every sound follows the account's volume and the device's sound switch, and
 * none plays before the page has been interacted with: a context the browser
 * holds suspended is resumed, and if it will not be, the moment is silent.
 */

import { notificationSoundEnabled, soundGain } from "@/lib/notification-sound";

/** Seconds between two of the twelve bells. */
export const BELL_GAP_S = 1.1;
export const BELLS = 12;
/** Seconds from launch to the bang, which is when the burst is drawn. */
export const ROCKET_CLIMB_S = 0.35;

let context: AudioContext | null = null;
let noise: AudioBuffer | null = null;

/** The context, running, or null when there is no sound to make. */
function audio(): Promise<AudioContext | null> {
    if (!notificationSoundEnabled() || soundGain() <= 0) return Promise.resolve(null);
    try {
        context ??= new AudioContext();
    } catch {
        return Promise.resolve(null);
    }
    const ready = context;
    if (ready.state !== "suspended") return Promise.resolve(ready);
    return ready
        .resume()
        .then(() => (ready.state === "running" ? ready : null))
        .catch(() => null);
}

function noiseOf(ctx: AudioContext): AudioBuffer {
    if (noise && noise.sampleRate === ctx.sampleRate) return noise;
    const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let at = 0; at < data.length; at += 1) data[at] = Math.random() * 2 - 1;
    noise = buffer;
    return buffer;
}

/** A gain that rises from nothing and fades out, so nothing clicks. */
function envelope(ctx: AudioContext, out: AudioNode, at: number, peak: number, seconds: number): GainNode {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(Math.max(peak, 0.0002), at + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    gain.connect(out);
    return gain;
}

function tone(
    ctx: AudioContext,
    out: AudioNode,
    type: OscillatorType,
    frequency: number,
    at: number,
    peak: number,
    seconds: number
): void {
    const oscillator = ctx.createOscillator();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    oscillator.connect(envelope(ctx, out, at, peak, seconds));
    oscillator.start(at);
    oscillator.stop(at + seconds + 0.05);
}

/** A tower bell: the hum, the strike and the partials above them. */
function bell(ctx: AudioContext, out: AudioNode, at: number, level: number): void {
    const root = 392;
    const partials: readonly [ratio: number, peak: number, seconds: number][] = [
        [0.5, 0.1, 3.2],
        [1, 0.16, 2.6],
        [1.19, 0.07, 1.8],
        [1.5, 0.06, 1.5],
        [2, 0.07, 1.2],
        [2.52, 0.04, 0.9],
        [3.01, 0.03, 0.6]
    ];
    for (const [ratio, peak, seconds] of partials)
        tone(ctx, out, "sine", root * ratio, at, peak * level, seconds);
}

/** The second hand: a short wooden knock, a little brighter for the last three. */
function knock(ctx: AudioContext, at: number, level: number, bright: boolean): void {
    tone(ctx, ctx.destination, "triangle", bright ? 1320 : 880, at, 0.14 * level, 0.09);
    tone(ctx, ctx.destination, "sine", bright ? 660 : 440, at, 0.08 * level, 0.12);
}

/** One rocket: a whistle that climbs, the bang, and the crackle as it falls. */
function rocket(ctx: AudioContext, out: AudioNode, at: number, level: number, pan: number): void {
    const panner = ctx.createStereoPanner?.();
    const target: AudioNode = panner ?? out;
    if (panner) {
        panner.pan.value = Math.max(-1, Math.min(1, pan));
        panner.connect(out);
    }
    const climb = ROCKET_CLIMB_S;

    const whistle = ctx.createOscillator();
    whistle.type = "sine";
    whistle.frequency.setValueAtTime(700, at);
    whistle.frequency.exponentialRampToValueAtTime(2200 + Math.random() * 600, at + climb);
    const whistleGain = ctx.createGain();
    whistleGain.gain.setValueAtTime(0, at);
    whistleGain.gain.linearRampToValueAtTime(0.025 * level, at + 0.08);
    whistleGain.gain.exponentialRampToValueAtTime(0.0001, at + climb);
    whistle.connect(whistleGain).connect(target);
    whistle.start(at);
    whistle.stop(at + climb + 0.05);

    const bang = at + climb;
    const burst = ctx.createBufferSource();
    burst.buffer = noiseOf(ctx);
    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.setValueAtTime(1800, bang);
    low.frequency.exponentialRampToValueAtTime(180, bang + 0.8);
    const burstGain = ctx.createGain();
    burstGain.gain.setValueAtTime(0, bang);
    burstGain.gain.linearRampToValueAtTime(0.5 * level, bang + 0.01);
    burstGain.gain.exponentialRampToValueAtTime(0.0001, bang + 0.9);
    burst.connect(low).connect(burstGain).connect(target);
    burst.start(bang, Math.random() * 0.5, 1);

    for (let spark = 0; spark < 14; spark += 1) {
        const crack = bang + 0.25 + Math.random() * 0.9;
        const tick = ctx.createBufferSource();
        tick.buffer = noiseOf(ctx);
        const high = ctx.createBiquadFilter();
        high.type = "highpass";
        high.frequency.value = 3000;
        const tickGain = ctx.createGain();
        tickGain.gain.setValueAtTime(0, crack);
        tickGain.gain.linearRampToValueAtTime(0.09 * level, crack + 0.002);
        tickGain.gain.exponentialRampToValueAtTime(0.0001, crack + 0.03);
        tick.connect(high).connect(tickGain).connect(target);
        tick.start(crack, Math.random() * 0.9, 0.05);
    }
}

/** A tick for one of the last seconds before midnight. */
export function playNewYearTick(secondsLeft: number): void {
    void audio().then((ctx) => {
        if (ctx) knock(ctx, ctx.currentTime, soundGain(), secondsLeft <= 3);
    });
}

/** The twelve bells, when `bells`, then a bright chord for the new year. The
 *  fireworks are the overlay's, launched one by one with what is drawn.
 *  Returns the stop, for a greeting closed before they are done. */
export function playNewYearChimes(bells: boolean): () => void {
    let stopped = false;
    let master: GainNode | null = null;
    void audio().then((ready) => {
        if (!ready || stopped) return;
        // Everything goes through one gain, so a stop silences what is still
        // scheduled rather than leaving it to ring out.
        const out = ready.createGain();
        out.connect(ready.destination);
        master = out;
        const level = soundGain();
        const start = ready.currentTime + 0.1;
        const strikes = bells ? BELLS : 0;
        for (let strike = 0; strike < strikes; strike += 1)
            bell(ready, out, start + strike * BELL_GAP_S, level);
        const after = start + strikes * BELL_GAP_S;
        tone(ready, out, "triangle", 523.25, after, 0.08 * level, 1.6);
        tone(ready, out, "triangle", 659.25, after + 0.08, 0.07 * level, 1.6);
        tone(ready, out, "triangle", 783.99, after + 0.16, 0.07 * level, 1.8);
    });
    return () => {
        stopped = true;
        master?.disconnect();
    };
}

/** One rocket where somebody tapped the sky: x from 0 (left) to 1 (right). */
export function playNewYearRocket(x: number): void {
    void audio().then((ctx) => {
        if (ctx) rocket(ctx, ctx.destination, ctx.currentTime, soundGain(), x * 2 - 1);
    });
}
