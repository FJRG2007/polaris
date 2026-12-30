/**
 * What the status pages do on their own, run by the same minute job that
 * delivers notices: incidents opened and closed by the monitors, the next
 * occurrence of a recurring window, and a reminder about an incident left
 * without news.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { emit } from "./webhooks";
import { announce } from "./notices";
import { host } from "@polaris/app-host";
import { statusCatalogs, statusLocale } from "../../messages";
import { maintenanceActive, nextWindow, type Recurrence } from "../model/incidents";

const PAGES = 100;
const HOUR = 60 * 60_000;

/**
 * Opens an incident for a component whose monitors are down (an outage is only
 * recorded once a monitor failed as many times as it takes) and resolves it
 * when they all recover. One resolved by hand is not opened again for the same
 * outage, and nothing is opened inside a maintenance window.
 */
export async function autoIncidents(now = new Date()): Promise<void> {
    let cursor: string | null = null;
    do {
        const pages: Awaited<ReturnType<typeof autoPages>> = await autoPages(cursor, now);
        for (const page of pages) await autoPage(page, now);
        cursor = pages.length === PAGES ? pages[pages.length - 1]!.id : null;
    } while (cursor);
}

function autoPages(cursor: string | null, now: Date) {
    return prisma.statusPage.findMany({
        where: { autoIncidents: true },
        orderBy: { id: "asc" },
        take: PAGES,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        select: {
            id: true,
            autoIncidentLocale: true,
            components: {
                select: {
                    id: true,
                    name: true,
                    hidden: true,
                    statusOverride: true,
                    monitors: {
                        where: { check: { enabled: true } },
                        select: {
                            check: {
                                select: {
                                    outages: {
                                        where: { endedAt: null },
                                        take: 1,
                                        select: { startedAt: true }
                                    }
                                }
                            }
                        }
                    }
                }
            },
            maintenance: {
                where: { startsAt: { lte: now }, endsAt: { gt: now } },
                select: { componentIds: true, startsAt: true, endsAt: true }
            },
            // Open ones, and recently closed ones so they are not reopened.
            incidents: {
                where: { autoComponentId: { not: null } },
                orderBy: { startedAt: "desc" },
                take: 200,
                select: { id: true, autoComponentId: true, resolvedAt: true }
            }
        }
    });
}

async function autoPage(page: Awaited<ReturnType<typeof autoPages>>[number], now: Date) {
    const t = statusCatalogs.translator(statusLocale(page.autoIncidentLocale), "statusPages");
    for (const component of page.components) {
        const outages = component.monitors.flatMap((link) => link.check.outages);
        const own = page.incidents.filter((row) => row.autoComponentId === component.id);
        const open = own.find((row) => row.resolvedAt === null);
        if (outages.length === 0) {
            if (!open) continue;
            const body = t("auto.recovered", { name: component.name });
            await prisma.statusIncident.update({
                where: { id: open.id },
                data: {
                    state: "resolved",
                    resolvedAt: now,
                    updates: { create: { state: "resolved", body } }
                }
            });
            if (!component.hidden) {
                await emit(page.id, "incident.resolved", { id: open.id, body });
                await announce({
                    pageId: page.id,
                    kind: "incident",
                    state: "resolved",
                    title: t("auto.title", { name: component.name }),
                    body,
                    componentIds: [component.id]
                });
            }
            continue;
        }
        if (open || component.hidden || component.statusOverride) continue;
        const since = new Date(Math.min(...outages.map((row) => row.startedAt.getTime())));
        if (own.some((row) => row.resolvedAt && row.resolvedAt >= since)) continue;
        const covered = page.maintenance.some(
            (window) =>
                window.componentIds.includes(component.id) && maintenanceActive(window, now)
        );
        if (covered) continue;
        const all = outages.length === component.monitors.length;
        const title = t("auto.title", { name: component.name });
        const body = t("auto.opened", { name: component.name });
        await prisma.statusIncident.create({
            data: {
                pageId: page.id,
                title,
                impact: all ? "major" : "minor",
                state: "investigating",
                componentIds: [component.id],
                componentImpacts: { [component.id]: all ? "down" : "partial" },
                autoComponentId: component.id,
                startedAt: since,
                updates: { create: { state: "investigating", body } }
            }
        });
        await emit(page.id, "incident.created", { title, body, componentIds: [component.id] });
        await announce({
            pageId: page.id,
            kind: "incident",
            state: "investigating",
            title,
            body,
            componentIds: [component.id]
        });
    }
}

/** Moves a recurring window that has ended on to its next occurrence, so it
 *  pauses alerts and is announced again like any other window. */
export async function rollRecurring(now = new Date()): Promise<void> {
    const ended = await prisma.statusMaintenance.findMany({
        // Only once its end has been dealt with.
        where: { recurrence: { not: "" }, endsAt: { lte: now }, endNotifiedAt: { not: null } },
        orderBy: { endsAt: "asc" },
        take: 200,
        select: {
            id: true,
            startsAt: true,
            endsAt: true,
            recurrence: true,
            recurrenceAnchor: true,
            recurrenceUntil: true
        }
    });
    for (const window of ended) {
        const next = nextWindow(
            window.recurrenceAnchor ?? window.startsAt,
            window.endsAt.getTime() - window.startsAt.getTime(),
            window.recurrence as Recurrence,
            now
        );
        const over = !next || (window.recurrenceUntil && next.startsAt > window.recurrenceUntil);
        await prisma.statusMaintenance.updateMany({
            where: { id: window.id, endsAt: window.endsAt },
            data: over
                ? { recurrence: "" }
                : { ...next, startNotifiedAt: null, endNotifiedAt: null }
        });
    }
}

/** Tells a page's author about an open incident nobody has updated for as long
 *  as the page allows. Once per silence. */
export async function remindStale(now = new Date()): Promise<void> {
    const open = await prisma.statusIncident.findMany({
        where: { resolvedAt: null, page: { remindHours: { gt: 0 }, createdById: { not: null } } },
        orderBy: { remindedAt: { sort: "asc", nulls: "first" } },
        take: 200,
        select: {
            id: true,
            title: true,
            startedAt: true,
            remindedAt: true,
            page: {
                select: { id: true, createdById: true, remindHours: true, autoIncidentLocale: true }
            },
            updates: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } }
        }
    });
    for (const incident of open) {
        const { page } = incident;
        const news = incident.updates[0]?.createdAt ?? incident.startedAt;
        if (now.getTime() - news.getTime() < page.remindHours * HOUR) continue;
        if (incident.remindedAt && incident.remindedAt >= news) continue;
        await prisma.statusIncident.update({
            where: { id: incident.id },
            data: { remindedAt: now }
        });
        const t = statusCatalogs.translator(statusLocale(page.autoIncidentLocale), "statusPages");
        await host.notificationsDispatch.notify({
            userId: page.createdById!,
            event: "status-pages.stale",
            title: t("auto.staleTitle", { title: incident.title }),
            body: t("auto.staleBody", { hours: page.remindHours.toString() }),
            href: `/status-pages/${page.id}/incidents`,
            dedupKey: `status.stale:${incident.id}:${news.getTime()}`
        });
    }
}
