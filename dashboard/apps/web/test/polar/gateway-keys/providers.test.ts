/**
 * The free-tier providers the gateway added: each in the catalog
 * table and the endpoint table, with an https base URL and a wire; the
 * keyless ones off until an administrator switches them on; Cloudflare's
 * key split into its account and token.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => new Map<string, string | null>());
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => void settings.set(key, value)
}));
vi.mock("@polaris/db", () => ({ prisma: {} }));

const { MODEL_PROVIDER_SEEDS } = await import("@/lib/integrations/model-providers");
const { PROVIDER_ENDPOINTS, endpointForKey, cloudflareKey } = await import("@/lib/polar/provider-endpoints");
const keyless = await import("@/lib/polar/keyless");

/** Every provider this change added, and the base URL it documents. */
const ADDED: Record<string, string> = {
    llm7: "https://api.llm7.io/v1",
    aihorde: "https://oai.aihorde.net/v1",
    pollinations: "https://gen.pollinations.ai/v1",
    routeway: "https://api.routeway.ai/v1",
    navy: "https://api.navy/v1",
    sealion: "https://api.sea-lion.ai/v1",
    agnes: "https://apihub.agnes-ai.com/v1",
    aion: "https://api.aionlabs.ai/v1",
    reka: "https://api.reka.ai/v1",
    zhipu: "https://open.bigmodel.cn/api/paas/v4",
    qianfan: "https://qianfan.baidubce.com/v2",
    xfyun: "https://spark-api-open.xf-yun.com/v1",
    cohere: "https://api.cohere.ai/compatibility/v1"
};

/** The free-tier ones that were already here, and must stay reachable. */
const ALREADY = ["mistral", "nvidia", "huggingface", "ollama-cloud", "kilo", "ovhcloud", "siliconflow", "requesty", "anyapi", "modelscope", "volcengine", "longcat", "unorouter", "orcarouter", "zai"];

beforeEach(() => {
    settings.clear();
    keyless.resetKeyless();
});

describe("the provider tables", () => {
    it("carry every added provider with its base URL and wire", () => {
        const seeds = new Map(MODEL_PROVIDER_SEEDS.map((seed) => [seed.slug, seed]));
        for (const [slug, baseUrl] of Object.entries(ADDED)) {
            expect(seeds.has(slug), slug).toBe(true);
            expect(PROVIDER_ENDPOINTS[slug], slug).toEqual({ api: "openai", baseUrl });
            const seed = seeds.get(slug)!;
            if (seed.outsideIndex) {
                expect(seed.baseUrl, slug).toBe(baseUrl);
                expect(seed.wire, slug).toBe("openai");
            }
        }
        for (const slug of ALREADY) expect(PROVIDER_ENDPOINTS[slug], slug).toBeDefined();
        expect(seeds.get("cloudflare-workers-ai")?.probe).toBe("https://api.cloudflare.com/client/v4/user/tokens/verify");
    });

    it("splits a Workers AI key into its account and token, and refuses any other shape", () => {
        const account = "0123456789abcdef0123456789abcdef";
        const keyed = endpointForKey("cloudflare-workers-ai", `${account}:tok_123`);
        expect(keyed).toEqual({
            endpoint: { api: "openai", baseUrl: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1` },
            apiKey: "tok_123"
        });
        expect(endpointForKey("cloudflare-workers-ai", "tok_only")).toBeNull();
        expect(cloudflareKey("not-hex:tok")).toBeNull();
        expect(endpointForKey("groq", "gsk")).toBeNull();
        expect(endpointForKey("llm7", "abc")).toEqual({ endpoint: PROVIDER_ENDPOINTS.llm7, apiKey: "abc" });
    });
});

describe("keyless providers", () => {
    it("are each a provider Polar can call", () => {
        for (const provider of keyless.KEYLESS_PROVIDERS) {
            expect(PROVIDER_ENDPOINTS[provider.slug], provider.slug).toBeDefined();
        }
        expect(keyless.KEYLESS_PROVIDERS.find((one) => one.slug === "aihorde")?.secret).toBe("0000000000");
    });

    it("are all off on a deployment that never chose", async () => {
        expect([...(await keyless.enabledKeyless())]).toEqual([]);
        expect(await keyless.keylessSecret("llm7")).toBeNull();
    });

    it("answer once switched on, unknown names dropped", async () => {
        const on = await keyless.setEnabledKeyless(["llm7", "aihorde", "made-up"]);
        expect([...on].sort()).toEqual(["aihorde", "llm7"]);
        expect(settings.get("polar.keyless.enabled")).toBe('["aihorde","llm7"]');
        keyless.resetKeyless();
        expect(await keyless.keylessSecret("aihorde")).toBe("0000000000");
        expect(await keyless.keylessSecret("llm7")).toBe("");
        expect(await keyless.keylessSecret("kilo")).toBeNull();
        expect(await keyless.keylessSecret("groq")).toBeNull();
    });

    it("read anything unreadable as none", () => {
        expect([...keyless.keylessListOf("not json")]).toEqual([]);
        expect([...keyless.keylessListOf('{"llm7":true}')]).toEqual([]);
        expect([...keyless.keylessListOf('["llm7", 3]')]).toEqual(["llm7"]);
    });
});
