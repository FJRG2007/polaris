/**
 * Polar's projects: folders of chats, each with instructions that are added to
 * the system context of every chat filed under it. Every query names the owner.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { POLAR_PROJECT_MOST, type PolarProjectRow } from "@/lib/polar/shared";
import { polarScope, type PolarOrg } from "@/lib/polar/shelf";

const SELECT = { id: true, name: true, instructions: true, repo: true } as const;

/** The new project, or null once the person already keeps the most allowed. */
export async function createPolarProject(
    ownerId: string,
    input: { name: string; instructions: string; repo?: string },
    org?: PolarOrg
): Promise<PolarProjectRow | null> {
    const scope = polarScope(org);
    if (!scope) return null;
    if ((await prisma.polarProject.count({ where: { ownerId } })) >= POLAR_PROJECT_MOST) {
        return null;
    }
    return prisma.polarProject.create({
        data: {
            ownerId,
            ...scope,
            name: input.name,
            instructions: input.instructions,
            repo: input.repo ?? ""
        },
        select: SELECT
    });
}

export async function updatePolarProject(
    ownerId: string,
    id: string,
    input: { name?: string; instructions?: string; repo?: string },
    org?: PolarOrg
): Promise<boolean> {
    const scope = polarScope(org);
    if (!scope) return false;
    const { count } = await prisma.polarProject.updateMany({
        where: { id, ownerId, ...scope },
        data: input
    });
    return count > 0;
}

/** Deletes the folder; its chats are kept and go back to Recents. */
export async function deletePolarProject(
    ownerId: string,
    id: string,
    org?: PolarOrg
): Promise<boolean> {
    const scope = polarScope(org);
    if (!scope) return false;
    const { count } = await prisma.polarProject.deleteMany({ where: { id, ownerId, ...scope } });
    return count > 0;
}
