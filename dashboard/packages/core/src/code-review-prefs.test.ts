import { describe, expect, it } from "vitest";
import {
    DEFAULT_REVIEW,
    INHERIT_REVIEW,
    parseReviewSettings,
    resolveReview,
    type ReviewSettings
} from "./review.js";
import {
    codeReviewPreferencesOf,
    codeReviewPreferencesSchema,
    codeReviewRepoQuerySchema,
    codeReviewRepoToggleSchema,
    pushWorthReview,
    reviewTriggerOf,
    samePreferences,
    withCodeReviewPreferences,
    type PushedFile
} from "./code-review-prefs.js";

const file = (path: string, lines = 1, status = "modified"): PushedFile => ({
    path,
    additions: lines,
    deletions: 0,
    status
});

describe("what a saved configuration reads as", () => {
    it("reads a tier saved before the page existed as the same choice", () => {
        // Stored JSON from before `pushMode` existed: incremental on means every push.
        const before = parseReviewSettings(
            JSON.stringify({ incremental: true, profile: "assertive" })
        );
        expect(before.pushMode).toBeNull();
        const prefs = codeReviewPreferencesOf(resolveReview(before), true);
        expect(prefs).toEqual({ autoReview: true, trigger: "push", exhaustive: true });
        expect(reviewTriggerOf(DEFAULT_REVIEW)).toBe("open");
    });

    it("reads Smart detect only with new pushes on", () => {
        expect(reviewTriggerOf({ incremental: true, pushMode: "smart" })).toBe("smart");
        expect(reviewTriggerOf({ incremental: false, pushMode: "smart" })).toBe("open");
    });
});

describe("saving the page's choices", () => {
    const own: ReviewSettings = {
        ...INHERIT_REVIEW,
        drafts: true,
        labels: ["review"],
        profile: "chill"
    };

    it("writes only the fields the page shows", () => {
        const next = withCodeReviewPreferences(own, { trigger: "smart", exhaustive: false });
        expect(next).toEqual({ ...own, incremental: true, pushMode: "smart" });
    });

    it("maps every trigger and leaves a chill profile alone when exhaustive stays off", () => {
        expect(
            withCodeReviewPreferences(own, { trigger: "open", exhaustive: false })
        ).toMatchObject({
            incremental: false,
            pushMode: null,
            profile: "chill"
        });
        expect(withCodeReviewPreferences(own, { trigger: "push", exhaustive: true })).toMatchObject(
            {
                incremental: true,
                pushMode: "all",
                profile: "assertive"
            }
        );
        const assertive = { ...own, profile: "assertive" as const };
        expect(
            withCodeReviewPreferences(assertive, { trigger: "open", exhaustive: false }).profile
        ).toBe("default");
    });

    it("knows an unchanged save", () => {
        const a = { autoReview: true, trigger: "open" as const, exhaustive: false };
        expect(samePreferences(a, { ...a })).toBe(true);
        expect(samePreferences(a, { ...a, trigger: "push" })).toBe(false);
    });
});

describe("the page's schemas", () => {
    it("refuses a trigger it does not know and extra fields", () => {
        expect(
            codeReviewPreferencesSchema.safeParse({
                autoReview: true,
                trigger: "nightly",
                exhaustive: false
            }).success
        ).toBe(false);
        expect(
            codeReviewPreferencesSchema.safeParse({
                autoReview: true,
                trigger: "open",
                exhaustive: false,
                x: 1
            }).success
        ).toBe(false);
    });

    it("trims the search and needs a project id for GitLab", () => {
        expect(codeReviewRepoQuerySchema.parse({ provider: "github", search: "  app  " })).toEqual({
            provider: "github",
            search: "app",
            cursor: null
        });
        const gitlab = {
            provider: "gitlab",
            fullName: "group/sub/app",
            isPrivate: true,
            enabled: true
        };
        expect(codeReviewRepoToggleSchema.safeParse(gitlab).success).toBe(false);
        expect(codeReviewRepoToggleSchema.safeParse({ ...gitlab, projectId: 42 }).success).toBe(
            true
        );
        expect(
            codeReviewRepoToggleSchema.safeParse({ ...gitlab, projectId: 42, fullName: "../etc" })
                .success
        ).toBe(false);
    });
});

describe("Smart detect", () => {
    it("waits on a push of docs, lockfiles or filtered paths", () => {
        expect(pushWorthReview([file("README.md", 80), file("package-lock.json", 400)], [])).toBe(
            false
        );
        expect(pushWorthReview([file("generated/api.ts", 300)], ["generated/**"])).toBe(false);
    });

    it("waits on a small edit to ordinary code", () => {
        expect(pushWorthReview([file("src/button.tsx", 3)], [])).toBe(false);
    });

    it("reviews enough changed code, a new file, a sensitive path, or a cut-short list", () => {
        expect(pushWorthReview([file("src/a.ts", 12), file("src/b.ts", 9)], [])).toBe(true);
        expect(pushWorthReview([file("src/new.ts", 1, "added")], [])).toBe(true);
        expect(pushWorthReview([file("src/lib/auth.ts", 1)], [])).toBe(true);
        expect(pushWorthReview([file("prisma/migrations/1/migration.sql", 1)], [])).toBe(true);
        expect(pushWorthReview([], [], true)).toBe(true);
    });
});
