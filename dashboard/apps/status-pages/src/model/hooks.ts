/** Outgoing webhooks: what they may say and how they are signed. Pure. */

import { z } from "zod";

export const HOOK_EVENTS = [
    "incident.created",
    "incident.updated",
    "incident.resolved",
    "maintenance.scheduled",
    "maintenance.updated",
    "component.status_changed",
    "subscriber.added",
    "subscriber.removed",
    "metric.point"
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export const webhookInput = z.object({
    pageId: z.string().uuid(),
    url: z
        .string()
        .trim()
        .max(2000)
        .url()
        .refine((value) => /^https?:\/\//i.test(value)),
    events: z.array(z.enum(HOOK_EVENTS)).min(1)
});
export type WebhookInput = z.infer<typeof webhookInput>;

export const HOOK_ATTEMPTS = 6;

/** Minutes to wait after the nth failed attempt: 1, 4, 16, 64, 256. */
export function retryDelayMs(attempts: number): number {
    return 4 ** Math.max(0, attempts - 1) * 60_000;
}
