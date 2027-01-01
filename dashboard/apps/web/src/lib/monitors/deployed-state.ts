/**
 * Whether the service behind an address deployed here is running, apart from
 * whether that address answers. Read from what Deploy already knows; nothing is
 * probed.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { serviceRunStates } from "@/lib/deploy/run-states";
import type { ServiceRunState } from "@/lib/deploy/run-state";
import { getApplicationDeployStatuses } from "@/lib/deploy-service";

/** Addresses asked about at once. */
const MOST = 200;

export interface DeployedState {
    readonly service: string;
    readonly state: ServiceRunState;
    /** An address only this network resolves. */
    readonly local: boolean;
}

export async function byHostnames(
    hostnames: readonly string[]
): Promise<Record<string, DeployedState>> {
    const asked = [...new Set(hostnames)].slice(0, MOST);
    if (asked.length === 0) return {};
    const domains = await prisma.domain.findMany({
        where: { hostname: { in: asked }, enabled: true, NOT: { kind: "release" } },
        select: {
            hostname: true,
            kind: true,
            application: {
                select: {
                    id: true,
                    name: true,
                    desiredState: true,
                    asleepSince: true,
                    currentDeploymentId: true
                }
            }
        }
    });
    const apps = [
        ...new Map(domains.map((domain) => [domain.application.id, domain.application])).values()
    ];
    const states = await serviceRunStates(apps, await getApplicationDeployStatuses(apps));
    return Object.fromEntries(
        domains.map((domain) => [
            domain.hostname,
            {
                service: domain.application.name,
                state: states[domain.application.id] ?? "never",
                local: domain.kind === "lan"
            }
        ])
    );
}
