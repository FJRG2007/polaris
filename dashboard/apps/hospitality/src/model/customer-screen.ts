/**
 * The customer screen beside a till, per venue: whether one is used at all,
 * and what it shows. Off, it is not offered when pairing a device and paying
 * never puts anything on it.
 *
 * Stored as JSON on the venue and read total: anything unreadable falls back
 * to the default, which is what every venue had before this existed - on,
 * with the charge, the thank-you, the receipt QR and the venue's name shown.
 *
 * Pure.
 */

import { z } from "zod";

export const customerScreenSchema = z.object({
    enabled: z.boolean(),
    /** The check and the amount while it is being charged. */
    paying: z.boolean(),
    /** The thank-you with the change once paid. */
    thanks: z.boolean(),
    /** The receipt's QR on the thank-you. */
    receiptQr: z.boolean(),
    /** The venue's logo and closing line while nothing is being charged. */
    idle: z.boolean()
});
export type CustomerScreen = z.infer<typeof customerScreenSchema>;

export const CUSTOMER_SCREEN_PARTS = ["paying", "thanks", "receiptQr", "idle"] as const;

export const DEFAULT_CUSTOMER_SCREEN: CustomerScreen = { enabled: true, paying: true, thanks: true, receiptQr: true, idle: true };

export function readCustomerScreen(raw: unknown): CustomerScreen {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_CUSTOMER_SCREEN;
    const parsed = customerScreenSchema.partial().safeParse(raw);
    return parsed.success ? { ...DEFAULT_CUSTOMER_SCREEN, ...parsed.data } : DEFAULT_CUSTOMER_SCREEN;
}
