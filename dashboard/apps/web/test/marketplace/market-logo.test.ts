/**
 * A marketplace card is drawn with its maker's own logo, not a monogram, for
 * every maker the catalogs name in a spelling the logo registry does not.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hasIntegrationLogo } from "@/components/logos";
import { PROVIDER_LOGO_FILES } from "@/components/provider-logo-files";
import { MAKER_LOGO, marketLogoCandidates } from "@/lib/marketplace/logo";

const entry = (id: string, source: string, maker: string) => ({ id, source, maker });

function drawnAs(item: { id: string; source: string; maker: string }): string | undefined {
    return marketLogoCandidates(item).find((candidate) => hasIntegrationLogo(candidate));
}

describe("marketLogoCandidates", () => {
    it("starts from the models.dev provider inside the id", () => {
        expect(
            marketLogoCandidates(
                entry("models.dev:moonshotai/kimi-k2", "models.dev", "Moonshot AI")
            )[0]
        ).toBe("moonshotai");
        expect(drawnAs(entry("models.dev:moonshotai/kimi-k2", "models.dev", "Moonshot AI"))).toBe(
            "moonshotai"
        );
    });

    it("maps a router's or the hub's spelling of a maker onto the registry", () => {
        expect(drawnAs(entry("openrouter:z-ai/glm-4.6", "openrouter", "Z.ai"))).toBe("zai");
        expect(drawnAs(entry("openrouter:google/gemini-2.5-pro", "openrouter", "Google"))).toBe(
            "google-ai"
        );
        expect(drawnAs(entry("openrouter:x-ai/grok-4", "openrouter", "xAI"))).toBe("xai");
        expect(
            drawnAs(entry("huggingface:meta-llama/Llama-3.3-70B", "huggingface", "meta-llama"))
        ).toBe("llama");
        expect(
            drawnAs(entry("huggingface:deepseek-ai/DeepSeek-V3", "huggingface", "deepseek-ai"))
        ).toBe("deepseek");
        expect(drawnAs(entry("huggingface:Qwen/Qwen3-8B", "huggingface", "Qwen"))).toBe("qwen");
        expect(
            drawnAs(entry("huggingface:ibm-granite/granite-3", "huggingface", "ibm-granite"))
        ).toBe("ibm-granite");
        expect(
            drawnAs(
                entry(
                    "huggingface:black-forest-labs/FLUX.1-dev",
                    "huggingface",
                    "black-forest-labs"
                )
            )
        ).toBe("black-forest-labs");
    });

    it.each([
        ["Kilo Gateway", "kilo"],
        ["Vercel AI Gateway", "vercel"],
        ["DevPass (LLM Gateway)", "llmgateway"],
        ["Venice AI", "venice"],
        ["Alibaba Coding Plan (China)", "alibaba-coding-plan"],
        ["Vertex (Anthropic)", "google-vertex-anthropic"],
        ["Inference Cooperative", "inference-coop"],
        ["CoreWeave", "wandb"]
    ])("draws the provider listed as %s with its own mark", (name, slug) => {
        expect(drawnAs(entry("", "", name))).toBe(slug);
    });

    it("reads the router's display names too", () => {
        expect(drawnAs(entry("openrouter:aion-labs/aion-1.0", "openrouter", "AionLabs"))).toBe(
            "aion"
        );
        expect(
            drawnAs(entry("openrouter:thinking-machines/x", "openrouter", "Thinking Machines"))
        ).toBe("thinkingmachines");
    });

    it("falls back to the host for a catalog that names no maker", () => {
        expect(drawnAs(entry("huggingface:gpt2", "huggingface", ""))).toBe("huggingface");
        expect(drawnAs(entry("bedrock:x.y", "bedrock", "Somebody New"))).toBe("aws");
    });

    it("leaves an unknown maker to the monogram", () => {
        expect(
            drawnAs(entry("huggingface:nobody-lab/model", "huggingface", "nobody-lab"))
        ).toBeUndefined();
    });

    it("points every alias at a slug the registry draws", () => {
        for (const [maker, slug] of Object.entries(MAKER_LOGO))
            expect(hasIntegrationLogo(slug), `${maker} -> ${slug}`).toBe(true);
    });
});

describe("provider logo files", () => {
    it("exist for every file the registry points at", () => {
        const missing = Object.entries(PROVIDER_LOGO_FILES)
            .filter(([, file]) => !existsSync(join(process.cwd(), "public", file.src)))
            .map(([slug]) => slug);
        expect(missing).toEqual([]);
    });
});
