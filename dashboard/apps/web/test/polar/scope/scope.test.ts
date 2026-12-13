/**
 * Polar's scopes: the same keys the marketplace stores its picks under, a
 * chain widest first, a single setting that can only tighten down the chain,
 * and rules that stack.
 */

import { describe, expect, it } from "vitest";
import { ownerKeyOf } from "@/lib/marketplace/pick-scope";
import {
    narrow,
    parsePolarScope,
    polarScopeOf,
    polarScopeSchema,
    scopesFor,
    stack,
    tighterCeiling,
    tighterSwitch
} from "@/lib/polar/scope";

const USER = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const ORG = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c";

describe("scope keys", () => {
    it("are the marketplace's own keys", () => {
        expect(polarScopeOf({ kind: "instance" })).toBe(ownerKeyOf({ kind: "instance" }, USER));
        expect(polarScopeOf({ kind: "org", orgId: ORG })).toBe(
            ownerKeyOf({ kind: "org", orgId: ORG }, USER)
        );
        expect(polarScopeOf({ kind: "account", userId: USER })).toBe(
            ownerKeyOf({ kind: "account" }, USER)
        );
    });

    it("parse back to their parts and refuse anything else", () => {
        expect(parsePolarScope("instance")).toEqual({ kind: "instance" });
        expect(parsePolarScope(`org:${ORG}`)).toEqual({ kind: "org", orgId: ORG });
        expect(parsePolarScope(`account:${USER}`)).toEqual({ kind: "account", userId: USER });
        for (const bad of [
            "",
            "org:",
            "org:nope",
            `team:${ORG}`,
            "INSTANCE",
            `org:${ORG}:x`,
            `account: ${USER}`
        ]) {
            expect(parsePolarScope(bad), bad).toBeNull();
        }
    });

    it("are validated at the boundary", () => {
        expect(polarScopeSchema.parse(` org:${ORG} `)).toBe(`org:${ORG}`);
        expect(polarScopeSchema.safeParse("org:not-a-uuid").success).toBe(false);
        expect(polarScopeSchema.safeParse(42).success).toBe(false);
    });
});

describe("the chain one call is under", () => {
    it("is instance, then the acting organization, then the person", () => {
        expect(scopesFor(USER, ORG)).toEqual(["instance", `org:${ORG}`, `account:${USER}`]);
    });

    it("leaves the organization out on the person's own shelf", () => {
        expect(scopesFor(USER, null)).toEqual(["instance", `account:${USER}`]);
    });
});

describe("narrow", () => {
    const chain = scopesFor(USER, ORG);

    it("is null when nothing is set, so today's default applies", () => {
        expect(narrow(chain, {}, tighterCeiling)).toBeNull();
    });

    it("lets each scope only tighten the one above it", () => {
        const result = narrow(
            chain,
            { instance: 100, [`org:${ORG}`]: 50, [`account:${USER}`]: 80 },
            tighterCeiling
        );
        expect(result).toEqual({ value: 50, decidedBy: `org:${ORG}` });
    });

    it("credits the scope whose value decided, not the last one asked", () => {
        expect(narrow(chain, { instance: 10, [`account:${USER}`]: 10 }, tighterCeiling)).toEqual({
            value: 10,
            decidedBy: "instance"
        });
        expect(narrow(chain, { [`account:${USER}`]: 5 }, tighterCeiling)).toEqual({
            value: 5,
            decidedBy: `account:${USER}`
        });
    });

    it("treats null as no ceiling at any scope", () => {
        expect(narrow(chain, { instance: null, [`org:${ORG}`]: 20 }, tighterCeiling)).toEqual({
            value: 20,
            decidedBy: `org:${ORG}`
        });
        expect(narrow(chain, { instance: 20, [`org:${ORG}`]: null }, tighterCeiling)).toEqual({
            value: 20,
            decidedBy: "instance"
        });
    });

    it("never lets a lower scope turn back on what a higher one turned off", () => {
        expect(
            narrow(chain, { instance: false, [`account:${USER}`]: true }, tighterSwitch)
        ).toEqual({ value: false, decidedBy: "instance" });
        expect(narrow(chain, { instance: true, [`org:${ORG}`]: false }, tighterSwitch)).toEqual({
            value: false,
            decidedBy: `org:${ORG}`
        });
    });

    it("ignores scopes outside the chain", () => {
        const other = "org:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5d";
        expect(narrow(scopesFor(USER, null), { [other]: 1, instance: 9 }, tighterCeiling)).toEqual({
            value: 9,
            decidedBy: "instance"
        });
    });

    it("intersects allow lists", () => {
        const intersect = (outer: readonly string[], inner: readonly string[]) => {
            const kept = outer.filter((model) => inner.includes(model));
            return kept.length === outer.length ? outer : kept;
        };
        const result = narrow(
            chain,
            { instance: ["a", "b", "c"], [`org:${ORG}`]: ["b", "c", "z"] },
            intersect
        );
        expect(result).toEqual({ value: ["b", "c"], decidedBy: `org:${ORG}` });
    });
});

describe("stack", () => {
    it("applies every rule from every scope, widest first", () => {
        const chain = scopesFor(USER, ORG);
        const rules = {
            [`account:${USER}`]: ["mine"],
            instance: ["i1", "i2"],
            [`org:${ORG}`]: ["org"]
        };
        expect(stack(chain, rules)).toEqual([
            { scope: "instance", rule: "i1" },
            { scope: "instance", rule: "i2" },
            { scope: `org:${ORG}`, rule: "org" },
            { scope: `account:${USER}`, rule: "mine" }
        ]);
    });

    it("drops the rules of an organization the call does not act for", () => {
        expect(stack(scopesFor(USER, null), { [`org:${ORG}`]: ["org"], instance: ["i"] })).toEqual([
            { scope: "instance", rule: "i" }
        ]);
    });
});
