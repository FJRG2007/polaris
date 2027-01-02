/**
 * A retired provider stays a row, so a stored key keeps its name, and nobody
 * is invited to make a new one.
 */

import { describe, expect, it } from "vitest";
import { describe as describeProvider, MODEL_PROVIDER_SEEDS } from "@/lib/integrations/model-providers";

describe("Meta's Llama API", () => {
    const llama = MODEL_PROVIDER_SEEDS.find((seed) => seed.slug === "llama")!;

    it("is marked shut down, with nowhere to make or check a key", () => {
        expect(llama.status).toMatchObject({ state: "deprecated", reason: "shutdown" });
        expect(llama.keyUrl).toBeUndefined();
        expect(llama.probe).toBeUndefined();
    });

    it("says so where it is described", () => {
        expect(describeProvider(llama)).toBe(llama.summary);
        expect(llama.summary).toMatch(/retired/);
    });
});
