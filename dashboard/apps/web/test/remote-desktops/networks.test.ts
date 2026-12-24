/**
 * Remote desktops: network paths. A person keeps their own paths, an
 * organization's settings managers keep its paths for its members, and only an
 * instance administrator keeps everyone's; a computer's own path is never one
 * person's. The rule the screens draw from is the rule the server enforces.
 * A path's sign-in is sealed on the way in and never comes back out: not in a
 * list, not in a save's answer, not in what connecting hands the browser.
 * A Tailscale or Headscale path starts its connector when it is saved, only
 * where this Polaris can run one, and its login link goes only to whoever
 * manages it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const ORG = "0190b9f6-0000-7000-8000-00000000a001";
const OTHER_ORG = "0190b9f6-0000-7000-8000-00000000a002";
const PC = "0190b9f6-0000-7000-8000-0000000000a1";

const state = vi.hoisted(() => ({
    orgs: [] as { id: string; name: string; manages: boolean }[],
    paths: new Map<string, Record<string, unknown>>(),
    routes: new Map<string, Record<string, unknown>>(),
    tested: [] as Record<string, unknown>[],
    testAnswer: { reason: "reachable", hostKey: "AAAApinnedkey" } as {
        reason: string;
        hostKey?: string;
    } | null,
    sessions: [] as Record<string, unknown>[],
    tickets: [] as Record<string, unknown>[],
    created: 0,
    tailnet: "ready" as "ready" | "limited" | "update",
    started: [] as Record<string, unknown>[],
    removed: [] as string[],
    connector: {
        state: "needs-login",
        loginUrl: "https://login.tailscale.com/a/fixture",
        host: null,
        tailnet: null,
        peers: 0
    } as Record<string, unknown>
}));

vi.mock("@polaris/app-host", () => ({
    host: {
        workspaceScope: {
            currentShelf: vi.fn(async () => ({ orgId: null })),
            orgAccess: vi.fn(async () => null)
        },
        session: {
            requireUser: vi.fn(async () => ({ id: "u1", isAdmin: false })),
            requirePermission: vi.fn(async () => ({ id: "u1", isAdmin: false })),
            sessionCan: vi.fn(async () => true)
        },
        accessGrants: {
            orgResourceAccess: vi.fn(async () => ({ allowed: false, via: null, member: false })),
            outsideGrantedIds: vi.fn(async () => []),
            liveGrants: vi.fn(async () => []),
            grantedSubjects: vi.fn(async () => new Map()),
            dropGrantsFor: vi.fn()
        },
        auditService: { recordAudit: vi.fn(async () => undefined) },
        remoteDesktopsHost: {
            networkOrgs: vi.fn(async () => state.orgs),
            testSshPath: vi.fn(async (input: Record<string, unknown>) => {
                state.tested.push(input);
                return state.testAnswer;
            }),
            sealPathSecret: vi.fn(async (secret: Record<string, unknown>) => ({
                encryptedSecret: Buffer.from(`sealed:${JSON.stringify(secret)}`),
                secretNonce: Buffer.from("n"),
                secretKeyId: "k1"
            })),
            openRemoteSecret: vi.fn(async () => "computer-password"),
            tailnetSupport: vi.fn(async () => state.tailnet),
            sealTailnetKey: vi.fn(async (authKey: string) => ({
                encryptedSecret: Buffer.from(`sealed:${authKey}`),
                secretNonce: Buffer.from("n"),
                secretKeyId: "k1"
            })),
            startTailnetPath: vi.fn(async (path: Record<string, unknown>) => {
                state.started.push(path);
                return true;
            }),
            removeTailnetPath: vi.fn(async (id: string) => {
                state.removed.push(id);
            }),
            tailnetPathStatus: vi.fn(async (_path: unknown, manager: boolean) =>
                manager ? state.connector : { ...state.connector, loginUrl: null }
            ),
            mintDesktopTicket: vi.fn(async (claims: Record<string, unknown>) => {
                state.tickets.push(claims);
                return { token: "ticket", path: "/api/deploy/ws/desktop/rdp", expiresAt: 0 };
            })
        },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => null) }
    }
}));

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
    if (Array.isArray(where.OR))
        return (where.OR as Record<string, unknown>[]).some((one) => matches(row, one));
    return Object.entries(where).every(([key, value]) =>
        value && typeof value === "object" && "in" in (value as object)
            ? (value as { in: unknown[] }).in.includes(row[key])
            : row[key] === value
    );
}

vi.mock("@polaris/db", () => ({
    prisma: {
        remoteNetworkPath: {
            findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
                [...state.paths.values()].filter((row) => matches(row, where))
            ),
            findUnique: vi.fn(
                async ({ where }: { where: { id: string } }) => state.paths.get(where.id) ?? null
            ),
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                const id = `0190b9f6-0000-7000-8000-${String(++state.created).padStart(12, "0")}`;
                const row = {
                    id,
                    encryptedSecret: null,
                    secretNonce: null,
                    secretKeyId: null,
                    ...data
                };
                state.paths.set(id, row);
                return row;
            }),
            update: vi.fn(
                async ({
                    where,
                    data
                }: {
                    where: { id: string };
                    data: Record<string, unknown>;
                }) => {
                    const row = { ...state.paths.get(where.id)!, ...data };
                    state.paths.set(where.id, row);
                    return row;
                }
            ),
            delete: vi.fn(async ({ where }: { where: { id: string } }) =>
                state.paths.delete(where.id)
            )
        },
        remoteComputerRoute: {
            findUnique: vi.fn(
                async ({
                    where
                }: {
                    where: { userId_computerId: { userId: string; computerId: string } };
                }) => {
                    const route = state.routes.get(
                        `${where.userId_computerId.userId}:${where.userId_computerId.computerId}`
                    );
                    return route
                        ? { pathId: route.pathId, path: state.paths.get(route.pathId as string) }
                        : null;
                }
            ),
            findMany: vi.fn(async () => []),
            upsert: vi.fn(async ({ create }: { create: Record<string, unknown> }) =>
                state.routes.set(`${create.userId}:${create.computerId}`, create)
            ),
            deleteMany: vi.fn(async () => ({ count: 0 })),
            updateMany: vi.fn(async () => ({ count: 0 }))
        },
        remoteComputer: {
            findUnique: vi.fn(async () => ({
                id: PC,
                name: "Office PC",
                protocol: "rdp",
                description: "",
                host: "100.101.1.2",
                port: 3389,
                domain: "",
                username: "ana",
                encryptedSecret: Buffer.from("sealed"),
                secretNonce: Buffer.from("n"),
                secretKeyId: "k1",
                serverId: null,
                lastUsedAt: null,
                pathId: null,
                reachState: null,
                reachCheckedAt: null,
                path: null
            })),
            update: vi.fn(async () => ({ id: PC })),
            updateMany: vi.fn(async () => ({ count: 0 }))
        },
        remoteDesktopSession: {
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                state.sessions.push(data);
                return { id: "0190b9f6-0000-7000-8000-000000000501" };
            })
        }
    }
}));

const networks = await import("@polaris-app/remote-desktops/src/lib/networks");
const computers = await import("@polaris-app/remote-desktops/src/lib/computers");
const model = await import("@polaris-app/remote-desktops/src/model/networks");

type User = Parameters<typeof networks.listPaths>[0];
const ANA = { id: "u1", isAdmin: false } as User;
const ADMIN = { id: "u9", isAdmin: true } as User;

const KEY =
    "-----BEGIN OPENSSH PRIVATE KEY-----\nfixturekeymaterial\n-----END OPENSSH PRIVATE KEY-----";

function draft(overrides: Partial<Parameters<typeof model.normalizePath>[0]> = {}) {
    return model.normalizePath({
        id: null,
        name: "Office jump",
        scope: "personal",
        orgId: null,
        kind: "ssh",
        host: "bastion.example.test",
        port: "",
        username: "jump",
        authMethod: "password",
        password: "fixture-password",
        privateKey: "",
        passphrase: "",
        loginServer: "",
        authKey: "",
        ...overrides
    });
}

function input(overrides: Parameters<typeof draft>[0] = {}) {
    return model.pathSchema.parse(draft(overrides));
}

beforeEach(() => {
    state.orgs = [
        { id: ORG, name: "Acme", manages: false },
        { id: OTHER_ORG, name: "Globex", manages: true }
    ];
    state.paths.clear();
    state.routes.clear();
    state.tested = [];
    state.testAnswer = { reason: "reachable", hostKey: "AAAApinnedkey" };
    state.sessions = [];
    state.tickets = [];
    state.tailnet = "ready";
    state.started = [];
    state.removed = [];
});

describe("who may keep and travel a path", () => {
    const actor = {
        userId: "u1",
        isAdmin: false,
        memberOrgs: new Set([ORG, OTHER_ORG]),
        managedOrgs: new Set([OTHER_ORG])
    };

    it("keeps personal paths to their owner, organization paths to its settings managers, everyone's to administrators", () => {
        expect(model.canManagePath(actor, { scope: "personal", ownerId: "u1", orgId: null })).toBe(
            true
        );
        expect(model.canManagePath(actor, { scope: "personal", ownerId: "u2", orgId: null })).toBe(
            false
        );
        expect(
            model.canManagePath(actor, { scope: "organization", ownerId: null, orgId: OTHER_ORG })
        ).toBe(true);
        expect(
            model.canManagePath(actor, { scope: "organization", ownerId: null, orgId: ORG })
        ).toBe(false);
        expect(model.canManagePath(actor, { scope: "instance", ownerId: null, orgId: null })).toBe(
            false
        );
        expect(
            model.canManagePath(
                { ...actor, isAdmin: true },
                { scope: "instance", ownerId: null, orgId: null }
            )
        ).toBe(true);
    });

    it("lets members travel their organization's paths and everyone travel the instance's, nobody another person's", () => {
        expect(model.canUsePath(actor, { scope: "organization", ownerId: null, orgId: ORG })).toBe(
            true
        );
        expect(
            model.canUsePath(
                { ...actor, memberOrgs: new Set() },
                { scope: "organization", ownerId: null, orgId: ORG }
            )
        ).toBe(false);
        expect(model.canUsePath(actor, { scope: "instance", ownerId: null, orgId: null })).toBe(
            true
        );
        expect(model.canUsePath(actor, { scope: "personal", ownerId: "u2", orgId: null })).toBe(
            false
        );
        expect(model.sharedPath({ scope: "personal" })).toBe(false);
        expect(model.creatableScopes(actor)).toEqual(["personal", "organization"]);
        expect(model.creatableScopes({ ...actor, managedOrgs: new Set(), isAdmin: true })).toEqual([
            "personal",
            "instance"
        ]);
    });

    it("checks a path the same way on both sides, and only SSH jump hosts and tailnets can be created", () => {
        expect(model.pathProblems(draft())).toEqual({});
        expect(model.pathProblems(draft({ host: "localhost" })).host).toBe("hostLocal");
        expect(model.pathProblems(draft({ username: "two words" })).username).toBe(
            "usernameInvalid"
        );
        expect(model.pathProblems(draft({ password: "" })).password).toBe("passwordRequired");
        expect(
            model.pathProblems(draft({ authMethod: "key", privateKey: "not a key" })).privateKey
        ).toBe("keyInvalid");
        expect(model.pathProblems(draft({ authMethod: "key", privateKey: KEY }))).toEqual({});
        expect(model.pathProblems(draft({ scope: "organization" })).orgId).toBe("orgRequired");
        expect(
            model.pathProblems(draft({ kind: "tailscale", host: "", username: "", password: "" }))
        ).toEqual({});
        expect(
            model.normalizePath(
                draft({ kind: "tailscale", loginServer: "headscale.example.test/" })
            ).loginServer
        ).toBe("https://headscale.example.test");
        expect(
            model.pathProblems(
                draft({ kind: "tailscale", loginServer: "http://headscale.example.test" })
            ).loginServer
        ).toBe("loginServerInvalid");
        expect(model.pathProblems(draft({ kind: "tailscale", authKey: "two words" })).authKey).toBe(
            "authKeyInvalid"
        );
        for (const kind of ["wireguard", "polaris-vpn"] as const) {
            expect(model.PATH_KIND_AVAILABLE[kind]).toBe(false);
            expect(model.pathProblems(draft({ kind })).kind).toBe("kindUnavailable");
        }
    });
});

describe("saving a path", () => {
    it("tries the sign-in through the gateway first, pins the key and seals the secret", async () => {
        const view = await networks.savePath(ANA, input());
        expect(state.tested[0]).toMatchObject({
            host: "bastion.example.test",
            port: 22,
            username: "jump",
            password: "fixture-password"
        });
        const row = state.paths.get(view.id)!;
        expect(row).toMatchObject({ scope: "personal", ownerId: "u1", orgId: null, kind: "ssh" });
        expect((row.config as { hostKeys: string[] }).hostKeys).toEqual(["AAAApinnedkey"]);
        expect(Buffer.from(row.encryptedSecret as Buffer).toString()).toContain("sealed:");
        expect(JSON.stringify(row.config)).not.toContain("fixture-password");
    });

    it("refuses a path that does not sign in, in words, and saves nothing", async () => {
        state.testAnswer = { reason: "jumpLogin" };
        await expect(networks.savePath(ANA, input())).rejects.toMatchObject({
            key: "reach.jumpLogin"
        });
        state.testAnswer = null;
        await expect(networks.savePath(ANA, input())).rejects.toMatchObject({
            key: "errors.gatewayDown"
        });
        expect(state.paths.size).toBe(0);
    });

    it("refuses an organization this person does not manage, and everyone's to a non-administrator", async () => {
        await expect(
            networks.savePath(ANA, input({ scope: "organization", orgId: ORG }))
        ).rejects.toMatchObject({ key: "errors.pathForbidden" });
        await expect(networks.savePath(ANA, input({ scope: "instance" }))).rejects.toMatchObject({
            key: "errors.pathForbidden"
        });
        const org = await networks.savePath(
            ANA,
            input({ scope: "organization", orgId: OTHER_ORG })
        );
        expect(state.paths.get(org.id)).toMatchObject({
            scope: "organization",
            orgId: OTHER_ORG,
            ownerId: null
        });
        state.orgs = [];
        expect((await networks.savePath(ADMIN, input({ scope: "instance" }))).scope).toBe(
            "instance"
        );
    });

    it("needs the secret again before it signs in somewhere new, and keeps it for a rename", async () => {
        const view = await networks.savePath(ANA, input());
        await expect(
            networks.savePath(ANA, input({ id: view.id, host: "other.example.test", password: "" }))
        ).rejects.toMatchObject({
            key: "errors.secretAgain"
        });
        state.tested = [];
        await networks.savePath(ANA, input({ id: view.id, name: "Renamed", password: "" }));
        expect(state.tested).toHaveLength(0);
        expect(state.paths.get(view.id)).toMatchObject({ name: "Renamed" });
    });

    it("never lets another person change or remove somebody's own path", async () => {
        const view = await networks.savePath(ANA, input());
        const bob = { id: "u2", isAdmin: true } as User;
        await expect(networks.savePath(bob, input({ id: view.id }))).rejects.toMatchObject({
            key: "errors.pathNotFound"
        });
        await expect(networks.removePath(bob, view.id)).rejects.toMatchObject({
            key: "errors.pathNotFound"
        });
    });
});

describe("a path's sign-in never reaches the browser", () => {
    it("is left out of the list and of a save's answer", async () => {
        await networks.savePath(ANA, input());
        await networks.savePath(
            ANA,
            input({
                name: "Key jump",
                authMethod: "key",
                privateKey: KEY,
                passphrase: "fixture-passphrase"
            })
        );
        const saved = JSON.stringify(await networks.listPaths(ANA));
        for (const secret of [
            "fixture-password",
            "fixturekeymaterial",
            "fixture-passphrase",
            "sealed:",
            "encryptedSecret",
            "hostKeys"
        ]) {
            expect(saved).not.toContain(secret);
        }
        expect(saved).toContain('"hasSecret":true');
    });

    it("is not in what connecting hands the browser: the ticket names the path's id only", async () => {
        const view = await networks.savePath(ANA, input());
        await networks.setRoute(ANA, PC, view.id);
        const start = await computers.startSession(ANA, PC);
        const handed = JSON.stringify(start) + JSON.stringify(state.tickets);
        expect(handed).not.toContain("fixture-password");
        expect(handed).not.toContain("bastion.example.test");
        expect(state.tickets[0]).toMatchObject({ via: view.id, host: "100.101.1.2", port: 3389 });
        expect(state.sessions[0]).toMatchObject({ pathId: view.id, pathName: "Office jump" });
    });
});

describe("a person's own way to a computer", () => {
    it("can only be a path they may travel", async () => {
        const mine = await networks.savePath(ANA, input());
        const bob = { id: "u2", isAdmin: false } as User;
        await expect(networks.setRoute(bob, PC, mine.id)).rejects.toMatchObject({
            key: "errors.pathNotFound"
        });
    });

    it("refuses to dial through an organization's path for somebody not on it, in words", async () => {
        const org = await networks.savePath(
            ANA,
            input({ scope: "organization", orgId: OTHER_ORG })
        );
        state.orgs = [];
        await expect(networks.travelFor(ANA, { id: PC, pathId: org.id })).rejects.toMatchObject({
            key: "errors.pathNotYours"
        });
    });

    it("keeps one person's path from being a computer's own", async () => {
        const mine = await networks.savePath(ANA, input());
        await expect(networks.assertComputerPath(ANA, mine.id)).rejects.toMatchObject({
            key: "errors.pathPersonal"
        });
        const org = await networks.savePath(
            ANA,
            input({ scope: "organization", orgId: OTHER_ORG })
        );
        await expect(networks.assertComputerPath(ANA, org.id)).resolves.toBeUndefined();
    });
});

describe("a tailnet path", () => {
    const TS_KEY = "tskey-auth-fixture0000000000";

    it("seals its auth key, starts its connector and never hands the key back", async () => {
        const view = await networks.savePath(ANA, input({ kind: "tailscale", authKey: TS_KEY }));
        const row = state.paths.get(view.id)!;
        expect(row).toMatchObject({ kind: "tailscale", config: { loginServer: null } });
        expect(state.started).toHaveLength(1);
        expect(state.started[0]).toMatchObject({ id: view.id, kind: "tailscale" });
        const listed = JSON.stringify(await networks.listPaths(ANA));
        expect(listed).not.toContain(TS_KEY);
        expect(JSON.stringify(view)).not.toContain(TS_KEY);
        expect(listed).toContain('"tailnet":"ready"');
    });

    it("is refused, and nothing saved, where this Polaris cannot run a connector", async () => {
        state.tailnet = "limited";
        await expect(networks.savePath(ANA, input({ kind: "tailscale" }))).rejects.toMatchObject({
            key: "errors.tailnetLimited"
        });
        state.tailnet = "update";
        await expect(networks.savePath(ANA, input({ kind: "tailscale" }))).rejects.toMatchObject({
            key: "errors.tailnetUpdate"
        });
        expect(state.paths.size).toBe(0);
        expect(state.started).toHaveLength(0);
    });

    it("drops its saved key and signs out when it moves to another control server", async () => {
        const view = await networks.savePath(ANA, input({ kind: "tailscale", authKey: TS_KEY }));
        await networks.savePath(
            ANA,
            input({ id: view.id, kind: "tailscale", loginServer: "https://headscale.example.test" })
        );
        expect(state.paths.get(view.id)).toMatchObject({
            encryptedSecret: null,
            config: { loginServer: "https://headscale.example.test" }
        });
        expect(state.removed).toEqual([view.id]);
    });

    it("cannot change kind once saved", async () => {
        const view = await networks.savePath(ANA, input({ kind: "tailscale" }));
        await expect(networks.savePath(ANA, input({ id: view.id }))).rejects.toMatchObject({
            key: "errors.kindChange"
        });
    });

    it("shows its login link only to whoever manages it, and signs out when removed", async () => {
        const view = await networks.savePath(
            ANA,
            input({ kind: "tailscale", scope: "organization", orgId: OTHER_ORG })
        );
        expect((await networks.pathStatus(ANA, view.id)).loginUrl).toBe(
            "https://login.tailscale.com/a/fixture"
        );
        state.orgs = [{ id: OTHER_ORG, name: "Globex", manages: false }];
        expect(await networks.pathStatus(ANA, view.id)).toMatchObject({
            state: "needs-login",
            loginUrl: null
        });
        await expect(networks.startPath(ANA, view.id)).rejects.toMatchObject({
            key: "errors.pathNotFound"
        });
        state.orgs = [{ id: OTHER_ORG, name: "Globex", manages: true }];
        await networks.removePath(ANA, view.id);
        expect(state.removed).toEqual([view.id]);
        expect(state.paths.has(view.id)).toBe(false);
    });

    it("opens a session through a connector whose status could not be read whole", async () => {
        const view = await networks.savePath(ANA, input({ kind: "tailscale" }));
        await networks.setRoute(ANA, PC, view.id);
        const before = state.connector;
        state.connector = { ...before, state: "starting", loginUrl: null };
        try {
            await expect(computers.startSession(ANA, PC)).resolves.toBeTruthy();
        } finally {
            state.connector = before;
        }
    });

    it("refuses a session while its connector is not signed in, in words", async () => {
        const view = await networks.savePath(ANA, input({ kind: "tailscale" }));
        await networks.setRoute(ANA, PC, view.id);
        await expect(computers.startSession(ANA, PC)).rejects.toMatchObject({
            key: "reach.connectorDown"
        });
        expect(state.sessions).toHaveLength(0);
    });
});
