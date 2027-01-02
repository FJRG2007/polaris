"use client";

/**
 * Every sound a party game makes, synthesized with Web Audio: no audio files.
 * Nothing sounds before the person has touched or pressed something, which is
 * the browser's rule, and nothing at all while muted or with the page hidden.
 */

import { useEffect } from "react";
import { readAudio, subscribeAudio } from "./audio-settings";

export type Sfx =
    | "move"
    | "place"
    | "drop"
    | "hit"
    | "miss"
    | "sink"
    | "sonar"
    | "torpedo"
    | "bomb"
    | "win"
    | "lose"
    | "draw"
    | "tick"
    | "button"
    | "join"
    | "flip"
    | "capture"
    | "box"
    | "sow"
    | "dice"
    | "check"
    | "castle"
    | "clack"
    | "cushion"
    | "pocket"
    | "turn"
    | "penalty"
    | "bonus"
    | "barrier";

export type Mood = "lobby" | "quiz" | "board" | "sea";

interface Tone {
    /** Start, after the sound begins, and length, in seconds. */
    readonly at: number;
    readonly for: number;
    /** Pitch in Hz, sliding to `to` where given. `noise` is a filtered hiss. */
    readonly hz: number;
    readonly to?: number;
    readonly wave: OscillatorType | "noise";
    readonly gain: number;
}

const notes = (pitches: number[], step: number, wave: OscillatorType, gain: number): Tone[] =>
    pitches.map((hz, index) => ({ at: index * step, for: step * 1.8, hz, wave, gain }));

export const SFX: Readonly<Record<Sfx, readonly Tone[]>> = {
    // A falling buzz, a climbing run and a heavy thud
    penalty: notes([330, 247, 165], 0.14, "sawtooth", 0.18),
    bonus: notes([659, 831, 988, 1319], 0.06, "square", 0.12),
    barrier: [
        { at: 0, for: 0.16, hz: 120, to: 60, wave: "triangle", gain: 0.5 },
        { at: 0.02, for: 0.1, hz: 900, to: 200, wave: "noise", gain: 0.2 }
    ],
    // Two bright knocks and a rise: look up, it is you
    turn: notes([784, 784, 1175], 0.12, "triangle", 0.35),
    clack: [{ at: 0, for: 0.04, hz: 2100, to: 1500, wave: "triangle", gain: 0.4 }],
    cushion: [{ at: 0, for: 0.09, hz: 170, to: 90, wave: "sine", gain: 0.4 }],
    pocket: [
        { at: 0, for: 0.1, hz: 260, to: 90, wave: "triangle", gain: 0.5 },
        { at: 0.11, for: 0.18, hz: 600, to: 200, wave: "noise", gain: 0.2 }
    ],
    move: [{ at: 0, for: 0.07, hz: 440, to: 660, wave: "sine", gain: 0.2 }],
    place: [{ at: 0, for: 0.12, hz: 520, to: 260, wave: "triangle", gain: 0.35 }],
    // A falling whistle, then the knock and the bounce as the piece lands
    drop: [
        { at: 0, for: 0.3, hz: 900, to: 180, wave: "sine", gain: 0.2 },
        { at: 0.38, for: 0.1, hz: 150, to: 80, wave: "triangle", gain: 0.5 },
        { at: 0.56, for: 0.07, hz: 130, to: 80, wave: "triangle", gain: 0.25 }
    ],
    hit: [
        { at: 0, for: 0.35, hz: 900, to: 90, wave: "noise", gain: 0.5 },
        { at: 0, for: 0.3, hz: 160, to: 50, wave: "sawtooth", gain: 0.3 }
    ],
    miss: [{ at: 0, for: 0.35, hz: 2400, to: 400, wave: "noise", gain: 0.25 }],
    sink: [
        { at: 0, for: 0.5, hz: 1200, to: 60, wave: "noise", gain: 0.5 },
        { at: 0.15, for: 0.8, hz: 300, to: 45, wave: "sawtooth", gain: 0.25 }
    ],
    sonar: [
        { at: 0, for: 0.5, hz: 1250, to: 1200, wave: "sine", gain: 0.35 },
        { at: 0.45, for: 0.5, hz: 1250, to: 1200, wave: "sine", gain: 0.15 }
    ],
    torpedo: [{ at: 0, for: 0.65, hz: 300, to: 1800, wave: "noise", gain: 0.3 }],
    // The falling whistle, then the blast
    bomb: [
        { at: 0, for: 0.5, hz: 1500, to: 250, wave: "sine", gain: 0.2 },
        { at: 0.52, for: 0.6, hz: 700, to: 40, wave: "noise", gain: 0.6 },
        { at: 0.52, for: 0.5, hz: 110, to: 35, wave: "sawtooth", gain: 0.35 }
    ],
    win: notes([523, 659, 784, 1047, 784, 1047], 0.11, "triangle", 0.3),
    lose: notes([392, 370, 349, 262], 0.18, "sawtooth", 0.15),
    draw: notes([440, 440, 349], 0.16, "triangle", 0.25),
    tick: [{ at: 0, for: 0.05, hz: 1400, wave: "square", gain: 0.12 }],
    button: [{ at: 0, for: 0.05, hz: 700, to: 500, wave: "sine", gain: 0.15 }],
    join: notes([659, 988], 0.09, "sine", 0.3),
    flip: notes([330, 415, 494], 0.07, "triangle", 0.22),
    capture: [
        { at: 0, for: 0.14, hz: 1800, to: 300, wave: "noise", gain: 0.3 },
        { at: 0.1, for: 0.16, hz: 220, to: 90, wave: "triangle", gain: 0.4 }
    ],
    box: notes([587, 880, 1175], 0.07, "sine", 0.28),
    check: notes([784, 1047], 0.08, "square", 0.14),
    // The king, then the rook
    castle: [
        { at: 0, for: 0.11, hz: 520, to: 260, wave: "triangle", gain: 0.35 },
        { at: 0.13, for: 0.11, hz: 460, to: 230, wave: "triangle", gain: 0.3 }
    ],
    // A handful of stones, one into each pit
    sow: notes([760, 690, 800, 720], 0.08, "triangle", 0.18),
    // A die rattling to a stop
    dice: [0, 0.07, 0.13, 0.22, 0.34].map((at) => ({
        at,
        for: 0.04,
        hz: 2600,
        to: 900,
        wave: "noise" as const,
        gain: 0.3
    }))
};

interface Loop {
    readonly bpm: number;
    /** One chord a bar, in semitones from A2. */
    readonly chords: readonly (readonly number[])[];
    /** Which note of the chord the melody plays on each eighth; -1 rests. */
    readonly steps: readonly number[];
    readonly lead: OscillatorType;
}

const MOODS: Readonly<Record<Mood, Loop>> = {
    lobby: {
        bpm: 108,
        chords: [
            [3, 7, 10],
            [8, 12, 15],
            [5, 8, 12],
            [10, 14, 17]
        ],
        steps: [0, -1, 1, 2, -1, 1, 2, -1],
        lead: "triangle"
    },
    quiz: {
        bpm: 126,
        chords: [
            [0, 3, 7],
            [0, 3, 7],
            [8, 12, 15],
            [7, 11, 14]
        ],
        steps: [0, 0, 2, -1, 1, 0, 2, 1],
        lead: "square"
    },
    board: {
        bpm: 92,
        chords: [
            [3, 7, 10],
            [0, 3, 7],
            [8, 12, 15],
            [10, 14, 17]
        ],
        steps: [0, -1, 2, -1, 1, -1, 2, -1],
        lead: "sine"
    },
    sea: {
        bpm: 76,
        chords: [
            [0, 3, 7],
            [8, 12, 15],
            [3, 7, 10],
            [7, 10, 14]
        ],
        steps: [0, -1, -1, 1, -1, 2, -1, -1],
        lead: "sine"
    }
};

const pitch = (semitones: number) => 110 * 2 ** (semitones / 12);

let context: AudioContext | null = null;
let effects: GainNode | null = null;
let music: GainNode | null = null;
let mood: Mood | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let beat = 0;
let due = 0;

function tone(out: GainNode, start: number, { for: length, hz, to, wave, gain }: Tone) {
    const audio = context!;
    const envelope = audio.createGain();
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(gain, start + 0.01);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + length);
    envelope.connect(out);
    let source: AudioScheduledSourceNode;
    if (wave === "noise") {
        const size = Math.ceil(audio.sampleRate * length);
        const buffer = audio.createBuffer(1, size, audio.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        const hiss = audio.createBufferSource();
        hiss.buffer = buffer;
        const filter = audio.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(hz, start);
        if (to) filter.frequency.exponentialRampToValueAtTime(to, start + length);
        hiss.connect(filter).connect(envelope);
        source = hiss;
    } else {
        const oscillator = audio.createOscillator();
        oscillator.type = wave;
        oscillator.frequency.setValueAtTime(hz, start);
        if (to) oscillator.frequency.exponentialRampToValueAtTime(to, start + length);
        oscillator.connect(envelope);
        source = oscillator;
    }
    source.start(start);
    source.stop(start + length + 0.02);
}

/** Schedules the music a little ahead of the clock, eighth by eighth. */
function schedule() {
    const { muted, quiet } = readAudio();
    if (!context || !music || !mood || context.state !== "running" || muted || quiet) return;
    const { bpm, chords, steps, lead } = MOODS[mood];
    const eighth = 30 / bpm;
    // After a pause the loop carries on from now, not through everything missed
    if (due < context.currentTime) due = context.currentTime + 0.05;
    while (due < context.currentTime + 0.4) {
        const chord = chords[Math.floor(beat / 8) % chords.length]!;
        const step = steps[beat % 8]!;
        if (beat % 4 === 0) {
            const bass = pitch(chord[0]!);
            tone(music, due, { at: 0, for: eighth * 3, hz: bass, wave: "triangle", gain: 0.3 });
        }
        // A soft brush on the off beats keeps the time, but not at sea
        if (mood !== "sea" && beat % 4 === 2)
            tone(music, due, { at: 0, for: 0.05, hz: 5000, to: 2000, wave: "noise", gain: 0.05 });
        if (step >= 0) {
            const note = pitch(chord[step]! + 24);
            tone(music, due, { at: 0, for: eighth * 1.6, hz: note, wave: lead, gain: 0.08 });
        }
        due += eighth;
        beat += 1;
    }
}

function level() {
    if (!effects || !music) return;
    const { muted, volume } = readAudio();
    effects.gain.value = muted ? 0 : volume;
    music.gain.value = muted ? 0 : volume * 0.45;
}

/** Starts, or wakes, the audio. Only ever does anything from a user gesture. */
export function unlockAudio(): void {
    if (typeof window === "undefined" || !window.AudioContext) return;
    if (!context) {
        // A gamepad press is no gesture to a browser, which then keeps it asleep
        context = new window.AudioContext();
        effects = context.createGain();
        music = context.createGain();
        effects.connect(context.destination);
        music.connect(context.destination);
        level();
        subscribeAudio(level);
    }
    if (context.state === "suspended" && !document.hidden)
        void context.resume().catch(() => undefined);
}

export function playSound(name: Sfx): void {
    if (!context || !effects || context.state !== "running" || readAudio().muted) return;
    const start = context.currentTime + 0.01;
    for (const part of SFX[name]) tone(effects, start + part.at, part);
}

/** Sound for as long as a game screen is up, with `next` as its music. Null
 *  leaves the music to whoever else is playing it. */
export function useGameAudio(next: Mood | null): void {
    useEffect(() => {
        const events = ["pointerdown", "keydown", "touchend"] as const;
        const hidden = () => {
            if (document.hidden) void context?.suspend().catch(() => undefined);
            else void context?.resume().catch(() => undefined);
        };
        for (const name of events) window.addEventListener(name, unlockAudio, { passive: true });
        document.addEventListener("visibilitychange", hidden);
        return () => {
            for (const name of events) window.removeEventListener(name, unlockAudio);
            document.removeEventListener("visibilitychange", hidden);
        };
    }, []);

    useEffect(() => {
        if (!next) return;
        mood = next;
        beat = 0;
        timer ??= setInterval(schedule, 100);
        return () => {
            mood = null;
            if (timer) clearInterval(timer);
            timer = null;
        };
    }, [next]);
}
