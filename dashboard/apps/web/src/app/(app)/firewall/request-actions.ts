"use server";

/**
 * Every request the edge answered, for whoever runs the instance.
 */

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import { edgeRequests } from "@/lib/waf-analytics-service";
import { getTranslations } from "@/lib/i18n/request";
import {
    REQUEST_METHODS,
    REQUEST_OUTCOMES,
    type RequestPage
} from "@/lib/firewall/request-log";

const input = z.object({
    hours: z.number().int().min(1).max(168),
    text: z.string().trim().max(200),
    method: z.enum(REQUEST_METHODS),
    outcome: z.enum(REQUEST_OUTCOMES),
    cursor: z.string().max(80).nullable()
});

export type RequestLogQuery = z.infer<typeof input>;

export async function getEdgeRequestsAction(
    query: RequestLogQuery
): Promise<{ page?: RequestPage; error?: string }> {
    await requirePermission("system.manage");
    const t = await getTranslations("firewall");
    const parsed = input.safeParse(query);
    if (!parsed.success) return { error: t("requests.failed") };
    try {
        return { page: await edgeRequests(parsed.data) };
    } catch (error) {
        console.error("polaris: could not read the request log:", error);
        return { error: t("requests.failed") };
    }
}
