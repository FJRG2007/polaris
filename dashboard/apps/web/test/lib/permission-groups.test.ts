/**
 * How the permission picker groups an app's scopes and what its one-click
 * choices hand over.
 *
 * The choices are names for sets of scopes, so a wrong name is a grant nobody
 * meant to give: "full" that quietly carries refunds, or "read only" that keeps
 * a write. These pin the sets.
 */
import { describe, expect, it } from "vitest";
import * as groups from "@/lib/permission-groups";

/** The shape of the Hospitality split: reads and writes per part, and three
 *  scopes that move money or change how the app runs. */
const HOSPITALITY = [
    "hospitality.menu.read",
    "hospitality.menu.write",
    "hospitality.menu.availability",
    "hospitality.orders.read",
    "hospitality.orders.write",
    "hospitality.refunds",
    "hospitality.cash.read",
    "hospitality.cash.write",
    "hospitality.settings.read",
    "hospitality.settings.write",
    "hospitality.clock"
] as const;
type Scope = (typeof HOSPITALITY)[number];

const DANGEROUS = new Set<string>(["hospitality.refunds", "hospitality.cash.write", "hospitality.settings.write"]);
const TRAITS: groups.ScopeTraits<Scope> = {
    isWrite: (scope) => !groups.readsByName(scope),
    isDangerous: (scope) => DANGEROUS.has(scope)
};

describe("scopeDomain", () => {
    it("names the part between the app and the action", () => {
        expect(groups.scopeDomain("hospitality.menu.read")).toBe("menu");
        expect(groups.scopeDomain("hospitality.printing.jobs")).toBe("printing");
        expect(groups.scopeDomain("a.b.c.d")).toBe("b.c");
    });

    it("takes a last segment that names a thing as the part", () => {
        expect(groups.scopeDomain("hospitality.refunds")).toBe("refunds");
    });

    it("gives a scope on the whole app no part", () => {
        expect(groups.scopeDomain("crm.use")).toBe("");
        expect(groups.scopeDomain("hospitality.manage")).toBe("");
        expect(groups.scopeDomain("calendar.read")).toBe("");
        expect(groups.scopeDomain("single")).toBe("");
    });
});

describe("domainGroups", () => {
    it("groups by part in first-seen order, reads first, singles gathered last", () => {
        const result = groups.domainGroups(HOSPITALITY, TRAITS.isWrite);
        expect(result.map((group) => group.domain)).toEqual(["menu", "orders", "cash", "settings", ""]);
        expect(result[0].scopes).toEqual([
            "hospitality.menu.read",
            "hospitality.menu.write",
            "hospitality.menu.availability"
        ]);
        expect(result[4].scopes).toEqual(["hospitality.refunds", "hospitality.clock"]);
    });

    it("keeps every scope exactly once", () => {
        const flat = groups.domainGroups(HOSPITALITY, TRAITS.isWrite).flatMap((group) => group.scopes);
        expect([...flat].sort()).toEqual([...HOSPITALITY].sort());
    });

    it("returns one unnamed group for an app with no parts", () => {
        const result = groups.domainGroups(["crm.use", "crm.manage"], () => true);
        expect(result).toEqual([{ domain: "", scopes: ["crm.use", "crm.manage"] }]);
    });

    it("returns nothing for nothing", () => {
        expect(groups.domainGroups([], () => true)).toEqual([]);
    });
});

describe("choicesFor", () => {
    it("offers full, read only and none when there is both reading and changing", () => {
        expect(groups.choicesFor(HOSPITALITY, TRAITS)).toEqual(["full", "read", "none"]);
    });

    it("drops read only when everything only reads, or nothing does", () => {
        expect(groups.choicesFor(["hospitality.menu.read", "hospitality.orders.read"] as Scope[], TRAITS)).toEqual([
            "full",
            "none"
        ]);
        expect(groups.choicesFor(["hospitality.menu.write", "hospitality.clock"] as Scope[], TRAITS)).toEqual([
            "full",
            "none"
        ]);
    });

    it("drops full when every scope is dangerous", () => {
        expect(groups.choicesFor(["hospitality.refunds", "hospitality.cash.write"] as Scope[], TRAITS)).toEqual([
            "none"
        ]);
    });
});

describe("appChoice", () => {
    const safe = HOSPITALITY.filter((scope) => !DANGEROUS.has(scope));
    const reads = HOSPITALITY.filter((scope) => groups.readsByName(scope));

    it("is none when nothing is held", () => {
        expect(groups.appChoice(HOSPITALITY, new Set(), TRAITS)).toBe("none");
    });

    it("is full with every safe scope, whether the dangerous ones are held or not", () => {
        expect(groups.appChoice(HOSPITALITY, new Set(safe), TRAITS)).toBe("full");
        expect(groups.appChoice(HOSPITALITY, new Set(HOSPITALITY), TRAITS)).toBe("full");
    });

    it("is read with every read and no write", () => {
        expect(groups.appChoice(HOSPITALITY, new Set(reads), TRAITS)).toBe("read");
    });

    it("is custom for anything else", () => {
        expect(groups.appChoice(HOSPITALITY, new Set([...reads, "hospitality.clock" as Scope]), TRAITS)).toBe("custom");
        expect(groups.appChoice(HOSPITALITY, new Set(["hospitality.menu.read" as Scope]), TRAITS)).toBe("custom");
        expect(groups.appChoice(HOSPITALITY, new Set(["hospitality.refunds" as Scope]), TRAITS)).toBe("custom");
    });

    it("reads a choice back the way withAppChoice wrote it", () => {
        for (const choice of ["full", "read", "none"] as const) {
            const written = groups.withAppChoice([], HOSPITALITY, choice, TRAITS);
            expect(groups.appChoice(HOSPITALITY, new Set(written), TRAITS)).toBe(choice);
        }
    });
});

describe("withAppChoice", () => {
    const OTHER = "notes.read" as Scope;

    it("full adds every safe scope and never a dangerous one that was not held", () => {
        const result = groups.withAppChoice([OTHER], HOSPITALITY, "full", TRAITS);
        expect(result).toContain(OTHER);
        for (const scope of HOSPITALITY) expect(result.includes(scope)).toBe(!DANGEROUS.has(scope));
    });

    it("full keeps a dangerous scope that was already held", () => {
        const result = groups.withAppChoice(["hospitality.refunds"], HOSPITALITY, "full", TRAITS);
        expect(result).toContain("hospitality.refunds");
        expect(result).not.toContain("hospitality.cash.write");
    });

    it("read keeps only the reads of the app and drops its writes and dangerous scopes", () => {
        const result = groups.withAppChoice([...HOSPITALITY, OTHER], HOSPITALITY, "read", TRAITS);
        expect(result.sort()).toEqual(
            [...HOSPITALITY.filter((scope) => groups.readsByName(scope)), OTHER].sort()
        );
    });

    it("none clears the app and leaves every other scope alone", () => {
        expect(groups.withAppChoice([...HOSPITALITY, OTHER], HOSPITALITY, "none", TRAITS)).toEqual([OTHER]);
    });

    it("never repeats a scope", () => {
        const result = groups.withAppChoice([...HOSPITALITY], HOSPITALITY, "full", TRAITS);
        expect(new Set(result).size).toBe(result.length);
    });
});
