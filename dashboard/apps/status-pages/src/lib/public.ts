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
import { HISTORY_DAYS, dayKey, dayStart, uptimePercent, withSpans } from "@polaris/core";
import { componentState, dayBars, pageState, type ComponentState, type DayBar } from "../model/uptime";

/** How far back resolved incidents are listed. */
const INCIDENT_WINDOW_DAYS = 14;

export interface PublicComponent {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly state: ComponentState;
    readonly uptime: number | null;
    readonly bars: readonly DayBar[];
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
    readonly components: readonly string[];
}

export interface PublicStatusPage {
    readonly title: string;
    readonly description: string;
    readonly state: ComponentState;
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
            components: {
                orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                take: 100,
                select: {
                    id: true,
                    name: true,
                    description: true,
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
                // Ninety days of them: the bars name what happened each day.
                where: { OR: [{ resolvedAt: null }, { resolvedAt: { gte: since } }] },
                orderBy: { startedAt: "desc" },
                take: 100,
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
                        select: { state: true, body: true, createdAt: true }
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
                    endsAt: true
                }
            }
        }
    });
    if (!page) return null;

    const names = new Map(page.components.map((component) => [component.id, component.name]));
    const named = (ids: readonly string[]) =>
        ids.map((id) => names.get(id)).filter((name): name is string => Boolean(name));
    const activeWindows = page.maintenance.filter((window) => maintenanceActive(window, now));

    const components = page.components.map((component): PublicComponent => {
        const checks = component.monitors.map((link) => link.check);
        const rollups = checks.flatMap((check) =>
            check.days.map((day) => ({ day: dayKey(day.day), total: day.total, up: day.up }))
        );
        const inMaintenance = activeWindows.some((window) =>
            window.componentIds.includes(component.id)
        );
        return {
            id: component.id,
            name: component.name,
            description: component.description,
            state: componentState(
                checks.map((check) => check.lastStatus),
                inMaintenance
            ),
            uptime: uptimePercent(rollups),
            bars: withSpans(
                dayBars(rollups, now),
                page.incidents
                    .filter((incident) => incident.componentIds.includes(component.id))
                    .map((incident) => ({
                        title: incident.title,
                        status: incident.impact === "minor" ? "degraded" : "down",
                        from: incident.startedAt,
                        to: incident.resolvedAt
                    })),
                now
            )
        };
    });

    return {
        title: page.title,
        description: page.description,
        state: pageState(components.map((component) => component.state)),
        components,
        // Listed: what is open, and what began in the last two weeks.
        incidents: page.incidents
            .filter((incident) => !incident.resolvedAt || incident.startedAt >= incidentsSince)
            .slice(0, 20)
            .map((incident) => ({
            id: incident.id,
            title: incident.title,
            state: incident.state as IncidentState,
            impact: incident.impact as IncidentImpact,
            startedAt: incident.startedAt.toISOString(),
            resolvedAt: incident.resolvedAt?.toISOString() ?? null,
            components: named(incident.componentIds),
            updates: incident.updates.map((update) => ({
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
            components: named(window.componentIds)
        }))
    };
}

/** Whether any incident on the page is still open. */
export function hasOpenIncident(page: PublicStatusPage): boolean {
    return page.incidents.some((incident) => isOpen(incident.state));
}

/** How long one reading answers every visitor of the same page. */
const PUBLIC_TTL_MS = 15_000;
const PUBLIC_KEPT = 500;
const readings = new Map<string, { at: number; result: Promise<PublicStatusPage | null> }>();

/** The published page, read once per window however many visitors ask. */
export function cachedPublicStatusPage(slug: string): Promise<PublicStatusPage | null> {
    const now = Date.now();
    const kept = readings.get(slug);
    if (kept && now - kept.at < PUBLIC_TTL_MS) return kept.result;
    const result = publicStatusPage(slug);
    readings.delete(slug);
    readings.set(slug, { at: now, result });
    if (readings.size > PUBLIC_KEPT) readings.delete(readings.keys().next().value!);
    // A failed read is not kept: the next visitor asks again.
    result.catch(() => readings.delete(slug));
    return result;
}
