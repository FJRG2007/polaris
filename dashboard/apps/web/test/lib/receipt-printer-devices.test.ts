/**
 * Printers a till device sends itself, on the server side: which settings
 * save, how a device claims and settles its jobs through the one queue, how a
 * printer whose device went quiet counts as unreachable, how a Star or page
 * printer is encoded, and the sweep that finds network printers.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    printers: [] as { id: string; holder: string | null; transport: string }[],
    jobs: [] as { id: string; printerId: string; state: string; payload: Buffer; attempts: number; createdAt: Date; nextAt: Date; problem?: string | null }[],
    printerUpdates: [] as unknown[],
    profile: null as Record<string, unknown> | null,
    enqueue: vi.fn(async (..._args: unknown[]) => ({ id: "job-1", created: true }))
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        receiptPrinter: {
            findMany: vi.fn(async ({ where }: { where: { holder: string } }) => db.printers.filter((p) => p.holder === where.holder && p.transport !== "lan").map((p) => ({ id: p.id }))),
            findUnique: vi.fn(async () => db.profile),
            updateMany: vi.fn(async () => ({ count: 1 })),
            update: vi.fn(async (args: unknown) => {
                db.printerUpdates.push(args);
                return {};
            })
        },
        receiptPrintJob: {
            findMany: vi.fn(async ({ where, take }: { where: { printerId: { in: string[] } }; take: number }) =>
                db.jobs.filter((j) => where.printerId.in.includes(j.printerId) && j.state === "queued").slice(0, take)
            ),
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
                const job = db.jobs.find((j) => j.id === where.id);
                if (!job) return null;
                const printer = db.printers.find((p) => p.id === job.printerId)!;
                return { ...job, printer: { holder: printer.holder } };
            }),
            updateMany: vi.fn(async ({ where, data }: { where: { id: string; state: string }; data: Record<string, unknown> }) => {
                const job = db.jobs.find((j) => j.id === where.id && j.state === where.state);
                if (!job) return { count: 0 };
                job.state = String(data.state);
                if (data.problem !== undefined) job.problem = data.problem as string | null;
                return { count: 1 };
            })
        }
    }
}));
vi.mock("@/lib/receipt-print/print-queue", () => ({
    enqueue: db.enqueue,
    QueueFullError: class QueueFullError extends Error {},
    RETRY_FOR_MS: 30 * 60_000,
    retryDelayMs: (attempts: number) => Math.min(60_000, 2000 * 2 ** Math.max(0, attempts - 1))
}));
vi.mock("@/lib/host-address", () => ({ getHostLanIps: vi.fn(async () => ["192.168.1.5"]) }));

const devices = await import("@/lib/receipt-print/device-jobs");
const printers = await import("@/lib/receipt-print/printers");
const discover = await import("@/lib/receipt-print/discover");

const P1 = "0196f1d2-0000-7000-8000-0000000000b1";
const J = (n: number) => `0196f1d2-0000-7000-8000-00000000000${n}`;
const HOLDER = "a1b2c3d4e5f6a7b8";

beforeEach(() => {
    db.printers = [{ id: P1, holder: HOLDER, transport: "usb" }];
    db.jobs = [
        { id: J(1), printerId: P1, state: "queued", payload: Buffer.from([0x1b, 0x40]), attempts: 0, createdAt: new Date(), nextAt: new Date() },
        { id: J(2), printerId: P1, state: "queued", payload: Buffer.from([0x41]), attempts: 0, createdAt: new Date(), nextAt: new Date() }
    ];
    db.printerUpdates = [];
    db.enqueue.mockClear();
});

describe("device jobs", () => {
    it("hands a device the due jobs of the printers it holds, claimed so no one else sends them", async () => {
        const jobs = await devices.claimDeviceJobs(HOLDER);
        expect(jobs).toEqual([
            { id: J(1), printerId: P1, payload: Buffer.from([0x1b, 0x40]).toString("base64") },
            { id: J(2), printerId: P1, payload: Buffer.from([0x41]).toString("base64") }
        ]);
        expect(db.jobs.map((j) => j.state)).toEqual(["sending", "sending"]);
        // A second ask gets nothing: they are already out.
        await expect(devices.claimDeviceJobs(HOLDER)).resolves.toEqual([]);
    });

    it("gives a device that holds no printer nothing, and refuses a malformed id", async () => {
        await expect(devices.claimDeviceJobs("someone-else-123")).resolves.toEqual([]);
        await expect(devices.claimDeviceJobs("../etc")).rejects.toThrow();
    });

    it("settles printed, not sent (back in the queue) and unknown (never resent blind)", async () => {
        await devices.claimDeviceJobs(HOLDER);
        await expect(devices.settleDeviceJob(HOLDER, J(1), { kind: "printed" })).resolves.toBe(true);
        await expect(devices.settleDeviceJob(HOLDER, J(2), { kind: "not-sent", problem: "unreachable" })).resolves.toBe(true);
        expect(db.jobs.map((j) => j.state)).toEqual(["printed", "queued"]);
        expect(db.printerUpdates.at(-1)).toMatchObject({ where: { id: P1 }, data: { problem: "unreachable" } });
        await devices.claimDeviceJobs(HOLDER);
        await expect(devices.settleDeviceJob(HOLDER, J(2), { kind: "unknown" })).resolves.toBe(true);
        expect(db.jobs[1]!.state).toBe("uncertain");
    });

    it("lets only the holding device settle, and only once", async () => {
        await devices.claimDeviceJobs(HOLDER);
        await expect(devices.settleDeviceJob("another-device-1", J(1), { kind: "printed" })).resolves.toBe(false);
        await expect(devices.settleDeviceJob(HOLDER, J(1), { kind: "printed" })).resolves.toBe(true);
        await expect(devices.settleDeviceJob(HOLDER, J(1), { kind: "printed" })).resolves.toBe(false);
    });

    it("fails a job for good once it has been retried for the whole window", async () => {
        db.jobs[0]!.createdAt = new Date(Date.now() - 31 * 60_000);
        await devices.claimDeviceJobs(HOLDER);
        await devices.settleDeviceJob(HOLDER, J(1), { kind: "not-sent", problem: "paper-out" });
        expect(db.jobs[0]!.state).toBe("failed");
    });
});

describe("printer settings", () => {
    const base = { name: "Barra", paper: "80" as const };

    it("needs a local address for a network printer and the holding device for any other", () => {
        expect(printers.printerInput.safeParse({ ...base, address: "192.168.1.50" }).success).toBe(true);
        expect(printers.printerInput.safeParse({ ...base, address: "8.8.8.8" }).success).toBe(false);
        expect(printers.printerInput.safeParse({ ...base, transport: "usb" }).success).toBe(false);
        expect(printers.printerInput.safeParse({ ...base, transport: "usb", holder: HOLDER, deviceLabel: "USB POS-80" }).success).toBe(true);
        expect(printers.printerInput.safeParse({ ...base, transport: "usb", holder: "bad id!" }).success).toBe(false);
    });

    it("takes a page only through a driver, and only a page through the print dialog", () => {
        expect(printers.printerInput.safeParse({ ...base, transport: "system", holder: HOLDER, commandSet: "page" }).success).toBe(true);
        expect(printers.printerInput.safeParse({ ...base, transport: "system", holder: HOLDER }).success).toBe(false);
        expect(printers.printerInput.safeParse({ ...base, transport: "desktop", holder: HOLDER, commandSet: "page" }).success).toBe(true);
        expect(printers.printerInput.safeParse({ ...base, transport: "usb", holder: HOLDER, commandSet: "page" }).success).toBe(false);
        expect(printers.printerInput.safeParse({ ...base, address: "192.168.1.50", commandSet: "page" }).success).toBe(false);
        expect(printers.printerInput.safeParse({ ...base, address: "192.168.1.50", commandSet: "star" }).success).toBe(true);
    });

    it("counts a device printer whose device has gone quiet as unreachable, so its tickets go to the backup", () => {
        const row = { id: P1, name: "USB", transport: "usb", address: "", port: 9100, paper: "58", commandSet: "escpos", codepage: "cp858", cutter: true, holder: HOLDER, deviceLabel: "USB POS-58", role: "receipt", problem: null };
        const now = Date.now();
        expect(printers.view({ ...row, checkedAt: new Date(now - 10_000) }, now).problem).toBeNull();
        expect(printers.view({ ...row, checkedAt: new Date(now - printers.HOLDER_SILENT_MS - 1) }, now).problem).toBe("unreachable");
        expect(printers.view({ ...row, checkedAt: null }, now).problem).toBe("unreachable");
        // A network printer is checked by the server itself, not by a device's check-ins.
        expect(printers.view({ ...row, transport: "lan", address: "192.168.1.50", checkedAt: null }, now).problem).toBeNull();
        // Old rows read as they were saved: unknown values fall back to the defaults.
        expect(printers.view({ ...row, transport: "fax", commandSet: "pcl", codepage: "utf8", checkedAt: null }, now)).toMatchObject({ transport: "lan", commandSet: "escpos", codepage: "cp858" });
    });

    it("encodes a ticket in the printer's language", async () => {
        db.profile = { paper: "80", columns: null, codepage: "cp858", codepageNumber: null, impact: false, commandSet: "star", cutter: true };
        await printers.openDrawer(P1, "drawer:1");
        const star = [...(db.enqueue.mock.calls[0]![2] as Uint8Array)];
        // ESC @ CAN, ESC GS t 4, then BEL for the first drawer.
        expect(star).toEqual([0x1b, 0x40, 0x18, 0x1b, 0x1d, 0x74, 4, 0x07]);
    });

    it("answers no-drawer for a printer reached through its driver, which cannot pulse one", async () => {
        db.profile = { paper: "80", columns: null, codepage: "cp858", codepageNumber: null, impact: false, commandSet: "page", cutter: true };
        await expect(printers.openDrawer(P1, "drawer:1")).resolves.toEqual({ ok: false, reason: "no-drawer" });
        expect(db.enqueue).not.toHaveBeenCalled();
    });
});

describe("network discovery", () => {
    it("sweeps each local /24 once, the host's first, and never a public or loopback one", () => {
        expect(discover.subnetsToScan(["192.168.1.5", "10.0.0.7", "192.168.1.80", "8.8.8.8", "127.0.0.1", null])).toEqual(["192.168.1", "10.0.0"]);
        expect(discover.subnetsToScan(["10.0.1.1", "10.0.2.1", "10.0.3.1", "10.0.4.1", "10.0.5.1"])).toHaveLength(discover.MAX_SUBNETS);
    });

    it("lists what answered on 9100 with the model it reports", async () => {
        const probe = vi.fn(async (address: string) => address === "192.168.1.50" || address === "192.168.1.51");
        const model = vi.fn(async (address: string) => (address === "192.168.1.50" ? "TM-T20II" : null));
        const found = await discover.sweep(["192.168.1"], { probe, model });
        expect(probe).toHaveBeenCalledTimes(254);
        expect(found).toEqual([
            { address: "192.168.1.50", port: 9100, model: "TM-T20II" },
            { address: "192.168.1.51", port: 9100, model: null }
        ]);
    });

    it("refuses to probe anything that is not a local printer address", async () => {
        await expect(discover.probe("8.8.8.8", 9100)).resolves.toBe(false);
        await expect(discover.probe("127.0.0.1", 9100)).resolves.toBe(false);
        await expect(discover.probe("192.168.1.50", 22)).resolves.toBe(false);
    });
});
