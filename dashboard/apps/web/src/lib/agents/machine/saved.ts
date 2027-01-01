/**
 * Saved machines: a session's machine kept under a name, to start another
 * session from or to put this one back to. What is saved is the machine's own
 * files; the checkout and the agent's home are mounted, so neither goes in,
 * and the variables it was started with are blanked where it is saved.
 */

import { prisma } from "@polaris/db";
import { machineTarget } from "./pause";
import { randomBytes } from "node:crypto";
import { savedPerPerson } from "./settings";
import { machineDb, type SavedMachineRow } from "./db";
import { machineSupported, removeSavedImage, saveEngine, savedImage } from "./engine";

export const SAVED_NAME_MAX = 60;
const LIST_MOST = 50;
/** A save that has not finished by then never will. */
const SAVING_MOST_MS = 60 * 60_000;

export interface SavedMachineView {
    readonly id: string;
    readonly name: string;
    readonly ready: boolean;
    readonly sizeBytes: number | null;
    readonly createdAt: string;
    /** Whether this session can be put back to it: saved on its own server. */
    readonly sameServer: boolean;
}

export type SaveRefusal = "unsupported" | "gone" | "full" | "duplicate";

export async function listSaved(userId: string, hostId: string | null): Promise<SavedMachineView[]> {
    const rows = await machineDb().agentSavedMachine.findMany({
        where: { ownerId: userId, copy: false, state: { not: "deleting" } },
        orderBy: { createdAt: "desc" },
        take: LIST_MOST
    });
    return rows.map((row) => ({
        id: row.id,
        name: row.name,
        ready: row.state === "ready",
        sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
        createdAt: row.createdAt.toISOString(),
        sameServer: row.hostId === hostId
    }));
}

/**
 * Write a machine down and return the work that saves it, which takes as long
 * as the machine is big: a screen runs it after its answer, a copy awaits it.
 */
export async function prepareSave(
    userId: string,
    sessionId: string,
    name: string,
    copy = false
): Promise<{ refusal: SaveRefusal } | { id: string; run: () => Promise<boolean> }> {
    const target = await machineTarget(sessionId);
    if (!target) return { refusal: "gone" };
    const { hostId, name: container } = target;
    if (!(await machineSupported(hostId))) return { refusal: "unsupported" };
    const table = machineDb().agentSavedMachine;
    if (!copy) {
        const mine = await table.findMany({
            where: { ownerId: userId, copy: false, state: { not: "deleting" } },
            take: LIST_MOST + 1
        });
        const wanted = name.toLocaleLowerCase();
        if (mine.some((row) => row.name.toLocaleLowerCase() === wanted)) return { refusal: "duplicate" };
        if (mine.length >= (await savedPerPerson())) return { refusal: "full" };
    }
    const tag = randomBytes(16).toString("hex");
    const row = await table.create({
        data: { ownerId: userId, name, hostId, image: savedImage(tag), sessionId, state: "saving", copy }
    });
    return {
        id: row.id,
        run: async () => {
            try {
                // A paused machine saves as it is, without being resumed.
                const bytes = await saveEngine(hostId, container, tag);
                await table.updateMany({
                    where: { id: row.id, state: "saving" },
                    data: { state: "ready", sizeBytes: BigInt(Math.max(0, Math.round(bytes))) }
                });
                return true;
            } catch (error) {
                console.error(`[agent-machine] ${sessionId}: could not be saved:`, error);
                await table.deleteMany({ where: { id: row.id } });
                return false;
            }
        }
    };
}

/** Forget one of this person's saved machines; false when it is not theirs. */
export async function deleteSaved(userId: string, id: string): Promise<boolean> {
    const table = machineDb().agentSavedMachine;
    const { count } = await table.updateMany({
        where: { id, ownerId: userId, copy: false, state: "ready" },
        data: { state: "deleting" }
    });
    if (count === 0) return false;
    const row = await table.findUnique({ where: { id } });
    if (row) await removeOne(row);
    return true;
}

/** The engine refuses one a machine still runs on; the sweep asks again. */
async function removeOne(row: SavedMachineRow): Promise<void> {
    try {
        await removeSavedImage(row.hostId, row.image.slice(row.image.lastIndexOf(":") + 1));
        await machineDb().agentSavedMachine.deleteMany({ where: { id: row.id } });
    } catch (error) {
        console.error(`[agent-machine] saved machine ${row.id} is still in use or unreachable:`, error);
    }
}

/** Whether any session started from a copy is still going. */
async function copyInUse(id: string): Promise<boolean> {
    const built = await machineDb().agentMachine.findMany({
        where: { startedFromId: id },
        select: { sessionId: true },
        take: LIST_MOST
    });
    if (built.length === 0) return false;
    const live = await prisma.agentSession.count({
        where: {
            id: { in: built.map((entry) => entry.sessionId) },
            state: { in: ["queued", "starting", "working", "waiting", "idle"] }
        }
    });
    return live > 0;
}

/** Remove what was deleted, never finished, or was only a step to copies. */
export async function sweepSavedMachines(now = new Date()): Promise<void> {
    const table = machineDb().agentSavedMachine;
    if (!table) return;
    const old = new Date(now.getTime() - SAVING_MOST_MS);
    // An account that is gone leaves images nobody can see or delete.
    await prisma.$executeRaw`UPDATE "AgentSavedMachine" SET "state" = 'deleting'
        WHERE "state" = 'ready' AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = "AgentSavedMachine"."ownerId")`;
    const rows = await table.findMany({
        where: {
            OR: [
                { state: "deleting" },
                { state: "saving", createdAt: { lt: old } },
                { copy: true, createdAt: { lt: old } }
            ]
        },
        orderBy: { createdAt: "asc" },
        take: LIST_MOST
    });
    for (const row of rows) {
        if (row.copy && row.state === "ready" && (await copyInUse(row.id))) continue;
        await removeOne(row);
    }
}
