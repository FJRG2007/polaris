/**
 * The password in front of a service: read for its card, saved, and put in force at
 * once on whichever edge answers for it. The guard asks for it (`@polaris/core`'s
 * `service-password.ts`); the password itself is hashed here and never read back.
 *
 * Server-only. Callers authorize the service first.
 */

import { prisma } from "@polaris/db";
import { guardSupportsFeature } from "./router";
import { syncAppRoutes } from "@/lib/deploy-service";
import { hashLinkPassword } from "@polaris/core/link-password";
import { parseAppEdgeConfig, type ServicePasswordInput, type ServicePasswordScope } from "@polaris/core";

export interface ServicePasswordView {
    /** What asks for it, or null when nothing does. */
    readonly scope: ServicePasswordScope | null;
    readonly open: readonly string[];
    /** False when this server's guard is too old to ask: until it is updated its
     *  visitors are asked to sign in to Polaris instead. Null when the service is
     *  served by another server. */
    readonly supported: boolean | null;
    /** The port it also answers on without going through the edge, or null. */
    readonly direct: boolean;
}

const SELECT = {
    edgeConfig: true,
    publishPort: true,
    target: { select: { kind: true } },
    domains: { where: { enabled: true, servedBy: "polaris" }, select: { id: true }, take: 1 }
} as const;

export async function readServicePassword(applicationId: string): Promise<ServicePasswordView> {
    const app = await prisma.application.findUniqueOrThrow({
        where: { id: applicationId },
        select: SELECT
    });
    const { password } = parseAppEdgeConfig(app.edgeConfig);
    const servedHere = app.target.kind === "local" || app.domains.length > 0;
    return {
        scope: password?.scope ?? null,
        open: password?.open ?? [],
        supported: servedHere ? await guardSupportsFeature("password") : null,
        direct: app.publishPort
    };
}

/** Save it, or take it off with null. Answers false when there is no password yet and
 *  none was given. */
export async function saveServicePassword(
    applicationId: string,
    input: ServicePasswordInput | null
): Promise<boolean> {
    // Hashed ahead of the read: it takes a moment, and the read and the write should
    // not have one between them.
    const fresh = input?.password ? await hashLinkPassword(input.password) : null;
    const app = await prisma.application.findUniqueOrThrow({
        where: { id: applicationId },
        select: { edgeConfig: true }
    });
    const config = parseAppEdgeConfig(app.edgeConfig);
    const hash = fresh ?? config.password?.hash;
    if (input && !hash) return false;
    const password = input && hash ? { hash, scope: input.scope, open: input.open } : null;
    await prisma.application.update({
        where: { id: applicationId },
        data: { edgeConfig: JSON.stringify({ ...config, password }) }
    });
    await syncAppRoutes();
    return true;
}
