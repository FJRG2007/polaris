/**
 * A model server added as taking no key is a credential of the deployment's
 * with an empty secret, and stops being one the moment it is unmarked.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = new Map<string, string>();
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));

const keyless = await import("../../../src/lib/polar/keyless");
const { customProviderSchema, prefillFromDiscovery, EMPTY_PROVIDER_FORM } = await import(
    "../../../src/lib/integrations/custom-provider-schema"
);

beforeEach(() => {
    settings.clear();
    keyless.resetKeyless();
});

describe("a provider that takes no key", () => {
    it("answers with an empty secret once marked, and not before or after", async () => {
        expect(await keyless.keylessSecret("home-vllm")).toBeNull();
        await keyless.setCustomKeyless("home-vllm", true);
        expect(await keyless.keylessSecret("home-vllm")).toBe("");
        expect([...(await keyless.keylessProviders())]).toEqual(["home-vllm"]);
        await keyless.setCustomKeyless("home-vllm", false);
        expect(await keyless.keylessSecret("home-vllm")).toBeNull();
    });

    it("keeps the switched-on list apart", async () => {
        await keyless.setCustomKeyless("home-vllm", true);
        await keyless.setEnabledKeyless(["llm7"]);
        expect([...(await keyless.keylessProviders())].sort()).toEqual(["home-vllm", "llm7"]);
        expect([...(await keyless.enabledKeyless())]).toEqual(["llm7"]);
    });

    it("is ticked by a look that got in without one", () => {
        const found = { state: "found", baseUrl: "http://192.168.1.20:8000/v1", auth: "none", models: ["qwen"] };
        const form = prefillFromDiscovery(found, "http://192.168.1.20:8000/v1", EMPTY_PROVIDER_FORM);
        expect(form.keyless).toBe("yes");
        expect(customProviderSchema.parse({ ...form, name: "Home vLLM", envVar: "HOME_VLLM_API_KEY" }).keyless).toBe(true);
    });
});
