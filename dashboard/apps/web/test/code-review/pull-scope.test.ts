import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

import { inScope } from "@/lib/code-review/pull-requests";

const pull = (merged_at: string | null, author: string, asked: string[] = []) => ({
    merged_at,
    user: { login: author },
    requested_reviewers: asked.map((login) => ({ login }))
});

describe("inScope", () => {
    it("tells merged from closed in a closed listing", () => {
        expect(inScope(pull("2027-01-01", "a"), "merged", "anyone", [])).toBe(true);
        expect(inScope(pull("2027-01-01", "a"), "closed", "anyone", [])).toBe(false);
        expect(inScope(pull(null, "a"), "merged", "anyone", [])).toBe(false);
    });

    it("matches the person's logins without case", () => {
        expect(inScope(pull(null, "Ada"), "open", "mine", ["ada"])).toBe(true);
        expect(inScope(pull(null, "bo", ["ADA"]), "open", "toReview", ["ada"])).toBe(true);
        expect(inScope(pull(null, "bo"), "open", "mine", [])).toBe(false);
    });
});
