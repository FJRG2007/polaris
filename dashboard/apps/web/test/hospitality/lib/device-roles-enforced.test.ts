/**
 * The server, not the screen, keeps a device inside its role: a waiter's
 * handheld calling the kitchen's actions is refused before anything is read
 * (BUG-0107), the kitchen screen is let in, a signed-in person is never
 * judged by a role. A carry to the LAN address is redeemed once only.
 */

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
    role: "handheld" as string,
    cookie: "token" as string | null,
    deleted: 1,
    readKitchen: vi.fn(async () => []),
    requirePermission: vi.fn(async () => ({ id: "user-1", name: "Ana" }))
}));

vi.mock("@polaris/db", () => ({
    Prisma: { DbNull: null, PrismaClientKnownRequestError: class extends Error {} },
    prisma: {
        hospitalityDevice: {
            findUnique: vi.fn(async () => ({ id: "dev-1", name: "PDA 1", venueId: "venue-a", role: db.role, revokedAt: null, lastSeenAt: new Date() })),
            update: vi.fn(),
            updateMany: vi.fn(async () => ({ count: 1 }))
        },
        hospitalityDeviceLink: {
            findUnique: vi.fn(async () => ({ id: "link-1", deviceId: "dev-1", expiresAt: new Date(Date.now() + 60_000) })),
            deleteMany: vi.fn(async () => {
                const count = db.deleted;
                db.deleted = 0;
                return { count };
            })
        },
        $transaction: async (work: (tx: unknown) => unknown) => work((await import("@polaris/db")).prisma)
    }
}));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (db.cookie ? { value: db.cookie } : undefined) }) }));
vi.mock("@polaris/app-host", () => ({ host: { session: { requirePermission: db.requirePermission } } }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: async () => (key: string) => key }));
vi.mock("@polaris-app/hospitality/src/lib/till", () => ({ readKitchen: db.readKitchen }));

const { outcome } = await import("@polaris-app/hospitality/src/lib/outcome");
const { readKitchenAction } = await import("@polaris-app/hospitality/src/actions/till");
const devices = await import("@polaris-app/hospitality/src/lib/devices");

const venueA = "00000000-0000-4000-8000-00000000000a";

describe("hospitality device roles on the server", () => {
    beforeEach(() => {
        db.readKitchen.mockClear();
        db.requirePermission.mockClear();
        db.cookie = "token";
        db.deleted = 1;
    });

    it("refuses a handheld the kitchen tickets and reads nothing", async () => {
        db.role = "handheld";
        const answer = await readKitchenAction({ venueId: venueA });
        expect(answer).toEqual({ ok: false, error: "devices.notAllowed" });
        expect(db.readKitchen).not.toHaveBeenCalled();
    });

    it("lets the kitchen screen, and a device linked before roles as a station, read them", async () => {
        for (const role of ["kds", "display"]) {
            db.role = role;
            const work = vi.fn(async () => ({}));
            expect(await outcome("hospitality.use", work, "kitchen")).toEqual({ ok: true });
            expect(work).toHaveBeenCalledWith(expect.objectContaining({ device: true, role: "kds" }));
        }
    });

    it("refuses the customer screen a payment", async () => {
        db.role = "customer";
        const work = vi.fn(async () => ({}));
        expect(await outcome("hospitality.use", work, "pay")).toEqual({ ok: false, error: "devices.notAllowed" });
        expect(work).not.toHaveBeenCalled();
    });

    it("judges a signed-in person by their permission, never by a role", async () => {
        db.cookie = null;
        const work = vi.fn(async () => ({}));
        expect(await outcome("hospitality.use", work, "kitchen")).toEqual({ ok: true });
        expect(db.requirePermission).toHaveBeenCalledWith("hospitality.use");
    });

    it("names a kind of work on every action a device can call", () => {
        // The overload makes it a type error to leave it out; this keeps a cast from slipping one past.
        for (const file of ["catalog", "display", "orders", "reservations", "till"]) {
            const source = readFileSync(new URL(`../../../../hospitality/src/actions/${file}.ts`, import.meta.url), "utf8");
            expect(source).not.toMatch(/outcome\([^)]*as never/);
        }
    });

    it("redeems a carry once: the second try gets nothing", async () => {
        const first = await devices.redeemCarry("c".repeat(43));
        expect(first).toMatchObject({ deviceId: "dev-1", token: expect.any(String) });
        expect(await devices.redeemCarry("c".repeat(43))).toBeNull();
    });
});
