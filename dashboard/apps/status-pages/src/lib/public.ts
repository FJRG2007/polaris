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

import { prisma, type Prisma } from "@polaris/db";
import {
    isOpen,
    maintenanceActive,
    readImpacts,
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

const INCIDENT_SELECT = {
    id: true,
    title: true,
    state: true,
    impact: true,
    componentIds: true,
    componentImpacts: true,
    postmortem: true,
    startedAt: true,
    resolvedAt: true,
    updates: {
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, state: true, body: true, createdAt: true }
    }
} as const;

export interface PublicComponent {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly state: ComponentState;
    readonly uptime: number | null;
    /** Today's average answer time. */
    readonly latencyMs: number | null;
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
    readonly postmortem: string;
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
    readonly updates: readonly { readonly body: string; readonly at: string }[];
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
                                        select: { day: true, total: true, up: true, latencySum: true }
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
                select: INCIDENT_SELECT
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
                    createdAt: true,
                    updates: {
                        orderBy: { createdAt: "desc" },
                        take: 20,
                        select: { body: true, createdAt: true }
                    }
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

    // What open incidents say about each component.
    const impacted = new Map<string, ComponentState[]>();
    for (const incident of page.incidents) {
        if (incident.resolvedAt) continue;
        for (const [id, impact] of Object.entries(readImpacts(incident.componentImpacts))) {
            impacted.set(id, [...(impacted.get(id) ?? []), impact]);
        }
    }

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
        const today = checks.flatMap((check) =>
            check.days.filter((day) => dayKey(day.day) === dayKey(now))
        );
        const answered = today.reduce((sum, day) => sum + day.up, 0);
        return {
            latencyMs: answered
                ? today.reduce((sum, day) => sum + (day.latencySum ?? 0), 0) / answered
                : null,
            id: component.id,
            name: component.name,
            description: component.description,
            state: pageState([
                componentState(
                    checks.map((check) => check.lastStatus),
                    inMaintenance,
                    component.statusOverride
                ),
                ...(impacted.get(component.id) ?? [])
            ]),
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
        incidents: page.incidents.map((incident) => publicIncident(incident, named)),
        maintenance: page.maintenance.map((window) => ({
            id: window.id,
            title: window.title,
            body: window.body,
            startsAt: window.startsAt.toISOString(),
            endsAt: window.endsAt.toISOString(),
            active: maintenanceActive(window, now),
            createdAt: window.createdAt.toISOString(),
            components: named(window.componentIds),
            updates: (window.updates ?? []).map((update) => ({
                body: update.body,
                at: update.createdAt.toISOString()
            }))
        }))
    };
}

type IncidentRow = Prisma.StatusIncidentGetPayload<{ select: typeof INCIDENT_SELECT }>;

/** One incident as visitors see it: who runs it stays inside. */
function publicIncident(
    incident: IncidentRow,
    named: (ids: readonly string[]) => string[]
): PublicIncident {
    return {
        id: incident.id,
        title: incident.title,
        state: incident.state as IncidentState,
        impact: incident.impact as IncidentImpact,
        startedAt: incident.startedAt.toISOString(),
        resolvedAt: incident.resolvedAt?.toISOString() ?? null,
        components: named(incident.componentIds),
        postmortem: incident.postmortem ?? "",
        updates: incident.updates.map((update) => ({
            id: update.id,
            state: update.state as IncidentState,
            body: update.body,
            at: update.createdAt.toISOString()
        }))
    };
}

export interface PublicHistory {
    readonly title: string;
    readonly incidents: readonly PublicIncident[];
    /** Pass back as `before` for older ones; null when there are none. */
    readonly older: string | null;
}

const HISTORY_PAGE = 20;

/**
 * A published page's incidents, newest first: all of them a page at a time, or
 * the one named by `only`. Null when there is nothing to show.
 */
export async function publicIncidents(
    slug: string,
    options: { readonly before?: string | null; readonly only?: string } = {}
): Promise<PublicHistory | null> {
    const page = await prisma.statusPage.findFirst({
        where: { slug, published: true },
        select: {
            id: true,
            title: true,
            components: { where: { hidden: false }, select: { id: true, name: true } }
        }
    });
    if (!page) return null;
    const rows = await prisma.statusIncident.findMany({
        where: { pageId: page.id, ...(options.only ? { id: options.only } : {}) },
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        take: HISTORY_PAGE + 1,
        ...(options.before ? { cursor: { id: options.before }, skip: 1 } : {}),
        select: INCIDENT_SELECT
    });
    if (options.only && rows.length === 0) return null;
    const names = new Map(page.components.map((component) => [component.id, component.name]));
    const named = (ids: readonly string[]) =>
        ids.map((id) => names.get(id)).filter((name): name is string => Boolean(name));
    const shown = rows.slice(0, HISTORY_PAGE);
    return {
        title: page.title,
        incidents: shown.map((incident) => publicIncident(incident, named)),
        older: rows.length > HISTORY_PAGE ? shown[shown.length - 1]!.id : null
    };
}

/** Whether any incident on the page is still open. */
export function hasOpenIncident(page: PublicStatusPage): boolean {
    return page.incidents.some((incident) => isOpen(incident.state));
}
