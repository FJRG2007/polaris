/**
 * Delivery orders: taken by phone, cooked like any order, taken to the
 * customer by one of the venue's staff. The rules here are the ones the
 * server applies and the screens show from the same function: the fee
 * (a venue's flat fee, free from a subtotal on), the minimum order, the
 * steps an order goes through, what the driver collects and the change to
 * carry, and the map link to the address.
 *
 * Every amount is integer cents. Pure.
 */

/** received -> kitchen -> ready -> out -> delivered; canceled from any step before delivered. */
export const DELIVERY_STATUSES = ["received", "kitchen", "ready", "out", "delivered", "canceled"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** The steps in the order they happen (canceled is not one of them). */
export const DELIVERY_FLOW = ["received", "kitchen", "ready", "out", "delivered"] as const satisfies readonly DeliveryStatus[];

/** How the customer pays: cash at the door (maybe with a note to change), card at the door, or already paid. */
export const DELIVERY_PAYMENTS = ["cash", "card", "paid"] as const;
export type DeliveryPayment = (typeof DELIVERY_PAYMENTS)[number];

/** The venue's terms, copied onto each delivery when it is taken. 0 is off for each. */
export interface DeliveryTerms {
    /** The fee on a delivery. */
    readonly fee: number;
    /** From this subtotal on the delivery is free. */
    readonly freeOver: number;
    /** The smallest subtotal sent out. */
    readonly minimum: number;
}

/** Terms nobody set: no fee, no free threshold, no minimum. */
export const NO_TERMS: DeliveryTerms = { fee: 0, freeOver: 0, minimum: 0 };

function cents(value: number | null | undefined): number {
    return Number.isFinite(value) ? Math.max(0, Math.round(value as number)) : 0;
}

/** A stored status, read safely: anything unknown is a delivery just received. */
export function deliveryStatus(stored: string | null | undefined): DeliveryStatus {
    return DELIVERY_STATUSES.find((s) => s === stored) ?? "received";
}

export function deliveryPayment(stored: string | null | undefined): DeliveryPayment {
    return DELIVERY_PAYMENTS.find((p) => p === stored) ?? "cash";
}

/** The fee on a delivery whose goods come to `subtotal`: none when off, none from the free threshold on. */
export function deliveryFee(subtotal: number, terms: DeliveryTerms): number {
    const fee = cents(terms.fee);
    if (fee === 0) return 0;
    const freeOver = cents(terms.freeOver);
    return freeOver > 0 && subtotal >= freeOver ? 0 : fee;
}

/** What is missing to reach the minimum order (0 when reached or when there is none). */
export function belowMinimum(subtotal: number, terms: Pick<DeliveryTerms, "minimum">): number {
    const minimum = cents(terms.minimum);
    return minimum > 0 && subtotal < minimum ? minimum - Math.max(0, subtotal) : 0;
}

/** What more would make the delivery free (0 when it already is, or when there is no threshold or no fee). */
export function toFreeDelivery(subtotal: number, terms: DeliveryTerms): number {
    if (cents(terms.fee) === 0 || cents(terms.freeOver) === 0) return 0;
    return Math.max(0, cents(terms.freeOver) - Math.max(0, subtotal));
}

/** Whether a delivery has finished (it leaves the board after a while). */
export function deliveryDone(status: DeliveryStatus): boolean {
    return status === "delivered" || status === "canceled";
}

/**
 * Whether a delivery may go from `from` to `to`: one step forward, one step
 * back (undo, while it has not been delivered), or canceled before it was
 * delivered. A delivered or canceled one stays as it is.
 */
export function canMove(from: DeliveryStatus, to: DeliveryStatus): boolean {
    if (deliveryDone(from) || from === to) return false;
    if (to === "canceled") return true;
    const a = DELIVERY_FLOW.indexOf(from as (typeof DELIVERY_FLOW)[number]);
    const b = DELIVERY_FLOW.indexOf(to as (typeof DELIVERY_FLOW)[number]);
    if (a < 0 || b < 0) return false;
    // Delivered is never undone here: the money was taken with it.
    return b === a + 1 || (b === a - 1 && to !== "received");
}

/** The next step forward, null when there is none. */
export function nextStatus(status: DeliveryStatus): DeliveryStatus | null {
    const i = DELIVERY_FLOW.indexOf(status as (typeof DELIVERY_FLOW)[number]);
    return i >= 0 && i < DELIVERY_FLOW.length - 1 ? DELIVERY_FLOW[i + 1]! : null;
}

/** The time each step after received is stamped with (received is stamped when the order is taken). */
export type DeliveryStamp = "kitchenAt" | "readyAt" | "outAt" | "deliveredAt" | "canceledAt";

const STAMP: Readonly<Record<DeliveryStatus, DeliveryStamp | null>> = {
    received: null,
    kitchen: "kitchenAt",
    ready: "readyAt",
    out: "outAt",
    delivered: "deliveredAt",
    canceled: "canceledAt"
};

/** The times a move writes: the step reached is stamped, a step undone is cleared. */
export function stampsFor(from: DeliveryStatus, to: DeliveryStatus, now: Date): Partial<Record<DeliveryStamp, Date | null>> {
    const back = DELIVERY_FLOW.indexOf(to as (typeof DELIVERY_FLOW)[number]) < DELIVERY_FLOW.indexOf(from as (typeof DELIVERY_FLOW)[number]) && to !== "canceled";
    const key = back ? STAMP[from] : STAMP[to];
    return key ? { [key]: back ? null : now } : {};
}

/**
 * The status the kitchen's own work moves a delivery to, or null to leave it:
 * sent to a station, a received one is in the kitchen; every line ready, one
 * in the kitchen is ready; a line recalled, a ready one is back in the kitchen.
 * One that has left with the driver is never moved by the kitchen.
 */
export function kitchenMove(status: DeliveryStatus, lineStatuses: readonly string[]): DeliveryStatus | null {
    const live = lineStatuses.filter((s) => s !== "void" && s !== "pending");
    if (live.length === 0) return null;
    const ready = live.every((s) => s === "ready" || s === "served");
    if (status === "received") return ready ? "ready" : "kitchen";
    if (status === "kitchen" && ready) return "ready";
    if (status === "ready" && !ready) return "kitchen";
    return null;
}

/** The change a driver carries for a cash payment: what the customer said they pay with, less what they owe. */
export function changeToCarry(due: number, changeFor: number): number {
    return Math.max(0, cents(changeFor) - Math.max(0, due));
}

/** What the driver collects at the door: nothing when it was paid before it left. */
export function toCollect(payment: DeliveryPayment, due: number): number {
    return payment === "paid" ? 0 : Math.max(0, due);
}

export interface DeliveryAddress {
    readonly street: string;
    readonly number: string;
    readonly floor: string;
    readonly postcode: string;
    readonly city: string;
}

/** "Calle Feria 12, 2º B, 41003 Sevilla": the parts that were given, in the order a driver reads them. */
export function addressLine(address: DeliveryAddress): string {
    const street = [address.street.trim(), address.number.trim()].filter(Boolean).join(" ");
    const place = [address.postcode.trim(), address.city.trim()].filter(Boolean).join(" ");
    return [street, address.floor.trim(), place].filter(Boolean).join(", ");
}

/**
 * The address on OpenStreetMap's search: a plain link, no key and no paid
 * service. The floor and door stay out: they only confuse the search.
 */
export function mapLink(address: DeliveryAddress): string | null {
    const query = addressLine({ ...address, floor: "" });
    return query ? `https://www.openstreetmap.org/search?query=${encodeURIComponent(query)}` : null;
}

/** A phone number's digits alone, how a repeat customer is found whatever spaces or prefix were typed. */
export function phoneKey(phone: string): string {
    return phone.replace(/\D+/g, "").slice(0, 20);
}

/** Whether a typed number is enough to look a customer up (three digits or more). */
export function searchablePhone(phone: string): boolean {
    return phoneKey(phone).length >= 3;
}

/**
 * Earlier deliveries to one phone, folded into the addresses it used, newest
 * first and each address once, so the form offers each once.
 */
export function knownAddresses<T extends DeliveryAddress & { readonly name: string; readonly phone: string; readonly notes: string; readonly at: string }>(rows: readonly T[], limit = 5): T[] {
    const seen = new Set<string>();
    const out: T[] = [];
    for (const row of [...rows].sort((a, b) => b.at.localeCompare(a.at))) {
        const key = `${phoneKey(row.phone)}|${addressLine(row).toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(row);
        if (out.length >= limit) break;
    }
    return out;
}

/** Whether a delivery is late: a time was asked and it has passed before it was delivered. */
export function deliveryLate(status: DeliveryStatus, wantedAt: string | null, now: number): boolean {
    return wantedAt !== null && !deliveryDone(status) && now > Date.parse(wantedAt);
}

/** The board's order: the time each is wanted (as soon as possible is as soon as it came in), oldest first. */
export function boardOrder(a: { wantedAt: string | null; receivedAt: string }, b: { wantedAt: string | null; receivedAt: string }): number {
    return (a.wantedAt ?? a.receivedAt).localeCompare(b.wantedAt ?? b.receivedAt) || a.receivedAt.localeCompare(b.receivedAt);
}

/** The board's columns, in the order the work moves. */
export const BOARD_COLUMNS = ["received", "kitchen", "ready", "out"] as const satisfies readonly DeliveryStatus[];

/** How long a delivered or canceled order stays on the board, under its own heading. */
export const DONE_FOR_MS = 2 * 3_600_000;

/**
 * The moment a time typed on the device ("21:30", minutes after midnight)
 * means: today on the device's clock, or tomorrow when that is more than two
 * hours gone (an order for 00:30 taken at 23:50).
 */
export function wantedAtFrom(minute: number, now: Date): Date {
    const at = new Date(now);
    at.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
    if (at.getTime() < now.getTime() - 2 * 3_600_000) at.setDate(at.getDate() + 1);
    return at;
}
