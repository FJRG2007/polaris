/**
 * The Actions minutes a GitHub account has used this month, from its billing
 * report. Reading it needs the Plan permission, which not every linked account
 * grants: then the answer is null and only cooldowns hold the account back.
 */

import { z } from "zod";

const TTL_MS = 15 * 60_000;
const held = new Map<string, { at: number; minutes: number | null }>();

const reportSchema = z.object({
    usageItems: z
        .array(z.object({ product: z.string(), unitType: z.string(), quantity: z.number() }))
        .default([])
});

export async function githubMinutes(login: string, token: string, now = Date.now()): Promise<number | null> {
    const date = new Date(now);
    const month = `year=${date.getUTCFullYear()}&month=${date.getUTCMonth() + 1}`;
    const key = `${login}:${month}`;
    const cached = held.get(key);
    if (cached && now - cached.at < TTL_MS) return cached.minutes;
    let minutes: number | null = null;
    try {
        const res = await fetch(
            `https://api.github.com/users/${encodeURIComponent(login)}/settings/billing/usage?${month}`,
            {
                headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" },
                cache: "no-store",
                signal: AbortSignal.timeout(10_000)
            }
        );
        const report = res.ok ? reportSchema.safeParse(await res.json()) : null;
        if (report?.success) {
            minutes = Math.ceil(
                report.data.usageItems
                    .filter((item) => item.product.toLowerCase() === "actions" && /minute/i.test(item.unitType))
                    .reduce((sum, item) => sum + item.quantity, 0)
            );
        }
    } catch {
        minutes = null;
    }
    held.set(key, { at: now, minutes });
    return minutes;
}
