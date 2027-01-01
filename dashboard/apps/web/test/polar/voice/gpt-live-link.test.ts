import { describe, expect, it, vi } from "vitest";
import { openGptLiveLink, type GptLiveEnv } from "@/lib/polar/gpt-live-link";
import { createLiveSession, LIVE_SESSIONS_URL } from "@/lib/polar/openai-live";

function fakes(answer: () => Response) {
    const sent: Array<Record<string, unknown>> = [];
    const channel = {
        readyState: "open",
        onmessage: null as ((event: { data: string }) => void) | null,
        onclose: null as (() => void) | null,
        send: (data: string) => sent.push(JSON.parse(data) as Record<string, unknown>),
        close: () => undefined
    };
    const replaced: unknown[] = [];
    const transceivers: unknown[] = [];
    const peer = {
        connectionState: "new",
        addTrack: () => undefined,
        addTransceiver: (kind: string, options: unknown) => {
            transceivers.push([kind, options]);
            return {
                sender: { replaceTrack: async (track: unknown) => void replaced.push(track) }
            };
        },
        createDataChannel: () => channel,
        createOffer: async () => ({ type: "offer", sdp: "v=0 offer" }),
        setLocalDescription: async () => undefined,
        setRemoteDescription: vi.fn(async () => undefined),
        close: () => undefined
    };
    const track = { enabled: true, stop: () => undefined };
    const posted: Array<Record<string, unknown>> = [];
    const env: GptLiveEnv = {
        fetch: (async (_url: string, init: RequestInit) => {
            posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
            return answer();
        }) as unknown as typeof fetch,
        microphone: async () =>
            ({ getAudioTracks: () => [track], getTracks: () => [track] }) as unknown as MediaStream,
        peer: () => peer as unknown as RTCPeerConnection,
        audio: () => null,
        meter: () => null
    };
    const emit = (event: unknown) => channel.onmessage?.({ data: JSON.stringify(event) });
    return { env, sent, emit, posted, replaced, transceivers, peer };
}

const ok = () => new Response(JSON.stringify({ sdp: "v=0 answer" }), { status: 200 });

describe("a GPT-Live call", () => {
    it("opens through the server, shares video and answers a delegation with the spoken result", async () => {
        const f = fakes(ok);
        const asked: string[] = [];
        const live: unknown[] = [];
        const link = openGptLiveLink(
            {
                picks: { model: "gpt-live-1.2", voice: "marin" },
                channel: {
                    mint: { url: "/api/polar/voice/live", body: { threadId: "t" } },
                    runTool: async (call) => {
                        asked.push(call.arguments);
                        return JSON.stringify({ answer: "Two new mails." });
                    },
                    onLive: (event) => live.push(event)
                }
            },
            f.env
        );
        await vi.waitFor(() => expect(f.peer.setRemoteDescription).toHaveBeenCalled());
        expect(f.posted[0]).toMatchObject({
            threadId: "t",
            model: "gpt-live-1.2",
            sdp: "v=0 offer"
        });
        expect(f.transceivers).toEqual([["video", { direction: "sendonly" }]]);
        f.emit({ type: "session.started" });
        expect(link.snapshot().phase).toBe("live");

        const track = { id: "cam" } as unknown as MediaStreamTrack;
        link.see?.({ kind: "camera", track, frame: () => null });
        expect(f.replaced).toEqual([track]);
        expect(f.sent.at(-1)).toMatchObject({
            type: "session.thinking.append",
            delegation_id: null
        });

        f.emit({ type: "session.input_transcript.delta", delta: "check my " });
        f.emit({ type: "session.input_transcript.delta", delta: "mail" });
        f.emit({
            type: "session.delegation.created",
            delegation: { id: "item_1", target: "client" }
        });
        await vi.waitFor(() => expect(asked).toEqual(['{"request":"check my mail"}']), {
            timeout: 2000
        });
        await vi.waitFor(() =>
            expect(f.sent.at(-1)).toMatchObject({
                type: "session.commentary.append",
                delegation_id: "item_1",
                content: "Two new mails."
            })
        );
        expect(live).toContainEqual({ type: "heard", text: "check my mail" });
        link.close();
        expect(f.sent.at(-1)).toMatchObject({ type: "session.close" });
    });

    it("says why the server refused", async () => {
        const f = fakes(
            () => new Response(JSON.stringify({ error: "no_credit" }), { status: 502 })
        );
        const link = openGptLiveLink(
            {
                picks: { model: "gpt-live-1.1" },
                channel: { mint: { url: "/x", body: {} }, runTool: async () => "" }
            },
            f.env
        );
        await vi.waitFor(() => expect(link.snapshot().error).toBe("no_credit"));
        expect(f.transceivers).toEqual([]);
    });
});

describe("opening the session on the server", () => {
    it("exchanges the offer with the person's key and answers no secret", async () => {
        let seen: { url: string; init: RequestInit } | null = null;
        const grant = await createLiveSession({
            apiKey: "sk-fixture",
            userId: "user-1",
            model: "gpt-live-1.2",
            voice: "marin",
            sdp: "v=0 offer",
            instructions: "Be brief.",
            fetch: (async (url: string, init: RequestInit) => {
                seen = { url, init };
                return new Response(
                    JSON.stringify({ session: { id: "live_1" }, transport: { sdp: "v=0 answer" } }),
                    {
                        status: 201
                    }
                );
            }) as unknown as typeof fetch
        });
        expect(seen!.url).toBe(LIVE_SESSIONS_URL);
        const body = JSON.parse(String(seen!.init.body));
        expect(body.session.delegation).toEqual({ type: "client" });
        expect(body.transport).toEqual({ type: "webrtc", sdp: "v=0 offer" });
        expect(
            (seen!.init.headers as Record<string, string>)["OpenAI-Safety-Identifier"]
        ).not.toContain("user-1");
        expect(grant?.sdp).toBe("v=0 answer");
        expect(JSON.stringify(grant)).not.toContain("sk-fixture");
    });
});
