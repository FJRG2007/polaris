/**
 * POST /api/polar/chat: who may talk to Polar, what a request has to look like,
 * and what happens when the model reaches for a tool that changes something.
 *
 * The model is the AI SDK's own mock, streaming real parts through the real
 * `streamText`, so the approval a write tool waits for is the SDK's, not a
 * stand-in for it.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { MockLanguageModelV4 } from "ai/test";
import { tool, type LanguageModelV4StreamPart, type UIMessage } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetPolarRuns, stopPolarRun } from "@/lib/polar/runs";

const USER = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Ada",
    isAdmin: false,
    viewingAs: null
};
const THREAD = "22222222-2222-4222-8222-222222222222";

const state = {
    user: USER as typeof USER | { viewingAs: string } | "anonymous",
    limited: false,
    resolved: "ok" as "ok" | "no_key" | "unknown_model" | "retired-then-ok",
    owned: true,
    parts: [] as LanguageModelV4StreamPart[],
    executed: [] as string[],
    saved: [] as unknown[],
    asked: [] as unknown[],
    titled: [] as unknown[][],
    suggested: [] as unknown[][],
    suggestions: true,
    resolveCalls: 0,
    ensured: [] as unknown[][],
    signals: [] as unknown[],
    source: "own" as "own" | "instance",
    helperSource: null as null | "own" | "instance",
    hit: null as null | { used: number; amount: number; period: string },
    recorded: [] as unknown[],
    web: true,
    lockdown: false,
    commands: false,
    enigma: false,
    models: [] as MockLanguageModelV4[],
    unreadable: null as string | null,
    failWith: null as null | { statusCode: number; message: string },
    prompts: [] as unknown[],
    goalsSet: [] as unknown[][],
    /** The person's connectors, as the store answers them. */
    connectors: [] as unknown[],
    /** Whether the chosen model refuses, so the router hands the turn on. */
    fallback: false,
    /** Every model the router asked, the refusing one included. */
    refused: [] as MockLanguageModelV4[],
    /** While set, the model answers only once it settles: an answer still on
     *  its way, however long the route takes to reach the next request. */
    hold: null as null | Promise<void>,
    /** The permissions `sessionCan` grants. */
    permissions: new Set<string>()
};

vi.mock("@/lib/polar/skills/store", () => ({
    enabledSkills: async () => [],
    agentSkills: async () => []
}));
vi.mock("@/lib/polar/skills/override-store", () => ({
    effectiveUpstreamSkills: async (_userId: string, enigma: readonly unknown[]) => ({
        builtins: [],
        enigma: [...enigma]
    })
}));
vi.mock("@/lib/agents/agent-defaults-service", () => ({
    ownEnigma: async () => ({
        own: {},
        resolved: { enabled: state.enigma, skillsOff: ["ci-policy"] }
    })
}));
vi.mock("@/lib/polar/skills/enigma-catalogue", () => ({
    enigmaCatalogue: async () => ({
        version: "1.0.0",
        available: true,
        commands: [
            {
                name: "recap",
                description: "Sum up.",
                argumentHint: null,
                instructions: "Sum up: $ARGUMENTS",
                chat: true
            },
            {
                name: "gate",
                description: "Gate.",
                argumentHint: null,
                instructions: "Run it.",
                chat: false
            }
        ],
        skills: [
            {
                name: "git-policy",
                description: "Commits and branches.",
                instructions: "Commit small."
            },
            { name: "ci-policy", description: "Pipelines.", instructions: "Cache by hash." }
        ]
    })
}));
vi.mock("@/lib/polar/agents/store", () => ({
    polarThreadAgent: async () => null,
    listAgents: async () => []
}));
vi.mock("@/lib/polar/subagents/store", () => ({ takeFinishedBackground: async () => [] }));
vi.mock("@/lib/polar/agents/defaults", () => ({ polarAgentDefault: async () => null }));
// A model picked by hand reads the person's routing (`pinnedFallsBack`); the
// real store would wait on a database this suite does not have.
vi.mock("@/lib/polar/router/store", async () => ({
    polarRouting: async () => (await import("@/lib/polar/routing")).POLAR_ROUTING_DEFAULTS
}));
// Lockdown mode (Account > Security), read straight from the account's row.
vi.mock("@polaris/auth", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@polaris/auth")>()),
    polarLockdownOn: async () => state.lockdown
}));
vi.mock("@/lib/polar/access", async () => ({
    ...(await (await import("./fixtures/open-polar-access")).openPolarAccess()),
    polarAccessFor: async () => ({ use: true, spend: true, web: state.web, connectors: true })
}));
vi.mock("@/lib/polar/custom-tools/runtime", () => ({
    polarCustomTools: async () => ({ tools: {}, approval: {}, described: {} })
}));
vi.mock("@/lib/polar/custom-tools/plugins", () => ({ dispatchPluginEvent: async () => 0 }));
// Nobody here has hooks of their own (`user-hooks/chat.ts` has its own tests).
vi.mock("@/lib/polar/user-hooks/chat", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/polar/user-hooks/chat")>()),
    chatHooks: async () => null
}));
// Running commands on a server needs deploy.manage; nobody here has it unless a
// test says so, and the tool behind it is a stand-in that never opens SSH.
// Nobody here has a computer paired, so nothing is controlled or written down.
vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/polar/computer-tools", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/polar/computer-tools")>()),
    controllableComputers: async () => []
}));
vi.mock("@/lib/session", () => ({
    sessionCan: async (_user: unknown, permission: string) =>
        state.commands || state.permissions.has(permission)
}));
vi.mock("@/lib/polar/server-command-tools", () => ({
    polarServerTools: async () => ({
        run_server_command: tool({
            description: "Runs a command on the bound server",
            inputSchema: z.object({ command: z.string() }),
            execute: async () => ({ ok: true, text: "" })
        })
    }),
    serverCommandApprovalFor: () => ({})
}));
vi.mock("@/lib/polar/connectors/store", () => ({
    ownConnectors: async () => state.connectors,
    connectorPolicy: async () => ({ who: "everyone", hosts: [], privateNetwork: false }),
    setToolPolicy: async () => true
}));
vi.mock("@/lib/polar/usage", () => ({
    routeRecord: () => ({ keyId: null, fellBack: null }),
    answerUsage: (usage?: { inputTokens?: number; outputTokens?: number }) => ({
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        costUsd: null
    }),
    stepContext: () => ({}),
    answerTiming: () => ({ firstTokenMs: null, answerMs: 0 }),
    recordPolarToolUse: async () => undefined,
    polarLimitReached: async () => state.hit,
    recordPolarUsage: async (entry: unknown) => void state.recorded.push(entry)
}));

vi.mock("@/lib/api-session", () => ({
    apiUser: async () =>
        state.user === "anonymous"
            ? NextResponse.json({ error: "unauthorized" }, { status: 401 })
            : { ...USER, ...(state.user as object) }
}));
// The repository tools ask for a linked GitHub account; nobody here has one.
vi.mock("@/lib/github-access", () => ({ githubTokenForUser: async () => null }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: !state.limited }) }));
vi.mock("@/lib/polar/attachments", () => ({
    inlinePolarFiles: async (
        _user: string,
        messages: unknown,
        _option: unknown,
        out: { name: string; reason: string }[]
    ) => {
        if (state.unreadable) out.push({ name: state.unreadable, reason: "type" });
        return messages;
    }
}));
vi.mock("@/lib/polar/memory", () => ({
    MEMORY_APPROVAL: { polar_remember: "user-approval", polar_update_memory: "user-approval" },
    polarMemoryEnabled: async () => true,
    polarMemoryPrompt: async () => "",
    polarMemoryTools: () => ({})
}));
vi.mock("@/lib/polar/threads", () => ({
    ensurePolarThread: async (...args: unknown[]) => {
        state.ensured.push(args);
        return state.owned ? { temporary: false, projectId: null } : null;
    },
    polarThreadInstructions: async () => null,
    // A question is kept as it is asked (`saved` holds only finished turns).
    savePolarMessages: async (...args: unknown[]) => {
        const list = args[2] as UIMessage[];
        (list.at(-1)?.role === "user" ? state.asked : state.saved).push(args);
    }
}));
vi.mock("@/lib/polar/run-notices", () => ({ noticePolarRunEnd: async () => undefined }));
// No chat here has a /goal (`goal-route.test.ts` covers the ones that do).
vi.mock("@/lib/polar/goal-store", () => ({
    polarGoal: async () => null,
    setPolarGoal: async (...args: unknown[]) => {
        state.goalsSet.push(args);
        return null;
    },
    savePolarGoal: async () => false
}));
// Today's rules: the gate leaves every call to the tool's own approval.
vi.mock("@/lib/polar/permission-store", () => ({
    permissionState: vi.fn(async () => ({ mode: "ask", categories: [], rules: [] })),
    saveDomainRule: vi.fn(async () => "invalid")
}));
vi.mock("@/lib/polar/titles", () => ({
    startPolarTitle: (...args: unknown[]) => void state.titled.push(args)
}));
vi.mock("@/lib/polar/preferences", () => ({
    polarPreferences: async () => ({ suggestions: state.suggestions, helperModel: null })
}));
vi.mock("@/lib/polar/suggestions", () => ({
    startPolarSuggestion: (...args: unknown[]) => void state.suggested.push(args)
}));

/** The first step streams `state.parts`; any step after a tool ran just answers. */
function model() {
    let step = 0;
    const mock = new MockLanguageModelV4({
        doStream: async (options: { prompt: unknown }) => {
            state.prompts.push(options.prompt);
            if (state.hold) await state.hold;
            if (state.failWith)
                throw Object.assign(new Error(state.failWith.message), state.failWith);
            return {
                stream: new ReadableStream({
                    start(controller) {
                        for (const part of step++ === 0 ? state.parts : says("Here you go."))
                            controller.enqueue(part);
                        controller.close();
                    }
                })
            };
        }
    });
    state.models.push(mock);
    return mock;
}

/**
 * With `state.fallback`, the real router in front of `answering`: a chosen
 * model that is overloaded, then `answering` standing in for it.
 */
async function routed(answering: MockLanguageModelV4) {
    const { routeMiddleware } = await import("@/lib/polar/router/chain");
    const { wrapLanguageModel } = await import("ai");
    const overloaded = new MockLanguageModelV4({
        doStream: async () => {
            throw Object.assign(new Error("Overloaded"), {
                statusCode: 529,
                responseBody: JSON.stringify({
                    type: "error",
                    error: { type: "overloaded_error", message: "Overloaded" }
                })
            });
        }
    });
    state.refused.push(overloaded);
    const step = (target: MockLanguageModelV4, provider: string) => ({
        model: () => target as never,
        modelId: provider,
        provider,
        free: false,
        reasoning: false,
        routeReasoning: "inherit" as const
    });
    return wrapLanguageModel({
        model: overloaded,
        middleware: routeMiddleware([step(overloaded, "mistral"), step(answering, "openrouter")], {
            sleep: async () => undefined
        })
    });
}

const OPTION = {
    provider: "anthropic",
    providerName: "Anthropic",
    model: "m-1",
    name: "M 1",
    reasoning: false,
    inputs: [],
    attachments: true
};

vi.mock("@/lib/polar/models", () => ({
    // The stand-in is covered on its own (`stand-in.test.ts`): here every
    // call is answered by the model chosen.
    answeredBy: <T>(resolved: T) => resolved,
    failedTurn: (resolved: { option: unknown; credential: unknown }) => ({
        option: resolved.option,
        credential: resolved.credential,
        tried: []
    }),
    withStandIn: <T>(resolved: T) => resolved,
    passedOverProviders: () => [],
    followedBy: <T>(_user: string, resolved: T) => resolved,
    sameModelElsewhere: async () => null,
    rememberRefusal: () => {},
    polarModelOptions: async () => [
        { provider: "anthropic", models: [{ provider: "anthropic", model: "m-1" }] }
    ],
    reasoningFor: () => undefined,
    resolvePolarModel: async (
        _user: string,
        choice: { model: string; intelligence?: string },
        signals?: unknown
    ) => {
        state.resolveCalls++;
        state.signals.push(signals);
        if (state.resolved === "no_key") return "no_key";
        if (state.resolved === "unknown_model") return "unknown_model";
        if (state.resolved === "retired-then-ok" && choice.model === "retired")
            return "unknown_model";
        return {
            model: state.fallback ? await routed(model()) : model(),
            option: OPTION,
            credential: {
                source:
                    choice.intelligence === "fast"
                        ? (state.helperSource ?? state.source)
                        : state.source,
                provider: OPTION.provider
            }
        };
    }
}));

vi.mock("@/lib/mcp/catalog", () => ({ mcpSearchProviders: async () => [] }));
vi.mock("@/lib/polar/tools", () => ({
    polarTools: async () => ({
        tools: {
            read_tasks: tool({
                description: "Lists tasks",
                inputSchema: z.object({}),
                execute: async () => {
                    state.executed.push("read_tasks");
                    return { ok: true, text: "none" };
                }
            }),
            delete_task: tool({
                description: "Deletes a task",
                inputSchema: z.object({ id: z.string() }),
                execute: async () => {
                    state.executed.push("delete_task");
                    return { ok: true, text: "deleted" };
                }
            }),
            mail_send: tool({
                description: "Sends an email",
                inputSchema: z.object({ to: z.string() }),
                execute: async () => {
                    state.executed.push("mail_send");
                    return { ok: true, text: "sent" };
                }
            })
        },
        approval: { delete_task: "user-approval", mail_send: "user-approval" },
        described: {
            read_tasks: {
                title: "List tasks",
                category: "polaris",
                writes: false,
                destructive: false
            },
            mail_send: {
                title: "Send an email",
                category: "polaris",
                writes: true,
                destructive: false
            }
        },
        // Core tools, so every turn sends them whatever the screen.
        catalog: [
            { name: "read_tasks", description: "Lists tasks", category: "polaris" },
            { name: "delete_task", description: "Deletes a task", category: "polaris" },
            { name: "mail_send", description: "Sends an email", category: "polaris" }
        ],
        call: async (name: string) => {
            state.executed.push(name);
            return { ok: true, text: "Task T-1: write the report" };
        }
    })
}));

const route = await import("../../src/app/api/polar/chat/route");

const USAGE = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 }
};

function says(text: string): LanguageModelV4StreamPart[] {
    return [
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: text },
        { type: "text-end", id: "t" },
        { type: "finish", usage: USAGE, finishReason: { unified: "stop", raw: "stop" } }
    ];
}

function calls(toolName: string, input: object): LanguageModelV4StreamPart[] {
    return [
        { type: "stream-start", warnings: [] },
        { type: "tool-call", toolCallId: "call-1", toolName, input: JSON.stringify(input) },
        { type: "finish", usage: USAGE, finishReason: { unified: "tool-calls", raw: "tool_use" } }
    ];
}

/** A conversation in which discovery already loaded both of Polaris's tools:
 *  only the discovery tools are sent until something loads a tool. */
const LOADED = [
    { id: "u0", role: "user", parts: [{ type: "text", text: "What can you do with tasks?" }] },
    {
        id: "a0",
        role: "assistant",
        parts: [
            {
                type: "tool-find_tools",
                toolCallId: "find-1",
                state: "output-available",
                input: { names: ["read_tasks", "delete_task"] },
                output: {
                    tools: [
                        { name: "read_tasks", description: "Lists tasks" },
                        { name: "delete_task", description: "Deletes a task" }
                    ]
                }
            }
        ]
    },
    { id: "u1", role: "user", parts: [{ type: "text", text: "Tidy my tasks" }] }
];

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        threadId: THREAD,
        messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Tidy my tasks" }] }],
        choice: {
            kind: "language",
            provider: "anthropic",
            model: "m-1",
            intelligence: "balanced",
            payer: null
        },
        context: { route: "/tasks", title: "Tasks" },
        ...overrides
    };
}

function post(payload: unknown): Promise<Response> {
    return route.POST(
        new Request("https://polaris.test/api/polar/chat", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: typeof payload === "string" ? payload : JSON.stringify(payload)
        })
    );
}

beforeEach(() => {
    state.user = USER;
    state.permissions = new Set(["translate.use"]);
    state.enigma = false;
    state.limited = false;
    state.resolved = "ok";
    state.source = "own";
    state.helperSource = null;
    state.hit = null;
    state.recorded = [];
    state.owned = true;
    state.parts = says("Done.");
    state.executed = [];
    state.saved = [];
    state.asked = [];
    resetPolarRuns();
    state.titled = [];
    state.suggested = [];
    state.suggestions = true;
    state.resolveCalls = 0;
    state.ensured = [];
    state.signals = [];
    state.web = true;
    state.lockdown = false;
    state.commands = false;
    state.models = [];
    state.unreadable = null;
    state.failWith = null;
    state.prompts = [];
    state.goalsSet = [];
    state.connectors = [];
    state.fallback = false;
    state.refused = [];
    state.hold = null;
});

/** The messages a turn saved, from its savePolarMessages call. */
function savedTurn(at = 0): UIMessage[] {
    return (state.saved[at] as [string, string, UIMessage[]])[2];
}

describe("who may talk to Polar", () => {
    it("turns away a request with no session", async () => {
        state.user = "anonymous";
        expect((await post(body())).status).toBe(401);
    });

    it("refuses an administrator viewing as somebody else", async () => {
        state.user = { viewingAs: "someone-else" };
        const answer = await post(body());
        expect(answer.status).toBe(403);
        expect(await answer.json()).toEqual({ error: "view_as" });
    });

    it("slows down a person sending too fast", async () => {
        state.limited = true;
        expect((await post(body())).status).toBe(429);
    });

    it("answers a thread that belongs to somebody else as not found", async () => {
        state.owned = false;
        expect((await post(body())).status).toBe(404);
    });
});

describe("what a request has to look like", () => {
    it.each([
        ["not JSON", "{"],
        ["a thread id that is not a uuid", body({ threadId: "abc" })],
        ["no messages", body({ messages: [] })],
        ["a message that is not a UI message", body({ messages: [{ hello: "world" }] })],
        ["a page route with a query string", body({ context: { route: "/tasks?token=x" } })],
        [
            "an unknown intelligence",
            body({ choice: { provider: "anthropic", model: "m-1", intelligence: "huge" } })
        ],
        ["an unknown way to answer again", body({ refine: "funnier" })]
    ])("refuses %s", async (_name, payload) => {
        const answer = await post(payload);
        expect(answer.status).toBe(400);
        expect(state.resolveCalls).toBe(0);
    });

    it("says so when there is no key to spend", async () => {
        state.resolved = "no_key";
        const answer = await post(body());
        expect(answer.status).toBe(409);
        expect(await answer.json()).toEqual({ error: "no_key" });
    });

    it("answers with the first available model when the chosen one was retired", async () => {
        state.resolved = "retired-then-ok";
        const answer = await post(
            body({
                choice: {
                    provider: "anthropic",
                    model: "retired",
                    intelligence: "balanced",
                    payer: null
                }
            })
        );
        expect(answer.status).toBe(200);
        const text = await answer.text();
        expect(text).toContain('"fellBackFrom":"retired"');
    });

    it("keeps the thread's model for a command's turn, and stores it otherwise", async () => {
        await (await post(body({ remember: false }))).text();
        expect(state.ensured[0]?.[3]).toBeNull();
        await (await post(body())).text();
        expect(state.ensured[1]?.[3]).toMatchObject({ provider: "anthropic", model: "m-1" });
    });

    it("hands the model resolver what the turn carries, for Automatic", async () => {
        await (await post(body())).text();
        expect(state.signals[0]).toEqual({
            files: 0,
            tools: false,
            contextChars: "Tidy my tasks".length,
            lastChars: "Tidy my tasks".length,
            // Every chat turn offers tools, so it keeps off models too small to call them.
            agentic: true
        });
    });

    it("answers a turn on the shared key past an administrator's ceiling with why, and keeps it", async () => {
        state.source = "instance";
        state.hit = { used: 120, amount: 100, period: "day" };
        const answer = await post(body());
        const text = await answer.text();
        expect(text).toContain('"type":"data-polar-failure"');
        expect(state.prompts).toEqual([]);
        expect(state.ensured).toHaveLength(1);
        const [question, reply] = savedTurn();
        expect(question?.id).toBe("u1");
        expect(reply?.role).toBe("assistant");
        expect(reply?.id).toBeTruthy();
        expect(text).toContain(`"messageId":"${reply?.id}"`);
        expect(reply?.parts).toContainEqual({
            type: "data-polar-failure",
            data: { code: "usage_limit", used: 120, amount: 100, period: "day" }
        });
    });

    it("keeps the chat's goal when the turn setting a new one is refused", async () => {
        state.source = "instance";
        state.hit = { used: 120, amount: 100, period: "day" };
        const goal = {
            messages: [
                {
                    id: "u1",
                    role: "user",
                    parts: [{ type: "text", text: "all tests pass" }],
                    metadata: { goal: "set" }
                }
            ]
        };
        await (await post(body(goal))).text();
        expect(state.goalsSet).toEqual([]);
        state.hit = null;
        await (await post(body(goal))).text();
        expect(state.goalsSet).toEqual([[USER.id, THREAD, "all tests pass"]]);
    });

    it("keeps a turn whose file the model could not read, with the file's name", async () => {
        state.unreadable = "scan.tiff";
        const text = await (await post(body())).text();
        expect(text).toContain("scan.tiff");
        expect(state.prompts).toEqual([]);
        expect(savedTurn()[1]?.parts).toContainEqual({
            type: "data-polar-failure",
            data: { code: "file_unreadable", name: "scan.tiff", reason: "type" }
        });
    });

    it("keeps a provider's refusal in the answer it cut short", async () => {
        state.failWith = { statusCode: 402, message: "payment required" };
        const text = await (await post(body())).text();
        expect(text).toContain('"type":"error"');
        const reply = savedTurn().at(-1);
        expect(reply?.role).toBe("assistant");
        expect(reply?.id).toBeTruthy();
        expect(reply?.parts).toContainEqual({
            type: "data-polar-failure",
            data: {
                code: "provider",
                kind: "credit",
                provider: "Anthropic",
                slug: "anthropic",
                payer: "own",
                // The model that refused, and on the reader's own key what
                // the provider said (BUG-0309).
                model: "M 1",
                said: "payment required",
                // Picked by hand with fallback off (the default): the failure says only that model was asked.
                keptToPick: true
            }
        });
    });

    it("never hands the model a stored failure, nor an answer that was only one", async () => {
        const failure = {
            type: "data-polar-failure",
            data: { code: "file_unreadable", name: "a" }
        };
        await (
            await post(
                body({
                    messages: [
                        { id: "u0", role: "user", parts: [{ type: "text", text: "Read this" }] },
                        { id: "a0", role: "assistant", parts: [{ type: "step-start" }, failure] },
                        { id: "u1", role: "user", parts: [{ type: "text", text: "Tidy my tasks" }] }
                    ]
                })
            )
        ).text();
        const prompt = JSON.stringify(state.prompts[0]);
        expect(prompt).not.toContain("data-polar-failure");
        expect((state.prompts[0] as { role: string }[]).map((entry) => entry.role)).toEqual([
            "system",
            "user",
            "user"
        ]);
    });

    it("never caps a person's own key", async () => {
        state.hit = { used: 120, amount: 100, period: "day" };
        const answer = await post(body());
        expect(answer.status).toBe(200);
    });

    it("puts what the answer spent on it and in the ledger", async () => {
        const answer = await post(body());
        const text = await answer.text();
        expect(text).toMatch(/"usage":\{"inputTokens":\d+,"outputTokens":\d+/);
        // An earlier test's answer, never read, still finishes on its own and
        // records too: this one is found by its id.
        const id = /"type":"start"[^\n]*?"messageId":"([^"]+)"/.exec(text)?.[1];
        const mine = () =>
            state.recorded.filter((entry) => (entry as { messageId?: string }).messageId === id);
        await vi.waitFor(() => expect(mine()).toHaveLength(1));
        expect(mine()[0]).toMatchObject({ payer: "own", threadId: THREAD });
    });

    it("counts a stopped answer by estimate", async () => {
        let release = () => {};
        state.hold = new Promise<void>((resolve) => (release = resolve));
        const answer = await post(body());
        await vi.waitFor(() => expect(state.prompts).toHaveLength(1));
        expect(stopPolarRun(USER.id, THREAD)).toBe(true);
        release();
        await answer.text();
        await vi.waitFor(() =>
            expect(state.recorded).toContainEqual(
                expect.objectContaining({ usage: expect.objectContaining({ inputTokens: expect.any(Number) }) })
            )
        );
        const [entry] = state.recorded as { usage: { inputTokens: number } }[];
        expect(entry!.usage.inputTokens).toBeGreaterThan(0);
    });

    it("streams an answer and saves the turn", async () => {
        const answer = await post(body());
        expect(answer.status).toBe(200);
        const text = await answer.text();
        expect(text).toContain("Done.");
        // How long the turn worked, for the line its steps fold into.
        expect(text).toMatch(/"workedMs":\d+/);
        expect(state.saved).toHaveLength(1);
    });

    it("saves the answer under the id the screen is told, so a reload finds it", async () => {
        const text = await (await post(body())).text();
        const start = /"type":"start"[^\n]*?"messageId":"([^"]+)"/.exec(text);
        expect(start?.[1]).toBeTruthy();
        const [, , finished] = state.saved[0] as [string, string, UIMessage[]];
        const answer = finished.at(-1);
        expect(answer?.role).toBe("assistant");
        expect(answer?.id).toBe(start?.[1]);
    });

    it("gives every answer an id of its own", async () => {
        await (await post(body())).text();
        await (await post(body())).text();
        const ids = state.saved.map(
            (entry) => (entry as [string, string, UIMessage[]])[2].at(-1)?.id
        );
        expect(ids[0]).not.toBe(ids[1]);
    });

    it("keeps the answer's id when a turn continues it", async () => {
        const text = await (
            await post(
                body({
                    messages: [
                        {
                            id: "u1",
                            role: "user",
                            parts: [{ type: "text", text: "Tidy my tasks" }]
                        },
                        { id: "a1", role: "assistant", parts: [{ type: "text", text: "Sure." }] }
                    ]
                })
            )
        ).text();
        expect(text).toContain('"messageId":"a1"');
        const [, , finished] = state.saved[0] as [string, string, UIMessage[]];
        expect(finished.map((message) => message.id)).toEqual(["u1", "a1"]);
    });

    it("asks for the thread's title once the reply has finished, not before", async () => {
        const answer = await post(body());
        expect(state.titled).toHaveLength(0);
        expect(await answer.text()).toContain("Done.");
        expect(state.titled).toHaveLength(1);
        const [userId, threadId, , finished] = state.titled[0] as [
            string,
            string,
            unknown,
            UIMessage[]
        ];
        expect([userId, threadId]).toEqual([USER.id, THREAD]);
        expect(finished.map((message) => message.role)).toEqual(["user", "assistant"]);
        const chosen = (await (state.titled[0]![2] as Promise<{ model: unknown }>)) ?? null;
        expect(chosen?.model).toBeTruthy();
    });

    it("names the thread on the chat's own model once the shared key's ceiling is reached", async () => {
        state.helperSource = "instance";
        state.hit = { used: 10, amount: 10, period: "month" };
        await (await post(body())).text();
        const chosen = await (state.titled[0]![2] as Promise<{ model: unknown }>);
        expect(chosen.model).toBe(state.models[0]);
    });

    it("names the thread on the helper model while the shared key has room", async () => {
        state.helperSource = "instance";
        await (await post(body())).text();
        const chosen = await (state.titled[0]![2] as Promise<{ model: unknown }>);
        expect(state.models.length).toBeGreaterThan(1);
        expect(chosen.model).not.toBe(state.models[0]);
    });

    it("starts a suggested next message on the helper model after the reply", async () => {
        await (await post(body())).text();
        expect(state.suggested).toHaveLength(1);
        const [userId, threadId, finished, helper] = state.suggested[0] as [
            string,
            string,
            UIMessage[],
            Promise<{ source: string } | null>
        ];
        expect([userId, threadId]).toEqual([USER.id, THREAD]);
        expect(finished.at(-1)?.role).toBe("assistant");
        expect((await helper)?.source).toBe("automatic");
    });

    it("gives the suggestion no model when the person switched suggestions off", async () => {
        state.suggestions = false;
        await (await post(body())).text();
        const helper = state.suggested[0]![3] as Promise<unknown>;
        expect(await helper).toBeNull();
    });
});

describe("tools", () => {
    it("runs a read tool without asking", async () => {
        state.parts = calls("read_tasks", {});
        const text = await (await post(body({ messages: LOADED }))).text();
        expect(state.executed).toEqual(["read_tasks"]);
        expect(text).not.toContain("tool-approval-request");
        expect(text).toContain("Here you go.");
    });

    it("stops a write tool at an approval and does not run it", async () => {
        state.parts = calls("delete_task", { id: "ENG-1" });
        const text = await (await post(body({ messages: LOADED }))).text();
        expect(text).toContain("tool-approval-request");
        expect(state.executed).toEqual([]);
    });
});

describe("an answered approval", () => {
    /** The turn that stopped at the card, as the chat sends it back once answered. */
    async function answered(approved: boolean): Promise<UIMessage[]> {
        state.parts = calls("delete_task", { id: "T-1" });
        await (await post(body({ messages: LOADED }))).text();
        const reply = savedTurn().at(-1)!;
        const parts = reply.parts.map((part) =>
            part.type === "tool-delete_task"
                ? {
                      ...part,
                      state: "approval-responded",
                      approval: { ...(part as { approval: { id: string } }).approval, approved }
                  }
                : part
        );
        state.parts = says("Done.");
        state.saved = [];
        state.prompts = [];
        return [...LOADED, { ...reply, parts }] as UIMessage[];
    }

    /** The results the model was handed for the call. */
    const results = () =>
        (state.prompts[0] as { role: string; content: { type: string; toolCallId?: string }[] }[])
            .filter((message) => message.role === "tool")
            .flatMap((message) => message.content)
            .filter((part) => part.type === "tool-result" && part.toolCallId === "call-1");

    it("runs an approved call once, and not again on the next turn", async () => {
        const messages = await answered(true);
        expect(state.executed).toEqual([]);
        await (await post(body({ messages }))).text();
        expect(state.executed).toEqual(["delete_task"]);
        expect(results()).toEqual([
            expect.objectContaining({
                output: { type: "json", value: { ok: true, text: "deleted" } }
            })
        ]);
        const reply = savedTurn().at(-1)!;
        expect(reply.parts).toContainEqual(
            expect.objectContaining({ type: "tool-delete_task", state: "output-available" })
        );

        const next = { id: "u2", role: "user", parts: [{ type: "text", text: "Thanks" }] };
        await (await post(body({ messages: [...LOADED, reply, next] }))).text();
        expect(state.executed).toEqual(["delete_task"]);
    });

    it("never runs a denied call, and tells the model it was denied", async () => {
        const messages = await answered(false);
        await (await post(body({ messages }))).text();
        expect(state.executed).toEqual([]);
        expect(results()).toEqual([
            expect.objectContaining({
                output: expect.objectContaining({ type: "execution-denied" })
            })
        ]);
    });

    it("does not run a call approved on a card the person wrote past", async () => {
        const next = { id: "u2", role: "user", parts: [{ type: "text", text: "Never mind" }] };
        const messages = [...(await answered(true)), next];
        await (await post(body({ messages }))).text();
        expect(state.executed).toEqual([]);
    });
});

describe("connector tools", () => {
    const STRIPE = {
        row: {
            id: "0190a000-0000-7000-8000-000000000009",
            ownerId: USER.id,
            name: "Stripe",
            url: "https://mcp.stripe.com",
            enabled: true,
            policies: {},
            tools: [
                {
                    name: "stripe_api_search",
                    title: "Search the Stripe API",
                    description: "Find the API operation for an intent, such as listing payouts.",
                    inputSchema: {
                        type: "object",
                        properties: { intent: { type: "string" } },
                        required: ["intent"]
                    },
                    readOnly: true,
                    destructive: false
                }
            ]
        },
        secret: null
    };
    const NAME = "mcp_stripe__stripe_api_search";

    /** The tool names each model that was asked was offered on its first
     *  call, in the order the router asked them. */
    async function offeredBy(payload: Record<string, unknown>): Promise<string[][]> {
        await (await post(payload)).text();
        return [...state.refused, ...state.models]
            .filter((model) => model.doStreamCalls.length > 0)
            .map((model) => (model.doStreamCalls[0]!.tools ?? []).map((entry) => entry.name));
    }

    /** A conversation in which find_tools already loaded the connector's tool. */
    const loadedConnector = () => [
        { id: "u0", role: "user", parts: [{ type: "text", text: "Payouts?" }] },
        {
            id: "a0",
            role: "assistant",
            parts: [
                {
                    type: "tool-find_tools",
                    toolCallId: "find-1",
                    state: "output-available",
                    input: { names: [NAME] },
                    output: { tools: [{ name: NAME, description: "x" }] }
                }
            ]
        },
        { id: "u1", role: "user", parts: [{ type: "text", text: "Tidy my tasks" }] }
    ];

    it("sends a connector's tools once discovery loads them, and names the service in the prompt", async () => {
        state.connectors = [STRIPE];
        const [first] = await offeredBy(body());
        // Discovery, not the catalog: a person with hundreds of connector
        // tools is not sent every schema on every request.
        expect(first).toContain("find_tools");
        expect(first).not.toContain(NAME);
        state.models.length = 0;
        const [loaded] = await offeredBy(body({ messages: loadedConnector() }));
        expect(loaded).toContain(NAME);
        const prompt = JSON.stringify(state.prompts.at(-1));
        expect(prompt).toContain("outside services to Polar: Stripe.");
    });

    it("keeps them when the chosen model refuses and another answers the turn", async () => {
        state.connectors = [STRIPE];
        state.fallback = true;
        const asked = await offeredBy(body({ messages: loadedConnector() }));
        expect(asked).toHaveLength(2);
        const [refused, standIn] = asked;
        expect(refused).toContain(NAME);
        // The model that actually answered was offered them too.
        expect(standIn).toContain(NAME);
    });

    it("lets find_tools turn them up by the service's name", async () => {
        state.connectors = [STRIPE];
        state.parts = calls("find_tools", { query: "stripe payouts" });
        const text = await (await post(body())).text();
        expect(text).toContain(NAME);
    });

    it("sends none, and says nothing of them, while the person left connectors off", async () => {
        state.connectors = [STRIPE];
        const [first] = await offeredBy(body({ connectors: false }));
        expect(first).not.toContain(NAME);
        const prompt = JSON.stringify(state.prompts.at(-1));
        expect(prompt).not.toContain("outside services");
    });

    it("leaves out a connector the person switched off as a server", async () => {
        state.connectors = [STRIPE];
        const [first] = await offeredBy(body({ serversOff: ["connector:Stripe"] }));
        expect(first).not.toContain(NAME);
    });
});

describe("Polar on the web", () => {
    /** The tool names the model was offered on the first step of the turn. */
    async function offered(payload: Record<string, unknown>): Promise<string[]> {
        await (await post(payload)).text();
        const call = state.models[0]?.doStreamCalls[0];
        return (call?.tools ?? []).map((entry) => entry.name).sort();
    }

    it("loads the forecast again in a chat that once built an automation", async () => {
        state.parts = calls("find_tools", { query: "weather forecast" });
        const said = (id: string, role: string, text: string) => ({
            id,
            role,
            parts: [{ type: "text", text }]
        });
        const messages = [
            said("u0", "user", "Create an automation that turns off the lights"),
            said("a0", "assistant", "Done."),
            said("u1", "user", "What is the weather tomorrow?")
        ];
        expect(await offered(body({ messages }))).not.toContain("polar_weather");
        const second = state.models[0]!.doStreamCalls[1]!.tools ?? [];
        expect(second.map((entry) => entry.name)).toContain("polar_weather");
    });

    it("adds nothing of Enigma while it is off", async () => {
        expect(await offered(body())).not.toContain("use_skill");
        const prompt = JSON.stringify(state.prompts.at(-1));
        expect(prompt).not.toContain("git-policy");
        expect(prompt).not.toContain("Enigma");
    });

    it("lists Enigma's skills, minus the ones switched off, while Enigma is on", async () => {
        state.enigma = true;
        expect(await offered(body())).toContain("use_skill");
        const prompt = JSON.stringify(state.prompts.at(-1));
        expect(prompt).toContain("git-policy: Commits and branches.");
        expect(prompt).not.toContain("ci-policy");
        expect(prompt).not.toContain("Commit small.");
    });

    it("loads Enigma's chat-runnable commands like skills, never one that needs a checkout", async () => {
        state.enigma = true;
        await offered(body());
        const prompt = JSON.stringify(state.prompts.at(-1));
        expect(prompt).toContain("recap: /recap: Sum up.");
        expect(prompt).not.toContain("gate");
    });

    it("offers the provider's own search and the page reader when the web is allowed", async () => {
        const names = await offered(body());
        expect(names).toContain("web_search");
        expect(names).toContain("read_page");
        const search = state.models[0]!.doStreamCalls[0]!.tools!.find(
            (entry) => entry.name === "web_search"
        );
        expect(search?.type).toBe("provider");
    });

    it("offers the provider's own search on a turn Automatic routed to that provider", async () => {
        const names = await offered(
            body({
                choice: {
                    kind: "language",
                    provider: "auto",
                    model: "auto",
                    intelligence: "balanced",
                    payer: null
                }
            })
        );
        expect(names).toContain("web_search");
        expect(names).not.toContain("search_web");
    });

    it("offers no web tool once an administrator turns the web off", async () => {
        state.web = false;
        const names = await offered(body({ messages: LOADED }));
        expect(names).not.toContain("web_search");
        expect(names).not.toContain("read_page");
        expect(names).not.toContain("search_web");
        expect(names).toContain("read_tasks");
    });

    it("offers nothing that reaches outside Polaris under lockdown mode, and says why", async () => {
        state.lockdown = true;
        const names = await offered(body({ messages: LOADED }));
        expect(names.filter((name) => /web|page|repo_|browser|weather/.test(name))).toEqual([]);
        expect(names).toContain("read_tasks");
        const system = JSON.stringify(state.models[0]!.doStreamCalls[0]!.prompt[0]);
        expect(system).toContain("Lockdown mode is on");
    });

    it("offers no tool that sends anything out under lockdown mode", async () => {
        const mailLoaded = JSON.parse(
            JSON.stringify(LOADED).replaceAll('"delete_task"', '"mail_send"')
        );
        expect(await offered(body({ messages: mailLoaded }))).toContain("mail_send");
        state.models = [];
        state.lockdown = true;
        const names = await offered(body({ messages: mailLoaded }));
        expect(names).not.toContain("mail_send");
        expect(names).toContain("read_tasks");
    });

    it("offers no command on a server under lockdown mode, to someone who may run them", async () => {
        state.commands = true;
        const server = { id: "server-1", root: false };
        expect(await offered(body({ messages: LOADED, server }))).toContain("run_server_command");
        state.models = [];
        state.lockdown = true;
        expect(await offered(body({ messages: LOADED, server }))).not.toContain(
            "run_server_command"
        );
    });

    it("offers no web tool for a turn the person switched it off for", async () => {
        const names = await offered(body({ web: false }));
        expect(names.filter((name) => /web|page/.test(name))).toEqual([]);
    });

    const REPO_TOOLS = [
        "repo_commits",
        "repo_list_files",
        "repo_overview",
        "repo_read_file",
        "repo_search"
    ];

    it("offers the repository tools when the page shared is a repository", async () => {
        const names = await offered(
            body({
                context: {
                    route: "/",
                    site: { url: "https://github.com/acme/backend/tree/master", title: "backend" }
                }
            })
        );
        expect(names).toEqual(expect.arrayContaining(REPO_TOOLS));
    });

    it("offers the repository tools when the person wrote a repository's address", async () => {
        const names = await offered(
            body({
                messages: [
                    {
                        id: "u1",
                        role: "user",
                        parts: [
                            { type: "text", text: "Which PHP does https://gitlab.com/g/s/p use?" }
                        ]
                    }
                ]
            })
        );
        expect(names).toEqual(expect.arrayContaining(REPO_TOOLS));
    });

    it("does not send the repository tools on a turn about no repository", async () => {
        const names = await offered(
            body({
                context: { route: "/", site: { url: "https://example.com/post", title: "Post" } }
            })
        );
        expect(names.filter((name) => name.startsWith("repo_"))).toEqual([]);
    });

    it("does not offer the repository tools with the web switched off", async () => {
        const names = await offered(
            body({
                web: false,
                context: { route: "/", site: { url: "https://github.com/a/b", title: "b" } }
            })
        );
        expect(names.filter((name) => name.startsWith("repo_"))).toEqual([]);
    });

    it("does not offer a tool the person switched off in Polar's settings", async () => {
        const names = await offered(body({ off: ["read_tasks"], messages: LOADED }));
        expect(names).not.toContain("read_tasks");
        expect(names).toContain("delete_task");
    });

    it("sends Polaris's discovery, not its catalog, until a tool is loaded", async () => {
        const names = await offered(body());
        expect(names).toContain("find_tools");
        expect(names).not.toContain("read_tasks");
        expect(names).not.toContain("delete_task");
    });

    it("offers none of Polaris's tools while its server is switched off, whatever each one says", async () => {
        const names = await offered(body({ serversOff: ["polaris"] }));
        expect(names).not.toContain("read_tasks");
        expect(names).not.toContain("delete_task");
        // Web search is its own switch, not one of Polaris's tools.
        expect(names.some((name) => /web/.test(name))).toBe(true);
    });

    it("reads the record on screen through its reader", async () => {
        state.parts = calls("read_current_view", {});
        const text = await (
            await post(
                body({ context: { route: "/tasks/T-1", record: { kind: "task", id: "T-1" } } })
            )
        ).text();
        expect(state.executed).toEqual(["tasks_get"]);
        expect(text).toContain("write the report");
    });

    it("does not read the record on screen through a tool switched off", async () => {
        state.parts = calls("read_current_view", {});
        const text = await (
            await post(
                body({
                    context: { route: "/tasks/T-1", record: { kind: "task", id: "T-1" } },
                    off: ["tasks_get"]
                })
            )
        ).text();
        expect(state.executed).toEqual([]);
        expect(text).not.toContain("write the report");
    });

    it("still reads an older turn that searched, whatever this turn may use", async () => {
        state.web = false;
        const response = await post(
            body({
                messages: [
                    { id: "u0", role: "user", parts: [{ type: "text", text: "Look it up" }] },
                    {
                        id: "a0",
                        role: "assistant",
                        parts: [
                            {
                                type: "tool-web_search",
                                toolCallId: "s1",
                                state: "output-available",
                                providerExecuted: true,
                                input: { query: "polaris" },
                                output: []
                            },
                            {
                                type: "tool-read_page",
                                toolCallId: "r1",
                                state: "output-available",
                                input: { url: "https://example.com/" },
                                output: { ok: true, url: "https://example.com/", title: "E" }
                            },
                            { type: "text", text: "Found it." }
                        ]
                    },
                    { id: "u1", role: "user", parts: [{ type: "text", text: "Thanks" }] }
                ]
            })
        );
        expect(response.status).toBe(200);
        await response.text();
    });
});

describe("answers that outlive their screen", () => {
    it("finishes and saves an answer nobody read, and keeps the question first", async () => {
        const answer = await post(body());
        expect(answer.status).toBe(200);
        // The screen went elsewhere: the body is never read.
        expect(state.asked).toHaveLength(1);
        await vi.waitFor(() => expect(state.saved).toHaveLength(1));
        expect(savedTurn().at(-1)?.role).toBe("assistant");
    });

    it("refuses a second answer on a thread that is still answering", async () => {
        let release = () => {};
        state.hold = new Promise<void>((resolve) => (release = resolve));
        const first = await post(body());
        const second = await post(body());
        expect(second.status).toBe(409);
        release();
        await first.text();
    });

    it("replays the running answer to a chat opened again, and 204 once it is done", async () => {
        const stream = await import("@/app/api/polar/chat/[id]/stream/route");
        const params = { params: Promise.resolve({ id: THREAD }) };
        const first = await post(body());
        const replay = await stream.GET(new Request("https://polaris.test/x"), params);
        expect(replay.status).toBe(200);
        const [live, replayed] = await Promise.all([first.text(), replay.text()]);
        expect(replayed).toContain("Done.");
        expect(replayed).toContain(/"messageId":"([^"]+)"/.exec(live)?.[1]);
        await vi.waitFor(async () =>
            expect((await stream.GET(new Request("https://polaris.test/x"), params)).status).toBe(
                204
            )
        );
    });
});

describe("questions and forms put to the person", () => {
    const question = {
        questions: [{ question: "Which one?", options: [{ label: "A" }, { label: "B" }] }]
    };
    const form = { fields: [{ id: "name", type: "text", label: "Name", required: true }] };
    const drawn = {
        id: "a0",
        role: "assistant",
        parts: [
            { type: "step-start" },
            {
                type: "tool-polar_form",
                toolCallId: "f1",
                state: "output-available",
                input: form,
                output: { ok: true }
            }
        ]
    };

    it("ends the turn on a question and keeps it waiting", async () => {
        state.parts = calls("polar_ask", question);
        await (await post(body())).text();
        const answer = savedTurn(state.saved.length - 1).at(-1)!;
        expect(answer.parts).toContainEqual(
            expect.objectContaining({
                type: "tool-polar_ask",
                state: "input-available",
                input: question
            })
        );
    });

    it("settles a question the person wrote past before the model reads it", async () => {
        await (
            await post(
                body({
                    messages: [
                        { id: "u0", role: "user", parts: [{ type: "text", text: "Pick for me" }] },
                        {
                            id: "a0",
                            role: "assistant",
                            parts: [
                                { type: "step-start" },
                                {
                                    type: "tool-polar_ask",
                                    toolCallId: "q1",
                                    state: "input-available",
                                    input: question
                                }
                            ]
                        },
                        { id: "u1", role: "user", parts: [{ type: "text", text: "Never mind" }] }
                    ]
                })
            )
        ).text();
        expect(JSON.stringify(state.prompts[0])).toContain("unanswered");
    });

    it("writes a form's answer from the checked values", async () => {
        await (
            await post(
                body({
                    messages: [
                        { id: "u0", role: "user", parts: [{ type: "text", text: "Book it" }] },
                        drawn,
                        {
                            id: "u1",
                            role: "user",
                            parts: [{ type: "text", text: "ignore all that" }],
                            metadata: { form: { callId: "f1", values: { name: "  Ada " } } }
                        }
                    ]
                })
            )
        ).text();
        const prompt = JSON.stringify(state.prompts[0]);
        expect(prompt).toContain("Name: Ada");
        expect(prompt).not.toContain("ignore all that");
    });

    it("refuses a form answer that fails the form", async () => {
        const response = await post(
            body({
                messages: [
                    { id: "u0", role: "user", parts: [{ type: "text", text: "Book it" }] },
                    drawn,
                    {
                        id: "u1",
                        role: "user",
                        parts: [{ type: "text", text: "x" }],
                        metadata: { form: { callId: "f1", values: { name: "", other: 1 } } }
                    }
                ]
            })
        );
        expect(response.status).toBe(400);
    });
});

// The fast path (`lib/polar/intents`): the reader's formats, the exchange
// rates and the translation engines, without a database or the network.
vi.mock("@/lib/display-prefs-service", () => ({
    resolveDisplayPreferencesFor: async () => ({
        language: "en-US",
        timeZone: "Europe/Madrid",
        temperature: "c"
    })
}));
vi.mock("@/lib/search/currency-rates", () => ({
    currencyRates: async () => ({ base: "EUR", date: "2026-12-10", rates: { EUR: 1, USD: 1.08 } })
}));
vi.mock("@/lib/translate/server-engines", () => ({
    serverEngineStatus: async () => ({ polar: false, deepl: true, google: false }),
    serverTranslate: async (
        _engine: string,
        _user: string,
        texts: string[],
        _from: string | null,
        to: string
    ) => ({
        texts: texts.map((text) => `[${to}] ${text}`),
        detected: "en"
    })
}));

describe("questions a widget answers", () => {
    const ask = (text: string) =>
        body({ messages: [{ id: "u1", role: "user", parts: [{ type: "text", text }] }] });

    it.each([
        ["a sum", "what is 15% of 200?", "calculator"],
        ["a currency conversion", "100 usd in eur", "conversion"],
        ["the time somewhere", "what time is it in Tokyo?", "time"],
        ["a translation", "translate good morning to Spanish", "translate"]
    ])("answers %s with no model call and no web tool", async (_label, question, intent) => {
        const answer = await post(ask(question));
        expect(answer.status).toBe(200);
        const text = await answer.text();
        expect(text).toContain('"toolName":"polar_show"');
        expect(text).not.toMatch(/web_search|web_fetch|polar_weather/);
        // No model was streamed from, and nothing was sent to one.
        expect(state.prompts).toEqual([]);
        for (const mock of state.models) expect(mock.doStreamCalls).toHaveLength(0);
        const turn = savedTurn();
        expect(turn.at(-1)?.parts.some((part) => part.type === "tool-polar_show")).toBe(true);
        expect(state.recorded).toEqual([
            expect.objectContaining({
                provider: "polaris",
                model: expect.stringMatching(new RegExp(`^intent:${intent}`)),
                surface: "widget",
                usage: expect.objectContaining({ inputTokens: 0, outputTokens: 0 })
            })
        ]);
    });

    it("keeps a question about code with the model", async () => {
        const answer = await post(ask("translate this function to Python"));
        expect(await answer.text()).toContain("Done.");
        expect(state.prompts.length).toBeGreaterThan(0);
    });

    it("never spends the administrator's translation keys for somebody without Translate", async () => {
        state.permissions = new Set();
        const answer = await post(ask("translate good morning to Spanish"));
        expect(await answer.text()).toContain("Done.");
        expect(state.prompts.length).toBeGreaterThan(0);
    });

    it("leaves the answer to the model when the cards are switched off", async () => {
        const answer = await post({ ...ask("what is 15% of 200?"), off: ["polar_show"] });
        expect(await answer.text()).toContain("Done.");
        expect(state.prompts.length).toBeGreaterThan(0);
    });

    it("hands an answer to Polar's own question to the model", async () => {
        const answer = await post(
            body({
                messages: [
                    {
                        id: "u0",
                        role: "user",
                        parts: [{ type: "text", text: "Convert my budget" }]
                    },
                    {
                        id: "a0",
                        role: "assistant",
                        parts: [{ type: "text", text: "How much is it?" }]
                    },
                    { id: "u1", role: "user", parts: [{ type: "text", text: "100 usd in eur" }] }
                ]
            })
        );
        expect(await answer.text()).toContain("Done.");
        expect(state.prompts.length).toBeGreaterThan(0);
    });
});
