"use server";

/**
 * What staff do with a captive portal: issue and revoke vouchers, see and end
 * sessions, and delete a guest's record. An administrator's alone, like the rest
 * of the Router app.
 */

import { z } from "zod";
import { requireAdmin } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";
import * as portal from "@/lib/router/portal/service";
import { refSchema } from "@/lib/router/portal/schema";
import type { PortalSession } from "@/lib/router/portal/hotspot";

type Result<T = object> = { error: string } | ({ error?: undefined } & T);

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("portal.errors.invalid") };
    if (error instanceof portal.PortalRefusal) return { error: t("portal.errors.gone") };
    console.error("polaris: a captive portal action failed:", error);
    return { error: t("errors.generic") };
}

export interface PortalOverview {
    readonly vouchers: portal.VoucherView[];
    readonly guests: portal.GuestView[];
    /** Null when the router could not be asked. */
    readonly sessions: PortalSession[] | null;
}

export async function readPortalAction(input: unknown): Promise<Result<PortalOverview>> {
    await requireAdmin();
    try {
        const { r, n } = refSchema.parse(input);
        void portal.sweepPortals().catch(() => undefined);
        const [vouchers, guests, sessions] = await Promise.all([
            portal.listVouchers(r, n),
            portal.listGuests(r, n),
            portal.listSessions(r, n).catch(() => null)
        ]);
        return { vouchers, guests, sessions };
    } catch (error) {
        return failed(error);
    }
}

export async function issueVouchersAction(
    input: unknown
): Promise<Result<{ vouchers: portal.VoucherView[] }>> {
    const user = await requireAdmin();
    try {
        const vouchers = await portal.issueVouchers(input, user.id);
        await recordAudit({
            actorId: user.id,
            action: "router.portal.vouchers",
            targetType: "network-equipment",
            targetId: refSchema.parse(input).r
        });
        return { vouchers };
    } catch (error) {
        return failed(error);
    }
}

const idSchema = z.object({ id: z.string().uuid() });

export async function revokeVoucherAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        const { id } = idSchema.parse(input);
        await portal.revokeVoucher(id);
        await recordAudit({
            actorId: user.id,
            action: "router.portal.voucher-revoked",
            targetType: "network-equipment",
            targetId: id
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function revokeGuestAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        const { id, forget } = idSchema.extend({ forget: z.boolean() }).parse(input);
        await portal.revokeGuest(id, forget);
        await recordAudit({
            actorId: user.id,
            action: forget ? "router.portal.guest-deleted" : "router.portal.guest-revoked",
            targetType: "network-equipment",
            targetId: id
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}

export async function revokeSessionAction(input: unknown): Promise<Result> {
    const user = await requireAdmin();
    try {
        const { r, n, sessionId } = refSchema.extend({ sessionId: z.string().regex(/^\*[0-9A-F]+$/) }).parse(input);
        await portal.revokeSession(r, n, sessionId);
        await recordAudit({
            actorId: user.id,
            action: "router.portal.session-revoked",
            targetType: "network-equipment",
            targetId: r
        });
        return {};
    } catch (error) {
        return failed(error);
    }
}
