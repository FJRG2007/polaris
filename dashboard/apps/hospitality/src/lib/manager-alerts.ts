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
import { hospitalityTFor } from "./i18n";
import { formatMoney } from "../model/money-format";
import type { HospitalityKey } from "../../messages";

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

export async function tellManagers(alert: OfflineStepAlert): Promise<void> {
    try {
        const [managers, venue, order] = await Promise.all([
            host.accessHolders.usersWithPermission("hospitality.manage"),
            prisma.hospitalityVenue.findUnique({ where: { id: alert.venueId }, select: { name: true, currency: true } }),
            prisma.hospitalityOrder.findUnique({ where: { id: alert.orderId }, select: { ticketNo: true } })
        ]);
        if (!venue) return;
        await Promise.allSettled(
            managers.map(async (userId) => {
                const { t, locale } = await hospitalityTFor(userId);
                const format = { number: (value: number | null | undefined, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale, options).format(value ?? 0) };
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
