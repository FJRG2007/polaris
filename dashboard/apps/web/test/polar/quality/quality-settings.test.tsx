// @vitest-environment jsdom
/**
 * The Quality section of Polar's settings: its defaults, what it saves, who
 * may save (the owner of the account, never somebody viewing as them, and only
 * models they can use), its words in both locales, and the places Fusion is
 * offered (the picker, `/v1/models`) and asked for (the `fusion` field).
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MessagesWrapper } from "../../setup/i18n";

const state = vi.hoisted(() => ({
    viewingAs: false as boolean,
    use: true,
    upserts: [] as unknown[],
    saved: [] as unknown[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        polarQualitySettings: {
            findUnique: vi.fn(async () => null),
            upsert: vi.fn(async (input: unknown) => {
                state.upserts.push(input);
                return {};
            })
        }
    }
}));
vi.mock("@/lib/session", () => ({
    requireUser: vi.fn(async () => ({ id: "u1", viewingAs: state.viewingAs ? { id: "x" } : null })),
    getSession: vi.fn()
}));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: vi.fn(async () => ({ ok: true, retryAfterMs: 0 })) }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: vi.fn(async () => ({ use: state.use })) }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/polar/models", () => ({
    polarModelOptions: vi.fn(async () => [
        {
            provider: "a",
            name: "A",
            payers: ["own"],
            models: [
                { provider: "a", model: "m1" },
                { provider: "a", model: "m2" }
            ]
        }
    ])
}));

const actions = await import("@/app/(app)/polar/settings/quality-actions");
const { qualitySettings } = await import("@/lib/polar/quality/settings");
const { DEFAULT_QUALITY_SETTINGS, qualitySettingsSchema, fusionPresetOf } = await import("@/lib/polar/quality/settings-shared");
const { fusionPickerGroup } = await import("@/lib/polar/quality/fusion-picker");
const { fusionFieldOf, fusionModelEntries, withFusionModels, withQualityHeaders } = await import("@/lib/polar/quality/compat-quality");

const preset = {
    name: "team",
    panel: [
        { provider: "a", model: "m1" },
        { provider: "a", model: "m2" }
    ],
    judge: null,
    strategy: "synthesize" as const
};

beforeEach(() => {
    state.viewingAs = false;
    state.use = true;
    state.upserts.length = 0;
});
afterEach(cleanup);

describe("stored settings", () => {
    it("are every default with no row, so Fusion and compression need no setup", async () => {
        expect(await qualitySettings("u1")).toEqual(DEFAULT_QUALITY_SETTINGS);
        expect(DEFAULT_QUALITY_SETTINGS).toEqual({ compressChat: "off", compressApi: "off", presets: [], defaultPreset: null });
    });

    it("refuse duplicate names, an unknown default and panels out of bounds", () => {
        const base = { ...DEFAULT_QUALITY_SETTINGS, presets: [preset] };
        expect(qualitySettingsSchema.safeParse(base).success).toBe(true);
        expect(qualitySettingsSchema.safeParse({ ...base, presets: [preset, preset] }).success).toBe(false);
        expect(qualitySettingsSchema.safeParse({ ...base, defaultPreset: "ghost" }).success).toBe(false);
        expect(qualitySettingsSchema.safeParse({ ...base, presets: [{ ...preset, panel: [preset.panel[0]] }] }).success).toBe(false);
        expect(
            qualitySettingsSchema.safeParse({ ...base, presets: [{ ...preset, panel: [preset.panel[0], preset.panel[0]] }] }).success
        ).toBe(false);
        expect(qualitySettingsSchema.safeParse({ ...base, presets: [{ ...preset, name: "Has Spaces" }] }).success).toBe(false);
    });
});

describe("saving", () => {
    it("saves for the person themselves, under their own id", async () => {
        const result = await actions.saveQuality({ ...DEFAULT_QUALITY_SETTINGS, compressChat: "lossless", presets: [preset] });
        expect(result.ok).toBe(true);
        expect(state.upserts[0]).toMatchObject({ where: { ownerId: "u1" }, create: { ownerId: "u1", compressChat: "lossless" } });
    });

    it("refuses somebody viewing as another account, or without Polar", async () => {
        state.viewingAs = true;
        expect(await actions.saveQuality(DEFAULT_QUALITY_SETTINGS)).toEqual({ ok: false, error: "gatewayQuality.errors.viewingAs" });
        state.viewingAs = false;
        state.use = false;
        expect(await actions.saveQuality(DEFAULT_QUALITY_SETTINGS)).toEqual({ ok: false, error: "gatewayQuality.errors.noAccess" });
        expect(state.upserts).toHaveLength(0);
    });

    it("refuses a panel naming a model the person cannot use", async () => {
        const result = await actions.saveQuality({
            ...DEFAULT_QUALITY_SETTINGS,
            presets: [{ ...preset, panel: [preset.panel[0], { provider: "b", model: "secret" }] }]
        });
        expect(result).toEqual({ ok: false, error: "gatewayQuality.errors.unknownModel" });
        expect(await actions.saveQuality({ compressChat: "loud" })).toEqual({ ok: false, error: "gatewayQuality.errors.invalid" });
    });
});

describe("the section", () => {
    it("shows the defaults and saves a new panel", async () => {
        const { PolarQuality } = await import("@/app/(app)/polar/settings/polar-quality");
        render(
            <PolarQuality
                initial={DEFAULT_QUALITY_SETTINGS}
                models={[
                    { value: "a/m1", label: "A: m1" },
                    { value: "a/m2", label: "A: m2" }
                ]}
                readOnly={false}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(screen.getByText("Prompt compression")).toBeTruthy();
        expect(screen.getByText("No panels yet. Polar picks one for you until you make your own.")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "New panel" }));
        expect(screen.getByDisplayValue("panel-1")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(state.upserts).toHaveLength(1));
        expect(state.upserts[0]).toMatchObject({
            create: { fusionPresets: [{ name: "panel-1", panel: [{ provider: "a", model: "m1" }, { provider: "a", model: "m2" }] }] }
        });
    });

    it("offers nothing to change when read only", async () => {
        const { PolarQuality } = await import("@/app/(app)/polar/settings/polar-quality");
        render(<PolarQuality initial={DEFAULT_QUALITY_SETTINGS} models={[]} readOnly />, { wrapper: MessagesWrapper });
        expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
        expect(screen.queryByRole("button", { name: "New panel" })).toBeNull();
    });
});

describe("words", () => {
    const read = (locale: string) =>
        JSON.parse(readFileSync(resolve(__dirname, `../../../messages/${locale}/polar.json`), "utf8")).gatewayQuality as Record<string, unknown>;
    const keys = (value: unknown, prefix = ""): string[] =>
        typeof value === "object" && value !== null
            ? Object.entries(value).flatMap(([key, entry]) => keys(entry, `${prefix}${key}.`))
            : [prefix.slice(0, -1)];

    it("exist in both locales, key for key", () => {
        expect(keys(read("es-ES")).sort()).toEqual(keys(read("en-US")).sort());
        expect(keys(read("en-US"))).toContain("fusion.strategies.consensus");
    });
});

describe("where Fusion is offered and asked for", () => {
    const providers = [
        {
            provider: "a",
            name: "A",
            payers: ["own" as const],
            models: [
                { provider: "a", providerName: "A", model: "m1", name: "m1", reasoning: false, attachment: true, contextTokens: 8_000, providerContextTokens: null, costInput: null, costOutput: null, inputs: [], releaseDate: null },
                { provider: "a", providerName: "A", model: "m2", name: "m2", reasoning: false, attachment: false, contextTokens: 32_000, providerContextTokens: null, costInput: null, costOutput: null, inputs: [], releaseDate: null }
            ]
        }
    ];
    const words = { name: "Fusion", note: "n", preset: (name: string) => `Fusion: ${name}` };

    it("is a picker group with plain Fusion and each panel, held to its weakest member", () => {
        const group = fusionPickerGroup(providers, [{ name: "team" }], words)!;
        expect(group.models.map((model) => model.model)).toEqual(["fusion", "fusion:team"]);
        expect(group.models[0]).toMatchObject({ attachment: false, contextTokens: 8_000, provider: "fusion" });
        expect(fusionPickerGroup([{ ...providers[0]!, models: [providers[0]!.models[0]!] }], [], words)).toBeNull();
    });

    it("is listed in /v1/models after everything else", async () => {
        const listing = { object: "list", data: [{ id: "claude-opus-5-5" }], first_id: "claude-opus-5-5", last_id: "claude-opus-5-5", has_more: false };
        const listed = await withFusionModels(listing, "u1", true);
        expect(listed.data.map((entry) => entry.id)).toEqual(["claude-opus-5-5", "fusion"]);
        expect(listed.last_id).toBe("fusion");
        expect(await withFusionModels(listing, "u1", false)).toBe(listing);
        expect(fusionModelEntries([{ name: "x" }]).map((entry) => entry.id)).toEqual(["fusion", "fusion:x"]);
    });

    it("reads the request's fusion field, and refuses one that does not read", () => {
        expect(fusionFieldOf({})).toBeUndefined();
        expect(fusionFieldOf({ fusion: { panel: ["a/m1", "a/m2"], strategy: "select" } })).toEqual({
            panel: ["a/m1", "a/m2"],
            strategy: "select"
        });
        expect(fusionFieldOf({ fusion: { panel: Array(9).fill("a/m1") } })).toMatchObject({ type: "invalid_request_error" });
        expect(fusionFieldOf({ fusion: { surprise: true } })).toMatchObject({ type: "invalid_request_error" });
        expect(fusionPresetOf("fusion:team")).toBe("team");
    });

    it("reports compression in the answer's headers", async () => {
        const plain = new Response("x");
        expect(withQualityHeaders(plain, null)).toBe(plain);
        const reported = withQualityHeaders(new Response("x", { headers: { "content-type": "text/plain" } }), {
            mode: "lossless",
            savedTokens: 42,
            messages: []
        });
        expect(reported.headers.get("X-Polar-Compress")).toBe("lossless");
        expect(reported.headers.get("X-Polar-Compress-Saved-Tokens")).toBe("42");
        expect(reported.headers.get("content-type")).toBe("text/plain");
        expect(await reported.text()).toBe("x");
    });
});
