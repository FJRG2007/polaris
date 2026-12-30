/**
 * What a database, container or group monitor can point at. The person's own
 * databases and apps, and the monitors they may read.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { readableWhere, type MonitorAccess } from "./access";

const MOST = 200;

export interface Resource {
    readonly id: string;
    readonly name: string;
}

export async function monitorResources(
    access: MonitorAccess,
    kind: "database" | "container" | "group" | "location"
): Promise<Resource[]> {
    if (!access.manager) return [];
    const mine = { environment: { project: { ownerId: access.userId } } };
    const select = { id: true, name: true } as const;
    const page = { orderBy: { name: "asc" }, take: MOST, select } as const;
    if (kind === "location") {
        return prisma.host.findMany({ where: { ownerId: access.userId }, ...page });
    }
    if (kind === "database") return prisma.managedDatabase.findMany({ where: mine, ...page });
    if (kind === "container") return prisma.application.findMany({ where: mine, ...page });
    const monitors = await prisma.statusCheck.findMany({
        where: { AND: [readableWhere(access), { kind: { not: "group" } }] },
        orderBy: { name: "asc" },
        take: MOST,
        select: { id: true, name: true, target: true }
    });
    return monitors.map((row) => ({ id: row.id, name: row.name || row.target }));
}
