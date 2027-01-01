/**
 * Everything across a person's projects that needs somebody to look at it, for the
 * first screen of Deploy: what a project's own rail says of its services
 * (`attention.ts`), gathered from all of them, and the databases that stopped.
 *
 * It reads what the probes and the pipeline already wrote and asks no machine
 * anything. Access is settled for the projects that have something to show, so
 * reading a shelf where nothing is wrong costs the same however many it holds.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import * as access from "../deploy-project-access";
import { inBatches } from "@/lib/chat/bounded";
import { serviceAttention } from "./project-glance";
import { scopedProjectWhere } from "../deploy-service";
import { polarisProjectIds } from "./managed-projects";
import { crashingServices } from "@/lib/service-crashes/service";
import { attentionReasons, type AttentionReason } from "./attention";

/** How many are named. Past this the screen says how many more there are. */
export const ATTENTION_MOST = 50;

export interface AttentionItem {
    readonly id: string;
    readonly kind: "application" | "database";
    readonly name: string;
    readonly projectId: string;
    readonly project: string;
    readonly environmentId: string;
    readonly environment: string;
    /** The project opens on this one, so a link need not name it. */
    readonly isDefault: boolean;
    readonly reasons: readonly AttentionReason[];
}

export interface AttentionOverview {
    readonly items: readonly AttentionItem[];
    readonly total: number;
}

const PRESSING: readonly AttentionReason[] = ["crashing", "deployFailed", "domainDown", "cronFailing"];
const rank = (item: AttentionItem): number => PRESSING.indexOf(item.reasons[0] ?? "cronFailing");

export async function attentionOverview(userId: string, orgId: string | null): Promise<AttentionOverview> {
    const [scoped, hidden] = await Promise.all([scopedProjectWhere(userId, orgId), polarisProjectIds()]);
    const live = {
        binnedAt: null,
        environment: { project: hidden.size > 0 ? { AND: [scoped, { id: { notIn: [...hidden] } }] } : scoped }
    };
    const select = {
        id: true,
        name: true,
        environment: {
            select: { id: true, name: true, isDefault: true, project: { select: { id: true, name: true } } }
        }
    } as const;
    const [services, databases] = await Promise.all([
        prisma.application.findMany({ where: live, select }),
        prisma.managedDatabase.findMany({ where: live, select: { ...select, status: true } })
    ]);
    const [attention, crashing] = await Promise.all([
        serviceAttention(services.map((row) => row.id)),
        crashingServices(databases.map((row) => row.id))
    ]);
    const found = [
        ...services.map((row) => ({
            row,
            kind: "application" as const,
            reasons: attentionReasons(attention.get(row.id))
        })),
        ...databases.map((row) => ({
            row,
            kind: "database" as const,
            reasons: attentionReasons({
                crashing: crashing.has(row.id),
                deployFailed: row.status === "failed",
                domainDown: false,
                cronFailing: false
            })
        }))
    ].filter((entry) => entry.reasons.length > 0);

    // The shelf lists a project whole; an entry on it may open only some of its
    // environments, and those are the ones its problems may be named from.
    const projects = [...new Set(found.map(({ row }) => row.environment.project.id))];
    const reach = new Map(
        await inBatches(projects, 8, async (id) => [id, await access.projectAccess(id, userId)] as const)
    );
    const items = found
        .filter(({ row }) => {
            const held = reach.get(row.environment.project.id);
            return Boolean(
                held && access.accessCan(held, "project.read") && access.accessInEnvironment(held, row.environment.id)
            );
        })
        .map(
            ({ row, kind, reasons }): AttentionItem => ({
                id: row.id,
                kind,
                name: row.name,
                projectId: row.environment.project.id,
                project: row.environment.project.name,
                environmentId: row.environment.id,
                environment: row.environment.name,
                isDefault: row.environment.isDefault,
                reasons
            })
        )
        .sort(
            (a, b) =>
                rank(a) - rank(b) || a.project.localeCompare(b.project) || a.name.localeCompare(b.name)
        );
    return { items: items.slice(0, ATTENTION_MOST), total: items.length };
}
