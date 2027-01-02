/**
 * A Code session's machine, as the `/api/polar/code/machine` route asks for it.
 *
 * Reading needs `agents.read` and changing anything `agents.manage`, and every
 * one of them only reaches a session the caller started: not one they can see
 * because the repository is theirs.
 *
 * Server-only.
 */

import { machineConsole } from "@/lib/agents/machine/console";
import { noteStartedFrom, startingFrom } from "@/lib/agents/machine/saved-image";
import { forkSessionAction } from "@/components/agents/sessions/actions";
import { rebuildSessionMachine } from "@/lib/agents/session-runtime";
import { addSessionMessage } from "@/lib/agents/session-service";
import { polarCodeStartLike } from "@/lib/polar/code";
import * as saved from "@/lib/agents/machine/saved";
import * as share from "@/lib/agents/machine/share";
import * as caches from "@/lib/agents/machine/caches";
import * as processes from "@/lib/agents/machine/processes";
import { afterResponse } from "@/lib/after-response";
import { pausedSessionIds } from "@/lib/agents/machine/db";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { machineDb } from "@/lib/agents/machine/db";
import { getTranslations } from "@/lib/i18n/request";
import { sizeSchema } from "@/lib/agents/machine/size";
import { sessionShape } from "@/lib/agents/machine/shape";
import { userHasManage, type SessionUser } from "@/lib/session";
import { machineView, type MachineAnswer } from "@/lib/agents/machine/view";
import { machineSupported, resizeEngine } from "@/lib/agents/machine/engine";
import { machineTarget, pauseMachine, wakeMachine } from "@/lib/agents/machine/pause";

export const machineQuerySchema = z.union([
    z.object({
        sessionId: z.string().uuid(),
        /** Only whether it is paused, for the line above the workspace. */
        only: z.enum(["paused", "saved", "console", "processes", "caches"]).optional()
    }),
    // The saved machines alone, for a task that has no session yet.
    z.object({ sessionId: z.undefined().optional(), only: z.literal("saved") })
]);

const id = z.string().uuid();

export const machineActionSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("pause"), sessionId: id }),
    z.object({ action: z.literal("resume"), sessionId: id }),
    z.object({ action: z.literal("resize"), sessionId: id, size: sizeSchema }),
    z.object({
        action: z.literal("save"),
        sessionId: id,
        name: z.string().trim().min(1).max(saved.SAVED_NAME_MAX)
    }),
    z.object({ action: z.literal("restore"), sessionId: id, savedId: id }),
    z.object({ action: z.literal("forget"), sessionId: id, savedId: id }),
    z.object({ action: z.literal("start"), sessionId: id, savedId: id }),
    z.object({ action: z.literal("copy"), sessionId: id, count: z.number().int().min(1).max(5) }),
    z.object({
        action: z.literal("share"),
        sessionId: id,
        port: z.number().int().min(1).max(65535),
        hours: z.union([z.literal(1), z.literal(24), z.literal(168), z.literal(0)]),
        // Empty is no password.
        password: z
            .string()
            .max(share.SHARE_PASSWORD_MAX)
            .refine((value) => value === "" || value.length >= share.SHARE_PASSWORD_MIN)
    }),
    z.object({ action: z.literal("unshare"), sessionId: id, shareId: id }),
    z.object({ action: z.literal("clearCaches"), sessionId: id }),
    z.object({
        action: z.literal("stopProcess"),
        sessionId: id,
        // Never the machine's first process, which is the machine.
        pid: z.number().int().min(2).max(4_194_304),
        started: z.string().regex(/^\d{1,20}$/)
    })
]);

export type MachineAction = z.infer<typeof machineActionSchema>;

async function allowed(user: SessionUser, level: "read" | "manage", sessionId: string): Promise<boolean> {
    if (!(await userHasManage(user, level === "manage" ? "agents.manage" : "agents.read"))) return false;
    const owned = await prisma.agentSession.findFirst({
        where: { id: sessionId, startedById: user.id },
        select: { id: true }
    });
    return owned !== null;
}

export async function codeMachineRead(
    user: SessionUser,
    raw: unknown
): Promise<MachineAnswer | processes.MachineProcesses | caches.MachineCaches | { paused: boolean } | { saved: saved.SavedMachineView[] } | { console: string } | { error: string }> {
    const t = await getTranslations("polar");
    const parsed = machineQuerySchema.safeParse(raw);
    if (!parsed.success) return { error: t("machine.errors.invalid") };
    if (parsed.data.sessionId === undefined) {
        if (!(await userHasManage(user, "agents.read"))) return { error: t("machine.errors.notYours") };
        return { saved: await saved.listSaved(user.id, null) };
    }
    if (!(await allowed(user, "read", parsed.data.sessionId))) return { error: t("machine.errors.notYours") };
    try {
        if (parsed.data.only === "paused")
            return { paused: (await pausedSessionIds([parsed.data.sessionId])).size > 0 };
        if (parsed.data.only === "console") return { console: await machineConsole(parsed.data.sessionId) };
        if (parsed.data.only === "processes")
            return (
                (await processes.listProcesses(parsed.data.sessionId)) ?? {
                    error: t("machine.errors.gone")
                }
            );
        if (parsed.data.only === "caches")
            return (
                (await caches.machineCaches(parsed.data.sessionId)) ?? {
                    error: t("machine.errors.gone")
                }
            );
        if (parsed.data.only === "saved") {
            const target = await machineTarget(parsed.data.sessionId);
            return { saved: await saved.listSaved(user.id, target?.hostId ?? null) };
        }
        return await machineView(parsed.data.sessionId);
    } catch (error) {
        console.error(`[agent-machine] ${parsed.data.sessionId}: could not be read:`, error);
        return { error: t("machine.errors.unreadable") };
    }
}

export async function codeMachineAction(
    user: SessionUser,
    raw: unknown
): Promise<{ error?: string; id?: string; path?: string }> {
    const t = await getTranslations("polar");
    const parsed = machineActionSchema.safeParse(raw);
    if (!parsed.success) return { error: t("machine.errors.invalid") };
    const input = parsed.data;
    // Nothing in somebody's machine is ended or removed while looking as them.
    if ((input.action === "stopProcess" || input.action === "clearCaches") && user.viewingAs)
        return { error: t("machine.errors.notYours") };
    if (!(await allowed(user, "manage", input.sessionId))) return { error: t("machine.errors.notYours") };
    let made: string | undefined;
    let path: string | undefined;
    try {
        if (input.action === "share") {
            const shared = await share.createShare(user.id, input.sessionId, input);
            if ("refusal" in shared) return { error: t(`machine.errors.${shared.refusal}`) };
            path = shared.path;
        } else if (input.action === "start") {
            const started = await startFromSaved(user, input.sessionId, input.savedId);
            if (started.error || !started.id)
                return { error: started.error ?? t("machine.errors.failed") };
            made = started.id;
        } else {
            const refused = await run(user, input);
            if (refused) return { error: t(`machine.errors.${refused}`) };
        }
    } catch (error) {
        console.error(`[agent-machine] ${input.sessionId}: ${input.action} failed:`, error);
        return { error: t("machine.errors.failed") };
    }
    await recordAudit({
        actorId: user.id,
        action: `agents.machine.${input.action}`,
        metadata: {
            sessionId: input.sessionId,
            ...(input.action === "share"
                ? { port: input.port, hours: input.hours, password: input.password !== "" }
                : {}),
            ...(input.action === "stopProcess" ? { pid: input.pid } : {})
        }
    });
    return { ...(made ? { id: made } : {}), ...(path ? { path } : {}) };
}

/** A new session like this one, on a machine saved earlier. */
async function startFromSaved(
    user: SessionUser,
    sessionId: string,
    savedId: string
): Promise<{ id?: string; error?: string }> {
    const t = await getTranslations("polar");
    const mine = await saved.listSaved(user.id, null);
    const chosen = mine.find((entry) => entry.id === savedId && entry.ready);
    if (!chosen) return { error: t("machine.errors.noSaved") };
    return startingFrom(savedId, () =>
        polarCodeStartLike(user, { from: sessionId, title: chosen.name, repository: null })
    );
}

type Refusal =
    | "running"
    | "finishing"
    | "queued"
    | "background"
    | "terminal"
    | "unsupported"
    | "gone"
    | "full"
    | "duplicate"
    | "noSaved"
    | "elsewhere"
    | "noRepo"
    | "noShare"
    | processes.StopRefusal;

/** Put this session back to a saved machine, which must be on its server. */
async function restore(user: SessionUser, sessionId: string, savedId: string): Promise<Refusal | null> {
    const session = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { state: true }
    });
    if (session?.state !== "idle") return "running";
    const target = await machineTarget(sessionId);
    if (!target) return "gone";
    const chosen = (await saved.listSaved(user.id, target.hostId)).find(
        (entry) => entry.id === savedId && entry.ready
    );
    if (!chosen) return "noSaved";
    if (!chosen.sameServer) return "elsewhere";
    const before = await machineDb().agentMachine.findUnique({ where: { sessionId } });
    await noteStartedFrom(sessionId, savedId);
    try {
        if (!(await rebuildSessionMachine(sessionId))) return "gone";
    } catch (error) {
        // Left with no machine otherwise: back to the one it had.
        await machineDb().agentMachine.updateMany({
            where: { sessionId },
            data: { startedFromId: before?.startedFromId ?? null }
        });
        await rebuildSessionMachine(sessionId).catch(() => false);
        throw error;
    }
    return null;
}

/**
 * Up to five sessions that carry this one on, each on its own branch and on a
 * copy of its machine. Made after the answer: saving and starting take minutes.
 */
async function copy(user: SessionUser, sessionId: string, count: number): Promise<Refusal | null> {
    const session = await prisma.agentSession.findUnique({
        where: { id: sessionId },
        select: { repoId: true }
    });
    if (!session?.repoId) return "noRepo";
    const prepared = await saved.prepareSave(user.id, sessionId, "copy", true);
    if ("refusal" in prepared) return prepared.refusal;
    afterResponse(async () => {
        const t = await getTranslations("polar");
        const say = (text: string) =>
            addSessionMessage(sessionId, "system", text).catch(() => undefined);
        if (!(await prepared.run())) return say(t("machine.copies.failed"));
        for (let made = 0; made < count; made += 1) {
            const answer = await startingFrom(prepared.id, () =>
                forkSessionAction(sessionId, undefined, { carry: "restore" })
            ).catch(() => ({ error: t("machine.errors.failed") }));
            // Said where it was asked for, or a copy that never came is silence.
            if (answer.error) await say(t("machine.copies.one", { reason: answer.error }));
        }
    });
    return null;
}

async function run(
    user: SessionUser,
    input: Exclude<MachineAction, { action: "start" | "share" }>
): Promise<Refusal | null> {
    if (input.action === "unshare")
        return (await share.revokeShare(user.id, input.sessionId, input.shareId)) ? null : "noShare";
    if (input.action === "stopProcess")
        return processes.stopProcess(input.sessionId, input.pid, input.started);
    if (input.action === "clearCaches") return caches.clearCaches(input.sessionId);
    if (input.action === "restore") return restore(user, input.sessionId, input.savedId);
    if (input.action === "copy") return copy(user, input.sessionId, input.count);
    if (input.action === "forget")
        return (await saved.deleteSaved(user.id, input.savedId)) ? null : "noSaved";
    if (input.action === "save") {
        const prepared = await saved.prepareSave(user.id, input.sessionId, input.name);
        if ("refusal" in prepared) return prepared.refusal;
        afterResponse(() => prepared.run());
        return null;
    }
    if (input.action === "pause") return pauseMachine(input.sessionId, "person");
    if (input.action === "resume") {
        await wakeMachine(input.sessionId);
        return null;
    }
    const target = await machineTarget(input.sessionId);
    if (!target) return "gone";
    if (!(await machineSupported(target.hostId))) return "unsupported";
    const { size, cpus, memoryMb } = input.size;
    const data = {
        size,
        cpus: size === "custom" ? cpus : null,
        memoryMb: size === "custom" ? memoryMb : null
    };
    await machineDb().agentMachine.upsert({
        where: { sessionId: input.sessionId },
        create: { sessionId: input.sessionId, ...data },
        update: data
    });
    await resizeEngine(target.hostId, target.name, await sessionShape(input.sessionId));
    return null;
}
