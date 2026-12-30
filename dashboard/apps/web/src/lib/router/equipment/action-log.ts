/**
 * What Polaris changed on one router and how it went, out of the audit log.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { getLocale } from "@/lib/i18n/request";
import { describeAudit } from "@/lib/audit-describe";

export const ACTION_LOG_MAX = 200;

export interface RouterAction {
    readonly id: string;
    /** ISO 8601. */
    readonly at: string;
    /** The change as the audit trail words it, in the reader's language. */
    readonly summary: string;
    /** Why it failed, as an equipment refusal code; null when it was applied. */
    readonly failure: string | null;
}

const failureSchema = z.object({ code: z.string().regex(/^[a-zA-Z]+$/) });

function failureOf(metadata: string | null): string {
    try {
        return failureSchema.parse(JSON.parse(metadata ?? "")).code;
    } catch {
        return "unexpected";
    }
}

export async function routerActions(input: unknown): Promise<RouterAction[]> {
    const routerId = z.string().uuid().parse(input);
    const rows = await prisma.auditLog.findMany({
        where: { targetType: "network-equipment", targetId: routerId },
        orderBy: { at: "desc" },
        take: ACTION_LOG_MAX,
        select: { id: true, action: true, at: true, metadata: true }
    });
    const locale = await getLocale();
    return rows.map((row) => ({
        id: row.id,
        at: row.at.toISOString(),
        summary: describeAudit(locale, row.action, row.metadata ?? ""),
        failure: row.action.endsWith(".failed") ? failureOf(row.metadata) : null
    }));
}
