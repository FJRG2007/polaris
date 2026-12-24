/**
 * Inputs of the pass, the station messages and the guest's pickup alert.
 * Message ids are made by the sending device, so a replay stores one.
 */

import { z } from "zod";

const id = z.string().uuid();

/** Where a message goes: a station's screen, or the floor (waiters' handhelds and the bar terminal). */
export const MESSAGE_PLACES = ["kitchen", "bar", "floor"] as const;
export type MessagePlace = (typeof MESSAGE_PLACES)[number];

/** Longest message: one line a cook reads across the kitchen. */
export const MESSAGE_MAX = 140;

export const passScreenInput = z.object({ venueId: id.nullable() });

export const serveInput = z.object({ lineIds: z.array(id).min(1).max(200), served: z.boolean() });

export const fireNowInput = z.object({ lineIds: z.array(id).min(1).max(200) });

/** Spaces collapsed, so "  marcha   la 5 " is stored and shown as "marcha la 5". */
export function normalizeMessage(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

export const messageInput = z.object({
    id,
    venueId: id.nullable(),
    to: z.enum(MESSAGE_PLACES),
    from: z.enum(MESSAGE_PLACES),
    body: z.string().transform(normalizeMessage).pipe(z.string().min(1).max(MESSAGE_MAX))
});
export type MessageInput = z.infer<typeof messageInput>;

export const messagesInput = z.object({
    venueId: id.nullable(),
    at: z.enum(MESSAGE_PLACES).nullable()
});

export const ackInput = z.object({ id });

/** What a browser hands over when it subscribes to Web Push (RFC 8030), checked before it is kept. */
export const pushSubscriptionInput = z.object({
    endpoint: z
        .string()
        .trim()
        .url()
        .max(2048)
        .refine((value) => value.startsWith("https://"), "The push address must be https"),
    keys: z.object({
        p256dh: z.string().trim().min(1).max(256),
        auth: z.string().trim().min(1).max(256)
    })
});

/** The token of a receipt link (`lib/printing.ts receiptToken`). */
export const receiptTokenInput = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
