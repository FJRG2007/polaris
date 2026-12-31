/**
 * The watch over services that go down, with the servers made up: what is told, to whom
 * and how many times, and what is left alone.
 */

import { replicaNames } from "@polaris/deploy";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const world = vi.hoisted(() => ({
    apps: [] as Row[],
    databases: [] as Row[],
    deploying: [] as Row[],
    moving: [] as Row[],
    installs: [] as Row[],
    crashes: [] as Row[],
    /** What the engine says of each container. */
    containers: {} as Record<string, Row>,
    log: "",
    away: false,
    told: [] as Row[],
    history: [] as Row[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        application: { findMany: async () => world.apps },
        managedDatabase: { findMany: async () => world.databases },
        deployment: { findMany: async () => world.deploying },
        serverMove: { findMany: async () => world.moving },
        installedApp: { findMany: async () => world.installs },
        serviceCrash: {
            findMany: async () => world.crashes.filter((row) => row.openKey),
            upsert: async ({ where, create, update }: Row) => {
                const found = world.crashes.find((row) => row.openKey === where.openKey);
                if (found) return Object.assign(found, update);
                const row = { id: `c${world.crashes.length}`, notifiedAt: null, ...create };
                world.crashes.push(row);
                return row;
            },
            update: async ({ where, data }: Row) =>
                Object.assign(world.crashes.find((row) => row.id === where.id)!, data),
            deleteMany: async () => ({ count: 0 }),
            updateMany: async ({ where, data }: Row) => {
                for (const row of world.crashes)
                    if (where.id.in.includes(row.id)) Object.assign(row, data);
                return { count: 0 };
            }
        }
    }
}));
vi.mock("@/lib/deploy/runtime", () => ({
    getPorts: async () => {
        if (world.away) throw new Error("no route");
        return {
            containerState: async (name: string) => (world.containers[name] ? "running" : "gone"),
            inspect: async (name: string) => world.containers[name] ?? null,
            logs: async (_name: string, onData: (chunk: string) => void) => onData(world.log),
            dispose: async () => undefined
        };
    }
}));
vi.mock("@/lib/deploy/runtime-logs", () => ({
    // As the engine does: only what is up, or the service's own when nothing is.
    serviceContainers: async (_ports: unknown, app: Row) => {
        const up = Object.keys(world.containers).filter(
            (name) => name.startsWith(`c-${app.id}`) && world.containers[name]!.State.Status === "running"
        );
        return up.length > 0 ? up : [`c-${app.id}`];
    }
}));
vi.mock("@/lib/deploy/releases", () => ({
    currentReleaseRef: async (app: Row) => ({ name: `c-${app.id}`, project: "p" })
}));
vi.mock("@/lib/storage-moves/hold", () => ({ storageHeld: (id: string) => id === "held" }));
vi.mock("@/lib/apps/catalog", () => ({ isGameServerApp: (id: string) => id === "minecraft" }));
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async (input: Row) => void world.told.push(input)
}));
vi.mock("@/lib/notifications/notice-words", async () => {
    const { translatorFor } = await import("@/lib/i18n/translate");
    return { wordsFor: async () => translatorFor("en-US", "notices") };
});
vi.mock("@/lib/notifications/deploy-events", () => ({
    describeDeployable: async (_kind: string, id: string) => ({
        label: `shop / ${id}`,
        href: `/x/${id}`,
        projectId: "p",
        orgId: null
    })
}));
vi.mock("@/lib/activity/activity", () => ({
    record: async (input: Row) => void world.history.push(input)
}));
vi.mock("@/lib/follow/follow", () => ({ followers: async () => ["fan", "owner"] }));

const { crashOf, watchCrashes } = await import("@/lib/service-crashes/service");

const project = { project: { slug: "shop", ownerId: "owner" } };
const app = (id: string, over: Row = {}) => ({
    id,
    slug: id,
    restartPolicy: "always",
    replicas: 1,
    target: { id: "server", runtime: "compose" },
    environment: project,
    ...over
});
let now = Date.parse("2026-12-29T12:00:00Z");
/** The next minute, with the engine saying this of the container. */
async function minute(name: string, State: Row | null, RestartCount = 0) {
    now += 60_000;
    if (State) world.containers[name] = { RestartCount, State };
    else delete world.containers[name];
    return watchCrashes(new Date(now));
}
const running = (forMs = 5_000) => ({
    Status: "running",
    StartedAt: new Date(now + 60_000 - forMs).toISOString()
});

beforeEach(() => {
    Object.assign(world, {
        apps: [],
        databases: [],
        deploying: [],
        moving: [],
        installs: [],
        crashes: [],
        containers: {},
        log: "2026-12-29T12:00:00.000000000Z Error: DATABASE_URL=postgres://a:hidden@db is refused\n",
        away: false,
        told: [],
        history: []
    });
});

it("tells a loop once, with the reason, and once more when it holds", async () => {
    world.apps = [app("web")];
    await minute("c-web", running(), 0);
    await minute("c-web", { Status: "restarting", ExitCode: 137, OOMKilled: true }, 1);
    // One restart is kept, in the history as well, and nobody is woken for it.
    expect(world.told).toEqual([]);
    expect(world.history).toEqual([expect.objectContaining({ action: "crashed", toValue: "memory" })]);

    await minute("c-web", running(), 4);
    await minute("c-web", running(), 7);
    expect(world.told.map((one) => [one.userId, one.event])).toEqual([
        ["owner", "service.crashing"],
        ["fan", "service.crashing"]
    ]);
    expect(world.told[0]!.body).toContain("it ran out of memory");
    // An alert travels to mail and chat: what it printed never goes with it.
    expect(JSON.stringify(world.told)).not.toContain("hidden");
    expect(world.history).toHaveLength(1);

    await minute("c-web", running(11 * 60_000), 7);
    expect(world.told.slice(2).map((one) => one.event)).toEqual(["service.steady", "service.steady"]);
    expect(await crashOf("application", "web", true)).toBeNull();
});

it("shows what it printed only to who reads its logs", async () => {
    world.databases = [
        { id: "db", containerName: "c-db", target: { id: "server" }, environment: project }
    ];
    await minute("c-db", { Status: "exited", ExitCode: 1 });
    await minute("c-db", { Status: "exited", ExitCode: 1 });
    expect(world.told).toHaveLength(1);
    expect(world.told[0]).toMatchObject({ event: "service.crashing", title: "shop / db stopped" });
    const seen = await crashOf("database", "db", true);
    expect(seen).toMatchObject({ state: "down", reason: "error", exitCode: 1 });
    expect(seen!.line).toContain("is refused");
    expect((await crashOf("database", "db", false))!.line).toBeNull();
});

it("sees the one copy that is down while the others are up", async () => {
    world.apps = [app("web", { replicas: 2 })];
    const second = replicaNames("c-web", 2)[1]!;
    await minute("c-web", running(), 0);
    await minute(second, { Status: "exited", ExitCode: 1 });
    await minute(second, { Status: "exited", ExitCode: 1 });
    expect(world.told[0]).toMatchObject({ event: "service.crashing", title: "shop / web stopped" });
    // Still open a minute later, and over without a word once the copy is taken away.
    await minute(second, { Status: "exited", ExitCode: 1 });
    expect(world.crashes[0]!.openKey).toBe(`server:${second}`);
    await minute(second, null);
    expect(world.crashes[0]!.openKey).toBeNull();
    expect(world.told).toHaveLength(2);
});

it("remembers a container its own compose file named", async () => {
    world.apps = [app("web")];
    await minute("c-web-worker", running(), 0);
    world.containers["c-web"] = { RestartCount: 0, State: running() };
    await minute("c-web-worker", { Status: "exited", ExitCode: 1 });
    await minute("c-web-worker", { Status: "exited", ExitCode: 1 });
    expect(world.crashes[0]).toMatchObject({ openKey: "server:c-web-worker", state: "down" });
});

it("ends quietly when somebody stops or replaces it", async () => {
    world.apps = [app("web")];
    await minute("c-web", running(), 0);
    await minute("c-web", running(), 5);
    expect(world.told).toHaveLength(2);
    world.apps = [];
    await minute("c-web", null);
    expect(world.crashes[0]).toMatchObject({ openKey: null });
    expect(world.told).toHaveLength(2);
});

it("keeps what it knew while the server is out of reach", async () => {
    world.apps = [app("web")];
    await minute("c-web", running(), 0);
    await minute("c-web", running(), 5);
    world.away = true;
    await minute("c-web", running(), 5);
    expect(world.crashes[0]!.openKey).toBe("server:c-web");
});

describe("what is left alone", () => {
    it.each([
        ["one being deployed", () => (world.deploying = [{ deployableId: "web" }])],
        ["one moving to another server", () => (world.moving = [{ applicationId: "web" }])],
        [
            "a game server, which has a watch of its own",
            () => (world.installs = [{ applicationId: "web", catalogId: "minecraft" }])
        ],
        ["one whose files are being worked on", () => (world.apps = [app("held")])]
    ])("%s", async (_what, set) => {
        world.apps = [app("web")];
        set();
        for (const name of ["c-web", "c-held"]) {
            await minute(name, { Status: "exited", ExitCode: 1 });
            await minute(name, { Status: "exited", ExitCode: 1 });
        }
        expect(world.crashes).toEqual([]);
    });
});
