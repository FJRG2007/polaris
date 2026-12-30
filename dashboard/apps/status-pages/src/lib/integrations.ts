/**
 * What a page is connected to: its Slack app and the Analytics project that
 * measures its visits.
 *
 * Server-only.
 */

import { seal } from "./slack";
import { prisma } from "@polaris/db";

export async function saveSlack(
    pageId: string,
    input: { signingSecret: string; botToken: string }
): Promise<void> {
    const connected = input.signingSecret && input.botToken;
    await prisma.statusPage.update({
        where: { id: pageId },
        data: {
            slackSigningSecret: connected ? await seal(input.signingSecret) : "",
            slackBotToken: connected ? await seal(input.botToken) : ""
        }
    });
}

/** The Analytics projects whose tracker is on, for an administrator to pick. */
export async function analyticsSites(): Promise<{ key: string; name: string }[]> {
    const rows = await prisma.analyticsSite.findMany({
        where: { trackerEnabled: true },
        orderBy: { name: "asc" },
        take: 200,
        select: { publicKey: true, name: true }
    });
    return rows.map((row) => ({ key: row.publicKey, name: row.name }));
}

export async function saveAnalytics(pageId: string, key: string): Promise<void> {
    await prisma.statusPage.update({ where: { id: pageId }, data: { analyticsKey: key } });
}
