/**
 * A routed call from end to end of the router's own pieces: the model id
 * names a profile and strategy (an unknown profile refused), the call's needs
 * keep it off models that cannot take it, the conversation's sticky model goes
 * first, and the routed model records every step - for the person, for the
 * model's stats - and remembers who answered the conversation. The compatible
 * API's headers are read from the same record.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ created: [] as unknown[] }));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarUsage: { findFirst: vi.fn(async () => null) },
        polarRouteOutcome: { createMany: vi.fn(async () => ({ count: 0 })), deleteMany: vi.fn(async () => ({ count: 0 })) },
        polarRouteStat: { upsert: vi.fn(), deleteMany: vi.fn(async () => ({ count: 0 })), groupBy: vi.fn(async () => []) },
        $transaction: vi.fn(async () => []),
        userModelKey: { updateMany: vi.fn(async () => ({ count: 1 })) }
    }
}));
// The compatible API's run module reaches sign-in and sessions; nothing here does.
vi.mock("@/lib/api-key-auth", () => ({}));
vi.mock("@/lib/agents/session-service", () => ({}));
vi.mock("@/lib/session", () => ({}));
vi.mock("@/lib/polar/router/limits", () => ({
    admit: () => ({ ok: true, release: () => undefined }),
    spentKeys: async () => new Set(),
    resetKeyAdmission: () => undefined
}));

const { routeRequestFor, orderForRoute } = await import("@/lib/polar/router/profile-route");
const { routedModel, plannedStep } = await import("@/lib/polar/router/plan");
const sticky = await import("@/lib/polar/router/sticky");
const outcomes = await import("@/lib/polar/router/outcomes");
const stats = await import("@/lib/polar/router/stats");
const capabilities = await import("@/lib/polar/router/capabilities");
const { callHeaders, needsOf, taskTypeHeader, withRouteHeaders } = await import("@/lib/polar/compat/run");
const { refusalError, errorResponse } = await import("@/lib/polar/compat/errors");
const { applyProfileOp, POLAR_ROUTING_DEFAULTS } = await import("@/lib/polar/routing");
const { seededRandom } = await import("@/lib/polar/router/scoring");

const USER = "0190a3c2-7a3e-7000-8000-0000000000aa";
const KEY = "0190a3c2-7a3e-7000-8000-000000000001";

const option = (provider: string, model: string, patch: Record<string, unknown> = {}) => ({
    provider,
    providerName: provider,
    model,
    name: model,
    reasoning: false,
    attachment: false,
    contextTokens: 128_000,
    providerContextTokens: null,
    costInput: null,
    costOutput: null,
    inputs: ["text"],
    releaseDate: null,
    ...patch
});

beforeEach(() => {
    sticky.resetSticky();
    outcomes.resetRouteOutcomes();
    stats.resetRouteStats();
});

describe("the route a model id asks for", () => {
    it("names the active profile, a strategy, a profile, or none", async () => {
        const added = applyProfileOp(POLAR_ROUTING_DEFAULTS, { type: "add", name: "Coding" }, seededRandom(2));
        if (!added.ok) throw new Error("not added");
        const routing = added.routing;
        expect(await routeRequestFor(USER, routing, "auto")).toMatchObject({ strategy: "balanced", profile: { id: "default" } });
        expect(await routeRequestFor(USER, routing, "AUTO:Cheapest")).toMatchObject({ strategy: "cheap" });
        expect(await routeRequestFor(USER, routing, "auto:coding")).toMatchObject({ profile: { name: "Coding" } });
        expect(await routeRequestFor(USER, routing, "auto:ghost")).toBe("unknown_profile");
        // An older client's Automatic is the active profile.
        expect(await routeRequestFor(USER, routing, "something")).toMatchObject({ profile: { id: "default" } });
    });

    it("carries the conversation's sticky model and the model to hand over from", async () => {
        sticky.noteSticky(USER, "api:c1", { provider: "groq", model: "llama" });
        const request = await routeRequestFor(USER, POLAR_ROUTING_DEFAULTS, "auto", {
            conversation: "api:c1",
            taskType: "code",
            needs: { tools: true, vision: false },
            surface: "api"
        });
        expect(request).toMatchObject({
            sticky: { provider: "groq", model: "llama" },
            previous: { provider: "groq", model: "llama" },
            task: "code",
            needs: { tools: true, vision: false },
            surface: "api"
        });
        // Stickiness off: no sticky model, the handoff still known.
        const off = await routeRequestFor(USER, { ...POLAR_ROUTING_DEFAULTS, stickyMinutes: 0 }, "auto", { conversation: "api:c1" });
        expect(off).toMatchObject({ sticky: null, previous: { model: "llama" } });
        const quiet = await routeRequestFor(USER, { ...POLAR_ROUTING_DEFAULTS, handoffNote: false }, "auto", { conversation: "api:c1" });
        expect(quiet).toMatchObject({ previous: null, sticky: { model: "llama" } });
    });

    it("puts the sticky model first, else ranks as the strategy says", () => {
        const list = [option("a", "one"), option("b", "two"), option("c", "three")];
        const base = { strategy: "balanced" as const, task: "auto" as const, taskShare: 0.3, pool: "automatic" as const };
        expect(orderForRoute(list, (entry) => entry, { ...base, sticky: null }).map((entry) => entry.model)).toEqual([
            "one",
            "two",
            "three"
        ]);
        const stuck = orderForRoute(list, (entry) => entry, { ...base, sticky: { provider: "c", model: "three", at: Date.now() } });
        expect(stuck.map((entry) => entry.model)).toEqual(["three", "one", "two"]);
        // A sticky model not among the candidates changes nothing.
        expect(
            orderForRoute(list, (entry) => entry, { ...base, sticky: { provider: "z", model: "gone", at: Date.now() } }).map(
                (entry) => entry.model
            )
        ).toEqual(["one", "two", "three"]);
    });
});

describe("what a call needs", () => {
    it("reads tools and images off a call", () => {
        expect(needsOf({ tools: undefined, messages: [] })).toEqual({ tools: false, vision: false });
        expect(needsOf({ tools: {} as never, messages: [] })).toEqual({ tools: false, vision: false });
        expect(
            needsOf({
                tools: { read: {} } as never,
                messages: [{ role: "user", content: [{ type: "image", image: "data:", mediaType: "image/png" }] }] as never
            })
        ).toEqual({ tools: true, vision: true });
        expect(
            capabilities.sendsImages([{ content: [{ type: "file", mediaType: "image/jpeg", data: "" }] }])
        ).toBe(true);
        expect(capabilities.sendsImages([{ content: [{ type: "file", mediaType: "application/pdf" }] }])).toBe(false);
        expect(taskTypeHeader(new Headers({ "X-Polar-Task-Type": "code" }))).toBe("code");
        expect(taskTypeHeader(new Headers({ "X-Polar-Task-Type": "nonsense" }))).toBe("auto");
        expect(taskTypeHeader(undefined)).toBe("auto");
    });

    it("keeps a call with images off models that cannot see, and says which need failed", () => {
        const sees = option("a", "vision", { inputs: ["text", "image"] });
        const blind = option("b", "text");
        const embedder = option("c", "text-embedding-3", { name: "Embedding" });
        expect(capabilities.fitsNeeds(sees, { tools: true, vision: true })).toBe(true);
        expect(capabilities.fitsNeeds(blind, { tools: false, vision: true })).toBe(false);
        expect(capabilities.fitsNeeds(embedder, { tools: true, vision: false })).toBe(false);
        expect(capabilities.readsImages(option("d", "x", { inputs: [], attachment: true }))).toBe(true);
        expect(capabilities.needsRefusal({ tools: true, vision: true }, [blind])).toBe("no_vision_model");
        expect(capabilities.needsRefusal({ tools: true, vision: false }, [embedder])).toBe("no_tool_model");
    });

    it("answers a call no model can take with a 422 that says why, and an unknown profile with a 400", async () => {
        const tool = refusalError("no_tool_model");
        expect(tool).toMatchObject({ code: "no_tool_model", status: 422 });
        const response = errorResponse(tool, "openai");
        expect(response.status).toBe(422);
        expect((await response.json()).error).toMatchObject({ code: "no_tool_model", type: "invalid_request_error" });
        expect(errorResponse(refusalError("no_vision_model"), "anthropic").status).toBe(422);
        // A call every step refused still says what it tried.
        const refused = errorResponse(
            { type: "rate_limit_error", message: "x", retryAfter: 3, headers: { "x-fallback-attempts": "2" } },
            "anthropic"
        );
        expect(refused.headers.get("x-fallback-attempts")).toBe("2");
        expect(refused.headers.get("retry-after")).toBe("3");
        const profile = errorResponse(refusalError("unknown_profile"), "openai");
        expect(profile.status).toBe(400);
        expect((await profile.json()).error.code).toBe("unknown_profile");
    });
});

describe("the routed model's record", () => {
    const credential = (keyId?: string, keyName?: string) => ({
        provider: "groq",
        source: "own" as const,
        secret: "never-logged",
        baseUrl: null,
        gatewayModel: null,
        keyId,
        keyName
    });
    const fake = (modelId: string, answer: () => Promise<unknown>) => ({
        specificationVersion: "v4",
        provider: "test.chat",
        modelId,
        supportedUrls: {},
        doGenerate: vi.fn(answer),
        doStream: vi.fn(answer)
    });
    const unavailable = Object.assign(new Error("unavailable"), { statusCode: 503, responseBody: "{}" });

    it("records each step for the person, notes the answerer for the conversation, and names the trail", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const first = fake("llama", () => Promise.reject(unavailable));
        const second = fake("claude-a", async () => ({ content: [{ type: "text", text: "hi" }], finishReason: "stop", usage: {} }));
        const steps = [
            plannedStep({ option: option("groq", "llama") as never, credentials: [], build: () => first as never }, credential(KEY, "Work") as never),
            plannedStep(
                { option: option("anthropic", "claude-a") as never, credentials: [], build: () => second as never },
                { ...credential(undefined), provider: "anthropic" } as never
            )
        ];
        const routed = routedModel(steps, undefined, true, { userId: USER, surface: "api", conversation: "api:c9" });
        const model = routed.model as unknown as { doGenerate: (params: unknown) => Promise<unknown> };
        await model.doGenerate({ prompt: [] });
        expect(routed.answered()?.option.model).toBe("claude-a");
        expect(routed.attempts().map((entry) => entry.timing.kind)).toEqual(["busy", "ok"]);
        expect(outcomes.bufferedOutcomes().map((row) => [row.provider, row.kind, row.keyId, row.surface])).toEqual([
            ["groq", "busy", KEY, "api"],
            ["anthropic", "ok", null, "api"]
        ]);
        expect(stats.statsOf("groq", "llama").failures).toBe(1);
        expect(stats.statsOf("anthropic", "claude-a").successes).toBe(1);
        expect(await sticky.lastAnswerer(USER, "api:c9", 60_000)).toMatchObject({ provider: "anthropic", model: "claude-a" });
        const resolved = { model: routed.model, option: steps[0]!.option, credential: steps[0]!.credential, routed };
        const headers = callHeaders(resolved as never, true);
        expect(headers).toMatchObject({
            "x-routed-via": "anthropic/claude-a",
            "x-fallback-attempts": "1",
            "x-fallback-trail": "groq/llama key=Work=busy"
        });
        expect(headers["x-fallback-detail"]).toMatch(/^1:groq\/llama:busy:\d+ms$/);
        // The key's secret is never in what is recorded or sent back.
        expect(JSON.stringify([headers, outcomes.bufferedOutcomes()])).not.toContain("never-logged");
    });

    it("puts the route on the response, streamed or not, keeping what was there", async () => {
        const route = { headers: { "x-routed-via": "groq/llama", "x-fallback-attempts": "0" } };
        const stream = withRouteHeaders(
            new Response(new ReadableStream(), { headers: { "content-type": "text/event-stream" } }),
            route
        );
        expect(stream.headers.get("x-routed-via")).toBe("groq/llama");
        expect(stream.headers.get("content-type")).toBe("text/event-stream");
        expect(stream.body).not.toBeNull();
        const json = withRouteHeaders(Response.json({ ok: true }, { status: 201 }), route);
        expect(json.status).toBe(201);
        expect(json.headers.get("x-fallback-attempts")).toBe("0");
        expect(await json.json()).toEqual({ ok: true });
        expect(json.headers.get("x-polar-cache")).toBe("miss");
        // A cached answer carries no route, only that the cache answered it.
        const cached = withRouteHeaders(Response.json({ ok: 1 }), { cached: true });
        expect(cached.headers.get("x-polar-cache")).toBe("hit");
        expect(cached.headers.get("x-routed-via")).toBeNull();
        expect(await cached.json()).toEqual({ ok: 1 });
    });

    it("records nothing per person for a call with nobody named", async () => {
        const only = fake("llama", async () => ({ content: [{ type: "text", text: "hi" }], finishReason: "stop", usage: {} }));
        const steps = [plannedStep({ option: option("groq", "llama") as never, credentials: [], build: () => only as never }, credential() as never)];
        const routed = routedModel(steps);
        await (routed.model as unknown as { doGenerate: (params: unknown) => Promise<unknown> }).doGenerate({ prompt: [] });
        expect(outcomes.bufferedOutcomes()).toHaveLength(0);
        expect(stats.statsOf("groq", "llama").successes).toBe(1);
    });
});
