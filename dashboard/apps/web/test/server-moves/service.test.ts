/**
 * A service moving to another server, through the worker and the two moments the
 * deploy pipeline asks about, with the servers and the database made up: what is
 * stopped, what is started again when it fails, and who the service is at each step.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDeployPlan, RuntimeContext, RuntimePorts } from "@polaris/deploy";

type Row = Record<string, unknown>;

const APP = "0190a000-0000-7000-8000-000000000001";
const world = vi.hoisted(() => ({
    /** What it talks to on its own server. */
    beside: [] as string[],
    /** The server a private path could not reach. */
    noPath: "",
    /** Where its callers were last sent. */
    answered: "",
    /** No way between the two servers to hold visitors on. */
    noFront: false,
    /** Servers whose edge did not take its routes. */
    unreached: [] as string[],
    /** The way there broke before it was needed. */
    frontBroke: false,
    /** Its domains. */
    domains: [] as Record<string, unknown>[],
    /** Who hands visitors over, as asked. */
    edges: [] as string[],
    /** A server with one of its callers is away. */
    callerAway: false,
    /** Its addresses were led to the new server. */
    led: false,
    app: {} as Record<string, unknown>,
    move: null as Record<string, unknown> | null,
    deployment: null as Record<string, unknown> | null,
    log: [] as string[],
    held: [] as string[],
    away: "" as string,
    startFails: false,
    /** Servers that have the running release's image. */
    holds: [] as string[],
    ran: undefined as unknown,
    onDeploy: (async () => undefined) as () => Promise<void>
}));

/** Whether a row answers the parts of a Prisma `where` these queries use. */
function matches(row: Row | null, where: Row): boolean {
    if (!row) return false;
    return Object.entries(where).every(([key, wanted]) => {
        if (key === "OR") return (wanted as Row[]).some((one) => matches(row, one));
        const value = row[key] ?? null;
        if (wanted === null || typeof wanted !== "object") return value === (wanted ?? null);
        if ("in" in wanted) return (wanted as { in: unknown[] }).in.includes(value);
        if ("lt" in wanted) return value !== null && (value as Date) < (wanted as { lt: Date }).lt;
        return true;
    });
}

vi.mock("@polaris/db", () => {
    const serverMove = {
        findUnique: async ({ where }: { where: Row }) =>
            matches(world.move, where) ? { ...world.move } : null,
        findFirst: async ({ where }: { where: Row }) =>
            matches(world.move, where) ? { ...world.move } : null,
        findMany: async ({ where }: { where: Row }) =>
            matches(world.move, where) ? [{ ...world.move }] : [],
        create: async ({ data }: { data: Row }) => {
            if (world.move && world.move.openKey === data.openKey) throw new Error("unique");
            world.move = {
                ...EMPTY_MOVE,
                ...data,
                id: "move-1",
                createdAt: new Date(),
                updatedAt: new Date()
            };
            return { id: "move-1" };
        },
        update: async ({ data }: { data: Row }) => Object.assign(world.move as Row, data),
        updateMany: async ({ where, data }: { where: Row; data: Row }) => {
            // Prisma sends no update that sets nothing, and says it changed none.
            if (Object.keys(data).length === 0) return { count: 0 };
            if (!matches(world.move, where)) return { count: 0 };
            Object.assign(world.move as Row, data);
            return { count: 1 };
        }
    };
    const target = (id: string) => ({
        id,
        name: id,
        kind: "remote",
        hostId: `${id}-host`,
        runtime: "compose",
        host: { name: id, address: "192.0.2.1" }
    });
    const prisma: Record<string, unknown> = {
        serverMove,
        application: {
            findFirst: async () => ({ ...world.app }),
            findUnique: async () => ({ ...world.app }),
            update: async ({ data }: { data: Row }) => Object.assign(world.app, data)
        },
        host: { findFirst: async () => ({ id: "new-host", name: "new" }) },
        deployTarget: {
            findUnique: async ({ where }: { where: { id: string } }) => target(where.id)
        },
        deployment: {
            count: async () => 0,
            findUnique: async ({ where }: { where: { id: string } }) =>
                where.id === "dep-new"
                    ? world.deployment
                    : { id: where.id, imageKept: world.holds.length > 0, imageTag: "polaris-release/shop:0123456789ab" },
            updateMany: async () => ({ count: 1 })
        },
        storageMove: { count: async () => 0 },
        volume: { updateMany: async () => ({ count: 1 }) },
        domain: {
            deleteMany: async () => ({ count: 0 }),
            findMany: async () => world.domains
        },
        $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma)
    };
    return { prisma };
});

const EMPTY_MOVE: Row = {
    state: "queued",
    names: null,
    copied: "{}",
    copiedBytes: null,
    totalBytes: null,
    stopped: null,
    stoppedAt: null,
    switchedAt: null,
    finishedAt: null,
    deploymentId: null,
    front: null,
    error: null,
    leaseUntil: null,
    leaseToken: null
};

const running = new Map<string, boolean>();
vi.mock("@/lib/deploy/runtime", () => ({
    getPorts: async (target: { id: string }) => {
        if (world.away === target.id) throw new Error("no route to host");
        return {
            releaseContainers: async () =>
                target.id === "old"
                    ? [{ name: "shop", project: "shop", running: running.get("shop") }]
                    : [],
            inspect: async (name: string) => ({
                State: { Status: running.get(name) ? "running" : "exited" }
            }),
            container: async (name: string, action: string) => {
                if (action === "start" && world.startFails) throw new Error("no answer");
                world.log.push(`${action} ${name} on ${target.id}`);
                running.set(name, action === "start");
            },
            hasImage: async () => world.holds.includes(target.id),
            composeUp: async () => undefined,
            composeDown: async () => undefined,
            dispose: async () => undefined
        };
    }
}));
vi.mock("@/lib/deploy-service", () => ({
    deployApplication: async (...args: unknown[]) => {
        world.ran = args[4];
        world.deployment = {
            trigger: "move",
            deployableId: APP,
            targetId: "new",
            status: "deploying"
        };
        void world.onDeploy();
        return "dep-new";
    },
    setApplicationServer: vi.fn(),
    stopApplicationOnTarget: async (_app: string, _owner: string, target: string) => {
        world.log.push(`remove from ${target}`);
    },
    containerPortOf: () => 3000,
    syncAppRoutes: async () => {
        if (world.move?.front === "on") world.log.push("visitors to new");
        else if (world.move?.state === "rolling-back") world.log.push("visitors back to old");
        return { unreachedHosts: new Set(world.unreached) };
    }
}));
vi.mock("@/lib/server-moves/copy", async (load) => ({
    ...(await load<typeof import("@/lib/server-moves/copy")>()),
    copyPass: async () => {
        world.log.push(`copy while ${running.get("shop") ? "running" : "stopped"}`);
        return { since: 5, sentBytes: 0 };
    },
    finalCopy: async () => {
        world.log.push(`last copy while ${running.get("shop") ? "running" : "stopped"}`);
    }
}));
vi.mock("@/lib/server-moves/names", () => ({
    planNames: async (_input: unknown, onlyLook?: boolean) => {
        if (!onlyLook) return [];
        return [
            { hostname: "shop.example.com", how: "manual", to: "192.0.2.7", ttl: 60 },
            { hostname: "old.sslip.io", how: "replaced", to: null, ttl: 0 },
            { hostname: "here.example.com", how: "cloudflare", to: "192.0.2.7", ttl: 60 }
        ];
    },
    lowerWaitMs: () => 0,
    moveNames: async () => {
        world.led = true;
        return { names: [], added: false };
    },
    restoreLifetimes: async () => undefined,
    dropReplaced: async () => undefined
}));
vi.mock("@/lib/deploy/releases", () => ({
    serviceRef: () => ({ project: "shop", name: "shop" }),
    currentReleaseRef: async () => ({ project: "shop", name: "shop" })
}));
vi.mock("@/lib/deploy-target-service", () => ({
    getOrCreateHostTarget: async () => ({ id: "new", name: "new", kind: "remote", runtime: "compose" }),
    getOrCreateLocalTarget: async () => ({ id: "local", name: "", kind: "local", runtime: "compose" })
}));
vi.mock("@/lib/deploy-volume-service", () => ({
    volumeMountSource: () => ({ kind: "volume", source: "shop_data" })
}));
vi.mock("@/lib/apps/install-duplicate", () => ({ volumeAt: () => "shop_data" }));
vi.mock("@/lib/private-paths/find", () => ({ neighborsOf: async () => world.beside }));
vi.mock("@/lib/private-paths/service", () => {
    class PathFailed extends Error {
        public constructor(public readonly server: string) {
            super(server);
        }
    }
    return {
        PathFailed,
        openForMove: async () => {
            if (world.noPath) throw new PathFailed(world.noPath);
        },
        openBeforeStart: async () => undefined,
        openFront: async (input: { edges: string[] }) => {
            if (world.noFront) throw new PathFailed("new");
            world.edges = input.edges;
        },
        answerThroughFront: async () => {
            if (world.frontBroke) throw new PathFailed("new");
        },
        closeFront: async () => {
            world.log.push("way closed");
        },
        answerAfterMove: async (_app: unknown, target: string) => {
            if (world.callerAway) throw new PathFailed("caller-server");
            world.answered = target;
        }
    };
});
vi.mock("@/lib/deploy-audit", () => ({ recordDeployAudit: async () => undefined }));
vi.mock("@/lib/deploy/file-access", () => ({ refreshFileAccess: async () => undefined }));
vi.mock("@/lib/storage-moves/hold", () => ({ storageHeld: () => false }));

const service = await import("@/lib/server-moves/service");
const hooks = await import("@/lib/server-moves/hooks");
const { heldForCopy } = await import("@/lib/apps/install-copy-hold");

const start = () =>
    service.startServerMove({
        applicationId: APP,
        ownerId: "owner",
        actorId: "actor",
        serverId: "new-host"
    });

/** The deploy pipeline's half: ask for the files, start the containers, promote. */
async function deployNew(options: { startFails?: boolean } = {}): Promise<void> {
    const composeUp = async () => {
        if (options.startFails) throw new Error("port taken");
        world.log.push("start on new");
    };
    const ctx = {
        log: () => undefined,
        ports: { composeUp } as unknown as RuntimePorts
    } as unknown as RuntimeContext;
    const plan = { ref: { project: "shop" } } as unknown as AppDeployPlan;
    try {
        const ready = await hooks.filesMovedBeforeUp("dep-new", plan, ctx);
        await ready.ports.composeUp({ project: "shop" } as never);
        await hooks.takeOver("dep-new");
        Object.assign(world.deployment as Row, { status: "running" });
    } catch (error) {
        Object.assign(world.deployment as Row, {
            status: "failed",
            error: error instanceof Error ? error.message : ""
        });
    }
}

const reaches = (state: string) =>
    vi.waitFor(() => expect(world.move).toMatchObject({ state, leaseToken: null }), 20_000);

beforeEach(() => {
    world.beside = [];
    world.noPath = "";
    world.noFront = false;
    world.frontBroke = false;
    world.unreached = [];
    world.domains = [];
    world.edges = [];
    world.callerAway = false;
    world.led = false;
    world.answered = "";
    world.app = {
        id: APP,
        targetId: "old",
        currentDeploymentId: "dep-old",
        desiredState: "running",
        sourceType: "image",
        slug: "shop",
        target: { id: "old", runtime: "compose", host: { name: "old" } },
        environment: { project: { slug: "shop", ownerId: "owner", orgId: null } },
        volumes: [{ id: "vol", name: "data", mountPath: "/data", kind: "local" }]
    };
    world.move = null;
    world.deployment = null;
    world.log = [];
    world.away = "";
    world.holds = [];
    world.ran = undefined;
    world.startFails = false;
    world.onDeploy = () => deployNew();
    running.clear();
    running.set("shop", true);
});

describe("moving a running service", () => {
    it("copies it while it runs, stops it for the last files, and switches once it is up", async () => {
        expect(await start()).toEqual({ id: "move-1" });
        await reaches("settling");
        expect(world.log).toEqual([
            "copy while running",
            "visitors to new",
            "stop shop on old",
            "last copy while stopped",
            "start on new"
        ]);
        expect(world.app).toMatchObject({ targetId: "new", currentDeploymentId: "dep-new" });
        // The hold on starting it went with the switch.
        expect(heldForCopy(APP)).toBe(false);
        expect(world.log).not.toContain("remove from old");
    });

    it("never stops one that keeps no files", async () => {
        world.app.volumes = [];
        await start();
        await reaches("settling");
        expect(world.log).toEqual(["start on new"]);
        // Its old copy keeps answering whoever DNS still leads there.
        expect(await hooks.leavingCopies()).toEqual([
            { applicationId: APP, targetId: "old", deploymentId: "dep-old" }
        ]);
    });

    it("sends its callers to the new copy before the old one goes", async () => {
        await start();
        await reaches("settling");
        expect(world.answered).toBe("new");
        expect(world.log).not.toContain("remove from old");
    });

    it("leads visitors to the new copy while a caller's server is away", async () => {
        world.callerAway = true;
        await start();
        await reaches("settling");
        await vi.waitFor(() => expect(world.led).toBe(true));
        await service.finishServerMove(APP, "owner");
        await vi.waitFor(() => expect(world.move?.leaseToken).toBeNull());
        expect(world.log).not.toContain("remove from old");
        expect(world.move).toMatchObject({ state: "settling" });
    });

    it("is not touched when what it uses cannot be reached from there", async () => {
        world.noPath = "db-server";
        await start();
        await reaches("failed");
        expect(world.log).toEqual(["remove from new"]);
        expect(running.get("shop")).toBe(true);
        const view = await service.serverMoveView(APP, "owner");
        expect(view?.problem).toEqual({ code: "private-path", detail: "db-server" });
    });

    it("starts the old copy again when the new one does not come up", async () => {
        world.onDeploy = () => deployNew({ startFails: true });
        await start();
        await reaches("failed");
        expect(world.log).toEqual([
            "copy while running",
            "visitors to new",
            "stop shop on old",
            "last copy while stopped",
            "start shop on old",
            "visitors back to old",
            "way closed",
            "remove from new"
        ]);
        expect(running.get("shop")).toBe(true);
        expect(world.app).toMatchObject({ targetId: "old", currentDeploymentId: "dep-old" });
        const view = await service.serverMoveView(APP, "owner");
        expect(view?.problem).toEqual({ code: "release", detail: "port taken" });
        expect(heldForCopy(APP)).toBe(false);
    });

    it("keeps trying to start the old copy while its server does not answer", async () => {
        world.onDeploy = () => deployNew({ startFails: true });
        world.startFails = true;
        await start();
        await reaches("rolling-back");
        expect(running.get("shop")).toBe(false);
        world.startFails = false;
        expect(await service.sweepServerMoves()).toEqual({ resumed: 1 });
        await reaches("failed");
        expect(running.get("shop")).toBe(true);
    });

    it("moves a service stopped during the copy without starting it", async () => {
        world.app.desiredState = "stopped";
        running.set("shop", false);
        await start();
        await reaches("settling");
        expect(world.deployment).toBeNull();
        expect(world.app).toMatchObject({ targetId: "new", currentDeploymentId: null });
    });
});

describe("visitors of a service with files", () => {
    it("are handed to the new server before the old copy stops", async () => {
        await start();
        await reaches("settling");
        expect(world.log.filter((line) => line !== "visitors to new" || world.log.indexOf(line) < 3)).toEqual([
            "copy while running",
            "visitors to new",
            "stop shop on old",
            "last copy while stopped",
            "start on new"
        ]);
        // The old server's edge goes on sending whoever DNS still leads there.
        expect(await hooks.leavingCopies()).toEqual([
            { applicationId: APP, targetId: "old", deploymentId: "dep-old" }
        ]);
        expect((await service.serverMoveView(APP, "owner"))?.holds).toBe(true);
    }, 30_000);

    it("get the old copy back first, and then their way to it", async () => {
        world.onDeploy = () => deployNew({ startFails: true });
        await start();
        await reaches("failed");
        expect(world.log.slice(-4)).toEqual([
            "start shop on old",
            "visitors back to old",
            "way closed",
            "remove from new"
        ]);
        expect(world.move).toMatchObject({ front: null });
    }, 30_000);

    it("keep a service that is still up when the way broke meanwhile", async () => {
        world.frontBroke = true;
        await start();
        await reaches("failed");
        expect(world.log).not.toContain("stop shop on old");
        expect(running.get("shop")).toBe(true);
        expect((await service.serverMoveView(APP, "owner"))?.problem?.code).toBe("private-path");
    }, 30_000);

    it("keep the old copy when its server's edge did not take the new route", async () => {
        world.unreached = ["old-host"];
        await start();
        await reaches("failed");
        expect(world.log).not.toContain("stop shop on old");
        expect(running.get("shop")).toBe(true);
        expect((await service.serverMoveView(APP, "owner"))?.problem?.code).toBe("old-server-away");
    }, 30_000);

    it("are handed over by Polaris's edge too when it serves its addresses", async () => {
        world.domains = [{ servedBy: "polaris", targetPort: 3000 }];
        await start();
        await reaches("settling");
        expect(world.edges).toEqual(["old", "local"]);
    }, 30_000);

    it("are never turned away: a service whose servers cannot reach each other stays", async () => {
        world.noFront = true;
        await start();
        await reaches("failed");
        expect(world.log).not.toContain("stop shop on old");
        expect(running.get("shop")).toBe(true);
        expect((await service.serverMoveView(APP, "owner"))?.problem).toMatchObject({
            code: "no-wait",
            detail: "new"
        });
    });
});

describe("what a move would be like", () => {
    const ahead = () =>
        service.serverMoveForecast({ applicationId: APP, ownerId: "owner", serverId: "new-host" });

    it("tells a wait from nothing to notice, and which records are left to somebody", async () => {
        expect(await ahead()).toEqual({
            cut: "waits",
            manual: [{ hostname: "shop.example.com", to: "192.0.2.7" }],
            replaced: ["old.sslip.io"]
        });
        world.app.volumes = [];
        expect(await ahead()).toMatchObject({ cut: "none" });
        world.app.desiredState = "stopped";
        expect(await ahead()).toMatchObject({ cut: "stopped" });
    });

    it("says what would refuse it, and starts nothing", async () => {
        world.beside = ["cache"];
        expect(await ahead()).toEqual({ refused: "neighbors", detail: "cache" });
        expect(world.move).toBeNull();
        expect(world.log).toEqual([]);
    });
});

describe("a move that was given up", () => {
    beforeEach(() => {
        world.move = {
            ...EMPTY_MOVE,
            id: "move-1",
            applicationId: APP,
            openKey: APP,
            ownerId: "owner",
            toTargetId: "new",
            fromTargetId: "old",
            state: "rolling-back"
        };
        world.deployment = {
            trigger: "move",
            deployableId: APP,
            targetId: "new",
            status: "deploying"
        };
    });

    it("neither starts its release nor lets it take the service over", async () => {
        await deployNew();
        expect(world.log).toEqual([]);
        await expect(hooks.takeOver("dep-new")).rejects.toThrow("has ended");
        expect(world.app).toMatchObject({ targetId: "old", currentDeploymentId: "dep-old" });
    });

    it("leaves an ordinary release alone", async () => {
        Object.assign(world.deployment as Row, { trigger: "manual" });
        await hooks.takeOver("dep-new");
        expect(world.app).toMatchObject({ targetId: "old" });
    });
});

describe("what is refused", () => {
    it.each([
        ["old", "old-server-away"],
        ["new", "new-server-away"]
    ])("with the %s server away", async (away, refused) => {
        world.away = away;
        expect(await start()).toEqual({ refused });
        expect(world.move).toBeNull();
    });

    it("a second move, and a deploy in the middle of one", async () => {
        world.move = { ...EMPTY_MOVE, openKey: APP, state: "copying" };
        expect(await start()).toEqual({ refused: "busy" });
        await expect(hooks.refuseWhileMoving(APP)).rejects.toThrow();
        world.move.state = "settling";
        await expect(hooks.refuseWhileMoving(APP)).resolves.toBeUndefined();
    });
});

it("takes the old copy down at once when asked to", async () => {
    world.app.volumes = [];
    await start();
    await reaches("settling");
    expect(await service.finishServerMove(APP, "somebody-else")).toBe(false);
    expect(await service.finishServerMove(APP, "owner")).toBe(true);
    await reaches("finished");
    expect(world.log.at(-1)).toBe("remove from old");
    expect(world.move).toMatchObject({ openKey: null });
});

describe("a service whose server went down", () => {
    const takeOver = () =>
        service.startOnStandby({
            id: APP,
            ownerId: "owner",
            actorId: null,
            currentDeploymentId: "dep-old",
            from: { id: "old", label: "old" },
            to: { id: "new", label: "new" }
        });

    it("starts on its backup from the image that is there, asking nothing of the old one", async () => {
        world.app = { ...world.app, volumes: [] };
        world.away = "old";
        world.holds = ["new"];
        world.onDeploy = () => deployNew();
        expect(await takeOver()).toBe(true);
        await vi.waitFor(() => expect(world.move?.state).toBe("settling"), { timeout: 10_000 });
        // What is left there is taken down once somebody can reach it.
        await service.finishServerMove(APP, "owner");
        await vi.waitFor(() => expect(world.move?.state).toBe("finished"), { timeout: 4_000 });
        expect(world.ran).toMatchObject({ kind: "move", imageTag: "polaris-release/shop:0123456789ab" });
        expect(world.app.targetId).toBe("new");
        // Only started there: nothing was stopped or copied on the way.
        expect(world.log).toEqual(["start on new", "remove from old"]);
    }, 15_000);

    it("does not start twice", async () => {
        world.app = { ...world.app, volumes: [] };
        world.holds = ["new"];
        world.onDeploy = async () => undefined;
        expect(await takeOver()).toBe(true);
        expect(await takeOver()).toBe(false);
    });
});
