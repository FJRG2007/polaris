/**
 * Importing computers from Windows Remote Desktop files: only an administrator
 * of the app may, the server checks every item again with the single add's
 * schema whatever the browser read, a computer already here (or twice in one
 * import) is skipped, and the batch is bounded. An RDP computer with a saved
 * user name but no password asks for the password when connecting.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    manager: true,
    computers: new Map<string, Record<string, unknown>>(),
    audits: [] as Record<string, unknown>[],
    created: 0,
    failHost: null as string | null
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        workspaceScope: {
            currentShelf: vi.fn(async () => ({ orgId: null })),
            orgAccess: vi.fn(async () => null)
        },
        session: {
            requireUser: vi.fn(async () => ({ id: "u1", isAdmin: false })),
            requirePermission: vi.fn(async (permission: string) => {
                if (permission === "remote-desktops.manage" && !state.manager)
                    throw new Error("forbidden");
                return { id: "u1", isAdmin: false };
            }),
            sessionCan: vi.fn(
                async (_user: unknown, permission: string) =>
                    permission === "remote-desktops.use" || state.manager
            )
        },
        accessGrants: {
            orgResourceAccess: vi.fn(async () => ({ allowed: false, via: null, member: false })),
            outsideGrantedIds: vi.fn(async () => []),
            grantedSubjects: vi.fn(async () => new Map()),
            liveGrants: vi.fn(async () => []),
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
            openRemoteSecret: vi.fn(async () => null),
            mintDesktopTicket: vi.fn(async () => ({
                token: "ticket",
                path: "/api/deploy/ws/desktop/rdp",
                expiresAt: 0
            }))
        },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => null) }
    }
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        remoteComputer: {
            findMany: vi.fn(async ({ where }: { where?: { host?: { in: string[] } } } = {}) =>
                [...state.computers.values()]
                    .filter((row) => !where?.host || where.host.in.includes(row.host as string))
                    .map((row) => ({ ...row }))
            ),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
                const row = state.computers.get(where.id);
                return row ? { ...row } : null;
            }),
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                if (data.host === state.failHost) throw new Error("database is down");
                const id = `0190b9f6-0000-7000-8000-${String(++state.created).padStart(12, "0")}`;
                const row = {
                    id,
                    lastUsedAt: null,
                    encryptedSecret: null,
                    secretNonce: null,
                    secretKeyId: null,
                    ...data
                };
                state.computers.set(id, row);
                return { ...row };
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
                    return { ...row };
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
            create: vi.fn(async () => ({ id: "0190b9f6-0000-7000-8000-000000000501" }))
        }
    }
}));

const actions = await import("@polaris-app/remote-desktops/src/actions/computers");
const computers = await import("@polaris-app/remote-desktops/src/lib/computers");

const EXISTING = "0190b9f6-0000-7000-8000-0000000000a1";

function draft(host: string, patch: Record<string, unknown> = {}) {
    return {
        id: null,
        name: host,
        protocol: "rdp",
        host,
        port: 3389,
        domain: "",
        username: "jdoe",
        password: "",
        forgetPassword: false,
        serverId: null,
        description: "",
        ...patch
    };
}

beforeEach(() => {
    state.manager = true;
    state.audits = [];
    state.created = 0;
    state.failHost = null;
    state.computers = new Map([
        [
            EXISTING,
            {
                id: EXISTING,
                name: "Reception PC",
                protocol: "rdp",
                description: "",
                host: "192.168.1.20",
                port: 3389,
                domain: "",
                username: "JDoe",
                encryptedSecret: null,
                secretNonce: null,
                secretKeyId: null,
                serverId: null,
                lastUsedAt: null
            }
        ]
    ]);
});

describe("importing computers", () => {
    it("is for administrators of the app only", async () => {
        state.manager = false;
        await expect(
            actions.importComputersAction({ computers: [draft("10.0.0.5")] })
        ).rejects.toThrow("forbidden");
        await expect(actions.existingComputersAction({ computers: [] })).rejects.toThrow(
            "forbidden"
        );
        expect(state.computers.size).toBe(1);
    });

    it("adds the new ones through the single add, and skips one already here or twice in the batch", async () => {
        const answer = await actions.importComputersAction({
            computers: [
                draft("10.0.0.5"),
                draft("192.168.1.20"),
                draft("10.0.0.5"),
                draft("PC-7.Office.lan", { domain: "CORP" })
            ]
        });
        expect(answer.ok).toBe(true);
        if (!answer.ok) return;
        expect(answer.created.map((one) => one.name)).toEqual(["10.0.0.5", "PC-7.Office.lan"]);
        expect(answer.duplicates).toEqual([1, 2]);
        expect(answer.failures).toEqual([]);
        expect([...state.computers.values()].map((row) => row.host).sort()).toEqual([
            "10.0.0.5",
            "192.168.1.20",
            "pc-7.office.lan"
        ]);
        expect(
            state.audits.filter((event) => event.action === "remote-desktops.computer.create")
        ).toHaveLength(2);
    });

    it("checks every item itself and never edits an existing computer through an import", async () => {
        const answer = await actions.importComputersAction({
            computers: [
                draft("127.0.0.1"),
                draft("not a host!"),
                "nope",
                draft("10.0.0.9", { id: EXISTING, port: 3390 }),
                draft("10.0.0.8", { domain: "x".repeat(81) })
            ]
        });
        expect(answer.ok).toBe(true);
        if (!answer.ok) return;
        expect(answer.failures).toEqual([
            {
                index: 0,
                error: "That address is this Polaris itself. Use the computer's own address."
            },
            { index: 1, error: "Type a name or IP address, like 192.168.1.20." },
            { index: 2, error: "Check the highlighted fields." },
            { index: 4, error: "Check the highlighted fields." }
        ]);
        expect(answer.created).toHaveLength(1);
        expect(answer.created[0]!.id).not.toBe(EXISTING);
        expect(state.computers.get(EXISTING)!.host).toBe("192.168.1.20");
    });

    it("keeps going when one computer cannot be saved", async () => {
        state.failHost = "10.0.0.6";
        const answer = await actions.importComputersAction({
            computers: [draft("10.0.0.6"), draft("10.0.0.7")]
        });
        expect(answer.ok && answer.created.map((one) => one.name)).toEqual(["10.0.0.7"]);
        expect(answer.ok && answer.failures).toEqual([
            { index: 0, error: "Something went wrong. Try again." }
        ]);
    });

    it("refuses an empty or oversized batch", async () => {
        expect(await actions.importComputersAction({ computers: [] })).toEqual({
            ok: false,
            error: "Check the highlighted fields."
        });
        const many = Array.from({ length: 51 }, (_, index) => draft(`10.0.1.${index + 1}`));
        expect(await actions.importComputersAction({ computers: many })).toEqual({
            ok: false,
            error: "Check the highlighted fields."
        });
        expect(await actions.importComputersAction(null)).toEqual({
            ok: false,
            error: "Check the highlighted fields."
        });
        expect(state.computers.size).toBe(1);
    });

    it("tells the preview which computers are already here", async () => {
        const answer = await actions.existingComputersAction({
            computers: [
                { host: "192.168.1.20", port: 3389, username: "jdoe" },
                { host: "192.168.1.20", port: 3390, username: "jdoe" },
                { host: "10.0.0.5", port: 3389, username: "jdoe" }
            ]
        });
        expect(answer).toEqual({ ok: true, keys: ["192.168.1.20|3389|jdoe"] });
    });
});

describe("connecting to an imported computer", () => {
    it("asks for the password when only a user name is saved", async () => {
        state.manager = true;
        const card = (
            await computers.listComputers({ id: "u1", isAdmin: false } as Parameters<
                typeof computers.listComputers
            >[0])
        ).computers[0]!;
        expect(card.storedSignIn).toBe(false);
        const start = await computers.startSession(
            { id: "u1", isAdmin: false } as Parameters<typeof computers.startSession>[0],
            EXISTING
        );
        expect(start).toMatchObject({
            kind: "desktop",
            username: "JDoe",
            password: "",
            askSignIn: true
        });
    });
});
