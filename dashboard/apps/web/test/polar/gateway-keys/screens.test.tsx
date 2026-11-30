/**
 * The gateway key screens as drawn: a key's probe dot with when it was asked
 * and what is left on it, the rotation list, the usage report's new figures,
 * and the `gatewayKeys` words present in both locales.
 */

import { withMessages } from "../../setup/i18n";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { flattenCatalog, type Catalog } from "@polaris/core";
import en from "../../../messages/en-US/polar.json";
import es from "../../../messages/es-ES/polar.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/(app)/polar/settings/routing-actions", () => ({ loadUsageReportAction: async () => ({}) }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: async () => ({}) }));
vi.mock("@/components/logos", () => ({ IntegrationLogo: () => null }));

const { KeyStanding, quotaText } = await import("@/components/model-keys/key-standing");
const { StrategyList, defaultPicks } = await import("@/components/model-keys/gateway-key-tools");
const { UsageReportData } = await import("@/app/(app)/polar/settings/polar-usage-report");
const { translatorFor } = await import("@/lib/i18n/translate");

const status = {
    state: "ready" as const,
    until: null,
    reason: null,
    requestsToday: 0,
    tokensToday: 0,
    tokensThisMonth: 0
};

describe("a key's standing", () => {
    it("shows the probe's dot, when it asked and what is left", () => {
        const markup = renderToStaticMarkup(
            withMessages(
                <KeyStanding
                    status={{
                        ...status,
                        probe: { state: "refused", at: new Date(Date.now() - 60_000).toISOString(), quota: { remaining: 4.5, limit: 10, unit: "usd" } }
                    }}
                />
            )
        );
        expect(markup).toContain("bg-danger");
        expect(markup).toContain("Refused by the provider");
        expect(markup).toContain("Checked");
        expect(markup).toContain("left of");
    });

    it("draws no probe line for a key never probed", () => {
        const markup = renderToStaticMarkup(withMessages(<KeyStanding status={status} />));
        expect(markup).not.toContain("Checked");
    });

    it("words a quota in its own unit", () => {
        const t = translatorFor("en-US", "polar");
        expect(quotaText({ remaining: 2, limit: null, unit: "usd" }, "en-US", t)).toBe("$2.00 left");
        expect(quotaText({ remaining: null, limit: null, unit: "usd" }, "en-US", t)).toBe("No cap on this key");
        expect(quotaText({ remaining: 3, limit: null, unit: "cny" }, "en-US", t)).toContain("CN¥");
    });
});

describe("the rotation list", () => {
    it("lists each provider with its strategy, in Spanish too", () => {
        const rows = [{ slug: "groq", name: "Groq", keys: 3, strategy: "round_robin" as const }];
        const markup = renderToStaticMarkup(withMessages(<StrategyList rows={rows} onChoose={async () => ({})} />));
        expect(markup).toContain("Groq");
        expect(markup).toContain("Each call starts on the next working key.");
        expect(markup).toContain("3 keys");
        const spanish = renderToStaticMarkup(withMessages(<StrategyList rows={rows} onChoose={async () => ({})} />, "es-ES"));
        expect(spanish).toContain("3 claves");
    });

    it("says how to start when no provider has two keys", () => {
        const markup = renderToStaticMarkup(withMessages(<StrategyList rows={[]} onChoose={async () => ({})} />));
        expect(markup).toContain("Add a second key");
    });

    it("picks matched keys that are not duplicates by default", () => {
        const row = (index: number, provider: string | null, duplicate: "stored" | "paste" | null) => ({
            index,
            variable: `V${index}`,
            line: index,
            provider,
            providerName: provider,
            hint: "",
            duplicate,
            checkable: true
        });
        expect([...defaultPicks([row(0, "groq", null), row(1, null, null), row(2, "groq", "stored"), row(3, "groq", "paste")])]).toEqual([0]);
    });
});

describe("the usage report's new figures", () => {
    it("draws success, cache, the request chart and the breakdowns", () => {
        const report = {
            range: "24h" as const,
            from: Date.parse("2026-11-29T11:00:00Z"),
            to: Date.parse("2026-11-30T10:00:00Z"),
            bucket: "hour" as const,
            totals: { answers: 8, inputTokens: 80, outputTokens: 20, cachedTokens: 5, costUsd: 0, unpriced: 0 },
            days: [{ t: Date.parse("2026-11-30T09:00:00Z"), answers: 8, inputTokens: 80, outputTokens: 20, costUsd: 0 }],
            models: [],
            chats: [],
            latency: [],
            insights: {
                attempts: 10,
                failures: 2,
                successRate: 0.8,
                cacheHits: 3,
                avgAnswerMs: 1500,
                providers: [
                    { provider: "groq", answers: 8, inputTokens: 80, outputTokens: 20, cachedTokens: 5, costUsd: 0, avgAnswerMs: 1500, failures: 2, successRate: 0.8 }
                ],
                keys: [
                    { keyId: "k", provider: "groq", name: null, owner: "other" as const, answers: 8, inputTokens: 80, outputTokens: 20, cachedTokens: 0, costUsd: 0, avgAnswerMs: null }
                ],
                people: [{ userId: "u", name: "Ada", answers: 8, tokens: 100, costUsd: 0 }]
            }
        };
        const markup = renderToStaticMarkup(
            withMessages(<UsageReportData load={{ state: "ready", report }} providers={null} onRetry={() => {}} />)
        );
        expect(markup).toContain("Success rate");
        expect(markup).toContain("80%");
        expect(markup).toContain("Requests per hour");
        expect(markup).toContain("By provider");
        expect(markup).toContain("A person&#x27;s own key");
        expect(markup).toContain("Ada");
        expect(markup).toContain("1.5 s");
    });
});

describe("the words", () => {
    it("exist under gatewayKeys in both locales, key for key", () => {
        const english = [...flattenCatalog((en as { gatewayKeys: Catalog }).gatewayKeys as Catalog).keys()].sort();
        const spanish = [...flattenCatalog((es as { gatewayKeys: Catalog }).gatewayKeys as Catalog).keys()].sort();
        expect(english.length).toBeGreaterThan(50);
        expect(spanish).toEqual(english);
    });
});
