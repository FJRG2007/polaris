/**
 * Writes an imported page's components and incidents onto one of ours. What is
 * already there by name (or title and start) is left alone, and nobody is told:
 * it is history.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { PageImport } from "../model/page-import";

const named = (value: string) => value.toLowerCase();

export async function importPage(
    pageId: string,
    found: PageImport
): Promise<{ components: number; incidents: number }> {
    const [groups, components, incidents] = await Promise.all([
        prisma.statusComponentGroup.findMany({
            where: { pageId },
            select: { id: true, name: true }
        }),
        prisma.statusComponent.findMany({
            where: { pageId },
            select: { id: true, name: true, position: true }
        }),
        prisma.statusIncident.findMany({
            where: { pageId },
            select: { title: true, startedAt: true },
            orderBy: { startedAt: "desc" },
            take: 1000
        })
    ]);
    const groupIds = new Map(groups.map((row) => [named(row.name), row.id]));
    const componentIds = new Map(components.map((row) => [named(row.name), row.id]));
    let position = components.reduce((most, row) => Math.max(most, row.position), 0);
    let added = 0;
    for (const entry of found.components) {
        if (componentIds.has(named(entry.name))) continue;
        let groupId: string | null = null;
        if (entry.group) {
            groupId = groupIds.get(named(entry.group)) ?? null;
            if (!groupId) {
                const group = await prisma.statusComponentGroup.create({
                    data: { pageId, name: entry.group, position: groupIds.size + 1 },
                    select: { id: true }
                });
                groupId = group.id;
                groupIds.set(named(entry.group), groupId);
            }
        }
        position += 1;
        const created = await prisma.statusComponent.create({
            data: {
                pageId,
                name: entry.name,
                description: entry.description,
                groupId,
                position
            },
            select: { id: true }
        });
        componentIds.set(named(entry.name), created.id);
        added += 1;
    }
    const held = new Set(incidents.map((row) => `${row.title}\n${row.startedAt.getTime()}`));
    let posted = 0;
    for (const entry of found.incidents) {
        if (held.has(`${entry.title}\n${entry.startedAt.getTime()}`)) continue;
        await prisma.statusIncident.create({
            data: {
                pageId,
                title: entry.title,
                impact: entry.impact,
                state: entry.state,
                componentIds: entry.components.flatMap((name) => componentIds.get(named(name)) ?? []),
                startedAt: entry.startedAt,
                resolvedAt: entry.resolvedAt,
                updates: {
                    create: entry.updates.map((update) => ({
                        state: update.state,
                        body: update.body,
                        createdAt: update.at
                    }))
                }
            },
            select: { id: true }
        });
        posted += 1;
    }
    return { components: added, incidents: posted };
}
