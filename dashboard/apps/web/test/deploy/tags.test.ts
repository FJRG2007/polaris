import { describe, expect, it } from "vitest";
import {
    compareTags,
    isNewTag,
    newestTag,
    tagMark,
    tagMatches,
    tagPatternSchema,
    trackedTags
} from "@/lib/deploy/tags";

const tags = (...names: string[]) => names.map((name) => ({ name, sha: `sha-${name}` }));

describe("the tags a pattern asks for", () => {
    it("takes * as anything and ! as leaving out", () => {
        expect(tagMatches("v*", "v1.2.0")).toBe(true);
        expect(tagMatches("v*", "api@1.0")).toBe(false);
        expect(tagMatches("v* !*-rc*", "v2.0.0-rc.1")).toBe(false);
        expect(tagMatches("web@* api@*", "api@1.0")).toBe(true);
        expect(tagMatches("!*-rc*", "1.0")).toBe(true);
        expect(tagMatches("stable", "stable-2")).toBe(false);
        expect(tagMatches("a*b*c", "aXbYc")).toBe(true);
        expect(tagMatches("ab*bc", "abc")).toBe(false);
        expect(tagMatches("", "v1")).toBe(false);
    });

    it("answers at once however the pattern is written", () => {
        const started = Date.now();
        expect(tagMatches(`${"a*".repeat(90)}b`, "a".repeat(5000))).toBe(false);
        expect(Date.now() - started).toBeLessThan(200);
    });

    it("is stored tidy, and refused when no tag could match it", () => {
        expect(tagPatternSchema.parse("  v*,  !*-rc* ")).toBe("v* !*-rc*");
        for (const wrong of ["", "  ", "!", "v[1]*", "a:b", "v*".repeat(150)])
            expect(tagPatternSchema.safeParse(wrong).success).toBe(false);
    });
});

describe("the newest tag", () => {
    it("is the highest version, whatever order they come in", () => {
        const all = tags("v1.9.4", "v2.0.0-rc.1", "v2.0.0", "v1.10.0", "nightly");
        expect(newestTag(all, "v*")?.name).toBe("v2.0.0");
        expect(newestTag(all, "v1.*")?.name).toBe("v1.10.0");
        expect(newestTag(all, "release-*")).toBeNull();
    });

    it("compares numbers as numbers and release candidates before their release", () => {
        const order = ["1.2-rc", "1.2", "1.2.1-beta", "1.2.1-rc.2", "1.2.1-rc.10", "v1.2.1", "1.10"];
        for (let at = 1; at < order.length; at += 1) {
            expect(compareTags(order[at]!, order[at - 1]!)).toBeGreaterThan(0);
            expect(compareTags(order[at - 1]!, order[at]!)).toBeLessThan(0);
        }
        expect(compareTags("2026-02-01", "2026-01-31")).toBeGreaterThan(0);
        expect(compareTags("v1.0.0+build2", "1.0.0")).toBe(0);
    });
});

describe("whether a tag has been seen", () => {
    const mark = tagMark({ name: "v2.0.0", sha: "a" });

    it("is new when it is later, or was moved to another commit", () => {
        expect(isNewTag({ name: "v2.0.1", sha: "b" }, mark)).toBe(true);
        expect(isNewTag({ name: "v2.0.0", sha: "b" }, mark)).toBe(true);
        expect(isNewTag({ name: "v2.0.0", sha: "a" }, mark)).toBe(false);
        expect(isNewTag({ name: "v1", sha: "b" }, tagMark(null))).toBe(true);
    });

    it("is not when the last one was deleted and an older one is left", () => {
        expect(isNewTag({ name: "v1.9.9", sha: "b" }, mark)).toBe(false);
    });
});

it("follows the branch in an environment made for one", () => {
    expect(trackedTags({ tagPattern: "v*" }, { branch: null })).toBe("v*");
    expect(trackedTags({ tagPattern: "v*" }, { branch: "feature" })).toBeNull();
    expect(trackedTags({ tagPattern: " " }, { branch: null })).toBeNull();
});
