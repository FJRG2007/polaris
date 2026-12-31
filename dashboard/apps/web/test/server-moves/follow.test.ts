/**
 * A PostgreSQL the new server follows before the switch, with both servers' answers made
 * up. What is pinned is what could lose data: it is only followed when following carries
 * everything, the new one is opened only after it has all the old one wrote, and the old
 * one is never asked to keep changes for a server that may not come back.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
    /** Every command, as `server: argv joined`. */
    ran: [] as string[],
    /** What a query containing the key answers, per server. */
    says: {} as Record<string, string | (() => string)>,
    free: "999999999",
    up: [] as unknown[],
    down: [] as string[],
    saved: [] as Record<string, unknown>[]
}));

function server(name: "old" | "new") {
    return {
        runIn: async (_container: string, argv: string[]) => {
            const line = argv.join(" ");
            world.ran.push(`${name}: ${line}`);
            if (line === "cat /tmp/free") return { code: 0, output: world.free };
            for (const [part, answer] of Object.entries(world.says))
                if (line.includes(part))
                    return { code: 0, output: typeof answer === "string" ? answer : answer() };
            return { code: 0, output: "" };
        },
        composeUp: async (spec: unknown) => void world.up.push(spec),
        composeDown: async (project: string) => void world.down.push(`${name}: ${project}`),
        inspect: async () => null
    };
}

vi.mock("@/lib/server-moves/service", () => {
    class MoveFailed extends Error {
        public constructor(public readonly problem: { code: string }) {
            super(problem.code);
        }
    }
    return {
        MoveFailed,
        LeaseLost: class LeaseLost extends Error {},
        withBoth: async (_row: unknown, work: (a: unknown, b: unknown) => unknown) =>
            work(server("old"), server("new")),
        save: async (_held: unknown, data: Record<string, unknown>) => void world.saved.push(data),
        stopAndSee: async () => void world.ran.push("new: stopped")
    };
});
vi.mock("@/lib/server-moves/hooks", () => ({}));
vi.mock("@/lib/private-paths/service", () => ({
    openWay: async () => ({ host: "way", network: "net" })
}));
vi.mock("@/lib/database-ops/ops", () => ({ lastLine: (text: string) => text.trim() }));

const live = await import("@/lib/server-moves/follow");

const ROW = { id: "move-1", ownerId: "owner", fromTargetId: "old", toTargetId: "new" } as never;
const FOLLOWING = {
    databaseId: "db-1",
    image: "postgres:17",
    project: "polaris-db-x",
    volume: "postgres-data",
    mountPath: "/var/lib/postgresql/data",
    command: ["postgres"],
    context: {
        container: "db",
        admin: { username: "app", password: "fixture-secret", database: "app" }
    }
} as never;
const follow = () => live.follow({} as never, ROW, FOLLOWING);
const finish = () =>
    live.finishFollowing(ROW, FOLLOWING, server("old") as never, server("new") as never, 300);

const STOPPED = [
    "pg_control version number:            1700",
    "Database cluster state:               shut down",
    "Latest checkpoint location:           0/3000028",
    "Latest checkpoint's REDO location:    0/3000028"
].join("\n");

let now = 0;
beforeEach(() => {
    now = 0;
    live.followClock.now = () => now;
    live.followClock.wait = async (ms) => void (now += ms);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    Object.assign(world, {
        ran: [],
        up: [],
        down: [],
        saved: [],
        free: "999999999",
        says: {
            "wal_level": "t",
            "relpersistence": "0",
            "SELECT datname": "app\npostgres",
            "pg_database_size": "1000",
            "SHOW hba_file": "/data/pg_hba.conf",
            "pg_stat_replication WHERE application_name": "0",
            "pg_controldata": STOPPED,
            "pg_last_wal_replay_lsn": "t",
            "pg_promote": "t"
        }
    });
});

describe("following it", () => {
    it("lets the new server in and says it follows once it is close", async () => {
        expect(await follow()).toBe(true);
        expect(world.up).toHaveLength(1);
        expect(world.ran.some((l) => l.startsWith("old:") && l.includes('host replication "app"'))).toBe(true);
        // A slot would fill the old server's disk if the new one went away.
        expect(world.ran.join("\n")).not.toMatch(/create_physical_replication_slot|--slot|-S /);
    });

    it.each([
        ["it is not allowed to, or keeps slots", { wal_level: "f" }],
        ["a table is not logged", { relpersistence: "1" }]
    ])("is not tried when %s, and nothing is changed", async (_why, says) => {
        Object.assign(world.says, says);
        expect(await follow()).toBe(false);
        expect(world.up).toEqual([]);
        expect(world.ran.some((line) => line.includes("host replication"))).toBe(false);
    });

    it("says how far the copy is, and gives up on one that stops getting further", async () => {
        world.says["pg_stat_replication WHERE application_name"] = "-";
        world.says["pg_stat_progress_basebackup"] = "400 1000";
        expect(await follow()).toBe(false);
        expect(world.saved).toEqual([{ copiedBytes: 400n, totalBytes: 1000n }]);
        expect(now).toBeGreaterThan(10 * 60_000);
    });

    it("waits as long as it keeps getting closer", async () => {
        let behind = 400;
        world.says["pg_stat_replication WHERE application_name"] = () =>
            String((behind -= 1) * 1024 * 1024);
        expect(await follow()).toBe(true);
        expect(now).toBeGreaterThan(10 * 60_000);
    });

    it("fails with what is missing when the new server has no room", async () => {
        world.free = "0.5";
        await expect(follow()).rejects.toMatchObject({
            problem: { code: "no-space", neededBytes: 1000, freeBytes: 512 }
        });
    });

    it("keeps the password out of the script it runs", () => {
        const spec = live.followerSpec({ id: "move-1" }, FOLLOWING, { host: "way", network: "net" });
        const [service] = spec.services;
        expect(JSON.stringify(service!.command)).not.toContain("fixture-secret");
        expect(service!.env).toMatchObject({ PGPASSWORD: "fixture-secret", FOLLOW_HOST: "way" });
        expect(service!.ports).toEqual([]);
    });
});

describe("at the switch", () => {
    it("cannot count on one that fell behind or stopped following", async () => {
        expect(await live.isClose(ROW, FOLLOWING)).toBe(true);
        world.says["pg_stat_replication WHERE application_name"] = String(17 * 1024 * 1024);
        expect(await live.isClose(ROW, FOLLOWING)).toBe(false);
        world.says["pg_stat_replication WHERE application_name"] = "-";
        expect(await live.isClose(ROW, FOLLOWING)).toBe(false);
    });

    it("opens the new one only after it has read all the old one wrote", async () => {
        let asked = 0;
        world.says["pg_last_wal_replay_lsn"] = () => ((asked += 1) < 4 ? "f" : "t");
        await finish();
        expect(asked).toBe(4);
        const at = (part: string) => world.ran.findIndex((line) => line.includes(part));
        expect(at("'0/3000028'::pg_lsn")).toBeLessThan(at("pg_promote"));
        // Nothing of the old one stays in it, and it is stopped for its deploy to start.
        expect(at("pg_promote")).toBeLessThan(at("RESET primary_conninfo"));
        expect(at("RESET primary_conninfo")).toBeLessThan(at("new: stopped"));
        expect(world.down).toContain("new: polaris-db-x");
    });

    it("never opens it when changes are missing", async () => {
        world.says["pg_last_wal_replay_lsn"] = "f";
        await expect(finish()).rejects.toMatchObject({ problem: { code: "copy" } });
        expect(world.ran.some((line) => line.includes("pg_promote"))).toBe(false);
    });

    it("never opens it when the old one did not stop cleanly", async () => {
        world.says["pg_controldata"] = STOPPED.replace("shut down", "in production");
        await expect(finish()).rejects.toMatchObject({ problem: { code: "copy" } });
        expect(world.ran.some((line) => line.includes("pg_promote"))).toBe(false);
    });

    it("reads where a stopped database ended", () => {
        expect(live.lastCheckpoint(STOPPED)).toBe("0/3000028");
        expect(live.lastCheckpoint(STOPPED.replace("shut down", "shut down in recovery"))).toBeNull();
        expect(live.lastCheckpoint("")).toBeNull();
    });
});
