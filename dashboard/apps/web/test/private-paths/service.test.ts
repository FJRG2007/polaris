/** Private paths against two servers that only exist here: what each end runs, which one
 *  is dialed, and what a move and the pass ask for. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;
interface Ran {
    target: string;
    project: string;
    spec: any;
}

const world = vi.hoisted(() => ({
    rows: [] as Row[],
    calls: [] as any[],
    moves: [] as any[],
    standbys: [] as any[],
    others: [] as any[],
    running: new Map<string, any>(),
    log: [] as string[],
    /** Servers whose UDP ports nobody can dial. */
    closed: new Set<string>(),
    away: new Set<string>(),
    next: 1
}));

const TARGETS: Record<string, any> = Object.fromEntries(
    [
        ["home", "local", null],
        ["a", "host", "203.0.113.10"],
        ["b", "host", "198.51.100.20"]
    ].map(([id, kind, address]) => [
        id,
        {
            id,
            name: `server ${id}`,
            kind,
            hostId: address ? `h-${id}` : null,
            runtime: "compose",
            proxyNetwork: "polaris-proxy",
            host: address ? { address } : null
        }
    ])
);

const withTargets = (row: Row) => ({
    ...row,
    fromTarget: TARGETS[row.fromTargetId],
    atTarget: TARGETS[row.atTargetId]
});
const patch = (row: Row, data: Row) => Object.assign(row, data);

vi.mock("@polaris/db", () => ({
    prisma: {
        privatePath: {
            findUnique: async ({ where }: any) => {
                const key = where.serviceId_fromTargetId_atTargetId;
                const row = world.rows.find((one) =>
                    Object.entries(key).every(([field, value]) => one[field] === value)
                );
                return row ? withTargets(row) : null;
            },
            findMany: async ({ where, select }: any) =>
                world.rows
                    .filter((row) => {
                        if (!where) return true;
                        if (where.fronting)
                            return (
                                row.fronting &&
                                (!where.fromTargetId || row.fromTargetId === where.fromTargetId)
                            );
                        if (where.state)
                            return row.state === where.state && row.atTargetId === where.atTargetId;
                        if (where.listenTargetId) return row.listenTargetId === where.listenTargetId;
                        const [at, from] = where.OR ?? [];
                        return (
                            row.serviceId === where.serviceId &&
                            (!at ||
                                row.atTargetId === at.atTargetId ||
                                row.fromTargetId !== from.fromTargetId.not)
                        );
                    })
                    .map((row) => (select ? row : withTargets(row))),
            create: async ({ data }: any) => {
                const hex = (world.next++).toString(16).padStart(12, "0");
                const row = {
                    id: `01900000-0000-7000-8000-${hex}`,
                    ports: "[]",
                    answering: false,
                    fronting: false,
                    applied: null,
                    state: "starting",
                    unusedSince: null,
                    ...data
                };
                world.rows.push(row);
                return withTargets(row);
            },
            update: async ({ where, data }: any) =>
                withTargets(patch(world.rows.find((row) => row.id === where.id)!, data)),
            updateMany: async ({ where, data }: any) => {
                for (const row of world.rows) if (row.id === where.id) patch(row, data);
            },
            deleteMany: async ({ where }: any) => {
                world.rows = world.rows.filter((row) => row.id !== where.id);
            }
        },
        deployTarget: {
            findUniqueOrThrow: async ({ where }: any) => TARGETS[where.id],
            findMany: async ({ where }: any) => where.id.in.map((id: string) => TARGETS[id])
        },
        serverMove: { findMany: async () => world.moves },
        serverStandby: { findMany: async () => world.standbys },
        serviceServer: { findMany: async () => world.others, groupBy: async () => world.others },
        privateLink: { findMany: async () => [] },
        application: {
            groupBy: async () => [
                { environmentId: "env", targetId: "a" },
                { environmentId: "env", targetId: "b" }
            ],
            findMany: async () => [],
            findUnique: async () => ({ id: "web", environmentId: "env" })
        },
        managedDatabase: { groupBy: async () => [] }
    }
}));
vi.mock("@/lib/private-paths/find", () => ({
    callsOf: async () => world.calls,
    canCarry: () => true,
    pathService: async (_kind: string, id: string) =>
        id === "db" ? DB : { ...APP, targetId: world.calls[0]?.called.targetId ?? "a" }
}));
vi.mock("@/lib/deploy/service-networks", () => ({ networksForService: () => ["polaris-net-e1"] }));
vi.mock("@/lib/deploy/private-names", () => ({
    prepareDeployNames: async ({ slug }: { slug: string }) => ({
        networkAliases: { "polaris-net-n1": [`${slug}.polaris.internal`, slug] }
    })
}));
vi.mock("@/lib/deploy/runtime", () => ({
    getPorts: async (target: { id: string }) => {
        if (world.away.has(target.id)) throw new Error("no answer");
        return {
            composeDown: async (project: string) => {
                world.running.delete(`${target.id}/${project}`);
                world.log.push(`down ${target.id}`);
            },
            dispose: async () => undefined
        };
    }
}));
vi.mock("@/lib/deploy/wireguard/tunnel-service", () => {
    return {
        sealKey: (key: string) => `sealed:${key}`,
        openKey: (key: string) => key.slice("sealed:".length),
        ensureEdge: async () => undefined,
        endGone: async () => false,
        upSpec: async (target: { id: string }, _owner: string, spec: any) => {
            if (world.away.has(target.id)) throw new Error("no answer");
            const config = Buffer.from(spec.services[0].env.WG_CONFIG, "base64").toString();
            world.running.set(`${target.id}/${spec.project}`, { spec, config });
            world.log.push(`up ${target.id}`);
        },
        // The two find each other when both run, know each other's key, and the port of
        // the one that listens is open.
        readEnds: async (_owner: string, ends: any[], _now: number, into: any) => {
            const found = ends.map((end) =>
                [...world.running].find(
                    ([key, one]) =>
                        key.startsWith(`${end.target.id}/`) &&
                        one.spec.services[0].name === end.helper
                )
            );
            if (found.some((one) => !one)) return;
            const listening = found.findIndex((one) => /^ListenPort/m.test(one![1].config));
            if (world.closed.has(ends[listening].target.id)) return;
            for (const end of ends) into[end.id] = { health: "up" };
        }
    };
});

const ENVIRONMENT = { id: "env", networkMode: "environment", layout: "{}", project: { slug: "shop", ownerId: "o" } };
const DB = { kind: "database", id: "db", name: "Orders", slug: "orders", targetId: "a", privateNetwork: "{}", container: "polaris-db-orders-1a", port: 5432, ports: [5432], fixed: false, environment: ENVIRONMENT };
const APP = { kind: "application", id: "web", name: "Web", slug: "web", targetId: "a", privateNetwork: "{}", container: "shop-web-9f", port: 3000, ports: [3000], fixed: false, environment: ENVIRONMENT };

const paths = await import("@/lib/private-paths/service");
const want = (over: Row = {}) => ({
    service: { kind: "database" as const, id: "db" },
    ownerId: "o",
    fromTargetId: "a",
    atTargetId: "b",
    ports: [5432],
    answering: true,
    ...over
});
const ran = (target: string): Ran["spec"] =>
    [...world.running].find(([key]) => key.startsWith(`${target}/`))?.[1];

let clock: ReturnType<typeof setInterval>;
afterEach(() => {
    clearInterval(clock);
    vi.useRealTimers();
});
beforeEach(() => {
    // Waits pass in milliseconds.
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    clock = setInterval(() => vi.advanceTimersByTime(2_000), 1);
    world.rows = [];
    world.calls = [];
    world.moves = [];
    world.standbys = [];
    world.others = [];
    world.running.clear();
    world.log = [];
    world.closed.clear();
    world.away.clear();
});

describe("a path", () => {
    it("answers to the service's names there and leads to it here", async () => {
        await paths.ensurePath(want());
        const [helper, , named] = ran("b").spec.services;
        // The tunnel's own container answers to nothing, so names never restart it.
        expect(helper.aliases).toBeUndefined();
        expect(named.aliases).toEqual(["polaris-db-orders-1a"]);
        expect(named.command[0]).toContain(`TCP4:${helper.name}:5432`);
        expect(named.networkAliases).toEqual({ "polaris-net-n1": ["orders.polaris.internal", "orders"] });
        expect(ran("b").config).toContain("BindAddress = 0.0.0.0:5432");
        const from = ran("a").spec.services[0];
        expect(from.aliases).toBeUndefined();
        expect(ran("a").config).toContain("Target = polaris-db-orders-1a:5432");
        expect(world.rows[0]).toMatchObject({ state: "up", error: null, answering: true });
        // Names only once the two ends have met.
        expect(world.log).toEqual(["up a", "up b", "up b"]);
    });

    it("is not started again while it stands and nothing changed", async () => {
        await paths.ensurePath(want());
        await paths.ensurePath(want());
        await paths.ensurePath(want({ answering: false, ports: [] }));
        expect(world.log).toEqual(["up a", "up b", "up b"]);
    });

    it("gives the names without touching a tunnel that was proven before", async () => {
        await paths.ensurePath(want({ answering: false }));
        const before = ran("b").spec.services.slice(0, 2);
        expect(ran("b").spec.services).toHaveLength(2);
        await paths.ensurePath(want());
        expect(ran("b").spec.services).toHaveLength(3);
        expect(ran("b").spec.services.slice(0, 2)).toEqual(before);
        expect(world.log).toEqual(["up a", "up b", "up b"]);
    });

    it("never writes a private key where it is not sealed", async () => {
        await paths.ensurePath(want());
        const key = /^PrivateKey = (.*)$/m.exec(ran("a").config)![1]!;
        expect(world.rows[0]!.applied).not.toContain(key);
        expect(world.rows[0]!.fromKeySealed).toBe(`sealed:${key}`);
    });

    it("dials the other server when the first one's port is closed", async () => {
        world.closed.add("a");
        await paths.ensurePath(want());
        expect(world.rows[0]).toMatchObject({ listenTargetId: "b", state: "up" });
        expect(world.running.size).toBe(2);
    });

    it("never asks anybody to dial the server Polaris is on", async () => {
        world.closed.add("a");
        const failed = await paths.ensurePath(want({ atTargetId: "home" })).catch((one) => one);
        expect(failed).toBeInstanceOf(paths.PathFailed);
        expect(failed.server).toBe("server a");
        expect(world.rows[0]).toMatchObject({ listenTargetId: "a", state: "down", error: "server a" });
    });

    it("carries a name called without a port to the service's own", async () => {
        world.calls = [{ caller: DB, called: APP, ports: [3000] }];
        await paths.ensurePath(want({ service: { kind: "application", id: "web" }, ports: [3000] }));
        expect(ran("b").config).toContain("BindAddress = 0.0.0.0:80");
        expect(ran("a").config).toMatch(/ListenPort = 80\nTarget = shop-web-9f:3000/);
    });
});

describe("a service that moves", () => {
    const place = { id: "web", environmentId: "env" };
    const caller = { ...APP, id: "shop", name: "Shop" };

    it("has what it calls there first, and the way back proven but silent", async () => {
        world.calls = [
            { caller: APP, called: DB, ports: [5432] },
            { caller, called: APP, ports: [3000] }
        ];
        await paths.openForMove(place, "b");
        expect(world.rows).toHaveLength(2);
        expect(world.rows[0]).toMatchObject({ serviceId: "db", atTargetId: "b", answering: true });
        // Answering before the new copy exists would send its callers nowhere.
        expect(world.rows[1]).toMatchObject({
            serviceId: "web",
            fromTargetId: "b",
            atTargetId: "a",
            answering: false,
            state: "up"
        });
    });

    it("refuses with the server that did not answer, before anything is touched", async () => {
        world.calls = [{ caller: APP, called: DB, ports: [5432] }];
        world.away.add("b");
        await expect(paths.openForMove(place, "b")).rejects.toMatchObject({ server: "server b" });
    });

    it("is answered for on the old server once it runs, and the old ways to it go", async () => {
        // It ran on "a" and was called from "b", where it lives now, and from "home".
        world.calls = [{ caller: { ...caller, targetId: "b" }, called: APP, ports: [3000] }];
        await paths.ensurePath(want({ service: { kind: "application", id: "web" }, ports: [3000] }));
        world.calls = [{ caller, called: { ...APP, targetId: "b" }, ports: [3000] }];
        await paths.answerAfterMove(place, "b");
        expect(world.rows).toHaveLength(1);
        expect(world.rows[0]).toMatchObject({ fromTargetId: "b", atTargetId: "a", answering: true });
    });
});

describe("visitors of a service that is stopped for its last files", () => {
    const front = (edges: string[]) =>
        paths.openFront({ service: { kind: "application", id: "web" }, ownerId: "o", toTargetId: "b", edges, ports: [3000] });
    const move = { applicationId: "web", fromTargetId: "a", toTargetId: "b" };

    it("are sent by the old server's edge and held at the new one", async () => {
        await front(["a"]);
        const helper = ran("a").spec.services[0];
        expect(helper.networks).toEqual(["polaris-net-e1", "polaris-proxy"]);
        // Names stay with the copy that still runs.
        expect(ran("a").spec.services).toHaveLength(2);
        expect(ran("b").config).toContain("WaitForTarget = 1800");
        expect(ran("a").config).not.toContain("WaitForTarget");

        expect(await paths.openFronts()).toEqual([]);
        world.moves = [move];
        expect(await paths.openFronts()).toEqual([
            { applicationId: "web", edge: "h-a", leaving: "h-a", host: helper.name }
        ]);
    });

    it("include those who call it by name there, without restarting the way", async () => {
        await front(["a", "home"]);
        const before = ran("a").spec.services.slice(0, 2);
        world.log = [];
        await paths.answerThroughFront({ kind: "application", id: "web" }, "a", "b");
        expect(world.log).toEqual(["up a"]);
        expect(ran("a").spec.services.slice(0, 2)).toEqual(before);
        expect(ran("a").spec.services[2].aliases).toEqual(["shop-web-9f"]);
        // Polaris's edge only hands over: nobody calls it by name on that server.
        expect(ran("home").spec.services).toHaveLength(2);
    });

    it("do not wait on an ordinary path", async () => {
        await paths.ensurePath(want());
        expect(ran("a").config).not.toContain("WaitForTarget");
    });

    it("are led nowhere else once the move is undone", async () => {
        await front(["a"]);
        await paths.closeFront("web", "b");
        expect(world.running.size).toBe(0);
        expect(world.rows).toEqual([]);
    });
});

describe("with a server away", () => {
    const place = { id: "web", environmentId: "env" };
    const from = (targetId: string) => ({ ...APP, id: `caller-${targetId}`, targetId });

    it("sends the callers it can, and keeps the old way for those it cannot", async () => {
        const service = { kind: "application" as const, id: "web" };
        world.calls = [{ caller: from("home"), called: APP, ports: [3000] }];
        await paths.ensurePath(want({ service, atTargetId: "home", ports: [3000] }));
        world.calls = ["a", "home"].map((id) => ({
            caller: from(id),
            called: { ...APP, targetId: "b" },
            ports: [3000]
        }));
        world.away.add("home");
        await expect(paths.answerAfterMove(place, "b")).rejects.toBeInstanceOf(paths.PathFailed);
        expect(
            world.rows.map((row) => [row.fromTargetId, row.atTargetId, row.state]).sort()
        ).toEqual([
            ["a", "home", "up"],
            ["b", "a", "up"],
            ["b", "home", "down"]
        ]);
    });

    it("says so once and does not hold every deploy for the same silence", async () => {
        world.calls = [{ caller: APP, called: DB, ports: [5432] }];
        world.closed.add("a").add("b");
        const said: string[] = [];
        await paths.openBeforeStart("web", "b", (line) => said.push(line));
        const looked = world.log.length;
        await paths.openBeforeStart("web", "b", (line) => said.push(line));
        expect(said).toHaveLength(2);
        expect(said[1]).toContain("UDP ports 52000-52999");
        expect(world.log).toHaveLength(looked);
    });
});

describe("the pass", () => {
    beforeEach(() => {
        world.calls = [{ caller: { ...APP, targetId: "b" }, called: DB, ports: [5432] }];
    });

    it("makes what is needed and starts again what fell", async () => {
        await paths.sweepPrivatePaths();
        expect(world.rows).toHaveLength(1);
        world.running.clear();
        await paths.sweepPrivatePaths();
        expect(world.running.size).toBe(2);
    });

    it("keeps one for the server a service would start on by itself", async () => {
        world.standbys = [{ applicationId: "web", targetId: "home" }];
        await paths.sweepPrivatePaths();
        expect(world.rows.map((row) => row.atTargetId).sort()).toEqual(["b", "home"]);
    });

    it("keeps one for every other server the service also runs on", async () => {
        world.others = [
            { applicationId: "web", targetId: "home" },
            { applicationId: "web", targetId: "a" }
        ];
        await paths.sweepPrivatePaths();
        expect(world.rows.map((row) => row.atTargetId).sort()).toEqual(["b", "home"]);
    });

    it("takes one away only after nothing has needed it for a while", async () => {
        await paths.sweepPrivatePaths();
        world.calls = [];
        const now = Date.now();
        await paths.sweepPrivatePaths(now);
        expect(world.rows).toHaveLength(1);
        world.moves = [{ fromTargetId: "a", toTargetId: "b", applicationId: "web" }];
        await paths.sweepPrivatePaths(now + 3_600_000);
        expect(world.rows[0]!.unusedSince).toBeNull();
        world.moves = [];
        await paths.sweepPrivatePaths(now + 3_600_000);
        await paths.sweepPrivatePaths(now + 7_200_000);
        expect(world.rows).toHaveLength(0);
        expect(world.running.size).toBe(0);
    });

    it("remembers an end left on a server that is away", async () => {
        await paths.sweepPrivatePaths();
        world.calls = [];
        world.away.add("a");
        const now = Date.now();
        await paths.sweepPrivatePaths(now);
        await paths.sweepPrivatePaths(now + 3_600_000);
        expect(world.rows).toHaveLength(1);
    });
});
