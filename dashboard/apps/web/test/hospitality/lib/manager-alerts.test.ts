/**
 * The bell for the managers when an offline refund or reopen comes back
 * unconfirmed or refused: everybody who can manage the venue, in their own
 * language, one bell per step however often it is reported, and never a
 * failure for the step itself.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000c1";

const state = vi.hoisted(() => ({
    managers: ["m1", "m2"] as string[],
    locales: { m1: "en-US", m2: "es-ES" } as Record<string, string>,
    notify: vi.fn(async () => ({ inapp: "created" })),
    venue: { name: "Bar Sol", currency: "EUR" } as null | { name: string; currency: string }
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        hospitalityVenue: { findUnique: vi.fn(async () => state.venue) },
        hospitalityOrder: { findUnique: vi.fn(async () => ({ ticketNo: "T-12" })) }
    }
}));
vi.mock("@polaris/app-host", () => ({
    host: {
        accessHolders: { usersWithPermission: vi.fn(async () => state.managers) },
        i18nLocaleService: { getUserLocale: vi.fn(async (id: string) => state.locales[id] ?? "en-US") },
        notificationsDispatch: { notify: state.notify }
    }
}));

const { tellManagers, OFFLINE_STEP_EVENT } = await import("@polaris-app/hospitality/src/lib/manager-alerts");
const core = await import("@polaris/core");
// The kind is Hospitality's own, from its manifest, as a server with its bundle loaded has it.
const { registerPackageIntegrations } = await import("../../helpers/app-integrations");
registerPackageIntegrations();

const unconfirmed = { venueId: VENUE, orderId: ORDER, step: "refund", outcome: "unconfirmed", amount: 400, by: "Ana", reason: "Cold", stepId: "r1" } as const;

describe("telling the managers about an offline step", () => {
    beforeEach(() => {
        state.notify.mockClear();
        state.managers = ["m1", "m2"];
        state.venue = { name: "Bar Sol", currency: "EUR" };
    });

    it("is a declared event of the hospitality group, on the bell by default", () => {
        const event = core.notificationEvent(OFFLINE_STEP_EVENT);
        expect(event).toMatchObject({ group: "hospitality", defaults: { inapp: true } });
    });

    it("tells every manager, each in their own language, with the amount and who took it", async () => {
        await tellManagers(unconfirmed);
        expect(state.notify).toHaveBeenCalledTimes(2);
        const [english, spanish] = state.notify.mock.calls.map((c) => (c as unknown as [Record<string, unknown>])[0]);
        expect(english).toMatchObject({ userId: "m1", event: OFFLINE_STEP_EVENT, href: "/hospitality/till", level: "warning", dedupKey: `${OFFLINE_STEP_EVENT}:unconfirmed:r1` });
        expect(english!.title).toBe("Refund on T-12 at Bar Sol has no manager approval");
        expect(english!.body).toContain("Ana");
        expect(english!.body).toContain("Cold");
        expect(english!.body).toMatch(/4\.00/);
        expect(spanish!.title).toBe("Reembolso de T-12 en Bar Sol sin aprobación de un encargado");
        expect(spanish!.body).toMatch(/4,00/);
    });

    it("says why a refused step could not be applied, as a danger", async () => {
        await tellManagers({ ...unconfirmed, step: "reopen", outcome: "refused", amount: null, refusal: "refund.notPaid", stepId: "reopen:x" });
        const sent = (state.notify.mock.calls[0] as unknown as [Record<string, unknown>])[0];
        expect(sent).toMatchObject({ level: "danger", title: "Reopen of T-12 at Bar Sol was refused" });
        expect(String(sent.body)).not.toContain("{");
    });

    it("never fails the step when the bell cannot be raised", async () => {
        state.notify.mockRejectedValueOnce(new Error("down"));
        await expect(tellManagers(unconfirmed)).resolves.toBeUndefined();
        state.venue = null;
        state.notify.mockClear();
        await tellManagers(unconfirmed);
        expect(state.notify).not.toHaveBeenCalled();
    });
});
