/**
 * Emptying a server, pass by pass: one service at a time, what cannot leave said and
 * left alone, what only has to wait asked about again.
 */

import { beforeEach, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const A = "0190a000-0000-7000-8000-00000000000a";
const B = "0190a000-0000-7000-8000-00000000000b";
const ACTOR = "0190a000-0000-7000-8000-0000000000ff";

const world = vi.hoisted(() => ({
    settings: new Map<string, string>(),
    /** The machine each service is on. */
    apps: [] as Record<string, any>[],
    moves: [] as Record<string, any>[],
    databases: [] as Record<string, any>[],
    asked: [] as Record<string, any>[],
    answers: {} as Record<string, any>
}));

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => world.settings.get(key) ?? null,
    setSetting: async (key: string, value: string | null) => {
        if (value === null) world.settings.delete(key);
        else world.settings.set(key, value);
    },
    swapSetting: async (key: string, expected: string | null, value: string) => {
        if ((world.settings.get(key) ?? null) !== expected) return false;
        world.settings.set(key, value);
        return true;
    }
}));

const machineIn = (target: Row) => (target.kind === "local" ? "local" : target.hostId);

vi.mock("@polaris/db", () => ({
    prisma: {
        setting: { findMany: async () => [...world.settings.keys()].map((key) => ({ key })) },
        host: { findUnique: async () => ({ name: "Second" }) },
        deployTarget: { findMany: async ({ where }: Row) => [{ id: `t-${machineIn(where)}` }] },
        application: {
            findMany: async ({ where }: Row) =>
                world.apps
                    .filter((app) => app.on === machineIn(where.target))
                    .map((app) => ({ ...app, environment: { project: { ownerId: app.owner } } }))
        },
        managedDatabase: {
            findMany: async ({ where }: Row) =>
                world.databases
                    .filter((db) => db.on === machineIn(where.target))
                    .map((db) => ({ ...db, environment: { project: { ownerId: db.owner } } }))
        },
        serverMove: {
            findMany: async ({ where }: Row) =>
                world.moves.filter(
                    (move) =>
                        where.fromTargetId.in.includes(move.fromTargetId) &&
                        (move.openKey || move.createdAt >= where.OR[1].createdAt.gte)
                )
        }
    }
}));

vi.mock("@/lib/server-moves/service", () => ({
    startServerMove: async (input: Row) => {
        world.asked.push(input);
        const answer = world.answers[input.applicationId];
        if (answer instanceof Error) throw answer;
        if (answer) return answer;
        world.moves.push({
            applicationId: input.applicationId,
            openKey: input.applicationId,
            fromTargetId: `t-${world.apps.find((app) => app.id === input.applicationId)!.on}`,
            state: "copying",
            switchedAt: null,
            createdAt: new Date()
        });
        return { id: `m-${input.applicationId}` };
    }
}));

vi.mock("@/lib/server-moves/database", () => ({
    startDatabaseMove: async (input: Row) => {
        world.asked.push({ ...input, applicationId: input.databaseId });
        world.moves.push({
            kind: "database",
            applicationId: input.databaseId,
            openKey: input.databaseId,
            fromTargetId: `t-${A}`,
            state: "copying",
            switchedAt: null,
            createdAt: new Date()
        });
        return { id: `m-${input.databaseId}` };
    }
}));

const empty = await import("@/lib/server-moves/empty");

const asked = () => world.asked.map((one) => one.applicationId);

/** The service arrived: it answers from the new server and the old copy is on its way out. */
function arrive(id: string, to = B) {
    const move = world.moves.find((one) => one.applicationId === id)!;
    Object.assign(move, { state: "settling", switchedAt: new Date() });
    world.apps.find((app) => app.id === id)!.on = to;
}

async function start(machine = A, to = B) {
    const refused = await empty.startEmptying({ machine, to, actorId: ACTOR });
    // The first pass is started without being waited for.
    await new Promise((resolve) => setTimeout(resolve, 10));
    return refused;
}

beforeEach(() => {
    world.settings.clear();
    world.apps = ["one", "two", "three"].map((id) => ({
        id,
        name: id,
        on: A,
        owner: `owner-${id}`
    }));
    world.moves = [];
    world.databases = [];
    world.asked = [];
    world.answers = {};
    vi.spyOn(console, "error").mockImplementation(() => undefined);
});

it("moves one service at a time, each as its own owner's", async () => {
    expect(await start()).toBeNull();
    await empty.sweepEmptying();
    expect(asked()).toEqual(["one"]);
    expect(world.asked[0]).toMatchObject({ ownerId: "owner-one", actorId: ACTOR, serverId: B });
    expect(await empty.emptyingView(A)).toMatchObject({ moving: "one", moved: 0, left: 3 });

    arrive("one");
    await empty.sweepEmptying();
    expect(asked()).toEqual(["one", "two"]);
    expect(await empty.emptyingView(A)).toMatchObject({ moving: "two", moved: 1, left: 2 });
});

it("takes the databases along once the services have left", async () => {
    world.apps = world.apps.slice(0, 1);
    world.databases = [{ id: "orders", name: "orders", on: A, owner: "owner-orders" }];
    await start();
    expect(await empty.emptyingView(A)).toMatchObject({ moving: "one", left: 2 });
    arrive("one");
    await empty.sweepEmptying();
    expect(world.asked[1]).toMatchObject({ databaseId: "orders", ownerId: "owner-orders" });
    expect(await empty.emptyingView(A)).toMatchObject({ moving: "orders", moved: 1, left: 1 });
});

it("goes past what cannot move and says why, without asking again", async () => {
    world.answers.one = { refused: "swarm" };
    world.answers.two = { refused: "neighbors", detail: "cache" };
    await start();
    await empty.sweepEmptying();
    expect(asked()).toEqual(["one", "two", "three"]);
    expect((await empty.emptyingView(A)).stays).toEqual([
        { id: "one", name: "one", problem: { code: "swarm" } },
        { id: "two", name: "two", problem: { code: "neighbors", detail: "cache" } }
    ]);
});

it("asks again about what only has to wait", async () => {
    world.apps = world.apps.slice(0, 1);
    world.answers.one = { refused: "deploying" };
    await start();
    expect((await empty.emptyingView(A)).stays).toEqual([]);
    delete world.answers.one;
    await empty.sweepEmptying();
    expect(asked()).toEqual(["one", "one"]);
    expect((await empty.emptyingView(A)).moving).toBe("one");
});

it("leaves a move that failed alone until somebody asks again", async () => {
    await start();
    Object.assign(world.moves[0]!, {
        state: "failed",
        openKey: null,
        error: JSON.stringify({ code: "no-space", neededBytes: 9, freeBytes: 1 })
    });
    await empty.sweepEmptying();
    expect(asked()).toEqual(["one", "two"]);
    expect((await empty.emptyingView(A)).stays).toMatchObject([
        { id: "one", problem: { code: "no-space", neededBytes: 9 } }
    ]);

    arrive("two");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await start();
    expect(asked()).toEqual(["one", "two", "one"]);
});

it("does not let one service that breaks the asking hold the rest back", async () => {
    world.answers.one = new Error("database went away");
    await start();
    expect(asked()).toEqual(["one", "two"]);
});

it("stops where it is when called off, also in the middle of a pass", async () => {
    await start();
    await empty.stopEmptying(A);
    arrive("one");
    await empty.sweepEmptying();
    expect(asked()).toEqual(["one"]);
    expect(await empty.emptyingView(A)).toMatchObject({ to: null, left: 2 });
});

it("refuses the same server, and one that is being emptied itself", async () => {
    expect(await start(A, A)).toBe("same-server");
    expect(await start(A, B)).toBeNull();
    expect(await start(B, A)).toBe("emptied-too");
    expect(world.settings.size).toBe(1);
});

it("moves things onto Polaris's own server and off it", async () => {
    await start(A, "local");
    expect(world.asked[0]).toMatchObject({ serverId: "local" });
    world.moves = [];
    world.settings.clear();
    world.asked = [];
    world.apps = [{ id: "home", name: "home", on: "local", owner: "o" }];
    await start("local", B);
    expect(asked()).toEqual(["home"]);
});
