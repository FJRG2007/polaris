/**
 * A status page as anybody with its address sees it.
 *
 * Only what the page is for leaves here: names, states, bars, incidents and
 * maintenance. A check's target, port, error and the page's author never do -
 * a target is often an address inside the operator's network. An unpublished
 * page is not found, whoever asks.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import {
    isOpen,
    maintenanceActive,
    type IncidentImpact,
    type IncidentState
} from "../model/incidents";
import { HISTORY_DAYS, dayKey, dayStart, uptimePercent } from "@polaris/core";
import {
    componentState,
    dayBars,
    pageState,
    type ComponentState,
    type DayBar
} from "../model/uptime";
import type { GroupCollapse } from "../model/components";

/** How far back resolved incidents are listed. */
const INCIDENT_WINDOW_DAYS = 14;

export interface PublicComponent {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly state: ComponentState;
    readonly uptime: number | null;
    readonly bars: readonly DayBar[];
    readonly groupId: string | null;
    readonly link: string;
    readonly tags: readonly string[];
}

export interface PublicGroup {
    readonly id: string;
    readonly name: string;
    readonly collapse: GroupCollapse;
}

export interface PublicIncident {
    readonly id: string;
    readonly title: string;
    readonly state: IncidentState;
    readonly impact: IncidentImpact;
    readonly startedAt: string;
    readonly resolvedAt: string | null;
    readonly components: readonly string[];
    readonly updates: readonly {
        readonly id: string;
        readonly state: IncidentState;
        readonly body: string;
        readonly at: string;
    }[];
}

export interface PublicMaintenance {
    readonly id: string;
    readonly title: string;
    readonly body: string;
    readonly startsAt: string;
    readonly endsAt: string;
    readonly active: boolean;
    readonly createdAt: string;
    readonly components: readonly string[];
}

export interface PublicStatusPage {
    readonly title: string;
    readonly description: string;
    readonly state: ComponentState;
    /** Whether visitors may sign up. */
    readonly subscribers: boolean;
    readonly historyDays: number;
    readonly groups: readonly PublicGroup[];
    readonly components: readonly PublicComponent[];
    readonly incidents: readonly PublicIncident[];
    readonly maintenance: readonly PublicMaintenance[];
}

/** Reads one page for the public; null when there is none to show. */
export async function publicStatusPage(
    slug: string,
    now = new Date(),
    options: { readonly includeUnpublished?: boolean } = {}
): Promise<PublicStatusPage | null> {
    const since = new Date(dayStart(now).getTime() - (HISTORY_DAYS - 1) * 86_400_000);
    const incidentsSince = new Date(now.getTime() - INCIDENT_WINDOW_DAYS * 86_400_000);
    const page = await prisma.statusPage.findFirst({
        where: options.includeUnpublished ? { slug } : { slug, published: true },
        select: {
            title: true,
            description: true,
            subscribersEnabled: true,
            historyDays: true,
            groups: {
                orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                take: 50,
                select: { id: true, name: true, collapse: true }
            },
            components: {
                where: { hidden: false },
                orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                take: 100,
                select: {
                    id: true,
                    name: true,
                    description: true,
                    groupId: true,
                    statusOverride: true,
                    link: true,
                    tags: true,
                    monitors: {
                        // A paused monitor says nothing about the service.
                        where: { check: { enabled: true } },
                        select: {
                            check: {
                                select: {
                                    lastStatus: true,
                                    days: {
                                        where: { day: { gte: since } },
                                        select: { day: true, total: true, up: true }
                                    }
                                }
                            }
                        }
                    }
                }
            },
            incidents: {
                where: { OR: [{ resolvedAt: null }, { startedAt: { gte: incidentsSince } }] },
                orderBy: { startedAt: "desc" },
                take: 20,
                select: {
                    id: true,
                    title: true,
                    state: true,
                    impact: true,
                    componentIds: true,
                    startedAt: true,
                    resolvedAt: true,
                    updates: {
                        orderBy: { createdAt: "desc" },
                        take: 20,
                        select: { id: true, state: true, body: true, createdAt: true }
                    }
                }
            },
            maintenance: {
                where: { endsAt: { gte: now } },
                orderBy: { startsAt: "asc" },
                take: 10,
                select: {
                    id: true,
                    title: true,
                    body: true,
                    componentIds: true,
                    startsAt: true,
                    endsAt: true,
                    createdAt: true
                }
            }
        }
    });
    if (!page) return null;

    // The query holds the longest window; the page may draw a shorter one.
    const historyDays = page.historyDays;
    const firstDay = dayKey(new Date(dayStart(now).getTime() - (historyDays - 1) * 86_400_000));
    const names = new Map(page.components.map((component) => [component.id, component.name]));
    const named = (ids: readonly string[]) =>
        ids.map((id) => names.get(id)).filter((name): name is string => Boolean(name));
    const activeWindows = page.maintenance.filter((window) => maintenanceActive(window, now));

    const components = page.components.map((component): PublicComponent => {
        const checks = component.monitors.map((link) => link.check);
        const rollups = checks
            .flatMap((check) =>
                check.days.map((day) => ({ day: dayKey(day.day), total: day.total, up: day.up }))
            )
            .filter((day) => day.day >= firstDay);
        const inMaintenance = activeWindows.some((window) =>
            window.componentIds.includes(component.id)
        );
        return {
            id: component.id,
            name: component.name,
            description: component.description,
            state: componentState(
                checks.map((check) => check.lastStatus),
                inMaintenance,
                component.statusOverride
            ),
            uptime: uptimePercent(rollups),
            bars: dayBars(rollups, now, historyDays),
            groupId: component.groupId,
            link: component.link,
            tags: component.tags ?? []
        };
    });

    return {
        title: page.title,
        description: page.description,
        state: pageState(components.map((component) => component.state)),
        subscribers: page.subscribersEnabled,
        historyDays,
        // A group with nothing to show is not drawn.
        groups: page.groups
            .filter((group) => components.some((component) => component.groupId === group.id))
            .map((group) => ({
                id: group.id,
                name: group.name,
                collapse: group.collapse as GroupCollapse
            })),
        components,
        incidents: page.incidents.map((incident) => ({
            id: incident.id,
            title: incident.title,
            state: incident.state as IncidentState,
            impact: incident.impact as IncidentImpact,
            startedAt: incident.startedAt.toISOString(),
            resolvedAt: incident.resolvedAt?.toISOString() ?? null,
            components: named(incident.componentIds),
            updates: incident.updates.map((update) => ({
                id: update.id,
                state: update.state as IncidentState,
                body: update.body,
                at: update.createdAt.toISOString()
            }))
        })),
        maintenance: page.maintenance.map((window) => ({
            id: window.id,
            title: window.title,
            body: window.body,
            startsAt: window.startsAt.toISOString(),
            endsAt: window.endsAt.toISOString(),
            active: maintenanceActive(window, now),
            createdAt: window.createdAt.toISOString(),
            components: named(window.componentIds)
        }))
    };
}

/** Whether any incident on the page is still open. */
export function hasOpenIncident(page: PublicStatusPage): boolean {
    return page.incidents.some((incident) => isOpen(incident.state));
}
