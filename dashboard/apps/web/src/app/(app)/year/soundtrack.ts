/**
 * The Web Audio side of the soundtrack: synthesizes what `sequence.ts` says.
 * Notes are scheduled a little ahead on the context's own clock, so nothing runs
 * per frame and a busy main thread does not stutter the beat.
 */

import { STEP_SECONDS, notesAt, type Note, type Section } from "./sequence";

const LOOKAHEAD_SECONDS = 0.25;
const TICK_MS = 50;
const LEVEL = 0.5;
const DUCKED = 0.08;

export interface Soundtrack {
    /** Ask the browser to let it play; it may refuse until somebody presses something. */
    resume(): void;
    suspend(): void;
    running(): boolean;
    /** Heard from the next step on. */
    setSection(section: Section): void;
    /** A short dip as the slide changes, instead of a cut. */
    dip(): void;
    /** Stay under another sound, such as a song's preview. */
    duck(on: boolean): void;
    close(): void;
}

const frequency = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** Null where the browser has no Web Audio. */
export function createSoundtrack(onState: () => void): Soundtrack | null {
    const Context =
        typeof window === "undefined"
            ? undefined
            : (window.AudioContext ??
              (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
    if (!Context) return null;
    const audio = new Context();
    const limiter = audio.createDynamicsCompressor();
    limiter.connect(audio.destination);
    const master = audio.createGain();
    master.gain.value = 0;
    master.connect(limiter);

    const noise = audio.createBuffer(1, Math.floor(audio.sampleRate / 2), audio.sampleRate);
    const samples = noise.getChannelData(0);
    for (let at = 0; at < samples.length; at++) samples[at] = Math.random() * 2 - 1;

    /** A gain that rises fast and dies away, feeding the master. */
    const envelope = (time: number, peak: number, length: number, attack = 0.005): GainNode => {
        const gain = audio.createGain();
        gain.gain.setValueAtTime(0.0001, time);
        gain.gain.exponentialRampToValueAtTime(peak, time + attack);
        gain.gain.exponentialRampToValueAtTime(0.0001, time + length);
        gain.connect(master);
        return gain;
    };

    const tone = (
        type: OscillatorType,
        pitch: number,
        time: number,
        length: number,
        out: AudioNode,
        detune = 0
    ): OscillatorNode => {
        const source = audio.createOscillator();
        source.type = type;
        source.frequency.setValueAtTime(pitch, time);
        source.detune.value = detune;
        source.connect(out);
        source.start(time);
        source.stop(time + length + 0.02);
        return source;
    };

    const filtered = (type: BiquadFilterType, cutoff: number, out: AudioNode): BiquadFilterNode => {
        const filter = audio.createBiquadFilter();
        filter.type = type;
        filter.frequency.value = cutoff;
        filter.connect(out);
        return filter;
    };

    const hiss = (time: number, length: number, out: AudioNode): void => {
        const source = audio.createBufferSource();
        source.buffer = noise;
        source.connect(out);
        source.start(time);
        source.stop(time + length);
    };

    const play = (note: Note, time: number): void => {
        const length = note.steps * STEP_SECONDS;
        const pitch = note.midi === undefined ? 0 : frequency(note.midi);
        const voice = (type: BiquadFilterType, cutoff: number, peak: number, attack?: number) =>
            filtered(type, cutoff, envelope(time, peak * note.gain, length, attack));
        switch (note.voice) {
            case "kick": {
                const body = tone("sine", 140, time, 0.22, envelope(time, 0.9 * note.gain, 0.22));
                body.frequency.exponentialRampToValueAtTime(45, time + 0.12);
                break;
            }
            case "snare":
                hiss(time, 0.18, filtered("bandpass", 1800, envelope(time, 0.45 * note.gain, 0.18)));
                tone("triangle", 190, time, 0.08, envelope(time, 0.2 * note.gain, 0.08));
                break;
            case "hat":
                hiss(time, 0.05, filtered("highpass", 8000, envelope(time, 0.18 * note.gain, 0.05)));
                break;
            case "bass":
                tone("triangle", pitch, time, length, voice("lowpass", 500, 0.45, 0.01));
                break;
            case "chord": {
                const out = voice("lowpass", 1400, 0.05, 0.04);
                tone("sawtooth", pitch, time, length, out, -6);
                tone("sawtooth", pitch, time, length, out, 6);
                break;
            }
            case "lead":
                tone("square", pitch, time, length, voice("lowpass", 2600, 0.07, 0.02));
                break;
        }
    };

    let section: Section = "intro";
    let step = 0;
    let next = 0;
    let ducked = false;

    const level = (): number => (ducked ? DUCKED : LEVEL);
    const fadeTo = (value: number, seconds: number): void => {
        const now = audio.currentTime;
        master.gain.cancelScheduledValues(now);
        master.gain.setValueAtTime(master.gain.value, now);
        master.gain.linearRampToValueAtTime(value, now + seconds);
    };

    const schedule = (): void => {
        if (audio.state !== "running") return;
        // After a stall the missed steps are skipped, not played all at once.
        if (next < audio.currentTime) next = audio.currentTime + 0.05;
        while (next < audio.currentTime + LOOKAHEAD_SECONDS) {
            for (const note of notesAt(section, step)) play(note, next);
            step++;
            next += STEP_SECONDS;
        }
    };
    const timer = window.setInterval(schedule, TICK_MS);
    audio.onstatechange = () => {
        if (audio.state === "running") {
            fadeTo(level(), 0.6);
            schedule();
        }
        onState();
    };

    return {
        resume: () => void audio.resume().catch(() => undefined),
        suspend: () => void audio.suspend().catch(() => undefined),
        running: () => audio.state === "running",
        setSection: (value) => {
            section = value;
        },
        dip: () => {
            if (audio.state !== "running") return;
            fadeTo(level() * 0.4, 0.12);
            master.gain.linearRampToValueAtTime(level(), audio.currentTime + 0.7);
        },
        duck: (on) => {
            ducked = on;
            fadeTo(level(), 0.4);
        },
        close: () => {
            window.clearInterval(timer);
            audio.onstatechange = null;
            void audio.close().catch(() => undefined);
        }
    };
}
