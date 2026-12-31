/**
 * Deploy targets: the "where it runs" abstraction that unifies the local host
 * (brokered by polaris-hostd) and remote SSH `Host`s (EC2/VPS). A target carries
 * the per-server runtime engine (compose | swarm) and the shared proxy network
 * its deployed services join. The local target is a real row (so foreign keys
 * hold) seeded lazily per owner; remote targets are created when a Host is
 * adopted into Deploy.
 */

import { prisma } from "@polaris/db";
import { getHostConnection } from "./host-service";

/** What every owner's single local target is stored as. Never shown: see `targetLabel`. */
const LOCAL_TARGET_NAME = "Local";

export type DeployRuntime = "compose" | "swarm";

/** A target's name on a screen. The local row holds one word for every install, so
 *  it reads as the machine's name, which the caller has from `localServerName`. */
export function targetLabel(target: { kind: string; name: string }, machine: string): string {
    return target.kind === "local" ? machine : target.name;
}

/**
 * The owner's local target, created on first use. Local runs default to compose
 * because the hostd broker drives a single-node engine; swarm is opt-in per
 * target and only meaningful once a node has joined a swarm.
 */
export async function getOrCreateLocalTarget(ownerId: string) {
    const existing = await prisma.deployTarget.findFirst({
        where: { ownerId, kind: "local" }
    });
    if (existing) return existing;
    return prisma.deployTarget.create({
        data: { ownerId, name: LOCAL_TARGET_NAME, kind: "local", runtime: "compose" }
    });
}

/** Adopt an existing SSH `Host` as a deploy target. Compose, as on this machine: nothing
 *  here makes a server a swarm, and one that is not takes no stack. Idempotent by
 *  (owner, host). */
export async function getOrCreateHostTarget(
    hostId: string,
    ownerId: string,
    name: string,
    runtime: DeployRuntime = "compose"
) {
    const existing = await prisma.deployTarget.findFirst({
        where: { ownerId, kind: "host", hostId }
    });
    if (existing) return existing;
    return prisma.deployTarget.create({
        data: { ownerId, name, kind: "host", hostId, runtime }
    });
}

/** The owner's first server - what a form that picks one starts on - or null. */
export async function firstDeployTarget(ownerId: string) {
    return prisma.deployTarget.findFirst({
        where: { ownerId },
        select: { id: true, name: true, kind: true },
        orderBy: { createdAt: "asc" }
    });
}

export async function listDeployTargets(ownerId: string) {
    return prisma.deployTarget.findMany({
        where: { ownerId },
        orderBy: { createdAt: "asc" }
    });
}

/** Resolve a target to a runnable location: the local broker, or a decrypted SSH
 *  connection for a remote Host (reusing the pinned-key trust from host-service). */
export async function resolveTarget(targetId: string, ownerId: string) {
    const target = await prisma.deployTarget.findFirst({ where: { id: targetId, ownerId } });
    if (!target) throw new Error("Deploy target not found");
    if (target.kind === "local" || !target.hostId) {
        return { target, kind: "local" as const };
    }
    const connection = await getHostConnection(target.hostId, ownerId);
    return { target, kind: "host" as const, connection };
}
