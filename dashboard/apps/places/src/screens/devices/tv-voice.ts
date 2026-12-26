/**
 * Talking to a TV through the phone: the microphone, brought down to what the
 * TV's voice search takes (16-bit PCM, 8 kHz, mono), sent in pieces of about
 * half a second while somebody speaks.
 *
 * The resampling is done here rather than by asking the AudioContext for 8 kHz:
 * Firefox refuses to connect a microphone to a context at another rate.
 */

import * as kinds from "../../lib/device-kinds";

/** A piece the TV takes whole: 8 KiB is the smallest some accept unpadded. */
export const VOICE_PIECE_BYTES = 8 * 1024;
/** Nobody holds the button this long on purpose. */
export const VOICE_MAX_MS = 15_000;

/** `input` at `fromRate`, averaged down to `toRate`. Each output sample is the
 *  mean of the input it covers, which is the low-pass a voice needs. */
export function downsample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
    if (fromRate === toRate) return input.slice();
    const ratio = fromRate / toRate;
    const out = new Float32Array(Math.floor(input.length / ratio));
    for (let i = 0; i < out.length; i++) {
        const start = Math.floor(i * ratio);
        const end = Math.min(input.length, Math.floor((i + 1) * ratio));
        let sum = 0;
        for (let j = start; j < end; j++) sum += input[j]!;
        out[i] = end > start ? sum / (end - start) : 0;
    }
    return out;
}

/** Samples in -1..1 as little-endian 16-bit PCM. */
export function toPcm16(samples: Float32Array): Uint8Array {
    const bytes = new Uint8Array(samples.length * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < samples.length; i++) {
        const clamped = Math.max(-1, Math.min(1, samples[i]!));
        view.setInt16(i * 2, Math.round(clamped * 0x7fff), true);
    }
    return bytes;
}

export function toBase64(bytes: Uint8Array): string {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

/** Why the phone cannot listen here, or null when it can. */
export function microphoneIssue(): "insecure" | "unsupported" | null {
    if (typeof window === "undefined") return "unsupported";
    if (!window.isSecureContext) return "insecure";
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined")
        return "unsupported";
    return null;
}

/** Sends a voice step; false when it did not land. */
export type VoiceSend = (command: kinds.DeviceCommand) => Promise<boolean>;

export interface VoiceCapture {
    /** Stops listening and lets the TV answer. */
    stop(): Promise<void>;
}

/**
 * Opens the TV's voice search and the microphone together, so the first words
 * are not lost while the TV answers; what was heard meanwhile is sent once it
 * has. Rejects with "denied" when the microphone was refused, "tv" when the TV
 * did not start listening.
 */
export async function startVoice(send: VoiceSend, onEnd: () => void): Promise<VoiceCapture> {
    const opened = send({ action: "press", voice: "start" });
    let stream: MediaStream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({
            audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true }
        });
    } catch {
        void opened.then((ok) => ok && send({ action: "press", voice: "end" }));
        throw new Error("denied");
    }
    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    // Deprecated but everywhere, and it needs no module file a worklet would.
    const tap = context.createScriptProcessor(4096, 1, 1);
    let pending = new Uint8Array(0);
    let started = false;
    let over = false;
    // One at a time and in order: the TV hears them as one stream.
    let chain: Promise<unknown> = opened.then((ok) => {
        started = ok;
        if (!ok) void finish(false);
    });
    const flush = (all: boolean) => {
        while (pending.length >= VOICE_PIECE_BYTES || (all && pending.length > 0)) {
            const piece = pending.subarray(0, VOICE_PIECE_BYTES);
            pending = pending.subarray(piece.length);
            const audio = toBase64(piece);
            chain = chain.then(() => (started ? send({ action: "press", audio }) : false));
        }
    };
    tap.onaudioprocess = (event) => {
        if (over) return;
        const heard = toPcm16(
            downsample(event.inputBuffer.getChannelData(0), context.sampleRate, kinds.TV_AUDIO_RATE)
        );
        const joined = new Uint8Array(pending.length + heard.length);
        joined.set(pending);
        joined.set(heard, pending.length);
        pending = joined;
        flush(false);
    };
    source.connect(tap);
    // A processor that goes nowhere is never run.
    tap.connect(context.destination);
    const limit = setTimeout(() => void finish(true), VOICE_MAX_MS);

    async function finish(answer: boolean): Promise<void> {
        if (over) return;
        over = true;
        clearTimeout(limit);
        tap.onaudioprocess = null;
        source.disconnect();
        tap.disconnect();
        for (const track of stream.getTracks()) track.stop();
        void context.close().catch(() => undefined);
        if (answer) flush(true);
        chain = chain.then(() => (started ? send({ action: "press", voice: "end" }) : false));
        await chain.catch(() => undefined);
        onEnd();
    }

    if (!(await opened)) {
        await finish(false);
        throw new Error("tv");
    }
    return { stop: () => finish(true) };
}
