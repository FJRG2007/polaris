/**
 * The password in front of a service: read for its card, saved, and put in force at
 * once on whichever edge answers for it. The guard asks for it (`@polaris/core`'s
 * `service-password.ts`); the password itself is hashed here and never read back.
 *
 * Server-only. Callers authorize the service first.
 */

import { prisma } from "@polaris/db";
import { resolveWaf } from "@/lib/waf-service";
import { guardSupportsFeature } from "./router";
import { syncAppRoutes } from "@/lib/deploy-service";
import { hashLinkPassword } from "@polaris/core/link-password";
import { issuePasswordLink } from "@polaris/core/waf";
import {
    guardPassword,
    parseAppEdgeConfig,
    PASSWORD_LINK_PARAM,
    type ServicePasswordInput,
    type ServicePasswordScope
} from "@polaris/core";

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
    /** Every address that asks for it, a release's own ones last. */
    readonly addresses: readonly { readonly id: string; readonly address: string }[];
    /** The one asked while nobody can sign in to Polaris: whether there is one. Null on a
     *  service that asks nobody to sign in. */
    readonly reserve: boolean | null;
}

/** Addresses one card offers a link to: the ones people use, and the latest previews. */
const ADDRESSES = 100;

/** The addresses of a service its password covers. */
async function coveredAddresses(applicationId: string, id?: string) {
    const app = await prisma.application.findUniqueOrThrow({
        where: { id: applicationId },
        select: {
            edgeConfig: true,
            environment: { select: { pullRequest: true } },
            domains: {
                where: { enabled: true, ...(id ? { id } : {}) },
                orderBy: [
                    { deploymentId: { sort: "asc", nulls: "first" } },
                    { createdAt: "desc" }
                ],
                take: ADDRESSES,
                select: { id: true, hostname: true, pathPrefix: true, deploymentId: true }
            }
        }
    });
    const { password } = parseAppEdgeConfig(app.edgeConfig);
    return app.domains.flatMap((domain) => {
        const preview = domain.deploymentId !== null || app.environment.pullRequest !== null;
        const asked = guardPassword(password ?? null, preview);
        const address = `${domain.hostname}${domain.pathPrefix ?? ""}`;
        return asked ? [{ id: domain.id, host: domain.hostname, address, hash: asked.hash }] : [];
    });
}

/** A link that opens one address without the password, until `until` (epoch ms). Null when
 *  that address asks for none. Changing the password ends every link given out. */
export async function servicePasswordLink(
    applicationId: string,
    addressId: string,
    until: number
): Promise<string | null> {
    const [found] = await coveredAddresses(applicationId, addressId);
    if (!found) return null;
    const url = new URL(`https://${found.address}`);
    url.searchParams.set(
        PASSWORD_LINK_PARAM,
        issuePasswordLink({ hash: found.hash, host: found.host, until: Math.floor(until / 1000) })
    );
    return url.toString();
}

const SELECT = {
    edgeConfig: true,
    publishPort: true,
    target: { select: { kind: true } },
    domains: { where: { enabled: true }, select: { servedBy: true, privateAccess: true } }
} as const;

export async function readServicePassword(applicationId: string): Promise<ServicePasswordView> {
    const app = await prisma.application.findUniqueOrThrow({
        where: { id: applicationId },
        select: SELECT
    });
    const { password, reserve } = parseAppEdgeConfig(app.edgeConfig);
    const servedHere =
        app.target.kind === "local" || app.domains.some((domain) => domain.servedBy === "polaris");
    const signsIn =
        app.domains.some((domain) => domain.privateAccess !== null) ||
        (await resolveWaf(applicationId)).requireLogin;
    return {
        scope: password?.scope ?? null,
        open: password?.open ?? [],
        supported: servedHere ? await guardSupportsFeature("password") : null,
        direct: app.publishPort,
        addresses: (await coveredAddresses(applicationId)).map(({ id, address }) => ({
            id,
            address
        })),
        reserve: signsIn ? reserve !== null : null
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

/** Save the one asked while nobody can sign in to Polaris, or take it off with null. */
export async function saveServiceReserve(
    applicationId: string,
    password: string | null
): Promise<void> {
    const hash = password === null ? null : await hashLinkPassword(password);
    const app = await prisma.application.findUniqueOrThrow({
        where: { id: applicationId },
        select: { edgeConfig: true }
    });
    const config = parseAppEdgeConfig(app.edgeConfig);
    await prisma.application.update({
        where: { id: applicationId },
        data: { edgeConfig: JSON.stringify({ ...config, reserve: hash ? { hash } : null }) }
    });
    await syncAppRoutes();
}
