/** Copies of a service handed to the server it is on, and taken back. */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const APP = "0197a000-0000-7000-8000-000000000001";
const RELEASE = "0197a000-0000-7000-8000-0000000000bb";
const NAME = "shop-web-1a2b3c4d-abc1234";

interface Entry {
    [key: string]: unknown;
    container: string;
    copies: number;
    live: boolean;
    ports: number[];
}

const app = {
    id: APP,
    slug: "web",
    autoscale: null as string | null,
    replicas: 1,
    drainSeconds: 30,
    edgeConfig: null as string | null,
    keepReleases: false,
    sourceType: "image",
    desiredState: "running",
    asleepSince: null,
    currentDeploymentId: RELEASE,
    environment: { project: { slug: "shop" } },
    target: { kind: "host", hostId: "h1", runtime: "compose" },
    domains: [{ hostname: "shop.example.com", targetPort: 3000 }],
    _count: { volumes: 0, alsoOn: 0 }
};
const release = { id: RELEASE, replicas: 1 as number | null, serverCopies: null as string | null };
const lines = new Map<string, Record<string, unknown>>();

/** The server: what it was told, and what it would say. */
const server = {
    away: false,
    stamp: "",
    services: [] as Entry[],
    written: new Set<string>(),
    events: [] as Record<string, unknown>[],
    told: [] as { stamp: string; services: Entry[] }[]
};
let edgeAway = false;
const routed = vi.fn(async () => ({ unreachedHosts: new Set(edgeAway ? ["h1"] : []) }));

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        $transaction: async (writes: Promise<unknown>[]) => Promise.all(writes),
        application: {
            findMany: async () => [structuredClone(app)],
            findUnique: async () => structuredClone(app),
            updateMany: async ({ data }: { data: Partial<typeof app> }) =>
                void Object.assign(app, data)
        },
        deployment: {
            findMany: async () => [{ ...release }],
            findUnique: async () => ({ ...release }),
            updateMany: async ({ data }: { data: Partial<typeof release> }) =>
                void Object.assign(release, data)
        },
        deployTarget: { findMany: async () => [{ hostId: "h1" }] },
        activity: {
            createMany: async ({ data }: { data: { id: string }[] }) => {
                const fresh = data.filter((line) => !lines.has(line.id));
                for (const line of fresh) lines.set(line.id, line);
                return { count: fresh.length };
            }
        }
    }
}));
vi.mock("@/lib/deploy-service", () => ({ syncAppRoutes: routed, restartFromKeptImage: vi.fn() }));
vi.mock("@/lib/deploy/releases", () => ({
    servingReleases: async () => new Map([[APP, { name: NAME }]])
}));
vi.mock("@/lib/deploy/scaling-service", () => ({
    singleCopyReason: (one: typeof app) => (one._count.volumes > 0 ? "a volume" : null)
}));
const audited = vi.fn(async () => undefined);
vi.mock("@/lib/deploy-audit", () => ({ recordDeployAudit: audited }));
vi.mock("@/lib/overload-guard/server-guard", () => ({
    askServerGuard: async (_host: string, command: string, input?: string) => {
        if (server.away) return null;
        if (command === "copies") {
            const table = JSON.parse(input!) as { stamp: string; services: Entry[] };
            server.told.push(table);
            server.stamp = table.stamp;
            server.services = table.services.map((one) => {
                const had = server.services.find((old) => old.container === one.container);
                return had?.owned ? { ...one, owned: true, copies: had.copies } : { ...one, owned: one.live };
            });
        } else if (command === "copies-done") {
            server.events = server.events.filter((event) => Number(event.seq) > Number(input));
        } else {
            const services = server.services.map(({ id, container, copies, live, ports }) => ({
                id,
                container,
                copies,
                live,
                ports: server.written.has(container) ? ports : []
            }));
            // Its edge can be led to them by the next time it is asked.
            for (const one of server.services) server.written.add(one.container);
            return {
                code: 0,
                output: JSON.stringify({
                    stamp: server.stamp,
                    edge: true,
                    services,
                    events: server.events
                })
            };
        }
        return { code: 0, output: "" };
    }
}));

const copies = await import("@/lib/deploy/server-copies");

const RANGE = JSON.stringify({ min: 1, max: 8, cpuPercent: 60, requestsPerCopy: null });
const noted = () => (release.serverCopies ? JSON.parse(release.serverCopies) : null);
const handOver = async () => {
    for (let look = 0; look < 4 && !noted()?.live; look++) await copies.syncServerCopies();
};

beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(app, {
        autoscale: RANGE,
        replicas: 1,
        edgeConfig: null,
        desiredState: "running",
        domains: [{ hostname: "shop.example.com", targetPort: 3000 }],
        _count: { volumes: 0, alsoOn: 0 }
    });
    Object.assign(release, { replicas: 1, serverCopies: null });
    Object.assign(server, {
        away: false,
        stamp: "",
        services: [],
        written: new Set(),
        events: [],
        told: []
    });
    edgeAway = false;
    lines.clear();
});

describe("what a server is told", () => {
    it("is what its own tests read", () => {
        const example = JSON.parse(
            readFileSync(
                join(__dirname, "../../../../../crates/polaris-hostd/src/copies.example.json"),
                "utf8"
            )
        );
        const entry = copies.copiesEntry(
            {
                ...app,
                edgeConfig: JSON.stringify({
                    balancing: {
                        sticky: true,
                        healthPath: "/health",
                        startSeconds: 120,
                        answerSeconds: 30
                    }
                })
            },
            { container: NAME, copies: 2, live: true }
        );
        expect({ ...entry, sticky: "polaris_replica" }).toEqual(example.services[0]);
        expect(Object.keys(entry).sort()).toEqual(Object.keys(example.services[0]).sort());
    });
});

describe("handing a service over", () => {
    it("moves its routes only once the edge can follow, and lets it change after that", async () => {
        await copies.syncServerCopies();
        expect(server.told.at(-1)!.services[0]).toMatchObject({ container: NAME, live: false });
        expect(routed).not.toHaveBeenCalled();
        expect(noted()).toBeNull();

        await handOver();
        expect(routed).toHaveBeenCalledOnce();
        expect(noted()).toEqual({ live: true, ports: [3000] });
        expect(server.services[0]).toMatchObject({ live: true, min: 1, max: 8, cpuPercent: 60 });

        // And says nothing more while nothing changes.
        const told = server.told.length;
        await copies.syncServerCopies();
        expect(server.told).toHaveLength(told);
    });

    it("does not let it change them while its edge still has the old routes", async () => {
        edgeAway = true;
        for (let look = 0; look < 4; look++) await copies.syncServerCopies();
        expect(noted()).toEqual({ live: false, ports: [3000] });
        expect(server.services[0]!.live).toBe(false);
        edgeAway = false;
        await handOver();
        expect(server.services[0]!.live).toBe(true);
    });

    it("keeps what it did, once, and its number", async () => {
        await handOver();
        server.services[0]!.copies = 3;
        const event = { seq: 4, id: APP, at: 1_800_000_000, why: "cpu", from: 1, to: 3, cpu: 8_150 };
        server.events = [event];
        await copies.syncServerCopies();
        expect([release.replicas, app.replicas]).toEqual([3, 3]);
        expect([...lines.values()]).toEqual([
            expect.objectContaining({
                subjectId: APP,
                action: "autoscaled-cpu",
                fromValue: "1",
                toValue: "3"
            })
        ]);
        expect(server.events).toEqual([]);
        // Only the answer was lost.
        server.events = [event];
        await copies.syncServerCopies();
        expect(lines.size).toBe(1);
        expect(audited).toHaveBeenCalledOnce();
    });

    it("puts back a number somebody saved over the server's", async () => {
        await handOver();
        server.services[0]!.copies = 3;
        await copies.syncServerCopies();
        app.replicas = 1;
        await copies.syncServerCopies();
        expect(app.replicas).toBe(3);
    });

    it("starts the next release within a range its server has not reached yet", async () => {
        await handOver();
        server.services[0]!.copies = 3;
        await copies.syncServerCopies();
        app.autoscale = JSON.stringify({ ...JSON.parse(RANGE), max: 2 });
        app.replicas = 2;
        await copies.syncServerCopies();
        expect([release.replicas, app.replicas]).toEqual([3, 2]);
    });

    it("leaves it where it is when it cannot run several copies", async () => {
        app._count.volumes = 1;
        await handOver();
        expect(server.told).toEqual([]);
        expect(noted()).toBeNull();
    });

    it("leaves one without an address to Polaris, and takes it back when it loses them", async () => {
        await handOver();
        expect(noted()?.live).toBe(true);
        app.domains = [];
        await copies.syncServerCopies();
        expect(noted()).toBeNull();
        await handOver();
        expect(noted()).toBeNull();
    });

    it("leads to a port added later once the edge can follow", async () => {
        await handOver();
        app.domains.push({ hostname: "api.example.com", targetPort: 4000 });
        await copies.syncServerCopies();
        await copies.syncServerCopies();
        expect(noted()).toEqual({ live: true, ports: [3000, 4000] });
    });
});

describe("taking it back", () => {
    it("keeps the number the server had reached", async () => {
        await handOver();
        server.services[0]!.copies = 5;
        app.desiredState = "stopped";
        expect(await copies.takeBackCopies(APP)).toBe(true);
        expect(release).toMatchObject({ replicas: 5, serverCopies: null });
        expect(server.services.some((one) => one.live)).toBe(false);
    });

    it("says so when the server cannot be asked", async () => {
        await handOver();
        server.away = true;
        app.autoscale = null;
        expect(await copies.takeBackCopies(APP)).toBe(false);
        expect(noted()).not.toBeNull();
        expect(await copies.syncServerCopies()).toEqual({ servers: 0, away: 1 });
    });

    it("has nothing to do for one Polaris keeps", async () => {
        expect(await copies.takeBackCopies(APP)).toBe(true);
        expect(server.told).toEqual([]);
    });
});
