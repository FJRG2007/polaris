/**
 * Reads and writes a repository's scheduled security analysis. One schedule per
 * repository, found by the marker on its prompt, so a schedule somebody wrote by
 * hand in the repository's own dialog is never touched.
 */

import { prisma } from "@polaris/db";
import { AGENT_CLIS } from "@polaris/core";
import { agentChoicesFor } from "@/lib/agents/agent-readiness";
import { saveSessionSchedule, setSessionScheduleEnabled } from "@/lib/agents/session-schedules";
import {
    SECURITY_CRON,
    SECURITY_SCHEDULE_NAME,
    SECURITY_MARKER,
    SECURITY_PROMPT,
    choiceOf,
    type SecurityChoice
} from "@/lib/code-review/security-cadence";

async function securityRow(repoId: string) {
    return prisma.agentSessionSchedule.findFirst({
        where: {
            repoId,
            runOnceAt: null,
            targetSessionId: null,
            prompt: { startsWith: SECURITY_MARKER }
        },
        select: {
            id: true,
            cli: true,
            schedule: true,
            enabled: true,
            lastRunAt: true,
            nextRunAt: true
        }
    });
}

export interface SecurityState {
    /** Null when the schedule runs on a cron this screen did not write. */
    readonly choice: SecurityChoice | null;
    readonly lastRunAt: string | null;
    readonly nextRunAt: string | null;
}

/** The security analysis state of each repository, by id. */
export async function securityStates(
    repoIds: readonly string[]
): Promise<Record<string, SecurityState>> {
    const rows = await prisma.agentSessionSchedule.findMany({
        where: {
            repoId: { in: [...repoIds] },
            runOnceAt: null,
            targetSessionId: null,
            prompt: { startsWith: SECURITY_MARKER }
        },
        select: { repoId: true, schedule: true, enabled: true, lastRunAt: true, nextRunAt: true }
    });
    const out: Record<string, SecurityState> = {};
    for (const id of repoIds) out[id] = { choice: "off", lastRunAt: null, nextRunAt: null };
    for (const row of rows) {
        if (!row.repoId) continue;
        out[row.repoId] = {
            choice: choiceOf(row),
            lastRunAt: row.lastRunAt?.toISOString() ?? null,
            nextRunAt: row.nextRunAt?.toISOString() ?? null
        };
    }
    return out;
}

export type SetSecurityResult = { ok: true } | { error: "notSaved" | "tooMany" };

/** Turn a repository's security analysis off, or on at a cadence. Idempotent. */
export async function setSecurityChoice(
    repoId: string,
    userId: string,
    choice: SecurityChoice
): Promise<SetSecurityResult> {
    const existing = await securityRow(repoId);
    if (choice === "off") {
        if (existing?.enabled) await setSessionScheduleEnabled(repoId, existing.id, false);
        return { ok: true };
    }
    let cli = existing?.cli ?? null;
    if (!cli) {
        const choices = await agentChoicesFor(userId);
        // A scan runs on the repository's own model; the column only needs an
        // agent's name.
        cli = choices.find((entry) => entry.readiness === "ready")?.id ?? AGENT_CLIS[0]!.id;
    }
    const saved = await saveSessionSchedule(
        {
            id: existing?.id,
            repoId,
            cli,
            schedule: SECURITY_CRON[choice],
            timezone: "UTC",
            prompt: SECURITY_PROMPT,
            enabled: true
        },
        userId
    );
    if (!("refusal" in saved)) {
        // Named, so a notice says which task it is about.
        await prisma.agentSessionSchedule.update({
            where: { id: saved.view.id },
            data: { name: SECURITY_SCHEDULE_NAME, notify: true }
        });
    }
    if ("refusal" in saved) return { error: saved.refusal === "tooMany" ? "tooMany" : "notSaved" };
    return { ok: true };
}
