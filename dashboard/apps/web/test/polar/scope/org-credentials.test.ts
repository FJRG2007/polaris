// @vitest-environment node
/**
 * A gateway key or URL token made on an organization's shelf acts for that
 * organization: the caller carries it and the scope chain through it, and it
 * is refused once its maker is off the roster. A credential with no
 * organization - every one made before this existed - acts for the person
 * alone, exactly as before.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ORG = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";

const state = vi.hoisted(() => ({
    keyOrg: null as string | null,
    tokenOrg: null as string | null,
    onRoster: true,
    rosterFails: false,
    rosterAsked: [] as string[]
}));

vi.mock("@/lib/api-key-auth", () => ({
    authenticateApiKey: async (request: Request) =>
        request.headers.get("authorization") === "Bearer plr_good"
            ? { userId: USER, keyId: "key-1", scopes: ["polar.use"] }
            : null
}));
vi.mock("@/lib/agents/session-service", () => ({ nativeSessionForToken: async () => null }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: true }) }));
vi.mock("@/lib/polar/gateway/profiles", () => ({
    bindingForKey: async () => ({ profile: null, orgId: state.keyOrg }),
    verifyUrlToken: async (token: string) =>
        token === "plt_abcdefgh.goodsecretgoodsecretgood"
            ? { id: "token-1", userId: USER, profile: null, orgId: state.tokenOrg }
            : null,
    stillOnRoster: async (userId: string, orgId: string) => {
        state.rosterAsked.push(`${userId}:${orgId}`);
        if (state.rosterFails) throw new Error("db down");
        return state.onRoster;
    }
}));

const { compatCaller } = await import("@/lib/polar/compat/auth");
const { isCompatError } = await import("@/lib/polar/compat/errors");

const withKey = () =>
    new Request("https://polaris.test/api/v1/chat/completions", {
        headers: { authorization: "Bearer plr_good" }
    });
const withToken = () =>
    new Request(
        "https://polaris.test/api/v1/t/plt_abcdefgh.goodsecretgoodsecretgood/chat/completions"
    );

beforeEach(() => {
    state.keyOrg = null;
    state.tokenOrg = null;
    state.onRoster = true;
    state.rosterFails = false;
    state.rosterAsked = [];
});

describe("a credential with no organization", () => {
    it("acts for the person alone and asks no roster", async () => {
        for (const request of [withKey(), withToken()]) {
            const caller = await compatCaller(request);
            if (isCompatError(caller)) throw new Error(caller.message);
            expect(caller.orgId).toBeNull();
            expect(caller.scope).toEqual(["instance", `account:${USER}`]);
        }
        expect(state.rosterAsked).toEqual([]);
    });
});

describe("a credential made for an organization", () => {
    it("acts for it while its maker is on the roster", async () => {
        state.keyOrg = ORG;
        state.tokenOrg = ORG;
        for (const request of [withKey(), withToken()]) {
            const caller = await compatCaller(request);
            if (isCompatError(caller)) throw new Error(caller.message);
            expect(caller.orgId).toBe(ORG);
            expect(caller.scope).toEqual(["instance", `org:${ORG}`, `account:${USER}`]);
        }
        expect(state.rosterAsked).toEqual([`${USER}:${ORG}`, `${USER}:${ORG}`]);
    });

    it("is refused once its maker has left", async () => {
        state.keyOrg = ORG;
        state.tokenOrg = ORG;
        state.onRoster = false;
        for (const request of [withKey(), withToken()]) {
            const caller = await compatCaller(request);
            expect(isCompatError(caller)).toBe(true);
            if (isCompatError(caller)) {
                expect(caller.type).toBe("permission_error");
                expect(caller.message).toMatch(/no longer part of/);
            }
        }
    });

    it("is refused when the roster cannot be read", async () => {
        state.keyOrg = ORG;
        state.rosterFails = true;
        const caller = await compatCaller(withKey());
        expect(isCompatError(caller)).toBe(true);
    });
});
