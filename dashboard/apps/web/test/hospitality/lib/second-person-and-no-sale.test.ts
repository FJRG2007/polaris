/**
 * Two people for a sensitive step: nobody signs off a void, a refund or a
 * discount on a check of their own - not with their own PIN on a shared
 * device, not as a manager signed in on their own check (another manager's
 * PIN does it) - unless the venue turns the rule off. A no-sale opens the
 * drawer only with a reason and a manager, is recorded on the till's shift,
 * and a retry opens nothing more.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000f1";
const ORDER = "0196f1d2-0000-7000-8000-0000000000f2";

const db = vi.hoisted(() => ({
    audit: vi.fn(async () => undefined),
    settings: null as unknown,
    venueFails: false,
    order: { waiterId: null as string | null, staffId: null as string | null },
    staff: [] as { id: string; name: string; role: string; pinHash: string }[],
    canManage: false,
    shift: { id: "0196f1d2-0000-7000-8000-0000000000f3" } as { id: string } | null,
    done: null as null | { id: string },
    printed: vi.fn(async () => "printed")
}));

vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        hospitalityVenue: {
            findUnique: vi.fn(async () => {
                if (db.venueFails) throw new Error("db down");
                return { lossPrevention: db.settings };
            })
        },
        hospitalityOrder: { findUnique: vi.fn(async () => db.order) },
        hospitalityAuditEvent: { count: vi.fn(async () => 0), findFirst: vi.fn(async () => db.done) },
        hospitalityStaff: { findMany: vi.fn(async () => db.staff) },
        hospitalityShift: { findFirst: vi.fn(async () => db.shift) },
        $transaction: vi.fn(async (run: (t: unknown) => Promise<unknown>) => run({}))
    }
}));
vi.mock("@polaris/app-host", () => ({
    host: { session: { requireUser: vi.fn(async () => ({ id: "u" })), sessionCan: vi.fn(async () => db.canManage) } }
}));
vi.mock("@polaris/core/link-password", () => ({ verifyLinkPassword: vi.fn(async (pin: string, hash: string) => hash === `hash:${pin}`) }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityTFor: vi.fn(), hospitalityT: vi.fn(async () => (k: string) => k) }));
vi.mock("@polaris-app/hospitality/src/lib/printing", () => ({ printNoSale: db.printed, quietly: async (_: string, run: () => Promise<unknown>) => run() }));
vi.mock("@polaris-app/hospitality/src/lib/audit", async (load) => ({ ...(await load<object>()), audit: db.audit }));

const { approver, discountApprover } = await import("@polaris-app/hospitality/src/lib/approval");
const { noSale } = await import("@polaris-app/hospitality/src/lib/loss-prevention");
const { NO_LIMITS } = await import("@polaris-app/hospitality/src/model/discount-limits");

const device = { id: "0196f1d2-0000-7000-8000-0000000000d1", name: "Bar tablet", device: true, venueId: VENUE };
const manager = { id: "u", name: "Lola" };
const refusal = (key: string) => expect.objectContaining({ key });

describe("hospitality approval by a second person", () => {
    beforeEach(() => {
        db.settings = null;
        db.venueFails = false;
        db.canManage = false;
        db.order = { waiterId: null, staffId: "s-lola" };
        db.staff = [
            { id: "s-lola", name: "Lola", role: "manager", pinHash: "hash:2580" },
            { id: "s-pepe", name: "Pepe", role: "manager", pinHash: "hash:1397" }
        ];
        db.audit.mockClear();
    });

    it("refuses the check's own waiter's PIN, and records the attempt", async () => {
        await expect(approver(device, "2580")(VENUE, ORDER)).rejects.toEqual(refusal("approval.samePerson"));
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), device, expect.objectContaining({ kind: "approval.self" }));
    });

    it("takes another manager's PIN on the same check", async () => {
        await expect(approver(device, "1397")(VENUE, ORDER)).resolves.toEqual({ id: "s-pepe", name: "Pepe", via: "pin" });
    });

    it("a manager signed in approves alone on someone else's check", async () => {
        db.canManage = true;
        db.order = { waiterId: "someone-else", staffId: null };
        await expect(approver(manager, undefined)(VENUE, ORDER)).resolves.toEqual({ id: "u", name: "Lola", via: "account" });
    });

    it("a manager signed in on their own check needs another manager's PIN", async () => {
        db.canManage = true;
        db.order = { waiterId: "u", staffId: null };
        await expect(approver(manager, undefined)(VENUE, ORDER)).rejects.toEqual(refusal("approval.samePerson"));
        await expect(approver(manager, "1397")(VENUE, ORDER)).resolves.toMatchObject({ name: "Pepe", via: "pin" });
    });

    it("a discount above the cap follows the same rule; within the cap nobody is asked", async () => {
        const limits = { ...NO_LIMITS, waiter: 1000 };
        await expect(discountApprover(device, undefined)(VENUE, 500, limits, ORDER)).resolves.toBeNull();
        await expect(discountApprover(device, "2580")(VENUE, 5000, limits, ORDER)).rejects.toEqual(refusal("approval.samePerson"));
        await expect(discountApprover(device, "1397")(VENUE, 5000, limits, ORDER)).resolves.toMatchObject({ name: "Pepe" });
    });

    it("a venue that turned the rule off lets the waiter's own manager PIN through", async () => {
        db.settings = { secondPerson: false };
        await expect(approver(device, "2580")(VENUE, ORDER)).resolves.toMatchObject({ name: "Lola" });
    });

    it("settings that cannot be read keep the rule on", async () => {
        db.venueFails = true;
        await expect(approver(device, "2580")(VENUE, ORDER)).rejects.toEqual(refusal("approval.samePerson"));
    });
});

describe("hospitality no-sale", () => {
    const input = { id: "0196f1d2-0000-7000-8000-0000000000e1", venueId: VENUE, reason: "change for the float" };

    beforeEach(() => {
        db.settings = null;
        db.venueFails = false;
        db.shift = { id: "0196f1d2-0000-7000-8000-0000000000f3" };
        db.done = null;
        db.audit.mockClear();
        db.printed.mockClear();
    });

    it("asks a manager, records it on the shift, and opens the drawer", async () => {
        const approve = vi.fn(async () => ({ id: "s-pepe", name: "Pepe", via: "pin" as const }));
        await expect(noSale(input, device, approve)).resolves.toEqual({ printed: "printed" });
        expect(approve).toHaveBeenCalledWith(VENUE);
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), device, expect.objectContaining({ kind: "drawer.nosale", subjectId: input.id, shiftId: db.shift!.id, payload: expect.objectContaining({ reason: input.reason, approvedBy: { id: "s-pepe", name: "Pepe", via: "pin" } }) }));
        expect(db.printed).toHaveBeenCalledWith(VENUE, expect.objectContaining({ id: input.id, approvedBy: "Pepe" }));
    });

    it("a refused approval opens nothing and records nothing", async () => {
        const { HospitalityRefusal } = await import("@polaris-app/hospitality/src/lib/outcome");
        const approve = vi.fn(async () => { throw new HospitalityRefusal("approval.needed"); });
        await expect(noSale(input, device, approve)).rejects.toEqual(refusal("approval.needed"));
        expect(db.audit).not.toHaveBeenCalled();
        expect(db.printed).not.toHaveBeenCalled();
    });

    it("with no open till it is refused", async () => {
        db.shift = null;
        await expect(noSale(input, device, vi.fn())).rejects.toEqual(refusal("till.noShift"));
    });

    it("a retry of the same no-sale opens nothing more", async () => {
        db.done = { id: "e" };
        const approve = vi.fn();
        await expect(noSale(input, device, approve)).resolves.toEqual({ printed: null });
        expect(approve).not.toHaveBeenCalled();
        expect(db.printed).not.toHaveBeenCalled();
    });

    it("a venue that turned approval off still records who opened it and why", async () => {
        db.settings = { noSaleApproval: false };
        const approve = vi.fn();
        await noSale(input, device, approve);
        expect(approve).not.toHaveBeenCalled();
        expect(db.audit).toHaveBeenCalledWith(expect.anything(), device, expect.objectContaining({ kind: "drawer.nosale", payload: expect.objectContaining({ approvedBy: null }) }));
    });
});
