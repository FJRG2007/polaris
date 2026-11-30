import { query } from "../src/query";
import { describe, expect, it } from "vitest";
import { HeadlessTurn, turnOutcome } from "../src/headless";

const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ROW = "0190a1b2-c3d4-7e5f-8a9b-000000000001";
const session = (state: string, error: string | null = null) => ({
    id: ID,
    title: "Fix the build",
    state,
    repo: "acme/shop",
    branch: "polaris/fix",
    agent: "claude",
    detail: "",
    error,
    pullRequest: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    finishedAt: null
});
const message = (n: number, kind: string, body: string, extra: Record<string, string> = {}) => ({
    id: `0190a1b2-c3d4-7e5f-8a9b-00000000000${n}`,
    role: "agent",
    kind,
    subject: "",
    body,
    at: "2026-01-01T00:00:01.000Z",
    ...extra
});
const event = (kind: string) => ({ id: ROW, kind, detail: "", subject: "", at: "2026-01-01T00:00:02.000Z" });

function sse(frames: [string, unknown][]): Response {
    const text = frames
        .map(([type, data], n) => `id: ${n + 1}.${ROW}~0\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
        .join("");
    return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

function server(frames: [string, unknown][]) {
    const seen: { method: string; url: string; body: unknown }[] = [];
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        seen.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        const path = new URL(url).pathname;
        if (method === "POST" && path === "/api/v1/sessions") return Response.json({ session: session("starting"), queuedAt: null });
        if (method === "GET" && path === `/api/v1/sessions/${ID}`) return Response.json({ session: session("waiting"), cursor: `5.${ROW}~0` });
        if (path.endsWith("/prompt")) return Response.json({ sent: true });
        if (path.endsWith("/stop")) return Response.json({ stopped: true });
        if (path.endsWith("/events")) return sse(frames);
        return Response.json({ error: "no" }, { status: 404 });
    }) as typeof fetch;
    return { fetchImpl, seen };
}

async function all<T>(iterable: AsyncIterable<T>): Promise<T[]> {
    const out: T[] = [];
    for await (const item of iterable) out.push(item);
    return out;
}

describe("query", () => {
    it("starts a session and yields init, the agent's messages and a result with its answer", async () => {
        const { fetchImpl, seen } = server([
            ["session", session("working")],
            ["message", { ...message(1, "text", "Fix the build"), role: "user" }],
            ["message", message(2, "tool", "npm test", { subject: "Bash", ref: "call-1" })],
            ["message", message(3, "result", "ok", { ref: "call-1" })],
            ["message", message(4, "text", "Fixed.")],
            ["event", event("turn.end")]
        ]);
        const messages = await all(
            query({ prompt: "Fix the build", options: { baseUrl: "https://polaris.example.com", token: "plk_TESTONLY", fetch: fetchImpl, repo: "acme/shop", stopWhenDone: true } })
        );
        expect(messages.map((m) => m.type)).toEqual(["system", "assistant", "user", "assistant", "result"]);
        const result = messages.at(-1)!;
        expect(result).toMatchObject({ type: "result", subtype: "success", result: "Fixed.", session_id: ID, is_error: false, waiting: false });
        expect(seen.find((call) => call.url.endsWith("/api/v1/sessions"))!.body).toMatchObject({ prompt: "Fix the build", repo: "acme/shop" });
        expect(seen.some((call) => call.url.endsWith("/stop"))).toBe(true);
    });

    it("resumes a session after its cursor and does not take the waiting snapshot for the end", async () => {
        const { fetchImpl, seen } = server([["session", session("waiting")], ["message", message(4, "text", "Done.")], ["event", event("turn.end")]]);
        const messages = await all(query({ prompt: "yes", options: { baseUrl: "https://polaris.example.com", token: "plk_TESTONLY", fetch: fetchImpl, resume: ID } }));
        expect(messages.at(-1)).toMatchObject({ subtype: "success", result: "Done." });
        expect(seen.find((call) => call.url.endsWith("/prompt"))!.body).toEqual({ text: "yes" });
        expect(seen.some((call) => call.method === "POST" && call.url.endsWith("/api/v1/sessions"))).toBe(false);
    });

    it("ends with an error result carrying the session's reason when the turn fails", async () => {
        const { fetchImpl } = server([["session", session("working")], ["session", session("failed", "The agent could not start.")], ["end", { state: "failed" }]]);
        const messages = await all(query({ prompt: "go", options: { baseUrl: "https://polaris.example.com", token: "plk_TESTONLY", fetch: fetchImpl } }));
        expect(messages.at(-1)).toMatchObject({ subtype: "error_during_execution", is_error: true, errors: ["The agent could not start."], state: "failed" });
    });

    it("needs a client or an address and a key", async () => {
        await expect(all(query({ prompt: "go" }))).rejects.toThrow(TypeError);
    });
});

describe("HeadlessTurn", () => {
    it("marks a waiting turn as such, not as an error", () => {
        const turn = new HeadlessTurn(ID, { now: () => 0 });
        const frame = { type: "session" as const, cursor: "", data: session("waiting") as never };
        expect(turnOutcome(frame)).toBe("waiting");
        turn.push(frame);
        expect(turn.result("waiting")).toMatchObject({ subtype: "success", waiting: true, is_error: false, state: "waiting", duration_ms: 0 });
    });
});
