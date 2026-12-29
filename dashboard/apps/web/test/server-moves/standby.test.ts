/**
 * A service's backup server, with the servers and the database made up: when it is
 * started, when it must not be, and what is kept ready meanwhile.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { shouldTakeOver, standbyRefusal } from "@/lib/server-moves/standby-plan";

type Row = Record<string, unknown>;

const world = vi.hoisted(() => ({
    /** What it talks to on its own server. */
    beside: [] as string[],
    app: {} as Record<string, unknown>,
    row: {} as Record<string, unknown>,
    move: null as Record<string, unknown> | null,
    /** Addresses nothing answers at. */
    silent: new Set<string>(),
    images: new Map<string, string[]>(),
    started: [] as Record<string, unknown>[],
    told: [] as string[]
}));

const HOME = { id: "home", kind: "host", runtime: "compose", name: "home", hostId: "h1", host: { id: "h1", name: "Madrid", address: "madrid.example.test", port: 22 } };
const SPARE = { id: "spare", kind: "host", runtime: "compose", name: "spare", hostId: "h2", host: { id: "h2", name: "Paris", address: "paris.example.test", port: 22 } };
const HERE = { id: "here", kind: "local", runtime: "compose", name: "", hostId: null, host: null };

vi.mock("@polaris/db", () => ({
    prisma: {
        serverStandby: {
            findMany: async () => [{ ...world.row, application: world.app }],
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                if (world.row.targetId !== where.targetId) return { count: 0 };
                Object.assign(world.row, data);
                return { count: 1 };
            }
        },
        serverMove: { findFirst: async () => world.move },
        deployment: {
            findUnique: async () => ({ imageTag: "polaris-release/shop:abc", imageKept: true })
        }
    }
}));
vi.mock("@polaris/deploy", () => ({ isReleaseImage: () => true }));
vi.mock("@/lib/server-status", () => ({
    probeTcp: async (address: string) => ({
        latencyMs: 1,
        detail: world.silent.has(address) ? "No answer" : null
    })
}));
vi.mock("@/lib/server-moves/service", () => ({
    startOnStandby: async (input: Row) => world.started.push(input),
    targetFor: async () => null
}));
vi.mock("@/lib/server-moves/image", () => ({
    copyImage: async (from: { id: string }, to: { id: string }, _owner: string, image: string) => {
        if (world.silent.has(to.id)) throw new Error("no route to host");
        world.images.set(to.id, [...(world.images.get(to.id) ?? []), `${image} from ${from.id}`]);
        return true;
    }
}));
vi.mock("@/lib/server-moves/names", () => ({
    planNames: async () => [{ hostname: "shop.test", how: "cloudflare", to: "x", ttl: 60 }],
    restoreLifetimes: async () => undefined
}));
vi.mock("@/lib/server-moves/neighbors", () => ({ neighborsOf: async () => world.beside }));
vi.mock("@/lib/deploy-audit", () => ({ recordDeployAudit: async () => undefined }));
vi.mock("@/lib/notifications/operators", () => ({
    notifyOperators: async ({ level }: { level: string }) => void world.told.push(level)
}));

const { sweepStandbys, carryLifetimes } = await import("@/lib/server-moves/standby");

const MINUTE = 60_000;
const T0 = Date.parse("2026-12-29T10:00:00Z");

beforeEach(() => {
    world.beside = [];
    world.app = {
        id: "app",
        name: "Shop",
        targetId: "home",
        target: HOME,
        sourceType: "git",
        volumes: [],
        currentDeploymentId: "dep",
        desiredState: "running",
        asleepSince: null,
        environment: { project: { ownerId: "owner", orgId: null } }
    };
    world.row = {
        id: "row",
        applicationId: "app",
        ownerId: "owner",
        actorId: null,
        targetId: "spare",
        target: SPARE,
        imageTag: "polaris-release/shop:abc",
        checkedAt: new Date(T0),
        missedSince: null,
        names: null,
        error: null
    };
    world.move = null;
    world.silent = new Set();
    world.images = new Map();
    world.started = [];
    world.told = [];
});

const down = () => world.silent.add(HOME.host.address);

describe("a server that stops answering", () => {
    it("starts the service on the backup after a minute, not before", async () => {
        down();
        await sweepStandbys(T0);
        await sweepStandbys(T0 + MINUTE / 2);
        expect(world.started).toEqual([]);
        await sweepStandbys(T0 + MINUTE);
        expect(world.started).toMatchObject([
            { id: "app", from: { id: "home", label: "Madrid" }, to: { id: "spare", label: "Paris" } }
        ]);
    });

    it("forgets a silence that ended", async () => {
        down();
        await sweepStandbys(T0);
        world.silent.clear();
        await sweepStandbys(T0 + MINUTE / 2);
        expect(world.row.missedSince).toBeNull();
        down();
        await sweepStandbys(T0 + MINUTE);
        expect(world.started).toEqual([]);
    });

    it("starts nothing when it is Polaris that hears nobody", async () => {
        down();
        world.silent.add(SPARE.host.address);
        await sweepStandbys(T0);
        await sweepStandbys(T0 + 2 * MINUTE);
        expect(world.started).toEqual([]);

        // The backup is Polaris's own server, which always answers itself.
        world.row = { ...world.row, targetId: "here", target: HERE };
        for (const address of ["1.1.1.1", "8.8.8.8", "9.9.9.9"]) world.silent.add(address);
        await sweepStandbys(T0 + 3 * MINUTE);
        expect(world.started).toEqual([]);
        world.silent.delete("8.8.8.8");
        await sweepStandbys(T0 + 4 * MINUTE);
        expect(world.started).toHaveLength(1);
    });

    it("leaves a stopped service, and one already on its way, alone", async () => {
        down();
        world.row.missedSince = new Date(T0 - 5 * MINUTE);
        world.app.desiredState = "stopped";
        await sweepStandbys(T0);
        world.app.desiredState = "running";
        world.move = { openKey: "app", state: "releasing", toTargetId: "spare" };
        await sweepStandbys(T0);
        expect(world.started).toEqual([]);
    });

    it("says once that it did not start there, and tries again later", async () => {
        down();
        world.row.missedSince = new Date(T0);
        const at = new Date(T0 + 2 * MINUTE);
        world.move = { openKey: null, lost: true, state: "failed", toTargetId: "spare", createdAt: at, updatedAt: at };
        await sweepStandbys(T0 + 3 * MINUTE);
        await sweepStandbys(T0 + 4 * MINUTE);
        expect(world.told).toEqual(["danger"]);
        expect(world.started).toEqual([]);
        await sweepStandbys(T0 + 7 * MINUTE);
        expect(world.started).toHaveLength(1);
    });
});

describe("afterwards", () => {
    it("takes the server it came from as the next backup, and says so", async () => {
        world.app = { ...world.app, targetId: "spare", target: SPARE };
        world.row.missedSince = new Date(T0);
        world.move = {
            openKey: "app",
            lost: true,
            state: "settling",
            fromTargetId: "home",
            fromLabel: "Madrid",
            toTargetId: "spare",
            toLabel: "Paris",
            switchedAt: new Date(T0)
        };
        await sweepStandbys(T0);
        expect(world.row).toMatchObject({
            targetId: "home",
            imageTag: null,
            missedSince: null,
            tookOverFrom: "Madrid"
        });
        expect(world.told).toEqual(["warning"]);
    });
});

describe("being ready", () => {
    it("carries each new release there, once", async () => {
        world.row.imageTag = "polaris-release/shop:old";
        await sweepStandbys(T0);
        await vi.waitFor(() => expect(world.row.imageTag).toBe("polaris-release/shop:abc"));
        await sweepStandbys(T0 + MINUTE);
        expect(world.images.get("spare")).toEqual(["polaris-release/shop:abc from home"]);
    });

    it("says when the backup cannot be reached", async () => {
        world.silent.add("spare");
        world.row.checkedAt = null;
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        await sweepStandbys(T0);
        await vi.waitFor(() => expect(world.row.error).toBe("standby-away"));
    });

    it("stops counting on one that keeps files on its server", async () => {
        world.app.volumes = [{ id: "v" }];
        down();
        world.row.missedSince = new Date(T0 - 5 * MINUTE);
        await sweepStandbys(T0);
        expect(world.row).toMatchObject({ error: "files", missedSince: null });
        expect(world.started).toEqual([]);
    });

    it("does not start one apart from the database it talks to", async () => {
        world.beside = ["Orders"];
        world.row.checkedAt = null;
        await sweepStandbys(T0);
        await vi.waitFor(() => expect(world.row.error).toBe("neighbors"));
        down();
        await sweepStandbys(T0 + MINUTE);
        await sweepStandbys(T0 + 5 * MINUTE);
        expect(world.started).toEqual([]);
    });

    it("remembers the lifetime a record had before it was first shortened", () => {
        const name = { hostname: "a.test", how: "cloudflare" as const, to: "x", ttl: 60 };
        expect(carryLifetimes([name], [{ ...name, ttl: 300 }])[0]?.ttl).toBe(300);
        expect(carryLifetimes([name], [])[0]?.ttl).toBe(60);
    });
});

it("refuses what another server could not run alone", () => {
    const app = { sourceType: "git", targetId: "home", target: HOME, volumes: [], standby: SPARE };
    expect(standbyRefusal(app)).toBeNull();
    expect(standbyRefusal({ ...app, target: HERE })).toBe("polaris-server");
    expect(standbyRefusal({ ...app, sourceType: "compose" })).toBe("compose-file");
    expect(standbyRefusal({ ...app, standby: HOME })).toBe("same-server");
    expect(shouldTakeOver({ missedSince: null, failedAt: null, now: T0 })).toBe(false);
});
