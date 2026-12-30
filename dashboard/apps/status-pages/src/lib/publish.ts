/**
 * Telling the outside about a page: its subscribers by email and its webhooks.
 * Only a published page says anything, and only what the page itself shows.
 * Never fails the change it reports.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { host } from "@polaris/app-host";
import { queueForSubscribers, sendDueMail } from "./subscribers";

export const hookSubject = (pageId: string) => `status.page:${pageId}`;

async function published(pageId: string): Promise<{ slug: string; title: string } | null> {
    return prisma.statusPage.findFirst({
        where: { id: pageId, published: true },
        select: { slug: true, title: true }
    });
}

async function quietly(what: string, work: () => Promise<void>): Promise<void> {
    try {
        await work();
    } catch (caught) {
        console.error(`[status-pages] ${what} could not be announced:`, caught);
    }
}

/** The newest update of an incident: it was opened, or changed, or resolved. */
export async function announceIncident(incidentId: string, opened: boolean): Promise<void> {
    await quietly("an incident", async () => {
        const incident = await prisma.statusIncident.findUnique({
            where: { id: incidentId },
            select: {
                pageId: true,
                title: true,
                state: true,
                impact: true,
                startedAt: true,
                resolvedAt: true,
                updates: {
                    orderBy: { createdAt: "desc" },
                    take: 1,
                    select: { id: true, body: true }
                }
            }
        });
        const update = incident?.updates[0];
        if (!incident || !update) return;
        const page = await published(incident.pageId);
        if (!page) return;
        const event = opened
            ? "incident.opened"
            : incident.state === "resolved"
              ? "incident.resolved"
              : "incident.updated";
        await queueForSubscribers(incident.pageId, `update:${update.id}`);
        await host.pageHooks.queue(
            hookSubject(incident.pageId),
            `status.${event}`,
            `update:${update.id}`,
            {
                page,
                incident: {
                    id: incidentId,
                    title: incident.title,
                    state: incident.state,
                    impact: incident.impact,
                    startedAt: incident.startedAt.toISOString(),
                    resolvedAt: incident.resolvedAt?.toISOString() ?? null,
                    message: update.body
                }
            }
        );
        void sendDueMail().catch(() => undefined);
    });
}

export async function announceMaintenance(maintenanceId: string): Promise<void> {
    await quietly("a maintenance window", async () => {
        const window = await prisma.statusMaintenance.findUnique({
            where: { id: maintenanceId },
            select: { pageId: true, title: true, body: true, startsAt: true, endsAt: true }
        });
        if (!window) return;
        const page = await published(window.pageId);
        if (!page) return;
        const key = `maintenance:${maintenanceId}`;
        await queueForSubscribers(window.pageId, key);
        await host.pageHooks.queue(hookSubject(window.pageId), "status.maintenance.scheduled", key, {
            page,
            maintenance: {
                id: maintenanceId,
                title: window.title,
                message: window.body,
                startsAt: window.startsAt.toISOString(),
                endsAt: window.endsAt.toISOString()
            }
        });
        void sendDueMail().catch(() => undefined);
    });
}
