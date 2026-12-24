/**
 * Remote desktops: a person's own saved login ("Remember for this computer").
 * It is sealed when saved, opens the next session without asking, is forgotten
 * on request, belongs to its owner alone (another person who may open the same
 * computer neither sees nor uses it), gives way to a shared login, and goes
 * with the computer and with a share taken back.
 */

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const PC = "0190b9f6-0000-7000-8000-0000000000a1";
const OTHER_PC = "0190b9f6-0000-7000-8000-0000000000b2";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
    managers: new Set<string>(),
    grants: new Map<string, Set<string>>(),
    computers: new Map<string, Record<string, unknown>>(),
    logins: [] as Record<string, unknown>[],
    sessions: [] as Record<string, unknown>[],
    audits: [] as Record<string, unknown>[]
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        workspaceScope: {
            currentShelf: vi.fn(async () => ({ orgId: null })),
            orgAccess: vi.fn(async () => null)
        },
        session: {
            requireUser: vi.fn(async () => ({ id: "alice", isAdmin: false })),
            requirePermission: vi.fn(async () => ({ id: "alice", isAdmin: false })),
            sessionCan: vi.fn(
                async (user: { id: string }, permission: string) =>
                    permission === "remote-desktops.use" || state.managers.has(user.id)
            )
        },
        accessGrants: {
            orgResourceAccess: vi.fn(async () => ({ allowed: false, via: null, member: false })),
            outsideGrantedIds: vi.fn(async () => []),
            grantedSubjects: vi.fn(
                async (userId: string) =>
                    new Map([...(state.grants.get(userId) ?? [])].map((id) => [id, "connect"]))
            ),
            liveGrants: vi.fn(async (userId: string, _subject: string, id: string) =>
                state.grants.get(userId)?.has(id)
                    ? [{ id: "g", capability: "connect", actions: [], until: null }]
                    : []
            ),
            dropGrantsFor: vi.fn(async () => undefined)
        },
        auditService: {
            recordAudit: vi.fn(
                async (event: Record<string, unknown>) => void state.audits.push(event)
            )
        },
        remoteDesktopsHost: {
            sealRemoteSecret: vi.fn(async (secret: string) => ({
                encryptedSecret: Buffer.from(`sealed:${secret}`),
                secretNonce: Buffer.from("n"),
                secretKeyId: "k1"
            })),
            openRemoteSecret: vi.fn(async (row: { encryptedSecret: Uint8Array | null }) =>
                row.encryptedSecret
                    ? Buffer.from(row.encryptedSecret).toString().replace("sealed:", "")
                    : null
            ),
            mintDesktopTicket: vi.fn(async (claims: Record<string, unknown>) => ({
                token: "ticket",
                path: `/api/deploy/ws/desktop/${claims.proto}`,
                expiresAt: 0
            }))
        },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => null) }
    }
}));

vi.mock("@polaris/db", () => {
    const matches = (row: Row, where: Row = {}): boolean =>
        Object.entries(where).every(([key, value]) => {
            if (key === "AND") return (value as Row[]).every((one) => matches(row, one));
            // A relation filter on the saved login's computer, as Prisma reads it.
            if (key === "computer")
                return matches(state.computers.get(row.computerId as string) ?? {}, value as Row);
            if (value && typeof value === "object" && "in" in (value as Row))
                return (value as { in: unknown[] }).in.includes(row[key]);
            if (value && typeof value === "object" && "notIn" in (value as Row))
                return !(value as { notIn: unknown[] }).notIn.includes(row[key]);
            return (row[key] ?? null) === value;
        });
    const byPair = (where: { computerId_userId: { computerId: string; userId: string } }) =>
        state.logins.find(
            (row) =>
                row.computerId === where.computerId_userId.computerId &&
                row.userId === where.computerId_userId.userId
        );
    const prisma = {
        remoteComputer: {
            findMany: vi.fn(async ({ where }: { where?: Row } = {}) =>
                [...state.computers.values()]
                    .filter((row) => matches(row, where))
                    .map((row) => ({ ...row }))
            ),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
                const row = state.computers.get(where.id);
                return row ? { ...row } : null;
            }),
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
                const row = { ...state.computers.get(where.id)!, ...data };
                state.computers.set(where.id, row);
                return { ...row };
            }),
            delete: vi.fn(async ({ where }: { where: { id: string } }) => {
                state.computers.delete(where.id);
                // The foreign key's cascade, as the database does it.
                state.logins = state.logins.filter((row) => row.computerId !== where.id);
                return { id: where.id };
            })
        },
        remoteSavedLogin: {
            findMany: vi.fn(async ({ where }: { where: Row }) =>
                state.logins.filter((row) => matches(row, where)).map((row) => ({ ...row }))
            ),
            findUnique: vi.fn(
                async ({
                    where
                }: {
                    where: { computerId_userId: { computerId: string; userId: string } };
                }) => {
                    const row = byPair(where);
                    return row ? { ...row } : null;
                }
            ),
            upsert: vi.fn(
                async ({
                    where,
                    create,
                    update
                }: {
                    where: { computerId_userId: { computerId: string; userId: string } };
                    create: Row;
                    update: Row;
                }) => {
                    const row = byPair(where);
                    if (row) Object.assign(row, update);
                    else
                        state.logins.push({
                            id: `login-${state.logins.length}`,
                            lastUsedAt: null,
                            ...create
                        });
                    return { id: "x" };
                }
            ),
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: Row }) => {
                const row = state.logins.find((one) => one.id === where.id)!;
                Object.assign(row, data);
                return { id: row.id };
            }),
            deleteMany: vi.fn(async ({ where }: { where: Row }) => {
                const before = state.logins.length;
                state.logins = state.logins.filter((row) => !matches(row, where));
                return { count: before - state.logins.length };
            })
        },
        // Nobody here has a way of their own to a computer: every one is Direct.
        remoteComputerRoute: {
            findMany: vi.fn(async () => []),
            findUnique: vi.fn(async () => null)
        },
        remoteDesktopSession: {
            create: vi.fn(async ({ data }: { data: Row }) => {
                const row = {
                    id: `0190b9f6-0000-7000-8000-00000000050${state.sessions.length}`,
                    ...data
                };
                state.sessions.push(row);
                return { id: row.id };
            })
        },
        $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(prisma))
    };
    return { prisma };
});

const computers = await import("@polaris-app/remote-desktops/src/lib/computers");
const model = await import("@polaris-app/remote-desktops/src/model/computers");

type User = Parameters<typeof computers.listComputers>[0];
const ALICE = { id: "alice", isAdmin: false } as User;
const BOB = { id: "bob", isAdmin: false } as User;

const login = (password = "s3cret pass") =>
    model.savedLoginSchema.parse({ id: PC, username: "  alice.w ", password });

beforeEach(() => {
    state.managers = new Set();
    state.grants = new Map([
        ["alice", new Set([PC])],
        ["bob", new Set([PC])]
    ]);
    state.logins = [];
    state.sessions = [];
    state.audits = [];
    state.computers = new Map([
        [
            PC,
            {
                id: PC,
                name: "Reception PC",
                protocol: "rdp",
                description: "",
                host: "192.168.1.20",
                port: 3389,
                domain: "OFFICE",
                username: "",
                encryptedSecret: null,
                secretNonce: null,
                secretKeyId: null,
                serverId: null,
                lastUsedAt: null
            }
        ]
    ]);
});

describe("saving a login", () => {
    it("seals it, trims the user name, never the password, and logs it", async () => {
        expect(await computers.saveLogin(ALICE, login(" pass "))).toEqual({ username: "alice.w" });
        expect(state.logins).toHaveLength(1);
        expect(state.logins[0]).toMatchObject({
            computerId: PC,
            userId: "alice",
            username: "alice.w",
            secretKeyId: "k1"
        });
        expect(Buffer.from(state.logins[0]!.encryptedSecret as Buffer).toString()).toBe(
            "sealed: pass "
        );
        expect(JSON.stringify(state.logins[0])).not.toContain('" pass "');
        expect(state.sessions.at(-1)).toMatchObject({
            computerId: PC,
            userId: "alice",
            outcome: "loginSaved"
        });
        expect(
            state.audits.some(
                (event) =>
                    event.action === "remote-desktops.login.save" && event.actorId === "alice"
            )
        ).toBe(true);
    });

    it("replaces the one already saved instead of keeping two", async () => {
        await computers.saveLogin(ALICE, login("first"));
        await computers.saveLogin(ALICE, login("second"));
        expect(state.logins).toHaveLength(1);
        expect(Buffer.from(state.logins[0]!.encryptedSecret as Buffer).toString()).toBe(
            "sealed:second"
        );
    });

    it("refuses a computer the person may not open, and an RDP login with no user name", async () => {
        await expect(
            computers.saveLogin(ALICE, { ...login(), id: OTHER_PC })
        ).rejects.toMatchObject({ key: "errors.notFound" });
        await expect(
            computers.saveLogin(ALICE, { ...login(), username: "" })
        ).rejects.toMatchObject({ key: "errors.checkInput" });
        expect(state.logins).toHaveLength(0);
    });

    it("validates the input: an id, a password, bounded lengths", () => {
        expect(
            model.savedLoginSchema.safeParse({ id: "nope", username: "a", password: "p" }).success
        ).toBe(false);
        expect(
            model.savedLoginSchema.safeParse({ id: PC, username: "a", password: "" }).success
        ).toBe(false);
        expect(
            model.savedLoginSchema.safeParse({ id: PC, username: "a".repeat(121), password: "p" })
                .success
        ).toBe(false);
        expect(
            model.savedLoginSchema.safeParse({ id: PC, username: "a", password: "p".repeat(257) })
                .success
        ).toBe(false);
    });
});

describe("connecting with a saved login", () => {
    it("asks when nothing is saved, then signs in without asking once it is", async () => {
        expect(await computers.startSession(ALICE, PC)).toMatchObject({
            askSignIn: true,
            password: "",
            savedLogin: null
        });
        await computers.saveLogin(ALICE, login());
        const start = await computers.startSession(ALICE, PC);
        expect(start).toMatchObject({
            kind: "desktop",
            askSignIn: false,
            username: "alice.w",
            password: "s3cret pass",
            domain: "OFFICE",
            savedLogin: "alice.w"
        });
        expect(state.sessions.at(-1)).toMatchObject({ userId: "alice", signIn: "saved" });
        expect(state.logins[0]!.lastUsedAt).toBeInstanceOf(Date);
    });

    it("leaves it closed when the person chose to type another one", async () => {
        await computers.saveLogin(ALICE, login());
        expect(await computers.startSession(ALICE, PC, { ask: true })).toMatchObject({
            askSignIn: true,
            password: "",
            savedLogin: null
        });
        expect(state.sessions.at(-1)).toMatchObject({ signIn: "" });
    });

    it("gives way to a shared login an administrator set", async () => {
        await computers.saveLogin(ALICE, login());
        state.computers.set(PC, {
            ...state.computers.get(PC)!,
            username: "reception",
            encryptedSecret: Buffer.from("sealed:shared"),
            secretNonce: Buffer.from("n"),
            secretKeyId: "k1"
        });
        expect(await computers.startSession(ALICE, PC)).toMatchObject({
            askSignIn: false,
            username: "reception",
            password: "shared",
            savedLogin: null
        });
        expect(state.sessions.at(-1)).toMatchObject({ signIn: "shared" });
    });

    it("never puts the password in the list or the settings", async () => {
        await computers.saveLogin(ALICE, login());
        const list = await computers.listComputers(ALICE);
        expect(list.computers[0]).toMatchObject({ id: PC, storedSignIn: true });
        expect(JSON.stringify(list)).not.toContain("s3cret");
        state.managers.add("alice");
        expect(JSON.stringify(await computers.computerSettings(ALICE, PC))).not.toContain("s3cret");
    });

    it("shows the editor the network they set for themselves, not Direct", async () => {
        state.managers.add("alice");
        const { prisma } = await import("@polaris/db");
        const route = {
            computerId: PC,
            reachState: null,
            reachCheckedAt: null,
            path: { id: "0190b9f6-0000-7000-8000-0000000000c3", name: "Home tailnet" }
        };
        vi.mocked(prisma.remoteComputerRoute.findMany).mockResolvedValueOnce([route] as never);
        const settings = await computers.computerSettings(ALICE, PC);
        expect(settings).toMatchObject({
            ownPathId: route.path.id,
            via: { id: route.path.id, own: true }
        });
    });

    it("keeps the editor's own network on the card after saving the computer", async () => {
        state.managers.add("alice");
        const { prisma } = await import("@polaris/db");
        const row = state.computers.get(PC)!;
        const route = {
            computerId: PC,
            reachState: null,
            reachCheckedAt: null,
            path: { id: "0190b9f6-0000-7000-8000-0000000000c3", name: "Home tailnet" }
        };
        vi.mocked(prisma.remoteComputerRoute.findMany).mockResolvedValueOnce([route] as never);
        const saved = await computers.saveComputer(ALICE, {
            id: PC,
            name: "Renamed",
            protocol: row.protocol,
            host: row.host,
            port: row.port,
            domain: row.domain,
            username: row.username,
            password: "",
            forgetPassword: false,
            serverId: row.serverId ?? null,
            description: row.description ?? "",
            pathId: null
        } as never);
        expect(saved).toMatchObject({ name: "Renamed", via: { id: route.path.id, own: true } });
    });
});

describe("forgetting a login", () => {
    it("drops it, logs it, and the next session asks again", async () => {
        await computers.saveLogin(ALICE, login());
        await computers.forgetLogin(ALICE, PC);
        expect(state.logins).toHaveLength(0);
        expect(state.sessions.at(-1)).toMatchObject({ userId: "alice", outcome: "loginForgotten" });
        expect(state.audits.some((event) => event.action === "remote-desktops.login.forget")).toBe(
            true
        );
        expect(await computers.startSession(ALICE, PC)).toMatchObject({
            askSignIn: true,
            password: ""
        });
    });

    it("logs nothing when there was nothing to forget", async () => {
        await computers.forgetLogin(ALICE, PC);
        expect(state.sessions).toHaveLength(0);
    });
});

describe("one person's login is theirs alone", () => {
    it("is neither seen, used nor forgotten by somebody else who opens the same computer", async () => {
        await computers.saveLogin(ALICE, login());
        const bobs = await computers.startSession(BOB, PC);
        expect(bobs).toMatchObject({ askSignIn: true, password: "", savedLogin: null });
        expect(JSON.stringify(bobs)).not.toContain("s3cret");
        expect(JSON.stringify(bobs)).not.toContain("alice.w");
        expect((await computers.listComputers(BOB)).computers[0]).toMatchObject({
            storedSignIn: false
        });
        await computers.forgetLogin(BOB, PC);
        expect(state.logins).toHaveLength(1);
        await computers.saveLogin(BOB, { ...login("bobs"), username: "bob" });
        expect(state.logins).toHaveLength(2);
        expect(await computers.startSession(ALICE, PC)).toMatchObject({
            username: "alice.w",
            password: "s3cret pass"
        });
        expect(await computers.startSession(BOB, PC)).toMatchObject({
            username: "bob",
            password: "bobs"
        });
    });
});

describe("what takes a saved login with it", () => {
    it("removing the computer deletes everybody's saved login for it", async () => {
        state.managers.add("alice");
        await computers.saveLogin(ALICE, login());
        await computers.saveLogin(BOB, { ...login(), username: "bob" });
        await computers.removeComputer(ALICE, PC);
        expect(state.logins).toHaveLength(0);
    });

    it("a share taken back deletes that person's login, and only theirs", async () => {
        await computers.saveLogin(ALICE, login());
        await computers.saveLogin(BOB, { ...login(), username: "bob" });
        state.grants.set("bob", new Set());
        await computers.listComputers(BOB);
        expect(state.logins.map((row) => row.userId)).toEqual(["alice"]);
        await expect(
            computers.saveLogin(BOB, { ...login(), username: "bob" })
        ).rejects.toMatchObject({ key: "errors.notFound" });
        state.grants.set("alice", new Set());
        await expect(computers.startSession(ALICE, PC)).rejects.toMatchObject({
            key: "errors.notFound"
        });
        expect(state.logins).toHaveLength(0);
    });

    it("the database cascades from the computer and from the account", () => {
        const sql = readFileSync(
            new URL(
                "../../../../packages/db/prisma/migrations/20290207000000_remote_desktops_saved_logins/migration.sql",
                import.meta.url
            ),
            "utf8"
        );
        expect(sql).toMatch(
            /FOREIGN KEY \("computerId"\) REFERENCES "RemoteComputer"\("id"\) ON DELETE CASCADE/
        );
        expect(sql).toMatch(/FOREIGN KEY \("userId"\) REFERENCES "User"\("id"\) ON DELETE CASCADE/);
        expect(sql).toMatch(/UNIQUE INDEX IF NOT EXISTS "RemoteSavedLogin_computerId_userId_key"/);
    });
});
