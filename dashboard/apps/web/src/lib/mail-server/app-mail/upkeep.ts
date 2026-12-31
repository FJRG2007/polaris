/** What is done about applications' mail without anybody asking. */

import { readReturns } from "./engine";
import { forgetWebhooks, tidyInboxes } from "./inbox";
import { ABANDONED_MS } from "./send";
import { KEEP_DAYS, noteOutcome } from "./records";
import { prisma, type MailServer } from "@polaris/db";
import { outcomeOf, outcomeOfReturn } from "./outcome";

const reading = new Set<string>();

/** Read what came back to a server about messages it sent. */
export async function collectReturns(server: MailServer): Promise<void> {
    if (!server.appSecret || reading.has(server.id)) return;
    reading.add(server.id);
    try {
        await readReturns(server, async (raw) => {
            const news = outcomeOfReturn(raw);
            if (news) await noteOutcome(server.id, news);
        });
    } finally {
        reading.delete(server.id);
    }
}

/** The engine's notices about messages applications sent. */
export async function takeNotices(
    server: MailServer,
    events: readonly { type: string; data?: Record<string, unknown> }[]
): Promise<void> {
    if (!server.appSecret) return;
    for (const event of events) {
        const news = outcomeOf(event);
        if (news) await noteOutcome(server.id, news);
    }
}

const BATCH = 5000;

export async function tidyAppMail(now: Date = new Date()): Promise<void> {
    const servers = await prisma.mailServer.findMany({ where: { status: "ready", appSecret: { not: null } } });
    for (const server of servers) {
        await collectReturns(server).catch((caught: unknown) =>
            console.error("polaris: could not read what came back about applications' mail:", caught)
        );
        await tidyInboxes(server, now).catch((caught: unknown) =>
            console.error("polaris: could not read applications' incoming mail:", caught)
        );
    }
    await forgetWebhooks();
    // Polaris stopped while handing these over, and nobody asked again since.
    await prisma.mailAppMessage.updateMany({
        where: { status: "sending", payload: null, updatedAt: { lt: new Date(now.getTime() - 5 * ABANDONED_MS) } },
        data: { status: "failed", error: "Polaris stopped while it was being sent. It may have arrived." }
    });
    for (;;) {
        const old = await prisma.mailAppMessage.findMany({
            where: { createdAt: { lt: new Date(now.getTime() - KEEP_DAYS * 86_400_000) } },
            select: { id: true },
            // Ids are in the order they were made, so this is the oldest first by its key.
            orderBy: { id: "asc" },
            take: BATCH
        });
        if (old.length > 0)
            await prisma.mailAppMessage.deleteMany({ where: { id: { in: old.map((row) => row.id) } } });
        if (old.length < BATCH) return;
    }
}
