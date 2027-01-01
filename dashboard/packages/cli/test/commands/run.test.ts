/**
 * `plr run`: starts a session (or prompts one), follows its event stream, and
 * leaves with the exit code a CI step branches on. The agent's answer on
 * stdout, its steps on stderr.
 */

import { run } from "../../src/cli.js";
import { describe, expect, it } from "vitest";
import type { Probe } from "../../src/guard.js";
import { scriptedFetch, testContext } from "../helpers/context.js";

const URL = "https://polaris.example.com";
const TOKEN = "plk_TESTONLY.fixture-secret-value-0123456789";
const clean: Probe = { exists: () => false, read: () => null };
// A turn here that ends with nothing said does not wait for words that will
// never come; the test that needs the wait passes its own.
const env = { POLARIS_TOKEN: TOKEN, POLARIS_URL: URL, POLARIS_RUN_SETTLE_MS: "0" };
const ID = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ROW = "0190a1b2-c3d4-7e5f-8a9b-000000000001";

const session = (state: string) => ({
    id: ID,
    title: "Fix the build",
    state,
    repo: "acme/shop",
    branch: "polaris/fix",
    agent: "claude",
    detail: "",
    error: null,
    pullRequest: null,
    createdAt: "2026-11-16T10:00:00.000Z",
    finishedAt: null
});

function sse(frames: [string, unknown][]): Response {
    const text = frames
        .map(([event, data], n) => `id: ${n + 1}.${ROW}~0\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        .join("");
    return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

const message = (role: string, body: string) => ({
    id: ROW,
    role,
    kind: "text",
    subject: "",
    body,
    at: "2026-11-16T10:00:01.000Z"
});
const event = (kind: string) => ({ id: ROW, kind, detail: "", subject: "", at: "2026-11-16T10:00:02.000Z" });

function server(frames: [string, unknown][], options: { refuse?: number } = {}) {
    return scriptedFetch({
        "POST /api/v1/sessions": () =>
            options.refuse
                ? Response.json({ error: "This API key does not have the agents.manage permission." }, { status: options.refuse })
                : Response.json({ session: session("starting"), queuedAt: null }, { status: 201 }),
        [`GET /api/v1/sessions/${ID}`]: () => Response.json({ session: session("waiting"), cursor: `5.${ROW}~0` }),
        [`POST /api/v1/sessions/${ID}/prompt`]: () => Response.json({ sent: true }),
        [`POST /api/v1/sessions/${ID}/stop`]: () => Response.json({ stopped: true }),
        [`GET /api/v1/sessions/${ID}/events`]: () => sse(frames)
    });
}

describe("plr run", () => {
    it("starts a session, prints the answer on stdout and exits 0 at the end of the turn", async () => {
        const { fetch, seen } = server([
            ["session", session("starting")],
            ["message", message("user", "Fix the build")],
            ["event", event("tool")],
            ["message", message("agent", "Fixed.")],
            ["event", event("turn.end")]
        ]);
        const { context, stdout, stderr } = await testContext({ fetch, env });
        await run(["run", "Fix the build", "--repo", "acme/shop", "--model", "anthropic/claude-opus-4-1", "--stop"], context, clean);
        expect(stdout()).toBe("Fixed.\n");
        expect(stderr()).toContain("- tool");
        const create = seen.find((call) => call.method === "POST" && call.url.endsWith("/api/v1/sessions"))!;
        expect(create.body).toMatchObject({ prompt: "Fix the build", repo: "acme/shop", model: "anthropic/claude-opus-4-1" });
        expect(create.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
        expect(seen.some((call) => call.url.endsWith(`/${ID}/stop`))).toBe(true);
    });

    it("leaves a session to finish on its own and does not wait for it", async () => {
        const { fetch, seen } = server([]);
        const { context, stderr } = await testContext({ fetch, env });
        await run(["run", "Fix the build", "--repo", "acme/shop", "--finish", "merge"], context, clean);
        const create = seen.find((call) => call.method === "POST" && call.url.endsWith("/api/v1/sessions"))!;
        expect(create.body).toMatchObject({ repo: "acme/shop", finish: "merge" });
        expect(seen.some((call) => call.url.includes("/events") || call.url.endsWith("/stop"))).toBe(false);
        expect(stderr()).toContain("finishes on its own");
    });

    it("refuses to finish alone without a repository, with --stop, or in a way it does not know", async () => {
        for (const extra of [[], ["--repo", "acme/shop", "--stop"], ["--repo", "acme/shop", "--continue", ID]]) {
            const { fetch, seen } = server([]);
            const { context } = await testContext({ fetch, env });
            await expect(run(["run", "go", "--finish", "pull", ...extra], context, clean)).rejects.toThrow(/--finish/);
            expect(seen).toEqual([]);
        }
        const { context } = await testContext({ fetch: server([]).fetch, env });
        await expect(run(["run", "go", "--repo", "acme/shop", "--finish", "push"], context, clean)).rejects.toThrow(
            /--finish takes/
        );
    });

    it("exits 1 when the turn fails", async () => {
        const { fetch } = server([["session", session("working")], ["event", event("turn.failed")]]);
        const { context } = await testContext({ fetch, env });
        await expect(run(["run", "go"], context, clean)).rejects.toMatchObject({ exitCode: 1 });
    });

    it("exits 3 when the agent waits on an answer, and --continue answers it after the cursor", async () => {
        const waiting = server([["session", session("working")], ["session", session("waiting")]]);
        const first = await testContext({ fetch: waiting.fetch, env });
        await expect(run(["run", "go"], first.context, clean)).rejects.toMatchObject({ exitCode: 3 });

        // The snapshot on connect still says waiting; it is not taken for an answer.
        const answered = server([["session", session("waiting")], ["event", event("turn.end")]]);
        const second = await testContext({ fetch: answered.fetch, env });
        await run(["run", "--continue", ID, "yes"], second.context, clean);
        const follow = answered.seen.find((call) => call.url.endsWith("/events"))!;
        expect(follow.headers.get("last-event-id")).toBe(`5.${ROW}~0`);
        expect(answered.seen.find((call) => call.url.endsWith("/prompt"))!.body).toEqual({ text: "yes" });
    });

    it("prints every frame as JSON with --format json", async () => {
        const { fetch } = server([["session", session("working")], ["event", event("turn.end")]]);
        const { context, stdout } = await testContext({ fetch, env });
        await run(["run", "go", "--format", "json"], context, clean);
        const lines = stdout().trim().split("\n").map((line) => JSON.parse(line) as { type: string });
        expect(lines.map((line) => line.type)).toEqual(["started", "session", "event"]);
    });

    it("prints Claude Code's stream-json messages, the result last, with --output-format stream-json", async () => {
        const tool = { ...message("agent", "npm test"), id: "0190a1b2-c3d4-7e5f-8a9b-000000000002", kind: "tool", subject: "Bash", ref: "call-1" };
        const output = { ...message("agent", "1 failed"), id: "0190a1b2-c3d4-7e5f-8a9b-000000000003", kind: "result", subject: "error", ref: "call-1" };
        const { fetch } = server([
            ["session", session("working")],
            ["message", message("user", "go")],
            ["message", tool],
            ["message", output],
            ["message", message("agent", "Fixed.")],
            ["event", event("turn.end")]
        ]);
        const { context, stdout, stderr } = await testContext({ fetch, env });
        await run(["run", "go", "--output-format", "stream-json", "--model", "anthropic/claude-opus-4-1"], context, clean);
        const lines = stdout().trim().split("\n").map((line) => JSON.parse(line) as Record<string, any>);
        expect(lines.map((line) => line.subtype ? `${line.type}/${line.subtype}` : line.type)).toEqual([
            "system/init",
            "assistant",
            "user",
            "assistant",
            "result/success"
        ]);
        expect(lines[0]).toMatchObject({ session_id: ID, agent: "claude", model: "anthropic/claude-opus-4-1" });
        expect(lines[1]!.message.content[0]).toEqual({ type: "tool_use", id: "call-1", name: "Bash", input: { summary: "npm test" } });
        expect(lines[2]!.message.content[0]).toEqual({ type: "tool_result", tool_use_id: "call-1", content: "1 failed", is_error: true });
        expect(lines[4]).toMatchObject({ result: "Fixed.", session_id: ID, is_error: false, num_turns: 2 });
        // Nothing but JSON lines on stdout; no "Started" chatter either.
        expect(stderr()).toBe("");
    });

    it("waits for the answer when the end of the turn arrives before it", async () => {
        // The server reads the turn's messages from the transcript a moment
        // after the agent reports the end of the turn.
        const { fetch } = server([
            ["session", session("working")],
            ["event", event("turn.end")],
            ["message", message("agent", "Fixed.")]
        ]);
        const { context, stdout } = await testContext({ fetch, env: { POLARIS_TOKEN: TOKEN, POLARIS_URL: URL } });
        await run(["run", "go", "--output-format", "stream-json"], context, clean);
        const frames = stdout().trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(frames.at(-1)).toMatchObject({ type: "result", subtype: "success", result: "Fixed.", num_turns: 1 });
    });

    it("lets go of the stream at the end of the turn, which the server keeps open on an idle session", async () => {
        // The events route holds an idle session's stream for minutes; a body
        // left open kept `plr run` alive after it printed its result.
        let cancelled = false;
        const encoder = new TextEncoder();
        const frames = [["session", session("working")], ["message", message("agent", "Fixed.")], ["event", event("turn.end")]] as const;
        const open = new ReadableStream<Uint8Array>({
            start(controller) {
                frames.forEach(([type, data], n) =>
                    controller.enqueue(encoder.encode(`id: ${n + 1}.${ROW}~0\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`))
                );
            },
            cancel() {
                cancelled = true;
            }
        });
        const { fetch } = scriptedFetch({
            "POST /api/v1/sessions": () => Response.json({ session: session("starting"), queuedAt: null }, { status: 201 }),
            [`GET /api/v1/sessions/${ID}/events`]: () => new Response(open, { headers: { "content-type": "text/event-stream" } })
        });
        const { context, stdout } = await testContext({ fetch, env });
        await run(["run", "go", "--output-format", "stream-json"], context, clean);
        expect(stdout()).toContain('"subtype":"success"');
        expect(cancelled).toBe(true);
    });

    it("prints one result object with --output-format json, also when the turn fails", async () => {
        const { fetch } = server([["session", session("working")], ["event", event("turn.failed")]]);
        const { context, stdout } = await testContext({ fetch, env });
        await expect(run(["run", "go", "--output-format", "json"], context, clean)).rejects.toMatchObject({ exitCode: 1 });
        const result = JSON.parse(stdout()) as Record<string, unknown>;
        expect(result).toMatchObject({ type: "result", subtype: "error_during_execution", is_error: true, session_id: ID });
    });

    it("takes --resume as --continue, and refuses an unknown --output-format", async () => {
        const answered = server([["session", session("waiting")], ["event", event("turn.end")]]);
        const { context, stdout } = await testContext({ fetch: answered.fetch, env });
        await run(["run", "-r", ID, "yes", "--output-format", "json"], context, clean);
        expect(JSON.parse(stdout())).toMatchObject({ subtype: "success", session_id: ID });
        expect(answered.seen.find((call) => call.url.endsWith("/prompt"))!.body).toEqual({ text: "yes" });
        const bad = await testContext({ fetch: answered.fetch, env });
        await expect(run(["run", "go", "--output-format", "yaml"], bad.context, clean)).rejects.toMatchObject({ exitCode: 2 });
    });

    it("says which permission the key needs when it is refused", async () => {
        const { fetch } = server([], { refuse: 403 });
        const { context } = await testContext({ fetch, env });
        await expect(run(["run", "go"], context, clean)).rejects.toThrow(/agents\.manage/);
    });

    it("needs a prompt", async () => {
        const { fetch } = server([]);
        const { context } = await testContext({ fetch, env });
        await expect(run(["run"], context, clean)).rejects.toMatchObject({ exitCode: 2 });
    });
});
