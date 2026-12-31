/**
 * The loop that notices a published build.
 *
 * Two rules matter here and neither is visible from a single run. The first is
 * that everything happens once per build: during a rollover two web containers
 * serve at the same time and both run this loop, so a fact kept anywhere but the
 * database would announce twice and, far worse, start two updates at once. The
 * settings rows here behave like the real ones - a conditional write only one
 * caller can win - so a second pass has to come away with nothing.
 *
 * The second is that a schedule is counted from when the build appeared. A
 * deployment set to install at 05:00 must not install a build the moment it is
 * published at 14:00, and must not forget it either.
 */

import { LIMITED_CAPABILITIES, setCapabilities } from "@polaris/config";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateStatus } from "../../src/lib/update-service";

const SHA = "abc1234";

/** The Setting table, with the two write shapes the watcher relies on. */
const rows = new Map<string, string>();

const setting = {
    findUnique: vi.fn(async ({ where }: { where: { key: string } }) =>
        rows.has(where.key) ? { value: rows.get(where.key) } : null
    ),
    create: vi.fn(async ({ data }: { data: { key: string; value: string } }) => {
        if (rows.has(data.key)) throw new Error("Unique constraint failed on the fields: (`key`)");
        rows.set(data.key, data.value);
        return data;
    }),
    updateMany: vi.fn(
        async ({
            where,
            data
        }: {
            where: {
                key: string;
                value?: { startsWith: string };
                NOT?: { value: { startsWith: string } };
            };
            data: { value: string };
        }) => {
            const current = rows.get(where.key);
            if (current === undefined) return { count: 0 };
            if (where.value && !current.startsWith(where.value.startsWith)) return { count: 0 };
            if (where.NOT && current.startsWith(where.NOT.value.startsWith)) return { count: 0 };
            rows.set(where.key, data.value);
            return { count: 1 };
        }
    ),
    upsert: vi.fn(
        async ({ where, create }: { where: { key: string }; create: { value: string } }) => {
            rows.set(where.key, create.value);
            return create;
        }
    ),
    deleteMany: vi.fn(
        async ({ where }: { where: { key: string; value?: { startsWith: string } } }) => {
            const current = rows.get(where.key);
            if (current === undefined) return { count: 0 };
            if (where.value && !current.startsWith(where.value.startsWith)) return { count: 0 };
            rows.delete(where.key);
            return { count: 1 };
        }
    )
};

/** Marking a whole event read, which is how the watcher puts its own alerts down. */
const notificationUpdateMany = vi.fn(async () => ({ count: 0 }));
/** Deleting a whole event, which is how a superseded "update ready" goes. */
const notificationDeleteMany = vi.fn(async () => ({ count: 0 }));
/** Bell rows and off-bell deliveries already out there, which is what decides
 *  whether an earlier alert is still standing for somebody. */
interface BellRow {
    userId: string;
    type: string;
    readAt: Date | null;
    createdAt: Date;
}
interface DeliveryRow {
    userId: string;
    event: string;
    kind: string;
    status: string;
    createdAt: Date;
}
const bellRows: BellRow[] = [];
const deliveryRows: DeliveryRow[] = [];
const notificationFindMany = vi.fn(
    async ({
        where
    }: {
        where: { userId: { in: string[] }; type: string; createdAt: { gt: Date } };
    }) =>
        bellRows.filter(
            (row) =>
                where.userId.in.includes(row.userId) &&
                row.type === where.type &&
                row.createdAt > where.createdAt.gt
        )
);
const deliveryFindMany = vi.fn(
    async ({
        where
    }: {
        where: {
            userId: { in: string[] };
            event: string;
            kind: { not: string };
            status: string;
            createdAt: { gt: Date };
        };
    }) =>
        deliveryRows.filter(
            (row) =>
                where.userId.in.includes(row.userId) &&
                row.event === where.event &&
                row.kind !== where.kind.not &&
                row.status === where.status &&
                row.createdAt > where.createdAt.gt
        )
);

const notify = vi.fn(async () => {});
const startHostUpdate = vi.fn(async () => "started" as const);
/** What the host is told to run, which every start has to publish first. */
const publishUpdateSource = vi.fn(async (_source: string) => {});
const lastUpdateOutcome = vi.fn(
    async () => null as { exitCode: number | null; endedAt: number } | null
);
let status: UpdateStatus;

const copyBeforeUpdate = vi.hoisted(() => vi.fn(async () => "copied"));
vi.mock("@/lib/backups/before-update", () => ({ copyBeforeUpdate }));
vi.mock("@polaris/db", () => ({
    prisma: {
        setting,
        notification: {
            updateMany: notificationUpdateMany,
            deleteMany: notificationDeleteMany,
            findMany: notificationFindMany
        },
        notificationDelivery: { findMany: deliveryFindMany }
    }
}));
vi.mock("@polaris/auth", () => ({ usersWithPermission: async () => ["user-1", "user-2"] }));
vi.mock("@/lib/notifications/dispatch", () => ({
    notify: (input: unknown) => notify(input as never)
}));
vi.mock("@/lib/update-service", () => ({ getUpdateStatus: async () => status }));
vi.mock("@/lib/update-runner", () => ({
    startHostUpdate: () => startHostUpdate(),
    publishUpdateSource: (source: string) => publishUpdateSource(source),
    lastUpdateOutcome: () => lastUpdateOutcome()
}));

const { checkForUpdate, saveAutoUpdatePolicy, startUpdate } = await import("../../src/lib/update-watcher");

function available(latest: string | null = SHA): UpdateStatus {
    return {
        phase: latest ? "available" : "unknown",
        current: "0000000",
        latest,
        behindBy: 3,
        upToDate: false,
        buildingCount: null,
        publishedAt: null,
        checks: "passed",
        checksUrl: null,
        url: "https://github.com/example/polaris",
        checkedAt: new Date().toISOString()
    };
}

/** The one write the watcher makes against notifications: answering its own
 *  alerts, by type, for everybody at once. */
interface MarkRead {
    where: { type: { in: string[] }; userId?: { in: string[] } };
}

/** Every clearing write that named this event. `system.update` alone is the
 *  watcher superseding its own standing alert; the pair is a build landing. */
function cleared(event: string): MarkRead[] {
    return clearingWrites().filter((call) => call.where.type.in.includes(event));
}

/** Every write that put alerts down, marked read or deleted. */
function clearingWrites(): MarkRead[] {
    return [...notificationUpdateMany.mock.calls, ...notificationDeleteMany.mock.calls].map(
        ([input]) => input as unknown as MarkRead
    );
}

/** Every alert raised so far, by event id. */
function raised(event: string): { userId: string; title: string; body: string }[] {
    return notify.mock.calls
        .map(
            ([input]) =>
                input as unknown as { userId: string; event: string; title: string; body: string }
        )
        .filter((input) => input.event === event);
}

beforeEach(() => {
    setCapabilities(LIMITED_CAPABILITIES);
    copyBeforeUpdate.mockClear();
    rows.clear();
    notify.mockClear();
    startHostUpdate.mockClear();
    publishUpdateSource.mockClear();
    startHostUpdate.mockResolvedValue("started");
    lastUpdateOutcome.mockResolvedValue(null);
    notificationUpdateMany.mockClear();
    notificationDeleteMany.mockClear();
    bellRows.length = 0;
    deliveryRows.length = 0;
    status = available();
});

describe("an update waiting stays off the bell", () => {
    it("clears the rows older builds left on the bell, once per container", async () => {
        vi.resetModules();
        const fresh = await import("../../src/lib/update-watcher");
        const deploymentWide = () =>
            notificationDeleteMany.mock.calls
                .map(([input]) => input as unknown as MarkRead)
                .filter(
                    (call) => call.where.type.in.includes("system.update") && !call.where.userId
                );
        await fresh.checkForUpdate();
        expect(deploymentWide()).toHaveLength(1);
        await fresh.checkForUpdate();
        await fresh.checkForUpdate();
        expect(deploymentWide()).toHaveLength(1);
    });
});

describe("announcing a build", () => {
    it("tells everyone who can install it, once, however many passes run", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        await checkForUpdate();
        await checkForUpdate();

        const alerts = raised("system.update");
        // Two recipients, one build: two alerts and no repeats.
        expect(alerts).toHaveLength(2);
        expect(alerts[0]?.body).toContain(SHA);
    });

    it("announces the next build as well, so only a repeat is suppressed", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        status = available("def5678");
        await checkForUpdate();
        expect(raised("system.update")).toHaveLength(4);
    });

    it("stays quiet about the next build for whoever has not read the last alert", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        // user-1 has not opened it yet: a second chime an hour later is a sound
        // with no cause anybody can see. user-2 read theirs and wants the next.
        const anHourAgo = new Date(Date.now() - 60 * 60_000);
        bellRows.push(
            { userId: "user-1", type: "system.update", readAt: null, createdAt: anHourAgo },
            { userId: "user-2", type: "system.update", readAt: new Date(), createdAt: anHourAgo }
        );
        notify.mockClear();
        notificationUpdateMany.mockClear();
        notificationDeleteMany.mockClear();
        status = available("def5678");
        await checkForUpdate();
        await checkForUpdate();

        expect(raised("system.update").map((alert) => alert.userId)).toEqual(["user-2"]);
        // And user-1's standing alert is left standing: it still says the true thing.
        expect(cleared("system.update").map((call) => call.where.userId?.in)).toEqual([["user-2"]]);
    });

    it("says nothing at all while everybody's last alert is unread", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        for (const userId of ["user-1", "user-2"]) {
            bellRows.push({ userId, type: "system.update", readAt: null, createdAt: new Date() });
        }
        notify.mockClear();
        notificationUpdateMany.mockClear();
        notificationDeleteMany.mockClear();
        status = available("def5678");
        await checkForUpdate();

        expect(raised("system.update")).toHaveLength(0);
        expect(cleared("system.update")).toHaveLength(0);
    });

    it("counts a text or webhook sent recently as standing for someone with the bell off", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        deliveryRows.push(
            {
                userId: "user-1",
                event: "system.update",
                kind: "inapp",
                status: "skipped",
                createdAt: new Date()
            },
            {
                userId: "user-1",
                event: "system.update",
                kind: "webhook",
                status: "sent",
                createdAt: new Date()
            },
            {
                userId: "user-2",
                event: "system.update",
                kind: "sms",
                status: "failed",
                createdAt: new Date()
            }
        );
        notify.mockClear();
        status = available("def5678");
        await checkForUpdate();

        expect(raised("system.update").map((alert) => alert.userId)).toEqual(["user-2"]);
    });

    it("lets an alert stand for a day, no longer", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        const yesterday = new Date(Date.now() - 25 * 60 * 60_000);
        bellRows.push({
            userId: "user-1",
            type: "system.update",
            readAt: null,
            createdAt: yesterday
        });
        deliveryRows.push({
            userId: "user-2",
            event: "system.update",
            kind: "webhook",
            status: "sent",
            createdAt: yesterday
        });
        notify.mockClear();
        status = available("def5678");
        await checkForUpdate();

        expect(raised("system.update")).toHaveLength(2);
    });

    it("announces the build after an install to everyone, whatever was sent before it", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        deliveryRows.push({
            userId: "user-1",
            event: "system.update",
            kind: "webhook",
            status: "sent",
            createdAt: new Date()
        });
        // The announced build lands, which answers what was said about it.
        status = { ...available(), current: SHA, upToDate: true, phase: "up-to-date" };
        await checkForUpdate();
        notify.mockClear();
        status = { ...available("def5678"), current: SHA };
        await checkForUpdate();

        expect(raised("system.update")).toHaveLength(2);
    });

    it("puts down the alert it supersedes, so the bell holds the latest and not the pile", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        status = available("def5678");
        await checkForUpdate();

        // Only the alert that says one is ready. Installing goes to the newest
        // build, never to the one the older alert named, so leaving it standing
        // is one instruction and one that is wrong.
        const cleared = clearingWrites();
        expect(cleared.some((call) => call.where.type.in.includes("system.update"))).toBe(true);
        // Taken off the bell, not only marked read: a read one still sits in the
        // list, and a day of builds was a list of fifty saying the same thing.
        expect(notificationDeleteMany.mock.calls.at(-1)?.[0]).toEqual({
            where: { type: { in: ["system.update"] }, userId: { in: ["user-1", "user-2"] } }
        });
        // And never the ones that report what happened: a failure swept away by
        // the next build's announcement is a deployment that quietly stopped
        // updating and told nobody twice.
        expect(cleared.every((call) => !call.where.type.in.includes("system.updated"))).toBe(true);
    });

    it("clears the standing alert once there is nothing left to install", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        notificationUpdateMany.mockClear();
        notificationDeleteMany.mockClear();

        // The case the "did the build we announced land" check misses: somebody
        // installed while a newer build had already been announced, so what is
        // being served is not what was last announced - and they were left with
        // an "Action needed" for work they had done.
        status = {
            ...available(null),
            phase: "up-to-date",
            latest: null,
            upToDate: true,
            behindBy: 0
        };
        await checkForUpdate();

        const cleared = clearingWrites();
        expect(cleared.some((call) => call.where.type.in.includes("system.update"))).toBe(true);
        // And the row goes with it. Left behind, it names a build nothing is
        // running and nothing can install, which is a badge on Management that
        // counts an update forever with nothing to press.
        expect(rows.has("updates.announced")).toBe(false);
    });

    it("says nothing while there is nothing to install", async () => {
        status = { ...available(), phase: "building" };
        await checkForUpdate();
        status = { ...available(), phase: "blocked" };
        await checkForUpdate();
        status = available(null);
        await checkForUpdate();
        expect(notify).not.toHaveBeenCalled();
        expect(startHostUpdate).not.toHaveBeenCalled();
    });
});

describe("putting the alerts down once the build lands", () => {
    /** The status the new build's own container sees on its first pass. */
    function landed(sha: string): UpdateStatus {
        return { ...available(null), phase: "up-to-date", current: sha, upToDate: true };
    }

    it("marks the update alerts read once the announced build is the one serving", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        expect(raised("system.update")).toHaveLength(2);

        status = landed(SHA);
        await checkForUpdate();

        expect(cleared("system.updated")).toHaveLength(1);
        expect(notificationUpdateMany.mock.calls.at(-1)?.[0]).toMatchObject({
            data: { readAt: expect.any(Date), actionRequired: false }
        });
        // The claims went with them, so nothing is left to retire twice.
        expect(rows.has("updates.announced")).toBe(false);
        await checkForUpdate();
        expect(cleared("system.updated")).toHaveLength(1);
    });

    it("leaves the alerts alone while the announced build is still not the one serving", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        status = { ...available(), current: "0000000" };
        await checkForUpdate();
        // Nothing has landed, so nothing that reports what happened is put down.
        // The standing "one is ready" alert is a different matter - announcing
        // the next build supersedes it, which is the test above this block.
        expect(cleared("system.updated")).toHaveLength(0);
    });

    it("clears an install that failed and was later installed another way", async () => {
        await saveAutoUpdatePolicy({ mode: "immediate", at: "05:00" });
        lastUpdateOutcome.mockResolvedValue({ exitCode: 1, endedAt: Date.now() + 60_000 });
        await checkForUpdate();
        await checkForUpdate();
        expect(raised("system.updated").at(-1)?.title).toContain("failed to install");

        // The host was updated by hand, so the build that failed here is serving.
        status = landed(SHA);
        await checkForUpdate();
        expect(cleared("system.updated")).toHaveLength(1);
        expect(rows.has("updates.installed")).toBe(false);
    });
});

describe("installing on its own", () => {
    it("installs nothing while the schedule is off", async () => {
        await saveAutoUpdatePolicy({ mode: "off", at: "05:00" });
        await checkForUpdate();
        expect(startHostUpdate).not.toHaveBeenCalled();
    });

    it("installs a published build straight away when told to, and only once", async () => {
        await saveAutoUpdatePolicy({ mode: "immediate", at: "05:00" });
        await checkForUpdate();
        await checkForUpdate();
        expect(startHostUpdate).toHaveBeenCalledTimes(1);
        expect(raised("system.updated")).toHaveLength(2);
    });

    it("tells the host which kind of update to run before starting one", async () => {
        await saveAutoUpdatePolicy({ mode: "immediate", at: "05:00" });
        await checkForUpdate();
        // The host reads a file, not an argument; publishing it after the start
        // would race the updater into running the wrong kind.
        expect(publishUpdateSource).toHaveBeenCalledWith("image");
        expect(publishUpdateSource.mock.invocationCallOrder[0]).toBeLessThan(
            startHostUpdate.mock.invocationCallOrder[0] as number
        );
    });

    it("copies its own database before starting one", async () => {
        setCapabilities({ ...LIMITED_CAPABILITIES, autoUpdate: true });
        await saveAutoUpdatePolicy({ mode: "immediate", at: "05:00" });
        await checkForUpdate();
        expect(copyBeforeUpdate.mock.invocationCallOrder[0]).toBeLessThan(
            startHostUpdate.mock.invocationCallOrder[0] as number
        );
    });

    it("copies nothing where an update cannot start from here", async () => {
        await startUpdate();
        expect(copyBeforeUpdate).not.toHaveBeenCalled();
    });

    it("waits for its window instead of installing when the build appears", async () => {
        // A window that has not come round yet whatever time the suite runs at:
        // the build is seen now, so tomorrow's window is always ahead of it.
        const now = new Date();
        const soon = new Date(now.getTime() + 30 * 60_000);
        const at = `${String(soon.getHours()).padStart(2, "0")}:${String(soon.getMinutes()).padStart(2, "0")}`;
        await saveAutoUpdatePolicy({ mode: "daily", at });
        await checkForUpdate();
        expect(raised("system.update")).toHaveLength(2);
        expect(startHostUpdate).not.toHaveBeenCalled();
    });

    it("installs once the window has passed", async () => {
        await saveAutoUpdatePolicy({ mode: "daily", at: "05:00" });
        // The build was noticed at 04:00 yesterday, so its 05:00 is long gone.
        rows.set(
            "updates.announced",
            `${SHA} ${new Date(Date.now() - 36 * 3_600_000).toISOString()}`
        );
        await checkForUpdate();
        expect(startHostUpdate).toHaveBeenCalledTimes(1);
    });

    it("reports an update that never got going, and does not keep trying it", async () => {
        startHostUpdate.mockResolvedValue("unreachable");
        await saveAutoUpdatePolicy({ mode: "immediate", at: "05:00" });
        await checkForUpdate();
        await checkForUpdate();

        expect(startHostUpdate).toHaveBeenCalledTimes(1);
        const alerts = raised("system.updated");
        expect(alerts).toHaveLength(2);
        expect(alerts[0]?.title).toContain("could not install");
    });

    it("reports an update that started and failed, once the updater says so", async () => {
        await saveAutoUpdatePolicy({ mode: "immediate", at: "05:00" });
        await checkForUpdate();
        notify.mockClear();

        // Still on the old build, and the log now carries a non-zero exit.
        lastUpdateOutcome.mockResolvedValue({ exitCode: 1, endedAt: Date.now() });
        await checkForUpdate();
        await checkForUpdate();

        const alerts = raised("system.updated");
        expect(alerts).toHaveLength(2);
        expect(alerts[0]?.title).toContain("failed to install");
        expect(startHostUpdate).toHaveBeenCalledTimes(1);
    });

    it("says nothing about a run that has not reported a result yet", async () => {
        await saveAutoUpdatePolicy({ mode: "immediate", at: "05:00" });
        await checkForUpdate();
        notify.mockClear();
        lastUpdateOutcome.mockResolvedValue({ exitCode: null, endedAt: Date.now() });
        await checkForUpdate();
        expect(notify).not.toHaveBeenCalled();
    });

    it("does not report the last run's failure as this one's", async () => {
        await saveAutoUpdatePolicy({ mode: "immediate", at: "05:00" });
        await checkForUpdate();
        notify.mockClear();

        // The updater has not truncated the log yet, so it still ends with the
        // exit marker of a run that failed before this install was started.
        lastUpdateOutcome.mockResolvedValue({ exitCode: 1, endedAt: Date.now() - 60_000 });
        await checkForUpdate();
        expect(notify).not.toHaveBeenCalled();

        // Once this run reports its own result, it is reported.
        lastUpdateOutcome.mockResolvedValue({ exitCode: 1, endedAt: Date.now() + 60_000 });
        await checkForUpdate();
        expect(raised("system.updated")).toHaveLength(2);
    });
});
