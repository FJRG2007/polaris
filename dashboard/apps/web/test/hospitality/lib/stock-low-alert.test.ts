/**
 * The low-stock bell: everybody who runs the venue hears that an item reached
 * its threshold, each in their own language with the amounts in the item's
 * unit, once per crossing (the same crossing reported twice is one bell), and
 * the bell opens the stock screen.
 */

import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readAppPackage } from "../../../../../scripts/app-package.mjs";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";

const state = vi.hoisted(() => ({
    notify: vi.fn(async (_alert: Record<string, unknown>) => ({ inapp: "created" })),
    venue: { name: "Bar Sol" } as null | { name: string }
}));

vi.mock("@polaris/db", () => ({
    prisma: { hospitalityVenue: { findUnique: vi.fn(async () => state.venue) } }
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        accessHolders: { usersWithPermission: vi.fn(async () => ["m1", "m2"]) },
        i18nLocaleService: {
            getUserLocale: vi.fn(async (id: string) => (id === "m2" ? "es-ES" : "en-US"))
        },
        notificationsDispatch: { notify: state.notify }
    }
}));

const { tellStockLow, STOCK_LOW_EVENT } =
    await import("@polaris-app/hospitality/src/lib/manager-alerts");

const since = new Date("2029-01-25T20:00:00Z");
const alert = {
    venueId: VENUE,
    itemId: "i1",
    name: "Harina",
    unit: "kg" as const,
    onHand: 1.5,
    low: 2,
    since
};

describe("telling the managers stock is low", () => {
    beforeEach(() => {
        state.notify.mockClear();
        state.venue = { name: "Bar Sol" };
    });

    it("tells every manager in their language, keyed to the crossing so it rings once", async () => {
        await tellStockLow(alert);
        const [english, spanish] = state.notify.mock.calls.map((call) => call[0]);
        expect(english).toMatchObject({
            userId: "m1",
            event: STOCK_LOW_EVENT,
            href: "/hospitality/stock",
            level: "warning",
            dedupKey: `${STOCK_LOW_EVENT}:${VENUE}:i1:${since.getTime()}`
        });
        expect(english!.title).toBe("Harina is running low at Bar Sol");
        expect(english!.body).toBe("1.5 kg left, low at 2 kg");
        expect(spanish!.title).toBe("Harina bajo mínimo en Bar Sol");
        expect(spanish!.body).toBe("Quedan 1,5 kg, mínimo 2 kg");
        expect(spanish!.dedupKey).toBe(english!.dedupKey);
    });

    it("never fails the sale it reports on", async () => {
        state.notify.mockRejectedValueOnce(new Error("down"));
        await expect(tellStockLow(alert)).resolves.toBeUndefined();
        state.venue = null;
        state.notify.mockClear();
        await tellStockLow(alert);
        expect(state.notify).not.toHaveBeenCalled();
    });

    it("is a kind of alert the app declares, opening the stock", () => {
        const manifest = readAppPackage(join(process.cwd(), "..", "hospitality", "package.json"));
        const kind = manifest.polaris.catalog.notificationKinds.find(
            (k: { id: string }) => k.id === STOCK_LOW_EVENT
        );
        expect(kind).toMatchObject({
            target: "/hospitality/stock",
            defaults: { inapp: true, email: false }
        });
    });
});
