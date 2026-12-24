/**
 * "Available to" as stored and checked (`key-audience.ts`), and the owner
 * filters every read and write goes through (`key-owner.ts`).
 */

import { describe, expect, it } from "vitest";
import {
    EVERYONE,
    audienceAdmits,
    isEveryone,
    readAudience,
    storeAudience,
    type Membership
} from "@/lib/agents/key-audience";
import { orgKeyOwner, ownerData, ownerTag, ownerWhere } from "@/lib/agents/key-owner";

const GROUP = "0190a000-0000-7000-8000-0000000000f1";
const ROLE = "0190a000-0000-7000-8000-0000000000f2";
const TEAM = "0190a000-0000-7000-8000-0000000000f3";
const ORG = "0190a000-0000-7000-8000-00000000000a";

function member(over: Partial<Membership> = {}): Membership {
    return {
        groups: new Set(),
        roles: new Set(),
        teams: new Set(),
        orgRoles: new Map(),
        ownedOrgs: new Set(),
        restrictedOrgs: new Set(),
        ...over
    };
}

describe("stored audience", () => {
    it("reads empty as everyone, which is every key stored before this", () => {
        expect(readAudience("")).toEqual(EVERYONE);
        expect(readAudience(null)).toEqual(EVERYONE);
        expect(isEveryone(EVERYONE)).toBe(true);
    });

    it("stores everyone as empty and the same restriction as the same string", () => {
        expect(storeAudience(EVERYONE)).toBe("");
        const one = storeAudience({
            groups: [GROUP, GROUP],
            roles: [],
            teams: [TEAM],
            orgRoles: []
        });
        const two = storeAudience({
            groups: [GROUP],
            roles: [],
            teams: [TEAM, TEAM],
            orgRoles: []
        });
        expect(one).toBe(two);
        expect(readAudience(one)).toEqual({
            groups: [GROUP],
            roles: [],
            teams: [TEAM],
            orgRoles: []
        });
    });

    it("refuses a value that does not read rather than opening the key", () => {
        expect(readAudience("{oops")).toBeNull();
        expect(readAudience(JSON.stringify({ groups: ["not-a-uuid"] }))).toBeNull();
        expect(audienceAdmits("{oops", member(), null)).toBe(false);
    });
});

describe("who an audience admits", () => {
    const only = (audience: object) => JSON.stringify(audience);

    it("admits everybody when open", () => {
        expect(audienceAdmits("", member(), null)).toBe(true);
    });

    it("admits a listed group, role or team, and nobody else", () => {
        expect(
            audienceAdmits(only({ groups: [GROUP] }), member({ groups: new Set([GROUP]) }), null)
        ).toBe(true);
        expect(
            audienceAdmits(only({ roles: [ROLE] }), member({ roles: new Set([ROLE]) }), null)
        ).toBe(true);
        expect(
            audienceAdmits(only({ teams: [TEAM] }), member({ teams: new Set([TEAM]) }), ORG)
        ).toBe(true);
        expect(
            audienceAdmits(only({ groups: [GROUP] }), member({ roles: new Set([ROLE]) }), null)
        ).toBe(false);
    });

    it("matches an organization role only in the key's own organization", () => {
        const holder = member({ orgRoles: new Map([[ORG, "admin"]]) });
        expect(audienceAdmits(only({ orgRoles: ["admin"] }), holder, ORG)).toBe(true);
        expect(audienceAdmits(only({ orgRoles: ["admin"] }), holder, null)).toBe(false);
        expect(
            audienceAdmits(
                only({ orgRoles: ["admin"] }),
                holder,
                "0190a000-0000-7000-8000-00000000000b"
            )
        ).toBe(false);
    });

    it("always admits the organization's owner, and a restricted member only by a listed role", () => {
        expect(
            audienceAdmits(only({ teams: [TEAM] }), member({ ownedOrgs: new Set([ORG]) }), ORG)
        ).toBe(true);
        const guest = member({
            orgRoles: new Map([[ORG, "guest"]]),
            restrictedOrgs: new Set([ORG])
        });
        expect(audienceAdmits("", guest, ORG)).toBe(false);
        expect(audienceAdmits(only({ orgRoles: ["guest"] }), guest, ORG)).toBe(true);
    });
});

describe("key owners", () => {
    it("selects the deployment's rows without any organization's", () => {
        expect(ownerWhere(null)).toEqual({ userId: null, orgId: null });
        expect(ownerData(null)).toEqual({ userId: null, orgId: null });
    });

    it("selects an organization's rows by organization, with no user", () => {
        expect(ownerWhere(orgKeyOwner(ORG))).toEqual({ userId: null, orgId: ORG });
        expect(ownerData(orgKeyOwner(ORG))).toEqual({ userId: null, orgId: ORG });
    });

    it("leaves an account's filter as it always was", () => {
        expect(ownerWhere("u1")).toEqual({ userId: "u1" });
        expect(ownerData("u1")).toEqual({ userId: "u1", orgId: null });
    });

    it("tags each owner apart for caches", () => {
        expect(new Set([ownerTag(null), ownerTag("u1"), ownerTag(orgKeyOwner(ORG))]).size).toBe(3);
        expect(ownerTag(null)).toBe("instance");
    });
});
