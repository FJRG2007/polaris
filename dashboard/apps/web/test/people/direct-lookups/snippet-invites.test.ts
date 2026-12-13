/**
 * Inviting accounts to a snippet by username or email goes through the lookup
 * guard as one batch scoped to "share", each identity normalized and charged
 * on its own.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const STOP = new Error("guard refused");
const guardedBatch = vi.fn(async (..._args: unknown[]): Promise<unknown> => {
    throw STOP;
});
const userFindMany = vi.fn();
const snippetCreate = vi.fn();

vi.mock("@/lib/people/lookup-guard", () => ({
    guardedBatch,
    guardedLookup: vi.fn(),
    LookupThrottled: class LookupThrottled extends Error {},
    throttledMinutes: () => 1
}));
vi.mock("@polaris/db", () => ({
    prisma: { snippet: { create: snippetCreate }, user: { findMany: userFindMany } }
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (value: string) => ({
        ciphertext: Buffer.from(value),
        nonce: Buffer.from("n"),
        keyId: "id"
    }),
    decryptSecret: (blob: { ciphertext: Buffer }) => blob.ciphertext.toString()
}));
vi.mock("@/lib/domain-service", () => ({ sharingBaseUrl: async () => "https://polaris.test" }));

const { createSnippet } = await import("@/lib/snippet-service");

beforeEach(() => vi.clearAllMocks());

describe("snippet invites", () => {
    it("resolves the invited identities through the guard, as the owner", async () => {
        await expect(
            createSnippet("owner-fixture", {
                visibility: "invite",
                clientSealed: false,
                burnAfterRead: false,
                inviteUsers: ["@Fixture_One", "Two@Example.TEST"],
                allowedCidrs: [],
                allowedCountries: [],
                allowedContinents: [],
                files: [{ name: "a.txt", language: null, body: "x" }]
            } as never)
        ).rejects.toBe(STOP);
        expect(guardedBatch).toHaveBeenCalledTimes(1);
        expect(guardedBatch.mock.calls[0]?.[0]).toEqual({ id: "owner-fixture" });
        expect(guardedBatch.mock.calls[0]?.[1]).toEqual(
            expect.objectContaining({ scope: "share", terms: ["fixture_one", "two@example.test"] })
        );
        expect(userFindMany).not.toHaveBeenCalled();
        expect(snippetCreate).not.toHaveBeenCalled();
    });
});
