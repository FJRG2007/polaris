/**
 * What the screens work out from the prices the server sent, with the same
 * pure functions the server prices with: a round not sent yet at its area's
 * price and surcharge, how far a check is from the area's minimum spend, the
 * preview of a bulk change to an area's prices, and whether a product is on
 * sale right now. Pure, so the service screen and the tests read it alike.
 */

import { surchargeOf } from "./promotions";
import { clockAt, onSaleNow, type Channel, type Schedule } from "./availability";
import { changedPrice, unitWithModifiers, type PriceChange, type PricedModifier } from "./pricing";

export interface CheckArea {
    readonly id: string;
    readonly surchargeKind: string;
    readonly surchargeValue: number;
    readonly minimumSpend: number;
    readonly prices: Readonly<Record<string, number>>;
    /** Product id -> the hours it is sold in this area, on top of its own; absent is the product's own hours. */
    readonly hours?: Readonly<Record<string, Schedule>>;
}

/** The area of the room a table is in, null for the venue's own prices (or a takeaway). */
export function areaOfRoom(
    rooms: ReadonlyArray<{ readonly id: string; readonly areaId?: string | null }>,
    areas: readonly CheckArea[] | undefined,
    roomId: string | null | undefined
): CheckArea | null {
    if (!roomId || !areas?.length) return null;
    const areaId = rooms.find((r) => r.id === roomId)?.areaId;
    return (areaId && areas.find((a) => a.id === areaId)) || null;
}

/** A product as a round prices it in `area`: the area's own price, else the venue's, and the area's surcharge. */
export function draftPrice(
    product: { readonly id: string; readonly price: number },
    area: CheckArea | null,
    quantity: number,
    modifiers: readonly PricedModifier[],
    /** The amount typed at the till for a product priced at sale. */
    typed?: number
): { unitPrice: number; surcharge: number } {
    const unitPrice = typed ?? area?.prices[product.id] ?? product.price;
    return { unitPrice, surcharge: surchargeOf(unitWithModifiers({ unitPrice, modifiers }), quantity, area) };
}

/** What is left to reach the minimum spend (0 when reached or there is none). */
export function minimumLeft(total: number, minimum: number | undefined): number {
    return minimum && minimum > 0 ? Math.max(0, minimum - total) : 0;
}

export interface BulkRow {
    readonly productId: string;
    readonly before: number;
    readonly after: number;
}

/**
 * A bulk change of an area's prices, previewed: every product in `productIds`
 * moved from the price it has in the area now (its own, else the venue's).
 * Products whose price would not change are left out, so Apply saves only
 * what changes.
 */
export function bulkPreview(
    products: ReadonlyArray<{ readonly id: string; readonly price: number }>,
    own: Readonly<Record<string, number>>,
    change: PriceChange
): BulkRow[] {
    if (!Number.isFinite(change.value) || change.value === 0) return [];
    return products.flatMap((p) => {
        const before = own[p.id] ?? p.price;
        const after = changedPrice(before, change);
        return after === before ? [] : [{ productId: p.id, before, after }];
    });
}

/**
 * Whether a product with `schedule` (in a category with `category` hours, and
 * `area` hours where the check's area set some) is on sale at `at` for
 * `channel` on the venue's clock.
 */
export function onSaleAt(schedule: Schedule | null | undefined, zone: string, channel: Channel, at: number, category?: Schedule | null, area?: Schedule | null): boolean {
    return onSaleNow(schedule, category, clockAt(at, zone), channel, area);
}

/** "18:30" for minutes after midnight, "" for none. */
export function minuteText(minute: number | null | undefined): string {
    if (minute === null || minute === undefined) return "";
    return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** Minutes after midnight from "18:30" (or "1830", "9"), null when empty or not a time. */
export function parseMinute(text: string): number | null {
    const match = /^(\d{1,2})(?::?(\d{2}))?$/.exec(text.trim());
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2] ?? "0");
    return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

export interface ManualOffer {
    readonly id: string;
    readonly name: string;
    readonly roles: readonly string[];
}

/** Whether saving `chosen` over `stored` needs a PIN: an added offer limited to some roles, and no manager signed in. */
export function offersNeedPin(offers: readonly ManualOffer[], stored: readonly string[], chosen: readonly string[], manager: boolean): boolean {
    if (manager) return false;
    return chosen.some((id) => !stored.includes(id) && (offers.find((o) => o.id === id)?.roles.length ?? 0) > 0);
}
