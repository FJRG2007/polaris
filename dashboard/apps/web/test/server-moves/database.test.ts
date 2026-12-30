/**
 * A database moving to another server, through the worker, with the servers made up:
 * who answers at each step, and that no failure leaves two of them answering or drops
 * what the new one has already taken.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const DB = "0190a000-0000-7000-8000-00000000000d";
const world = vi.hoisted(() => ({
    db: null as Record<string, any> | null,
    move: null as Record<string, any> | null,
    log: [] as string[],
    /** Containers running, as `name@server`. */
    up: new Set<string>(),
    away: "",
    /** Servers that are one machine connected twice. */
    sameMachine: false,
    processors: {} as Record<string, string>,
    noFront: false,
    /** What the deploy on the new server says, and what it does there. */
    deploy: (async () => null) as () => Promise<string | null>,
    answers: true,
    working: 0,
    grace: undefined as number | undefined,
    beside: [] as string[],
    /** What the new server's own copy does: follows, or not; still close at the switch;
     *  has everything once the old one stopped. */
    follows: false,
    close: true,
    whole: true
}));

function matches(row: Row | null, where: Row): boolean {
    if (!row) return false;
    return Object.entries(where).every(([key, wanted]) => {
        if (key === "OR") return (wanted as Row[]).some((one) => matches(row, one));
        const value = row[key] ?? null;
        if (wanted === null || typeof wanted !== "object") return value === (wanted ?? null);
        if ("in" in wanted) return wanted.in.includes(value);
        if ("lt" in wanted) return value !== null && value < wanted.lt;
        return true;
    });
}

vi.mock("@polaris/db", () => {
    const read = async ({ where }: Row) => (matches(world.move, where) ? { ...world.move } : null);
    return {
        prisma: {
            serverMove: {
                findUnique: read,
                findFirst: read,
                findMany: async (query: Row) => [await read(query)].filter(Boolean),
                create: async ({ data }: Row) => {
                    if (world.move?.openKey === data.openKey) throw new Error("unique");
                    world.move = {
                        state: "queued",
                        copied: "{}",
                        stopped: null,
                        stoppedAt: null,
                        switchedAt: null,
                        front: null,
                        error: null,
                        leaseUntil: null,
                        leaseToken: null,
                        ...data,
                        id: "move-1",
                        updatedAt: new Date()
                    };
                    return { id: "move-1" };
                },
                update: async ({ data }: Row) => Object.assign(world.move!, data),
                updateMany: async ({ where, data }: Row) => {
                    // Prisma sends no update that sets nothing, and says it changed none.
                    if (Object.keys(data).length === 0) return { count: 0 };
                    if (!matches(world.move, where)) return { count: 0 };
                    Object.assign(world.move!, data);
                    return { count: 1 };
                }
            },
            managedDatabase: {
                findUnique: async () => (world.db ? { ...world.db } : null),
                update: async ({ data }: Row) => Object.assign(world.db!, data),
                updateMany: async ({ data }: Row) => {
                    if (data.targetId) world.log.push(`it is the one on ${data.targetId}`);
                    Object.assign(world.db!, data);
                    return { count: 1 };
                }
            },
            databaseOperation: { count: async () => world.working },
            deployment: { count: async () => 0 },
            deployTarget: {
                findUnique: async ({ where }: Row) => ({
                    id: where.id,
                    kind: "remote",
                    hostId: `${where.id}-host`,
                    runtime: "compose",
                    host: { name: where.id, address: "192.0.2.1" }
                })
            },
            host: { findFirst: async () => ({ id: "new-host", name: "new" }) }
        }
    };
});
vi.mock("@/lib/deploy/runtime", () => ({
    getPorts: async (target: { id: string }) => {
        if (world.away === target.id) throw new Error("no route to host");
        const at = (name: string) => `${name}@${target.id}`;
        return {
            releaseContainers: async () => [],
            inspect: async (name: string) => ({
                Id: world.sameMachine ? "one" : `${name}-${target.id}`,
                State: { Status: world.up.has(at(name)) ? "running" : "exited" }
            }),
            container: async (name: string, action: string, grace?: number) => {
                if (action === "stop") world.grace = grace;
                world.log.push(`${action} on ${target.id}`);
                if (action === "start") world.up.add(at(name));
                else world.up.delete(at(name));
            },
            runIn: async (_name: string, argv: string[]) => {
                if (argv[0] === "psql") world.log.push(argv.at(-1)!);
                return { code: 0, output: `${world.processors[target.id] ?? "x86_64"}\n` };
            },
            hasImage: async () => false,
            pull: async () => void world.log.push(`image on ${target.id}`),
            composeUp: async () => undefined,
            composeDown: async (project: string) => {
                // Only a database that is there goes; the copy's own helpers are not told.
                if (!project.startsWith("polaris-db-") || world.move!.state === "copying") return;
                if (world.move!.state === "releasing") return;
                world.log.push(`gone from ${target.id}`);
                world.up.delete(at("db"));
            },
            dispose: async () => undefined
        };
    }
}));
vi.mock("@/lib/server-moves/follow", async () => {
    const { MoveFailed } = await import("@/lib/server-moves/service");
    return {
        follow: async () => {
            if (world.follows) world.log.push("new follows old");
            return world.follows;
        },
        isClose: async () => world.close,
        startReader: async () => undefined,
        stopBeingFollowed: async () => void world.log.push("nobody follows old"),
        finishFollowing: async () => {
            world.log.push(`last changes, ${world.up.has("db@old") ? "running" : "stopped"}`);
            if (!world.whole)
                throw new MoveFailed({ code: "copy", detail: "the last changes did not arrive" });
        }
    };
});
vi.mock("@/lib/database-service", () => ({
    followerCommand: () => ["postgres"],
    deployDatabaseAndWait: async (_id: string, _owner: string, _user: string, options: Row) => {
        expect(options.moving).toBe(true);
        world.log.push(`deploy on ${world.db!.targetId}`);
        return world.deploy();
    }
}));
vi.mock("@/lib/database-ops/ops", () => ({
    instanceContext: async () => ({
        container: "db",
        ownerId: "owner",
        target: { id: world.db!.targetId },
        admin: { username: "app", password: "fixture", database: "app" }
    }),
    withPorts: async (context: Row, work: (ports: unknown) => Promise<unknown>) => {
        const { getPorts } = await import("@/lib/deploy/runtime");
        return work(await getPorts(context.target, "owner"));
    },
    waitReady: async () => {
        if (!world.answers) throw new Error("no answer");
    }
}));
vi.mock("@/lib/server-moves/copy", async (load) => ({
    ...(await load<typeof import("@/lib/server-moves/copy")>()),
    copyPass: async () => {
        world.log.push(`copy, ${world.up.has("db@old") ? "running" : "stopped"}`);
        return { since: 5, sentBytes: 0 };
    },
    finalCopy: async () => {
        world.log.push(`last copy, ${world.up.has("db@old") ? "running" : "stopped"}`);
    }
}));
vi.mock("@/lib/deploy-service", () => ({}));
vi.mock("@/lib/server-moves/names", () => ({}));
vi.mock("@/lib/deploy/releases", () => ({}));
vi.mock("@/lib/deploy-target-service", () => ({
    getOrCreateHostTarget: async () => ({ id: "new", kind: "remote", runtime: "compose" }),
    getOrCreateLocalTarget: async () => ({ id: "local", kind: "local", runtime: "compose" })
}));
vi.mock("@/lib/deploy-volume-service", () => ({ volumeMountSource: () => ({}) }));
vi.mock("@/lib/apps/install-duplicate", () => ({ volumeAt: () => "postgres-data" }));
vi.mock("@/lib/private-paths/find", () => ({ neighborsOf: async () => world.beside }));
vi.mock("@/lib/private-paths/service", () => {
    class PathFailed extends Error {}
    return {
        PathFailed,
        openForMove: async () => undefined,
        openFront: async () => {
            if (world.noFront) throw new PathFailed("new");
        },
        answerThroughFront: async () => void world.log.push("callers wait at new"),
        closeFront: async () => void world.log.push("callers back to old"),
        answerAfterMove: async (_db: unknown, target: string) =>
            void world.log.push(`callers led to ${target}`)
    };
});
vi.mock("@/lib/deploy-audit", () => ({ recordDeployAudit: async () => undefined }));
vi.mock("@/lib/deploy/file-access", () => ({ refreshFileAccess: async () => undefined }));
vi.mock("@/lib/storage-moves/hold", () => ({ storageHeld: () => false }));

const { startDatabaseMove } = await import("@/lib/server-moves/database");
const service = await import("@/lib/server-moves/service");
const hooks = await import("@/lib/server-moves/hooks");

const start = () =>
    startDatabaseMove({ databaseId: DB, ownerId: "owner", actorId: "actor", serverId: "new-host" });
const reaches = (state: string) =>
    vi.waitFor(() => expect(world.move).toMatchObject({ state, leaseToken: null }), 20_000);
/** It came up on the new server. */
const comesUp = async () => {
    world.up.add("db@new");
    return null;
};
const problem = async () => (await service.serverMoveView(DB, "owner"))?.problem;

beforeEach(() => {
    Object.assign(world, {
        move: null,
        log: [],
        up: new Set(["db@old"]),
        away: "",
        sameMachine: false,
        processors: {},
        noFront: false,
        deploy: comesUp,
        answers: true,
        working: 0,
        grace: undefined,
        beside: [],
        follows: false,
        close: true,
        whole: true,
        db: {
            id: DB,
            name: "orders",
            engine: "postgres",
            version: "17",
            image: "postgres:17",
            provider: "",
            parentId: null,
            topology: "single",
            clusterMasters: null,
            recoveryBase: null,
            pitr: false,
            containerName: "db",
            volumeName: "postgres-data",
            previousVolumeName: "postgres-data-16",
            previousVersion: "16",
            environmentId: "env",
            targetId: "old",
            target: { id: "old", kind: "remote", hostId: "old-host", runtime: "compose" },
            environment: { project: { ownerId: "owner" } }
        }
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("moving a running database", () => {
    it("holds whoever connects before it stops, and only then switches", async () => {
        expect(await start()).toEqual({ id: "move-1" });
        await reaches("finished");
        expect(world.log).toEqual([
            "image on new",
            // Following it was tried and could not be done here.
            "nobody follows old",
            "copy, running",
            "callers wait at new",
            "CHECKPOINT",
            "stop on old",
            "last copy, stopped",
            "it is the one on new",
            "deploy on new",
            "callers led to new",
            "gone from old"
        ]);
        expect([...world.up]).toEqual(["db@new"]);
        // Long enough to write out what it holds in memory.
        expect(world.grace).toBeGreaterThanOrEqual(300);
        // That volume is on the server it left.
        expect(world.db).toMatchObject({ previousVolumeName: null, previousVersion: null });
        expect(world.move).toMatchObject({ kind: "database", openKey: null, error: null });
    });

    it("moves without the wait when the servers cannot see each other", async () => {
        world.noFront = true;
        await start();
        await reaches("finished");
        expect(world.log).not.toContain("callers wait at new");
        expect([...world.up]).toEqual(["db@new"]);
    });

    it("takes the new copy down before the old one starts again", async () => {
        world.deploy = async () => "port taken";
        world.answers = false;
        await start();
        await reaches("failed");
        const undone = world.log.slice(world.log.indexOf("deploy on new") + 1);
        expect(undone).toEqual([
            "gone from new",
            "it is the one on old",
            "start on old",
            "callers back to old"
        ]);
        expect([...world.up]).toEqual(["db@old"]);
        expect(await problem()).toEqual({ code: "release", detail: "port taken", notRestarted: undefined });
        // What it could go back to is still beside it.
        expect(world.db).toMatchObject({ targetId: "old", previousVersion: "16" });
    });

    it("keeps the new copy when it answers though its deploy was given up on", async () => {
        world.deploy = async () => {
            await comesUp();
            return "the deploy did not finish in time";
        };
        await start();
        await reaches("finished");
        expect([...world.up]).toEqual(["db@new"]);
        expect(world.log).not.toContain("start on old");
    });

    it("waits for a new server it lost sight of, and goes on without copying again", async () => {
        world.deploy = async () => {
            world.away = "new";
            world.answers = false;
            return "connection lost";
        };
        await start();
        await vi.waitFor(() => expect(world.log).toContain("deploy on new"), 20_000);
        await reaches("releasing");
        expect(world.log).not.toContain("start on old");
        await expect(hooks.refuseWhileMoving(DB)).rejects.toThrow();

        world.away = "";
        world.answers = true;
        world.deploy = comesUp;
        expect(await service.sweepServerMoves()).toEqual({ resumed: 1 });
        await reaches("finished");
        expect(world.log.filter((line) => line.startsWith("last copy"))).toHaveLength(1);
        expect([...world.up]).toEqual(["db@new"]);
    });

    it("starts the old copy when the new server stays away, and cleans up when it is back", async () => {
        world.deploy = async () => {
            world.away = "new";
            world.answers = false;
            world.up.add("db@new");
            return "connection lost";
        };
        await start();
        await vi.waitFor(() => expect(world.log).toContain("deploy on new"), 20_000);
        await reaches("releasing");
        world.move!.stoppedAt = new Date(Date.now() - 11 * 60_000);
        await service.sweepServerMoves();
        await reaches("rolling-back");
        expect(world.up.has("db@old")).toBe(true);
        expect(world.db!.targetId).toBe("old");

        world.away = "";
        await service.sweepServerMoves();
        await reaches("failed");
        expect([...world.up]).toEqual(["db@old"]);
    });

    it("never copies a machine onto itself", async () => {
        world.sameMachine = true;
        expect(await start()).toEqual({ refused: "same-server" });
        expect(world.log).toEqual([]);
        expect(world.up.has("db@old")).toBe(true);
    });

    it("does not touch it when the other processor could not open its files", async () => {
        world.processors = { new: "aarch64" };
        await start();
        await reaches("failed");
        expect(world.log).not.toContain("stop on old");
        expect(await problem()).toMatchObject({ code: "other-processor" });
    });
});

describe("moving a PostgreSQL the new server follows", () => {
    const copies = () => world.log.filter((line) => line.includes("copy"));

    beforeEach(() => {
        world.follows = true;
    });

    it("copies no files at the switch, only the last changes", async () => {
        await start();
        await reaches("finished");
        expect(world.log).toEqual([
            "image on new",
            "new follows old",
            "callers wait at new",
            "CHECKPOINT",
            "stop on old",
            "last changes, stopped",
            "it is the one on new",
            "deploy on new",
            "callers led to new",
            "gone from old"
        ]);
        expect([...world.up]).toEqual(["db@new"]);
    });

    it("carries the files when the copy fell behind, before anything stops", async () => {
        world.close = false;
        await start();
        await reaches("finished");
        expect(world.log.indexOf("nobody follows old")).toBeLessThan(
            world.log.indexOf("stop on old")
        );
        expect(copies()).toEqual(["copy, running", "last copy, stopped"]);
        expect(world.log).not.toContain("last changes, stopped");
        expect([...world.up]).toEqual(["db@new"]);
    });

    it("goes back to the old one when the last changes do not arrive", async () => {
        world.whole = false;
        await start();
        await reaches("failed");
        expect(world.log).not.toContain("deploy on new");
        expect(world.log.at(-1)).toBe("nobody follows old");
        expect([...world.up]).toEqual(["db@old"]);
        expect(world.db!.targetId).toBe("old");
        expect(await problem()).toMatchObject({ code: "copy" });
    });

    it("starts the old one again when Polaris went away between the two", async () => {
        world.deploy = async () => {
            throw new Error("not reached");
        };
        world.whole = false;
        await start();
        await reaches("failed");
        // As it is left by a restart: stopped, not switched, and nobody working on it.
        world.log = [];
        world.up = new Set();
        Object.assign(world.move!, {
            state: "releasing",
            openKey: DB,
            finishedAt: null,
            error: null,
            stopped: JSON.stringify(["db"]),
            stoppedAt: new Date()
        });
        await service.sweepServerMoves();
        await reaches("failed");
        expect(world.log).toContain("start on old");
        expect(world.log).not.toContain("last changes, stopped");
        expect([...world.up]).toEqual(["db@old"]);
        expect(world.db!.targetId).toBe("old");
    });

    it("is not tried for another engine, nor for one that is stopped", async () => {
        world.db!.engine = "mysql";
        await start();
        await reaches("finished");
        expect(world.log).not.toContain("new follows old");
        expect(copies()).toEqual(["copy, running", "last copy, stopped"]);

        Object.assign(world, { move: null, log: [], up: new Set() });
        Object.assign(world.db!, { engine: "postgres", targetId: "old" });
        await start();
        await reaches("finished");
        expect(world.log).not.toContain("new follows old");
    });
});

it("moves a stopped one without starting it", async () => {
    world.up.clear();
    await start();
    await reaches("finished");
    expect(world.log).not.toContain("deploy on new");
    expect(world.db!.targetId).toBe("new");
});

it.each([
    ["inside", { parentId: "other" }],
    ["cluster", { clusterMasters: 3 }],
    ["cluster", { recoveryBase: "base" }],
    ["missing", { provider: "neon" }],
    ["same-server", { targetId: "new" }]
])("refuses with %s before anything is touched", async (refused, change) => {
    Object.assign(world.db!, change);
    expect(await start()).toEqual({ refused });
    expect(world.move).toBeNull();
});

it("waits for what is already working on it", async () => {
    world.working = 1;
    expect(await start()).toEqual({ refused: "busy" });
});
