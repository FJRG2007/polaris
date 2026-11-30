/**
 * Proving and setting a password over OPAQUE (docs/chat-e2ee-phase1.md,
 * "Password flows over OPAQUE"): the browser half (`password-flows-client.ts`)
 * against the real `/api/e2ee/keys` handler and the server half the actions call
 * (`opaque-password.ts`), real OPAQUE on both sides over an in-memory database.
 *
 * Pinned: neither password ever reaches the server on the new path; a wrong
 * password, a replayed or foreign proof and a record that was never verified are
 * refused; every worker or network failure reads as "use the old action"; the
 * kill switch and an account not moved yet keep the old action; and the old
 * hash stops opening the account once a password was set over OPAQUE.
 */

import "fake-indexeddb/auto";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface UserRow {
    id: string;
    email: string;
}

const state = vi.hoisted(() => ({
    masterKey: Buffer.alloc(32, 7).toString("base64"),
    users: [] as { id: string; email: string }[],
    credentials: new Map<string, string>(),
    tables: {
        setup: new Map<string, Record<string, unknown>>(),
        records: new Map<string, Record<string, unknown>>(),
        logins: new Map<string, Record<string, unknown>>(),
        keys: new Map<string, Record<string, unknown>>(),
        locks: new Map<string, Record<string, unknown>>()
    },
    sessionUser: null as { id: string; name?: string; email?: string; sessionId?: string } | null,
    // A session held at the lock, an owed second factor or security key.
    gateSession: null as { id: string; sessionId: string } | null,
    hashed: [] as string[],
    bodies: [] as string[],
    issued: [] as { userId: string; challenged: boolean }[],
    twoFactor: new Set<string>(),
    limits: new Map<string, number>(),
    limitCap: Number.POSITIVE_INFINITY,
    // Sessions that confirmed they are their owner a moment ago ("device-security").
    stepUps: new Set<string>(),
    rotationStarts: [] as string[]
}));

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: state.masterKey }) }));

vi.mock("@polaris/db", () => {
    class PrismaClientKnownRequestError extends Error {
        code: string;
        constructor(code: string) {
            super(code);
            this.code = code;
        }
    }
    const conflict = () => new PrismaClientKnownRequestError("P2002");
    const t = state.tables;
    const lockKey = (w: { userId: string; kind: string; lockId: string }) => `${w.userId}|${w.kind}|${w.lockId}`;
    const prisma = {
        $transaction: (operations: Promise<unknown>[] | ((tx: unknown) => Promise<unknown>)) =>
            typeof operations === "function" ? operations(prisma) : Promise.all(operations),
        opaqueServerSetup: {
            findUnique: async ({ where }: { where: { id: string } }) => t.setup.get(where.id) ?? null,
            create: async ({ data }: { data: Record<string, unknown> & { id: string } }) => {
                if (t.setup.has(data.id)) throw conflict();
                t.setup.set(data.id, { ...data });
                return data;
            },
            delete: async ({ where }: { where: { id: string } }) => t.setup.delete(where.id)
        },
        opaqueRecord: {
            findUnique: async ({ where }: { where: { userId: string } }) => {
                const row = t.records.get(where.userId);
                return row ? { ...row } : null;
            },
            findFirst: async ({ where }: { where: { passwordTag: string; verifiedAt: { not: null } } }) => {
                const row = [...t.records.values()].find((r) => r.passwordTag === where.passwordTag && r.verifiedAt);
                return row ? { userId: row.userId } : null;
            },
            upsert: async ({ where, create, update }: Record<string, Record<string, unknown>>) => {
                const id = where!.userId as string;
                const existing = t.records.get(id);
                t.records.set(id, existing ? { ...existing, ...update } : { verifiedAt: null, ...create });
            },
            updateMany: async ({ where, data }: { where: { userId: string; record: string }; data: object }) => {
                const row = t.records.get(where.userId);
                if (!row || row.record !== where.record) return { count: 0 };
                t.records.set(where.userId, { ...row, ...data });
                return { count: 1 };
            },
            deleteMany: async () => {
                const count = t.records.size;
                t.records.clear();
                return { count };
            }
        },
        opaqueLogin: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
                const id = randomUUID();
                t.logins.set(id, { ...data, id });
                return { id };
            },
            findUnique: async ({ where }: { where: { id: string } }) => t.logins.get(where.id) ?? null,
            deleteMany: async ({ where }: { where: { id?: string; expiresAt?: { lte: Date } } }) => {
                if (where.id) return { count: t.logins.delete(where.id) ? 1 : 0 };
                let count = 0;
                for (const [id, row] of t.logins)
                    if ((row.expiresAt as Date) <= where.expiresAt!.lte) count += Number(t.logins.delete(id));
                return { count };
            }
        },
        account: {
            updateMany: async ({ where, data }: { where: { userId: string }; data: { password: string } }) => {
                if (!state.credentials.has(where.userId)) return { count: 0 };
                state.credentials.set(where.userId, data.password);
                return { count: 1 };
            },
            findFirst: async ({ where }: { where: { userId: string } }) => {
                const password = state.credentials.get(where.userId);
                return password ? { password } : null;
            }
        },
        user: {
            findUnique: async ({ where }: { where: { email: string } }) =>
                state.users.find((user) => user.email === where.email) ?? null
        },
        chatAccountKey: {
            findUnique: async ({ where }: { where: { userId: string } }) => t.keys.get(where.userId) ?? null,
            create: async ({ data }: { data: Record<string, unknown> & { userId: string } }) => {
                if (t.keys.has(data.userId)) throw conflict();
                t.keys.set(data.userId, data);
                return data;
            }
        },
        chatAccountKeyLock: {
            findMany: async ({ where }: { where: { userId: string } }) =>
                [...t.locks.values()].filter((row) => row.userId === where.userId),
            findUnique: async ({ where }: { where: { userId_kind_lockId: { userId: string; kind: string; lockId: string } } }) =>
                t.locks.get(lockKey(where.userId_kind_lockId)) ?? null,
            upsert: async ({ where, create, update }: { where: { userId_kind_lockId: { userId: string; kind: string; lockId: string } }; create: object; update: object }) => {
                const key = lockKey(where.userId_kind_lockId);
                const existing = t.locks.get(key);
                t.locks.set(key, existing ? { ...existing, ...update } : { ...create });
            },
            deleteMany: async ({ where }: { where: { userId: string; kind: string; lockId: string } }) => {
                t.locks.delete(lockKey(where));
                return { count: 1 };
            }
        }
    };
    return { prisma, Prisma: { PrismaClientKnownRequestError } };
});

vi.mock("@/lib/auth", () => ({
    auth: {
        $context: Promise.resolve({
            password: {
                hash: async (password: string) => {
                    state.hashed.push(password);
                    return `scrypt:${password}`;
                },
                verify: async ({ hash, password }: { hash: string; password: string }) => hash === `scrypt:${password}`
            }
        })
    }
}));

vi.mock("@polaris/auth", () => ({
    // The real scope is tested in packages/auth; here only what it is handed.
    withProvenPassword: async (hash: string, run: (standIn: string) => Promise<unknown>) => run(`proven:${hash}`),
    signInWithOpaque: async (_auth: unknown, userId: string) => {
        const challenged = state.twoFactor.has(userId);
        state.issued.push({ userId, challenged });
        return { cookies: [], challenged };
    }
}));

vi.mock("@/lib/request-context", () => ({ clientIp: async () => "203.0.113.9" }));
vi.mock("@/lib/step-up-grant", async (original) => ({
    ...(await original<typeof import("@/lib/step-up-grant")>()),
    stepUpGranted: async (userId: string, sessionId: string, purpose: string) => state.stepUps.has(`${userId}/${sessionId}/${purpose}`)
}));
vi.mock("@/lib/chat/e2ee/account-key-rotation", async (original) => ({
    ...(await original<typeof import("@/lib/chat/e2ee/account-key-rotation")>()),
    startRotation: async (userId: string) => {
        state.rotationStarts.push(userId);
        return "started";
    }
}));
// The sign-in check: see fixtures/captcha.ts.
vi.mock("@/lib/captcha/client", async () => (await import("./fixtures/captcha")).captchaClientMock);
vi.mock("@/lib/captcha/guard", async () => (await import("./fixtures/captcha")).captchaGuardMock);
vi.mock("@/lib/session", () => ({
    backgroundUser: async () => state.sessionUser,
    passwordGateSession: async () => state.gateSession
}));
vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async (key: string) => {
        const count = (state.limits.get(key) ?? 0) + 1;
        state.limits.set(key, count);
        return { ok: count <= state.limitCap, retryAfterMs: 60_000 };
    },
    resetRateLimit: async (key: string) => {
        state.limits.delete(key);
    }
}));

// The password worker runs the same four OPAQUE steps; vitest has no Worker, so
// they run here - or fail, as a worker that never started does.
const worker = vi.hoisted(() => ({ down: false }));
vi.mock("@/lib/chat/e2ee/password-worker-client", async () => {
    const real = await import("@polaris/chat-crypto/password-lock");
    const guarded =
        <A extends unknown[], R>(step: (...args: A) => Promise<R>) =>
        async (...args: A): Promise<R> => {
            if (worker.down) throw new Error("The password worker stopped");
            return step(...args);
        };
    return {
        startPasswordRegistration: guarded(real.startPasswordRegistration),
        finishPasswordRegistration: guarded(real.finishPasswordRegistration),
        startPasswordLogin: guarded(real.startPasswordLogin),
        finishPasswordLogin: guarded(real.finishPasswordLogin)
    };
});

const { PROOF_HEADERS } = await import("./fixtures/captcha");
const handlers = await import("@/lib/chat/e2ee/handlers");
const service = await import("@/lib/chat/e2ee/opaque-service");
const client = await import("@/lib/chat/e2ee/sign-in-client");
const flows = await import("@/lib/chat/e2ee/password-flows-client");
const server = await import("@/lib/chat/e2ee/opaque-password");

const PASSWORD = "correct horse battery";
const NEXT = "a brand new staple 42";

/** An account already moved onto OPAQUE, signed in on this session. */
async function adoptedAccount(email = "alice@example.com"): Promise<UserRow> {
    const user = account(email, PASSWORD);
    expect(await client.adoptOpaque(user.email, PASSWORD)).toBe(true);
    state.sessionUser = { id: user.id, name: "Alice Example", email: user.email, sessionId: "session-1" };
    state.bodies.length = 0;
    return user;
}

/** Whether a password appears in anything the browser sent. */
function sent(password: string): boolean {
    return state.bodies.some((body) => body.includes(password));
}

function account(email: string, password: string | null): UserRow {
    const user = { id: randomUUID(), email };
    state.users.push(user);
    if (password) state.credentials.set(user.id, `scrypt:${password}`);
    return user;
}

function send(path: string, body: unknown, headers: Record<string, string>): Promise<Response> {
    const route = path.endsWith("/keys") ? handlers.handleKeys : handlers.handleSignIn;
    return route(new Request(`https://polaris.example.com${path}`, {
        method: "POST",
        headers,
        body: typeof body === "string" ? body : JSON.stringify(body)
    }));
}

/** A caller posting by hand, with a proof earned (`proven: false` leaves it out). */
function post(path: string, body: unknown, type = "application/json", proven = true): Promise<Response> {
    return send(path, body, { "content-type": type, ...(proven ? PROOF_HEADERS : {}) });
}

beforeEach(() => {
    process.env.POLARIS_INTERNAL_CHAT_E2EE = "1";
    delete process.env.POLARIS_INTERNAL_PASSWORD_LOCK;
    worker.down = false;
    for (const table of Object.values(state.tables)) table.clear();
    state.users.length = 0;
    state.credentials.clear();
    state.issued.length = 0;
    state.twoFactor.clear();
    state.limits.clear();
    state.hashed.length = 0;
    state.bodies.length = 0;
    state.limitCap = Number.POSITIVE_INFINITY;
    state.stepUps.clear();
    state.rotationStarts.length = 0;
    state.sessionUser = null;
    state.gateSession = null;
    service.resetServerSetupCache();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
        // The breach check's own range route is not under test: it fails open.
        if (url.startsWith("/api/polaris/pwned/")) return new Response("", { status: 404 });
        state.bodies.push(String(init.body));
        return send(url, init.body as string, (init.headers ?? {}) as Record<string, string>);
    });
});

afterEach(() => {
    delete process.env.POLARIS_INTERNAL_CHAT_E2EE;
    delete process.env.POLARIS_INTERNAL_PASSWORD_LOCK;
    vi.unstubAllGlobals();
});

describe("which path a form takes", () => {
    it("an account moved onto OPAQUE gets its identity for the rules", async () => {
        const alice = await adoptedAccount();
        expect(await flows.opaquePasswordReady()).toEqual({ name: "Alice Example", email: alice.email });
    });

    it("an account not moved yet, with or without the kill switch, and no session keep the old action", async () => {
        const bob = account("bob@example.com", PASSWORD);
        state.sessionUser = { id: bob.id, name: "Bob", email: bob.email, sessionId: "session-b" };
        expect(await flows.opaquePasswordReady()).toBeNull();

        process.env.POLARIS_INTERNAL_PASSWORD_LOCK = "0";
        delete process.env.POLARIS_INTERNAL_CHAT_E2EE;
        expect(await flows.opaquePasswordReady()).toBeNull();
        expect((await post("/api/e2ee/keys", { op: "state" })).status).toBe(404);
        expect(await server.provesPassword(bob.id, { loginId: randomUUID() })).toBe(false);

        delete process.env.POLARIS_INTERNAL_PASSWORD_LOCK;
        state.sessionUser = null;
        expect(await flows.opaquePasswordReady()).toBeNull();
    });
});

describe("proving the current password", () => {
    it("proves the right password without sending it, once", async () => {
        const alice = await adoptedAccount();
        const proof = await flows.provePassword(PASSWORD);
        expect(proof.finishLoginRequest).toBeTruthy();
        expect(sent(PASSWORD)).toBe(false);
        expect(await server.provesPassword(alice.id, proof)).toBe(true);
        // Spent: the same proof never opens a second action.
        expect(await server.provesPassword(alice.id, proof)).toBe(false);
    });

    it("a wrong password sends no finish, and the server still spends and refuses it", async () => {
        const alice = await adoptedAccount();
        const proof = await flows.provePassword("not the password at all");
        expect(proof.finishLoginRequest).toBeUndefined();
        expect(sent("not the password at all")).toBe(false);
        expect(state.tables.logins.size).toBe(1);
        expect(await server.provesPassword(alice.id, proof)).toBe(false);
        expect(state.tables.logins.size).toBe(0);
    });

    it("a proof made on one account does not prove another", async () => {
        await adoptedAccount();
        const proof = await flows.provePassword(PASSWORD);
        const mallory = account("mallory@example.com", PASSWORD);
        expect(await server.provesPassword(mallory.id, proof)).toBe(false);
    });

    it("a proof finishes only on the session that started it", async () => {
        const alice = await adoptedAccount();
        const proof = await flows.provePassword(PASSWORD);
        state.sessionUser = { ...state.sessionUser!, sessionId: "session-2" };
        expect(await server.provesPassword(alice.id, proof)).toBe(false);
        state.sessionUser = { ...state.sessionUser!, sessionId: "session-1" };
        const set = await flows.prepareNewPassword(NEXT, { email: alice.email });
        state.sessionUser = null;
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(false);
        expect(state.credentials.get(alice.id)).toBe(`scrypt:${PASSWORD}`);
    });

    it("is rate limited per account", async () => {
        await adoptedAccount();
        state.limitCap = 0;
        await expect(flows.provePassword(PASSWORD)).rejects.toBeInstanceOf(flows.PasswordFlowUnavailable);
        expect([...state.limits.keys()].some((key) => key.startsWith("e2ee-proof:"))).toBe(true);
    });

    it("a step-up password becomes its OPAQUE proof, and a failed one sends nothing", async () => {
        const alice = await adoptedAccount();
        let stretched = false;
        const proof = await flows.sentStepUpProof({ proof: "password", password: PASSWORD }, () => {
            stretched = true;
        });
        expect(proof.proof).toBe("opaque-password");
        expect(stretched).toBe(true);
        expect(JSON.stringify(proof)).not.toContain(PASSWORD);
        expect(await server.provesPassword(alice.id, proof as { loginId: string; finishLoginRequest?: string; })).toBe(true);

        // A code is never touched; on OPAQUE a worker that is down never sends
        // the password itself (VULN-0057).
        expect(await flows.sentStepUpProof({ proof: "totp", code: "123456" })).toEqual({ proof: "totp", code: "123456" });
        worker.down = true;
        expect(await flows.sentStepUpProof({ proof: "password", password: PASSWORD })).toEqual({
            proof: "password",
            password: ""
        });
    });
});

describe("the proof a step-up screen sends", () => {
    it("a typed password goes as its OPAQUE proof, a code as typed, and a failed proof as nothing", async () => {
        const { stepUpProofToSend } = await import("@/lib/step-up-proof-client");
        const alice = await adoptedAccount();
        const proof = await stepUpProofToSend({ proof: "password", password: PASSWORD });
        expect(proof.proof).toBe("opaque-password");
        expect(JSON.stringify(proof)).not.toContain(PASSWORD);
        expect(await server.provesPassword(alice.id, proof as { loginId: string; finishLoginRequest?: string })).toBe(true);
        expect(await stepUpProofToSend({ proof: "email", code: "123456" })).toEqual({ proof: "email", code: "123456" });
        worker.down = true;
        expect(await stepUpProofToSend({ proof: "password", password: PASSWORD })).toEqual({
            proof: "password",
            password: ""
        });
        worker.down = false;
        state.sessionUser = { id: account("bob@example.com", PASSWORD).id, sessionId: "session-b" };
        expect(await stepUpProofToSend({ proof: "password", password: PASSWORD })).toEqual({
            proof: "password",
            password: PASSWORD
        });
    });
});

describe("setting a new password", () => {
    it("replaces the password without the server ever seeing either", async () => {
        const alice = await adoptedAccount();
        const proof = await flows.provePassword(PASSWORD);
        const set = await flows.prepareNewPassword(NEXT, { name: "Alice Example", email: alice.email });
        expect(await server.provesPassword(alice.id, proof)).toBe(true);
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(true);
        expect(sent(PASSWORD) || sent(NEXT)).toBe(false);
        expect(state.hashed).not.toContain(NEXT);

        // The old hash route opens with neither password now.
        const hash = state.credentials.get(alice.id)!;
        expect(hash).not.toBe(`scrypt:${PASSWORD}`);
        expect(hash).not.toBe(`scrypt:${NEXT}`);

        // The new password signs in over OPAQUE; the old one does not.
        state.sessionUser = null;
        expect(await client.signInWithOpaque(alice.email, NEXT)).toEqual({ challenged: false });
        expect(await client.signInWithOpaque(alice.email, PASSWORD)).toBeNull();
        await client.backgroundIdle();
    });

    it("refuses a password that breaks a rule before anything is sent", async () => {
        const alice = await adoptedAccount();
        for (const [password, problem] of [
            ["short", "length"],
            ["x".repeat(257), "length"],
            ["alice@example.com!!", "identity"]
        ] as const) {
            await expect(
                flows.prepareNewPassword(password, { name: "Alice Example", email: alice.email })
            ).rejects.toMatchObject({ name: "PasswordRuleError", problem });
        }
        expect(state.bodies).toEqual([]);
    });

    it("a set made for one account cannot be committed on another, nor twice", async () => {
        const alice = await adoptedAccount();
        const set = await flows.prepareNewPassword(NEXT, { email: alice.email });
        const mallory = account("mallory@example.com", PASSWORD);
        expect(await server.setPasswordOverOpaque(mallory.id, set)).toBe(false);
        expect(state.credentials.get(mallory.id)).toBe(`scrypt:${PASSWORD}`);
        // The refused attempt spent it.
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(false);
        expect(state.credentials.get(alice.id)).toBe(`scrypt:${PASSWORD}`);
    });

    it("a set with no finish, or a forged one, changes nothing", async () => {
        const alice = await adoptedAccount();
        const set = await flows.prepareNewPassword(NEXT, { email: alice.email });
        expect(await server.setPasswordOverOpaque(alice.id, { loginId: set.loginId })).toBe(false);
        const again = await flows.prepareNewPassword(NEXT, { email: alice.email });
        expect(
            await server.setPasswordOverOpaque(alice.id, { loginId: again.loginId, finishLoginRequest: "A".repeat(86) })
        ).toBe(false);
        expect(state.credentials.get(alice.id)).toBe(`scrypt:${PASSWORD}`);
        // The account still signs in exactly as before.
        state.sessionUser = null;
        expect(await client.signInWithOpaque(alice.email, PASSWORD)).toEqual({ challenged: false });
        await client.backgroundIdle();
    });

    it("a worker that does not start means the old action, with nothing sent", async () => {
        const alice = await adoptedAccount();
        worker.down = true;
        await expect(flows.provePassword(PASSWORD)).rejects.toBeInstanceOf(flows.PasswordFlowUnavailable);
        await expect(flows.prepareNewPassword(NEXT, { email: alice.email })).rejects.toBeInstanceOf(
            flows.PasswordFlowUnavailable
        );
        expect(state.bodies).toEqual([]);
    });

    it("an old client's reset, which writes a real hash again, retires the OPAQUE record", async () => {
        const alice = await adoptedAccount();
        const set = await flows.prepareNewPassword(NEXT, { email: alice.email });
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(true);
        state.credentials.set(alice.id, "scrypt:reset by an old client");
        state.sessionUser = null;
        expect(await client.signInWithOpaque(alice.email, NEXT)).toBeNull();
    });
});

describe("the kill switch never locks anybody out", () => {
    /** Alice changed her password over OPAQUE, so no hash opens her account;
     *  then the switch is thrown. */
    async function onlyOnOpaque(): Promise<UserRow> {
        const alice = await adoptedAccount();
        const set = await flows.prepareNewPassword(NEXT, { email: alice.email });
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(true);
        process.env.POLARIS_INTERNAL_PASSWORD_LOCK = "0";
        delete process.env.POLARIS_INTERNAL_CHAT_E2EE;
        state.bodies.length = 0;
        return alice;
    }

    it("an account whose password was set over OPAQUE still signs in with it", async () => {
        const alice = await onlyOnOpaque();
        state.sessionUser = null;
        expect(await client.signInWithOpaque(alice.email, NEXT)).toEqual({ challenged: false });
        expect(state.issued.at(-1)).toEqual({ userId: alice.id, challenged: false });
        expect(sent(NEXT)).toBe(false);
        expect(await client.signInWithOpaque(alice.email, "not the password at all")).toBeNull();
        await client.backgroundIdle();

        // A second factor is still asked for.
        state.twoFactor.add(alice.id);
        expect(await client.signInWithOpaque(alice.email, NEXT)).toEqual({ challenged: true });
    });

    it("its proofs and a new password keep working", async () => {
        const alice = await onlyOnOpaque();
        expect(await flows.opaquePasswordReady()).toEqual({ name: "Alice Example", email: alice.email });
        const proof = await flows.provePassword(NEXT);
        expect(await server.provesPassword(alice.id, proof)).toBe(true);
        const third = "a third staple of 2026";
        const set = await flows.prepareNewPassword(third, { email: alice.email });
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(true);
        expect(sent(NEXT) || sent(third)).toBe(false);
        state.sessionUser = null;
        expect(await client.signInWithOpaque(alice.email, third)).toEqual({ challenged: false });
        await client.backgroundIdle();
    });

    it("nobody new is moved onto OPAQUE, and an account not on it cannot sign in over it", async () => {
        await onlyOnOpaque();
        const bob = account("bob@example.com", PASSWORD);
        state.sessionUser = null;
        expect(await client.adoptOpaque(bob.email, PASSWORD)).toBe(false);
        expect(state.tables.records.has(bob.id)).toBe(false);
        for (const op of ["adopt-start", "adopt-finish", "verify-start", "verify-finish"])
            expect((await post("/api/e2ee/sign-in", { op })).status).toBe(404);
        // The start answers like any address, and can never finish.
        expect(await client.signInWithOpaque(bob.email, PASSWORD)).toBeNull();
        expect(state.issued.some((issued) => issued.userId === bob.id)).toBe(false);
        expect(state.credentials.get(bob.id)).toBe(`scrypt:${PASSWORD}`);
    });

    it("the sign-in stays rate limited", async () => {
        const alice = await onlyOnOpaque();
        state.sessionUser = null;
        state.limitCap = 0;
        expect(await client.signInWithOpaque(alice.email, NEXT)).toBeNull();
        expect([...state.limits.keys()]).toContain(`e2ee-sign-in:${alice.email}`);
    });
});

describe("a route that insists on the password runs on a proof", () => {
    it("hands the route a stand-in for the account's current hash, and nothing for a wrong proof", async () => {
        const alice = await adoptedAccount();
        const ran: string[] = [];
        const run = async (standIn: string) => {
            ran.push(standIn);
            return "armed";
        };
        expect(await server.withPasswordProof(alice.id, await flows.provePassword(PASSWORD), run)).toBe("armed");
        expect(ran).toEqual([`proven:${state.credentials.get(alice.id)}`]);
        expect(await server.withPasswordProof(alice.id, await flows.provePassword("not the password"), run)).toBeNull();
        expect(ran).toHaveLength(1);
        expect(sent(PASSWORD)).toBe(false);
    });
});

describe("a password set over OPAQUE still opens every check that takes one", () => {
    // better-auth's verify, wrapped as packages/auth wraps it with the app's fallback.
    const check = async (userId: string, password: string) => {
        const hash = state.credentials.get(userId)!;
        return hash === `scrypt:${password}` || (await service.passwordOpensHashlessAccount(hash, password));
    };

    it("the new password opens the hash its account was left with, and nothing else does", async () => {
        const alice = await adoptedAccount();
        const set = await flows.prepareNewPassword(NEXT, { email: alice.email });
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(true);
        expect(await check(alice.id, NEXT)).toBe(true);
        expect(await check(alice.id, PASSWORD)).toBe(false);
        expect(await check(alice.id, "")).toBe(false);
    });

    it("never opens another account's hash, an unverified record, or one a later write retired", async () => {
        const alice = await adoptedAccount();
        const bob = account("bob@example.com", PASSWORD);
        const set = await flows.prepareNewPassword(NEXT, { email: alice.email });
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(true);
        expect(await check(bob.id, NEXT)).toBe(false);
        expect(await service.passwordOpensHashlessAccount(`scrypt:${PASSWORD}`, NEXT)).toBe(false);

        const hashless = state.credentials.get(alice.id)!;
        state.tables.records.set(alice.id, { ...state.tables.records.get(alice.id)!, verifiedAt: null });
        expect(await service.passwordOpensHashlessAccount(hashless, NEXT)).toBe(false);
        state.tables.records.set(alice.id, { ...state.tables.records.get(alice.id)!, verifiedAt: new Date() });
        expect(await service.passwordOpensHashlessAccount(hashless, NEXT)).toBe(true);

        // An administrator's reset writes a real hash; the record stops counting.
        state.credentials.set(alice.id, "scrypt:set by an administrator");
        expect(await service.passwordOpensHashlessAccount(hashless, NEXT)).toBe(false);
        expect(await check(alice.id, "set by an administrator")).toBe(true);
    });

    it("counts failures in a row per account and refuses past the limit, before any Argon2id", async () => {
        const alice = await adoptedAccount();
        const set = await flows.prepareNewPassword(NEXT, { email: alice.email });
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(true);
        expect(await check(alice.id, "wrong once")).toBe(false);
        expect(state.limits.get(`opaque-clear:${alice.id}`)).toBe(1);
        expect(state.limits.get("opaque-clear-address:203.0.113.9")).toBe(1);
        // The right password clears the account's count, not the address's.
        expect(await check(alice.id, NEXT)).toBe(true);
        expect(state.limits.has(`opaque-clear:${alice.id}`)).toBe(false);
        expect(state.limits.get("opaque-clear-address:203.0.113.9")).toBe(2);
        // Past the cap even the right password is refused until the window ends.
        state.limitCap = 0;
        expect(await check(alice.id, NEXT)).toBe(false);
    });

    it("never opens an account that has an account key, even with the right password", async () => {
        const alice = await adoptedAccount();
        const set = await flows.prepareNewPassword(NEXT, { email: alice.email });
        expect(await server.setPasswordOverOpaque(alice.id, set)).toBe(true);
        expect(await check(alice.id, NEXT)).toBe(true);
        state.tables.keys.set(alice.id, { userId: alice.id, akVersion: 1 });
        expect(await service.passwordOpensHashlessAccount(state.credentials.get(alice.id)!, NEXT)).toBe(false);
        expect(await check(alice.id, NEXT)).toBe(false);
    });

    it("an account merely moved onto OPAQUE keeps its hash as the only check", async () => {
        const alice = await adoptedAccount();
        expect(await check(alice.id, PASSWORD)).toBe(true);
        expect(await check(alice.id, NEXT)).toBe(false);
    });
});

describe("a form that used to send the password", () => {
    it("sends a proof instead, and the check runs once on the stand-in for the account's hash", async () => {
        const alice = await adoptedAccount();
        const given = await flows.sentPassword(PASSWORD);
        expect(typeof given).toBe("object");
        expect(sent(PASSWORD)).toBe(false);
        const checked: string[] = [];
        const run = async (password: string) => {
            checked.push(password);
            return true;
        };
        expect(await server.withPasswordOrProof(alice.id, given, run)).toBe(true);
        expect(checked).toEqual([`proven:scrypt:${PASSWORD}`]);
        // Single use: the same proof never runs a second check.
        expect(await server.withPasswordOrProof(alice.id, given, run)).toBeNull();
        expect(checked).toHaveLength(1);
    });

    it("a wrong password, another account's proof or neither shape never reaches the check", async () => {
        const alice = await adoptedAccount();
        const run = vi.fn(async () => true);
        const wrong = await flows.sentPassword("not the password at all");
        expect(await server.withPasswordOrProof(alice.id, wrong, run)).toBeNull();
        const proof = await flows.sentPassword(PASSWORD);
        const mallory = account("mallory@example.com", PASSWORD);
        expect(await server.withPasswordOrProof(mallory.id, proof, run)).toBeNull();
        expect(await server.withPasswordOrProof(alice.id, 42, run)).toBeNull();
        expect(await server.withPasswordOrProof(alice.id, { loginId: "nope" }, run)).toBeNull();
        expect(run).not.toHaveBeenCalled();
    });

    it("an account not moved yet sends the password as typed; one on OPAQUE never does", async () => {
        const bob = account("bob@example.com", PASSWORD);
        state.sessionUser = { id: bob.id, name: "Bob", email: bob.email, sessionId: "session-b" };
        expect(await flows.sentPassword(PASSWORD)).toBe(PASSWORD);
        const run = vi.fn(async (password: string) => password === PASSWORD);
        expect(await server.withPasswordOrProof(bob.id, PASSWORD, run)).toBe(true);

        // On OPAQUE a worker that does not start, or a refused proof, sends an
        // empty password that is refused as a wrong one (VULN-0057).
        await adoptedAccount();
        worker.down = true;
        expect(await flows.sentPassword(PASSWORD)).toBe("");
        worker.down = false;
        state.limitCap = 0;
        expect(await flows.sentPassword(PASSWORD)).toBe("");
        expect(sent(PASSWORD)).toBe(false);
        expect(await flows.sentPassword("")).toBe("");
    });

    it("one proof gives the hash for several checks, once", async () => {
        const alice = await adoptedAccount();
        const proof = await flows.provePassword(PASSWORD);
        expect(await server.provenPasswordHash(alice.id, proof)).toBe(`scrypt:${PASSWORD}`);
        expect(await server.provenPasswordHash(alice.id, proof)).toBeNull();
    });
});

describe("a screen that clears a gate", () => {
    /** Alice on OPAQUE, her session now held at the lock: no cleared session. */
    async function lockedAlice(): Promise<{ id: string; sessionId: string }> {
        const alice = await adoptedAccount();
        state.sessionUser = null;
        state.gateSession = { id: alice.id, sessionId: "session-1" };
        return state.gateSession;
    }

    it("proves the password without sending it, and its stand-in reaches that one check once", async () => {
        const gate = await lockedAlice();
        let stretched = false;
        const proof = await flows.sentGatePassword(PASSWORD, () => {
            stretched = true;
        });
        expect(typeof proof).toBe("object");
        expect(stretched).toBe(true);
        expect(sent(PASSWORD)).toBe(false);
        const checked: string[] = [];
        const ran = await server.withGatePasswordOrProof(gate, proof, async (given) => {
            checked.push(given);
            return true;
        });
        expect(ran).toBe(true);
        expect(checked).toEqual([`proven:scrypt:${PASSWORD}`]);
        expect(await server.withGatePasswordOrProof(gate, proof, async () => true)).toBeNull();
    });

    it("counts the start per account and per address, as a sign-in", async () => {
        await lockedAlice();
        await flows.sentGatePassword(PASSWORD);
        const counted = [...state.limits.keys()];
        expect(counted.some((key) => key.startsWith("e2ee-proof:"))).toBe(true);
        expect(counted).toContain("e2ee-proof-address:203.0.113.9");
        // A refused start reads as "not on OPAQUE": the residual exposure
        // VULN-0057 names for the lock screen.
        state.limitCap = 0;
        expect(await flows.sentGatePassword(PASSWORD)).toBe(PASSWORD);
    });

    it("a proof that fails after the route answered sends nothing", async () => {
        await lockedAlice();
        // The route answered (the stretching is about to run), then the worker stops.
        const given = await flows.sentGatePassword(PASSWORD, () => {
            worker.down = true;
        });
        expect(given).toBe("");
        expect(sent(PASSWORD)).toBe(false);
    });

    it("finishes only on the gated session that started it, and only for its account", async () => {
        const gate = await lockedAlice();
        const proof = await flows.sentGatePassword(PASSWORD);
        expect(await server.withGatePasswordOrProof({ ...gate, sessionId: "session-2" }, proof, async () => true)).toBeNull();
        const again = await flows.sentGatePassword(PASSWORD);
        const mallory = account("mallory@example.com", PASSWORD);
        expect(await server.withGatePasswordOrProof({ id: mallory.id, sessionId: gate.sessionId }, again, async () => true)).toBeNull();
    });

    it("a wrong password, or neither shape, never reaches the check", async () => {
        const gate = await lockedAlice();
        const wrong = await flows.sentGatePassword("not the password at all");
        expect(sent("not the password at all")).toBe(false);
        let reached = false;
        const reach = async () => {
            reached = true;
            return true;
        };
        expect(await server.withGatePasswordOrProof(gate, wrong, reach)).toBeNull();
        expect(await server.withGatePasswordOrProof(gate, { nope: 1 }, reach)).toBeNull();
        expect(reached).toBe(false);
        // A typed password from an older client goes to the check as it is.
        expect(await server.withGatePasswordOrProof(gate, PASSWORD, async (given) => given)).toBe(PASSWORD);
    });

    it("a held session reaches nothing else on the route", async () => {
        const lock = await import("@polaris/chat-crypto/password-lock");
        await lockedAlice();
        const login = await lock.startPasswordLogin(PASSWORD);
        const registration = await lock.startPasswordRegistration(NEXT);
        for (const body of [
            { op: "state" },
            { op: "unlock-start", startLoginRequest: login.startLoginRequest },
            { op: "set-start", registrationRequest: registration.registrationRequest },
            { op: "unlock-finish", loginId: randomUUID(), finishLoginRequest: login.startLoginRequest },
            { op: "delete-passkey-lock", lockId: "a-lock" }
        ]) {
            expect((await post("/api/e2ee/keys", body)).status).toBe(401);
        }
        expect(state.tables.logins.size).toBe(0);
        // With every switch off it is not there at all, as before.
        delete process.env.POLARIS_INTERNAL_CHAT_E2EE;
        process.env.POLARIS_INTERNAL_PASSWORD_LOCK = "0";
        expect((await post("/api/e2ee/keys", { op: "state" })).status).toBe(404);
    });

    it("a refused session (banned, waiting for approval) and an account not on OPAQUE send the password as typed", async () => {
        await lockedAlice();
        state.gateSession = null;
        expect(await flows.sentGatePassword(PASSWORD)).toBe(PASSWORD);

        const bob = account("bob@example.com", PASSWORD);
        state.gateSession = { id: bob.id, sessionId: "session-b" };
        expect(await flows.sentGatePassword(PASSWORD)).toBe(PASSWORD);
        expect(state.tables.logins.size).toBe(0);

        worker.down = true;
        state.gateSession = { id: state.users[0]!.id, sessionId: "session-1" };
        expect(await flows.sentGatePassword(PASSWORD)).toBe(PASSWORD);
    });

    it("a cleared session on an account not on OPAQUE gets no decoy to finish", async () => {
        const bob = account("bob@example.com", PASSWORD);
        state.sessionUser = { id: bob.id, name: "Bob", email: bob.email, sessionId: "session-b" };
        expect(await flows.sentGatePassword(PASSWORD)).toBe(PASSWORD);
        expect(state.tables.logins.size).toBe(0);
    });
});

describe("the personal recovery kit ops", () => {
    async function envelopeFor(userId: string, akVersion: number): Promise<string> {
        const recovery = await import("@polaris/chat-crypto/recovery-code");
        const { toText } = await import("@/lib/chat/e2ee/base64url");
        const sealed = await recovery.sealWithRecoveryCode(new Uint8Array(32).fill(9), recovery.generateRecoveryCode(), userId, akVersion, 1000);
        return toText(sealed);
    }

    it("stores the envelope for the current key version only, and hands it back to its own account", async () => {
        const alice = await adoptedAccount();
        state.tables.keys.set(alice.id, { userId: alice.id, akVersion: 2 });
        expect(await (await post("/api/e2ee/keys", { op: "recovery-code-envelope" })).json()).toEqual({ lock: null });

        const stale = await envelopeFor(alice.id, 1);
        expect((await post("/api/e2ee/keys", { op: "put-recovery-code", akVersion: 1, envelope: stale })).status).toBe(409);
        const envelope = await envelopeFor(alice.id, 2);
        const stored = await post("/api/e2ee/keys", { op: "put-recovery-code", akVersion: 2, envelope });
        expect(stored.status).toBe(200);
        expect(await stored.json()).toEqual({ stored: true });
        expect(await (await post("/api/e2ee/keys", { op: "recovery-code-envelope" })).json()).toEqual({ lock: { akVersion: 2, envelope } });

        // Another account sees only its own (none).
        const bob = account("bob@example.com", PASSWORD);
        state.sessionUser = { id: bob.id, name: "Bob", email: bob.email, sessionId: "session-b" };
        expect(await (await post("/api/e2ee/keys", { op: "recovery-code-envelope" })).json()).toEqual({ lock: null });
    });

    it("refuses an envelope of the wrong shape", async () => {
        const alice = await adoptedAccount();
        state.tables.keys.set(alice.id, { userId: alice.id, akVersion: 1 });
        expect((await post("/api/e2ee/keys", { op: "put-recovery-code", akVersion: 1, envelope: "short" })).status).toBe(400);
    });

    it("answers every organization recovery op as retired (VULN-0056)", async () => {
        await adoptedAccount();
        expect((await post("/api/e2ee/keys", { op: "recovery-key-state" })).status).toBe(410);
    });
});

describe("rotating the account key (VULN-0058)", () => {
    const fill = (bytes: number, char: string) => char.repeat(Math.ceil((bytes * 4) / 3));
    const start = {
        op: "rotate-start",
        fromVersion: 1,
        toVersion: 2,
        signPublicKey: fill(32, "A"),
        hpkePublicKey: fill(1216, "B"),
        sealedUnderNext: "C".repeat(110),
        handoverSignature: fill(64, "D")
    };

    it("refuses the start until this session confirms it is its owner, whatever screen sent it", async () => {
        const alice = await adoptedAccount();
        const refused = await post("/api/e2ee/keys", start);
        expect(refused.status).toBe(403);
        expect(await refused.json()).toEqual({ error: "step-up" });
        expect(state.rotationStarts).toEqual([]);

        // A proof from another session of the same account is not this one's.
        state.stepUps.add(`${alice.id}/session-2/device-security`);
        expect((await post("/api/e2ee/keys", start)).status).toBe(403);
        // Nor is one given for another purpose.
        state.stepUps.add(`${alice.id}/session-1/lockdown`);
        expect((await post("/api/e2ee/keys", start)).status).toBe(403);
        expect(state.rotationStarts).toEqual([]);

        state.stepUps.add(`${alice.id}/session-1/device-security`);
        const started = await post("/api/e2ee/keys", start);
        expect(started.status).toBe(200);
        expect(await started.json()).toEqual({ started: true });
        expect(state.rotationStarts).toEqual([alice.id]);
    });
});
