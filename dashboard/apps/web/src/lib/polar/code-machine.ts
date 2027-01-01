/**
 * A Code session's machine, as the `/api/polar/code/machine` route asks for it.
 *
 * Reading needs `agents.read` and changing anything `agents.manage`, and every
 * one of them only reaches a session the caller started: not one they can see
 * because the repository is theirs.
 *
 * Server-only.
 */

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

export const machineQuerySchema = z.object({
    sessionId: z.string().uuid(),
    /** Only whether it is paused, for the line above the workspace. */
    only: z.enum(["paused"]).optional()
});

const id = z.string().uuid();

export const machineActionSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("pause"), sessionId: id }),
    z.object({ action: z.literal("resume"), sessionId: id }),
    z.object({ action: z.literal("resize"), sessionId: id, size: sizeSchema })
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
): Promise<MachineAnswer | { paused: boolean } | { error: string }> {
    const t = await getTranslations("polar");
    const parsed = machineQuerySchema.safeParse(raw);
    if (!parsed.success) return { error: t("machine.errors.invalid") };
    if (!(await allowed(user, "read", parsed.data.sessionId))) return { error: t("machine.errors.notYours") };
    try {
        if (parsed.data.only === "paused")
            return { paused: (await pausedSessionIds([parsed.data.sessionId])).size > 0 };
        return await machineView(parsed.data.sessionId);
    } catch (error) {
        console.error(`[agent-machine] ${parsed.data.sessionId}: could not be read:`, error);
        return { error: t("machine.errors.unreadable") };
    }
}

export async function codeMachineAction(user: SessionUser, raw: unknown): Promise<{ error?: string }> {
    const t = await getTranslations("polar");
    const parsed = machineActionSchema.safeParse(raw);
    if (!parsed.success) return { error: t("machine.errors.invalid") };
    const input = parsed.data;
    if (!(await allowed(user, "manage", input.sessionId))) return { error: t("machine.errors.notYours") };
    try {
        const refused = await run(input);
        if (refused) return { error: t(`machine.errors.${refused}`) };
    } catch (error) {
        console.error(`[agent-machine] ${input.sessionId}: ${input.action} failed:`, error);
        return { error: t("machine.errors.failed") };
    }
    await recordAudit({
        actorId: user.id,
        action: `agents.machine.${input.action}`,
        metadata: { sessionId: input.sessionId }
    });
    return {};
}

type Refusal =
    | "running"
    | "finishing"
    | "queued"
    | "background"
    | "terminal"
    | "unsupported"
    | "gone";

async function run(input: MachineAction): Promise<Refusal | null> {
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
