// @vitest-environment node
/**
 * The key a repository run calls a plan, computer or server model with, through
 * this instance's own model API: signed, carrying its expiry, scoped to one run
 * and the one model it was dispatched on, refused once the run is over or the
 * repository is off, and good for chat completions alone.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    state: string;
    model: string;
    repo: { ownerId: string; enabled: boolean };
}

const rows = vi.hoisted(() => new Map<string, Row>());

vi.mock("@polaris/config", () => ({
    loadEnv: () => ({ POLARIS_AUTH_SECRET: "a-test-secret-of-some-length-1234567890" })
}));
vi.mock("@polaris/db", () => ({
    prisma: {
        agentRun: {
            findUnique: async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null
        }
    }
}));
vi.mock("@/lib/agents/agent-workflow", () => ({ TIMEOUT_MINUTES: 60 }));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => null }));
vi.mock("@/lib/agents/session-service", () => ({ nativeSessionForToken: async () => null }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: true }) }));
vi.mock("@/lib/polar/gateway/profiles", () => ({
    bindingForKey: async () => ({ profile: null, orgId: null }),
    stillOnRoster: async () => true,
    verifyUrlToken: async () => null
}));
vi.mock("@/lib/polar/models", () => ({
    polarCatalogue: async () => [
        {
            provider: "chatgpt-plan",
            name: "ChatGPT",
            payers: ["own"],
            models: [
                {
                    provider: "chatgpt-plan",
                    model: "fixture-astra",
                    name: "Fixture Astra",
                    contextTokens: 272000
                }
            ]
        }
    ]
}));

import { exactPick } from "@/lib/polar/compat/run";
import { compatCaller } from "@/lib/polar/compat/auth";
import { profileModel } from "@/lib/polar/gateway/call";
import { isCompatError } from "@/lib/polar/compat/errors";
import { instanceModelSlug } from "@/lib/agents/repo-model";
import { mintScopedToken, readScopedToken } from "@/lib/agents/scoped-model-token";
import {
    runEndpointFor,
    runForModelToken,
    runKeyExpiry,
    runModelToken
} from "@/lib/agents/run-model-key";

const SLUG = instanceModelSlug("chatgpt-plan", "fixture-astra")!;
const NOW = new Date("2026-12-21T10:00:00Z");

function open(id: string, patch: Partial<Row> = {}): void {
    rows.set(id, {
        state: "running",
        model: SLUG,
        repo: { ownerId: "owner-1", enabled: true },
        ...patch
    });
}

const call = (token: string, init: { method?: string; path?: string } = {}) =>
    new Request(`https://polaris.example${init.path ?? "/api/v1/chat/completions"}`, {
        method: init.method ?? "POST",
        headers: { authorization: `Bearer ${token}` }
    });

beforeEach(() => rows.clear());

describe("minting", () => {
    it("names its run and its expiry, which the signature covers", () => {
        const until = new Date(Date.now() + 60_000);
        const token = mintScopedToken({ prefix: "rn.", label: "run-model" }, "run-1", until);
        expect(token.startsWith("rn.run-1.")).toBe(true);
        expect(readScopedToken({ prefix: "rn.", label: "run-model" }, token, true)).toBe("run-1");
        // Moving the expiry later breaks the signature.
        const stretched = token.replace(
            String(Math.floor(until.getTime() / 1000)),
            String(Math.floor(until.getTime() / 1000) + 99999)
        );
        expect(readScopedToken({ prefix: "rn.", label: "run-model" }, stretched, true)).toBeNull();
    });

    it("stops at the run's ceiling plus a grace, whatever the run says", () => {
        const token = runModelToken("run-1", NOW);
        const expiry = runKeyExpiry(NOW).getTime();
        expect(expiry).toBeGreaterThan(NOW.getTime() + 60 * 60_000);
        const kind = { prefix: "rn.", label: "run-model" };
        expect(readScopedToken(kind, token, true, expiry - 1000)).toBe("run-1");
        expect(readScopedToken(kind, token, true, expiry + 1000)).toBeNull();
    });

    it("is not a review key, and a review key is not a run key", () => {
        const run = runModelToken("x", NOW);
        expect(
            readScopedToken(
                { prefix: "rv.", label: "review-model" },
                run.replace("rn.", "rv."),
                false
            )
        ).toBeNull();
        expect(readScopedToken({ prefix: "rn.", label: "run-model" }, "rv.x.sig", true)).toBeNull();
        expect(readScopedToken({ prefix: "rn.", label: "run-model" }, "", true)).toBeNull();
    });
});

describe("whose key it is, and while", () => {
    it("is the repository owner's, for a live run on an instance model", async () => {
        open("run-1");
        const held = await runForModelToken(runModelToken("run-1", new Date()));
        expect(held).toEqual({
            runId: "run-1",
            userId: "owner-1",
            model: "chatgpt-plan/fixture-astra"
        });
    });

    it("is revoked when the run ends, is cancelled, or the repository is switched off", async () => {
        const token = runModelToken("run-1", new Date());
        for (const patch of [
            { state: "succeeded" },
            { state: "failed" },
            { state: "cancelled" },
            { repo: { ownerId: "owner-1", enabled: false } }
        ]) {
            open("run-1", patch);
            expect(await runForModelToken(token)).toBeNull();
        }
        open("run-1", { state: "queued" });
        expect(await runForModelToken(token)).not.toBeNull();
    });

    it("is useless for a run on an ordinary provider model, or for a run that does not exist", async () => {
        open("run-1", { model: "openai/gpt-fixture" });
        expect(await runForModelToken(runModelToken("run-1", new Date()))).toBeNull();
        expect(await runForModelToken(runModelToken("ghost", new Date()))).toBeNull();
    });

    it("is refused once expired even while the run row still says running", async () => {
        open("run-1");
        const old = new Date(Date.now() - 3 * 60 * 60_000);
        expect(await runForModelToken(runModelToken("run-1", old))).toBeNull();
    });
});

describe("the compatible API caller", () => {
    it("pins the run's model and spends the owner's account, with no fallback", async () => {
        open("run-1");
        const caller = await compatCaller(call(runModelToken("run-1", new Date())));
        if (isCompatError(caller)) throw new Error(caller.message);
        expect(caller.userId).toBe("owner-1");
        expect(caller.runId).toBe("run-1");
        expect(caller.keyId).toBeNull();
        // The agent names some other model; the run still lands on its own.
        expect(profileModel(caller, "anthropic/claude-opus-4-1")).toBe(
            "chatgpt-plan/fixture-astra"
        );
        expect(
            exactPick(caller, { via: "direct", choice: { provider: "chatgpt-plan" } } as never)
        ).toBe(true);
    });

    it("opens chat completions only, and only by POST", async () => {
        open("run-1");
        const token = runModelToken("run-1", new Date());
        for (const path of [
            "/api/v1/embeddings",
            "/api/v1/models",
            "/api/v1/images/generations",
            "/api/v1/messages"
        ]) {
            expect(isCompatError(await compatCaller(call(token, { path })))).toBe(true);
        }
        expect(isCompatError(await compatCaller(call(token, { method: "GET" })))).toBe(true);
    });

    it("refuses a key whose run is over", async () => {
        open("run-1", { state: "failed" });
        expect(isCompatError(await compatCaller(call(runModelToken("run-1", new Date()))))).toBe(
            true
        );
    });
});

describe("what the run is handed in place of a sign-in", () => {
    it("is this instance's API, its own key, the model and its window, never a token of the plan", async () => {
        const endpoint = await runEndpointFor({
            ownerId: "owner-1",
            storedModel: SLUG,
            runId: "run-1",
            startedAt: new Date(),
            apiUrl: "https://polaris.example/"
        });
        expect(endpoint?.model).toBe("openai-compatible/byok");
        expect(endpoint?.secrets).toMatchObject({
            OPENAI_COMPATIBLE_BASE_URL: "https://polaris.example/api/v1",
            OPENAI_COMPATIBLE_MODEL: "chatgpt-plan/fixture-astra",
            OPENAI_COMPATIBLE_CONTEXT: "272000"
        });
        expect(endpoint?.secrets.OPENAI_COMPATIBLE_API_KEY?.startsWith("rn.run-1.")).toBe(true);
        expect(Object.keys(endpoint?.secrets ?? {}).join(" ")).not.toMatch(/CODEX|CHATGPT|OAUTH/);
    });

    it("is nothing for an ordinary provider model", async () => {
        expect(
            await runEndpointFor({
                ownerId: "o",
                storedModel: "openai/gpt-fixture",
                runId: "r",
                startedAt: new Date(),
                apiUrl: "https://x.test"
            })
        ).toBeNull();
    });
});
