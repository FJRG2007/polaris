/**
 * Calls of an app that got no answer, counted per day and kind. A failed call
 * spends nothing, so it has no usage row; this is what an app's page reads to
 * say how often it fails and why.
 *
 * Bounded: one row a day for each kind, and the ones past the window go when a
 * new day starts.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { CompatCaller } from "@/lib/polar/compat/auth";
import type { CompatError } from "@/lib/polar/compat/errors";

export const APP_ERRORS_KEPT_DAYS = 90;

/** Counts a refused or failed call. Never throws, never delays the answer. */
export function noteAppError(
    caller: Pick<CompatCaller, "profile" | "runId">,
    error: Pick<CompatError, "type"> & { code?: string },
    now = new Date()
): void {
    const profileId = caller.runId ? null : caller.profile?.id;
    if (!profileId) return;
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const kind = String(error.code ?? error.type).slice(0, 60);
    void (async () => {
        const row = await prisma.polarAppError.upsert({
            where: { profileId_day_kind: { profileId, day, kind } },
            create: { profileId, day, kind, count: 1 },
            update: { count: { increment: 1 } },
            select: { count: true }
        });
        if (row.count > 1) return;
        const before = new Date(day.getTime() - APP_ERRORS_KEPT_DAYS * 86_400_000);
        await prisma.polarAppError.deleteMany({ where: { profileId, day: { lt: before } } });
    })().catch((failure: unknown) => {
        console.error("polar gateway: error not counted", failure instanceof Error ? failure.message : failure);
    });
}
