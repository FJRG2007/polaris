import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: { agentRunner: { findMany: vi.fn(async () => []) } } }));
vi.mock("@/lib/computers/computer-commands", () => ({ sendToRunner: vi.fn(async () => true) }));
vi.mock("@/lib/computers/computer-bus", () => ({ onRunnerLive: vi.fn(), publishRunnerLive: vi.fn(async () => undefined) }));

const { holdsServerTurn, runServerSubscriptionTurn, turnEnv } = await import("@/lib/polar/claude-subscription/server-turns");

type Call = { prompt: string; options: Record<string, unknown> };
type CanUseTool = (name: string, input: Record<string, unknown>, context?: { toolUseID?: string }) => Promise<{ behavior: string }>;

/** A stand-in for the Agent SDK: `script` plays one turn against the options
 *  it was handed. */
function fakeRuntime(script: (call: Call) => AsyncIterable<unknown>, token: string | null = "sk-ant-oat01-token") {
    const calls: Call[] = [];
    return {
        calls,
        deps: {
            token: vi.fn(async () => token),
            prepare: vi.fn(async () => ({
                claudePath: "/opt/claude",
                home: join(tmpdir(), "polaris-server-turns-test"),
                sdk: {
                    query(call: Call) {
                        calls.push(call);
                        return script(call);
                    }
                }
            }))
        }
    };
}

const SUCCESS = { type: "result", subtype: "success", usage: { input_tokens: 10, output_tokens: 2 } };

function input(turnId: string, over: Record<string, unknown> = {}) {
    return {
        userId: "u1",
        turnId,
        model: "sonnet",
        system: "Be brief.",
        messages: [
            { role: "user" as const, text: "Earlier" },
            { role: "assistant" as const, text: "Answer" },
            { role: "user" as const, text: "Now" }
        ],
        effort: null,
        mcp: { url: "https://polaris.example/api/mcp", token: "pct_turn" },
        ...over
    };
}

async function drain(events: AsyncGenerator<unknown>): Promise<unknown[]> {
    const out: unknown[] = [];
    for await (const event of events) out.push(event);
    return out;
}

describe("runServerSubscriptionTurn account", () => {
    it("rests the account whose token Claude refused, and not for any other failure", async () => {
        const refusal = { type: "assistant", error: "authentication_failed", message: { content: [] } };
        let next: unknown = refusal;
        const runtime = fakeRuntime(async function* () {
            yield next;
        });
        const deps = { ...runtime.deps, spending: vi.fn(async () => "row-1"), refused: vi.fn(async () => undefined) };
        await drain(runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-0000000000b1"), deps));
        expect(deps.refused).toHaveBeenCalledWith("row-1");
        deps.refused.mockClear();
        next = { type: "result", subtype: "success", is_error: true, result: "Log in to the registry failed" };
        await drain(runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-0000000000b2"), deps));
        expect(deps.refused).not.toHaveBeenCalled();
    });

    it("spends the token of the account the turn names, and the first by priority when it names none", async () => {
        const runtime = fakeRuntime(async function* () {
            yield SUCCESS;
        });
        await drain(runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-0000000000a1", { account: "home-row" }), runtime.deps));
        expect(runtime.deps.token).toHaveBeenLastCalledWith("u1", "home-row");
        await drain(runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-0000000000a2"), runtime.deps));
        expect(runtime.deps.token).toHaveBeenLastCalledWith("u1", undefined);
    });
});

describe("runServerSubscriptionTurn", () => {
    it("runs Claude Code isolated, with only Polaris's tools and the stored subscription, and streams its answer", async () => {
        const runtime = fakeRuntime(async function* () {
            yield { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hel" } } };
            yield { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "lo" } } };
            yield { type: "assistant", message: { content: [{ type: "text", text: "Hello" }] } };
            yield SUCCESS;
        });
        const events = await drain(runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-000000000001"), runtime.deps));
        expect(events).toEqual([
            { kind: "text", text: "Hel" },
            { kind: "text", text: "lo" },
            { kind: "finish", reason: "stop", usage: { input: 10, output: 2 } }
        ]);
        const [call] = runtime.calls;
        expect(call!.prompt).toBe("<conversation>\nUser: Earlier\n\nAssistant: Answer\n</conversation>\n\nNow");
        const options = call!.options;
        expect(options).toMatchObject({
            pathToClaudeCodeExecutable: "/opt/claude",
            systemPrompt: "Be brief.",
            model: "sonnet",
            tools: [],
            allowedTools: [],
            settingSources: [],
            strictMcpConfig: true,
            persistSession: false,
            mcpServers: { polaris: { type: "http", url: "https://polaris.example/api/mcp", headers: { Authorization: "Bearer pct_turn" } } }
        });
        const env = options.env as Record<string, string>;
        expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe("sk-ant-oat01-token");
        // Nothing of the server's own environment reaches Claude Code.
        expect(Object.keys(env).sort()).toEqual(
            ["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_OAUTH_TOKEN", "DISABLE_ERROR_REPORTING", "DISABLE_TELEMETRY", "DO_NOT_TRACK", "HOME", "PATH"]
        );
        expect(options.cwd).toBe(env.HOME);
    });

    it("parks on an approval and carries on with the person's answer", async () => {
        const turnId = "0190a5f2-2222-7000-8000-000000000002";
        let decided: { behavior: string } | null = null;
        const runtime = fakeRuntime(async function* (call) {
            const canUseTool = call.options.canUseTool as CanUseTool;
            yield { type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_1", name: "mcp__polaris__tasks_create", input: { title: "x" } }] } };
            decided = await canUseTool("mcp__polaris__tasks_create", { title: "x" }, { toolUseID: "toolu_1" });
            yield { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "created" }] } };
            yield SUCCESS;
        });
        const first = await drain(runServerSubscriptionTurn(input(turnId), runtime.deps));
        expect(first[0]).toEqual({ kind: "tool-call", callId: "toolu_1", name: "tasks_create", input: { title: "x" } });
        const approval = first[1] as { kind: string; approvalId: string; callId: string };
        expect(approval).toMatchObject({ kind: "approval", callId: "toolu_1", name: "mcp__polaris__tasks_create" });
        expect(first).toHaveLength(2);
        expect(holdsServerTurn(turnId)).toBe(true);

        const rest = await drain(
            runServerSubscriptionTurn(input(turnId, { mcp: null, resume: { answers: [{ approvalId: approval.approvalId, allow: true }] } }), runtime.deps)
        );
        expect(decided).toMatchObject({ behavior: "allow" });
        expect(rest).toEqual([
            { kind: "tool-result", callId: "toolu_1", output: "created", isError: false },
            { kind: "finish", reason: "stop", usage: { input: 10, output: 2 } }
        ]);
        expect(holdsServerTurn(turnId)).toBe(false);
        expect(runtime.calls).toHaveLength(1);
    });

    it("refuses an answer from somebody else, or for a turn this server does not hold", async () => {
        const turnId = "0190a5f2-2222-7000-8000-000000000003";
        const runtime = fakeRuntime(async function* (call) {
            await (call.options.canUseTool as CanUseTool)("mcp__polaris__notes_create", {}, { toolUseID: "toolu_2" });
            yield SUCCESS;
        });
        const first = await drain(runServerSubscriptionTurn(input(turnId), runtime.deps));
        const approvalId = (first[0] as { approvalId: string }).approvalId;
        const resume = { answers: [{ approvalId, allow: true }] };
        expect(await drain(runServerSubscriptionTurn(input(turnId, { userId: "intruder", resume }), runtime.deps))).toEqual([
            { kind: "error", code: "failed" }
        ]);
        expect(await drain(runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-0000000000ff", { resume }), runtime.deps))).toEqual([
            { kind: "error", code: "failed" }
        ]);
        // The owner can still answer it.
        expect(await drain(runServerSubscriptionTurn(input(turnId, { resume }), runtime.deps))).toEqual([{ kind: "finish", reason: "stop", usage: { input: 10, output: 2 } }]);
    });

    it("says signed-out with no stored subscription, and never starts Claude Code", async () => {
        const runtime = fakeRuntime(async function* () {
            yield SUCCESS;
        }, null);
        expect(await drain(runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-000000000004"), runtime.deps))).toEqual([{ kind: "error", code: "signed-out" }]);
        expect(runtime.deps.prepare).not.toHaveBeenCalled();
        expect(runtime.calls).toHaveLength(0);
    });

    it("says signed-out when the subscription is refused, and not-installed when Claude Code could not be prepared", async () => {
        const refused = fakeRuntime(async function* () {
            yield* [];
            throw new Error("Failed to authenticate. API Error: 401 Invalid bearer token");
        });
        expect(await drain(runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-000000000005"), refused.deps))).toEqual([{ kind: "error", code: "signed-out" }]);

        const missing = fakeRuntime(async function* () {
            yield SUCCESS;
        });
        missing.deps.prepare.mockResolvedValueOnce(null as never);
        expect(await drain(runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-000000000006"), missing.deps))).toEqual([{ kind: "error", code: "not-installed" }]);
    });

    it("cancels Claude Code when the person stops the turn", async () => {
        let aborted = false;
        const runtime = fakeRuntime(async function* (call) {
            const abort = call.options.abortController as AbortController;
            yield { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Working" } } };
            await new Promise<void>((resolve) => abort.signal.addEventListener("abort", () => resolve(), { once: true }));
            aborted = true;
        });
        const controller = new AbortController();
        const events = runServerSubscriptionTurn(input("0190a5f2-2222-7000-8000-000000000007", { signal: controller.signal }), runtime.deps);
        expect((await events.next()).value).toEqual({ kind: "text", text: "Working" });
        const pending = events.next();
        controller.abort();
        expect((await pending).done).toBe(true);
        await vi.waitFor(() => expect(aborted).toBe(true));
    });
});

describe("turnEnv", () => {
    it("refuses a token no environment value may hold", () => {
        expect(turnEnv("sk-ant-oat01-a\nb", "/h")).toBeNull();
        expect(turnEnv("   ", "/h")).toBeNull();
        expect(turnEnv(" sk-ant-oat01-token \n", "/h", "/usr/bin")).toMatchObject({ CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-token", HOME: "/h", PATH: "/usr/bin" });
    });
});
