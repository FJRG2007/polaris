/**
 * The bell for the people who run the venue when a refund or reopen a till
 * took with no network comes back without a manager's say-so (unconfirmed) or
 * cannot be applied at all (refused). The money already left the drawer, so
 * somebody has to look at it; the audit trail and the X/Z hold the record, this
 * only makes sure a manager hears about it before closing the shift.
 *
 * Everybody who holds `hospitality.manage` is told, each in their own language.
 * Best-effort: a bell that cannot be raised never fails the step it reports on.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { numberLocaleFor } from "@polaris/core";
import { hospitalityTFor } from "./i18n";
import { formatMoney } from "../model/money-format";
import type { HospitalityKey } from "../../messages";
import type { StockUnit } from "../model/stock-units";
import { own } from "./own-permission";

export const OFFLINE_STEP_EVENT = "hospitality.offlineStep";

export interface OfflineStepAlert {
    readonly venueId: string;
    readonly orderId: string;
    readonly step: "refund" | "reopen";
    readonly outcome: "unconfirmed" | "refused";
    /** What it gave back, in minor units; null when the step does not say (a reopen). */
    readonly amount: number | null;
    readonly by: string;
    readonly reason: string;
    /** The refusal's catalog key, for a refused step. */
    readonly refusal?: HospitalityKey;
    /** The same step reported twice (a retry) is one bell. */
    readonly stepId: string;
}

/** The venue's money as its own country writes it, like its receipts (see
 *  `ticketLocale` in printing.ts), with the words in the manager's language. */
function venueNumbers(language: string, country: string) {
    const locale = numberLocaleFor(language, country ? country.slice(0, 2).toUpperCase() : null);
    return { number: (value: number | null | undefined, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, options).format(value ?? 0) };
}

export async function tellManagers(alert: OfflineStepAlert): Promise<void> {
    try {
        const [managers, venue, order] = await Promise.all([
            host.accessHolders.usersWithPermission(own("hospitality.cash.write")),
            prisma.hospitalityVenue.findUnique({ where: { id: alert.venueId }, select: { name: true, currency: true, country: true } }),
            prisma.hospitalityOrder.findUnique({ where: { id: alert.orderId }, select: { ticketNo: true } })
        ]);
        if (!venue) return;
        await Promise.allSettled(
            managers.map(async (userId) => {
                const { t, locale } = await hospitalityTFor(userId);
                const format = venueNumbers(locale, venue.country);
                const ticket = order?.ticketNo ?? t("managerAlert.noTicket");
                const title = t(`managerAlert.${alert.step}.${alert.outcome}`, { venue: venue.name, ticket });
                const parts = [
                    alert.amount === null ? null : t("managerAlert.amount", { amount: formatMoney(format, alert.amount, venue.currency) }),
                    t("managerAlert.by", { name: alert.by }),
                    alert.reason ? t("managerAlert.reason", { reason: alert.reason }) : null,
                    alert.refusal ? t(alert.refusal) : null
                ];
                return host.notificationsDispatch.notify({
                    userId,
                    event: OFFLINE_STEP_EVENT,
                    title,
                    body: parts.filter(Boolean).join(" - "),
                    href: "/hospitality/till",
                    level: alert.outcome === "refused" ? "danger" : "warning",
                    actionRequired: true,
                    metadata: { venueId: alert.venueId, orderId: alert.orderId, step: alert.step, outcome: alert.outcome },
                    dedupKey: `${OFFLINE_STEP_EVENT}:${alert.outcome}:${alert.stepId}`
                });
            })
        );
    } catch (error) {
        console.error("hospitality: the managers could not be told about an offline step:", error);
    }
}

export const Z_CLOSED_EVENT = "hospitality.z-closed";

export interface ZClosedAlert {
    readonly venueId: string;
    readonly shiftId: string;
    readonly zNumber: number;
    /** What the shift sold, in minor units. */
    readonly sales: number;
    readonly counted: number;
    readonly expected: number;
}

/**
 * The Z on the owner's phone: when a till closes, everybody who runs the venue
 * hears what the shift sold and whether the drawer matched, and the bell opens
 * the reports. One bell per shift, however often the close is reported.
 * Best-effort, like every bell here: it never fails the close.
 */
export async function tellZClosed(alert: ZClosedAlert): Promise<void> {
    try {
        const [managers, venue] = await Promise.all([
            host.accessHolders.usersWithPermission(own("hospitality.cash.read")),
            prisma.hospitalityVenue.findUnique({ where: { id: alert.venueId }, select: { name: true, currency: true, country: true } })
        ]);
        if (!venue) return;
        await Promise.allSettled(
            managers.map(async (userId) => {
                const { t, locale } = await hospitalityTFor(userId);
                const format = venueNumbers(locale, venue.country);
                const money = (cents: number) => formatMoney(format, cents, venue.currency);
                const difference = alert.counted - alert.expected;
                const drawer =
                    difference === 0 ? t("managerAlert.z.even")
                    : difference > 0 ? t("managerAlert.z.over", { amount: money(difference) })
                    : t("managerAlert.z.short", { amount: money(-difference) });
                return host.notificationsDispatch.notify({
                    userId,
                    event: Z_CLOSED_EVENT,
                    title: t("managerAlert.z.title", { number: alert.zNumber, venue: venue.name }),
                    body: `${t("managerAlert.z.body", { sales: money(alert.sales), counted: money(alert.counted), expected: money(alert.expected) })} - ${drawer}`,
                    href: "/hospitality/reports",
                    level: difference < 0 ? "warning" : "info",
                    metadata: { venueId: alert.venueId, shiftId: alert.shiftId, zNumber: alert.zNumber },
                    dedupKey: `${Z_CLOSED_EVENT}:${alert.shiftId}`
                });
            })
        );
    } catch (error) {
        console.error("hospitality: the managers could not be told about a Z:", error);
    }
}

export const STOCK_LOW_EVENT = "hospitality.stock-low";

export interface StockLowAlert {
    readonly venueId: string;
    readonly itemId: string;
    readonly name: string;
    /** On hand and the threshold, in the item's own unit (1.5 for 1.5 kg). */
    readonly onHand: number;
    readonly low: number;
    readonly unit: StockUnit;
    /** When this crossing began: the same crossing reported twice is one bell. */
    readonly since: Date;
}

/**
 * An item reached its low-stock threshold at a venue: everybody who runs it
 * hears once per crossing, not on every sale after it - the next bell for the
 * same item rings only after a delivery or a count put it back above the
 * threshold. The bell opens the stock screen. Best-effort, like every bell here.
 */
export async function tellStockLow(alert: StockLowAlert): Promise<void> {
    try {
        const [managers, venue] = await Promise.all([
            host.accessHolders.usersWithPermission(own("hospitality.stock.read")),
            prisma.hospitalityVenue.findUnique({ where: { id: alert.venueId }, select: { name: true } })
        ]);
        if (!venue) return;
        await Promise.allSettled(
            managers.map(async (userId) => {
                const { t, locale } = await hospitalityTFor(userId);
                const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
                const amount = (value: number) => t("stock.amount", { value: number.format(value), unit: t(`stock.unitShort.${alert.unit}`) });
                return host.notificationsDispatch.notify({
                    userId,
                    event: STOCK_LOW_EVENT,
                    title: t("managerAlert.stockLow.title", { item: alert.name, venue: venue.name }),
                    body: t("managerAlert.stockLow.body", { onHand: amount(alert.onHand), low: amount(alert.low) }),
                    href: "/hospitality/stock",
                    level: "warning",
                    metadata: { venueId: alert.venueId, itemId: alert.itemId },
                    dedupKey: `${STOCK_LOW_EVENT}:${alert.venueId}:${alert.itemId}:${alert.since.getTime()}`
                });
            })
        );
    } catch (error) {
        console.error("hospitality: the managers could not be told about low stock:", error);
    }
}
