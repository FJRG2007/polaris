/**
 * ElevenLabs as the third live voice provider: the session setup on the
 * person's key (the `ask_polar` client tool made first and passed by id, the
 * agent found again or made, a signed URL, the key never returned), reading
 * the route's grant, and the socket link's event mapping - initiation with the
 * call's overrides, pong, audio at the metadata's rate, interruption, the
 * transcripts into the thread's ledger, and `ask_polar` answered as a
 * `client_tool_result`.
 */

import { readGrant } from "@/lib/polar/live-link";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ELEVENLABS_CALL_SECONDS, liveVoiceProvider } from "@/lib/polar/live-voice";
import type { LiveAudio, LiveSocket } from "@/lib/polar/gemini-live-link";
import { initiationMessage, openElevenLabsLink, pcmRate } from "@/lib/polar/elevenlabs-live-link";
import { ASK_POLAR_TOOL, EMPTY_LEDGER, ledgerStep, type LiveEvent, type LiveGrant } from "@/lib/polar/live-voice";
import { agentLanguage, ELEVENLABS_AGENT_NAME, ELEVENLABS_API, forgetElevenLabsAgents, mintElevenLabsCall } from "@/lib/polar/elevenlabs-live";

const SIGNED = "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent_fixture&conversation_signature=sig_fixture";

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** A fake ElevenLabs API: `agents` and `tools` are what the account already holds. */
function api(world: { agents?: Array<{ agent_id: string; name: string }>; tools?: Array<{ id: string; name: string }>; signed?: number[] }) {
    const sent: Sent[] = [];
    const signedStatuses = [...(world.signed ?? [])];
    const fetcher = (async (url: string, init: RequestInit) => {
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        sent.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body });
        const path = url.slice(ELEVENLABS_API.length);
        const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
        if (path.startsWith("/v1/convai/agents?")) return json({ agents: world.agents ?? [], has_more: false });
        if (path.startsWith("/v1/convai/tools?")) {
            return json({ tools: (world.tools ?? []).map((tool) => ({ id: tool.id, tool_config: { type: "client", name: tool.name } })), has_more: false });
        }
        if (path === "/v1/convai/tools") return json({ id: "tool_new" });
        if (path === "/v1/convai/agents/create") return json({ agent_id: "agent_new" });
        if (path.startsWith("/v1/convai/conversation/get-signed-url?")) {
            const status = signedStatuses.shift() ?? 200;
            return status === 200 ? json({ signed_url: SIGNED }) : json({ detail: "x" }, status);
        }
        return json({}, 404);
    }) as unknown as typeof fetch;
    return { fetcher, sent };
}

describe("mintElevenLabsCall", () => {
    beforeEach(() => forgetElevenLabsAgents());
    const NOW = Date.parse("2026-11-29T12:00:00Z");

    it("makes the ask_polar tool first and the agent with it by id, then signs a call", async () => {
        const { fetcher, sent } = api({});
        const grant = await mintElevenLabsCall({ apiKey: "xi-fixture", lang: "es-ES", fetch: fetcher, now: () => NOW });
        expect(grant).toEqual({
            provider: "elevenlabs",
            signedUrl: SIGNED,
            prompt: expect.stringContaining("es-ES"),
            language: "es",
            expiresAt: Math.floor(NOW / 1000) + 15 * 60
        });
        expect(JSON.stringify(grant)).not.toContain("xi-fixture");
        const paths = sent.map((entry) => `${entry.method} ${entry.url.slice(ELEVENLABS_API.length).split("?")[0]}`);
        expect(paths).toEqual([
            "GET /v1/convai/agents",
            "GET /v1/convai/tools",
            "POST /v1/convai/tools",
            "POST /v1/convai/agents/create",
            "GET /v1/convai/conversation/get-signed-url"
        ]);
        for (const entry of sent) expect(entry.headers["xi-api-key"]).toBe("xi-fixture");
        const tool = sent[2]!.body as { tool_config: Record<string, unknown> };
        expect(tool.tool_config).toMatchObject({ type: "client", name: ASK_POLAR_TOOL, expects_response: true });
        expect((tool.tool_config.parameters as { required: string[] }).required).toEqual(["request"]);
        const agent = sent[3]!.body as Record<string, any>;
        expect(agent.name).toBe(ELEVENLABS_AGENT_NAME);
        expect(agent.conversation_config.agent.prompt.tool_ids).toEqual(["tool_new"]);
        expect(agent.conversation_config.agent.prompt.tools).toBeUndefined();
        // ElevenLabs ends a call at 600 s unless the agent says otherwise
        // (60-7200 accepted, elevenlabs.io/docs/eleven-agents/customization/conversation-flow).
        expect(agent.conversation_config.conversation.max_duration_seconds).toBe(ELEVENLABS_CALL_SECONDS);
        expect(ELEVENLABS_CALL_SECONDS).toBeGreaterThan(600);
        expect(ELEVENLABS_CALL_SECONDS).toBeLessThanOrEqual(7200);
        expect(ELEVENLABS_AGENT_NAME).not.toBe("Polar live call v1");
        expect(agent.platform_settings.overrides.conversation_config_override.agent).toEqual({ language: true, prompt: { prompt: true } });
        expect(sent[4]!.url).toContain("agent_id=agent_new");
        expect(JSON.stringify(sent.map((entry) => entry.body))).not.toContain("xi-fixture");
    });

    it("reuses the stored agent and tool, and remembers the agent for the next call", async () => {
        const { fetcher, sent } = api({
            agents: [{ agent_id: "agent_other", name: "Something else" }, { agent_id: "agent_kept", name: ELEVENLABS_AGENT_NAME }]
        });
        expect((await mintElevenLabsCall({ apiKey: "k", lang: null, fetch: fetcher }))?.language).toBeNull();
        expect(sent.map((entry) => entry.method)).toEqual(["GET", "GET"]);
        expect(sent[1]!.url).toContain("agent_id=agent_kept");
        sent.length = 0;
        await mintElevenLabsCall({ apiKey: "k", lang: null, fetch: fetcher });
        expect(sent).toHaveLength(1);
        expect(sent[0]!.url).toContain("get-signed-url");
    });

    it("reuses a tool the account already has", async () => {
        const { fetcher, sent } = api({ tools: [{ id: "tool_kept", name: ASK_POLAR_TOOL }] });
        await mintElevenLabsCall({ apiKey: "k", lang: null, fetch: fetcher });
        expect(sent.some((entry) => entry.url.endsWith("/v1/convai/tools") && entry.method === "POST")).toBe(false);
        const created = sent.find((entry) => entry.url.endsWith("/agents/create"))!.body as Record<string, any>;
        expect(created.conversation_config.agent.prompt.tool_ids).toEqual(["tool_kept"]);
    });

    it("finds the agent again once when a remembered one was deleted", async () => {
        const first = api({ agents: [{ agent_id: "agent_kept", name: ELEVENLABS_AGENT_NAME }] });
        await mintElevenLabsCall({ apiKey: "k", lang: null, fetch: first.fetcher });
        const second = api({ agents: [], signed: [404] });
        expect((await mintElevenLabsCall({ apiKey: "k", lang: null, fetch: second.fetcher }))?.signedUrl).toBe(SIGNED);
        expect(second.sent.at(-1)!.url).toContain("agent_id=agent_new");
    });

    it("answers null when ElevenLabs refuses, fails, or answers another host", async () => {
        expect(await mintElevenLabsCall({ apiKey: "k", lang: null, fetch: api({ signed: [401] }).fetcher })).toBeNull();
        const down = (async () => {
            throw new TypeError("fetch failed");
        }) as unknown as typeof fetch;
        expect(await mintElevenLabsCall({ apiKey: "k", lang: null, fetch: down })).toBeNull();
        forgetElevenLabsAgents();
        const elsewhere = (async (url: string) =>
            new Response(
                JSON.stringify(
                    url.includes("signed-url")
                        ? { signed_url: "wss://evil.example/v1/convai/conversation?x=1" }
                        : { agents: [{ agent_id: "a", name: ELEVENLABS_AGENT_NAME }] }
                ),
                { status: 200 }
            )) as unknown as typeof fetch;
        expect(await mintElevenLabsCall({ apiKey: "k", lang: null, fetch: elsewhere })).toBeNull();
    });

    it("takes the primary subtag of a locale as the agent's language", () => {
        expect(agentLanguage("pt-BR")).toBe("pt");
        expect(agentLanguage("EN")).toBe("en");
        expect(agentLanguage("x-klingon")).toBeNull();
        expect(agentLanguage(null)).toBeNull();
    });
});

describe("liveVoiceProvider with ElevenLabs", () => {
    it("comes last: a chat provider's live voice wins when both are held", () => {
        expect(liveVoiceProvider(new Map([["elevenlabs", "own"], ["openai", "own"]]))).toBe("openai");
        expect(liveVoiceProvider(new Map([["elevenlabs", "own"]]))).toBe("elevenlabs");
        expect(liveVoiceProvider(new Map([["elevenlabs", "instance"]]))).toBeNull();
    });
});

describe("readGrant for ElevenLabs", () => {
    it("reads a signed URL grant and refuses a malformed one", () => {
        const good = { provider: "elevenlabs", signedUrl: SIGNED, prompt: "p", language: "es", expiresAt: 5 };
        expect(readGrant(good)).toEqual(good);
        expect(readGrant({ ...good, signedUrl: "https://x" })).toBeNull();
        expect(readGrant({ ...good, prompt: 1 })).toBeNull();
        expect(readGrant({ ...good, language: undefined })).toBeNull();
    });
});

type FakeSocket = { -readonly [K in keyof LiveSocket]: LiveSocket[K] } & { url: string; sent: any[] };

function fakes() {
    const sockets: FakeSocket[] = [];
    const played: Array<{ data: string; rate?: number }> = [];
    let cleared = 0;
    let chunk: ((data: string) => void) | null = null;
    const audio: LiveAudio = {
        onChunk: (listener) => {
            chunk = listener;
        },
        play: (data, rate) => played.push({ data, rate }),
        clear: () => {
            cleared += 1;
        },
        setMuted: () => undefined,
        level: () => 0,
        stop: () => undefined
    };
    const env = {
        socket: (url: string) => {
            const socket: FakeSocket = {
                url,
                sent: [],
                readyState: 1,
                onopen: null,
                onmessage: null,
                onclose: null,
                onerror: null,
                send(data: string) {
                    socket.sent.push(JSON.parse(data));
                },
                close() {
                    socket.readyState = 3;
                }
            };
            sockets.push(socket);
            return socket as LiveSocket;
        },
        audio: async () => audio
    };
    return { env, sockets, played, cleared: () => cleared, speak: (data: string) => chunk?.(data) };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const grant: Extract<LiveGrant, { provider: "elevenlabs" }> = {
    provider: "elevenlabs",
    signedUrl: SIGNED,
    prompt: "Be Polar.",
    language: "es",
    expiresAt: 1
};
const metadata = (input = "pcm_16000", output = "pcm_44100") => ({
    type: "conversation_initiation_metadata",
    conversation_initiation_metadata_event: { conversation_id: "c", user_input_audio_format: input, agent_output_audio_format: output }
});

async function opened(runTool: (args: string) => Promise<string> = async () => "{}") {
    const world = fakes();
    const events: LiveEvent[] = [];
    const link = openElevenLabsLink(
        {
            grant,
            channel: {
                mint: { url: "/unused", body: null },
                runTool: async (call) => runTool(call.arguments),
                onLive: (event) => events.push(event)
            }
        },
        world.env
    );
    await flush();
    const socket = world.sockets[0]!;
    const deliver = async (message: unknown) => {
        socket.onmessage?.({ data: JSON.stringify(message) });
        await flush();
    };
    return { world, events, link, socket, deliver };
}

describe("openElevenLabsLink", () => {
    it("opens on the signed URL with the call's overrides, goes live on the metadata and answers pings", async () => {
        const { link, socket, deliver, world } = await opened();
        expect(socket.url).toBe(SIGNED);
        socket.onopen?.({});
        expect(socket.sent[0]).toEqual(initiationMessage(grant));
        expect(socket.sent[0]).toEqual({
            type: "conversation_initiation_client_data",
            conversation_config_override: { agent: { prompt: { prompt: "Be Polar." }, language: "es" } }
        });
        // Nothing goes out before the conversation is set up.
        world.speak("AAAA");
        expect(socket.sent).toHaveLength(1);
        expect(link.snapshot().phase).toBe("connecting");
        await deliver(metadata());
        expect(link.snapshot().phase).toBe("live");
        world.speak("AAAA");
        expect(socket.sent[1]).toEqual({ user_audio_chunk: "AAAA" });
        await deliver({ type: "ping", ping_event: { event_id: 7, ping_ms: 30 } });
        expect(socket.sent[2]).toEqual({ type: "pong", event_id: 7 });
        link.close();
    });

    it("plays at the agent's rate and drops audio of a reply that was talked over", async () => {
        const { world, deliver, link } = await opened();
        await deliver(metadata("pcm_16000", "pcm_22050"));
        await deliver({ type: "audio", audio_event: { audio_base_64: "one", event_id: 1 } });
        await deliver({ type: "interruption", interruption_event: { event_id: 2 } });
        expect(world.cleared()).toBe(1);
        await deliver({ type: "audio", audio_event: { audio_base_64: "late", event_id: 2 } });
        await deliver({ type: "audio", audio_event: { audio_base_64: "next", event_id: 3 } });
        expect(world.played).toEqual([
            { data: "one", rate: 22_050 },
            { data: "next", rate: 22_050 }
        ]);
        link.close();
    });

    it("fails an agent whose audio is not PCM, and a socket that closes", async () => {
        const first = await opened();
        await first.deliver(metadata("pcm_16000", "ulaw_8000"));
        expect(first.link.snapshot()).toMatchObject({ phase: "failed", error: "failed" });
        const second = await opened();
        await second.deliver(metadata());
        second.socket.onclose?.({});
        expect(second.link.snapshot()).toMatchObject({ phase: "failed", error: "failed" });
    });

    it("says the call reached its time limit when ElevenLabs ends it there", async () => {
        const start = Date.now();
        const clock = vi.spyOn(Date, "now").mockReturnValue(start);
        try {
            const call = await opened();
            await call.deliver(metadata());
            clock.mockReturnValue(start + ELEVENLABS_CALL_SECONDS * 1000);
            call.socket.onclose?.({});
            expect(call.link.snapshot()).toMatchObject({ phase: "failed", error: "time_limit" });
        } finally {
            clock.mockRestore();
        }
    });

    it("pairs what was heard with the reply, even when the reply comes first", async () => {
        const { events, deliver, link } = await opened();
        await deliver(metadata());
        await deliver({ type: "user_transcript", user_transcription_event: { user_transcript: "Hello there" } });
        await deliver({ type: "agent_response", agent_response_event: { agent_response: "Hi! How can I help?" } });
        expect(link.snapshot()).toMatchObject({ heard: "Hello there", caption: "Hi! How can I help?" });
        // The reply is handed over once the turn is over: here, the next thing heard.
        await deliver({ type: "user_transcript", user_transcription_event: { user_transcript: "Nothing" } });
        expect(events).toEqual([
            { type: "heard", text: "Hello there" },
            { type: "said", text: "Hi! How can I help?", via: "direct" },
            { type: "heard", text: "Nothing" }
        ]);
        let ledger = EMPTY_LEDGER;
        const saved: Array<{ user: string; assistant: string }> = [];
        for (const event of events) {
            const step = ledgerStep(ledger, event);
            ledger = step.ledger;
            if (step.exchange) saved.push(step.exchange);
        }
        expect(saved).toEqual([{ user: "Hello there", assistant: "Hi! How can I help?" }]);
        link.close();
    });

    it("saves what was actually said when the reply was cut", async () => {
        const { events, deliver, link } = await opened();
        await deliver(metadata());
        await deliver({ type: "user_transcript", user_transcription_event: { user_transcript: "Tell me a story" } });
        await deliver({ type: "agent_response", agent_response_event: { agent_response: "Once upon a time there was a fox." } });
        await deliver({
            type: "agent_response_correction",
            agent_response_correction_event: { original_agent_response: "Once upon a time there was a fox.", corrected_agent_response: "Once upon a time" }
        });
        await deliver({ type: "interruption", interruption_event: { event_id: 4 } });
        expect(events.at(-1)).toEqual({ type: "said", text: "Once upon a time", via: "direct" });
        link.close();
    });

    it("runs ask_polar and sends the answer back as a client tool result", async () => {
        const asked: string[] = [];
        const { events, socket, deliver, link } = await opened(async (args) => {
            asked.push(args);
            return JSON.stringify({ answer: "It is sunny." });
        });
        await deliver(metadata());
        await deliver({ type: "user_transcript", user_transcription_event: { user_transcript: "Weather?" } });
        await deliver({ type: "agent_response", agent_response_event: { agent_response: "Let me check." } });
        await deliver({
            type: "client_tool_call",
            client_tool_call: { tool_name: ASK_POLAR_TOOL, tool_call_id: "call_1", parameters: { request: "Weather?" }, event_id: 5 }
        });
        await flush();
        expect(asked).toEqual([JSON.stringify({ request: "Weather?" })]);
        expect(socket.sent.at(-1)).toEqual({
            type: "client_tool_result",
            tool_call_id: "call_1",
            result: JSON.stringify({ answer: "It is sunny." }),
            is_error: false
        });
        await deliver({ type: "agent_response", agent_response_event: { agent_response: "It is sunny." } });
        link.close();
        expect(events).toEqual([
            { type: "heard", text: "Weather?" },
            { type: "said", text: "Let me check.", via: "call" },
            { type: "said", text: "It is sunny.", via: "reading" }
        ]);
        // A delegated exchange is in the thread already: the ledger saves nothing.
        let ledger = EMPTY_LEDGER;
        for (const event of events) {
            const step = ledgerStep(ledger, event);
            ledger = step.ledger;
            expect(step.exchange).toBeNull();
        }
    });

    it("answers a tool it does not have, and a failed run, as errors", async () => {
        const { socket, deliver, link } = await opened(async () => {
            throw new Error("boom");
        });
        await deliver(metadata());
        await deliver({ type: "client_tool_call", client_tool_call: { tool_name: "other", tool_call_id: "c0", parameters: {} } });
        await deliver({ type: "client_tool_call", client_tool_call: { tool_name: ASK_POLAR_TOOL, tool_call_id: "c1", parameters: {} } });
        await flush();
        const results = socket.sent.filter((message) => message.type === "client_tool_result");
        expect(results.map((message) => [message.tool_call_id, message.is_error])).toEqual([
            ["c0", true],
            ["c1", true]
        ]);
        link.close();
    });

    it("reads the audio formats it can carry", () => {
        expect(pcmRate("pcm_44100")).toBe(44_100);
        expect(pcmRate("pcm_16000")).toBe(16_000);
        expect(pcmRate("ulaw_8000")).toBeNull();
        expect(pcmRate(undefined)).toBeNull();
    });
});
