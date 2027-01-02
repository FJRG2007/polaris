/**
 * Telling an app's owner it is close to a limit: once per app and period, at
 * 80% of it, through the notification Polar's key caps already use.
 *
 * Server-only apart from `nearShare`.
 */

import { rateLimit } from "@/lib/rate-limit-service";

export const WARN_SHARE = 0.8;

export type LimitPeriod = "day" | "month";

/** The highest share of any limit that is near it and not yet past; null when
 *  none is. Pure. */
export function nearShare(pairs: readonly (readonly [used: number, cap: number | null])[]): number | null {
    let highest: number | null = null;
    for (const [used, cap] of pairs) {
        if (cap === null || cap <= 0) continue;
        const share = used / cap;
        if (share >= WARN_SHARE && share < 1 && (highest === null || share > highest)) highest = share;
    }
    return highest;
}

/** Never throws, never delays the call. */
export function warnNearLimit(
    app: { userId: string; id: string; name: string },
    period: LimitPeriod,
    pairs: readonly (readonly [number, number | null])[],
    now = new Date()
): void {
    const share = nearShare(pairs);
    if (share === null) return;
    const stamp = now.toISOString().slice(0, period === "day" ? 10 : 7);
    const window = (period === "day" ? 2 : 32) * 86_400_000;
    void (async () => {
        const first = await rateLimit(`polar-app-warn:${app.id}:${period}:${stamp}`, 1, window);
        if (!first.ok) return;
        // Loaded when needed: every gateway call imports this module.
        const [{ notify }, { wordsFor }] = await Promise.all([
            import("@/lib/notifications/dispatch"),
            import("@/lib/notifications/notice-words")
        ]);
        const t = await wordsFor(app.userId, "polar");
        await notify({
            userId: app.userId,
            event: "polar.keyBudget",
            title: t("notices.appLimitTitle", { app: app.name }),
            body: t("notices.appLimitBody", { percent: Math.floor(share * 100), period }),
            level: "warning",
            actionRequired: false,
            href: `/account/api-keys/apps/${app.id}`,
            metadata: { app: app.id, period }
        });
    })().catch((error: unknown) => {
        console.error("polar gateway: limit warning not sent", error instanceof Error ? error.message : error);
    });
}
