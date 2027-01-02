/**
 * The browser end of a realtime voice call on a Code session: a WebRTC
 * connection to OpenAI's realtime model, opened with a one-minute secret the
 * server mints (`/api/polar/voice/realtime`) so the key never reaches the
 * page, as developers.openai.com/api/docs/guides/realtime-webrtc describes:
 * the microphone as a track, the model's voice as the remote one, and its
 * events on the `oai-events` data channel.
 *
 * The model's tool calls arrive in `response.done`; each is run by
 * `/api/polar/voice/realtime/tool` with the delegator's tools, its output sent
 * back as a `function_call_output` item, and the model asked to go on.
 *
 * The link is an object, not a component, so Polar Code can keep it above the
 * session view: showing another session rebinds it, and the call goes on.
 *
 * Client-only.
 */

import { measureVoice, type VoiceLevel } from "@/app/(app)/chat/voice-level";
import type { LiveEvent } from "@/lib/polar/live-voice";
import {
    VOICE_TAIL_LINE_MAX,
    VOICE_TAIL_MOST,
    type RealtimeGrant,
    type RealtimeToolAnswer
} from "@/lib/polar/voice-call";

export const REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls";

export type RealtimePhase = "connecting" | "live" | "failed" | "closed";
/** `time_limit`: the provider ended a call that ran as long as it may. */
export type RealtimeError =
    | "no_key"
    | "mic_denied"
    | "failed"
    | "rate_limited"
    | "time_limit"
    | "key_refused"
    | "no_credit"
    | "rule_blocked"
    /** A company spending limit is reached (`company/limits.ts`). */
    | "spend_limit";

/** A camera or a shared screen a call can look at. */
export interface SightSource {
    readonly kind: "camera" | "screen";
    readonly track: MediaStreamTrack;
    /** A picture taken now, for a source that shows nothing until asked. */
    readonly fresh?: () => Promise<string | null>;
    /** Takes a picture and leaves it for a link that reads frames or the track. */
    readonly renew?: () => void;
    /** The picture on it now as a JPEG data URL, or null before the first. */
    readonly frame: () => string | null;
}

/** What a connection has used so far, as its provider counts it. */
export interface CallUsage {
    seconds: number;
    inputTokens: number;
    outputTokens: number;
}

export interface RealtimeSnapshot {
    readonly phase: RealtimePhase;
    readonly muted: boolean;
    /** A tool call is running. */
    readonly busy: boolean;
    /** What the model said last, growing while it speaks. */
    readonly caption: string | null;
    /** What the person said last, as transcribed (a live chat call only). */
    readonly heard: string | null;
    readonly error: RealtimeError | null;
}

/** The session view the call is on now. */
export interface RealtimeBinding {
    readonly sessionId: string;
    /** A tool showed another session. */
    readonly onOpen: (sessionId: string) => void;
}

export interface RealtimeLink {
    snapshot(): RealtimeSnapshot;
    subscribe(listener: () => void): () => void;
    bind(binding: RealtimeBinding): void;
    setMuted(muted: boolean): void;
    /** 0 to 1: the model's voice while it speaks, else the microphone. */
    level(): number;
    /** 0 to 1: the model's voice alone, 0 while it is quiet. */
    outputLevel?(): number;
    /** What the model is shown from now on, or nothing. */
    see?(source: SightSource | null): void;
    /** Sends a picture now, where pictures otherwise go with what is said. */
    show?(): void;
    /** Words the model is given about the screen, without asking it to answer. */
    tell?(text: string): void;
    close(): void;
}

/** What the link reaches the outside world through; a test hands fakes. */
export interface RealtimeEnv {
    fetch: typeof fetch;
    microphone: () => Promise<MediaStream>;
    peer: () => RTCPeerConnection;
    audio: () => HTMLAudioElement | null;
    meter: (track: MediaStreamTrack) => VoiceLevel | null;
}

function browserEnv(): RealtimeEnv {
    return {
        fetch: (...args) => fetch(...args),
        microphone: async () => {
            const { micConstraints } = await import("@/app/(app)/chat/mic-cleanup");
            return navigator.mediaDevices.getUserMedia({
                audio: { ...micConstraints(), echoCancellation: true }
            });
        },
        peer: () => new RTCPeerConnection(),
        audio: () => {
            const element = document.createElement("audio");
            element.autoplay = true;
            return element;
        },
        meter: measureVoice
    };
}

/** A function call the model asked for, from a `response.done` event. */
export interface RealtimeCall {
    readonly name: string;
    readonly callId: string;
    readonly arguments: string;
}

function record(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

/** The function calls of a `response.done` event, in order; anything malformed skipped. */
export function functionCalls(event: unknown): RealtimeCall[] {
    const output = record(record(event)?.response)?.output;
    if (!Array.isArray(output)) return [];
    const calls: RealtimeCall[] = [];
    for (const item of output) {
        const entry = record(item);
        if (entry?.type !== "function_call") continue;
        const { name, call_id, arguments: args } = entry;
        if (typeof name !== "string" || typeof call_id !== "string") continue;
        calls.push({ name, callId: call_id, arguments: typeof args === "string" ? args : "" });
    }
    return calls;
}

/** The error a refused mint answers with, as the call shows it. */
export function mintError(error: unknown): RealtimeError {
    const known: RealtimeError[] = [
        "no_key",
        "rate_limited",
        "key_refused",
        "no_credit",
        "rule_blocked",
        "spend_limit"
    ];
    return known.find((code) => code === error) ?? "failed";
}

export const FAILED_OUTPUT = JSON.stringify({
    error: "Tool request failed. Do not claim it succeeded."
});

/** How a call other than a Code session's opens and runs its tools. */
export interface RealtimeChannel {
    /** The route that mints the secret, and what it is sent. */
    readonly mint: { readonly url: string; readonly body: unknown };
    /** A secret minted already (`openLiveLink`): the mint route is not called again. */
    readonly grant?: RealtimeGrant;
    /** Runs one tool call; the output goes back to the model. */
    readonly runTool: (call: RealtimeCall, signal: AbortSignal) => Promise<string>;
    /** What was heard and said, for the thread. */
    readonly onLive?: (event: LiveEvent) => void;
    /** Running totals of this connection. */
    readonly onUsage?: (usage: CallUsage) => void;
}

export function openRealtimeLink(
    start: { binding: RealtimeBinding; lang: string | null; channel?: RealtimeChannel },
    env: RealtimeEnv = browserEnv()
): RealtimeLink {
    let state: RealtimeSnapshot = {
        phase: "connecting",
        muted: false,
        busy: false,
        caption: null,
        heard: null,
        error: null
    };
    const channelOf = start.channel ?? null;
    /** What the reply under way has said so far. */
    let saying = "";
    /** The next reply reads tool output: it answers a delegated request. */
    let afterTool = false;
    let sight: SightSource | null = null;
    const used: CallUsage = { seconds: 0, inputTokens: 0, outputTokens: 0 };
    let binding = start.binding;
    const listeners = new Set<() => void>();
    const tail: string[] = [];
    let explained: Record<string, number> = {};
    let closed = false;
    let microphone: MediaStream | null = null;
    let peer: RTCPeerConnection | null = null;
    let channel: RTCDataChannel | null = null;
    let audio: HTMLAudioElement | null = null;
    let micLevel: VoiceLevel | null = null;
    let voiceLevel: VoiceLevel | null = null;
    const pending = new AbortController();
    /** Tool calls run one batch after another, in the order they came. */
    let running: Promise<void> = Promise.resolve();

    const set = (next: Partial<RealtimeSnapshot>) => {
        state = { ...state, ...next };
        for (const listener of listeners) listener();
    };
    const teardown = () => {
        pending.abort();
        micLevel?.stop();
        voiceLevel?.stop();
        for (const track of microphone?.getTracks() ?? []) track.stop();
        if (channel) channel.onclose = null;
        channel?.close();
        peer?.close();
        if (audio) audio.srcObject = null;
        microphone = null;
        peer = null;
        channel = null;
    };
    const fail = (error: RealtimeError) => {
        if (closed) return;
        teardown();
        set({ phase: "failed", busy: false, error });
    };
    const remember = (line: string) => {
        tail.push(line.slice(0, VOICE_TAIL_LINE_MAX));
        tail.splice(0, Math.max(0, tail.length - VOICE_TAIL_MOST));
    };
    const send = (event: unknown) => {
        if (channel?.readyState === "open") channel.send(JSON.stringify(event));
    };

    const runTool = async (call: RealtimeCall): Promise<string> => {
        if (channelOf) {
            try {
                return await channelOf.runTool(call, pending.signal);
            } catch {
                return FAILED_OUTPUT;
            }
        }
        try {
            const response = await env.fetch("/api/polar/voice/realtime/tool", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    sessionId: binding.sessionId,
                    name: call.name,
                    arguments: call.arguments,
                    tail,
                    explained
                }),
                signal: pending.signal
            });
            if (!response.ok) return FAILED_OUTPUT;
            const answer = (await response.json()) as RealtimeToolAnswer;
            explained = answer.explained;
            if (answer.open && answer.open !== binding.sessionId) {
                // Later calls default to the session now on screen.
                const onOpen = binding.onOpen;
                binding = { ...binding, sessionId: answer.open };
                onOpen(answer.open);
            }
            return answer.output;
        } catch {
            return FAILED_OUTPUT;
        }
    };

    const respond = (calls: RealtimeCall[]) => {
        running = running.then(async () => {
            if (closed) return;
            set({ busy: true });
            for (const call of calls) {
                const output = await runTool(call);
                if (closed) return;
                send({
                    type: "conversation.item.create",
                    item: { type: "function_call_output", call_id: call.callId, output }
                });
            }
            afterTool = true;
            send({ type: "response.create" });
            set({ busy: false });
        });
    };

    /** What the camera or screen shows now, as part of the conversation. */
    const showSight = () => {
        const show = (picture: string | null | undefined) => {
            if (!picture || closed) return;
            send({
                type: "conversation.item.create",
                item: { type: "message", role: "user", content: [{ type: "input_image", image_url: picture }] }
            });
        };
        if (sight?.fresh) void sight.fresh().then(show, () => undefined);
        else show(sight?.frame());
    };

    const heard = (data: unknown) => {
        if (typeof data !== "string") return;
        let event: Record<string, unknown> | null;
        try {
            event = record(JSON.parse(data));
        } catch {
            return;
        }
        if (!event) return;
        if (event.type === "input_audio_buffer.speech_started") {
            // What the camera or screen shows goes in with each thing said,
            // ahead of the reply the end of the turn asks for.
            showSight();
        } else if (event.type === "response.output_audio_transcript.delta") {
            if (typeof event.delta === "string" && event.delta) {
                saying += event.delta;
                set({ caption: saying.trim() });
            }
        } else if (event.type === "response.output_audio_transcript.done") {
            const said = typeof event.transcript === "string" ? event.transcript.trim() : "";
            if (said) {
                remember(`assistant: ${said}`);
                saying = said;
                set({ caption: said });
            }
        } else if (event.type === "conversation.item.input_audio_transcription.completed") {
            const heardText = typeof event.transcript === "string" ? event.transcript.trim() : "";
            if (heardText) {
                remember(`user: ${heardText}`);
                set({ heard: heardText });
                channelOf?.onLive?.({ type: "heard", text: heardText });
            }
        } else if (event.type === "response.done") {
            const usage = record(record(event.response)?.usage);
            if (usage) {
                used.inputTokens += Number(usage.input_tokens) || 0;
                used.outputTokens += Number(usage.output_tokens) || 0;
                channelOf?.onUsage?.({ ...used });
            }
            const calls = functionCalls(event);
            const via = calls.length > 0 ? "call" : afterTool ? "reading" : "direct";
            if (calls.length === 0) afterTool = false;
            channelOf?.onLive?.({ type: "said", text: saying.trim(), via });
            saying = "";
            if (calls.length > 0) respond(calls);
        }
    };

    const mint = async (): Promise<RealtimeGrant | null> => {
        if (channelOf?.grant) return channelOf.grant;
        const opened = await env.fetch(channelOf?.mint.url ?? "/api/polar/voice/realtime", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
                channelOf ? channelOf.mint.body : { sessionId: binding.sessionId, lang: start.lang }
            ),
            signal: pending.signal
        });
        if (!opened.ok) {
            const { error } = (await opened.json().catch(() => ({}))) as { error?: string };
            fail(mintError(error));
            return null;
        }
        return (await opened.json()) as RealtimeGrant;
    };

    const connect = async () => {
        const grant = await mint();
        if (!grant || closed) return;
        try {
            microphone = await env.microphone();
        } catch {
            return fail("mic_denied");
        }
        // Ended while the browser asked: the microphone it opened is let go.
        if (closed) return teardown();
        const track = microphone.getAudioTracks()[0];
        if (!track) return fail("mic_denied");
        track.enabled = !state.muted;
        micLevel = env.meter(track);

        peer = env.peer();
        audio = env.audio();
        peer.ontrack = (event) => {
            if (audio) audio.srcObject = event.streams[0] ?? null;
            voiceLevel?.stop();
            voiceLevel = env.meter(event.track);
        };
        peer.onconnectionstatechange = () => {
            if (peer?.connectionState === "failed") fail("failed");
        };
        peer.addTrack(track, microphone);
        channel = peer.createDataChannel("oai-events");
        channel.onopen = () => {
            if (!closed) set({ phase: "live" });
        };
        channel.onmessage = (event) => heard(event.data);
        // OpenAI ends a session it will not carry on (its time limit, an
        // error) by closing the channel; the call would otherwise stay live
        // and deaf until the connection itself times out.
        channel.onclose = () => fail("failed");
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        const answer = await env.fetch(REALTIME_CALLS_URL, {
            method: "POST",
            headers: { Authorization: `Bearer ${grant.value}`, "Content-Type": "application/sdp" },
            body: offer.sdp ?? "",
            signal: pending.signal
        });
        if (!answer.ok) return fail("failed");
        const sdp = await answer.text();
        if (closed || !peer) return;
        await peer.setRemoteDescription({ type: "answer", sdp });
    };

    void connect().catch(() => fail("failed"));

    return {
        snapshot: () => state,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        bind: (next) => {
            binding = next;
        },
        setMuted: (muted) => {
            for (const track of microphone?.getAudioTracks() ?? []) track.enabled = !muted;
            set({ muted });
        },
        level: () => {
            const voice = voiceLevel?.read() ?? 0;
            const mic = state.muted ? 0 : (micLevel?.read() ?? 0);
            return Math.min(1, Math.max(voice, mic) / 100);
        },
        outputLevel: () => Math.min(1, (voiceLevel?.read() ?? 0) / 100),
        show: showSight,
        tell: (text) =>
            send({ type: "conversation.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text }] } }),
        see: (source) => {
            sight = source;
        },
        close: () => {
            if (closed) return;
            closed = true;
            teardown();
            set({ phase: "closed", busy: false });
            listeners.clear();
        }
    };
}
