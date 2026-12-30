/**
 * A page's incidents and daily uptime as a file, for a report or another tool.
 * Services are named as the page names them; what each check watches stays in.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { StatusRefusal } from "./outcome";
import { dayKey, dayStart, DAY_RETENTION_DAYS, uptimePercent } from "@polaris/core";

export type ExportFormat = "json" | "incidents" | "uptime";

/** The newest incidents a file carries. */
const INCIDENT_LIMIT = 2000;

export interface ExportedFile {
    readonly filename: string;
    readonly type: string;
    readonly content: string;
}

/**
 * One cell. A leading `=`, `+`, `-` or `@` is what a spreadsheet runs as a
 * formula, and these cells hold text somebody typed, so it is quoted away.
 */
export function csvCell(value: string): string {
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const csv = (rows: readonly (readonly string[])[]) =>
    `${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;

export async function exportPage(
    pageId: string,
    format: ExportFormat,
    now = new Date()
): Promise<ExportedFile> {
    const since = new Date(dayStart(now).getTime() - (DAY_RETENTION_DAYS - 1) * 86_400_000);
    const page = await prisma.statusPage.findUnique({
        where: { id: pageId },
        select: {
            slug: true,
            title: true,
            components: {
                orderBy: [{ position: "asc" }, { createdAt: "asc" }],
                select: {
                    id: true,
                    name: true,
                    monitors: {
                        select: {
                            check: {
                                select: {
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
                orderBy: { startedAt: "desc" },
                take: format === "uptime" ? 0 : INCIDENT_LIMIT,
                select: {
                    title: true,
                    state: true,
                    impact: true,
                    componentIds: true,
                    startedAt: true,
                    resolvedAt: true,
                    updates: {
                        orderBy: { createdAt: "asc" },
                        select: { state: true, body: true, createdAt: true }
                    }
                }
            }
        }
    });
    if (!page) throw new StatusRefusal("errors.pageGone");

    const names = new Map(page.components.map((component) => [component.id, component.name]));
    const services = page.components.map((component) => {
        const days = new Map<string, { total: number; up: number }>();
        for (const day of component.monitors.flatMap(({ check }) => check.days)) {
            const key = dayKey(day.day);
            const sum = days.get(key) ?? { total: 0, up: 0 };
            days.set(key, { total: sum.total + day.total, up: sum.up + day.up });
        }
        return {
            name: component.name,
            days: [...days.entries()]
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([day, sum]) => ({
                    day,
                    checks: sum.total,
                    up: sum.up,
                    uptime: uptimePercent([{ day, ...sum }])
                }))
        };
    });
    const incidents = page.incidents.map((incident) => ({
        title: incident.title,
        impact: incident.impact,
        state: incident.state,
        startedAt: incident.startedAt.toISOString(),
        resolvedAt: incident.resolvedAt?.toISOString() ?? null,
        services: incident.componentIds.flatMap((id) => names.get(id) ?? []),
        updates: incident.updates.map((update) => ({
            state: update.state,
            message: update.body,
            at: update.createdAt.toISOString()
        }))
    }));

    const stem = `${page.slug}-${dayKey(now)}`;
    if (format === "json") {
        return {
            filename: `${stem}.json`,
            type: "application/json",
            content: JSON.stringify(
                { page: page.title, exportedAt: now.toISOString(), services, incidents },
                null,
                2
            )
        };
    }
    const rows =
        format === "uptime"
            ? [
                  ["service", "day", "checks", "up", "uptime_percent"],
                  ...services.flatMap((service) =>
                      service.days.map((day) => [
                          service.name,
                          day.day,
                          String(day.checks),
                          String(day.up),
                          day.uptime === null ? "" : String(day.uptime)
                      ])
                  )
              ]
            : [
                  [
                      "title",
                      "impact",
                      "state",
                      "started_at",
                      "resolved_at",
                      "services",
                      "update_at",
                      "update_state",
                      "message"
                  ],
                  ...incidents.flatMap((incident) =>
                      incident.updates.map((update) => [
                          incident.title,
                          incident.impact,
                          incident.state,
                          incident.startedAt,
                          incident.resolvedAt ?? "",
                          incident.services.join("; "),
                          update.at,
                          update.state,
                          update.message
                      ])
                  )
              ];
    return {
        filename: `${stem}-${format}.csv`,
        type: "text/csv;charset=utf-8",
        content: csv(rows)
    };
}
