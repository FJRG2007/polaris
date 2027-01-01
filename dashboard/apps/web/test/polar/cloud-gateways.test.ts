import { generateText, streamText } from "ai";
import * as gateways from "@/lib/polar/cloud-gateways";
import { beforeEach, describe, expect, it } from "vitest";
import { forgetCloudTokens } from "@/lib/agents/cloud-tokens";
import { checkCloudCredential, cloudListsModel } from "@/lib/polar/cloud-models";
import { forgetSapDeployments, sapModel, sapRequest, sapStreamLine } from "@/lib/polar/cloud-sap";
import {
    cloudCredentialSchema,
    cloudEditView,
    foundryAnthropicBase,
    mergeCloudDraft
} from "@/lib/agents/cloud-credentials";

type Parsed = ReturnType<typeof cloudCredentialSchema.parse>;
const of = <P extends Parsed["provider"]>(provider: P, rest: Record<string, unknown>) =>
    cloudCredentialSchema.parse({ provider, ...rest }) as Extract<Parsed, { provider: P }>;

const GUID = "11111111-2222-4333-8444-555555555555";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const chat = {
    id: "1",
    created: 1,
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", content: "hola" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
};
const message = {
    type: "message",
    id: "1",
    model: "m",
    role: "assistant",
    content: [{ type: "text", text: "hola" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 }
};
const response = {
    id: "1",
    created_at: 1,
    model: "m",
    output: [
        {
            type: "message",
            id: "o",
            role: "assistant",
            content: [{ type: "output_text", text: "hola", annotations: [] }]
        }
    ],
    usage: { input_tokens: 1, output_tokens: 1 }
};
const sapInput = {
    method: "service-key",
    serviceKey: {
        clientid: "id",
        clientsecret: "secret",
        url: "https://acme.authentication.eu10.hana.ondemand.com",
        serviceurls: { AI_API_URL: "https://api.ai.prod.eu-central-1.aws.ml.hana.ondemand.com" }
    }
};

interface Sent {
    url: string;
    headers: Headers;
    body: string;
}

/** A fetch that answers by address and keeps what was sent. */
function wire(answers: Record<string, unknown>) {
    const sent: Sent[] = [];
    const request = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        sent.push({ url, headers: new Headers(init?.headers), body: String(init?.body ?? "") });
        const key = Object.keys(answers).find((part) => url.includes(part));
        const answer = key ? answers[key] : undefined;
        if (answer instanceof Response) return answer;
        return answer
            ? new Response(JSON.stringify(answer), { headers: { "content-type": "application/json" } })
            : new Response("{}", { status: 404 });
    }) as typeof fetch;
    return { sent, request };
}

beforeEach(() => {
    forgetCloudTokens();
    forgetSapDeployments();
});

describe("enterprise account forms", () => {
    const accepts = (value: unknown) => cloudCredentialSchema.safeParse(value).success;

    it("keeps every address to its vendor's own hosts", () => {
        const databricks = (host: string) => ({ provider: "databricks", method: "pat", host, token: "t" });
        expect(of("databricks", databricks("https://Acme.cloud.databricks.com/?o=1")).host).toBe(
            "acme.cloud.databricks.com"
        );
        expect(accepts(databricks("adb-1.2.azuredatabricks.net"))).toBe(true);
        expect(accepts(databricks("acme.cloud.databricks.com.evil.example"))).toBe(false);
        expect(accepts(databricks("evil.example"))).toBe(false);
        const neon = (gatewayHost: string) => ({ provider: "neon", method: "pat", gatewayHost, token: "t" });
        expect(of("neon", neon("https://br-a-b-api.ai.c-2.us-east-2.aws.neon.tech/v1")).gatewayHost).toBe(
            "https://br-a-b-api.ai.c-2.us-east-2.aws.neon.tech"
        );
        expect(accepts(neon("https://evil.example"))).toBe(false);
        const watsonx = { provider: "watsonx", method: "key", projectId: GUID, apiKey: "k" };
        expect(accepts({ ...watsonx, ibmRegion: "eu-de" })).toBe(true);
        expect(accepts({ ...watsonx, ibmRegion: "evil" })).toBe(false);
        const sap = { provider: "sap-ai-core", ...sapInput };
        expect(accepts(sap)).toBe(true);
        expect(accepts({ ...sap, serviceKey: { ...sap.serviceKey, url: "https://evil.example" } })).toBe(false);
    });

    it("keeps a stored service key when an edit leaves it blank, and never shows it", () => {
        const stored = of("sap-ai-core", sapInput);
        expect(cloudEditView(stored)).toEqual({
            method: "service-key",
            values: { resourceGroup: "default" },
            kept: ["serviceKey"]
        });
        const merged = mergeCloudDraft("sap-ai-core", stored, {
            method: "service-key",
            serviceKey: null,
            resourceGroup: "sales"
        });
        expect(cloudCredentialSchema.parse(merged)).toMatchObject({
            resourceGroup: "sales",
            serviceKey: { clientid: "id" }
        });
    });
});

describe("Databricks", () => {
    const host = "acme.cloud.databricks.com";

    it("asks each model by the API that answers it", async () => {
        const credential = of("databricks", { method: "pat", host, token: "tok" });
        const { sent, request } = wire({ "/anthropic/": message, "/responses": response, "/chat/completions": chat });
        for (const id of [
            "system.ai.claude-opus-5-6",
            "databricks-claude-opus-5-5",
            "databricks-gpt-5-3-codex",
            "databricks-gpt-5-5-pro",
            "databricks-kimi-k3"
        ]) {
            const model = gateways.databricksModel(credential, id, request);
            expect((await generateText({ model, prompt: "hi" })).text, id).toBe("hola");
        }
        expect(sent.map((one) => one.url.replace(`https://${host}`, ""))).toEqual([
            "/ai-gateway/anthropic/v1/messages",
            "/serving-endpoints/anthropic/v1/messages",
            "/serving-endpoints/responses",
            "/serving-endpoints/responses",
            "/ai-gateway/mlflow/v1/chat/completions"
        ]);
        expect(sent.every((one) => one.headers.get("authorization") === "Bearer tok")).toBe(true);
        expect(sent.every((one) => one.headers.get("x-api-key") === null)).toBe(true);
        expect(JSON.parse(sent[2]!.body).store).toBe(false);
    });

    it("exchanges a service principal once for several calls", async () => {
        const app = of("databricks", { method: "service-principal", host, clientId: GUID, clientSecret: "s" });
        const { sent, request } = wire({
            "/oidc/": { access_token: "short", expires_in: 3600 },
            "/serving-endpoints": {}
        });
        expect((await checkCloudCredential(app, request)).ok).toBe(true);
        expect((await checkCloudCredential(app, request)).ok).toBe(true);
        expect(sent.filter((one) => one.url.includes("/oidc/v1/token"))).toHaveLength(1);
        expect(sent[0]!.headers.get("authorization")).toBe(`Basic ${Buffer.from(`${GUID}:s`).toString("base64")}`);
        expect(sent.at(-1)!.headers.get("authorization")).toBe("Bearer short");
    });
});

describe("the other gateways", () => {
    it("names the Cloudflare gateway on every call", async () => {
        const credential = of("cloudflare-ai-gateway", {
            method: "pat",
            accountId: ACCOUNT,
            gatewayId: "main",
            token: "cf"
        });
        const { sent, request } = wire({ "/messages": message, "/responses": response, "/chat/completions": chat });
        for (const id of ["anthropic/claude-sonnet-5.6", "openai/gpt-6-sol", "google/gemini-3.8-flash"])
            await generateText({ model: gateways.cloudflareGatewayModel(credential, id, request), prompt: "hi" });
        const base = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1`;
        expect(sent.map((one) => one.url)).toEqual([
            `${base}/messages`,
            `${base}/responses`,
            `${base}/chat/completions`
        ]);
        expect(sent.map((one) => one.headers.get("cf-aig-gateway-id"))).toEqual(["main", "main", "main"]);
        expect(sent[0]!.headers.get("authorization")).toBe("Bearer cf");
    });

    it("sends Neon's OpenAI models to Responses and its open ones to chat", async () => {
        const credential = of("neon", {
            method: "pat",
            gatewayHost: "br-a.ai.us-east-2.aws.neon.tech",
            token: "n"
        });
        const { sent, request } = wire({ "/responses": response, "/chat/completions": chat });
        for (const id of ["gpt-6-sol", "gpt-oss-120b"])
            await generateText({ model: gateways.neonModel(credential, id, request), prompt: "hi" });
        expect(sent.map((one) => new URL(one.url).pathname)).toEqual(["/openai/v1/responses", "/v1/chat/completions"]);
    });

    it("puts the watsonx project in the body and words its tool choice", () => {
        expect(gateways.watsonxBody("p", { model: "m", tool_choice: "auto" })).toEqual({
            model: "m",
            tool_choice_option: "auto",
            project_id: "p"
        });
        const named = { type: "function", function: { name: "f" } };
        expect(gateways.watsonxBody("p", { tool_choice: named })).toEqual({ tool_choice: named, project_id: "p" });
    });

    it("finds Claude on an Azure resource's Foundry host", () => {
        expect(foundryAnthropicBase("https://acme.openai.azure.com")).toBe(
            "https://acme.services.ai.azure.com/anthropic/v1"
        );
    });
});

describe("Vertex partner models", () => {
    it("moves the model into the address and the version into Claude's body", () => {
        const credential = of("google-vertex", {
            method: "service-account",
            serviceAccount: {
                type: "service_account",
                project_id: "my-project",
                private_key: "PRIVATE KEY",
                client_email: "a@b.iam.gserviceaccount.com"
            },
            project: "my-project",
            location: "global"
        });
        const base = "https://aiplatform.googleapis.com/v1/projects/my-project/locations/global/publishers";
        expect(
            gateways.vertexPredict(credential, "anthropic", { model: "claude-opus-5-6@default", stream: true })
        ).toEqual({
            url: `${base}/anthropic/models/claude-opus-5-6@default:streamRawPredict`,
            body: { stream: true, anthropic_version: "vertex-2023-10-16" }
        });
        expect(gateways.vertexPredict(credential, "mistralai", { model: "codestral-2" })).toEqual({
            url: `${base}/mistralai/models/codestral-2:rawPredict`,
            body: { model: "codestral-2" }
        });
    });

    it("lists the partners' chat models and leaves embeddings out", () => {
        expect(cloudListsModel("google-vertex", "claude-opus-5-6@default")).toBe(true);
        expect(cloudListsModel("google-vertex", "xai/grok-4.7")).toBe(true);
        expect(cloudListsModel("google-vertex", "text-embedding-005")).toBe(false);
    });
});

describe("SAP AI Core", () => {
    const login = {
        "/oauth/token": { access_token: "sap", expires_in: 3600 },
        "/lm/deployments": { resources: [{ id: "d1" }] }
    };
    const credential = of("sap-ai-core", sapInput);

    it("answers a chat through the running orchestration deployment", async () => {
        const { sent, request } = wire({
            ...login,
            "/v2/completion": { request_id: "r", intermediate_results: {}, final_result: chat }
        });
        const model = sapModel(credential, "gpt-5.5", request);
        expect((await generateText({ model, prompt: "hi" })).text).toBe("hola");
        const call = sent.at(-1)!;
        expect(call.url).toBe(
            "https://api.ai.prod.eu-central-1.aws.ml.hana.ondemand.com/v2/inference/deployments/d1/v2/completion"
        );
        expect(call.headers.get("ai-resource-group")).toBe("default");
        expect(JSON.parse(call.body).config.modules.prompt_templating.model.name).toBe("gpt-5.5");
    });

    it("streams words and thinking out of the wrapped pieces, however they are cut", async () => {
        const piece = (delta: unknown, finish: string | null = null) => {
            const choices = [{ index: 0, delta, finish_reason: finish }];
            const result = { id: "1", created: 1, model: "m", choices };
            return `data: ${JSON.stringify({ request_id: "r", final_result: result })}\n\n`;
        };
        const text = [
            `data: ${JSON.stringify({ request_id: "r", intermediate_results: {} })}\n\n`,
            piece({ content: "", reasoning_content: [{ content: "mm" }] }),
            piece({ content: "ho" }),
            piece({ content: "la" }, "stop"),
            "data: [DONE]\n\n"
        ].join("");
        const bytes = new TextEncoder().encode(text);
        const body = new ReadableStream<Uint8Array>({
            start(out) {
                for (let at = 0; at < bytes.length; at += 37) out.enqueue(bytes.slice(at, at + 37));
                out.close();
            }
        });
        const { request } = wire({
            ...login,
            "/v2/completion": new Response(body, { headers: { "content-type": "text/event-stream" } })
        });
        const result = streamText({ model: sapModel(credential, "m", request), prompt: "hi" });
        expect(await result.text).toBe("hola");
        expect(await result.reasoningText).toBe("mm");
    });

    it("sends template marks in a message as text, and leaves an error readable", () => {
        const sent = JSON.stringify(
            sapRequest({ model: "m", messages: [{ role: "user", content: "{{?name}} {{ jinja }}" }] })
        );
        expect(sent).not.toContain("{{?");
        expect(sent).toContain("{{ jinja }}");
        const failed = `data: {"error":{"message":"no"}}`;
        expect(sapStreamLine(failed)).toBe(failed);
    });

    it("says when no orchestration deployment runs", async () => {
        const { request } = wire({ ...login, "/lm/deployments": { resources: [] } });
        expect(await checkCloudCredential(credential, request)).toEqual({ ok: false, reason: "no-orchestration" });
    });
});
