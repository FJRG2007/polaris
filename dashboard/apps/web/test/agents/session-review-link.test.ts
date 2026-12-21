/**
 * The key a native review pass calls its model with: signed, bound to one
 * review, and refused when altered or when it is some other kind of token.
 */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_AUTH_SECRET: "a-test-secret-of-some-length-1234567890" }) }));

import { reviewIdOfToken, reviewModelToken } from "@/lib/agents/session-review-link";

describe("a review's model key", () => {
    it("names its review and nothing else", () => {
        const token = reviewModelToken("0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
        expect(reviewIdOfToken(token)).toBe("0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
    });

    it("refuses an altered, foreign or empty key", () => {
        const token = reviewModelToken("abc");
        expect(reviewIdOfToken(token.replace("abc", "abd"))).toBeNull();
        expect(reviewIdOfToken(`${token}x`)).toBeNull();
        expect(reviewIdOfToken("sk-live-123")).toBeNull();
        expect(reviewIdOfToken("rv.")).toBeNull();
        expect(reviewIdOfToken("")).toBeNull();
    });
});

describe("the account a review key spends", () => {
    const find = vi.fn();
    vi.mock("@polaris/db", () => ({ prisma: { sessionReview: { findUnique: (...args: unknown[]) => find(...args) } } }));

    it("is the session starter's, only while a native pass runs", async () => {
        const { reviewForToken } = await import("@/lib/agents/session-reviewer-service");
        const token = reviewModelToken("r1");
        find.mockResolvedValue({ state: "running", cli: "polaris-native", sessionId: "s1", session: { startedById: "u1", repo: { ownerId: "u2" } } });
        expect(await reviewForToken(token)).toEqual({ id: "s1", userId: "u1" });
        find.mockResolvedValue({ state: "complete", cli: "polaris-native", sessionId: "s1", session: { startedById: "u1", repo: null } });
        expect(await reviewForToken(token)).toBeNull();
        find.mockResolvedValue({ state: "running", cli: "claude", sessionId: "s1", session: { startedById: "u1", repo: null } });
        expect(await reviewForToken(token)).toBeNull();
        expect(await reviewForToken("not-a-review-key")).toBeNull();
    });
});
