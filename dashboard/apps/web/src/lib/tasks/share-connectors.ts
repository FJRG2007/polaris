/**
 * Sending a task through a messaging app.
 *
 * Messaging channels are the deployment's bots: only an administrator connects
 * one (Integrations), and it reaches anybody whose number is typed into it.
 * Handing that to every reader of a task would make the deployment's bot a way
 * to message strangers in its name, so only a current administrator is offered
 * this, and only through the channels they connected themselves. Somebody who
 * is no longer an administrator loses it with the role, even while their old
 * channels stay connected.
 *
 * What goes out is the task's name and its private link: the link opens for
 * anybody who can already see the space and for nobody else, so a recipient
 * outside it learns the name and nothing more.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { rateLimit } from "@/lib/rate-limit-service";
import { normalizePeerId } from "@/lib/messaging-service";
import { sendThroughChannel } from "@/lib/messaging/channel-runtime";

/** The platforms whose channels carry plain text to one recipient. */
export const SHARE_PLATFORMS = ["telegram", "whatsapp", "discord", "slack"] as const;

export type SharePlatform = (typeof SHARE_PLATFORMS)[number];

/** One of the sender's messaging apps, as the share sheet lists it. */
export interface ShareConnector {
    readonly id: string;
    readonly platform: SharePlatform;
    readonly name: string;
}

export const shareConnectorSchema = z.object({
    taskId: z.string().uuid(),
    channelId: z.string().uuid(),
    peerId: z.string().trim().min(1, "Choose who to send it to").max(200),
    note: z.string().trim().max(1000).default("")
});

export type ShareConnectorInput = z.infer<typeof shareConnectorSchema>;

/** Sends per person per minute: enough for a team, too few to spam with. */
const SEND_LIMIT = 20;
const SEND_WINDOW_MS = 60_000;

/** Who may send through a messaging channel: a current administrator. */
export interface ConnectorSender {
    readonly id: string;
    readonly isAdmin: boolean;
}

/** The messaging apps the sender connected, oldest first; none for somebody
 *  who is not an administrator. */
export async function shareConnectors(sender: ConnectorSender): Promise<ShareConnector[]> {
    if (!sender.isAdmin) return [];
    const userId = sender.id;
    const rows = await prisma.channel.findMany({
        where: { ownerId: userId, status: "connected", platform: { in: [...SHARE_PLATFORMS] } },
        orderBy: { createdAt: "asc" },
        select: { id: true, platform: true, name: true },
        take: 20
    });
    return rows.map((row) => ({
        id: row.id,
        platform: row.platform as SharePlatform,
        name: row.name
    }));
}

/** The message as the recipient reads it: the note, then the task. */
export function connectorText(note: string, taskName: string, url: string): string {
    const task = `${taskName}\n${url}`;
    return note ? `${note}\n\n${task}` : task;
}

export type ConnectorSendResult = "sent" | "noChannel" | "badRecipient" | "tooMany" | "failed";

/**
 * Send one task through one of the sender's own channels. The caller has
 * already checked the sender may read the task; this checks the sender is
 * still an administrator and the channel is theirs and still connected, and never lets an adapter's error text through,
 * which names internals.
 */
export async function sendTaskThroughConnector(
    sender: ConnectorSender,
    input: ShareConnectorInput,
    task: { name: string; url: string }
): Promise<ConnectorSendResult> {
    if (!sender.isAdmin) return "noChannel";
    const channel = await prisma.channel.findFirst({
        where: {
            id: input.channelId,
            ownerId: sender.id,
            status: "connected",
            platform: { in: [...SHARE_PLATFORMS] }
        },
        select: { id: true, platform: true }
    });
    if (!channel) return "noChannel";
    const peerId = normalizePeerId(channel.platform, input.peerId);
    if (!peerId) return "badRecipient";
    const limited = await rateLimit(
        `tasks.share.connector:${sender.id}`,
        SEND_LIMIT,
        SEND_WINDOW_MS
    );
    if (!limited.ok) return "tooMany";
    try {
        await sendThroughChannel(channel.id, {
            peerId,
            text: connectorText(input.note, task.name, task.url)
        });
        return "sent";
    } catch (caught) {
        console.error("polaris: a task was not sent through a messaging app:", caught);
        return "failed";
    }
}
