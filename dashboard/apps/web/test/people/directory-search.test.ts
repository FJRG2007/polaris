/**
 * The directory search behind the picker: people and allowed organizations in
 * one guarded lookup, an address never naming an organization, excluded and
 * refused people handled, results bounded. Fixture data throughout.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    orgWhere: null as unknown,
    orgs: [{ id: "org-fixture", name: "Fixture Org", slug: "fixture-org", image: null }],
    people: [
        { id: "user-a", name: "Fixture A", username: "fixa", image: null },
        { id: "user-b", name: "Fixture B", username: "fixb", image: null }
    ],
    guarded: [] as { scope: string; term: string }[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        organization: {
            findMany: async ({ where }: { where: unknown }) => {
                state.orgWhere = where;
                return state.orgs;
            }
        }
    }
}));
vi.mock("@/lib/people-search", () => ({
    peopleMatching: async () => ({ people: state.people, withheld: 0 })
}));
vi.mock("@/lib/people/lookup-guard", () => ({
    guardedLookup: async (
        _caller: unknown,
        request: { scope: string; term: string },
        run: () => Promise<unknown>
    ) => {
        state.guarded.push(request);
        return run();
    }
}));

const { searchDirectory } = await import("@/lib/people/directory-search");

beforeEach(() => {
    state.orgWhere = null;
    state.guarded = [];
});

describe("searchDirectory", () => {
    it("answers people and allowed organizations from one guarded lookup", async () => {
        const found = await searchDirectory({ id: "me" }, "  Fix ", {
            scope: "transfer",
            people: true,
            orgIds: ["org-fixture"]
        });
        expect(found.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
            "user:user-a",
            "user:user-b",
            "org:org-fixture"
        ]);
        expect(state.guarded).toEqual([{ scope: "transfer", term: "Fix" }]);
        expect(JSON.stringify(state.orgWhere)).toContain("org-fixture");
    });

    it("reads nothing for fewer than two characters", async () => {
        expect(await searchDirectory({ id: "me" }, "f", { scope: "picker", people: true })).toEqual(
            []
        );
        expect(state.guarded).toEqual([]);
    });

    it("never matches an organization by an address, and lowercases it for the guard", async () => {
        const found = await searchDirectory({ id: "me" }, "Someone@Example.TEST", {
            scope: "picker",
            people: false,
            orgIds: ["org-fixture"]
        });
        expect(found).toEqual([]);
        expect(state.orgWhere).toBeNull();
        expect(state.guarded[0]!.term).toBe("someone@example.test");
    });

    it("leaves out excluded people and marks refused ones", async () => {
        const found = await searchDirectory({ id: "me" }, "fix", {
            scope: "share",
            people: true,
            excludeUserIds: ["user-a"],
            unavailable: async () => new Map([["user-b", "No access"]])
        });
        expect(found).toEqual([
            expect.objectContaining({ id: "user-b", unavailable: "No access" })
        ]);
    });

    it("offers no organization the action did not allow", async () => {
        await searchDirectory({ id: "me" }, "fix", { scope: "picker", people: true });
        expect(state.orgWhere).toBeNull();
    });
});
