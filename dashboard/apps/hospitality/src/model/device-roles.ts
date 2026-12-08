/**
 * What a linked device is for, and so what it may do. The same split Toast
 * (handheld, POS terminal, KDS, guest display), Square for Restaurants (POS,
 * KDS, Customer Display) and Lightspeed (POS, KDS, customer-facing display)
 * draw: each device type is a separate profile with its own screens, and a
 * device only ever reaches the work of its type.
 *
 * - `handheld`: a waiter's PDA. Takes orders at the table and the payment.
 * - `pos`: the bar or front-desk terminal. Orders, payments, paid checks,
 *   refunds, pickup and bookings - everything front of house.
 * - `kds`: a kitchen or bar station screen. Tickets, the pass (expo), the
 *   pickup call, and marking a dish sold out when the kitchen runs out of it.
 *   The pass is a screen of the kitchen display, not a device type of its own:
 *   Toast sets an expediter up as a KDS screen and Square as a KDS mode.
 * - `customer`: the screen facing the guest. Shows the bill and the pickup board.
 * - `kiosk`: a screen at the counter where guests order for themselves, to
 *   take away with a pickup number, and pay at the till. Nothing else.
 *
 * Every staff device - a handheld, the till and the kitchen screen - is also a
 * time clock, so the cooks clock in where they work; the guest's screen is not.
 *
 * Least privilege: a capability not listed for a role is refused on the
 * server (`outcome()`), and the screens hide what the role cannot use. A
 * signed-in person is never a device; their Polaris permissions decide.
 *
 * Pure.
 */

export const DEVICE_ROLES = ["handheld", "pos", "kds", "customer", "kiosk"] as const;
export type DeviceRole = (typeof DEVICE_ROLES)[number];

/** The kinds of work an action belongs to. */
export type DeviceCapability =
    /** Read the menu, and mark a product sold out or back on for the venue. */
    | "menu"
    /** The floor and tables: open, add, send, move, split, hand over, void a line. */
    | "service"
    /** Bill, discount, pay and print a receipt. */
    | "pay"
    /** Paid checks: refund, reopen, walk-out. */
    | "checks"
    /** Call a pickup order and mark it collected. */
    | "pickup"
    /** Read the pickup board. */
    | "board"
    /** The kitchen tickets: read and mark lines. */
    | "kitchen"
    /** The pass: every station's lines of a check, and taking what is ready to the guest (served). */
    | "pass"
    /** Short messages between the floor and the stations. */
    | "messages"
    /** Bookings and the host stand. */
    | "reservations"
    /** Put the bill on, or take it off, the customer screen. */
    | "displayPush"
    /** Read what the customer screen shows. */
    | "display"
    /** The time clock: staff clock in, out and breaks, and read their own hours with their PIN. */
    | "clock"
    /** Guests order for themselves at the counter (lib/self-order). */
    | "kiosk"
    /** Send the tickets of a printer plugged into this device (USB, serial, Bluetooth, its print dialog). */
    | "print"
    /**
     * The cash register: open the shift with its float, cash in and out, open
     * the drawer, print the X. Closing the day (the Z) also asks a manager's PIN.
     */
    | "till";

const GRANTS: Readonly<Record<DeviceRole, readonly DeviceCapability[]>> = {
    handheld: ["menu", "service", "pay", "pickup", "messages", "clock", "print"],
    pos: ["menu", "service", "pay", "checks", "pickup", "board", "reservations", "displayPush", "pass", "messages", "clock", "print", "till"],
    kds: ["menu", "kitchen", "pickup", "board", "pass", "messages", "clock", "print"],
    customer: ["display", "board"],
    kiosk: ["kiosk", "print"]
};

/** The screens a device opens, in the order its switch shows them. */
export type DeviceWork = "till" | "service" | "kitchen" | "pass" | "calling" | "delivery" | "reservations" | "display" | "clock" | "kiosk";

const WORKS: Readonly<Record<DeviceRole, readonly DeviceWork[]>> = {
    handheld: ["service", "clock"],
    // The register first: the till is what this device is for. The front desk
    // dispatches deliveries, so the board is its work too.
    pos: ["till", "service", "pass", "calling", "delivery", "reservations", "clock"],
    kds: ["kitchen", "pass", "calling", "clock"],
    customer: ["display", "calling"],
    kiosk: ["kiosk"]
};

/** The role a new link gets when the admin does not pick one. */
export const DEFAULT_DEVICE_ROLE: DeviceRole = "handheld";

/**
 * A stored role, read safely. Devices linked before roles existed were saved
 * as `terminal` (took orders) or `display` (a station's screen); they read as
 * the front-of-house terminal and the kitchen screen. Anything unknown is the
 * narrowest working role, never a wider one.
 */
export function deviceRole(stored: string | null | undefined): DeviceRole {
    if (stored === "terminal") return "pos";
    if (stored === "display") return "kds";
    return DEVICE_ROLES.find((r) => r === stored) ?? "handheld";
}

export function roleAllows(role: DeviceRole, capability: DeviceCapability): boolean {
    return GRANTS[role].includes(capability);
}

export function capabilitiesOf(role: DeviceRole): readonly DeviceCapability[] {
    return GRANTS[role];
}

export function worksOf(role: DeviceRole): readonly DeviceWork[] {
    return WORKS[role];
}
