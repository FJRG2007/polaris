/**
 * The Z on the owner's phone: when a till closes, everybody who runs the
 * venue hears what the shift sold and whether the drawer matched, in their own
 * language, once per shift, and the bell opens the reports.
 */

import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readAppPackage } from "../../../../../scripts/app-package.mjs";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";

const state = vi.hoisted(() => ({
    managers: ["m1", "m2"] as string[],
    locales: { m1: "en-US", m2: "es-ES" } as Record<string, string>,
    notify: vi.fn(async (_alert: Record<string, unknown>) => ({ inapp: "created" })),
    venue: { name: "Bar Sol", currency: "EUR" } as null | { name: string; currency: string }
}));

vi.mock("@polaris/db", () => ({
    prisma: { hospitalityVenue: { findUnique: vi.fn(async () => state.venue) } }
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        accessHolders: { usersWithPermission: vi.fn(async () => state.managers) },
        i18nLocaleService: {
            getUserLocale: vi.fn(async (id: string) => state.locales[id] ?? "en-US")
        },
        notificationsDispatch: { notify: state.notify }
    }
}));

const { tellZClosed, Z_CLOSED_EVENT } =
    await import("@polaris-app/hospitality/src/lib/manager-alerts");

const z = {
    venueId: VENUE,
    shiftId: "s1",
    zNumber: 12,
    sales: 125_000,
    counted: 30_000,
    expected: 30_500
};

describe("telling the managers a till closed", () => {
    beforeEach(() => {
        state.notify.mockClear();
        state.venue = { name: "Bar Sol", currency: "EUR" };
    });

    it("tells every manager, each in their own language, the sales and how the drawer came out", async () => {
        await tellZClosed(z);
        expect(state.notify).toHaveBeenCalledTimes(2);
        const [english, spanish] = state.notify.mock.calls.map((call) => call[0]);
        expect(english).toMatchObject({
            userId: "m1",
            event: Z_CLOSED_EVENT,
            href: "/hospitality/reports",
            level: "warning",
            dedupKey: `${Z_CLOSED_EVENT}:s1`
        });
        expect(english!.title).toBe("Z 12 closed at Bar Sol");
        expect(english!.body).toMatch(/1,250\.00/);
        expect(english!.body).toMatch(/5\.00.* short$/);
        expect(spanish!.title).toBe("Z 12 cerrada en Bar Sol");
        expect(spanish!.body).toMatch(/de menos$/);
    });

    it("says the drawer matched, as news rather than a warning", async () => {
        await tellZClosed({ ...z, counted: 30_500 });
        expect(state.notify.mock.calls[0]![0]).toMatchObject({ level: "info" });
        expect(state.notify.mock.calls[0]![0].body).toMatch(/Drawer matches$/);
    });

    it("never fails the close it reports on", async () => {
        state.notify.mockRejectedValueOnce(new Error("down"));
        await expect(tellZClosed(z)).resolves.toBeUndefined();
        state.venue = null;
        state.notify.mockClear();
        await tellZClosed(z);
        expect(state.notify).not.toHaveBeenCalled();
    });

    it("is a kind of alert the app declares, opening the reports", () => {
        const manifest = readAppPackage(join(process.cwd(), "..", "hospitality", "package.json"));
        const kind = manifest.polaris.catalog.notificationKinds.find(
            (k: { id: string }) => k.id === Z_CLOSED_EVENT
        );
        expect(kind).toMatchObject({
            target: "/hospitality/reports",
            defaults: { inapp: true, email: false }
        });
    });
});
