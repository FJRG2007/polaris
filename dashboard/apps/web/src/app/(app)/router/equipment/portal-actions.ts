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
import * as admin from "@/lib/router/portal/voucher-admin";
import { refSchema, voucherBulkSchema, type VoucherCut } from "@/lib/router/portal/schema";
import { readSlots, slotSources, type SlotSource } from "@/lib/router/portal/slot-sources";


type Result<T = object> = { error: string } | ({ error?: undefined } & T);

async function failed(error: unknown): Promise<{ error: string }> {
    const t = await getTranslations("router");
    if (error instanceof z.ZodError) return { error: t("portal.errors.invalid") };
    if (error instanceof portal.PortalRefusal) return { error: t("portal.errors.gone") };
    console.error("polaris: a captive portal action failed:", error);
    return { error: t("errors.generic") };
}

export interface PortalOverview {
    readonly guests: portal.GuestView[];
    /** Null when the router could not be asked. */
    readonly sessions: portal.SessionView[] | null;
}

export async function readPortalAction(input: unknown): Promise<Result<PortalOverview>> {
    await requireAdmin();
    try {
        const { r, n } = refSchema.parse(input);
        void portal.sweepPortals().catch(() => undefined);
        const [guests, sessions] = await Promise.all([
            portal.listGuests(r, n),
            portal.listSessions(r, n).catch(() => null)
        ]);
        return { guests, sessions };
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

/** The apps whose time spans can be turned into codes, for the person asking. */
export async function slotSourcesAction(): Promise<Result<{ sources: SlotSource[] }>> {
    const user = await requireAdmin();
    try {
        return { sources: await slotSources(user.id) };
    } catch (error) {
        return failed(error);
    }
}

const slotsInput = refSchema.extend({ source: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/) });

/** One code for each upcoming time span `source` lists that has none yet. */
export async function issueSlotVouchersAction(
    input: unknown
): Promise<Result<{ vouchers: portal.VoucherView[] }>> {
    const user = await requireAdmin();
    try {
        const parsed = slotsInput.parse(input);
        const t = await getTranslations("router");
        const allowed = (await slotSources(user.id)).some((one) => one.app === parsed.source);
        const slots = allowed ? await readSlots(user.id, parsed.source) : null;
        if (!slots) return { error: t("portal.errors.sourceUnread") };
        const vouchers = await portal.issueSlotVouchers(
            { r: parsed.r, n: parsed.n },
            parsed.source,
            slots,
            user.id
        );
        await recordAudit({
            actorId: user.id,
            action: "router.portal.vouchers",
            targetType: "network-equipment",
            targetId: parsed.r,
            metadata: { source: parsed.source, count: vouchers.length }
        });
        return { vouchers };
    } catch (error) {
        return failed(error);
    }
}

const idSchema = z.object({ id: z.string().uuid() });

/** A page of the codes table. */
export async function listVouchersAction(
    ref: { r: string; n: string },
    cursor: string | null,
    params: { query: string; filter: VoucherCut },
    limit?: number
): Promise<{ items: portal.VoucherView[]; next: string | null } | { error: string }> {
    await requireAdmin();
    try {
        return await admin.listVoucherPage({ ...ref, ...params, cursor, limit });
    } catch (error) {
        return failed(error);
    }
}

const BULK_AUDIT = {
    revoke: "router.portal.voucher-revoked",
    delete: "router.portal.voucher-deleted",
    extend: "router.portal.voucher-extended",
    note: "router.portal.voucher-edited",
    assign: "router.portal.voucher-edited",
    edit: "router.portal.voucher-edited"
} as const;

export async function bulkVouchersAction(input: unknown): Promise<Result<{ count: number }>> {
    const user = await requireAdmin();
    try {
        const bulk = voucherBulkSchema.parse(input);
        const count = await admin.bulkVouchers(bulk);
        await recordAudit({
            actorId: user.id,
            action: BULK_AUDIT[bulk.op],
            targetType: "network-equipment",
            targetId: bulk.r,
            metadata: { count }
        });
        return { count };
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
