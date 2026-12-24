/**
 * The papers a check prints: the bill brought to the table, the receipt
 * handed over once it is paid, the order a station cooks from, the Z that
 * closes a shift, and the test page that proves a printer is the one it was
 * added as.
 *
 * Pure: the caller passes the rows and the words, already translated, and the
 * printer layer lays them out (print-contract.ts). Amounts are cents; the
 * totals come from `orderTotals`, the same sums the screen and the Z use, so
 * the paper never disagrees with the till.
 */

import type { Channel } from "./availability";
import { modifierLabel } from "./modifiers";
import { splitBasisKey, type MethodCount, type ShiftReport } from "./cash";
import type { Discount, PricedModifier } from "./pricing";
import type { TicketDocumentInput } from "./print-contract";
import { discountOf, lineGross, lineOff, lineSurcharge, lineTotal, orderTotals } from "./pricing";
import { methodKey } from "./till-schemas";
import { tipFor } from "./tenders";
import { changeToCarry, toCollect, type DeliveryPayment } from "./delivery";

export interface VenueHeader {
    readonly name: string;
    readonly businessName: string;
    readonly taxId: string;
    readonly address: string;
    /** Printed under the address; empty or missing prints nothing. */
    readonly phone?: string;
    readonly currency: string;
    readonly footer: string;
}

export interface PrintLine {
    readonly id: string;
    readonly name: string;
    readonly quantity: number;
    readonly unitPrice: number;
    readonly taxRateBp: number;
    readonly modifiers: readonly PricedModifier[];
    readonly discount: Discount | null;
    readonly note: string;
    readonly course: number;
    readonly station: string;
    readonly status: string;
    /** The guest it is for, 0 or absent when shared. */
    readonly seat?: number;
    /** Set on a remake: the kitchen sees it is the same dish again. */
    readonly remakeOf?: string | null;
    readonly promoOff?: number;
    readonly promoName?: string;
    readonly surcharge?: number;
    /** A dish chosen in a set menu: the set menu's line, and its name for the kitchen. */
    readonly setOf?: string | null;
    readonly setName?: string;
}

export interface PrintOrder {
    readonly ticketNo: string | null;
    /** The table's name, or the order's label for a counter or takeaway order. */
    readonly place: string;
    /** A takeaway's number, the one the customer is called by; null at a table. */
    readonly pickupNo?: number | null;
    /** Dine in, takeaway or delivery (model/order-type); absent where the caller did not say. */
    readonly channel?: Channel;
    /** The delivery-only brand a takeaway or delivery was sold as; absent or null for none. */
    readonly brand?: string | null;
    readonly covers: number;
    readonly waiterName: string;
    readonly note: string;
    readonly discount: Discount | null;
    readonly taxIncluded: boolean;
    /** Service charge in basis points; absent or 0 for none. */
    readonly serviceBp?: number;
    readonly lines: readonly PrintLine[];
    /** What the guests said they cannot eat, already named in the ticket's language. */
    readonly allergies?: readonly string[];
    readonly payments: ReadonlyArray<{
        readonly method: string;
        readonly amount: number;
        readonly rounding: number;
        readonly tip: number;
        readonly tendered: number | null;
    }>;
    /** Set on a delivery: who it goes to, where and when. */
    readonly delivery?: PrintDelivery | null;
}

export interface PrintDelivery {
    readonly name: string;
    readonly phone: string;
    /** One line, as `addressLine` writes it. */
    readonly address: string;
    readonly notes: string;
    /** When it is wanted, already written ("As soon as possible", "21:30"). */
    readonly wanted: string;
    readonly mapUrl: string | null;
    readonly payment: DeliveryPayment;
    readonly changeFor: number;
}

export interface TicketWords {
    readonly receiptTitle: string;
    readonly billTitle: string;
    readonly ticket: string;
    readonly date: string;
    readonly table: string;
    readonly covers: string;
    readonly waiter: string;
    readonly note: string;
    readonly paidSoFar: string;
    readonly due: string;
    readonly discount: string;
    readonly rounding: string;
    /** Labels for an area surcharge and the service charge; absent falls back to "+". */
    readonly surcharge?: string;
    readonly service?: string;
    /** "ALLERGY: Nuts, Milk" on a station's paper; absent prints nothing. */
    readonly allergy?: (list: string) => string;
    /** "IVA 10 %": the rate is passed already formatted. */
    readonly tax: (rate: string) => string;
    readonly method: (method: string) => string;
    /** "Tip 10 %": one suggested tip on the bill. */
    readonly tipLine?: (rate: string) => string;
    readonly tipSuggested?: string;
    readonly course: (course: number) => string;
    /** "Seat 2", on a station order; left out, no seat is printed. */
    readonly seat?: (seat: number) => string;
    /** "REMAKE", printed before a remade line's name. */
    readonly remake?: string;
    /** "Menú del día", under a dish chosen in that set menu; left out, nothing is printed. */
    readonly inSet?: (name: string) => string;
    /** "No onion": an option that takes something off; left out, "- onion". */
    readonly without?: (name: string) => string;
    /** "Order", the label of a takeaway's number; left out, it prints as the table. */
    readonly pickup?: string;
    /** "TAKEAWAY", printed over the number on a station order. */
    readonly takeaway?: string;
    /** "DELIVERY", over the customer's name on a station order; the delivery's labels below. */
    readonly delivery?: string;
    /** "DINE IN", "TAKEAWAY", "DELIVERY": the order's type, large at the top of a station order. */
    readonly orderType?: (type: Channel) => string;
    readonly customer?: string;
    readonly phone?: string;
    readonly address?: string;
    readonly wanted?: string;
    readonly deliveryNote?: string;
}

/** The words of the driver's slip. */
export interface SlipWords extends TicketWords {
    readonly slipTitle: string;
    /** How the customer pays, by the delivery's payment. */
    readonly payment: (payment: DeliveryPayment) => string;
    readonly paymentLabel: string;
    readonly toCollect: string;
    readonly changeToCarry: string;
    readonly paysWith: string;
    readonly mapScan: string;
}

/** Who, where and when, under the place on a delivery's papers. */
function deliveryMeta(
    order: PrintOrder,
    words: TicketWords
): Array<{ label: string; value: string }> {
    const d = order.delivery;
    if (!d) return [];
    return [
        ...(d.phone && words.phone ? [{ label: words.phone, value: d.phone }] : []),
        ...(d.address && words.address
            ? [{ label: words.address, value: d.address.slice(0, 500) }]
            : []),
        ...(d.wanted && words.wanted ? [{ label: words.wanted, value: d.wanted }] : []),
        ...(d.notes && words.deliveryNote
            ? [{ label: words.deliveryNote, value: d.notes.slice(0, 300) }]
            : [])
    ];
}

/** The brand a takeaway or delivery was sold as, on its own line under the venue (empty for none). */
function brandBanner(order: PrintOrder): NonNullable<TicketDocumentInput["header"]> {
    return order.brand
        ? [{ text: order.brand.slice(0, 120), bold: true, large: true, align: "center" }]
        : [];
}

/** The number a takeaway is called by, large on its own line (empty at a table). */
function pickupBanner(order: PrintOrder): NonNullable<TicketDocumentInput["header"]> {
    return order.pickupNo
        ? [{ text: `#${order.pickupNo}`, bold: true, large: true, align: "center" }]
        : [];
}

export function header(
    venue: VenueHeader,
    title: string
): NonNullable<TicketDocumentInput["header"]> {
    return [
        { text: venue.businessName || venue.name, bold: true, align: "center" },
        ...(venue.businessName && venue.businessName !== venue.name
            ? [{ text: venue.name, align: "center" as const }]
            : []),
        ...(venue.taxId ? [{ text: venue.taxId, align: "center" as const }] : []),
        ...venue.address
            .split("\n")
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(0, 4)
            .map((text) => ({ text, align: "center" as const })),
        ...(venue.phone?.trim() ? [{ text: venue.phone.trim(), align: "center" as const }] : []),
        { text: title, bold: true, large: true, align: "center" }
    ];
}

function footer(venue: VenueHeader): TicketDocumentInput["footer"] {
    return venue.footer
        ? venue.footer
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean)
              .slice(0, 6)
              .map((text) => ({ text, align: "center" as const }))
        : [];
}

function when(locale: string, at: Date): string {
    return new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }).format(at);
}

function percent(locale: string, rateBp: number): string {
    return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(
        rateBp / 10_000
    );
}

function paymentMethod(method: string): "cash" | "card" | "other" {
    return method === "cash" || method === "card" ? method : "other";
}

/**
 * The lines that count on a bill or a receipt: what was ordered and not
 * voided. A set menu's dishes are on its own line, as its options; their own
 * lines are the kitchen's.
 */
function billed(order: PrintOrder): PrintLine[] {
    return order.lines.filter((l) => l.status !== "void" && !l.setOf);
}

function pricedLines(
    lines: readonly PrintLine[],
    words?: TicketWords
): NonNullable<TicketDocumentInput["lines"]> {
    return lines.map((l) => {
        // The line's own discount and its offer print as one discount, named by the offer when it has one.
        const discount = lineOff(l);
        const own = discountOf(lineGross(l), l.discount);
        const surcharge = lineSurcharge(l);
        return {
            quantity: l.quantity,
            name: l.name,
            unitPrice: l.unitPrice,
            total: lineTotal(l),
            // A removal costs nothing and is the kitchen's business: the guest's paper leaves it out.
            modifiers: [
                ...l.modifiers
                    .filter((m) => !m.remove)
                    .map((m) => ({ label: modifierLabel(m, (name) => name), amount: m.price })),
                ...(surcharge > 0 ? [{ label: words?.surcharge ?? "+", amount: surcharge }] : [])
            ],
            ...(discount > 0
                ? {
                      discount: {
                          label: (discount > own && l.promoName) || l.discount?.reason || "-",
                          amount: -discount
                      }
                  }
                : {})
        };
    });
}

function totalsOf(order: PrintOrder, words: TicketWords, locale: string) {
    const lines = billed(order);
    const totals = orderTotals(lines, order.discount, order.taxIncluded, order.serviceBp ?? 0);
    return {
        totals,
        printed: {
            subtotal: totals.subtotal,
            discounts: [
                ...(totals.orderDiscount > 0
                    ? [
                          {
                              label: order.discount?.reason || words.discount,
                              amount: -totals.orderDiscount
                          }
                      ]
                    : []),
                ...(totals.service > 0
                    ? [{ label: words.service ?? "+", amount: totals.service }]
                    : [])
            ],
            total: totals.total,
            taxes: totals.taxes.map((tax) => ({
                label: words.tax(percent(locale, tax.rateBp)),
                rateBp: tax.rateBp,
                base: tax.base,
                amount: tax.amount
            }))
        }
    };
}

function placeMeta(order: PrintOrder, words: TicketWords) {
    return [
        ...(order.place
            ? [
                  {
                      label:
                          order.delivery && words.customer
                              ? words.customer
                              : order.pickupNo && words.pickup
                                ? words.pickup
                                : words.table,
                      value: order.place
                  }
              ]
            : []),
        ...deliveryMeta(order, words),
        ...(order.covers > 0 ? [{ label: words.covers, value: String(order.covers) }] : []),
        ...(order.waiterName ? [{ label: words.waiter, value: order.waiterName }] : [])
    ];
}

export interface OrderTicketInput {
    readonly venue: VenueHeader;
    readonly order: PrintOrder;
    readonly locale: string;
    readonly at: Date;
    readonly words: TicketWords;
    /** Suggested tip percentages printed under the bill (empty: the venue takes none). */
    readonly tips?: readonly number[];
    /** Which methods put money in the drawer (cash alone when not said). */
    readonly drawer?: (method: string) => boolean;
}

/** The suggested tips under a bill, on what is left to pay, when the venue offers them. */
function tipRows(input: OrderTicketInput, due: number): NonNullable<TicketDocumentInput["rows"]> {
    const { words, locale } = input;
    const percents = input.tips ?? [];
    if (percents.length === 0 || due <= 0 || !words.tipLine) return [];
    return [
        ...(words.tipSuggested ? [{ label: words.tipSuggested }] : []),
        ...percents.map((p) => ({
            label: words.tipLine!(percent(locale, p * 100)),
            amount: tipFor(due, p)
        }))
    ];
}

/** The bill ("la cuenta"): what is owed, and what part of it is already paid. */
export function billTicket(input: OrderTicketInput): TicketDocumentInput {
    const { venue, order, words, locale } = input;
    const { totals, printed } = totalsOf(order, words, locale);
    const paid = order.payments.reduce((s, p) => s + p.amount + p.rounding, 0);
    const tips = tipRows(input, Math.max(0, totals.total - paid));
    return {
        version: 1,
        kind: "bill",
        currency: venue.currency,
        locale,
        header: [...header(venue, words.billTitle), ...brandBanner(order)],
        meta: [{ label: words.date, value: when(locale, input.at) }, ...placeMeta(order, words)],
        lines: pricedLines(billed(order), words),
        totals: printed,
        rows: [
            ...(paid > 0
                ? [
                      { label: words.paidSoFar, amount: -paid },
                      { label: words.due, amount: Math.max(0, totals.total - paid), bold: true }
                  ]
                : []),
            ...tips
        ],
        footer: footer(venue)
    };
}

/** The change handed back in cash: what was tendered (cash, or a tender that gives change) over what it paid, tip included. */
export function changeOf(payments: PrintOrder["payments"]): number {
    return payments.reduce(
        (s, p) => s + (p.tendered ? Math.max(0, p.tendered - p.amount - p.tip) : 0),
        0
    );
}

/**
 * The receipt (simplified invoice) of a paid check: the lines, the taxes in
 * the total, how it was paid, the tip and the change. A cash payment kicks the
 * drawer on the first copy only; a reprint never opens it.
 */
export function receiptTicket(
    input: OrderTicketInput & { readonly kickDrawer: boolean }
): TicketDocumentInput {
    const { venue, order, words, locale } = input;
    const { printed } = totalsOf(order, words, locale);
    const tip = order.payments.reduce((s, p) => s + p.tip, 0);
    const change = changeOf(order.payments);
    const rounding = order.payments.reduce((s, p) => s + p.rounding, 0);
    return {
        version: 1,
        kind: "receipt",
        currency: venue.currency,
        locale,
        header: [
            ...header(venue, words.receiptTitle),
            ...brandBanner(order),
            ...pickupBanner(order)
        ],
        meta: [
            ...(order.ticketNo ? [{ label: words.ticket, value: order.ticketNo }] : []),
            { label: words.date, value: when(locale, input.at) },
            ...placeMeta(order, words)
        ],
        lines: pricedLines(billed(order), words),
        totals: { ...printed, ...(tip > 0 ? { tip } : {}), ...(change > 0 ? { change } : {}) },
        payments: order.payments.map((p) => ({
            method: paymentMethod(p.method),
            label: words.method(p.method),
            amount: p.amount + p.tip
        })),
        rows: rounding !== 0 ? [{ label: words.rounding, amount: rounding }] : [],
        footer: footer(venue),
        openDrawer:
            input.kickDrawer &&
            (change > 0 ||
                order.payments.some((p) =>
                    (input.drawer ?? ((m: string) => m === "cash"))(p.method)
                ))
    };
}

/**
 * The driver's slip: where to go, who to ask for, the phone, what the
 * customer owes and how they pay, and the change to carry for cash. The QR
 * opens the address on the map.
 */
export function deliverySlip(
    input: Omit<OrderTicketInput, "words"> & { readonly words: SlipWords }
): TicketDocumentInput {
    const { venue, order, words, locale } = input;
    const d = order.delivery;
    const { totals, printed } = totalsOf(order, words, locale);
    const paid = order.payments.reduce((s, p) => s + p.amount + p.rounding, 0);
    const due = Math.max(0, totals.total - paid);
    const collect = d ? toCollect(d.payment, due) : due;
    const change = d?.payment === "cash" ? changeToCarry(collect, d.changeFor) : 0;
    return {
        version: 1,
        kind: "bill",
        currency: venue.currency,
        locale,
        header: [
            ...header(venue, words.slipTitle),
            ...brandBanner(order),
            ...(words.delivery
                ? [{ text: words.delivery, bold: true, align: "center" as const }]
                : []),
            {
                text: (order.place || "-").slice(0, 500),
                bold: true,
                large: true,
                align: "center" as const
            }
        ],
        meta: [
            ...(order.ticketNo ? [{ label: words.ticket, value: order.ticketNo }] : []),
            { label: words.date, value: when(locale, input.at) },
            ...deliveryMeta(order, words),
            ...(order.waiterName ? [{ label: words.waiter, value: order.waiterName }] : [])
        ],
        lines: pricedLines(billed(order), words),
        totals: printed,
        rows: [
            ...(d ? [{ label: `${words.paymentLabel}: ${words.payment(d.payment)}` }] : []),
            ...(paid > 0 ? [{ label: words.paidSoFar, amount: -paid }] : []),
            { label: words.toCollect, amount: collect, bold: true },
            ...(d?.payment === "cash" && d.changeFor > 0
                ? [{ label: words.paysWith, amount: d.changeFor }]
                : []),
            ...(change > 0 ? [{ label: words.changeToCarry, amount: change, bold: true }] : [])
        ],
        footer: [
            ...(d?.mapUrl ? [{ text: words.mapScan, align: "center" as const }] : []),
            ...(footer(venue) ?? [])
        ],
        ...(d?.mapUrl ? { qr: d.mapUrl.slice(0, 1000) } : {})
    };
}

/**
 * The order's type at the top of a station order, large and framed so it
 * reads from across the pass ("*** TAKEAWAY ***"): every type when the order
 * says which it is; otherwise the takeaway and delivery lines it always had.
 */
function typeBanner(
    order: PrintOrder,
    words: TicketWords
): NonNullable<TicketDocumentInput["header"]> {
    if (order.channel && words.orderType)
        return [
            {
                text: `*** ${words.orderType(order.channel)} ***`.slice(0, 200),
                bold: true,
                large: true,
                align: "center"
            }
        ];
    return [
        ...(order.pickupNo && words.takeaway
            ? [{ text: words.takeaway, bold: true, align: "center" as const }]
            : []),
        ...(order.delivery && words.delivery
            ? [{ text: words.delivery, bold: true, large: true, align: "center" as const }]
            : [])
    ];
}

export interface KitchenTicketInput {
    readonly stationName: string;
    readonly order: PrintOrder;
    /** The lines just fired to this station. */
    readonly lines: readonly PrintLine[];
    readonly locale: string;
    readonly at: Date;
    readonly words: TicketWords;
}

/**
 * The order a station cooks from ("comanda"): the table large, no prices,
 * the lines grouped by course with their options and notes. It beeps on a
 * printer that has a buzzer.
 */
export function kitchenTicket(input: KitchenTicketInput): TicketDocumentInput {
    const { order, words, locale } = input;
    const lines = [...input.lines].sort((a, b) => a.course - b.course);
    return {
        version: 1,
        kind: "kitchen",
        currency: "EUR",
        locale,
        header: [
            { text: input.stationName, bold: true, align: "center" },
            // The kitchen packs each brand in its own bag.
            ...brandBanner(order),
            ...typeBanner(order, words),
            { text: order.place || "-", bold: true, large: true, align: "center" },
            // The kitchen packs for the road and cooks for the time asked.
            ...(order.delivery
                ? [
                      { text: order.delivery.address.slice(0, 500), align: "center" as const },
                      ...(order.delivery.wanted
                          ? [
                                {
                                    text: order.delivery.wanted,
                                    bold: true,
                                    large: true,
                                    align: "center" as const
                                }
                            ]
                          : [])
                  ]
                : []),
            ...(order.allergies?.length && words.allergy
                ? [
                      {
                          text: words.allergy(order.allergies.join(", ")).slice(0, 500),
                          bold: true,
                          large: true,
                          align: "center" as const
                      }
                  ]
                : [])
        ],
        meta: [
            { label: words.date, value: when(locale, input.at) },
            ...(order.covers > 0 ? [{ label: words.covers, value: String(order.covers) }] : []),
            ...(order.waiterName ? [{ label: words.waiter, value: order.waiterName }] : []),
            ...(order.note ? [{ label: words.note, value: order.note.slice(0, 200) }] : [])
        ],
        lines: lines.map((l) => ({
            quantity: l.quantity,
            name: [
                l.remakeOf && words.remake ? `${words.remake}:` : "",
                l.name,
                l.seat && words.seat ? `(${words.seat(l.seat)})` : ""
            ]
                .filter(Boolean)
                .join(" ")
                .slice(0, 500),
            unitPrice: 0,
            total: 0,
            modifiers: [
                ...(l.setOf && l.setName && words.inSet
                    ? [{ label: words.inSet(l.setName).slice(0, 200), amount: 0 }]
                    : []),
                // "2x Bacon", "No onion"; an option made at another station prints on that station's own line.
                ...l.modifiers
                    .filter((m) => !m.station || m.remove)
                    .map((m) => ({
                        label: modifierLabel(m, words.without ?? ((name) => `- ${name}`)).slice(
                            0,
                            200
                        ),
                        amount: 0
                    }))
            ],
            course: words.course(l.course),
            ...(l.note ? { note: l.note.slice(0, 200) } : {})
        })),
        buzz: true
    };
}

export interface TestPageWords {
    readonly title: string;
    readonly printer: string;
    readonly address: string;
    readonly paper: string;
    readonly date: string;
    readonly works: string;
    /** Letters the venue's language needs, to see the code page prints them. */
    readonly sample: string;
}

/** A page that names the printer it came out of, so the right one is sure to be the till's or the kitchen's. */
export function testPage(input: {
    readonly printer: { readonly name: string; readonly address: string; readonly paper: string };
    readonly locale: string;
    readonly at: Date;
    readonly words: TestPageWords;
}): TicketDocumentInput {
    const { printer, words, locale } = input;
    return {
        version: 1,
        kind: "report",
        currency: "EUR",
        locale,
        header: [{ text: words.title, bold: true, large: true, align: "center" }],
        meta: [
            { label: words.printer, value: printer.name },
            { label: words.address, value: printer.address },
            { label: words.paper, value: `${printer.paper} mm` },
            { label: words.date, value: when(locale, input.at) }
        ],
        footer: [
            { text: words.works, align: "center" },
            { text: words.sample, align: "center" }
        ]
    };
}

const clip = (text: string) => text.slice(0, 500);

/** The words of a shift paper: a `till.*` message, with its values. */
export type ShiftSay = (key: string, values?: Record<string, string | number>) => string;

export interface ShiftTicketInput {
    readonly venue: VenueHeader;
    readonly locale: string;
    readonly report: ShiftReport;
    readonly shift: {
        readonly zNumber: number;
        readonly openedAt: Date;
        readonly closedAt: Date;
        readonly openedByName: string;
        readonly closedByName: string;
        readonly counted: number;
        readonly expected: number;
        readonly methods?: readonly MethodCount[];
    };
    /** Checks left open at the close, taken by the next shift. */
    readonly carried: { readonly count: number; readonly due: number };
    readonly copy: boolean;
    readonly say: ShiftSay;
    /** A stored method's name (a venue tender by its own); the built-in names when not given. */
    readonly method?: (method: string) => string;
}

/**
 * The Z report on paper: the same rows the screen shows, in the same order,
 * with the count, the difference, and the checks the next shift takes over.
 */
export function shiftTicket(input: ShiftTicketInput): TicketDocumentInput {
    const { report, shift, say, locale } = input;
    const rows: NonNullable<TicketDocumentInput["rows"]> = [
        ...reportRows(report, say, locale, input.method),
        { label: say("till.expected"), amount: shift.expected },
        { label: say("till.counted"), amount: shift.counted, bold: true },
        {
            label: say(shift.counted - shift.expected < 0 ? "till.short" : "till.over"),
            amount: Math.abs(shift.counted - shift.expected),
            bold: true
        },
        // Each other way to pay counted at the close (a card terminal's batch): expected, counted, and off by how much.
        ...(shift.methods ?? []).flatMap((m) => {
            const name = (input.method ?? ((x: string) => say(`pay.methods.${methodKey(x)}`)))(
                m.method
            );
            return [
                { label: say("count.expectedOf", { method: name }), amount: m.expected },
                { label: say("count.countedOf", { method: name }), amount: m.counted, bold: true },
                ...(m.difference !== 0
                    ? [
                          {
                              label: say(m.difference < 0 ? "till.short" : "till.over"),
                              amount: Math.abs(m.difference),
                              bold: true
                          }
                      ]
                    : [])
            ];
        }),
        ...(input.carried.count
            ? [
                  {
                      label: say("till.carried", { count: input.carried.count }),
                      amount: input.carried.due
                  }
              ]
            : [])
    ];
    return {
        version: 1,
        kind: "report",
        currency: input.venue.currency,
        locale,
        header: [
            ...header(input.venue, say("till.zTitle", { number: shift.zNumber })).map((h) => ({
                ...h,
                text: clip(h.text)
            })),
            ...(input.copy ? [{ text: say("till.zCopy"), align: "center" as const }] : [])
        ],
        meta: [
            {
                label: say("till.zOpened"),
                value: clip(`${when(locale, shift.openedAt)} ${shift.openedByName}`.trim())
            },
            {
                label: say("till.zClosed"),
                value: clip(`${when(locale, shift.closedAt)} ${shift.closedByName}`.trim())
            }
        ],
        // A name longer than the paper takes (500) is cut, never the whole Z refused by the printer.
        rows: rows.slice(0, 200).map((row) => ({ ...row, label: clip(row.label) }))
    };
}

/** What an X report prints: the open shift so far, at the moment it is asked. */
export interface XTicketInput {
    readonly venue: VenueHeader;
    readonly locale: string;
    readonly report: ShiftReport;
    readonly shift: { readonly openedAt: Date; readonly openedByName: string };
    readonly at: Date;
    /** Checks open right now: the X closes nothing, so they are still this shift's. */
    readonly open: { readonly count: number; readonly due: number };
    readonly say: ShiftSay;
    readonly method?: (method: string) => string;
}

/**
 * The X report on paper: the Z's rows for the shift so far, closing nothing.
 * The drawer's expected cash is left off, as on the screen, so the count at
 * the close stays blind.
 */
export function xTicket(input: XTicketInput): TicketDocumentInput {
    const { report, shift, say, locale } = input;
    const rows: NonNullable<TicketDocumentInput["rows"]> = [
        ...reportRows(report, say, locale, input.method),
        ...(input.open.count
            ? [{ label: say("till.openNow", { count: input.open.count }), amount: input.open.due }]
            : [])
    ];
    return {
        version: 1,
        kind: "report",
        currency: input.venue.currency,
        locale,
        header: header(input.venue, say("till.xTitle")).map((h) => ({ ...h, text: clip(h.text) })),
        meta: [
            {
                label: say("till.zOpened"),
                value: clip(`${when(locale, shift.openedAt)} ${shift.openedByName}`.trim())
            },
            { label: say("till.xAt"), value: when(locale, input.at) }
        ],
        rows: rows.slice(0, 200).map((row) => ({ ...row, label: clip(row.label) }))
    };
}

/** The rows a Z and an X share: sales, methods, refunds, tips, cash moves and VAT, in the screen's order. */
function reportRows(
    report: ShiftReport,
    say: ShiftSay,
    locale: string,
    named?: (method: string) => string
): NonNullable<TicketDocumentInput["rows"]> {
    const method = named ?? ((m: string) => say(`pay.methods.${methodKey(m)}`));
    const tipSplit = report.tipSplit;
    return [
        { label: `${say("till.orders")}: ${report.orders}` },
        ...(report.covers ? [{ label: `${say("till.covers")}: ${report.covers}` }] : []),
        { label: say("till.sales"), amount: report.sales, bold: true },
        ...(report.orders
            ? [{ label: say("till.averageCheck"), amount: report.averageCheck }]
            : []),
        ...(report.covers
            ? [{ label: say("till.averageCover"), amount: report.averageCover }]
            : []),
        ...report.byMethod.map((m) => ({ label: method(m.method), amount: m.amount })),
        ...((report.channels?.length ?? 0) > 1 ||
        report.channels?.some((c) => c.channel === "delivery")
            ? report.channels!.map((c) => ({
                  label: say(`till.channels.${c.channel}`, { count: c.orders }),
                  amount: c.sales
              }))
            : []),
        ...(report.deliveryFees
            ? [{ label: say("till.deliveryFees"), amount: report.deliveryFees }]
            : []),
        ...(report.drivers ?? []).map((d) => ({
            label: say("till.driverCash", { name: d.name, count: d.deliveries }),
            amount: d.cash,
            bold: true
        })),
        ...report.settled.map((s) => ({
            label: say("till.settled", { method: method(s.method) }),
            amount: s.amount
        })),
        // A report from before gift cards has none.
        ...(report.giftSales ?? []).map((s) => ({
            label: say("till.giftSales", { method: method(s.method) }),
            amount: s.amount
        })),
        ...report.refunds.map((r) => ({
            label: say("till.refunds", { method: method(r.method) }),
            amount: -r.amount
        })),
        ...(report.refunded ? [{ label: say("till.net"), amount: report.net, bold: true }] : []),
        ...(report.walkouts.count
            ? [
                  {
                      label: say("till.walkouts", { count: report.walkouts.count }),
                      amount: report.walkouts.lost
                  }
              ]
            : []),
        ...(report.voidedPayments?.count
            ? [
                  {
                      label: say("till.voidedPayments", { count: report.voidedPayments.count }),
                      amount: -report.voidedPayments.amount
                  }
              ]
            : []),
        ...(report.unconfirmed.count
            ? [
                  {
                      label: say("till.unconfirmed", { count: report.unconfirmed.count }),
                      amount: -report.unconfirmed.amount,
                      bold: true
                  }
              ]
            : []),
        ...(report.offlineRefused
            ? [{ label: say("till.offlineRefused", { count: report.offlineRefused }), bold: true }]
            : []),
        { label: say("till.discounts"), amount: report.discounts },
        ...(report.promotions
            ? [{ label: `- ${say("till.offers")}`, amount: report.promotions }]
            : []),
        ...(report.service ? [{ label: say("till.service"), amount: report.service }] : []),
        { label: say("till.tips"), amount: report.tips },
        ...report.tipsBy.map((x) => ({
            label: `- ${x.name || say("till.tipsNobody")}`,
            amount: x.amount
        })),
        ...(report.tipsByMethod ?? []).map((x) => ({
            label: say("till.tipsByMethod", { method: method(x.method) }),
            amount: x.amount
        })),
        ...(report.tips && report.tipsCash !== undefined
            ? [
                  { label: say("till.tipsCash"), amount: report.tipsCash },
                  { label: say("till.tipsCard"), amount: report.tipsCard ?? 0 }
              ]
            : []),
        ...(report.tipsRefunded
            ? [{ label: say("till.tipsRefunded"), amount: -report.tipsRefunded }]
            : []),
        ...(tipSplit && tipSplit.shares.length > 0
            ? [
                  {
                      label: `${say("till.tipSplit", { count: tipSplit.shares.length })} - ${say(splitBasisKey(tipSplit))}`,
                      amount: tipSplit.amount,
                      bold: true
                  },
                  ...tipSplit.shares.map((x) => ({ label: `- ${x.name}`, amount: x.amount }))
              ]
            : []),
        ...(report.rounding ? [{ label: say("till.rounding"), amount: report.rounding }] : []),
        { label: say("till.in"), amount: report.cashIn },
        { label: say("till.out"), amount: report.cashOut },
        ...(report.drops.count
            ? [
                  {
                      label: say("till.drops", { count: report.drops.count }),
                      amount: report.drops.amount
                  }
              ]
            : []),
        ...report.taxes.map((x) => ({
            label: say("till.tax", { rate: percent(locale, x.rateBp) }),
            amount: x.amount
        })),
        // The shift's voids, refunds, comps and discounts per kind, as the owner's report lists them one by one.
        ...(report.voids?.length
            ? [
                  { label: say("voids.zTitle"), bold: true },
                  ...report.voids.map((v) => ({
                      label: say("voids.zRow", {
                          kind: say(`voids.kinds.${v.kind}`),
                          count: v.count
                      }),
                      amount: v.amount
                  }))
              ]
            : [])
    ];
}
