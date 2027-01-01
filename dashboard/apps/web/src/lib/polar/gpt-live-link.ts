/**
 * The browser end of a GPT-Live call: WebRTC, opened by posting the offer to
 * `/api/polar/voice/live`, which exchanges it with OpenAI on the person's key
 * (developers.openai.com/api/docs/guides/voice-webrtc?api=live). Events travel
 * on the `oai-events` data channel.
 *
 * Delegation is the client's: `session.delegation.created` carries no task, so
 * the request is what the person has said since the last one. It runs through
 * the same `ask_polar` turn every call uses, and the answer goes back as
 * `session.commentary.append`, which the model speaks in its own words
 * (developers.openai.com/api/docs/guides/live-delegation).
 *
 * A model that sees takes a video track: the offer carries an empty video
 * sender, and sharing swaps a track into it.
 *
 * Client-only.
 */

import { voiceModel } from "@/lib/polar/voice-models";
import { ASK_POLAR_TOOL } from "@/lib/polar/live-voice";
import type { LiveCallPicks } from "@/lib/polar/live-link";
import { measureVoice, type VoiceLevel } from "@/app/(app)/chat/voice-level";
import {
    FAILED_OUTPUT,
    mintError,
    type CallUsage,
    type RealtimeChannel,
    type RealtimeError,
    type RealtimeLink,
    type RealtimeSnapshot,
    type SightSource
} from "@/lib/polar/realtime-link";

/** How long a transcript may trail behind the delegation it led to. */
const TRAILING_MS = 400;
/** How long the model may be quiet before its reply counts as finished. */
const QUIET_MS = 1500;
/** A commentary append takes 500 tokens: about this many characters. */
export const COMMENTARY_MAX = 1800;

export interface GptLiveEnv {
    fetch: typeof fetch;
    microphone: () => Promise<MediaStream>;
    peer: () => RTCPeerConnection;
    audio: () => HTMLAudioElement | null;
    meter: (track: MediaStreamTrack) => VoiceLevel | null;
}

function browserEnv(): GptLiveEnv {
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

/** What `ask_polar` answered, as words for the model to say. Pure. */
export function commentaryOf(output: string): string {
    let text = output;
    try {
        const parsed = JSON.parse(output) as { answer?: string; waiting?: string; error?: string };
        text = parsed.answer ?? parsed.waiting ?? parsed.error ?? output;
    } catch {
        // Not JSON: said as it is.
    }
    return text.slice(0, COMMENTARY_MAX);
}

export function openGptLiveLink(
    start: { picks: LiveCallPicks; channel: RealtimeChannel },
    env: GptLiveEnv = browserEnv()
): RealtimeLink {
    const { channel: chat, picks } = start;
    const sees = voiceModel(picks.model)?.sight === "video";
    let state: RealtimeSnapshot = {
        phase: "connecting",
        muted: false,
        busy: false,
        caption: null,
        heard: null,
        error: null
    };
    const listeners = new Set<() => void>();
    const pending = new AbortController();
    let closed = false;
    let microphone: MediaStream | null = null;
    let peer: RTCPeerConnection | null = null;
    let events: RTCDataChannel | null = null;
    let video: RTCRtpSender | null = null;
    let audio: HTMLAudioElement | null = null;
    let micLevel: VoiceLevel | null = null;
    let voiceLevel: VoiceLevel | null = null;
    let sight: SightSource | null = null;
    let sent = 0;
    /** What you are saying, and what you said since the last delegation. */
    let hearing = "";
    let asked = "";
    let saying = "";
    let afterTool = false;
    let quiet: ReturnType<typeof setTimeout> | null = null;
    let running: Promise<void> = Promise.resolve();

    const set = (next: Partial<RealtimeSnapshot>) => {
        state = { ...state, ...next };
        for (const listener of listeners) listener();
    };
    const send = (event: Record<string, unknown>) => {
        if (events?.readyState !== "open") return;
        sent += 1;
        events.send(JSON.stringify({ ...event, event_id: `polar_${sent}` }));
    };
    const teardown = () => {
        pending.abort();
        if (quiet) clearTimeout(quiet);
        micLevel?.stop();
        voiceLevel?.stop();
        for (const track of microphone?.getTracks() ?? []) track.stop();
        if (events) events.onclose = null;
        events?.close();
        peer?.close();
        if (audio) audio.srcObject = null;
        microphone = null;
        peer = null;
        events = null;
        video = null;
    };
    const fail = (error: RealtimeError) => {
        if (closed) return;
        teardown();
        set({ phase: "failed", busy: false, error });
    };

    const flushHeard = () => {
        const text = hearing.trim();
        hearing = "";
        if (text) chat.onLive?.({ type: "heard", text });
    };
    const endReply = () => {
        if (quiet) clearTimeout(quiet);
        quiet = null;
        if (!saying.trim()) return;
        chat.onLive?.({ type: "said", text: saying.trim(), via: afterTool ? "reading" : "direct" });
        saying = "";
        afterTool = false;
    };

    const delegate = (id: string) => {
        running = running.then(async () => {
            await new Promise((resolve) => setTimeout(resolve, TRAILING_MS));
            if (closed) return;
            const request = asked.trim();
            asked = "";
            flushHeard();
            chat.onLive?.({ type: "said", text: saying.trim(), via: "call" });
            saying = "";
            set({ busy: true });
            let output: string;
            try {
                output = await chat.runTool(
                    { name: ASK_POLAR_TOOL, callId: id, arguments: JSON.stringify({ request }) },
                    pending.signal
                );
            } catch {
                output = FAILED_OUTPUT;
            }
            if (closed) return;
            afterTool = true;
            send({
                type: "session.commentary.append",
                delegation_id: id,
                content: commentaryOf(output)
            });
            set({ busy: false });
        });
    };

    const report = (source: SightSource | null) => {
        send({
            type: "session.thinking.append",
            delegation_id: null,
            content: source
                ? `The person is now sharing their ${source.kind}.`
                : "The person stopped sharing video."
        });
    };
    const look = (source: SightSource | null) => {
        const had = sight;
        sight = source;
        if (!video) return;
        void video.replaceTrack(source?.track ?? null).catch(() => undefined);
        if (source || had) report(source);
    };

    const handle = (data: unknown) => {
        if (typeof data !== "string") return;
        let event: Record<string, unknown>;
        try {
            event = JSON.parse(data) as Record<string, unknown>;
        } catch {
            return;
        }
        if (!event || typeof event !== "object") return;
        const delta = typeof event.delta === "string" ? event.delta : "";
        switch (event.type) {
            case "session.started":
                set({ phase: "live" });
                if (sight) look(sight);
                return;
            case "session.resumed":
                if (sight) report(sight);
                return;
            case "session.input_transcript.delta":
                // Talking over a reply ends it: there is no end-of-turn event.
                endReply();
                if (!hearing) sight?.renew?.();
                hearing += delta;
                asked = `${asked}${delta}`.slice(-4000);
                set({ heard: hearing.trim() || state.heard });
                return;
            case "session.output_transcript.delta":
                flushHeard();
                saying += delta;
                set({ caption: saying.trim() });
                if (quiet) clearTimeout(quiet);
                quiet = setTimeout(endReply, QUIET_MS);
                return;
            case "session.delegation.created": {
                const delegation = event.delegation as
                    { id?: unknown; target?: unknown } | undefined;
                if (typeof delegation?.id === "string" && delegation.target === "client")
                    delegate(delegation.id);
                return;
            }
            case "session.usage.updated":
            case "session.closed": {
                const seconds =
                    Number((event.usage as { seconds?: unknown } | undefined)?.seconds) || 0;
                const usage: CallUsage = { seconds, inputTokens: 0, outputTokens: 0 };
                if (seconds) chat.onUsage?.(usage);
                if (event.type === "session.closed")
                    fail(event.reason === "expired" ? "time_limit" : "failed");
                return;
            }
        }
    };

    const connect = async () => {
        try {
            microphone = await env.microphone();
        } catch {
            return fail("mic_denied");
        }
        if (closed) return teardown();
        const track = microphone.getAudioTracks()[0];
        if (!track) return fail("mic_denied");
        track.enabled = !state.muted;
        micLevel = env.meter(track);
        peer = env.peer();
        audio = env.audio();
        peer.ontrack = (event) => {
            if (event.track.kind !== "audio") return;
            if (audio) audio.srcObject = event.streams[0] ?? null;
            voiceLevel?.stop();
            voiceLevel = env.meter(event.track);
        };
        peer.onconnectionstatechange = () => {
            if (peer?.connectionState === "failed") fail("failed");
        };
        peer.addTrack(track, microphone);
        // Negotiated up front: the video offer cannot be added to a session later.
        if (sees) video = peer.addTransceiver("video", { direction: "sendonly" }).sender;
        events = peer.createDataChannel("oai-events");
        events.onmessage = (event) => handle(event.data);
        events.onclose = () => fail("failed");
        const offer = await peer.createOffer();
        await peer.setLocalDescription(offer);
        const response = await env.fetch(chat.mint.url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...(chat.mint.body as object), ...picks, sdp: offer.sdp ?? "" }),
            signal: pending.signal
        });
        const answer = (await response.json().catch(() => ({}))) as {
            sdp?: unknown;
            error?: unknown;
        };
        if (!response.ok) return fail(mintError(answer.error));
        if (typeof answer.sdp !== "string") return fail("failed");
        if (closed || !peer) return;
        await peer.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    };

    void connect().catch(() => fail("failed"));

    return {
        snapshot: () => state,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        bind: () => undefined,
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
        see: look,
        close: () => {
            if (closed) return;
            closed = true;
            // Ends the session, so it stops being billed, before the line goes.
            send({ type: "session.close" });
            teardown();
            set({ phase: "closed", busy: false });
            listeners.clear();
        }
    };
}
