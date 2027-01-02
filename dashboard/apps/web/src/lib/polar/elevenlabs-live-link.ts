/**
 * The browser end of a live voice call on ElevenLabs Agents: a WebSocket to
 * the signed URL the server minted (`/api/polar/voice/live`), so the key never
 * reaches the page. Message shapes follow the Agents WebSocket reference
 * (elevenlabs.io/docs/agents-platform/api-reference/agents-platform/websocket):
 *
 * - out: `conversation_initiation_client_data` first (the call's prompt and
 *   language over the stored agent), then `{ user_audio_chunk }` blocks,
 *   `pong` for each `ping`, and `client_tool_result` for each tool call;
 * - in: `conversation_initiation_metadata` (the audio formats both ways),
 *   `audio`, `user_transcript`, `agent_response`, `agent_response_correction`,
 *   `interruption`, `client_tool_call`, `ping`, `client_error`.
 *
 * Like Gemini Live the page carries the audio itself (`browserAudio`), at the
 * rates the metadata names. Talking over the agent sends `interruption`: the
 * player is emptied, and audio of the cut reply still arriving (an `event_id`
 * up to the interruption's) is dropped, as ElevenLabs' own client does.
 *
 * A reply arrives whole in `agent_response`, so it is held until the turn is
 * over - the next thing heard, a tool call, an interruption, or the end - and
 * only then handed to the thread: a reply said before a tool call belongs to
 * that call, not to an exchange of its own.
 *
 * Client-only.
 */

import { LIVE_INPUT_RATE, resampleChunk } from "@/lib/polar/pcm";
import { ASK_POLAR_TOOL, ELEVENLABS_CALL_SECONDS, type LiveGrant } from "@/lib/polar/live-voice";
import {
    browserAudio,
    frameText,
    record,
    type LiveAudio,
    type LiveSocket
} from "@/lib/polar/gemini-live-link";
import {
    FAILED_OUTPUT,
    type RealtimeChannel,
    type RealtimeError,
    type RealtimeLink,
    type RealtimeSnapshot
} from "@/lib/polar/realtime-link";

export interface ElevenLabsEnv {
    socket(url: string): LiveSocket;
    /** Opens the microphone and the player; throws when the microphone is refused. */
    audio(): Promise<LiveAudio>;
}

function browserEnv(): ElevenLabsEnv {
    return { socket: (url) => new WebSocket(url) as unknown as LiveSocket, audio: browserAudio };
}

/** The sample rate of a `pcm_NNNN` format, or null for any other (`ulaw_8000`). Pure. */
export function pcmRate(format: unknown): number | null {
    const match = typeof format === "string" ? /^pcm_(\d{4,6})$/.exec(format) : null;
    const rate = match ? Number(match[1]) : NaN;
    return Number.isFinite(rate) && rate >= 8_000 && rate <= 48_000 ? rate : null;
}

/** The first message of the socket: the call's own prompt and language. Pure. */
export function initiationMessage(
    grant: Extract<LiveGrant, { provider: "elevenlabs" }>
): Record<string, unknown> {
    return {
        type: "conversation_initiation_client_data",
        conversation_config_override: {
            agent: {
                prompt: { prompt: grant.prompt },
                ...(grant.language ? { language: grant.language } : {})
            }
        }
    };
}

function eventId(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function openElevenLabsLink(
    start: { grant: Extract<LiveGrant, { provider: "elevenlabs" }>; channel: RealtimeChannel },
    env: ElevenLabsEnv = browserEnv()
): RealtimeLink {
    let state: RealtimeSnapshot = {
        phase: "connecting",
        muted: false,
        busy: false,
        caption: null,
        heard: null,
        error: null
    };
    const { channel } = start;
    const listeners = new Set<() => void>();
    const pending = new AbortController();
    let closed = false;
    let audio: LiveAudio | null = null;
    let socket: LiveSocket | null = null;
    let ready = false;
    /** When the call went live, to tell its time limit from a dropped socket. */
    let liveAt = 0;
    let inputRate = LIVE_INPUT_RATE;
    let outputRate = LIVE_INPUT_RATE;
    /** The newest interruption: audio up to it belongs to the reply that was cut. */
    let interruptedAt = -1;
    /** The reply of this turn, held until the turn is over. */
    let saying = "";
    /** The next reply reads a tool's output: it answers a delegated request. */
    let afterTool = false;
    let running: Promise<void> = Promise.resolve();

    const set = (next: Partial<RealtimeSnapshot>) => {
        state = { ...state, ...next };
        for (const listener of listeners) listener();
    };
    const send = (message: unknown) => {
        if (socket?.readyState === 1) socket.send(JSON.stringify(message));
    };
    /** The reply held so far, handed to the thread. */
    const flushSaid = () => {
        const text = saying.trim();
        saying = "";
        if (!text) return;
        channel.onLive?.({ type: "said", text, via: afterTool ? "reading" : "direct" });
        afterTool = false;
    };
    const teardown = () => {
        pending.abort();
        audio?.stop();
        audio = null;
        const open = socket;
        socket = null;
        if (open) {
            open.onclose = null;
            open.onmessage = null;
            open.close();
        }
    };
    const fail = (error: RealtimeError) => {
        if (closed) return;
        flushSaid();
        teardown();
        set({ phase: "failed", busy: false, error });
    };

    const runTool = (call: { id: string; name: string; parameters: unknown }) => {
        running = running.then(async () => {
            if (closed) return;
            if (call.name !== ASK_POLAR_TOOL) {
                send({
                    type: "client_tool_result",
                    tool_call_id: call.id,
                    result: FAILED_OUTPUT,
                    is_error: true
                });
                return;
            }
            set({ busy: true });
            let result: string;
            let failed = false;
            try {
                result = await channel.runTool(
                    {
                        name: call.name,
                        callId: call.id,
                        arguments: JSON.stringify(call.parameters ?? {})
                    },
                    pending.signal
                );
            } catch {
                result = FAILED_OUTPUT;
                failed = true;
            }
            if (closed) return;
            afterTool = true;
            send({ type: "client_tool_result", tool_call_id: call.id, result, is_error: failed });
            set({ busy: false });
        });
    };

    const handleMessage = (message: Record<string, unknown>) => {
        switch (message.type) {
            case "conversation_initiation_metadata": {
                const meta = record(message.conversation_initiation_metadata_event);
                const input = pcmRate(meta?.user_input_audio_format);
                const output = pcmRate(meta?.agent_output_audio_format);
                // Only PCM is carried here; an agent set to mu-law cannot be played.
                if (!input || !output) return fail("failed");
                inputRate = input;
                outputRate = output;
                ready = true;
                liveAt = Date.now();
                set({ phase: "live" });
                return;
            }
            case "ping": {
                const id = eventId(record(message.ping_event)?.event_id);
                if (id !== null) send({ type: "pong", event_id: id });
                return;
            }
            case "audio": {
                const event = record(message.audio_event);
                const id = eventId(event?.event_id);
                if (
                    typeof event?.audio_base_64 !== "string" ||
                    (id !== null && id <= interruptedAt)
                )
                    return;
                audio?.play(event.audio_base_64, outputRate);
                return;
            }
            case "interruption": {
                const id = eventId(record(message.interruption_event)?.event_id);
                if (id !== null) interruptedAt = Math.max(interruptedAt, id);
                audio?.clear();
                flushSaid();
                return;
            }
            case "user_transcript": {
                const text = record(message.user_transcription_event)?.user_transcript;
                if (typeof text !== "string" || !text.trim()) return;
                // The reply before it is over: it is saved first, with what it answered.
                flushSaid();
                set({ heard: text.trim() });
                channel.onLive?.({ type: "heard", text: text.trim() });
                return;
            }
            case "agent_response": {
                const text = record(message.agent_response_event)?.agent_response;
                if (typeof text !== "string" || !text.trim()) return;
                saying = saying ? `${saying} ${text.trim()}` : text.trim();
                set({ caption: text.trim() });
                return;
            }
            case "agent_response_correction": {
                // Talked over: what was actually said, in place of the whole reply.
                const event = record(message.agent_response_correction_event);
                const original = event?.original_agent_response;
                const corrected = event?.corrected_agent_response;
                if (typeof original !== "string" || typeof corrected !== "string") return;
                if (saying.includes(original.trim()))
                    saying = saying.replace(original.trim(), corrected.trim()).trim();
                if (state.caption === original.trim()) set({ caption: corrected.trim() || null });
                return;
            }
            case "client_tool_call": {
                const event = record(message.client_tool_call);
                if (typeof event?.tool_call_id !== "string" || typeof event.tool_name !== "string")
                    return;
                const said = saying.trim();
                saying = "";
                afterTool = false;
                channel.onLive?.({ type: "said", text: said, via: "call" });
                runTool({
                    id: event.tool_call_id,
                    name: event.tool_name,
                    parameters: event.parameters
                });
                return;
            }
            case "client_error":
                return fail("failed");
            case "queue_status":
                if (record(message.queue_status_event)?.status === "timed_out") fail("failed");
                return;
            default:
                return;
        }
    };

    const connectSocket = () => {
        const next = env.socket(start.grant.signedUrl);
        socket = next;
        next.onopen = () => {
            if (socket === next) next.send(JSON.stringify(initiationMessage(start.grant)));
        };
        next.onmessage = (event) => {
            void frameText(event.data).then((text) => {
                if (!text || socket !== next || closed) return;
                let message: Record<string, unknown> | null;
                try {
                    message = record(JSON.parse(text));
                } catch {
                    return;
                }
                if (message) handleMessage(message);
            });
        };
        next.onerror = () => undefined;
        next.onclose = () => {
            if (closed || socket !== next) return;
            socket = null;
            // ElevenLabs closes a call that reached the agent's limit; a few
            // seconds early still counts, a drop before then is a failure.
            const ran = ready ? Date.now() - liveAt : 0;
            fail(ran >= (ELEVENLABS_CALL_SECONDS - 30) * 1000 ? "time_limit" : "failed");
        };
    };

    const connect = async () => {
        try {
            audio = await env.audio();
        } catch {
            return fail("mic_denied");
        }
        if (closed) return teardown();
        audio.setMuted(state.muted);
        audio.onChunk((data) => {
            if (ready && !state.muted)
                send({ user_audio_chunk: resampleChunk(data, LIVE_INPUT_RATE, inputRate) });
        });
        connectSocket();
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
            audio?.setMuted(muted);
            set({ muted });
        },
        level: () => (state.muted ? 0 : (audio?.level() ?? 0)),
        outputLevel: () => audio?.outputLevel?.() ?? 0,
        close: () => {
            if (closed) return;
            flushSaid();
            closed = true;
            teardown();
            set({ phase: "closed", busy: false });
            listeners.clear();
        }
    };
}
