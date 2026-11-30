/**
 * A takeaway's "ready" on the guest's own phone (Last.app sends it by SMS).
 * Polaris has no SMS, so it is done through the receipt the guest already
 * holds: the QR on the paper opens the receipt page, which shows the number
 * and whether it is ready, rings when it turns ready while open, and can ask
 * the phone for a Web Push alert so it arrives with the page closed.
 *
 * The receipt token is the only key: it names one paid check, and a guest
 * reaches nothing but its pickup state. A subscription lives only until the
 * order is collected, and never more than a day; at most a few per order.
 * Server-only.
 */

import type { z } from "zod";
import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { hospitalityCatalogs } from "../../messages";
import { isLocale, DEFAULT_LOCALE } from "@polaris/core";
import { pickupLabel } from "../model/pickup";
import type { pushSubscriptionInput } from "../model/kitchen-schemas";

/** Phones one order alerts at most: the guest and whoever they are with. */
const MOST_PER_ORDER = 5;

/** Longest a subscription is kept whatever happens to the order. */
const KEPT_FOR_MS = 24 * 3_600_000;

export type PickupState = "preparing" | "ready" | "collected";

export interface PickupStatus {
    readonly no: number;
    readonly state: PickupState;
    readonly readyAt: string | null;
}

/** The pickup state of the check behind a receipt link; null when it is not a numbered takeaway. */
export async function pickupStatus(token: string): Promise<PickupStatus | null> {
    const order = await prisma.hospitalityOrder.findUnique({
        where: { receiptToken: token },
        select: { pickupNo: true, readyAt: true, collectedAt: true, status: true }
    });
    if (!order || order.pickupNo === null || order.status !== "paid") return null;
    return {
        no: order.pickupNo,
        state: order.collectedAt ? "collected" : order.readyAt ? "ready" : "preparing",
        readyAt: order.readyAt?.toISOString() ?? null
    };
}

/** Keep this phone's subscription for the order. Answers false when there is nothing left to tell it. */
export async function subscribePickup(token: string, input: z.infer<typeof pushSubscriptionInput>, locale: string): Promise<boolean> {
    const order = await prisma.hospitalityOrder.findUnique({ where: { receiptToken: token }, select: { id: true, pickupNo: true, collectedAt: true, status: true } });
    if (!order || order.pickupNo === null || order.status !== "paid" || order.collectedAt) return false;
    // Old ones go first, so the table never keeps an endpoint longer than a day.
    await prisma.hospitalityPickupPush.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - KEPT_FOR_MS) } } });
    const held = await prisma.hospitalityPickupPush.count({ where: { orderId: order.id } });
    const row = { p256dh: input.keys.p256dh, auth: input.keys.auth, locale: isLocale(locale) ? locale : "" };
    if (held >= MOST_PER_ORDER) {
        const known = await prisma.hospitalityPickupPush.updateMany({ where: { orderId: order.id, endpoint: input.endpoint }, data: row });
        return known.count > 0;
    }
    await prisma.hospitalityPickupPush.upsert({
        where: { orderId_endpoint: { orderId: order.id, endpoint: input.endpoint } },
        create: { orderId: order.id, endpoint: input.endpoint, ...row },
        update: row
    });
    return true;
}

/** Stop alerting this phone. */
export async function unsubscribePickup(token: string, endpoint: string): Promise<void> {
    const order = await prisma.hospitalityOrder.findUnique({ where: { receiptToken: token }, select: { id: true } });
    if (order) await prisma.hospitalityPickupPush.deleteMany({ where: { orderId: order.id, endpoint } });
}

/**
 * Tell the guests of orders just called that they can collect. Never throws:
 * the call already happened, the alert is one more way it reaches somebody.
 * The rows are dropped once sent (a gone endpoint with them): a recall and a
 * second call do not ring again.
 */
export async function tellGuestsReady(orderIds: readonly string[]): Promise<void> {
    if (orderIds.length === 0) return;
    try {
        const rows = await prisma.hospitalityPickupPush.findMany({
            where: { orderId: { in: [...orderIds] } },
            select: { id: true, orderId: true, endpoint: true, p256dh: true, auth: true, locale: true },
            take: orderIds.length * MOST_PER_ORDER
        });
        if (rows.length === 0) return;
        const orders = await prisma.hospitalityOrder.findMany({
            // Only what is called now: a bump that called nothing alerts nobody.
            where: { id: { in: [...new Set(rows.map((r) => r.orderId))] }, readyAt: { not: null }, collectedAt: null },
            select: { id: true, pickupNo: true, receiptToken: true, venueId: true }
        });
        const venues = await prisma.hospitalityVenue.findMany({ where: { id: { in: [...new Set(orders.map((o) => o.venueId))] } }, select: { id: true, name: true } });
        const venueName = new Map(venues.map((v) => [v.id, v.name]));
        for (const order of orders) {
            if (order.pickupNo === null || !order.receiptToken) continue;
            const mine = rows.filter((r) => r.orderId === order.id);
            // One push per language, each to the phones that asked in it.
            for (const locale of new Set(mine.map((r) => r.locale))) {
                const t = hospitalityCatalogs.translator(isLocale(locale) ? locale : DEFAULT_LOCALE, "hospitality");
                const targets = mine.filter((r) => r.locale === locale);
                await host.webPush.pushToSubscriptions(targets, {
                    title: t("guestPickup.pushTitle", { no: pickupLabel(order.pickupNo) }),
                    body: t("guestPickup.pushBody", { venue: venueName.get(order.venueId) ?? "" }),
                    href: `/hospitality-link/r/${order.receiptToken}`,
                    tag: `pickup:${order.id}`,
                    requireInteraction: true
                });
            }
        }
        const told = new Set(orders.map((o) => o.id));
        await prisma.hospitalityPickupPush.deleteMany({ where: { id: { in: rows.filter((r) => told.has(r.orderId)).map((r) => r.id) } } });
    } catch (caught) {
        console.error("hospitality: the pickup alert could not be sent:", caught);
    }
}

/** Collected: nobody needs telling any more. */
export async function forgetPickupAlerts(orderId: string): Promise<void> {
    await prisma.hospitalityPickupPush.deleteMany({ where: { orderId } }).catch(() => undefined);
}
