/**
 * Every integration in the catalog has a logo of its own.
 *
 * The fallback is a generic block, and a generic block is indistinguishable from
 * a logo that failed to load: a card whose whole job is to be recognized at a
 * glance instead reads as one that is broken. Six of them were drawing it -
 * Criminal IP, Minecraft, Krisp, Tenor, Giphy and the gateway - and nothing said
 * so, because a missing entry in a map is not an error anywhere.
 *
 * This is the check that makes adding an integration without its mark fail here
 * rather than on the screen.
 */

import { join, relative } from "node:path";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createElement } from "react";
import { AGENT_CLIS } from "@polaris/core";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentLogo, IntegrationLogo, hasIntegrationLogo } from "@/components/logos";
import { MODEL_PROVIDER_SEEDS } from "@/lib/integrations/model-providers";
import { INTEGRATIONS } from "@/lib/integrations/registry";
import { DEVICE_CONNECTIONS } from "@polaris-app/places/src/lib/device-connections";
import { SPEECH_PROVIDER_SEEDS } from "@/lib/integrations/speech-providers";
import { INDEX_MONOGRAMS, PROVIDER_LOGO_FILES } from "@/components/provider-logo-files";
import { vendorKey } from "@/components/model-keys/connection-hub";
import { KEYLESS_PROVIDERS } from "@/lib/polar/keyless";
import { marketLogoCandidates } from "@/lib/marketplace/logo";
import { marketLogoSlug } from "@/components/polar/model-market-card";

describe("integration logos", () => {
    it("resolves the model makers a picker draws beside a model", () => {
        for (const maker of ["anthropic", "openai", "google"])
            expect(hasIntegrationLogo(maker)).toBe(true);
    });

    it("covers every entry in the catalog", () => {
        const missing = INTEGRATIONS.filter(
            (entry) =>
                !hasIntegrationLogo(
                    entry.slug,
                    entry.category === "Models" ? entry.name : undefined
                )
        ).map((entry) => entry.slug);
        expect(missing).toEqual([]);
    });

    it("covers every make Places can connect", () => {
        // A make's picker tile draws its logo by slug; one missing here is a
        // brand drawn as the generic block. An empty slug is the deliberate
        // "not a brand" of a protocol-level connection.
        const missing = DEVICE_CONNECTIONS.filter(
            (entry) => entry.logo && !hasIntegrationLogo(entry.logo)
        ).map((entry) => entry.logo);
        expect(missing).toEqual([]);
    });

    it("does not claim one for something that is not in the catalog", () => {
        // The map is keyed by slug and nothing checks the spelling, so a typo
        // would otherwise be a logo registered for an integration that does not
        // exist while the real one draws the block.
        expect(hasIntegrationLogo("not-an-integration")).toBe(false);
    });
});

/**
 * The providers and agents with no official mark that could be sourced (the
 * vendor's own file, Simple Icons, svgl or an Iconify logo set). Everything else
 * in the seeded table and the agent catalog must draw its mark, so a mark that
 * stops being wired - or one added without leaving this list - fails here.
 * Empty: every seeded provider's mark was found (`PROVIDER_FILES` in
 * `components/logos.tsx` names where each came from).
 */
const MONOGRAM_PROVIDERS: string[] = [];
// Every cataloged agent has a mark: Aider and Crush are drawn from the files
// Agent Orchestrator ships for them, like the agents added from its catalog.
const MONOGRAM_AGENTS: string[] = [];

/** A monogram is the one logo drawn as a tinted span of letters, marked as one
 *  (a mark drawn from a file as a mask is a span too). */
function isMonogram(markup: string): boolean {
    return markup.includes("data-monogram");
}

describe("provider and agent logos", () => {
    it.each(MODEL_PROVIDER_SEEDS.map((seed) => [seed.slug, seed.name]))(
        "provider %s",
        (slug, name) => {
            const markup = renderToStaticMarkup(createElement(IntegrationLogo, { slug, name }));
            expect(isMonogram(markup)).toBe(MONOGRAM_PROVIDERS.includes(slug));
        }
    );

    it.each(AGENT_CLIS.map((cli) => [cli.id, cli.label]))("agent %s", (id, label) => {
        const markup = renderToStaticMarkup(createElement(AgentLogo, { id, label }));
        expect(isMonogram(markup)).toBe(MONOGRAM_AGENTS.includes(id));
    });

    it.each([
        "claude-subscription",
        "claude-subscription.0190c6a0",
        "chatgpt-plan",
        "opencode-free"
    ])("draws %s with its vendor's mark", (slug) => {
        const markup = renderToStaticMarkup(createElement(IntegrationLogo, { slug, name: "Mine" }));
        expect(isMonogram(markup)).toBe(false);
    });

    it("lists only slugs that exist", () => {
        const seeds = new Set(MODEL_PROVIDER_SEEDS.map((seed) => seed.slug));
        const agents = new Set(AGENT_CLIS.map((cli) => cli.id));
        expect(MONOGRAM_PROVIDERS.filter((slug) => !seeds.has(slug))).toEqual([]);
        expect(MONOGRAM_AGENTS.filter((id) => !agents.has(id))).toEqual([]);
    });

    it("points every image mark at a file that is in public/", () => {
        for (const cli of AGENT_CLIS) {
            const markup = renderToStaticMarkup(
                createElement(AgentLogo, { id: cli.id, label: cli.label })
            );
            for (const [, src] of markup.matchAll(/src="([^"]+)"/g)) {
                expect(
                    existsSync(join(process.cwd(), "public", src ?? "")),
                    `${cli.id}: ${src}`
                ).toBe(true);
            }
        }
        for (const seed of MODEL_PROVIDER_SEEDS) {
            const markup = renderToStaticMarkup(
                createElement(IntegrationLogo, { slug: seed.slug, name: seed.name })
            );
            const files = [...markup.matchAll(/src="(\/[^"]+)"|url\((\/[^)]+)\)/g)].map(
                (match) => match[1] ?? match[2]
            );
            for (const src of files) {
                expect(
                    existsSync(join(process.cwd(), "public", src ?? "")),
                    `${seed.slug}: ${src}`
                ).toBe(true);
            }
        }
    });

    it("draws an index provider filed under a vendor whose mark it already has", () => {
        // The index lists regions and plans under slugs of their own; each is
        // its vendor's, and a monogram beside the vendor's own mark reads as a
        // different company.
        const rows: [string, string][] = [
            ["alibaba-cn", "Alibaba (China)"],
            ["minimax-coding-plan", "MiniMax Token Plan"],
            ["zhipuai", "Zhipu AI"],
            ["stepfun", "StepFun (China)"],
            ["kimi-code-plan-global", "Kimi For Coding"],
            ["commandcode", "CommandCode"]
        ];
        for (const [slug, name] of rows) {
            const markup = renderToStaticMarkup(createElement(IntegrationLogo, { slug, name }));
            expect(isMonogram(markup), slug).toBe(false);
        }
        // One nothing is known of still draws its letters.
        const unknown = renderToStaticMarkup(
            createElement(IntegrationLogo, { slug: "zzz-new", name: "Zzz" })
        );
        expect(isMonogram(unknown)).toBe(true);
    });

    it("draws the maker Add connection groups an agent's ways under", () => {
        // A maker with more than one way in and no provider of its name is an
        // entry of its own, drawn by its folded name (`groupConnections`).
        for (const cli of AGENT_CLIS) {
            if (!cli.vendor.trim()) continue;
            const slug = vendorKey(cli.vendor);
            const markup = renderToStaticMarkup(
                createElement(IntegrationLogo, { slug, name: cli.vendor })
            );
            expect(isMonogram(markup), `${cli.id}: ${slug}`).toBe(false);
        }
    });

    it("draws a maker a router files under its organization or another case", () => {
        for (const slug of [
            "zai-org",
            "deepseek-ai",
            "meta-llama",
            "x-ai",
            "Qwen",
            "MiniMaxAI",
            "~anthropic"
        ]) {
            const markup = renderToStaticMarkup(
                createElement(IntegrationLogo, { slug, name: slug })
            );
            expect(isMonogram(markup), slug).toBe(false);
        }
    });

    it("draws every speech provider's own mark", () => {
        for (const seed of SPEECH_PROVIDER_SEEDS) {
            const markup = renderToStaticMarkup(
                createElement(IntegrationLogo, { slug: seed.slug })
            );
            expect(isMonogram(markup), seed.slug).toBe(false);
        }
    });

    it("keeps the monogram for a slug nobody knows", () => {
        const markup = renderToStaticMarkup(
            createElement(AgentLogo, { id: "some-new-agent", label: "Some New Agent" })
        );
        expect(isMonogram(markup)).toBe(true);
    });
});

/**
 * The index's long tail: the providers models.dev adds to the catalog at
 * runtime. Each one with a file draws it; each one without is listed with its
 * reason in `INDEX_MONOGRAMS`, and that list may only get shorter.
 */
describe("index provider logos", () => {
    const MONOGRAM_CEILING = 0;

    it("draws every provider that has a file, from a file that is in public/", () => {
        for (const [slug, file] of Object.entries(PROVIDER_LOGO_FILES)) {
            const markup = renderToStaticMarkup(
                createElement(IntegrationLogo, { slug, name: slug })
            );
            expect(isMonogram(markup), slug).toBe(false);
            expect(markup, slug).toContain(file.src);
            expect(
                existsSync(join(process.cwd(), "public", file.src)),
                `${slug}: ${file.src}`
            ).toBe(true);
        }
    });

    it("draws a chip mark on a dark backdrop of its own", () => {
        const chips = Object.entries(PROVIDER_LOGO_FILES).filter(([, file]) => file.ink === "chip");
        expect(chips.map(([slug]) => slug)).toContain("302ai");
        for (const [slug, file] of chips) {
            const markup = renderToStaticMarkup(
                createElement(IntegrationLogo, { slug, name: slug })
            );
            expect(markup, slug).toMatch(
                /data-chip[^>]*bg-\[#171717\]|bg-\[#171717\][^>]*data-chip/
            );
            expect(markup, slug).toContain(`<img src="${file.src}"`);
        }
    });

    it("keeps the monogram only for the providers listed with a reason", () => {
        const listed = Object.keys(INDEX_MONOGRAMS);
        expect(listed.length).toBeLessThanOrEqual(MONOGRAM_CEILING);
        for (const slug of listed) {
            expect(INDEX_MONOGRAMS[slug]?.length ?? 0, slug).toBeGreaterThan(0);
            expect(slug in PROVIDER_LOGO_FILES, slug).toBe(false);
            const markup = renderToStaticMarkup(
                createElement(IntegrationLogo, { slug, name: slug })
            );
            expect(isMonogram(markup), slug).toBe(true);
        }
    });
});

/** Every SVG under public/logos, recursively. */
function logoSvgs(dir = join(process.cwd(), "public", "logos")): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
            ? logoSvgs(join(dir, entry.name))
            : entry.name.endsWith(".svg")
              ? [join(dir, entry.name)]
              : []
    );
}

describe("logo files", () => {
    // A logo is served from our own origin, so a file that can run or fetch
    // anything is a hole even if no browser would run it from an <img>: a tab
    // opened on its address would.
    it.each(logoSvgs().map((path) => [relative(process.cwd(), path).replace(/\\/g, "/"), path]))(
        "%s is inert",
        (_name, path) => {
            const svg = readFileSync(path, "utf8");
            expect(svg).toMatch(/^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/);
            expect(svg).not.toMatch(/<script|<foreignObject|<iframe|<embed|<object|javascript:/i);
            expect(svg).not.toMatch(/\son[a-z]+\s*=/i);
            for (const [, href] of svg.matchAll(/href\s*=\s*"([^"]*)"/g)) {
                expect(href).toMatch(/^#|^data:image\/(png|jpeg|webp);base64,/);
            }
            for (const [, target] of svg.matchAll(/url\(\s*['"]?([^)'"]*)/g)) {
                expect(target).toMatch(/^#/);
            }
        }
    );
});

describe("provider marks where the picker draws them", () => {
    /** The generic block is lucide's Blocks icon: what a slug with no mark of its own draws. */
    const generic = (markup: string) => markup.includes("lucide-blocks") || isMonogram(markup);

    it("draws every provider the model picker can list from its slug alone", () => {
        // A model's row in the picker passes only the provider's slug, no name
        // to make a monogram from: a slug without a mark is the generic block.
        const slugs = [
            ...new Set([
                ...MODEL_PROVIDER_SEEDS.map((seed) => seed.slug),
                ...KEYLESS_PROVIDERS.map((provider) => provider.slug)
            ])
        ];
        const missing = slugs.filter((slug) =>
            generic(renderToStaticMarkup(createElement(IntegrationLogo, { slug })))
        );
        expect(missing).toEqual([]);
        for (const slug of ["free-ai", "experiential"])
            expect(renderToStaticMarkup(createElement(IntegrationLogo, { slug }))).toContain(
                `/logos/providers/${slug}.`
            );
    });

    it("draws the marketplace's provider names with their own marks", () => {
        for (const name of ["OpenRouter", "Amazon Bedrock"]) {
            const slug = marketLogoSlug({ id: "", source: "", maker: name }, name);
            expect(hasIntegrationLogo(slug), name).toBe(true);
            const markup = renderToStaticMarkup(createElement(IntegrationLogo, { slug, name }));
            expect(generic(markup), name).toBe(false);
        }
    });
});
