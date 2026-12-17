/**
 * The engine and the console's deletes, run against an in-memory database.
 *
 * What is held here: a run that fails or takes the process down is not taken
 * again on the next pass, nothing resumes a paused resource, the last copy that
 * can be restored never goes without being named, and a long list of deletes
 * survives a destination that fails and a process that stops.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
    process.env.POLARIS_BACKUP_BOOT_GRACE_MS = "0";
    return {
        produce: async (): Promise<unknown> => undefined,
        opened: [] as string[],
        removed: [] as string[],
        remove: async (_path: string): Promise<void> => undefined,
        open: async (): Promise<void> => undefined,
        notices: 0
    };
});

const fake = await vi.hoisted(async () =>
    (await import("./fixtures/fake-backups")).createFakeBackups()
);

vi.mock("@polaris/db", () => ({ prisma: fake.prisma }));
vi.mock("@/lib/notification-service", () => ({
    createNotification: async () => {
        env.notices += 1;
    }
}));
vi.mock("@/lib/notifications/notice-words", () => ({ wordsFor: async () => (key: string) => key }));
vi.mock("@/lib/backups/sealed-copies", () => ({
    sealArtifact: async (artifact: unknown) => ({ artifact, keyId: "key" }),
    isSealedCopy: () => false,
    openSealed: vi.fn(),
    plainName: (name: string) => name
}));
vi.mock("@/lib/backups/sources/registry", () => ({
    allSources: () => [],
    appResourceKindWords: () => null,
    resourceKindInfo: () => null,
    sourceFor: () => ({ produce: () => env.produce(), resolveName: async () => "One" })
}));
vi.mock("@/lib/backups/destination", async (original) => ({
    ...(await original<typeof import("@/lib/backups/destination")>()),
    openDestination: async (row: { id: string }) => {
        env.opened.push(row.id);
        await env.open();
        return {
            remove: async (path: string) => {
                await env.remove(path);
                env.removed.push(path);
            },
            dispose: async () => undefined
        };
    }
}));

const { runBackup, settleSchedule, sweepDueBackups } = await import("@/lib/backups/service");
const { deletePointsSchema, listPointsSchema } = await import("@/lib/backups/schemas");
const { resumePurges } = await import("@/lib/backups/purge");
const { holdWork } = await import("@/lib/backups/runs");
const manage = await import("@/lib/backups/manage");

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const OWNER = "owner";
const RESOURCE = "0192f0aa-1111-7000-8000-000000000001";

const ago = (ms: number) => new Date(Date.now() - ms);
const resource = () => fake.table("protectedResource")[0]!;
const LABELS = { local: "Este servidor", sourceLocal: "Junto al original" };
const points = () => fake.table("recoveryPoint");
const dueIn = () => resource().nextDueAt.getTime() - Date.now();

async function point(data: Record<string, unknown> = {}, copies = 1): Promise<string> {
    const row = await fake.prisma.recoveryPoint!.create({
        data: { resourceId: RESOURCE, status: "available", ...data }
    });
    for (let index = 0; index < copies; index += 1) {
        await fake.prisma.recoveryPointCopy!.create({
            data: {
                pointId: row.id,
                destinationId: "nas",
                path: `${row.id}/${index}`,
                status: row.status === "failed" ? "failed" : "available"
            }
        });
    }
    return row.id;
}

const ask = (pointIds: string[], acknowledgeLast = false) =>
    manage.deletePoints(
        OWNER,
        deletePointsSchema.parse({ resourceId: RESOURCE, pointIds, acknowledgeLast })
    );

beforeEach(async () => {
    fake.reset();
    env.opened = [];
    env.removed = [];
    env.notices = 0;
    env.open = async () => undefined;
    env.remove = async () => undefined;
    env.produce = async () => {
        throw new Error("The dump failed");
    };
    await fake.prisma.backupDestination!.create({
        data: { id: "nas", ownerId: OWNER, name: "NAS", kind: "connection" }
    });
    await fake.prisma.backupPlan!.create({
        data: {
            id: "plan",
            ownerId: OWNER,
            every: "daily",
            keepLast: 7,
            keepDays: 0,
            maxBytes: 0n,
            notifyOnFailure: true
        }
    });
    await fake.prisma.backupPlanDestination!.create({
        data: { planId: "plan", destinationId: "nas", position: 0 }
    });
    await fake.prisma.protectedResource!.create({
        data: { id: RESOURCE, ownerId: OWNER, planId: "plan", nextDueAt: ago(MIN) }
    });
});

describe("two runs of the same thing at once", () => {
    it("refuses the second, and neither the schedule nor a notice calls it a failure", async () => {
        let finish = (): void => undefined;
        env.produce = () =>
            new Promise((_resolve, reject) => {
                finish = () => reject(new Error("The dump failed"));
            });
        const first = runBackup(RESOURCE).catch(() => "ended");
        await vi.waitFor(() => expect(points()).toHaveLength(1));

        await expect(runBackup(RESOURCE)).rejects.toThrow("already being made");
        resource().nextDueAt = ago(MIN);
        expect(await sweepDueBackups()).toMatchObject({ taken: 0, failed: 0 });
        expect(points()).toHaveLength(1);
        expect(env.notices).toBe(0);

        const firstFinish = finish;
        const safety = runBackup(RESOURCE, { trigger: "pre-restore" }).catch(() => "ended");
        await vi.waitFor(() => expect(points()).toHaveLength(2));
        await vi.waitFor(() => expect(finish).not.toBe(firstFinish));
        firstFinish();
        finish();
        expect(await Promise.all([first, safety])).toEqual(["ended", "ended"]);
    });

    it("lets only one of two started together through, and the next one after it", async () => {
        const ends = await Promise.allSettled([runBackup(RESOURCE), runBackup(RESOURCE)]);
        expect(ends.map((end) => String((end as PromiseRejectedResult).reason)).sort()).toEqual([
            "BackupRunningError: A copy of this is already being made",
            "Error: The dump failed"
        ]);
        expect(points()).toHaveLength(1);
        await expect(runBackup(RESOURCE)).rejects.toThrow("The dump failed");
    });
});

describe("a scheduled run that fails", () => {
    it("is not taken again on the next pass, and is told once", async () => {
        await point({ takenAt: ago(90 * DAY) });
        expect(await sweepDueBackups()).toMatchObject({ failed: 1 });
        expect(dueIn()).toBeGreaterThan(14 * MIN);
        expect(await sweepDueBackups()).toMatchObject({ failed: 0, taken: 0 });
        expect(env.notices).toBe(1);
    });

    it("waits longer after each failure in a row", async () => {
        for (const least of [14, 29, 59]) {
            await expect(runBackup(RESOURCE)).rejects.toThrow("The dump failed");
            expect(dueIn()).toBeGreaterThan(least * MIN);
            expect(dueIn()).toBeLessThanOrEqual((least + 1) * MIN);
        }
    });

    it("keeps its wait when a failed row is deleted or the plan is set again", async () => {
        await point({ takenAt: ago(90 * DAY) });
        await expect(runBackup(RESOURCE)).rejects.toThrow();
        const failed = points().find((row) => row.status === "failed")!.id;
        await ask([failed]);
        await vi.waitFor(() => expect(points()).toHaveLength(1));
        expect(dueIn()).toBeGreaterThan(14 * MIN);
        await settleSchedule(RESOURCE);
        expect(dueIn()).toBeGreaterThan(14 * MIN);
    });
});

describe("a run that takes the process down", () => {
    it("has moved the due date before it starts", async () => {
        let during = 0;
        env.produce = async () => {
            during = dueIn();
            throw new Error("gone");
        };
        await expect(runBackup(RESOURCE)).rejects.toThrow();
        expect(during).toBeGreaterThan(14 * MIN);
    });

    it("counts as a failure although its job never closed", async () => {
        const startedAt = new Date();
        for (let index = 0; index < 3; index += 1)
            await fake.prisma.backupJob!.create({
                data: { resourceId: RESOURCE, type: "backup", startedAt }
            });
        await settleSchedule(RESOURCE);
        expect(dueIn()).toBeGreaterThan(59 * MIN);
    });

    it("is closed by the sweep, and one still held here is not", async () => {
        const dead = await point({ status: "creating", createdAt: ago(2 * DAY) }, 0);
        const alive = await point({ status: "creating", createdAt: ago(2 * DAY) }, 0);
        const release = holdWork([alive]);
        resource().nextDueAt = null;
        await sweepDueBackups();
        release();
        const status = (id: string) => points().find((row) => row.id === id)?.status;
        expect(status(dead)).toBe("failed");
        expect(status(alive)).toBe("creating");
    });

    it("leaves a row that reads as failed and can be deleted", async () => {
        const dead = await point({ status: "creating", createdAt: ago(2 * DAY) }, 0);
        const page = await manage.listPoints(
            OWNER,
            listPointsSchema.parse({ resourceId: RESOURCE }),
            LABELS
        );
        expect(page?.items[0]).toMatchObject({ status: "failed", busy: false });
        expect(await ask([dead])).toEqual({ deleting: [dead], skipped: 0 });
        await vi.waitFor(() => expect(points()).toHaveLength(0));
    });
});

describe("a paused resource", () => {
    beforeEach(() => {
        resource().status = "paused";
    });

    it("stays paused when it is protected again", async () => {
        resource().selector = "polaris-database";
        await manage.protectResource(OWNER, { target: { kind: "polaris-database" } });
        expect(fake.table("protectedResource")).toHaveLength(1);
        expect(resource()).toMatchObject({ status: "paused", nextDueAt: null });
    });

    it("is not swept, and a manual run gives it no date", async () => {
        expect(await sweepDueBackups()).toMatchObject({ taken: 0, failed: 0 });
        await expect(runBackup(RESOURCE)).rejects.toThrow();
        expect(resource()).toMatchObject({ status: "paused", nextDueAt: null });
    });
});

describe("deleting copies", () => {
    it("refuses the last restorable copy until it is named", async () => {
        const good = await point();
        const bad = await point({ status: "failed" });
        await expect(ask([good, bad])).rejects.toBeInstanceOf(manage.LastRestorableError);
        expect(points().map((row) => row.status)).toEqual(["available", "failed"]);
        expect((await ask([good, bad], true)).deleting).toHaveLength(2);
        await vi.waitFor(() => expect(points()).toHaveLength(0));
    });

    it("refuses the second of two deletes that together take every restorable copy", async () => {
        const ids = [await point(), await point()];
        const ends = await Promise.allSettled(ids.map((id) => ask([id])));
        expect(ends.map((end) => end.status)).toEqual(["fulfilled", "rejected"]);
        expect((ends[1] as PromiseRejectedResult).reason).toBeInstanceOf(
            manage.LastRestorableError
        );
        await vi.waitFor(() => expect(points().map((row) => row.id)).toEqual([ids[1]]));
    });

    it("does not count a copy already being deleted as one to restore from", async () => {
        const good = await point();
        await point({ status: "deleting" });
        await expect(ask([good])).rejects.toBeInstanceOf(manage.LastRestorableError);
    });

    it("takes a whole history at once, opening the destination once", async () => {
        const ids: string[] = [];
        for (let index = 0; index < 130; index += 1) ids.push(await point());
        await point();
        expect((await ask(ids)).deleting).toHaveLength(130);
        await vi.waitFor(() => expect(resource().copyCount).toBe(1));
        expect(points()).toHaveLength(1);
        expect(env.removed).toHaveLength(130);
        expect(env.opened).toEqual(["nas"]);
    });

    it("asks a destination that will not open only once, and drops the rows", async () => {
        const ids = [await point(), await point(), await point()];
        env.open = async () => {
            throw new Error("unreachable");
        };
        await ask(ids, true);
        await vi.waitFor(() => expect(points()).toHaveLength(0));
        expect(env.opened).toEqual(["nas"]);
    });

    it("carries on past a copy that will not go, and brings the numbers up to date", async () => {
        const ids = [await point(), await point()];
        await point({ sizeBytes: 7n });
        env.remove = async (path) => {
            if (path.startsWith(ids[0]!)) throw new Error("broken pipe");
        };
        await ask(ids);
        await vi.waitFor(() => expect(resource()).toMatchObject({ copyCount: 1, sizeBytes: 7n }));
        expect(env.removed).toEqual([`${ids[1]}/0`]);
    });

    it("keeps only what is being written, and says nothing of what is gone", async () => {
        const writing = await point({ status: "creating" }, 0);
        const release = holdWork([writing]);
        const gone = "0192f0aa-2222-7000-8000-000000000009";
        expect(await ask([writing, gone])).toEqual({ deleting: [], skipped: 1 });
        release();
    });

    it("finishes what a stopped process left marked", async () => {
        await point();
        await point({ status: "deleting" });
        expect(await resumePurges()).toEqual({ resumed: 1 });
        expect(points().map((row) => row.status)).toEqual(["available"]);
        expect(resource().copyCount).toBe(1);
    });
});

describe("narrowing the copies", () => {
    const list = async (narrowing: Record<string, unknown>) => {
        const page = await manage.listPoints(
            OWNER,
            listPointsSchema.parse({ resourceId: RESOURCE, ...narrowing }),
            LABELS
        );
        return page!.items.map((item) => item.id);
    };

    it("finds the seeded destinations by the name on screen", async () => {
        const places = [
            { id: "here", name: "Polaris data dir", kind: "local" },
            { id: "other", name: "Second disk", kind: "local" },
            { id: "beside", name: "Beside the source", kind: "source-local" }
        ];
        const held: Record<string, string> = {};
        for (const place of places) {
            await fake.prisma.backupDestination!.create({ data: { ownerId: OWNER, ...place } });
            held[place.id] = await point({}, 0);
            await fake.prisma.recoveryPointCopy!.create({
                data: { pointId: held[place.id], destinationId: place.id, path: place.id }
            });
        }
        const nas = await point();
        expect(await list({ query: "este SERV" })).toEqual([held.here]);
        expect(await list({ query: "junto" })).toEqual([held.beside]);
        expect(await list({ query: "second" })).toEqual([held.other]);
        expect(await list({ query: "nas" })).toEqual([nas]);
    });

    it("leaves failed attempts out of the copies with no date", async () => {
        const good = await point();
        await point({ status: "failed" });
        await point({ expiresAt: new Date("2027-01-01") });
        expect(await list({ filter: "kept" })).toEqual([good]);
    });
});

describe("paging the copies", () => {
    const walk = async (sort: string, direction: string, between?: (last: string) => void) => {
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
            const page = await manage.listPoints(
                OWNER,
                listPointsSchema.parse({ resourceId: RESOURCE, sort, direction, cursor, limit: 2 }),
                LABELS
            );
            seen.push(...page!.items.map((item) => item.id));
            cursor = page!.next;
            if (cursor) between?.(seen.at(-1)!);
        } while (cursor);
        return seen;
    };

    it.each(["asc", "desc"])(
        "shows each row once when some never expire (%s)",
        async (direction) => {
            const never = [await point(), await point(), await point()];
            const dated = [
                await point({ expiresAt: new Date("2027-01-01") }),
                await point({ expiresAt: new Date("2027-01-01") }),
                await point({ expiresAt: new Date("2027-02-01") })
            ];
            expect(await walk("expiresAt", direction)).toEqual(
                direction === "asc"
                    ? [...dated, ...never]
                    : [...never, dated[2], dated[0], dated[1]]
            );
        }
    );

    it.each(["takenAt", "sizeBytes"])(
        "goes on when the last row read is deleted (%s)",
        async (sort) => {
            for (let index = 0; index < 5; index += 1)
                await point({ takenAt: ago(index * DAY), sizeBytes: BigInt(10 - index) });
            const all = points().map((row) => row.id);
            const seen = await walk(sort, "desc", (last) => {
                const at = points().findIndex((row) => row.id === last);
                points().splice(at, 1);
            });
            expect(seen).toEqual(all);
        }
    );

    it("refuses a cursor it did not write", () => {
        for (const cursor of ["nonsense", '{"v":"x","id":"1"}', '{"v":null,"id":null}'])
            expect(listPointsSchema.safeParse({ resourceId: RESOURCE, cursor }).success).toBe(
                false
            );
    });
});
