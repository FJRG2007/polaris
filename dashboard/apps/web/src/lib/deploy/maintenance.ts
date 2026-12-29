/**
 * Taking a service off the air and bringing it back, and the words its visitors read
 * when it falls over by itself. What the guard does with both is `@polaris/core`'s
 * `maintenance.ts`; this reads and saves them and puts them in force.
 *
 * Server-only. Callers authorize the service first.
 */

import { prisma } from "@polaris/db";
import { guardSupportsFeature } from "./router";
import { syncAppRoutes } from "@/lib/deploy-service";
import { checkDomain } from "@/lib/domain-health-probe";
import {
    maintenanceActive,
    parseAppEdgeConfig,
    type ServiceMaintenance,
    type ServicePage
} from "@polaris/core";

export interface MaintenanceView {
    readonly maintenance: ServiceMaintenance;
    readonly downPage: ServicePage;
    /** False when this server's guard is too old to show either; null when the
     *  service is served by another server, which is asked by looking instead. */
    readonly supported: boolean | null;
    /** Whether its addresses are answered from here, where its own words can be shown. */
    readonly servedHere: boolean;
    readonly hasDomains: boolean;
}

const SELECT = {
    id: true,
    edgeConfig: true,
    target: { select: { kind: true } },
    domains: {
        where: { enabled: true, kind: { not: "release" } },
        select: { hostname: true, certResolver: true, pathPrefix: true, servedBy: true },
        orderBy: { createdAt: "asc" }
    }
} as const;

export async function readMaintenance(applicationId: string): Promise<MaintenanceView> {
    const app = await prisma.application.findUniqueOrThrow({
        where: { id: applicationId },
        select: SELECT
    });
    const config = parseAppEdgeConfig(app.edgeConfig);
    const servedHere =
        app.target.kind === "local" || app.domains.some((domain) => domain.servedBy === "polaris");
    return {
        maintenance: config.maintenance,
        downPage: config.downPage,
        supported: servedHere ? await guardSupportsFeature("maintenance") : null,
        servedHere,
        hasDomains: app.domains.length > 0
    };
}

async function save(
    applicationId: string,
    change: { maintenance?: ServiceMaintenance; downPage?: ServicePage }
): Promise<void> {
    const app = await prisma.application.findUniqueOrThrow({
        where: { id: applicationId },
        select: { edgeConfig: true }
    });
    await prisma.application.update({
        where: { id: applicationId },
        data: { edgeConfig: JSON.stringify({ ...parseAppEdgeConfig(app.edgeConfig), ...change }) }
    });
    await syncAppRoutes();
}

/** How long the edge is given to pick up its new routes before it is looked at. */
const SETTLE_MS = 1500;
const LOOKS = 3;

/**
 * Save it, and say whether a visitor really sees it: "on" and "off" are read off the
 * service's first address, and null is an address that could not tell - it has none,
 * it does not answer from here, or this server is one of those let through.
 */
export async function saveMaintenance(
    applicationId: string,
    maintenance: ServiceMaintenance
): Promise<{ seen: "on" | "off" | null }> {
    await save(applicationId, { maintenance });
    const active = maintenanceActive(maintenance, Date.now());
    const app = await prisma.application.findUniqueOrThrow({
        where: { id: applicationId },
        select: SELECT
    });
    const domain = app.domains.find((one) => !one.hostname.startsWith("*."));
    if (!domain) return { seen: null };
    for (let look = 0; look < LOOKS; look++) {
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
        const health = await checkDomain({
            hostname: domain.hostname,
            https: domain.certResolver !== "none",
            pathPrefix: domain.pathPrefix
        });
        if (health.maintenance) {
            if (active) return { seen: "on" };
        } else if (!active) {
            return { seen: "off" };
        } else if (health.code === null || maintenance.allow.length > 0) {
            return { seen: null };
        }
    }
    return { seen: active ? "off" : "on" };
}

export async function saveDownPage(applicationId: string, downPage: ServicePage): Promise<void> {
    await save(applicationId, { downPage });
}
