/**
 * Polaris's own auth data layer side by side with the library's Prisma
 * adapter, over identical in-memory tables: every call must write the same
 * rows and return the same values, and the create hooks must see the same
 * data. Ids and tokens are random on both sides, so they are compared by shape
 * and by where they appear. Deleted with the library
 * (docs/own-auth-migration.md, phase 8).
 */

import { betterAuth } from "better-auth";
import { randomUUID } from "node:crypto";
import { twoFactor } from "better-auth/plugins";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakePrisma, type FakePrisma } from "../helpers/fake-prisma.js";
import { createAuthStore, type AuthPrisma } from "../../src/core/store.js";

const SECRET = "fixture-secret-not-a-real-instance-secret-0001";
const EXPIRES_IN = 60 * 60 * 24 * 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN = /^[a-zA-Z0-9]{32}$/;

type Row = Record<string, unknown>;

/** A seeded table set: one user and one session written by an older release, with app columns. */
function seed(): Partial<Record<string, Row[]>> {
    const at = new Date("2026-01-01T00:00:00.000Z");
    return {
        user: [
            {
                id: "11111111-1111-4111-8111-111111111111",
                name: "Existing",
                email: "existing@example.test",
                emailVerified: true,
                image: null,
                createdAt: at,
                updatedAt: at,
                twoFactorEnabled: true,
                isAdmin: true,
                username: "existing",
                locale: "en",
                disabledAt: null
            }
        ],
        session: [
            {
                id: "22222222-2222-4222-8222-222222222222",
                token: "ExistingSessionToken000000000001",
                expiresAt: new Date("2026-07-01T00:00:00.000Z"),
                createdAt: at,
                updatedAt: at,
                ipAddress: "203.0.113.7",
                userAgent: "Fixture",
                userId: "11111111-1111-4111-8111-111111111111",
                riskScore: 3
            }
        ]
    };
}

function recorder() {
    const calls: unknown[] = [];
    return {
        calls,
        hooks: {
            user: {
                create: {
                    before: async (user: Row) => {
                        calls.push(["user.before", { ...user }]);
                        if (user.name === "Refused") return false;
                        if (user.name === "Amended") return { data: { image: "amended.png" } };
                    },
                    after: async (user: Row) => {
                        calls.push(["user.after", { ...user }]);
                    }
                }
            },
            session: {
                create: {
                    before: async (session: Row) => {
                        calls.push(["session.before", { ...session }]);
                    },
                    after: async (session: Row) => {
                        calls.push(["session.after", { ...session }]);
                    }
                }
            }
        }
    };
}

/** Replace every id and token by the order it was first seen in, after checking its shape. */
function normalized(value: unknown): unknown {
    const names = new Map<string, string>();
    const rename = (text: string, kind: string) => {
        if (!names.has(text)) names.set(text, `${kind}-${names.size}`);
        return names.get(text)!;
    };
    const walk = (entry: unknown): unknown => {
        if (typeof entry === "string") {
            if (UUID.test(entry)) return rename(entry, "uuid");
            if (TOKEN.test(entry)) return rename(entry, "token");
            return entry;
        }
        if (entry instanceof Date) return entry.toISOString();
        if (Array.isArray(entry)) return entry.map(walk);
        if (entry && typeof entry === "object") {
            return Object.fromEntries(
                Object.entries(entry)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([key, inner]) => [key, walk(inner)])
            );
        }
        return entry;
    };
    return walk(value);
}

function libraryLayer(fake: FakePrisma, hooks: ReturnType<typeof recorder>["hooks"]) {
    const auth = betterAuth({
        secret: SECRET,
        baseURL: "http://polaris.fixture.test",
        database: prismaAdapter(fake.client as never, { provider: "postgresql" }),
        emailAndPassword: { enabled: true },
        session: { expiresIn: EXPIRES_IN, updateAge: 86_400, freshAge: 0 },
        plugins: [twoFactor()],
        user: {
            additionalFields: {
                isAdmin: { type: "boolean", required: false, defaultValue: false, input: false },
                username: { type: "string", required: false, input: false }
            }
        },
        databaseHooks: hooks as never,
        advanced: {
            cookiePrefix: "polaris",
            useSecureCookies: false,
            database: { generateId: () => randomUUID() }
        },
        logger: { disabled: true }
    });
    return auth.$context.then((context) => context.internalAdapter);
}

/** The same sequence of calls against either layer. */
async function script(layer: {
    createUser(user: Row): Promise<unknown>;
    createSession(userId: string, dontRemember?: boolean, override?: Row): Promise<unknown>;
    findSession(token: string): Promise<unknown>;
    updateSession(token: string, change: Row): Promise<unknown>;
    deleteSession(token: string): Promise<unknown>;
    findUserById(id: string): Promise<unknown>;
    linkAccount(account: Row): Promise<unknown>;
    createVerificationValue(value: Row): Promise<unknown>;
    findVerificationValue(identifier: string): Promise<unknown>;
}) {
    const results: unknown[] = [];
    const user = (await layer.createUser({ name: "New", email: "New.Person@Example.TEST" })) as Row;
    results.push(user);
    results.push(await layer.createUser({ name: "Refused", email: "refused@example.test" }));
    results.push(
        await layer.createUser({
            name: "Amended",
            email: "amended@example.test",
            emailVerified: true,
            isAdmin: true,
            username: "amended",
            ignored: "not a column"
        })
    );
    const session = (await layer.createSession(user.id as string)) as Row;
    results.push(session);
    results.push(await layer.createSession(user.id as string, true));
    results.push(
        await layer.createSession(user.id as string, false, {
            id: "33333333-3333-4333-8333-333333333333",
            ipAddress: "198.51.100.4",
            createdAt: new Date("2026-02-01T00:00:00.000Z")
        })
    );
    results.push(await layer.findSession(session.token as string));
    results.push(await layer.findSession("ExistingSessionToken000000000001"));
    results.push(await layer.findSession("missing"));
    vi.setSystemTime(new Date(Date.now() + 5_000));
    results.push(
        await layer.updateSession(session.token as string, {
            expiresAt: new Date(Date.now() + EXPIRES_IN * 1000)
        })
    );
    results.push(await layer.updateSession("missing", { expiresAt: new Date() }));
    results.push(await layer.deleteSession("ExistingSessionToken000000000001"));
    results.push(await layer.deleteSession("missing"));
    results.push(await layer.findUserById(user.id as string));
    results.push(await layer.findUserById("11111111-1111-4111-8111-111111111111"));
    results.push(await layer.findUserById(""));
    results.push(
        await layer.linkAccount({
            userId: user.id,
            providerId: "credential",
            accountId: user.id,
            password: "00112233445566778899aabbccddeeff:abc"
        })
    );
    results.push(
        await layer.createVerificationValue({
            identifier: "2fa-abc",
            value: user.id,
            expiresAt: new Date(Date.now() + 600_000)
        })
    );
    vi.setSystemTime(new Date(Date.now() + 1_000));
    results.push(
        await layer.createVerificationValue({
            identifier: "2fa-abc",
            value: "newer",
            expiresAt: new Date(Date.now() + 600_000)
        })
    );
    results.push(
        await layer.createVerificationValue({
            identifier: "stale",
            value: "old",
            expiresAt: new Date(Date.now() - 1_000)
        })
    );
    results.push(await layer.findVerificationValue("2fa-abc"));
    results.push(await layer.findVerificationValue("stale"));
    vi.setSystemTime(new Date(Date.now() + 2_000));
    results.push(
        await layer.createVerificationValue({
            identifier: "stale-2",
            value: "old",
            expiresAt: new Date(Date.now() - 1_000)
        })
    );
    results.push(
        await layer.createVerificationValue({
            identifier: "stale-3",
            value: "old",
            expiresAt: new Date(Date.now() - 1_000)
        })
    );
    // Inside the sweep interval: only the expired value that was looked up goes.
    results.push(await layer.findVerificationValue("stale-2"));
    results.push(await layer.findVerificationValue("missing"));
    return results;
}

afterEach(() => {
    vi.useRealTimers();
});

describe("the auth data layer", () => {
    it("writes the same rows and returns the same values as the library's Prisma adapter", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        const start = new Date("2026-06-01T12:00:00.000Z");

        vi.setSystemTime(start);
        const theirFake = fakePrisma(seed());
        const theirRecorder = recorder();
        const library = await libraryLayer(theirFake, theirRecorder.hooks);
        const theirs = await script({
            createUser: (user) => library.createUser(user as never),
            createSession: (userId, dontRemember, override) =>
                library.createSession(userId, dontRemember, override as never),
            findSession: (token) => library.findSession(token),
            updateSession: (token, change) => library.updateSession(token, change as never),
            deleteSession: (token) => library.deleteSession(token),
            findUserById: (id) => library.findUserById(id),
            linkAccount: (account) => library.linkAccount(account as never),
            createVerificationValue: (value) => library.createVerificationValue(value as never),
            findVerificationValue: (identifier) => library.findVerificationValue(identifier)
        });

        vi.setSystemTime(start);
        const ourFake = fakePrisma(seed());
        const ourRecorder = recorder();
        const store = createAuthStore(ourFake.client as unknown as AuthPrisma, {
            expiresIn: EXPIRES_IN,
            hooks: ourRecorder.hooks
        });
        const ours = await script({
            createUser: (user) => store.createUser(user),
            createSession: (userId, dontRemember, override) =>
                store.createSession(userId, { dontRemember, override }),
            findSession: (token) => store.findSession(token),
            updateSession: (token, change) => store.updateSession(token, change),
            deleteSession: (token) => store.deleteSession(token),
            findUserById: (id) => store.findUserById(id),
            linkAccount: (account) => store.linkAccount(account),
            createVerificationValue: (value) => store.createVerificationValue(value as never),
            findVerificationValue: (identifier) => store.findVerificationValue(identifier)
        });

        expect(normalized(ours)).toEqual(normalized(theirs));
        expect(normalized(ourFake.tables)).toEqual(normalized(theirFake.tables));
        expect(normalized(ourRecorder.calls)).toEqual(normalized(theirRecorder.calls));
        for (const row of ourFake.tables.session!) {
            expect(row.token).toMatch(
                row.id === "33333333-3333-4333-8333-333333333333" ? TOKEN : /./
            );
        }
        for (const table of ["user", "session", "account", "verification"]) {
            for (const row of ourFake.tables[table]!) expect(String(row.id)).toMatch(UUID);
        }
    });

    it("lets a store failure through for the caller to map", async () => {
        const fake = fakePrisma(seed());
        const store = createAuthStore(fake.client as unknown as AuthPrisma, {
            expiresIn: EXPIRES_IN
        });
        fake.failWith = new Error("database unavailable");
        await expect(store.findSession("ExistingSessionToken000000000001")).rejects.toThrow(
            "database unavailable"
        );
        await expect(store.updateSession("x", {})).rejects.toThrow("database unavailable");
    });
});
