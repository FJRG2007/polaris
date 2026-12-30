/**
 * A monitor's news on the status pages showing it: their webhooks hear that the
 * service went down or came back. Only a published page says anything, and only
 * what the page itself shows. Never fails the run it reports on.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { queueSubjectEvent } from "@/lib/notifications/outbound-hooks";

export async function tellPages(
    links: readonly { readonly component: { readonly id: string } }[],
    checkId: string,
    change: "down" | "up",
    at: Date
): Promise<void> {
    if (links.length === 0) return;
    try {
        const services = await prisma.statusComponent.findMany({
            where: { id: { in: links.map((link) => link.component.id) }, page: { published: true } },
            select: {
                id: true,
                name: true,
                pageId: true,
                page: { select: { slug: true, title: true } }
            }
        });
        for (const { id, name, pageId, page } of services) {
            await queueSubjectEvent(
                `status.page:${pageId}`,
                `status.service.${change}`,
                `check:${checkId}:${id}:${change}:${at.getTime()}`,
                { page, service: name }
            );
        }
    } catch (caught) {
        console.error(`[monitors] ${checkId} could not be announced on its pages:`, caught);
    }
}
