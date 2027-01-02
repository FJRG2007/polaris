/**
 * The providers whose calls do not leave through the runtime's own `fetch`, so
 * the preload of providers.e2e cannot move them: the ChatGPT plan, GitLab Duo
 * and a person's own model server. Their own clients run in this process, with
 * the guarded fetch sent to the same strict scripted providers.
 */

import { prisma } from "@polaris/db";
import { generateText, jsonSchema, streamText, tool, type LanguageModel } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createModelKey } from "@/lib/agents/model-keys";
import { signinSlug } from "@/lib/agents/agent-signins";
import { gitlabModel } from "@/lib/polar/login-models";
import { CHATGPT_PLAN_ENV } from "@/lib/agents/chatgpt-plan-credential";
import { chatgptPlanLanguageModel } from "@/lib/polar/chatgpt-plan/model";
import { providerRequestFetch } from "@/lib/polar/quality/provider-request";
import { DUO_MODEL_IDS, duoModel } from "@/lib/agents/signin-gitlab";
import { createAuth, provisionUser, seedDefaultRoles } from "@polaris/auth";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const moved = vi.hoisted(() => {
    const stub = process.env.E2E_PROVIDER_STUB ?? "http://127.0.0.1:4020";
    const real = globalThis.fetch;
    const send = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === new URL(stub).origin) return real(input, init);
        return real(`${stub}/_to/${url.host}${url.pathname}${url.search}`, init);
    };
    return { send };
});

vi.mock("@/lib/safe-fetch", async (original) => ({
    ...(await original<typeof import("@/lib/safe-fetch")>()),
    configuredFetch: () => moved.send,
    configuredRequest: (url: string, init?: RequestInit) => moved.send(url, init)
}));

const weather = tool({
    inputSchema: jsonSchema<{ city: string }>({ type: "object", properties: { city: { type: "string" } } }),
    execute: async () => "RESULT-7c"
});

/** An answer, then a tool call whose result is read back. */
async function converses(model: LanguageModel, provider: string): Promise<void> {
    const answer = streamText({ model, system: "Be brief.", prompt: "SCN-ANSWER" });
    expect(await answer.text).toBe(`ACK ${provider}`);
    const first = await generateText({ model, prompt: "SCN-TOOL", tools: { get_weather: weather } });
    expect(first.toolCalls[0]?.input).toEqual({ city: "Oslo" });
    const second = await generateText({
        model,
        tools: { get_weather: weather },
        messages: [{ role: "user", content: "SCN-TOOL" }, ...first.response.messages]
    });
    expect(second.text).toBe(`ACK ${provider} tool`);
}

let userId = "";

beforeAll(async () => {
    vi.stubGlobal("fetch", moved.send);
    await seedDefaultRoles();
    ({ id: userId } = await provisionUser(createAuth(), {
        email: "signins@example.com",
        name: "Signins",
        username: "signins",
        password: process.env.E2E_PASSWORD ?? ""
    }));
    const file = { tokens: { access_token: "e2e-key--chatgpt-plan--x", account_id: "e2e" } };
    await createModelKey(userId, {
        provider: signinSlug(CHATGPT_PLAN_ENV),
        name: "e2e",
        secret: Buffer.from(JSON.stringify(file)).toString("base64")
    });
});

afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.$disconnect();
});

describe("providers reached by a sign-in or a server of one's own", () => {
    it("the ChatGPT plan", async () => {
        await converses(chatgptPlanLanguageModel(userId, "gpt-5.5"), "chatgpt-plan");
    });

    it.each(["anthropic", "openai-chat", "openai-responses"])("GitLab Duo on its %s models", async (api) => {
        const model = DUO_MODEL_IDS.find((id) => duoModel(id)?.api === api)!;
        await converses(gitlabModel({ secret: "fixture-access" } as never, model), "gitlab");
    });

    const own = (host: string) =>
        createOpenAICompatible({
            name: "gateway",
            baseURL: `http://${host}/v1`,
            apiKey: "e2e-key--own-server--x",
            fetch: providerRequestFetch("gateway", moved.send)
        })("e2e-chat");

    it("an Ollama model without tools still answers", async () => {
        const out = await generateText({ model: own("ollama.e2e"), prompt: "SCN-ANSWER", tools: { get_weather: weather } });
        expect(out.text).toBe("ACK own-server");
    });

    it("LM Studio is asked for JSON as a schema", async () => {
        const out = await generateText({
            model: own("lmstudio.e2e"),
            prompt: "SCN-ANSWER",
            providerOptions: { gateway: { response_format: { type: "json_object" } } }
        });
        expect(out.text).toBe("ACK own-server");
    });
});
