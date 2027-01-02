/** Scheduled jobs handed to the server their service is on, and what comes back. */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const JOB = "0197a000-0000-7000-8000-000000000001";
const DUE = new Date("2027-01-02T09:00:00Z");

interface Cron {
    [key: string]: unknown;
    id: string;
    enabled: boolean;
    nextRunAt: Date | null;
    runsOnHostId: string | null;
    runsSince: Date | null;
    lastStatus: string | null;
}

let cron: Cron;
let runs: Record<string, unknown>[] = [];
let held = { stamp: "", more: false, runs: [] as Record<string, unknown>[] };
let asked: { command: string; input: unknown }[] = [];
/** What happens to the job between being read and being claimed. */
let meanwhile: () => void = () => undefined;
let away = false;
const notified: string[] = [];

const application = {
    id: "0197a000-0000-7000-8000-0000000000aa",
    name: "web",
    slug: "web",
    binnedAt: null,
    currentDeploymentId: null,
    target: { kind: "host", runtime: "compose", hostId: "h1" },
    environment: {
        project: { id: "p1", name: "Shop", slug: "shop", ownerId: "u1", orgId: null }
    }
};

vi.mock("@polaris/db", () => ({
    prisma: {
        serviceCron: {
            findMany: async ({ where }: { where: Record<string, unknown> }) => {
                if (where.runsOnHostId && !cron.runsOnHostId) return [];
                if (where.enabled && !cron.enabled) return [];
                const row = { ...cron, application };
                if (where.enabled) meanwhile();
                return [row];
            },
            updateMany: async ({
                where,
                data
            }: {
                where: Record<string, unknown>;
                data: Record<string, unknown>;
            }) => {
                const stale =
                    ("nextRunAt" in where &&
                        cron.nextRunAt?.getTime() !== (where.nextRunAt as Date).getTime()) ||
                    (where.runsOnHostId === null && cron.runsOnHostId !== null);
                if (stale) return { count: 0 };
                Object.assign(cron, data);
                return { count: 1 };
            }
        },
        serviceCronRun: {
            findMany: async ({ where }: { where: { serverKey?: { in: string[] } } }) =>
                where.serverKey
                    ? runs.filter((run) => where.serverKey!.in.includes(run.serverKey as string))
                    : [],
            upsert: async ({
                where,
                create,
                update
            }: {
                where: { serverKey: string };
                create: Record<string, unknown>;
                update: Record<string, unknown>;
            }) => {
                const row = runs.find((run) => run.serverKey === where.serverKey);
                if (row) return Object.assign(row, update);
                const made = { id: `r${runs.length + 1}`, ...create };
                runs.push(made);
                return made;
            }
        },
        deployment: { findMany: async () => [] },
        deployTarget: { findMany: async () => [{ hostId: "h1" }] }
    }
}));
vi.mock("@/lib/overload-guard/server-guard", () => ({
    askServerGuard: async (_host: string, command: string, input?: string) => {
        if (away) return null;
        asked.push({ command, input: input === undefined ? undefined : JSON.parse(input) });
        if (command === "timetable-read") return { code: 0, output: JSON.stringify(held) };
        if (command === "timetable") held.stamp = JSON.parse(input!).stamp;
        if (command === "timetable-done") held.runs = [];
        return { code: 0, output: "" };
    }
}));
vi.mock("@/lib/deploy/runtime", () => ({ getPorts: async () => null }));
vi.mock("@/lib/restore-points/service", () => ({
    capture: async () => undefined,
    restoreKeys: { cron: () => "" }
}));
vi.mock("@/lib/notifications/notice-words", () => ({
    wordsFor: async () => (key: string) => key
}));
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: async (input: { body: string }) => void notified.push(input.body)
}));

const { syncServerTimetables, timetableJob } = await import("@/lib/deploy/server-timetable");

const NOW = new Date("2027-01-02T08:59:30Z");
const ran = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    job: JOB,
    trigger: "schedule",
    attempt: 1,
    status: "succeeded",
    exitCode: 0,
    reason: null,
    output: "done\n",
    startedAt: DUE.getTime() / 1000,
    finishedAt: DUE.getTime() / 1000 + 3,
    retrying: false,
    exec: "e1",
    ...over
});
const handed = () => asked.filter((one) => one.command === "timetable");

beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    runs = [];
    asked = [];
    away = false;
    meanwhile = () => undefined;
    notified.length = 0;
    held = { stamp: "", more: false, runs: [] };
    cron = {
        id: JOB,
        name: "daily",
        enabled: true,
        schedule: "0 9 * * *",
        timezone: "UTC",
        command: "node jobs/daily.js",
        timeoutSeconds: 900,
        maxAttempts: 2,
        retryDelaySeconds: 60,
        nextRunAt: DUE,
        retryAt: null,
        runsOnHostId: null,
        runsSince: null,
        lastRunAt: null,
        lastStatus: null
    };
});

describe("a job handed to its server", () => {
    it("is written the way the server reads it", () => {
        const example = JSON.parse(
            readFileSync(
                join(__dirname, "../../../../../crates/polaris-hostd/src/timetable.example.json"),
                "utf8"
            )
        );
        const job = { ...cron, timezone: "Europe/Madrid", runsSince: new Date("2027-01-01T00:00:00Z") };
        const at = { container: "shop-web-1a2b3c4d", project: "polaris-1a2b3c4d" };
        expect(JSON.parse(JSON.stringify(timetableJob(job as never, at, NOW)))).toEqual(
            example.jobs[0]
        );
    });

    it("takes the firing still to come with it, and is not sent twice", async () => {
        expect(await syncServerTimetables(undefined, NOW)).toEqual({ servers: 1, away: 0 });
        expect(cron.runsOnHostId).toBe("h1");
        expect(cron.runsSince!.getTime()).toBeLessThan(DUE.getTime());
        expect(handed()).toHaveLength(1);
        await syncServerTimetables(undefined, NOW);
        expect(handed()).toHaveLength(1);
    });

    it("waits when Polaris has just started that firing itself", async () => {
        meanwhile = () => {
            cron.nextRunAt = new Date("2027-01-03T09:00:00Z");
            meanwhile = () => undefined;
        };
        await syncServerTimetables(undefined, NOW);
        expect(cron.runsOnHostId).toBeNull();
        expect(handed().every((one) => (one.input as { jobs: unknown[] }).jobs.length === 0)).toBe(
            true
        );
    });

    it("stays with a server that cannot be reached", async () => {
        cron.runsOnHostId = "h1";
        away = true;
        expect(await syncServerTimetables(undefined, NOW)).toEqual({ servers: 0, away: 1 });
        expect(cron.runsOnHostId).toBe("h1");
    });

    it("is taken from a server that should no longer run it", async () => {
        cron.runsOnHostId = "h1";
        cron.enabled = false;
        await syncServerTimetables(undefined, NOW);
        expect(cron.runsOnHostId).toBeNull();
        expect((handed()[0]!.input as { jobs: unknown[] }).jobs).toEqual([]);
    });
});

describe("what a server ran by itself", () => {
    it("is kept once, however many times it is reported", async () => {
        cron.runsOnHostId = "h1";
        held.runs = [ran("1-a")];
        await syncServerTimetables(undefined, NOW);
        held.runs = [ran("1-a")];
        await syncServerTimetables(undefined, NOW);
        expect(runs).toHaveLength(1);
        expect(runs[0]).toMatchObject({ status: "succeeded", output: "done\n", serverKey: "1-a" });
        expect(cron.lastStatus).toBe("succeeded");
        expect(asked.find((one) => one.command === "timetable-done")!.input).toEqual(["1-a"]);
    });

    it("tells of a job that failed over and over only once", async () => {
        cron.runsOnHostId = "h1";
        const failed = { status: "failed", exitCode: 3, reason: "exited" };
        held.runs = [ran("1-a", failed), ran("2-a", failed), ran("3-a", failed)];
        await syncServerTimetables(undefined, NOW);
        expect(runs).toHaveLength(3);
        expect(notified).toEqual(["Exited with code 3."]);
    });

    it("says nothing of a try that will be repeated", async () => {
        cron.runsOnHostId = "h1";
        held.runs = [
            ran("1-a", { status: "failed", exitCode: 3, reason: "exited", retrying: true })
        ];
        await syncServerTimetables(undefined, NOW);
        expect(notified).toEqual([]);
    });
});
