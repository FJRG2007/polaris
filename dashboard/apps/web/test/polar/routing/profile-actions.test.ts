/**
 * The routing profile action: every change is made to the signed-in person's
 * own routing - started from a copy of the deployment's while they follow it -
 * checked whole, stored under their id and answered back; nothing is written
 * while viewing as someone else, without Polar, past the rate limit, or for an
 * operation that does not read.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { POLAR_ROUTING_DEFAULTS, profilesOf, type PolarRouting } from "@/lib/polar/routing";

const OWN_KEY = "0190a3c2-7a3e-7000-8000-000000000001";

const state = vi.hoisted(() => ({
    saved: [] as Array<{ userId: string; routing: unknown }>,
    own: null as unknown,
    deployment: null as unknown,
    viewingAs: false,
    use: true,
    limited: false,
    limitKeys: [] as string[],
    scoresFor: [] as string[]
}));

vi.mock("@/lib/session", () => ({
    requireUser: async () => ({ id: "user-1", isAdmin: false, viewingAs: state.viewingAs ? "other" : null })
}));
vi.mock("@polaris/auth", () => ({ scopesAvailableTo: async () => [] }));
vi.mock("@/lib/polar/access", () => ({
    polarAccessFor: async () => ({ use: state.use, spend: true, web: true, connectors: false })
}));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async (key: string) => {
        state.limitKeys.push(key);
        return state.limited ? { ok: false, retryAfterMs: 1_000 } : { ok: true, retryAfterMs: 0 };
    }
}));
vi.mock("@/lib/polar/router/store", () => ({
    setOwnRouting: async (userId: string, routing: unknown) => void state.saved.push({ userId, routing })
}));
vi.mock("@/lib/polar/routing-screen", () => ({
    routingScreenFor: async () => ({
        own: state.own,
        deployment: state.deployment ?? POLAR_ROUTING_DEFAULTS,
        keys: [{ id: OWN_KEY, provider: "anthropic", name: "Mine", source: "own" }]
    }),
    routingUsageFor: vi.fn()
}));
vi.mock("@/lib/polar/routing-scores", () => ({
    routeScoresFor: async (userId: string) => {
        state.scoresFor.push(userId);
        return [];
    }
}));

const { applyProfileOpAction, loadRouteScoresAction } = await import("@/app/(app)/polar/settings/routing-actions");

beforeEach(() => {
    state.saved = [];
    state.own = null;
    state.deployment = null;
    state.viewingAs = false;
    state.use = true;
    state.limited = false;
    state.limitKeys = [];
    state.scoresFor = [];
});

describe("applyProfileOpAction", () => {
    it("adds a profile to a copy of the deployment's routing, stored as the person's own", async () => {
        state.deployment = {
            ...POLAR_ROUTING_DEFAULTS,
            fallbacks: [{ provider: "anthropic", model: "claude-a", reasoning: "inherit", keyId: null }]
        };
        const result = await applyProfileOpAction({ type: "add", name: "Coding" });
        expect(result.error).toBeUndefined();
        expect(state.saved).toHaveLength(1);
        expect(state.saved[0]!.userId).toBe("user-1");
        const stored = state.saved[0]!.routing as PolarRouting;
        expect(profilesOf(stored).map((profile) => profile.name)).toEqual(["", "Coding"]);
        // The deployment's list came along as the default profile.
        expect(profilesOf(stored)[0]!.fallbacks).toHaveLength(1);
        expect(result.routing).toEqual(stored);
        expect(state.limitKeys).toEqual(["polar-routing:user-1"]);
    });

    it("changes the person's own routing when they have one", async () => {
        const first = await applyProfileOpAction({ type: "add", name: "Coding" });
        state.own = first.routing;
        state.saved = [];
        const coding = profilesOf(first.routing!)[1]!;
        const result = await applyProfileOpAction({ type: "activate", id: coding.id });
        expect(result.routing?.activeProfile).toBe(coding.id);
        expect(state.saved).toHaveLength(1);
    });

    it("answers the refusal, and writes nothing, for a change that cannot be made", async () => {
        expect(await applyProfileOpAction({ type: "add", name: "fast" })).toEqual({
            error: "gatewayRouting.errors.profileName"
        });
        expect(await applyProfileOpAction({ type: "remove", id: "default" })).toEqual({
            error: "gatewayRouting.errors.lastProfile"
        });
        expect(await applyProfileOpAction({ type: "rename", id: "ghost", name: "x" })).toEqual({
            error: "gatewayRouting.errors.unknownProfile"
        });
        expect(state.saved).toEqual([]);
    });

    it("refuses an operation that does not read", async () => {
        for (const input of [null, {}, { type: "add" }, { type: "add", name: "x".repeat(41) }, { type: "drop" }, { type: "add", name: "ok", extra: 1 }]) {
            expect(await applyProfileOpAction(input)).toEqual({ error: "routing.errors.invalid" });
        }
        expect(await applyProfileOpAction({ type: "reorder", ids: Array.from({ length: 9 }, (_, i) => `p${i}`) })).toEqual({
            error: "routing.errors.invalid"
        });
        expect(state.saved).toEqual([]);
    });

    it("writes nothing while viewing as someone else, without Polar, or past the rate limit", async () => {
        state.viewingAs = true;
        expect(await applyProfileOpAction({ type: "add", name: "Coding" })).toEqual({ error: "routing.errors.viewingAs" });
        state.viewingAs = false;
        state.use = false;
        expect(await applyProfileOpAction({ type: "add", name: "Coding" })).toEqual({ error: "routing.errors.noAccess" });
        state.use = true;
        state.limited = true;
        expect(await applyProfileOpAction({ type: "add", name: "Coding" })).toEqual({ error: "gatewayRouting.errors.tooFast" });
        expect(state.saved).toEqual([]);
    });
});

describe("loadRouteScoresAction", () => {
    it("reads the signed-in person's scores only, and none without Polar", async () => {
        expect(await loadRouteScoresAction()).toEqual({ rows: [] });
        expect(state.scoresFor).toEqual(["user-1"]);
        state.use = false;
        expect(await loadRouteScoresAction()).toEqual({ error: "routing.errors.noAccess" });
        expect(state.scoresFor).toEqual(["user-1"]);
    });
});
