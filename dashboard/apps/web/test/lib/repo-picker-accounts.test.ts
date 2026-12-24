/**
 * The account switcher of the repository picker: who owns a repository, the
 * accounts a list holds (busiest first), narrowing to one of them, and the
 * short memory of what was picked last.
 */

import { describe, expect, it } from "vitest";
import {
    accountsOf,
    GITHUB_OWNER,
    inAccount,
    ownerOf,
    RECENT_MAX,
    withRecent
} from "@/lib/repo-picker-accounts";

const repo = (fullName: string) => ({ fullName, defaultBranch: "main", private: false });
const all = ["acme/api", "acme/web", "acme/docs", "FJRG2007/polaris", "zeta/lib"].map(repo);

describe("repo picker accounts", () => {
    it("takes the owner from in front of the first slash", () => {
        expect(ownerOf("acme/api")).toBe("acme");
        expect(ownerOf("group/sub/project")).toBe("group");
        expect(ownerOf("loose")).toBe("loose");
    });

    it("lists each owner once, the one with most repositories first, ties by name", () => {
        expect(accountsOf(all)).toEqual([
            { owner: "acme", count: 3 },
            { owner: "FJRG2007", count: 1 },
            { owner: "zeta", count: 1 }
        ]);
        expect(accountsOf([])).toEqual([]);
    });

    it("narrows to one owner regardless of case, or keeps everything for none", () => {
        expect(inAccount(all, "ACME").map((r) => r.fullName)).toEqual(["acme/api", "acme/web", "acme/docs"]);
        expect(inAccount(all, "nobody")).toEqual([]);
        expect(inAccount(all, null)).toHaveLength(5);
        expect(inAccount(all, null)).not.toBe(all);
    });

    it("remembers a pick once, newest first, up to the cap", () => {
        let recent = [repo("a/1")];
        recent = withRecent(recent, repo("a/2"));
        recent = withRecent(recent, repo("a/1"));
        expect(recent.map((r) => r.fullName)).toEqual(["a/1", "a/2"]);
        for (let i = 0; i < 10; i++) recent = withRecent(recent, repo(`b/${i}`));
        expect(recent).toHaveLength(RECENT_MAX);
        expect(recent[0]!.fullName).toBe("b/9");
    });

    it("accepts only a GitHub account name as a search narrowing", () => {
        expect(GITHUB_OWNER.test("FJRG2007")).toBe(true);
        expect(GITHUB_OWNER.test("my-org.name_x")).toBe(true);
        for (const bad of ["", "a b", "a/b", "-a", "a:b", "user:x", "a".repeat(101)])
            expect(GITHUB_OWNER.test(bad)).toBe(false);
    });
});
