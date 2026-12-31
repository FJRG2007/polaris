// @vitest-environment node
/**
 * A long task keeps its conversation. A compaction never replaces it with
 * nothing, is read from the provider's cache, carries the request word for
 * word, and does not run on every step; and a model that is busy for a minute,
 * or that thinks for longer than Node waits by default, does not end the task.
 */
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { MockLanguageModelV4 } from "ai/test";
import type { HookSink } from "@/lib/polar/native/hooks";
import { NativeSession } from "@/lib/polar/native/engine";
import { nodeWorkspace } from "@/lib/polar/native/workspace";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATIENCE_MS, modelFetch, patienceFor } from "@/lib/polar/native/patience";

type Answer = string | Error | { call: string; input: unknown; text?: string };

/** A model that answers a script, weighing `input(prompt)` tokens a call. */
function scripted(script: Answer[], input: (prompt: string) => number = () => 100) {
    const calls: Array<{ prompt: string; tools: number }> = [];
    const model = new MockLanguageModelV4({
        doGenerate: async (options) => {
            const prompt = JSON.stringify(options.prompt);
            calls.push({ prompt, tools: options.tools?.length ?? 0 });
            const next = script[calls.length - 1] ?? "Done.";
            if (next instanceof Error) throw next;
            const called = typeof next === "string" ? null : next;
            const text = typeof next === "string" ? next : next.text;
            return {
                content: [
                    ...(text ? [{ type: "text" as const, text }] : []),
                    ...(called
                        ? [
                              {
                                  type: "tool-call" as const,
                                  toolCallId: `c${calls.length}`,
                                  toolName: called.call,
                                  input: JSON.stringify(called.input)
                              }
                          ]
                        : [])
                ],
                finishReason: called
                    ? { unified: "tool-calls" as const, raw: "tool_use" }
                    : { unified: "stop" as const, raw: "stop" },
                usage: {
                    inputTokens: {
                        total: input(prompt),
                        noCache: input(prompt),
                        cacheRead: 0,
                        cacheWrite: 0
                    },
                    outputTokens: { total: 7, text: 7, reasoning: 0 }
                },
                warnings: []
            };
        }
    });
    return { model, calls };
}

const sink: HookSink = {
    event: async () => undefined,
    decide: async () => ({
        hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } }
    })
};

let root: string;
beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "polar-context-")));
});
afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function session(
    model: MockLanguageModelV4,
    extra: Partial<ConstructorParameters<typeof NativeSession>[0]> = {}
) {
    return new NativeSession({
        sessionId: "s-1",
        ws: nodeWorkspace(root),
        model,
        modelName: "test/model",
        hooks: sink,
        writeTranscript: () => undefined,
        transcriptPath: path.join(root, ".t.jsonl"),
        environment: {
            platform: "linux",
            shell: "sh",
            branch: null,
            repository: null,
            place: "container",
            date: "2026-12-31",
            memory: []
        },
        mode: "bypassPermissions",
        pause: async () => undefined,
        ...extra
    });
}

const signal = () => new AbortController().signal;
const refusal = (statusCode: number, message: string, responseHeaders?: Record<string, string>) =>
    Object.assign(new Error(message), {
        statusCode,
        ...(responseHeaders ? { responseHeaders } : {})
    });
const TOO_LONG = refusal(
    400,
    "prompt is too long: the conversation does not fit this model's context window."
);
const BUSY = refusal(429, "The model provider is rate limiting this key. Try again shortly.");
const SUMMARY_ASKED = "Summarize this conversation";

describe("a compaction", () => {
    it("keeps the conversation when the model writes no summary", async () => {
        const { model } = scripted(["the answer is 42", "", "", ""]);
        const native = session(model);
        await native.turn("remember the number", signal());
        await expect(native.compact(signal())).rejects.toThrow("no summary");
        expect(JSON.stringify(native.history())).toContain("the answer is 42");
    });

    it("never takes a tool call's lead-in for the summary", async () => {
        const { model } = scripted([
            "one",
            { call: "Read", input: { file_path: "a" }, text: "Let me look first." },
            "REAL SUMMARY"
        ]);
        const native = session(model);
        await native.turn("go", signal());
        await native.compact(signal());
        expect(JSON.stringify(native.history())).toContain("REAL SUMMARY");
        expect(JSON.stringify(native.history())).not.toContain("Let me look first");
    });

    it("is asked with the same prompt and tools as a step, so the conversation is read from the cache", async () => {
        const { model, calls } = scripted(["one", "SUMMARY"]);
        const native = session(model);
        await native.turn("go", signal());
        await native.compact(signal());
        const before = JSON.parse(calls[0]!.prompt) as unknown[];
        const asked = JSON.parse(calls[1]!.prompt) as unknown[];
        expect(asked.slice(0, before.length)).toEqual(before);
        expect(calls[1]!.tools).toBe(calls[0]!.tools);
    });

    it("carries the latest request word for word", async () => {
        const { model } = scripted(["one", "a paraphrase"]);
        const native = session(model);
        await native.turn("Never touch the file legacy.sql", signal());
        await native.compact(signal());
        expect(JSON.stringify(native.history())).toContain("Never touch the file legacy.sql");
    });

    it("summarizes a conversation too long to be sent whole", async () => {
        const { model, calls } = scripted([
            "one",
            TOO_LONG,
            TOO_LONG,
            "SHORT SUMMARY",
            "carried on"
        ]);
        const native = session(model);
        await native.turn("first", signal());
        expect((await native.turn("second", signal())).text).toBe("carried on");
        expect(calls[3]!.tools).toBe(0);
        expect(calls[4]!.prompt).toContain("SHORT SUMMARY");
    });

    it("does not run on every step when the prompt and tools alone fill the window", async () => {
        const list = { call: "Glob", input: { pattern: "*" } };
        const { model, calls } = scripted([
            "one",
            "SUMMARY",
            list,
            { call: "Glob", input: { pattern: "*.a" } },
            { call: "Glob", input: { pattern: "*.b" } },
            "end"
        ]);
        const native = session(model, { contextWindow: 110 });
        await native.turn("first", signal());
        expect((await native.turn("second", signal())).text).toBe("end");
        expect(calls.filter((call) => call.prompt.includes(SUMMARY_ASKED))).toHaveLength(1);
    });

    it("that fails ahead of a step lets the step go on with everything", async () => {
        const { model } = scripted(["first answer", "", "", "", "second answer"]);
        const native = session(model, { contextWindow: 110 });
        await native.turn("first", signal());
        expect((await native.turn("second", signal())).text).toBe("second answer");
        expect(JSON.stringify(native.history())).toContain("first answer");
    });

    it("runs before the first step on a model whose window is smaller than the conversation", async () => {
        const large = scripted(["x".repeat(900_000)]);
        const small = scripted(["SUMMARY", "answered"]);
        const native = session(large.model, { contextWindow: 1_000_000 });
        await native.turn("first", signal());
        native.setModel(small.model, "claude-sonnet-5-6");
        expect((await native.turn("second", signal())).text).toBe("answered");
        expect(small.calls[0]!.prompt).toContain(SUMMARY_ASKED);
    });
});

describe("a model that is busy", () => {
    it("is asked again and the task goes on", async () => {
        const waits: number[] = [];
        const { model } = scripted([BUSY, refusal(529, "overloaded"), "finished"]);
        const native = session(model, { pause: async (ms) => void waits.push(ms) });
        expect((await native.turn("go", signal())).text).toBe("finished");
        expect(waits).toEqual([PATIENCE_MS[0], PATIENCE_MS[1]]);
    });

    it("is given up on after a bounded number of tries", async () => {
        const { model, calls } = scripted(Array.from({ length: 20 }, () => BUSY));
        await expect(session(model).turn("go", signal())).rejects.toBe(BUSY);
        expect(calls).toHaveLength(PATIENCE_MS.length + 1);
    });

    it("is not waited for when waiting cannot help", () => {
        expect(
            patienceFor(
                refusal(429, "ChatGPT plan limit reached, resets at 2026-12-31T20:00:00.000Z."),
                0
            )
        ).toBeNull();
        expect(patienceFor(refusal(402, "no credit"), 0)).toBeNull();
        expect(patienceFor(refusal(403, "refused key"), 0)).toBeNull();
        expect(patienceFor(refusal(400, "bad request"), 0)).toBeNull();
        expect(patienceFor(refusal(429, "later", { "retry-after": "3600" }), 0)).toBeNull();
        expect(patienceFor(refusal(429, "soon", { "retry-after": "30" }), 0)).toBe(30_000);
        expect(
            patienceFor(Object.assign(new Error("Cannot connect to API"), { isRetryable: true }), 0)
        ).toBe(PATIENCE_MS[0]);
    });
});

describe("the fetch a model is called with", () => {
    it("sends the body, reads the status, headers and stream, and ends when its signal does", async () => {
        const server = createServer((request, response) => {
            let body = "";
            request.on("data", (chunk) => (body += chunk));
            request.on("end", () => {
                if (request.url === "/hang") return;
                response.writeHead(429, { "content-type": "application/json", "retry-after": "7" });
                response.write('{"echo":');
                response.end(`${body}}`);
            });
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        try {
            const answer = await modelFetch(`${base}/x`, {
                method: "POST",
                headers: { "x-a": "b" },
                body: '"hé"'
            });
            expect(answer.status).toBe(429);
            expect(answer.headers.get("retry-after")).toBe("7");
            expect(await answer.json()).toEqual({ echo: "hé" });
            const stop = new AbortController();
            const hung = modelFetch(`${base}/hang`, {
                method: "POST",
                body: "1",
                signal: stop.signal
            });
            setTimeout(() => stop.abort(new Error("stopped")), 30);
            await expect(hung).rejects.toThrow("stopped");
        } finally {
            server.closeAllConnections();
            server.close();
        }
        await expect(modelFetch(`${base}/x`)).rejects.toThrow("fetch failed");
        expect(vi.isFakeTimers()).toBe(false);
    });
});
