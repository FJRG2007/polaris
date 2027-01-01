/**
 * The person's Polar notice choice for one alert, and whether Polar is in
 * front of them. Server-only.
 */

import { prisma } from "@polaris/db";
import { isViewingWhere } from "@/lib/notifications/presence";
import { noticesOf, polarNoticeKind, type PolarNoticeChoice } from "@/lib/polar/notice-choice";

/** What they chose, or null when they never did: the alert then behaves as it
 *  always has. Never throws. */
export async function polarNoticeChoice(
    userId: string,
    event: string,
    metadata?: Record<string, unknown> | null
): Promise<PolarNoticeChoice | null> {
    const kind = polarNoticeKind(event, metadata);
    if (!kind) return null;
    try {
        const row = await prisma.polarPreference.findUnique({ where: { userId }, select: { notices: true } });
        return noticesOf(row?.notices)[kind] ?? null;
    } catch {
        return null;
    }
}

export function polarInFront(userId: string): boolean {
    return isViewingWhere(userId, (path) => path === "/polar" || path.startsWith("/polar/"));
}
