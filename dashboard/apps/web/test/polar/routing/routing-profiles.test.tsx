/**
 * The routing profiles screen: each profile by its name (the unnamed one as
 * "Default") with the default marked, the controls only when it can be
 * changed; the conversation settings; the live scores best first under the
 * picked strategy, with their empty, loading and failed states. And every
 * gatewayRouting word the screens and the routes use, in both languages.
 */

import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { POLAR_ROUTING_DEFAULTS, applyProfileOp, type PolarRouting } from "@/lib/polar/routing";
import type { RouteScoreRow } from "@/lib/polar/routing-scores";

vi.mock("@/components/i18n/i18n-provider", () => ({
    useTranslations: () => {
        const t = (key: string, values?: Record<string, unknown>) =>
            values ? `${key}${JSON.stringify(values)}` : key;
        return Object.assign(t, { rich: t });
    }
}));
vi.mock("@/components/confirm-dialog", () => ({ useConfirm: () => [async () => true, null] }));

const { ProfilesEditor, RouteScores, SessionRoutingSettings, sortedScores, localProfileOp } = await import(
    "@/components/polar/routing-profiles"
);

function withCoding(): PolarRouting {
    const result = applyProfileOp(POLAR_ROUTING_DEFAULTS, { type: "add", name: "Coding" });
    if (!result.ok) throw new Error("not added");
    return result.routing;
}

const row = (model: string, patch: Partial<RouteScoreRow> = {}): RouteScoreRow => ({
    provider: "groq",
    model,
    name: model,
    attempts: 4,
    successRate: 0.75,
    avgLatencyMs: 300,
    latencyMs: 1_500,
    ttftMs: 200,
    reliability: 0.8,
    confidence: 0.5,
    parts: { reliability: 0.8, speed: 0.6, capability: 0.5, cost: 0.5, headroom: 1 },
    scores: { balanced: 0.5, smart: 0.5, fast: 0.5, reliable: 0.5, cheap: 0.5, custom: 0.5 },
    ...patch
});

describe("ProfilesEditor", () => {
    it("names each profile, marks the default and offers the controls", () => {
        const html = renderToStaticMarkup(
            <ProfilesEditor value={withCoding()} onOp={() => null} selected={null} onSelect={() => undefined} />
        );
        expect(html).toContain("gatewayRouting.profiles.defaultName");
        expect(html).toContain("Coding");
        expect(html).toContain("gatewayRouting.profiles.defaultBadge");
        expect(html).toContain("gatewayRouting.profiles.add");
        expect(html).toContain("gatewayRouting.profiles.makeDefault");
        expect(html).toContain("gatewayRouting.strategy.names.balanced");
        expect(html).toContain("gatewayRouting.pool.label");
    });

    it("shows everything as text when the routing is only being shown", () => {
        const html = renderToStaticMarkup(
            <ProfilesEditor value={withCoding()} selected={null} onSelect={() => undefined} />
        );
        expect(html).not.toContain("gatewayRouting.profiles.add");
        expect(html).not.toContain("gatewayRouting.profiles.rename");
        expect(html).toContain("Coding");
    });

    it("applies a change locally for the admin editor, or answers why not", () => {
        let next: PolarRouting | null = null;
        expect(localProfileOp(POLAR_ROUTING_DEFAULTS, { type: "add", name: "Fast" }, (value) => (next = value))).toBe(
            "profileName"
        );
        expect(next).toBeNull();
        expect(localProfileOp(POLAR_ROUTING_DEFAULTS, { type: "add", name: "Night" }, (value) => (next = value))).toBeNull();
        expect(next!.profiles.map((profile) => profile.name)).toEqual(["", "Night"]);
    });
});

describe("SessionRoutingSettings", () => {
    it("shows the sticky window, the handoff note and the task share", () => {
        const html = renderToStaticMarkup(<SessionRoutingSettings value={POLAR_ROUTING_DEFAULTS} onChange={() => undefined} />);
        expect(html).toContain("gatewayRouting.sessions.sticky");
        expect(html).toContain("gatewayRouting.sessions.handoff");
        expect(html).toContain("gatewayRouting.sessions.taskShare");
    });
});

describe("RouteScores", () => {
    it("lists the models best first under the strategy, those with evidence before those without", () => {
        const rows = [
            row("slow", { scores: { ...row("x").scores, fast: 0.2 } }),
            row("unseen", { confidence: 0, scores: { ...row("x").scores, fast: 0.99 } }),
            row("quick", { scores: { ...row("x").scores, fast: 0.9 } })
        ];
        expect(sortedScores(rows, "fast").map((entry) => entry.model)).toEqual(["quick", "slow", "unseen"]);
        const html = renderToStaticMarkup(<RouteScores rows={rows} strategy="fast" />);
        expect(html.indexOf("quick")).toBeLessThan(html.indexOf("slow"));
        expect(html).toContain("gatewayRouting.scores.success");
    });

    it("says when there is nothing yet, when it failed, and holds a place while it loads", () => {
        expect(renderToStaticMarkup(<RouteScores rows={[]} strategy="balanced" />)).toContain("gatewayRouting.scores.empty");
        expect(renderToStaticMarkup(<RouteScores rows={null} strategy="balanced" failed onRetry={() => undefined} />)).toContain(
            "gatewayRouting.scores.failed"
        );
        expect(renderToStaticMarkup(<RouteScores rows={null} strategy="balanced" />)).toContain("aria-hidden");
    });
});

describe("the gatewayRouting words", () => {
    const web = resolve(__dirname, "../../..");
    const catalog = (locale: string) =>
        (JSON.parse(readFileSync(join(web, "messages", locale, "polar.json"), "utf8")) as { gatewayRouting: unknown })
            .gatewayRouting;
    const flatten = (value: unknown, prefix = ""): string[] =>
        typeof value === "object" && value !== null
            ? Object.entries(value).flatMap(([key, inner]) => flatten(inner, prefix ? `${prefix}.${key}` : key))
            : [prefix];

    it("has the same keys in both languages", () => {
        expect(flatten(catalog("es-ES")).sort()).toEqual(flatten(catalog("en-US")).sort());
    });

    it("has every key the code names", () => {
        const files = [
            "src/components/polar/routing-profiles.tsx",
            "src/components/polar/elements/model-selector.tsx",
            "src/components/polar/polar-panel.tsx",
            "src/components/polar/polar-failure.tsx",
            "src/app/(app)/polar/settings/routing-actions.ts",
            "src/app/(app)/admin/apps/[appId]/settings/_polar/routing-card.tsx",
            "src/lib/polar/routing-keys.ts"
        ];
        const keys = new Set(flatten(catalog("en-US")));
        const dynamic = /\$\{/;
        for (const file of files) {
            const text = readFileSync(join(web, file), "utf8");
            for (const match of text.matchAll(/["`]gatewayRouting\.([A-Za-z0-9_.${}\s?:"'()]+?)["`]/g)) {
                const key = match[1]!;
                if (dynamic.test(key)) {
                    const stem = key.slice(0, key.indexOf("${")).replace(/\.$/, "");
                    expect([...keys].some((entry) => entry.startsWith(`${stem}.`)), `${file}: ${key}`).toBe(true);
                } else {
                    expect(keys.has(key), `${file}: ${key}`).toBe(true);
                }
            }
        }
        for (const group of ["refusals", "errors", "strategy.names", "strategy.hints", "picker.strategies"]) {
            expect([...keys].filter((entry) => entry.startsWith(`${group}.`)).length).toBeGreaterThan(0);
        }
        for (const reason of ["unknown_profile", "no_tool_model", "no_vision_model"]) expect(keys.has(`refusals.${reason}`)).toBe(true);
        for (const strategy of ["balanced", "smart", "fast", "reliable", "cheap", "custom"]) {
            expect(keys.has(`strategy.names.${strategy}`)).toBe(true);
            expect(keys.has(`strategy.hints.${strategy}`)).toBe(true);
        }
        for (const refusal of ["profileName", "duplicateProfile", "tooManyProfiles", "unknownProfile", "lastProfile", "tooFast"]) {
            expect(keys.has(`errors.${refusal}`)).toBe(true);
        }
    });
});
