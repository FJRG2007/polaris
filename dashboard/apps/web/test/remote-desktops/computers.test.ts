/**
 * Remote desktops: who sees and opens which computer, what a computer may be,
 * and what connecting hands out. A person with `remote-desktops.use` sees only
 * the computers shared with them and opens nothing else; an administrator of
 * the app sees and opens all of them. Connecting is logged and signs a ticket
 * for exactly that computer; the saved password is sealed at rest.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const PC_A = "0190b9f6-0000-7000-8000-0000000000a1";
const PC_B = "0190b9f6-0000-7000-8000-0000000000b2";
const SERVER = "0190b9f6-0000-7000-8000-0000000000e5";

const state = vi.hoisted(() => ({
    manager: false,
    granted: new Set<string>(),
    computers: new Map<string, Record<string, unknown>>(),
    sessions: [] as Record<string, unknown>[],
    tickets: [] as Record<string, unknown>[],
    audits: [] as Record<string, unknown>[],
    shelf: null as string | null,
    members: new Map<string, string[]>(),
    /** Computers shared with this person by name rather than through a team or role. */
    direct: new Set<string>()
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            requireUser: vi.fn(async () => ({ id: "u1", isAdmin: false })),
            requirePermission: vi.fn(async () => ({ id: "u1", isAdmin: false })),
            sessionCan: vi.fn(
                async (_user: unknown, permission: string) =>
                    permission === "remote-desktops.use" || state.manager
            )
        },
        accessGrants: {
            grantedSubjects: vi.fn(
                async () => new Map([...state.granted].map((id) => [id, "connect"]))
            ),
            liveGrants: vi.fn(async (_user: string, _subject: string, id: string) =>
                state.granted.has(id)
                    ? [{ id: "g", capability: "connect", actions: [], until: null }]
                    : []
            ),
            dropGrantsFor: vi.fn(async () => undefined),
            // The dashboard's one check (lib/access/org-resources.ts), as it answers.
            orgResourceAccess: vi.fn(
                async (
                    _user: unknown,
                    _subject: string,
                    id: string,
                    orgId: string | null,
                    _capability: string,
                    reaches: readonly string[]
                ) => {
                    const permissions = orgId ? state.members.get(orgId) : [];
                    const member = orgId === null || permissions !== undefined;
                    if (
                        orgId &&
                        permissions &&
                        reaches.some(
                            (key) => permissions.includes(key) || permissions.includes("*")
                        )
                    )
                        return { allowed: true, via: "role", member };
                    const held = state.granted.has(id) && (member || state.direct.has(id));
                    return { allowed: held, via: held ? "grant" : null, member };
                }
            ),
            outsideGrantedIds: vi.fn(
                async (_user: string, _subject: string, ids: readonly string[]) =>
                    ids.filter((id) => {
                        const orgId = state.computers.get(id)?.orgId as string | null | undefined;
                        return (
                            state.direct.has(id) &&
                            Boolean(orgId) &&
                            !state.members.has(orgId as string)
                        );
                    })
            )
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
            mintDesktopTicket: vi.fn(async (claims: Record<string, unknown>) => {
                state.tickets.push(claims);
                return {
                    token: "ticket",
                    path: `/api/deploy/ws/desktop/${claims.proto}`,
                    expiresAt: 0
                };
            })
        },
        workspaceScope: {
            currentShelf: vi.fn(async () => ({ orgId: state.shelf })),
            orgAccess: vi.fn(async (_user: unknown, orgId: string) =>
                state.members.has(orgId) ? { permissions: state.members.get(orgId) } : null
            )
        },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => null) }
    }
}));

vi.mock("@polaris/db", () => {
    const pick = (row: Record<string, unknown>) => ({ ...row });
    return {
        prisma: {
            remoteComputer: {
                findMany: vi.fn(
                    async ({
                        where
                    }: {
                        where?: {
                            id?: { in: string[] };
                            orgId?: string | null;
                            AND?: Record<string, unknown>[];
                        };
                    } = {}) =>
                        [...state.computers.values()]
                            .filter((row) => !where?.id || where.id.in.includes(row.id as string))
                            .filter((row) => {
                                // The shelf is the one filter these tests read: every other clause passes.
                                const orgs = [where ?? {}, ...(where?.AND ?? [])].filter(
                                    (clause) => "orgId" in clause
                                );
                                return orgs.every((clause) => (row.orgId ?? null) === clause.orgId);
                            })
                            .map(pick)
                ),
                findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
                    const row = state.computers.get(where.id);
                    return row ? pick(row) : null;
                }),
                create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                    const row = { id: PC_B, lastUsedAt: null, encryptedSecret: null, ...data };
                    state.computers.set(PC_B, row);
                    return pick(row);
                }),
                update: vi.fn(
                    async ({
                        where,
                        data
                    }: {
                        where: { id: string };
                        data: Record<string, unknown>;
                    }) => {
                        const row = { ...state.computers.get(where.id)!, ...data };
                        state.computers.set(where.id, row);
                        return pick(row);
                    }
                )
            },
            // Nobody here has a way of their own to a computer: every one is Direct.
            remoteComputerRoute: {
                findMany: vi.fn(async () => []),
                findUnique: vi.fn(async () => null)
            },
            // Nobody here has a login of their own saved (saved-logins.test.ts covers those).
            remoteSavedLogin: {
                findMany: vi.fn(async () => []),
                findUnique: vi.fn(async () => null),
                deleteMany: vi.fn(async () => ({ count: 0 }))
            },
            remoteDesktopSession: {
                create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                    const row = {
                        id: `0190b9f6-0000-7000-8000-00000000050${state.sessions.length}`,
                        ...data
                    };
                    state.sessions.push(row);
                    return { id: row.id };
                })
            }
        }
    };
});

const computers = await import("@polaris-app/remote-desktops/src/lib/computers");
const model = await import("@polaris-app/remote-desktops/src/model/computers");

const USER = { id: "u1", isAdmin: false } as Parameters<typeof computers.listComputers>[0];

function seed() {
    state.computers.set(PC_A, {
        id: PC_A,
        name: "Reception PC",
        protocol: "rdp",
        description: "",
        host: "192.168.1.20",
        port: 3389,
        domain: "OFFICE",
        username: "reception",
        encryptedSecret: Buffer.from("sealed:hunter2"),
        secretNonce: Buffer.from("n"),
        secretKeyId: "k1",
        serverId: null,
        lastUsedAt: null
    });
    state.computers.set(PC_B, {
        id: PC_B,
        name: "Design Mac",
        protocol: "vnc",
        description: "",
        host: "mac.office.lan",
        port: 5900,
        domain: "",
        username: "",
        encryptedSecret: null,
        secretNonce: null,
        secretKeyId: null,
        serverId: null,
        lastUsedAt: null
    });
}

beforeEach(() => {
    state.manager = false;
    state.granted = new Set();
    state.computers = new Map();
    state.sessions = [];
    state.tickets = [];
    state.audits = [];
    state.shelf = null;
    state.members = new Map();
    state.direct = new Set();
    seed();
});

describe("my computers", () => {
    it("lists only what is shared with a person, and everything for an administrator", async () => {
        expect((await computers.listComputers(USER)).computers).toEqual([]);
        state.granted.add(PC_A);
        const mine = await computers.listComputers(USER);
        expect(mine.manager).toBe(false);
        expect(mine.computers.map((one) => one.id)).toEqual([PC_A]);
        expect(mine.computers[0]).not.toHaveProperty("host");
        state.manager = true;
        expect((await computers.listComputers(USER)).computers.map((one) => one.id).sort()).toEqual(
            [PC_A, PC_B].sort()
        );
    });

    it("tells a computer with no saved sign-in apart", async () => {
        state.manager = true;
        const cards = (await computers.listComputers(USER)).computers;
        expect(cards.find((one) => one.id === PC_A)?.storedSignIn).toBe(true);
        expect(cards.find((one) => one.id === PC_B)?.storedSignIn).toBe(false);
    });
});

describe("connecting", () => {
    it("refuses a computer that was not shared, without saying it exists", async () => {
        await expect(computers.startSession(USER, PC_A)).rejects.toMatchObject({
            key: "errors.notFound"
        });
        expect(state.sessions).toHaveLength(0);
        expect(state.tickets).toHaveLength(0);
    });

    it("logs the session and signs a ticket for exactly that computer", async () => {
        state.granted.add(PC_A);
        const start = await computers.startSession(USER, PC_A);
        expect(start).toMatchObject({
            kind: "desktop",
            protocol: "rdp",
            path: "/api/deploy/ws/desktop/rdp",
            token: "ticket",
            username: "reception",
            password: "hunter2",
            domain: "OFFICE",
            askSignIn: false
        });
        expect(state.sessions[0]).toMatchObject({
            computerId: PC_A,
            computerName: "Reception PC",
            userId: "u1",
            protocol: "rdp"
        });
        expect(state.tickets[0]).toEqual({
            sid: state.sessions[0]!.id,
            uid: "u1",
            cid: PC_A,
            proto: "rdp",
            host: "192.168.1.20",
            port: 3389
        });
        expect(
            state.audits.some(
                (event) => event.action === "remote-desktops.connect" && event.targetId === PC_A
            )
        ).toBe(true);
    });

    it("asks a person for their own sign-in when none is saved", async () => {
        state.granted.add(PC_B);
        expect(await computers.startSession(USER, PC_B)).toMatchObject({
            kind: "desktop",
            protocol: "vnc",
            askSignIn: true,
            password: ""
        });
    });

    it("opens a Polaris server's terminal for an SSH computer", async () => {
        state.manager = true;
        state.computers.set(PC_B, {
            ...state.computers.get(PC_B)!,
            protocol: "ssh",
            host: "",
            port: 0,
            serverId: SERVER
        });
        expect(await computers.startSession(USER, PC_B)).toEqual({
            kind: "terminal",
            name: "Design Mac",
            href: `/apps/servers/${SERVER}`
        });
        expect(state.tickets).toHaveLength(0);
    });
});

describe("saving a computer", () => {
    it("seals a new password, keeps the saved one when left empty, and forgets it when asked", async () => {
        state.manager = true;
        const base = model.normalizeComputer({
            id: PC_A,
            name: "Reception PC",
            protocol: "rdp",
            host: "192.168.1.20",
            port: "",
            domain: "OFFICE",
            username: "reception",
            password: "",
            forgetPassword: false,
            serverId: null,
            description: ""
        });
        await computers.saveComputer(USER, model.computerSchema.parse(base));
        expect(Buffer.from(state.computers.get(PC_A)!.encryptedSecret as Buffer).toString()).toBe(
            "sealed:hunter2"
        );
        await computers.saveComputer(
            USER,
            model.computerSchema.parse({ ...base, password: "n3w pass" })
        );
        expect(Buffer.from(state.computers.get(PC_A)!.encryptedSecret as Buffer).toString()).toBe(
            "sealed:n3w pass"
        );
        await computers.saveComputer(
            USER,
            model.computerSchema.parse({ ...base, forgetPassword: true })
        );
        expect(state.computers.get(PC_A)!.encryptedSecret).toBeNull();
    });
});

describe("workspaces", () => {
    const ORG = "0190b9f6-0000-7000-8000-0000000000f1";

    it("lists the open shelf's computers only, with the ones added before shelves in personal", async () => {
        state.manager = true;
        state.computers.set(PC_B, { ...state.computers.get(PC_B)!, orgId: ORG });
        expect((await computers.listComputers(USER)).computers.map((one) => one.id)).toEqual([
            PC_A
        ]);
        state.shelf = ORG;
        state.members.set(ORG, ["remote-desktops.manage"]);
        expect((await computers.listComputers(USER)).computers.map((one) => one.id)).toEqual([
            PC_B
        ]);
    });

    it("manages an organization's computers only with its role", async () => {
        state.manager = true;
        state.shelf = ORG;
        state.members.set(ORG, []);
        expect((await computers.listComputers(USER)).manager).toBe(false);
        state.members.set(ORG, ["remote-desktops.manage"]);
        expect((await computers.listComputers(USER)).manager).toBe(true);
    });

    it("stamps a new computer with the shelf it was added on", async () => {
        state.manager = true;
        state.computers.delete(PC_B);
        state.shelf = ORG;
        state.members.set(ORG, ["remote-desktops.manage"]);
        const input = model.normalizeComputer({
            id: null,
            name: "Studio",
            protocol: "vnc",
            host: "10.0.0.9",
            port: "",
            domain: "",
            username: "",
            password: "",
            forgetPassword: false,
            serverId: null,
            description: ""
        });
        await computers.saveComputer(USER, model.computerSchema.parse(input));
        expect(state.computers.get(PC_B)!.orgId).toBe(ORG);
    });

    it("stamps an import with the shelf too", async () => {
        state.manager = true;
        state.computers.delete(PC_B);
        state.shelf = ORG;
        state.members.set(ORG, ["remote-desktops.manage"]);
        const input = model.normalizeComputer({
            id: null,
            name: "Imported",
            protocol: "rdp",
            host: "10.0.0.10",
            port: "",
            domain: "",
            username: "",
            password: "",
            forgetPassword: false,
            serverId: null,
            description: ""
        });
        const result = await computers.importComputers(USER, [model.computerSchema.parse(input)]);
        expect(result.created).toHaveLength(1);
        expect(state.computers.get(PC_B)!.orgId).toBe(ORG);
    });

    it("refuses an organization's computer to somebody no longer in it through a team or role share", async () => {
        state.computers.set(PC_A, { ...state.computers.get(PC_A)!, orgId: ORG });
        state.granted.add(PC_A);
        expect(await computers.mayConnect(USER, PC_A)).toBe(false);
        await expect(computers.startSession(USER, PC_A)).rejects.toMatchObject({
            key: "errors.notFound"
        });
        expect(state.tickets).toHaveLength(0);
        state.members.set(ORG, []);
        expect(await computers.mayConnect(USER, PC_A)).toBe(true);
    });

    it("opens one computer for an outside collaborator it was given to by name, and lists it on their own shelf", async () => {
        state.computers.set(PC_A, { ...state.computers.get(PC_A)!, orgId: ORG });
        state.granted.add(PC_A);
        state.direct.add(PC_A);
        expect(await computers.mayConnect(USER, PC_A)).toBe(true);
        expect(await computers.mayConnect(USER, PC_B)).toBe(false);
        const listed = await computers.listComputers(USER);
        expect(listed.computers.map((one) => one.id)).toEqual([PC_A]);
        expect(listed.computers[0]?.connectable).toBe(true);
        await computers.startSession(USER, PC_A);
        expect(state.tickets).toHaveLength(1);
    });

    it("lists every organization computer to a role that sees them, and opens them only with connect", async () => {
        state.computers.set(PC_A, { ...state.computers.get(PC_A)!, orgId: ORG });
        state.computers.set(PC_B, { ...state.computers.get(PC_B)!, orgId: ORG });
        state.shelf = ORG;
        // A guest of the organization: only what was shared with them.
        state.members.set(ORG, []);
        expect((await computers.listComputers(USER)).computers).toEqual([]);
        state.members.set(ORG, ["remote-desktops.view"]);
        const seen = await computers.listComputers(USER);
        expect(seen.manager).toBe(false);
        expect(seen.computers.map((one) => [one.id, one.connectable]).sort()).toEqual(
            [
                [PC_A, false],
                [PC_B, false]
            ].sort()
        );
        expect(seen.computers[0]).not.toHaveProperty("address");
        expect(await computers.mayConnect(USER, PC_A)).toBe(false);
        state.members.set(ORG, ["remote-desktops.connect"]);
        expect(
            (await computers.listComputers(USER)).computers.every((one) => one.connectable)
        ).toBe(true);
        expect(await computers.mayConnect(USER, PC_A)).toBe(true);
    });

    it("refuses a shelf the caller no longer belongs to", async () => {
        state.shelf = ORG;
        await expect(computers.listComputers(USER)).rejects.toMatchObject({
            key: "errors.notMember"
        });
    });
});

describe("what a computer may be", () => {
    const draft = (patch: Partial<Parameters<typeof model.normalizeComputer>[0]>) =>
        model.computerProblems({
            name: "PC",
            protocol: "rdp",
            host: "192.168.1.20",
            port: "",
            domain: "",
            username: "",
            password: "",
            forgetPassword: false,
            serverId: null,
            description: "",
            ...patch
        });

    it("takes an office address, a name, a pasted URL and the default port", () => {
        expect(draft({})).toEqual({});
        expect(draft({ host: "  Reception.Office.LAN " })).toEqual({});
        expect(draft({ host: "rdp://10.0.0.5/" })).toEqual({});
        expect(
            model.normalizeComputer({
                ...model.normalizeComputer({
                    name: " a ",
                    protocol: "vnc",
                    host: "x",
                    port: "",
                    domain: "d",
                    username: "",
                    password: " p ",
                    forgetPassword: false,
                    serverId: null,
                    description: ""
                })
            })
        ).toMatchObject({
            name: "a",
            port: 5900,
            domain: "",
            password: " p "
        });
    });

    it("refuses this Polaris itself, metadata addresses, a bad port and an empty name", () => {
        for (const host of ["localhost", "127.0.0.1", "169.254.169.254", "::1", "0.0.0.0"])
            expect(draft({ host }).host).toBe("hostLocal");
        expect(draft({ host: "" }).host).toBe("hostRequired");
        expect(draft({ host: "not a host!" }).host).toBe("hostInvalid");
        expect(draft({ port: "70000" }).port).toBe("portInvalid");
        expect(draft({ name: "   " }).name).toBe("nameRequired");
        expect(draft({ protocol: "ssh", serverId: null }).serverId).toBe("serverRequired");
        expect(draft({ protocol: "ssh", serverId: SERVER, host: "" })).toEqual({});
    });
});
