/**
 * The sealed content of many conversations' last messages in one request, for
 * the conversation list (`/api/chat/sealed-lasts`).
 *
 * The list draws each conversation's last line opened on the device, and each
 * row asked the delivery route for its one message (`read-sealed`): a list of a
 * hundred sealed conversations was a hundred requests against the account's
 * MLS rate limit on every load. Here they are asked together, checked
 * conversation by conversation by the same rule `read-sealed` follows
 * (`channelAccess`, then `readSealed`'s own visibility), and the page hands
 * the rows to its device (`handSealed`) so opening them asks nothing more.
 */

import { z } from "zod";
import { channelAccess } from "@/lib/chat/access";
import { readSealed, sealedWire, type SealedWireJson } from "./sealed-messages";

/** The most last lines asked in one request: a page of the conversation list. */
export const MAX_SEALED_LASTS = 60;

export const sealedLastsBody = z.object({
    lasts: z
        .array(z.object({ channelId: z.string().uuid(), id: z.string().uuid() }))
        .min(1)
        .max(MAX_SEALED_LASTS)
});

/** The rows `userId` may open of these, by conversation; a conversation it does not reach is left out. */
export async function sealedLasts(userId: string, lasts: z.infer<typeof sealedLastsBody>["lasts"]): Promise<Record<string, SealedWireJson[]>> {
    const byChannel = new Map<string, string[]>();
    for (const last of lasts) byChannel.set(last.channelId, [...(byChannel.get(last.channelId) ?? []), last.id]);
    const out: Record<string, SealedWireJson[]> = {};
    await Promise.all(
        [...byChannel].map(async ([channelId, ids]) => {
            if (!(await channelAccess({ id: userId }, channelId))) return;
            const rows = await readSealed(userId, channelId, ids);
            if (rows.length) out[channelId] = rows.map(sealedWire);
        })
    );
    return out;
}
