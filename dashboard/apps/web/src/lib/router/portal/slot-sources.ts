/**
 * Where a network's access codes can come from besides being typed in: any installed
 * app that provides the `access-windows/1` feed - the time spans people are expected
 * for, each with a start and an end. The Router names no app; it asks the host who
 * provides the contract and reads one for a person who holds that app's permission.
 * Server-only.
 */

import { z } from "zod";
import type { TimeSlot } from "./vouchers";
import { HOST_CONSUMER, feedProviders, readFeed } from "@/lib/app-feeds-host";

export const SLOT_CONTRACT = "access-windows/1";

const slotsSchema = z.object({
    windows: z
        .array(
            z.object({
                id: z.string().min(1).max(64),
                label: z.string().max(64),
                start: z.string().datetime(),
                end: z.string().datetime()
            })
        )
        .max(500)
});

export interface SlotSource {
    readonly app: string;
    readonly name: string;
}

/** The installed apps whose time spans `userId` may read. */
export async function slotSources(userId: string): Promise<SlotSource[]> {
    const found = await feedProviders(HOST_CONSUMER, SLOT_CONTRACT, userId);
    return found.map((one) => ({ app: one.app, name: one.appName }));
}

/** The spans one source lists for the next `days`; null when it could not be read. */
export async function readSlots(
    userId: string,
    app: string,
    days = 30
): Promise<TimeSlot[] | null> {
    const answer = await readFeed(HOST_CONSUMER, app, SLOT_CONTRACT, userId, { days });
    if (answer.refused !== undefined) return null;
    const parsed = slotsSchema.safeParse(answer.output);
    return parsed.success ? parsed.data.windows : null;
}
