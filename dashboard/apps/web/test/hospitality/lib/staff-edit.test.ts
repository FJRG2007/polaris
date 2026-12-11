/**
 * Someone on the staff changed after they were added: a new name and role, a
 * new PIN that nobody else at the venue has, their PIN kept when none is
 * typed, or taken away. The trail says what changed, never the PIN.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-0000000000a1";
const ANA = "0196f1d2-0000-7000-8000-0000000000b1";
const LUIS = "0196f1d2-0000-7000-8000-0000000000b2";

class Refusal extends Error {
    constructor(readonly key: string) {
        super(key);
    }
}

type Person = { id: string; venueId: string; name: string; role: string; pinHash: string | null; active: boolean };

const db = vi.hoisted(() => ({
    staff: [] as Person[],
    audit: vi.fn(async (..._args: unknown[]) => undefined)
}));

vi.mock("@polaris/core/link-password", () => ({
    hashLinkPassword: async (pin: string) => `hash:${pin}`,
    verifyLinkPassword: async (pin: string, hash: string) => hash === `hash:${pin}`
}));
// "Works at the venue" (model/staff-venues) read as the venue it names: these people have no other venues.
const atVenue = <W extends Record<string, unknown>>(w: W): W => {
    const or = w.OR as Array<{ venueId?: string; alsoVenueIds?: unknown }> | undefined;
    if (or?.[0]?.venueId !== undefined && or[1]?.alsoVenueIds) {
        const { OR: _or, ...rest } = w;
        return { ...rest, venueId: or[0].venueId } as unknown as W;
    }
    const and = w.AND as Array<Record<string, unknown>> | undefined;
    return and ? (Object.assign({}, ...and.map(atVenue)) as W) : w;
};

vi.mock("@polaris/db", () => {
    const where = (p: Person, w: Record<string, unknown>) =>
        p.venueId === w.venueId &&
        (w.active === undefined || p.active === w.active) &&
        (w.id === undefined || p.id === w.id) &&
        (!w.NOT || p.id !== (w.NOT as { id: string }).id) &&
        (!w.pinHash || p.pinHash !== null);
    const staff = {
        // A copy, as the database returns: a later update never changes what was read.
        findFirst: async ({ where: w }: { where: Record<string, unknown> }) => {
            const found = db.staff.find((p) => where(p, atVenue(w)));
            return found ? { alsoVenueIds: [], ...found } : null;
        },
        findMany: async ({ where: w }: { where: Record<string, unknown> }) => db.staff.filter((p) => where(p, atVenue(w))),
        update: async ({ where: w, data }: { where: { id: string }; data: Partial<Person> }) => Object.assign(db.staff.find((p) => p.id === w.id)!, data)
    };
    return { Prisma: {}, prisma: { hospitalityStaff: staff, $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({ hospitalityStaff: staff }) } };
});
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/audit", () => ({ audit: db.audit }));

const { editStaff } = await import("@polaris-app/hospitality/src/lib/staff");
const { staffEditInput } = await import("@polaris-app/hospitality/src/model/order-schemas");

const owner = { id: "owner", name: "Owner" };
const edit = (input: Record<string, unknown>) => editStaff(staffEditInput.parse({ venueId: VENUE, id: ANA, name: "Ana", role: "waiter", ...input }), owner);

beforeEach(() => {
    db.staff = [
        { id: ANA, venueId: VENUE, name: "Ana", role: "waiter", pinHash: "hash:2580", active: true },
        { id: LUIS, venueId: VENUE, name: "Luis", role: "manager", pinHash: "hash:7391", active: true }
    ];
    db.audit.mockClear();
});

describe("editing someone on the staff", () => {
    it("renames them and changes their role, keeping their PIN when none is typed", async () => {
        await edit({ name: "Ana María", role: "bar" });
        expect(db.staff[0]).toMatchObject({ name: "Ana María", role: "bar", pinHash: "hash:2580" });
        expect(db.audit.mock.calls[0]![2]).toMatchObject({ kind: "staff.edit", subjectId: ANA, payload: { before: { name: "Ana", role: "waiter" }, after: { name: "Ana María", role: "bar" }, pin: "kept" } });
    });

    it("gives them a new PIN, and never writes the PIN to the trail", async () => {
        await edit({ pin: "4826" });
        expect(db.staff[0]!.pinHash).toBe("hash:4826");
        expect(JSON.stringify(db.audit.mock.calls[0])).not.toContain("4826");
    });

    it("refuses a PIN someone else at the venue already has", async () => {
        await expect(edit({ pin: "7391" })).rejects.toMatchObject({ key: "managers.pinTaken" });
        expect(db.staff[0]!.pinHash).toBe("hash:2580");
        expect(db.audit).not.toHaveBeenCalled();
    });

    it("lets them type their own PIN again", async () => {
        await expect(edit({ pin: "2580" })).resolves.toBeUndefined();
    });

    it("takes their PIN away when asked", async () => {
        await edit({ clearPin: true });
        expect(db.staff[0]!.pinHash).toBeNull();
    });

    it("refuses someone who left", async () => {
        db.staff[0]!.active = false;
        await expect(edit({ name: "Ana" })).rejects.toMatchObject({ key: "staff.gone" });
    });

    it("validates with the PIN rules: easy PINs, a PIN with clearPin, an empty name, a role it does not know", () => {
        const ok = (input: Record<string, unknown>) => staffEditInput.safeParse({ venueId: VENUE, id: ANA, name: "Ana", role: "waiter", ...input }).success;
        expect(ok({})).toBe(true);
        expect(ok({ pin: "1234" })).toBe(false);
        expect(ok({ pin: "0000" })).toBe(false);
        expect(ok({ pin: "12" })).toBe(false);
        expect(ok({ pin: "4826", clearPin: true })).toBe(false);
        expect(ok({ name: "   " })).toBe(false);
        expect(ok({ role: "owner" })).toBe(false);
    });
});
