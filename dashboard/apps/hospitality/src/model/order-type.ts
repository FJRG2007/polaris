/**
 * The type of an order as the kitchen tells it apart at a glance: eaten at a
 * table, taken away, or taken to the customer (model/availability `CHANNELS`,
 * the only types an order has). Each type has a look, an icon and a word -
 * never the colour alone, so a cook who cannot tell one tint from another
 * still reads "Delivery" - and a printed ticket says the type in large letters.
 *
 * The bands are drawn only with the design system's tokens, so they follow
 * every theme there is (dark, light, system, midnight, graphite): a solid
 * neutral band for a table, a solid primary one for a takeaway, a primary
 * tint with a primary edge for a delivery. The three stay clear of the status
 * colours a ticket's header already uses for how long it has waited (success,
 * warning, danger). `tokens` names the pair each band is read in, and the
 * tests measure it at WCAG AA (4.5:1) in every theme from the tokens' own
 * values.
 *
 * Pure.
 */

import { channelOf, CHANNELS, type Channel } from "./availability";

export const ORDER_TYPES = CHANNELS;
export type OrderType = Channel;

export type OrderTypeIcon = "utensils" | "bag" | "bike";

export interface OrderTypeStyle {
    /** The i18n key of its word ("Dine in"). */
    readonly label: `orderType.${OrderType}`;
    readonly icon: OrderTypeIcon;
    /** The band across the ticket, tokens only. Listed whole so the build keeps the classes. */
    readonly band: string;
    /**
     * The token pair the band's text is read in: `text` on `fill` at `alpha`,
     * laid over the ticket's own `background` (an alpha below 1 is a tint).
     */
    readonly tokens: { readonly text: string; readonly fill: string; readonly alpha: number };
}

export const ORDER_TYPE_STYLE: Readonly<Record<OrderType, OrderTypeStyle>> = {
    dineIn: {
        label: "orderType.dineIn",
        icon: "utensils",
        band: "bg-foreground text-background",
        tokens: { text: "background", fill: "foreground", alpha: 1 }
    },
    takeaway: {
        label: "orderType.takeaway",
        icon: "bag",
        band: "bg-primary text-primary-foreground",
        tokens: { text: "primary-foreground", fill: "primary", alpha: 1 }
    },
    delivery: {
        label: "orderType.delivery",
        icon: "bike",
        band: "bg-primary/15 text-foreground ring-2 ring-inset ring-primary",
        tokens: { text: "foreground", fill: "primary", alpha: 0.15 }
    }
};

/**
 * The type of a ticket: the one it carries, else told from the check (a
 * delivery says so, a table's check is dine-in, any other takeaway). An
 * unknown value - a copy cached by a newer screen - is told from the check.
 */
export function orderTypeOf(ticket: { readonly type?: string | null; readonly tableId?: string | null; readonly channel?: string | null }): OrderType {
    if (ticket.type && (ORDER_TYPES as readonly string[]).includes(ticket.type)) return ticket.type as OrderType;
    return channelOf({ tableId: ticket.tableId ?? null, channel: ticket.channel ?? null });
}
