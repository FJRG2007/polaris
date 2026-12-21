/**
 * What a run on a model only this instance reaches is told: it starts on the
 * runtime's OpenAI-compatible endpoint, with this instance's API, its own run
 * key and the model's name in the variables - over the provider keys it would
 * have had, and with no flag claiming the key store was unreadable - while an
 * ordinary run is told exactly what it always was.
 */

import { describe, expect, it, vi } from "vitest";

const secrets = vi.hoisted(() => ({ value: { OPENAI_API_KEY: "sk-fixture" } as Record<string, string> | null }));

vi.mock("@/lib/agents/model-keys", () => ({ runSecretsFor: vi.fn(async () => secrets.value) }));

import { buildRunContext } from "@/lib/agents/agent-run-context";

const base = {
    ownerId: "owner-1",
    runToken: "token",
    model: "polaris/chatgpt-plan/fixture-astra",
    effort: "medium",
    push: "restricted",
    shell: "restricted",
    instructions: "",
    mode: null,
    gate: "off" as const,
    runId: "run-1",
    apiUrl: "https://polaris.example",
    intent: "x"
};

const endpoint = {
    model: "openai-compatible/byok",
    secrets: {
        OPENAI_COMPATIBLE_BASE_URL: "https://polaris.example/api/v1",
        OPENAI_COMPATIBLE_API_KEY: "rn.run-1.1.sig",
        OPENAI_COMPATIBLE_MODEL: "chatgpt-plan/fixture-astra"
    }
};

describe("the run context for an instance model", () => {
    it("starts on the endpoint slug and carries its variables over the provider keys", async () => {
        const context = await buildRunContext({ ...base, endpoint });
        expect(context.settings.model).toBe("openai-compatible/byok");
        expect(context.dbSecrets).toEqual({ OPENAI_API_KEY: "sk-fixture", ...endpoint.secrets });
        expect(context.secretsUnavailable).toBeUndefined();
    });

    it("still works when the key store could not be read, since the run needs no key of its own", async () => {
        secrets.value = null;
        const context = await buildRunContext({ ...base, endpoint });
        expect(context.dbSecrets).toEqual(endpoint.secrets);
        expect(context.secretsUnavailable).toBeUndefined();
        secrets.value = { OPENAI_API_KEY: "sk-fixture" };
    });

    it("leaves an ordinary run exactly as it was", async () => {
        const context = await buildRunContext({ ...base, model: "openai/gpt-fixture" });
        expect(context.settings.model).toBe("openai/gpt-fixture");
        expect(context.dbSecrets).toEqual({ OPENAI_API_KEY: "sk-fixture" });
    });

    it("still reports an unreadable key store for an ordinary run", async () => {
        secrets.value = null;
        const context = await buildRunContext({ ...base, model: "openai/gpt-fixture" });
        expect(context.secretsUnavailable).toBe(true);
        expect(context.dbSecrets).toBeUndefined();
        secrets.value = { OPENAI_API_KEY: "sk-fixture" };
    });
});
