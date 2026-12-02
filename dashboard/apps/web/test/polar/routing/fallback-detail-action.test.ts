/**
 * The deployment switch for `X-Fallback-Detail`: an administrator turns it on
 * or off (audited); anything but a yes or no is refused, and so is a burst
 * past the rate limit. The compatible API reads it as off unless set.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    settings: new Map<string, string | null>(),
    audits: [] as unknown[],
    limited: false,
    admin: true
}));

vi.mock("@/lib/session", () => ({
    requireAdmin: async () => {
        if (!state.admin) throw new Error("forbidden");
        return { id: "admin-1" };
    }
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/audit-service", () => ({ recordAudit: async (entry: unknown) => void state.audits.push(entry) }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => (state.limited ? { ok: false, retryAfterMs: 1_000 } : { ok: true, retryAfterMs: 0 })
}));
vi.mock("@/lib/setting-store", () => ({
    setSetting: async (key: string, value: string | null) => void state.settings.set(key, value),
    getSetting: async (key: string) => state.settings.get(key) ?? null
}));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/agents/session-capacity", () => ({ INSTANCE_KEY: "i", SHARED_WORKSPACE_KEY: "s" }));
vi.mock("@/lib/polar/routing-screen", () => ({ instanceRouteKeys: async () => [] }));
vi.mock("@/lib/polar/router/store", () => ({ instanceRouting: vi.fn(), setInstanceRouting: vi.fn() }));
vi.mock("@/lib/polar/access", () => ({ polarPolicySchema: {}, savePolarPolicy: vi.fn() }));
vi.mock("@/lib/agents/session-placement", () => ({ poolSchema: {}, writePool: vi.fn(), readPool: vi.fn() }));
vi.mock("@/lib/agents/session-spares", () => ({ warmSchema: {}, writeWarm: vi.fn() }));
vi.mock("@/lib/agents/pool-reach", () => ({ checkReach: vi.fn() }));

const { saveFallbackDetailAction } = await import("@/app/(app)/admin/apps/[appId]/settings/_polar/actions");
const { fallbackDetailOn, FALLBACK_DETAIL_KEY } = await import("@/lib/polar/router/detail-setting");

beforeEach(() => {
    state.settings = new Map();
    state.audits = [];
    state.limited = false;
    state.admin = true;
});

describe("saveFallbackDetailAction", () => {
    it("turns the detail header on and off, audited", async () => {
        expect(await fallbackDetailOn()).toBe(false);
        expect(await saveFallbackDetailAction(true)).toEqual({});
        expect(state.settings.get(FALLBACK_DETAIL_KEY)).toBe("true");
        expect(await fallbackDetailOn()).toBe(true);
        expect(await saveFallbackDetailAction(false)).toEqual({});
        expect(await fallbackDetailOn()).toBe(false);
        expect(state.audits).toHaveLength(2);
    });

    it("refuses what is not a yes or no, a burst, and anyone but an administrator", async () => {
        expect(await saveFallbackDetailAction("true")).toEqual({ error: "routing.errors.invalid" });
        state.limited = true;
        expect(await saveFallbackDetailAction(true)).toEqual({ error: "gatewayRouting.errors.tooFast" });
        state.limited = false;
        state.admin = false;
        await expect(saveFallbackDetailAction(true)).rejects.toThrow();
        expect(state.settings.size).toBe(0);
    });
});
