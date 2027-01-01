/**
 * The gateway's credentials: URL tokens stored as a hash and compared in
 * constant time, revoked or a banned owner's tokens refused, every write
 * named by its owner, a profile's deletion revoking what follows it, a key
 * bound only by its owner, and the ceilings.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashToken } from "@polaris/core/tokens";

const db = {
    tokenRow: null as null | Record<string, unknown>,
    created: [] as Record<string, unknown>[],
    updates: [] as { model: string; args: Record<string, unknown> }[],
    bindingRows: [] as { apiKeyId: string }[],
    profileOwned: true,
    profileWhere: null as null | Record<string, unknown>,
    keyOrg: null as string | null,
    keyOwned: true,
    counts: 0,
    keyLookups: 0,
    aggregate: { _count: { _all: 0 }, _sum: { inputTokens: 0, outputTokens: 0 } }
};

const prisma = {
    polarGatewayToken: {
        findUnique: async () => db.tokenRow,
        create: async (args: { data: Record<string, unknown> }) => {
            db.created.push(args.data);
            return { id: "t-new" };
        },
        count: async () => db.counts,
        update: async () => ({}),
        updateMany: async (args: Record<string, unknown>) => {
            db.updates.push({ model: "token", args });
            return { count: 1 };
        },
        deleteMany: async (args: Record<string, unknown>) => {
            db.updates.push({ model: "token-delete", args });
            return { count: 1 };
        }
    },
    polarGatewayProfile: {
        findFirst: async (args: { where: Record<string, unknown> }) => {
            db.profileWhere = args.where;
            return db.profileOwned ? { id: "p1" } : null;
        },
        count: async () => db.counts,
        create: async (args: { data: Record<string, unknown> }) => ({ id: "p-new", ...args.data }),
        updateMany: async (args: Record<string, unknown>) => {
            db.updates.push({ model: "profile", args });
            return { count: db.profileOwned ? 1 : 0 };
        },
        deleteMany: async (args: Record<string, unknown>) => {
            db.updates.push({ model: "profile-delete", args });
            return { count: 1 };
        }
    },
    polarGatewayKey: {
        count: async () => db.counts,
        upsert: async (args: Record<string, unknown>) => {
            db.created.push(args);
            return args;
        },
        findMany: async () => db.bindingRows,
        findFirst: async () => ({ apiKeyId: "k1", orgId: db.keyOrg }),
        findUnique: async () => {
            db.keyLookups += 1;
            return {
                profile: {
                    id: "p1",
                    name: "P",
                    systemPrompt: "S",
                    model: null,
                    monthlyTokens: null,
                    monthlyRequests: null,
                    monthlyUsd: null
                }
            };
        },
        updateMany: async (args: Record<string, unknown>) => {
            db.updates.push({ model: "key", args });
            return { count: 1 };
        }
    },
    apiKey: {
        findFirst: async () => (db.keyOwned ? { id: "k1" } : null),
        updateMany: async (args: Record<string, unknown>) => {
            db.updates.push({ model: "apiKey", args });
            return { count: 1 };
        }
    },
    polarUsage: { aggregate: async () => db.aggregate },
    $transaction: async (work: (tx: unknown) => Promise<unknown>): Promise<unknown> =>
        work(prisma as unknown)
};

vi.mock("@polaris/db", () => ({ prisma }));

const store = await import("@/lib/polar/gateway/profiles");

beforeEach(() => {
    db.tokenRow = null;
    db.created = [];
    db.updates = [];
    db.bindingRows = [];
    db.profileOwned = true;
    db.profileWhere = null;
    db.keyOrg = null;
    db.keyOwned = true;
    db.counts = 0;
    db.keyLookups = 0;
});

describe("URL tokens", () => {
    it("look like plt_<prefix>.<secret> and are stored only as the SHA-256 of the whole", async () => {
        const made = await store.createUrlToken("u1", { name: "Phone", profileId: null });
        if (typeof made === "string") throw new Error(made);
        expect(made.secret).toMatch(/^plt_[A-Za-z0-9_-]{8}\.[A-Za-z0-9_-]{20,}$/);
        expect(store.looksLikeUrlToken(made.secret)).toBe(true);
        const row = db.created[0]!;
        expect(row.tokenHash).toBe(hashToken(made.secret));
        expect(JSON.stringify(row)).not.toContain(made.secret.split(".")[1]);
        expect(row.prefix).toBe(made.secret.split(".")[0]);
        expect(row.userId).toBe("u1");
    });

    it("verify against the stored hash, and refuse a wrong, malformed, revoked or banned one", async () => {
        const { secret, prefix } = store.newUrlToken();
        const row = {
            id: "t1",
            userId: "u1",
            tokenHash: hashToken(secret),
            revokedAt: null,
            profile: null,
            user: { bannedAt: null }
        };
        db.tokenRow = row;
        expect(await store.verifyUrlToken(secret)).toEqual({
            id: "t1",
            userId: "u1",
            profile: null
        });
        expect(await store.verifyUrlToken(`${prefix}.${"x".repeat(43)}`)).toBeNull();
        expect(await store.verifyUrlToken("not a token")).toBeNull();
        db.tokenRow = { ...row, revokedAt: new Date() };
        expect(await store.verifyUrlToken(secret)).toBeNull();
        db.tokenRow = { ...row, user: { bannedAt: new Date() } };
        expect(await store.verifyUrlToken(secret)).toBeNull();
    });

    it("are revoked and deleted only by their owner, and deleted only once revoked", async () => {
        await store.revokeUrlToken("u1", "t1");
        await store.deleteUrlToken("u1", "t1");
        expect(db.updates[0]!.args.where).toEqual({ id: "t1", userId: "u1", revokedAt: null });
        expect(db.updates[1]!.args.where).toEqual({
            id: "t1",
            userId: "u1",
            revokedAt: { not: null }
        });
    });

    it("stop at the most one account may hold", async () => {
        db.counts = store.TOKENS_MOST;
        expect(await store.createUrlToken("u1", { name: "x", profileId: null })).toBe("too_many");
    });

    it("look for the profile in the organization they are made for", async () => {
        await store.createUrlToken("u1", { name: "x", profileId: "p1" }, "org-a");
        expect(db.profileWhere).toEqual({ id: "p1", userId: "u1", orgId: "org-a" });
        await store.createUrlToken("u1", { name: "x", profileId: "p1" });
        expect(db.profileWhere).toEqual({ id: "p1", userId: "u1", orgId: null });
    });

    it("cannot be bound to somebody else's profile", async () => {
        db.profileOwned = false;
        expect(await store.createUrlToken("u1", { name: "x", profileId: "theirs" })).toBe(
            "not_found"
        );
        expect(db.created).toHaveLength(0);
    });
});

describe("gateway keys", () => {
    it("get a binding row the first time they are given a profile", async () => {
        expect(await store.setKeyProfile("u1", "k1", "p1")).toBe(true);
        expect(db.created.at(-1)).toEqual({
            where: { apiKeyId: "k1" },
            create: { apiKeyId: "k1", userId: "u1", profileId: "p1", orgId: null },
            update: { profileId: "p1" }
        });
    });

    it("cannot be bound to somebody else's profile or key", async () => {
        db.profileOwned = false;
        expect(await store.setKeyProfile("u1", "k1", "theirs")).toBe(false);
        db.profileOwned = true;
        db.keyOwned = false;
        expect(await store.setKeyProfile("u1", "theirs", "p1")).toBe(false);
        expect(db.created).toHaveLength(0);
    });

    it("are bound only to a profile of the organization they act for", async () => {
        db.keyOrg = "org-a";
        await store.setKeyProfile("u1", "k1", "p1", null);
        expect(db.profileWhere).toEqual({ id: "p1", userId: "u1", orgId: "org-a" });
        db.keyOrg = null;
        await store.setKeyProfile("u1", "k1", "p1", "org-b");
        expect(db.profileWhere).toEqual({ id: "p1", userId: "u1", orgId: null });
    });

    it("read their profile once and trust it for a few seconds", async () => {
        const first = await store.profileForKey("k9", 1_000);
        await store.profileForKey("k9", 2_000);
        expect(first?.systemPrompt).toBe("S");
        expect(db.keyLookups).toBe(1);
        await store.profileForKey("k9", 7_000);
        expect(db.keyLookups).toBe(2);
    });
});

describe("profiles", () => {
    it("are changed only by their owner", async () => {
        db.profileOwned = false;
        const input = store.profileInputSchema.parse({ name: "P" });
        expect(await store.updateProfile("u1", "p1", input)).toBe("not_found");
        expect(db.updates[0]!.args.where).toEqual({ id: "p1", userId: "u1" });
    });

    it("revoke every key and token that follows them when deleted", async () => {
        db.bindingRows = [{ apiKeyId: "k1" }, { apiKeyId: "k2" }];
        expect(await store.deleteProfile("u1", "p1")).toBe(true);
        const apiKeys = db.updates.find((entry) => entry.model === "apiKey")!;
        expect(apiKeys.args.where).toMatchObject({
            userId: "u1",
            id: { in: ["k1", "k2"] },
            revokedAt: null
        });
        const tokens = db.updates.find((entry) => entry.model === "token")!;
        expect(tokens.args.where).toEqual({ userId: "u1", profileId: "p1", revokedAt: null });
        expect(db.updates.at(-1)).toMatchObject({
            model: "profile-delete",
            args: { where: { id: "p1", userId: "u1" } }
        });
    });

    it("bound their prompt and their ceilings", () => {
        expect(
            store.profileInputSchema.safeParse({
                name: "P",
                systemPrompt: "x".repeat(store.PROFILE_PROMPT_MAX + 1)
            }).success
        ).toBe(false);
        expect(store.profileInputSchema.safeParse({ name: "P", monthlyTokens: 0 }).success).toBe(
            false
        );
        expect(store.profileInputSchema.parse({ name: " P ", model: "" })).toMatchObject({
            name: "P",
            model: null
        });
    });

    it("say which ceiling is reached", () => {
        expect(
            store.capReached(
                { monthlyTokens: 100, monthlyRequests: null, monthlyUsd: null },
                { requests: 1, tokens: 99, usd: 0 }
            )
        ).toBeNull();
        expect(
            store.capReached(
                { monthlyTokens: 100, monthlyRequests: null, monthlyUsd: null },
                { requests: 1, tokens: 100, usd: 0 }
            )
        ).toBe("tokens");
        expect(
            store.capReached(
                { monthlyTokens: null, monthlyRequests: 5, monthlyUsd: null },
                { requests: 5, tokens: 0, usd: 0 }
            )
        ).toBe("requests");
        const money = { monthlyTokens: null, monthlyRequests: null, monthlyUsd: 5 };
        expect(store.capReached(money, { requests: 9, tokens: 9, usd: 4.99 })).toBeNull();
        expect(store.capReached(money, { requests: 9, tokens: 9, usd: 5 })).toBe("money");
    });
});
