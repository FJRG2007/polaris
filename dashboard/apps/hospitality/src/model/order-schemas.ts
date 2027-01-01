/**
 * Inputs of the floor and the order screens. Ids of orders and lines are made
 * by the device (`crypto.randomUUID()`), which is what lets a retried or
 * replayed request change nothing the second time.
 */

import { TAX_CLASSES } from "./tax-presets";
import { CUSTOM_NAME_MAX, CUSTOM_ROUTES } from "./custom-item";
import { z } from "zod";
import { ALLERGEN_KEYS, allergenList } from "./allergens";
import { PIN_ROLES } from "./discount-limits";
import { deliveryDetails } from "./delivery-schemas";
import { setPickSchema } from "./set-menus";
import { OTHER_TEXT_MAX } from "./modifiers";
import { NOTE_TARGETS } from "./check-note";

const id = z.string().uuid();

/** The order version the device showed; a change on a stale view is refused. */
const version = z.number().int().min(0).optional();

export const TABLE_SHAPES = ["square", "round", "long"] as const;

export const venueOnly = z.object({ venueId: id });

/** Call a takeaway order (ready) or take the call back; collected takes it off the screen. */
export const callInput = z.object({ orderId: id, ready: z.boolean() });
export const collectInput = z.object({ orderId: id, collected: z.boolean().default(true) });
/** The calling screen's load: the signed-in person's venue, or the device's. */
export const callingInput = z.object({ venueId: id.nullable() });

/** How many guests sit at an order's table: the floor fills that many chairs. */
export const coversInput = z.object({ orderId: id, covers: z.number().int().min(0).max(500) });

export const openOrderInput = z.object({
    id,
    venueId: id,
    tableId: id.nullable(),
    label: z.string().trim().max(60).default(""),
    covers: z.number().int().min(0).max(500).default(0),
    // A takeaway or counter order: no table, a number the customer is called by.
    takeaway: z.boolean().default(false),
    // A delivery: no table and no number, the customer and the address instead (lib/delivery).
    delivery: deliveryDetails.optional(),
    // A delivery-only brand the check sells as (an area with no rooms): its menu, prices and name on the papers.
    areaId: id.nullable().optional()
}).refine((v) => !v.areaId || v.tableId === null, { path: ["areaId"], message: "brandAtTable" });
export type OpenOrderInput = z.infer<typeof openOrderInput>;

export const addLinesInput = z.object({
    orderId: id,
    // When the device queued the round (ms), so one that waited offline keeps that hour.
    offlineAt: z.number().int().positive().optional(),
    lines: z
        .array(
            z.object({
                id,
                // Null for an item that is not on the menu: `custom` says what it is (model/custom-item).
                productId: id.nullable().default(null),
                custom: z
                    .object({
                        name: z.string().trim().min(1).max(CUSTOM_NAME_MAX),
                        taxClass: z.enum(TAX_CLASSES).nullable().default(null),
                        route: z.enum(CUSTOM_ROUTES).default("direct")
                    })
                    .optional(),
                quantity: z.number().int().min(1).max(999),
                modifierIds: z.array(z.string().min(1).max(40)).max(40).default([]),
                // The words typed for "Other" options, by option id (model/modifiers); a line queued before them has none.
                modifierTexts: z
                    .record(z.string().min(1).max(40), z.string().trim().min(1).max(OTHER_TEXT_MAX))
                    .refine((texts) => Object.keys(texts).length <= 10)
                    .optional(),
                note: z.string().trim().max(200).default(""),
                course: z.number().int().min(0).max(9).default(0),
                // "Send later": stays pending on a send until its course is fired by hand; a line queued before it is not held.
                held: z.boolean().default(false),
                seat: z.number().int().min(0).max(99).default(0),
                // The dishes chosen when the product is a set menu (model/set-menus); a line queued before set menus has none.
                set: z.array(setPickSchema).max(30).default([]),
                // The amount typed at the till, in cents, for a product priced at sale; ignored for any other.
                price: z.number().int().min(0).max(10_000_000).optional()
            })
            // A line is a product of the menu, or an item typed at the till with its price: never both or neither.
            .refine(
                (line) =>
                    line.custom
                        ? line.productId === null && (line.price ?? 0) > 0 && line.set.length === 0 && line.modifierIds.length === 0
                        : line.productId !== null,
                { path: ["productId"] }
            )
        )
        .min(1)
        .max(200)
});
type ParsedAddLines = z.infer<typeof addLinesInput>;
/** As parsed, except that a caller in this process may leave out `set` for a line that is not a set menu. */
export type AddLinesInput = Omit<ParsedAddLines, "lines"> & {
    lines: Array<Omit<ParsedAddLines["lines"][number], "set" | "held"> & { set?: ParsedAddLines["lines"][number]["set"]; held?: boolean }>;
};

/** A buffet round (model/buffet): the dishes the table chose, each line's id the device's, so a retry adds the round once. */
export const buffetRoundInput = z.object({
    orderId: id,
    /** The buffet product the round is for. */
    buffetId: id,
    lines: z
        .array(
            z.object({
                id,
                productId: id,
                quantity: z.number().int().min(1).max(99),
                modifierIds: z.array(z.string().min(1).max(40)).max(40).default([]),
                note: z.string().trim().max(200).default(""),
                seat: z.number().int().min(0).max(99).default(0)
            })
        )
        .min(1)
        .max(60)
});
export type BuffetRoundInput = z.infer<typeof buffetRoundInput>;

/** Leftovers on a buffet: one line at the buffet's charge per piece; its id is the device's. */
export const buffetWasteInput = z.object({ orderId: id, buffetId: id, id, pieces: z.number().int().min(1).max(200) });
export type BuffetWasteInput = z.infer<typeof buffetWasteInput>;

/**
 * `course` fires that course only; null fires what is pending. With `hold`,
 * later courses wait for "Fire next" (lib/orders `fireLines`). A send queued
 * on a device before `hold` existed fires everything, as it did then.
 */
export const sendInput = z.object({ orderId: id, course: z.number().int().min(0).max(9).nullable().default(null), hold: z.boolean().default(false) });

/** A sent line made again at no charge (sent back, dropped): the new line's id is the device's, so a retry makes one. */
export const remakeInput = z.object({ id, lineId: id, reason: z.string().trim().min(1).max(200) });
export type RemakeInput = z.infer<typeof remakeInput>;

/** Moving a line to another guest (0 = shared), sent or not; the split by seat reads it. */
/** What the guests of a check cannot eat: the whole list each time, so a retry lands the same. */
export const allergiesInput = z.object({
    orderId: id,
    allergies: z.array(z.enum(ALLERGEN_KEYS)).max(14).transform((list) => allergenList(list))
});
export type AllergiesInput = z.infer<typeof allergiesInput>;

/** A note on the whole check and the station it is for; an empty note clears it. */
export const orderNoteInput = z.object({ orderId: id, note: z.string().trim().max(200), target: z.enum(NOTE_TARGETS) });
export type OrderNoteInput = z.infer<typeof orderNoteInput>;

export const lineSeatInput = z.object({ lineId: id, seat: z.number().int().min(0).max(99) });
export type LineSeatInput = z.infer<typeof lineSeatInput>;

export const lineOnly = z.object({ lineId: id, version });

/** Taking a line off; one the kitchen already has says why (a tap on one of the venue's reasons). */

/**
 * Who takes the tables over: the person on this screen, one of the venue's
 * staff, or someone already serving here (their account id, from an open order).
 * The name is always the server's, never the device's.
 */
export const handoverTarget = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("me") }),
    z.object({ kind: z.literal("staff"), id }),
    z.object({ kind: z.literal("waiter"), id })
]);
export type HandoverTarget = z.infer<typeof handoverTarget>;

/** Hands tables to another waiter: one check, or every check someone leaves behind at the end of a shift. */
export const handoverInput = z.object({ venueId: id, orderIds: z.array(id).min(1).max(500), to: handoverTarget });
export type HandoverInput = z.infer<typeof handoverInput>;

export const moveInput = z.object({ orderId: id, tableId: id, version, confirmed: z.boolean().optional() });

export const splitInput = z.object({
    orderId: id,
    version,
    tableId: id,
    /** Used only when the table has no order yet. */
    targetOrderId: id,
    lines: z
        .array(z.object({ lineId: id, quantity: z.number().int().min(1).max(999), newLineId: id }))
        .min(1)
        .max(200)
        // A line named twice would be split twice from the same quantity.
        .refine((lines) => new Set(lines.map((l) => l.lineId)).size === lines.length)
});
export type SplitInput = z.infer<typeof splitInput>;

export const floorInput = z.object({
    venueId: id,
    roomId: id.nullable(),
    name: z.string().trim().min(1).max(60),
    tables: z
        .array(
            z.object({
                id: id.nullable(),
                name: z.string().trim().min(1).max(12),
                x: z.number().min(0).max(200),
                y: z.number().min(0).max(200),
                width: z.number().min(1).max(20),
                height: z.number().min(1).max(20),
                shape: z.enum(TABLE_SHAPES),
                seats: z.number().int().min(1).max(60)
            })
        )
        .max(300)
});
export type FloorInput = z.infer<typeof floorInput>;

/** A manager's PIN typed on a shared device: 4 to 8 digits. */
export const managerPin = z.string().trim().regex(/^\d{4,8}$/);

/** Why: required whenever the kitchen already has something, or money is involved. */
const reason = z.string().trim().max(120).default("");

/**
 * Closing a check that should not be there. Nothing sent or paid: anyone, no
 * reason. Something already sent: a reason and a manager's approval.
 */
export const removeLineInput = z.object({ lineId: id, version, reason: z.string().trim().max(120).default(""), pin: managerPin.optional() });
export const voidInput = z.object({ orderId: id, version, reason, pin: managerPin.optional() });
export type VoidInput = z.infer<typeof voidInput>;

/**
 * A PIN anyone would try first: not 4-8 digits, one digit repeated (0000), or
 * a run up or down (1234, 9876). Null while it is still being typed (shorter).
 */
export function weakPin(pin: string): boolean | null {
    if (!/^\d*$/.test(pin) || pin.length > 8) return true;
    if (pin.length < 4) return null;
    const steps = new Set([...pin].slice(1).map((d, i) => Number(d) - Number(pin[i])));
    return steps.size === 1 && [0, 1, -1].includes([...steps][0]!);
}

/** Someone given a PIN; a screen from before roles adds a manager. */
export const managerInput = z.object({
    venueId: id,
    name: z.string().trim().min(1).max(60),
    pin: managerPin.refine((p) => weakPin(p) === false),
    role: z.enum(PIN_ROLES).default("manager")
});
export type ManagerInput = z.infer<typeof managerInput>;

/** Someone who serves on a shared device; the PIN is optional (only the pin mode asks for it). */
export const staffInput = z.object({
    venueId: id,
    name: z.string().trim().min(1).max(60),
    role: z.enum(PIN_ROLES).default("waiter"),
    pin: managerPin.refine((p) => weakPin(p) === false).optional()
});
export type StaffInput = z.infer<typeof staffInput>;

/**
 * A change to someone already on the staff: their name and role, and a new
 * PIN when one is typed (left out keeps theirs). `clearPin` takes it away, for
 * a venue that stopped asking for one; never with a new PIN at the same time.
 */
export const staffEditInput = z
    .object({
        venueId: id,
        id,
        name: z.string().trim().min(1).max(60),
        role: z.enum(PIN_ROLES),
        pin: managerPin.refine((p) => weakPin(p) === false).optional(),
        clearPin: z.boolean().default(false)
    })
    .refine((v) => !(v.clearPin && v.pin !== undefined), { path: ["pin"] });
export type StaffEditInput = z.infer<typeof staffEditInput>;

export const managerOnly = z.object({ venueId: id, id });
