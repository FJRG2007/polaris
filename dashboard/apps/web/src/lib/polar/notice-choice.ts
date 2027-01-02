/**
 * When Polar tells a person something, chosen apart for a finished answer or
 * task, a question and an approval: never, only while Polar is not in front of
 * them, or always. Where it goes (bell, mail, devices) stays what their
 * notification settings say. Client-safe.
 */

import { z } from "zod";

export const POLAR_NOTICE_KINDS = ["finished", "questions", "approvals"] as const;
export type PolarNoticeKind = (typeof POLAR_NOTICE_KINDS)[number];
export const POLAR_NOTICE_CHOICES = ["never", "background", "always"] as const;
export type PolarNoticeChoice = (typeof POLAR_NOTICE_CHOICES)[number];

export const polarNoticesSchema = z
    .object({
        finished: z.enum(POLAR_NOTICE_CHOICES).optional(),
        questions: z.enum(POLAR_NOTICE_CHOICES).optional(),
        approvals: z.enum(POLAR_NOTICE_CHOICES).optional()
    })
    .strict();
export type PolarNotices = z.infer<typeof polarNoticesSchema>;

const FINISHED_EVENTS = new Set([
    "polar.chatReady",
    "agent.schedule",
    "agent.run",
    "agent.run.succeeded",
    "agent.ended"
]);

/** Which choice an alert falls under; null for one that is none of Polar's. Pure. */
export function polarNoticeKind(
    event: string,
    metadata?: Record<string, unknown> | null
): PolarNoticeKind | null {
    if (event === "agent.approval") return "approvals";
    if (event === "polar.chatReady" && metadata?.state === "approval") return "approvals";
    if (event === "agent.waiting") return "questions";
    return FINISHED_EVENTS.has(event) ? "finished" : null;
}

/** A stored value read whole: anything unreadable is not chosen. Pure. */
export function noticesOf(value: unknown): PolarNotices {
    const parsed = polarNoticesSchema.safeParse(value);
    return parsed.success ? parsed.data : {};
}
