/**
 * A service on several servers, with the servers, their edges and the DNS zone made up:
 * what is started where, who visitors are led to, and what happens when one stops.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const world = vi.hoisted(() => ({
    app: {} as Record<string, any>,
    rows: [] as Record<string, any>[],
    release: {} as Record<string, any>,
    domains: [] as Record<string, any>[],
    /** Addresses nothing answers at. */
    silent: new Set<string>(),
    /** Addresses whose edge answers in the service's place. */
    broken: new Set<string>(),
    /** Addresses that hold a certificate for the names. */
    certified: new Set<string>(),
    records: [] as { id: string; content: string; ttl: number; proxied: boolean }[],
    /** Where `*.shop.test` leads, when there is one. */
    wildcard: null as string | null,
    started: [] as string[],
    refusesToStart: null as string | null,
    stopped: [] as string[],
    images: [] as string[],
    ordered: 0,
    synced: 0,
    told: [] as string[],
    minted: 0
}));

const server = (id: string, address: string) => ({
    id,
    kind: "host",
    runtime: "compose",
    name: id,
    hostId: `h-${id}`,
    host: { id: `h-${id}`, name: id, address, port: 22 }
});
const HOME = server("madrid", "203.0.113.1");
const PARIS = server("paris", "203.0.113.2");
const ROME = server("rome", "203.0.113.3");
const TARGETS: Record<string, Row> = { madrid: HOME, paris: PARIS, rome: ROME };

const matches = (row: Row, where: Row) =>
    Object.entries(where).every(([key, value]) =>
        value && typeof value === "object" && "not" in value
            ? row[key] !== value.not
            : row[key] === value
    );

vi.mock("@polaris/db", () => {
    const serviceServer = {
        findMany: async ({ where }: { where: Row }) =>
            world.rows.filter((row) => matches(row, where)).map((row) => ({ ...row })),
        groupBy: async () => (world.rows.length > 0 ? [{ applicationId: "app" }] : []),
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
            const found = world.rows.filter((row) => matches(row, where));
            for (const row of found) Object.assign(row, data);
            return { count: found.length };
        },
        deleteMany: async ({ where }: { where: Row }) => {
            world.rows = world.rows.filter((row) => !matches(row, where));
        },
        upsert: async ({ create }: { create: Row }) => {
            world.rows.push(fresh(create.targetId));
        }
    };
    const withRows = () => ({
        ...world.app,
        target: TARGETS[world.app.targetId],
        alsoOn: world.rows.map((row) => ({ ...row, target: TARGETS[row.targetId] }))
    });
    const prisma: Row = {
        serviceServer,
        serverMove: { findUnique: async () => world.app.move ?? null },
        serverStandby: { findUnique: async () => null },
        application: {
            findUnique: async () => withRows(),
            findFirst: async () => withRows(),
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                if (!matches(world.app, where)) return { count: 0 };
                Object.assign(world.app, data);
                return { count: 1 };
            }
        },
        deployment: {
            findUnique: async () => world.release,
            updateMany: async () => ({ count: 1 })
        },
        domain: { findMany: async () => world.domains }
    };
    prisma.$transaction = async (work: (tx: Row) => Promise<unknown>) => work(prisma);
    return { prisma };
});
vi.mock("@polaris/deploy", () => ({ isReleaseImage: () => true }));
vi.mock("@/lib/deploy-service", () => ({
    startReleaseOn: async ({ targetId, releaseId }: Row) => {
        if (world.refusesToStart) return world.refusesToStart;
        world.started.push(`${releaseId} on ${targetId}`);
        return null;
    },
    stopApplicationOnTarget: async (_app: string, _owner: string, target: string) =>
        void world.stopped.push(target),
    syncAppRoutes: async () => {
        world.synced += 1;
        return { unreachedHosts: new Set() };
    },
    drainBeforeRetiring: async () => undefined
}));
vi.mock("@/lib/deploy/runtime", () => ({ getPorts: async () => ({ dispose: async () => undefined }) }));
vi.mock("@/lib/deploy/release-sweep", () => ({ downSupersededReleases: async () => [] }));
vi.mock("@/lib/deploy/dial", () => ({ localDialHost: async () => null }));
vi.mock("@/lib/domain-dns", () => ({
    serviceDnsTarget: async (target: Row) => ({ ip: target.host.address })
}));
vi.mock("@/lib/domain-health-probe", () => ({
    checkDomain: async (_name: Row, { address }: { address: string }) => {
        if (world.silent.has(address) || !world.certified.has(address)) return { code: null };
        return { code: world.broken.has(address) ? 502 : 200 };
    }
}));
vi.mock("@/lib/deploy/dns-cutover-service", () => ({
    zoneFor: async (hostname: string) =>
        hostname.endsWith("shop.test") ? { token: "t", zoneId: "z" } : null
}));
vi.mock("@/lib/integrations/cloudflare-api", () => ({
    findNameRecords: async () => world.records,
    findDnsRecords: async (_t: string, _z: string, _type: string, name: string) => {
        if (!name.startsWith("*.")) return world.records.map((one) => ({ ...one }));
        return world.wildcard && name === "*.shop.test"
            ? [{ id: "w", content: world.wildcard, ttl: 1, proxied: false }]
            : [];
    },
    saveDnsRecord: async (_t: string, _z: string, id: string | null, record: Row) => {
        const held = world.records.find((one) => one.id === id);
        if (held) Object.assign(held, record);
        else world.records.push({ id: `new-${record.content}`, ...(record as any) });
    },
    deleteDnsRecordIfPresent: async (_t: string, _z: string, id: string) => {
        world.records = world.records.filter((one) => one.id !== id);
    }
}));
vi.mock("@/lib/server-moves/names", () => ({
    spellsAddress: (hostname: string) => hostname.endsWith("sslip.io"),
    planNames: async () => [{ hostname: "x.sslip.io", how: "replaced", to: null, ttl: 0 }],
    moveNames: async () => {
        world.minted += 1;
        return { names: [], added: true };
    }
}));
vi.mock("@/lib/server-moves/standby", () => ({
    labelOf: (target: Row) => target.host?.name ?? "",
    answers: async (target: Row) => !world.silent.has(target.host.address),
    hearsAnything: async () => true,
    setStandby: async () => null
}));
vi.mock("@/lib/server-moves/image", () => ({
    copyImage: async (from: Row, to: Row) => {
        if (world.silent.has(from.host.address)) throw new Error("no route to host");
        world.images.push(`${from.id} to ${to.id}`);
        return true;
    }
}));
vi.mock("@/lib/server-moves/service", () => ({
    targetFor: async (id: string) => TARGETS[id] ?? null
}));
vi.mock("@/lib/private-paths/find", () => ({ neighborsOf: async () => world.app.beside ?? [] }));
vi.mock("@/lib/deploy-audit", () => ({ recordDeployAudit: async () => undefined }));
vi.mock("@/lib/notifications/operators", () => ({
    notifyOperators: async ({ level }: Row) => void world.told.push(level)
}));
vi.mock("@/lib/tls/managed-certificates", () => ({
    requestManagedCertificates: () => {
        world.ordered += 1;
    }
}));

const service = await import("@/lib/service-servers/service");

const T0 = Date.parse("2026-12-31T10:00:00Z");
const PASS = 15_000;
let now = T0;

function fresh(targetId: string): Row {
    return {
        id: `row-${targetId}`,
        applicationId: "app",
        ownerId: "owner",
        targetId,
        deploymentId: null,
        replicas: null,
        imageTag: null,
        proven: "[]",
        misses: 0,
        error: null,
        detail: null,
        failedAt: null,
        leavingAt: null
    };
}

/** One pass, and whatever it started. */
async function pass(times = 1): Promise<void> {
    for (let at = 0; at < times; at += 1) {
        await service.sweepServiceServers(now);
        await new Promise((resolve) => setTimeout(resolve, 0));
        now += PASS;
    }
}

const led = () => world.records.map((one) => one.content).sort();

/** Running and answering on Madrid and Paris. */
async function onBoth(): Promise<void> {
    world.rows = [fresh("paris")];
    world.certified.add(PARIS.host.address);
    await pass(3);
}

beforeEach(() => {
    now += 60 * 60_000;
    world.app = {
        id: "app",
        name: "Shop",
        targetId: "madrid",
        sourceType: "git",
        volumes: [],
        keepReleases: false,
        sleepAfterMinutes: null,
        replicas: 1,
        spread: null,
        currentDeploymentId: "v1",
        desiredState: "running",
        binnedAt: null,
        environment: { networkMode: "shared", project: { ownerId: "owner", orgId: null } }
    };
    world.release = {
        id: "v1",
        status: "running",
        imageTag: "polaris-release/shop:v1",
        imageKept: true,
        replicas: 1
    };
    world.rows = [];
    world.domains = [{ hostname: "shop.test", servedBy: "server", certResolver: "le" }];
    world.silent = new Set();
    world.broken = new Set();
    world.certified = new Set([HOME.host.address]);
    world.records = [{ id: "a", content: HOME.host.address, ttl: 300, proxied: false }];
    world.wildcard = null;
    world.started = [];
    world.refusesToStart = null;
    world.stopped = [];
    world.images = [];
    world.ordered = 0;
    world.synced = 0;
    world.told = [];
    world.minted = 0;
});

describe("one more server", () => {
    it("gets the running release, and visitors only once it has the certificate", async () => {
        world.rows = [fresh("paris")];
        await pass(3);
        expect(world.images).toEqual(["madrid to paris"]);
        expect(world.started).toEqual(["v1 on paris"]);
        expect(led()).toEqual([HOME.host.address]);
        expect(world.ordered).toBeGreaterThan(0);

        world.certified.add(PARIS.host.address);
        await pass();
        expect(led()).toEqual([HOME.host.address, PARIS.host.address]);
        // Short, so one that stops is forgotten soon.
        expect(world.records.every((one) => one.ttl === 60)).toBe(true);
        expect((await service.serviceServersView("app", "owner"))?.servers).toMatchObject([
            { id: null, name: "madrid", state: "running" },
            { name: "paris", state: "running" }
        ]);
    });

    it("takes every later release", async () => {
        await onBoth();
        world.app.currentDeploymentId = "v2";
        world.release = { ...world.release, id: "v2", imageTag: "polaris-release/shop:v2" };
        await pass();
        expect(world.started).toEqual(["v1 on paris", "v2 on paris"]);
        expect(world.rows[0]).toMatchObject({ deploymentId: "v2", error: null });
    });

    it("gets nobody when the release does not start there, and is tried again", async () => {
        world.certified.add(PARIS.host.address);
        world.rows = [fresh("paris")];
        world.refusesToStart = "port 3000 is taken";
        await pass(4);
        expect(world.rows[0]).toMatchObject({ error: "not-started", detail: "port 3000 is taken" });
        expect(led()).toEqual([HOME.host.address]);
        world.refusesToStart = null;
        world.rows[0]!.failedAt = new Date(now - 6 * 60_000);
        await pass(2);
        expect(world.rows[0]).toMatchObject({ deploymentId: "v1", error: null });
        expect(led()).toEqual([HOME.host.address, PARIS.host.address]);
    });

    it("leaves alone an address whose DNS it cannot write", async () => {
        world.domains = [{ hostname: "elsewhere.example", servedBy: "server", certResolver: "le" }];
        await onBoth();
        expect(led()).toEqual([HOME.host.address]);
        expect((await service.serviceServersView("app", "owner"))?.names).toEqual([
            { hostname: "elsewhere.example", how: "dns" }
        ]);
    });
});

describe("an address that only a wildcard leads to the service", () => {
    beforeEach(() => {
        world.domains = [{ hostname: "app.shop.test", servedBy: "server", certResolver: "le" }];
        world.records = [];
    });

    it("gets records of its own while there are several servers, and loses them after", async () => {
        world.wildcard = HOME.host.address;
        await onBoth();
        expect(led()).toEqual([HOME.host.address, PARIS.host.address]);
        world.rows[0]!.leavingAt = new Date(now);
        await pass(10);
        expect(world.rows).toEqual([]);
        expect(led()).toEqual([]);
    });

    it("is left alone when the wildcard leads somewhere else", async () => {
        world.wildcard = "198.51.100.9";
        await onBoth();
        expect(led()).toEqual([]);
    });
});

describe("a server that stops answering", () => {
    it("loses its visitors after two looks and gets them back when it answers", async () => {
        await onBoth();
        world.silent.add(PARIS.host.address);
        await pass();
        expect(led()).toHaveLength(2);
        await pass();
        expect(led()).toEqual([HOME.host.address]);
        world.silent.clear();
        await pass();
        expect(led()).toHaveLength(2);
        expect(world.app.targetId).toBe("madrid");
    });

    it("loses them too when only the service on it is down, its own server included", async () => {
        await onBoth();
        world.broken.add(HOME.host.address);
        await pass(2);
        expect(led()).toEqual([PARIS.host.address]);
        // The server is there, so it stays the service's own.
        await pass(6);
        expect(world.app.targetId).toBe("madrid");
    });

    it("changes nothing when none of them answers", async () => {
        await onBoth();
        for (const one of [HOME, PARIS]) world.silent.add(one.host.address);
        await pass(8);
        expect(led()).toHaveLength(2);
        expect(world.app.targetId).toBe("madrid");
    });

    it("hands the service over when it is its own, without starting anything", async () => {
        await onBoth();
        world.started = [];
        world.silent.add(HOME.host.address);
        await pass(3);
        expect(led()).toEqual([PARIS.host.address]);
        expect(world.app.targetId).toBe("madrid");
        await pass(3);
        expect(world.app.targetId).toBe("paris");
        expect(world.rows).toMatchObject([{ targetId: "madrid" }]);
        expect(world.started).toEqual([]);
        expect(world.told).toEqual(["warning"]);
        expect(world.minted).toBe(1);

        // Back, it is one of its servers again.
        world.silent.clear();
        await pass(2);
        expect(led()).toHaveLength(2);
        expect((await service.serviceServersView("app", "owner"))?.tookOver?.from).toBe("madrid");
    });
});

describe("a server the service is taken off", () => {
    const ask = { applicationId: "app", ownerId: "owner", actorId: "user" };

    it("loses its visitors first and stops once they are gone", async () => {
        await onBoth();
        await service.removeServer({ ...ask, id: "row-paris" });
        world.rows[0]!.leavingAt = new Date(now);
        await pass();
        expect(led()).toEqual([HOME.host.address]);
        expect(world.stopped).toEqual([]);
        await pass(9);
        expect(world.stopped).toEqual(["paris"]);
        expect(world.rows).toEqual([]);
        // And its record gets back the lifetime it had.
        expect(world.records[0]?.ttl).toBe(300);
    });

    it("is not taken for one that cannot have it", async () => {
        world.app.volumes = [{ id: "v" }];
        expect(await service.addServer({ ...ask, serverId: "paris" })).toBe("files");
        world.app.volumes = [];
        world.app.beside = ["cluster"];
        expect(await service.addServer({ ...ask, serverId: "paris" })).toBe("neighbors");
        expect(await service.addServer({ ...ask, serverId: "nowhere" })).toBe("missing");
        expect(world.rows).toEqual([]);
    });

    it("stops everywhere when the service is stopped", async () => {
        await onBoth();
        world.app.desiredState = "stopped";
        await pass();
        expect(world.stopped).toEqual(["paris"]);
        expect(world.rows[0]).toMatchObject({ deploymentId: null, proven: "[]" });
    });
});
