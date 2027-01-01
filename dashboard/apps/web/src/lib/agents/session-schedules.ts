/**
 * Code sessions a repository starts on its own, on a cron schedule.
 *
 * Modeled on scheduled jobs (`lib/deploy/service-cron.ts`): the instance's own
 * scheduler ticks every minute, and each firing is claimed with a
 * compare-and-swap on the schedule's `nextRunAt` before anything is started, so
 * two dashboard processes reading the same row start it once between them. The
 * claim moves `nextRunAt` to the next firing after now, not after the missed
 * one, so a schedule that came due several times while Polaris was down starts
 * one session when it is back, not one per missed firing.
 *
 * The session starts as the person who saved the schedule, through the same
 * admission every other start uses (`session-queue.admitSession`), so a
 * schedule cannot start past the ceilings that person is held to: over one, the
 * session queues. A firing that arrives while the last session it started is
 * still going is skipped and says so, rather than piling up copies.
 *
 * Server-only.
 */

export * from "@/lib/agents/session-schedule-input";

import { readFinishMode } from "@/lib/polar/finish";
import {
    PERSONAL_RUN_STATUSES,
    PERSONAL_SCHEDULES_MAX,
    SCHEDULE_END_REASONS,
    SCHEDULE_HISTORY_SHOWN,
    SCHEDULE_REPOS_MAX,
    eventNamesOf,
    readEventTriggers,
    runPrompt,
    scheduleHold,
    SESSION_SCHEDULE_RUN_STATUSES,
    SESSION_SCHEDULES_PER_REPO,
    readLocalDateTime,
    type PersonalRunStatus,
    type PersonalRunView,
    type PersonalScheduleInput,
    type PersonalScheduleView,
    type ScheduleEndReason,
    type SessionScheduleInput,
    type SessionScheduleRunStatus,
    type SessionScheduleView
} from "@/lib/agents/session-schedule-input";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import * as queue from "@/lib/agents/session-queue";
import * as runtime from "@/lib/agents/session-runtime";
import * as sessions from "@/lib/agents/session-service";
import { promptTitle } from "@/lib/agents/session-title-text";
import type { ScanStart } from "@/lib/code-review/security-scan";
import { isSecurityPrompt } from "@/lib/code-review/security-cadence";

/** How many firings of one schedule are kept; older ones go as new ones arrive. */
const KEPT_RUNS = 30;

/** The states of a session still doing what the last firing asked. */
const BUSY_STATES: ReadonlySet<string> = new Set(["queued", "starting", "working", "waiting"]);

/** How many due schedules one tick reads. The rest are due on the next tick. */
const TICK_TAKE = 100;

/** When a schedule next fires after `after`, or null when it is off or never fires. */
export function nextFiring(
    schedule: string,
    timezone: string,
    enabled: boolean,
    after = new Date()
): Date | null {
    if (!enabled) return null;
    return core.nextCronRun(core.parseCron(schedule), after, timezone);
}

/**
 * When a task next fires, whichever kind it is: a run-once task at its moment
 * until it has fired (then never), a recurring one at its next cron minute.
 * Null when it is off or ended. Pure.
 */
export function nextFiringOf(
    task: {
        schedule: string;
        timezone: string;
        enabled: boolean;
        runOnceAt: Date | null;
        endedReason: string | null;
    },
    after = new Date()
): Date | null {
    if (!task.enabled || task.endedReason) return null;
    if (task.runOnceAt) return task.runOnceAt;
    return nextFiring(task.schedule, task.timezone, true, after);
}

/** The instant a run-once task's wall-clock reading names in its zone, across
 *  daylight saving changes (`core.zonedInstant`). Null for a reading that is
 *  not one. Pure. */
export function runOnceInstant(runAt: string, timezone: string): Date | null {
    const reading = readLocalDateTime(runAt);
    if (!reading) return null;
    const instant = core.zonedInstant(reading, timezone);
    return Number.isNaN(instant.getTime()) ? null : instant;
}

const VIEW_SELECT = {
    id: true,
    cli: true,
    schedule: true,
    timezone: true,
    prompt: true,
    enabled: true,
    nextRunAt: true,
    lastRunAt: true,
    runs: {
        orderBy: { createdAt: "desc" },
        take: 5,
        select: { id: true, status: true, sessionId: true, error: true, createdAt: true }
    }
} as const;

type ViewRow = {
    id: string;
    cli: string;
    schedule: string;
    timezone: string;
    prompt: string;
    enabled: boolean;
    nextRunAt: Date | null;
    lastRunAt: Date | null;
    runs: {
        id: string;
        status: string;
        sessionId: string | null;
        error: string | null;
        createdAt: Date;
    }[];
};

/** A schedule's words, or nothing for one that does not parse (or a run-once
 *  task's empty one), rather than a list that fails to draw. */
function describeSafely(schedule: string): string {
    if (!schedule) return "";
    try {
        return core.describeCron(schedule);
    } catch {
        return schedule;
    }
}

function toView(row: ViewRow): SessionScheduleView {
    return {
        id: row.id,
        cli: row.cli,
        schedule: row.schedule,
        scheduleText: describeSafely(row.schedule),
        timezone: row.timezone,
        prompt: row.prompt,
        enabled: row.enabled,
        nextRunAt: row.nextRunAt?.toISOString() ?? null,
        lastRunAt: row.lastRunAt?.toISOString() ?? null,
        runs: row.runs.map((run) => ({
            id: run.id,
            status: (SESSION_SCHEDULE_RUN_STATUSES as readonly string[]).includes(run.status)
                ? (run.status as SessionScheduleRunStatus)
                : "failed",
            sessionId: run.sessionId,
            error: run.error,
            at: run.createdAt.toISOString()
        }))
    };
}

/** A repository's schedules. The caller has authorized the repository. */
export async function listSessionSchedules(repoId: string): Promise<SessionScheduleView[]> {
    const rows = await prisma.agentSessionSchedule.findMany({
        // A repository's own: recurring and starting a fresh session there.
        // A person's run-once tasks, and those firing into a session, live
        // on their own screen.
        where: { repoId, runOnceAt: null, targetSessionId: null, NOT: { eventNames: { isEmpty: false } } },
        orderBy: { createdAt: "asc" },
        take: SESSION_SCHEDULES_PER_REPO,
        select: VIEW_SELECT
    });
    return rows.map(toView);
}

/** Why a save was refused, as a code the screen words itself. */
export type ScheduleRefusal = "notFound" | "tooMany";

/** Create a schedule, or change one of this repository's. The caller has authorized the repository. */
export async function saveSessionSchedule(
    input: SessionScheduleInput,
    userId: string,
    now = new Date()
): Promise<{ view: SessionScheduleView } | { refusal: ScheduleRefusal }> {
    const data = {
        cli: input.cli,
        schedule: input.schedule,
        timezone: input.timezone,
        prompt: input.prompt,
        enabled: input.enabled,
        nextRunAt: nextFiring(input.schedule, input.timezone, input.enabled, now)
    };
    if (input.id) {
        const changed = await prisma.agentSessionSchedule.updateMany({
            where: { id: input.id, repoId: input.repoId, runOnceAt: null, targetSessionId: null },
            data: { ...data, endedReason: null }
        });
        if (changed.count === 0) return { refusal: "notFound" };
        const row = await prisma.agentSessionSchedule.findUniqueOrThrow({
            where: { id: input.id },
            select: VIEW_SELECT
        });
        return { view: toView(row) };
    }
    const held = await prisma.agentSessionSchedule.count({ where: { repoId: input.repoId } });
    if (held >= SESSION_SCHEDULES_PER_REPO) return { refusal: "tooMany" };
    const row = await prisma.agentSessionSchedule.create({
        data: { ...data, repoId: input.repoId, createdById: userId },
        select: VIEW_SELECT
    });
    return { view: toView(row) };
}

/** Switch one of this repository's schedules on or off. False when it is not this repository's. */
export async function setSessionScheduleEnabled(
    repoId: string,
    id: string,
    enabled: boolean,
    now = new Date()
): Promise<boolean> {
    const row = await prisma.agentSessionSchedule.findFirst({
        where: { id, repoId },
        select: { schedule: true, timezone: true }
    });
    if (!row) return false;
    await prisma.agentSessionSchedule.update({
        where: { id },
        data: { enabled, nextRunAt: nextFiring(row.schedule, row.timezone, enabled, now) }
    });
    return true;
}

/** Remove one of this repository's schedules and its history. False when it is not this repository's. */
export async function deleteSessionSchedule(repoId: string, id: string): Promise<boolean> {
    const removed = await prisma.agentSessionSchedule.deleteMany({ where: { id, repoId } });
    return removed.count > 0;
}

/**
 * The scheduler's minute: start every schedule that is due.
 *
 * Each is claimed before it is started - `nextRunAt` is moved on only where it
 * still holds the value this pass read - so a second process reading the same
 * row a moment later finds nothing left to claim.
 */
export async function tickSessionSchedules(
    now = new Date()
): Promise<{ started: number; skipped: number; failed: number }> {
    const counts = { started: 0, skipped: 0, failed: 0 };
    const due = await prisma.agentSessionSchedule.findMany({
        // A repository switched off starts nothing; its schedules wait for it.
        // A task firing into a session, or into a workspace, has none to wait on.
        where: {
            enabled: true,
            nextRunAt: { lte: now },
            OR: [{ repoId: null }, { repo: { enabled: true } }]
        },
        orderBy: { nextRunAt: "asc" },
        take: TICK_TAKE,
        select: FIRE_SELECT
    });
    for (const row of due) {
        let next: Date | null;
        const once = Boolean(row.runOnceAt);
        try {
            // From now, not from the firing that was due: every firing missed
            // while nothing ticked collapses into this one. A run-once task
            // fires once and is done.
            next = once ? null : nextFiring(row.schedule, row.timezone, true, now);
        } catch {
            // A schedule that no longer parses is switched off rather than
            // re-read and refused every minute.
            await prisma.agentSessionSchedule.update({
                where: { id: row.id },
                data: { enabled: false, nextRunAt: null, endedReason: "invalid" }
            });
            continue;
        }
        // The claim: one atomic compare-and-set on the `nextRunAt` this pass
        // read. Postgres locks the row for the UPDATE, so of any number of
        // processes reading the same due row only one matches it; the others
        // find it moved and skip it, and nothing fires twice.
        const claimed = await prisma.agentSessionSchedule.updateMany({
            where: { id: row.id, nextRunAt: row.nextRunAt },
            data: once
                ? { nextRunAt: null, lastRunAt: now, enabled: false, endedReason: "fired" }
                : { nextRunAt: next, lastRunAt: now }
        });
        if (claimed.count === 0) continue;
        const outcome = await fire(row, "schedule", now);
        counts[outcome === "queued" || outcome === "delivered" ? "started" : outcome] += 1;
        await pruneRuns(row.id);
    }
    return counts;
}

const FIRE_SELECT = {
    id: true,
    repoId: true,
    createdById: true,
    name: true,
    cli: true,
    schedule: true,
    timezone: true,
    prompt: true,
    nextRunAt: true,
    runOnceAt: true,
    targetSessionId: true,
    notify: true,
    lastSessionId: true,
    orgId: true,
    extraRepoIds: true,
    archiveEmpty: true,
    finish: true,
    repo: { select: { repoFullName: true } }
} as const;

/** A claimed firing as `fire` reads it. Rows read before a column existed
 *  (and test doubles) may lack the newer ones. */
type FireRow = {
    id: string;
    repoId: string | null;
    createdById: string;
    name?: string;
    cli: string;
    prompt: string;
    targetSessionId?: string | null;
    notify?: boolean;
    lastSessionId: string | null;
    orgId?: string | null;
    extraRepoIds?: string[];
    archiveEmpty?: boolean;
    finish?: string | null;
    repo: { repoFullName: string } | null;
};

/** The message a firing into an existing session delivers: the task's name
 *  first, so the agent and the person reading the thread can tell it from one
 *  they typed. Pure. */
export function scheduledMessage(name: string, prompt: string): string {
    const label = name
        .trim()
        .replace(/[\r\n\]]/g, " ")
        .slice(0, 80);
    return `[Scheduled task${label ? ` "${label}"` : ""}]\n\n${prompt}`;
}

/** Start one claimed firing and record what came of it. */
async function fire(
    row: FireRow,
    trigger: "schedule" | "manual" | "event",
    firedAt: Date,
    happened: readonly string[] = []
): Promise<PersonalRunStatus> {
    const status = await fireIn(row, trigger, firedAt, happened);
    if (row.targetSessionId || !row.extraRepoIds?.length) return status;
    // Only repositories that are still theirs and switched on, looked up now.
    const repos = await prisma.agentRepo.findMany({
        where: { id: { in: row.extraRepoIds }, ownerId: row.createdById, enabled: true },
        take: SCHEDULE_REPOS_MAX,
        select: { id: true, repoFullName: true }
    });
    for (const repo of repos) {
        // Its own last run in that repository decides whether it is still busy.
        const ran = await prisma.agentSessionScheduleRun.findMany({
            where: { scheduleId: row.id, sessionId: { not: null } },
            orderBy: { createdAt: "desc" },
            take: SCHEDULE_HISTORY_SHOWN,
            select: { sessionId: true }
        });
        const last = await prisma.agentSession.findFirst({
            where: { id: { in: ran.map((run) => run.sessionId!) }, repoId: repo.id },
            orderBy: { createdAt: "desc" },
            select: { id: true }
        });
        await fireIn(
            { ...row, repoId: repo.id, repo, lastSessionId: last?.id ?? null },
            trigger,
            firedAt,
            happened
        );
    }
    return status;
}

/** One firing in one repository, workspace or session. */
async function fireIn(
    row: FireRow,
    trigger: "schedule" | "manual" | "event",
    firedAt: Date,
    happened: readonly string[]
): Promise<PersonalRunStatus> {
    const prompt = runPrompt(row.prompt, happened, row.archiveEmpty === true);
    const record = async (
        status: PersonalRunStatus,
        sessionId: string | null,
        error: string | null
    ) => {
        // Stamped with the moment the firing began, before anything was sent:
        // the completion notice counts only the turn that started after it.
        await prisma.agentSessionScheduleRun.create({
            data: { scheduleId: row.id, status, sessionId, error, trigger, createdAt: firedAt }
        });
        await prisma.agentSessionSchedule.update({
            where: { id: row.id },
            data: { lastError: error, ...(sessionId ? { lastSessionId: sessionId } : {}) }
        });
        if ((status === "failed" || status === "skipped") && row.notify !== false) {
            void import("./session-schedule-notices")
                .then((notices) => notices.noticeScheduleProblem(row, status, error))
                .catch(() => undefined);
        }
        return status;
    };
    if (row.targetSessionId) {
        const { deliverIntoSession } = await import("./session-deliver");
        const delivered = await deliverIntoSession(
            row.targetSessionId,
            row.createdById,
            scheduledMessage(row.name ?? "", prompt)
        );
        if ("outcome" in delivered)
            return record(
                delivered.outcome === "queued" ? "queued" : "delivered",
                row.targetSessionId,
                null
            );
        if (delivered.refusal === "gone") {
            // The session went: the task cannot fire again, and says why.
            await prisma.agentSessionSchedule.update({
                where: { id: row.id },
                data: { enabled: false, nextRunAt: null, endedReason: "target_gone" }
            });
            // i18n-ignore stored with the firing, so written once in the default language
            return record("failed", null, "The session this task sends to no longer exists.");
        }
        return record(
            "failed",
            row.targetSessionId,
            delivered.message ??
                (delivered.refusal === "queueFull"
                    ? // i18n-ignore stored with the firing, so written once in the default language
                      "The session's queue was full."
                    : delivered.refusal === "stopped"
                      ? // i18n-ignore stored with the firing, so written once in the default language
                        "The session was stopped, so the task did not start it again."
                      : delivered.refusal === "kept"
                        ? // i18n-ignore stored with the firing, so written once in the default language
                          "The session's work is held in its container, so it cannot start again yet."
                        : // i18n-ignore stored with the firing, so written once in the default language
                          "The session would not take the message.")
        );
    }
    // A security schedule starts a scan run, not a session: the findings go to
    // Polaris rather than into a thread.
    if (row.repoId && isSecurityPrompt(row.prompt)) {
        const [{ startSecurityScan }, repo] = await Promise.all([
            import("@/lib/code-review/security-scan"),
            prisma.agentRepo.findUnique({ where: { id: row.repoId }, select: { ownerId: true } })
        ]);
        const started: ScanStart = repo
            ? await startSecurityScan({
                  repoId: row.repoId,
                  ownerId: repo.ownerId,
                  startedById: row.createdById,
                  scope: "deep",
                  scheduled: trigger === "schedule"
              }).catch((error) => {
                  console.error(`[security-scan] schedule ${row.id}:`, error);
                  return { failed: "" };
              })
            : { error: "notFound" };
        if ("runId" in started) return record("started", null, null);
        if ("error" in started && started.error === "running")
            // i18n-ignore stored with the firing, so written once in the default language
            return record("skipped", null, "A security scan of this repository was still going.");
        // i18n-ignore stored with the firing, so written once in the default language
        return record("failed", null, ("failed" in started && started.failed) || "The security scan could not be started.");
    }
    if (row.lastSessionId) {
        const last = await prisma.agentSession.findUnique({
            where: { id: row.lastSessionId },
            select: { state: true }
        });
        // An idle session finished its turn: the work is done, and admission
        // stops idle sessions first when a slot is needed.
        if (last && BUSY_STATES.has(last.state)) {
            // i18n-ignore stored with the firing, so written once in the default language
            return record("skipped", null, "The session the last firing started was still going.");
        }
    }
    try {
        const admission = await queue.admitSession(
            {
                repoId: row.repoId,
                startedById: row.createdById,
                title: row.name?.trim() ? row.name.trim().slice(0, 80) : titleOf(row.prompt),
                cli: row.cli,
                command: null,
                // A scheduled session runs where a session started by a model
                // runs: in a container on the Polaris box, with whichever
                // credential resolves. Nobody is there to choose otherwise.
                place: "local",
                sharedHome: false,
                unattended: null,
                accountId: null,
                useMachineLogin: false,
                modelChoice: null,
                hostId: null,
                baseRef: "",
                taskId: null,
                enigma: null,
                // The session lands on the workspace shelf the task was saved on.
                orgId: row.orgId ?? null
            },
            prompt
        );
        if (admission.startError) {
            return record(
                "failed",
                admission.session.id,
                sessions.readableFailure(
                    admission.startError,
                    `starting scheduled ${admission.session.id}`
                )
            );
        }
        const finish = row.repoId ? readFinishMode(row.finish) : null;
        if (finish) {
            const { startFinish } = await import("@/lib/agents/session-finish");
            await startFinish(admission.session.id, finish, prompt);
        }
        if (admission.queuedAt !== null) return record("queued", admission.session.id, null);
        // No request to wait for here: the delivery waits for the agent's
        // terminal on its own and records what happened on the session.
        void runtime.deliverFirstPrompt(admission.session.id, prompt).catch(() => undefined);
        return record("started", admission.session.id, null);
    } catch (error) {
        const shown =
            error instanceof sessions.SessionRefusal
                ? error.message
                : sessions.readableFailure(
                      error,
                      `a scheduled session on ${row.repo?.repoFullName ?? "a workspace"}`
                  );
        return record("failed", null, shown);
    }
}

/** The prompt's first line that reads as words (`promptTitle`), as the session's title. */
function titleOf(prompt: string): string {
    return promptTitle(prompt) || "Scheduled session";
}

/** Keep the newest firings of a schedule and drop the rest. */
async function pruneRuns(scheduleId: string): Promise<void> {
    const stale = await prisma.agentSessionScheduleRun.findMany({
        where: { scheduleId },
        orderBy: { createdAt: "desc" },
        skip: KEPT_RUNS,
        select: { id: true }
    });
    if (stale.length > 0)
        await prisma.agentSessionScheduleRun.deleteMany({
            where: { id: { in: stale.map((run) => run.id) } }
        });
}

// ---------------------------------------------------------------------------
// A person's own scheduled tasks
// ---------------------------------------------------------------------------

const PERSONAL_SELECT = {
    id: true,
    name: true,
    cli: true,
    schedule: true,
    timezone: true,
    runOnceAt: true,
    prompt: true,
    enabled: true,
    notify: true,
    endedReason: true,
    events: true,
    extraRepoIds: true,
    archiveEmpty: true,
    finish: true,
    repoId: true,
    targetSessionId: true,
    lastSessionId: true,
    nextRunAt: true,
    lastRunAt: true,
    repo: { select: { repoFullName: true } },
    runs: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
            id: true,
            status: true,
            trigger: true,
            sessionId: true,
            error: true,
            createdAt: true,
            finishedAt: true,
            outcome: true
        }
    }
} as const;

type RunRow = {
    id: string;
    status: string;
    trigger: string;
    sessionId: string | null;
    error: string | null;
    createdAt: Date;
    finishedAt: Date | null;
    outcome: string | null;
};

function runView(run: RunRow): PersonalRunView {
    return {
        id: run.id,
        status: (PERSONAL_RUN_STATUSES as readonly string[]).includes(run.status)
            ? (run.status as PersonalRunStatus)
            : "failed",
        trigger: run.trigger === "manual" || run.trigger === "event" ? run.trigger : "schedule",
        sessionId: run.sessionId,
        error: run.error,
        at: run.createdAt.toISOString(),
        finishedAt: run.finishedAt?.toISOString() ?? null,
        outcome: run.outcome === "done" || run.outcome === "failed" ? run.outcome : null
    };
}

type PersonalRow = {
    id: string;
    name: string;
    cli: string;
    schedule: string;
    timezone: string;
    runOnceAt: Date | null;
    prompt: string;
    enabled: boolean;
    notify: boolean;
    endedReason: string | null;
    events?: unknown;
    extraRepoIds?: string[];
    archiveEmpty?: boolean;
    finish?: string | null;
    repoId: string | null;
    targetSessionId: string | null;
    lastSessionId?: string | null;
    nextRunAt: Date | null;
    lastRunAt: Date | null;
    repo: { repoFullName: string } | null;
    runs: RunRow[];
};

type HeldSession = { id: string; title: string; state: string; retiredAt: Date | null };

function personalView(
    row: PersonalRow,
    known: ReadonlyMap<string, HeldSession>
): PersonalScheduleView {
    const target = row.targetSessionId ? known.get(row.targetSessionId) : undefined;
    const previous = row.lastSessionId ? known.get(row.lastSessionId) : undefined;
    return {
        held: scheduleHold({
            on: row.enabled && !row.endedReason,
            target: target ? { ...target, retired: Boolean(target.retiredAt) } : null,
            previous: row.targetSessionId ? null : (previous ?? null),
            lastRun: row.runs[0] ?? null
        }),
        id: row.id,
        name: row.name,
        kind: row.runOnceAt ? "once" : readEventTriggers(row.events).length ? "event" : "recurring",
        events: readEventTriggers(row.events),
        extraRepoIds: row.extraRepoIds ?? [],
        archiveEmpty: row.archiveEmpty === true,
        finish: readFinishMode(row.finish),
        schedule: row.schedule,
        scheduleText: describeSafely(row.schedule),
        runOnceAt: row.runOnceAt?.toISOString() ?? null,
        timezone: row.timezone,
        target: row.targetSessionId ? "session" : "new",
        repoId: row.repoId,
        repoFullName: row.repo?.repoFullName ?? "",
        cli: row.cli,
        sessionId: row.targetSessionId,
        sessionTitle: target?.title ?? "",
        prompt: row.prompt,
        enabled: row.enabled,
        notify: row.notify,
        endedReason: (SCHEDULE_END_REASONS as readonly string[]).includes(row.endedReason ?? "")
            ? (row.endedReason as ScheduleEndReason)
            : null,
        nextRunAt: row.nextRunAt?.toISOString() ?? null,
        lastRunAt: row.lastRunAt?.toISOString() ?? null,
        lastRun: row.runs[0] ? runView(row.runs[0]) : null
    };
}

/** The sessions these tasks send to or started last, in one read. */
async function sessionsOf(
    rows: readonly { targetSessionId: string | null; lastSessionId?: string | null }[],
    userId: string
): Promise<Map<string, HeldSession>> {
    const ids = [
        ...new Set(
            rows
                .flatMap((row) => [row.targetSessionId, row.lastSessionId])
                .filter((id): id is string => !!id)
        )
    ];
    if (ids.length === 0) return new Map();
    const sessions = await prisma.agentSession.findMany({
        where: { id: { in: ids }, startedById: userId },
        select: { id: true, title: true, state: true, retiredAt: true }
    });
    return new Map(sessions.map((session) => [session.id, session]));
}

/** Every task this person saved - from Polar or from a repository's page -
 *  newest first, bounded by the per-person ceiling. */
export async function listPersonalSchedules(
    userId: string,
    /** One workspace shelf's tasks: an organization's, or null for the personal
     *  one. Absent lists every shelf (the MCP tools). */
    orgId?: string | null
): Promise<PersonalScheduleView[]> {
    const rows = (await prisma.agentSessionSchedule.findMany({
        where: { createdById: userId, ...(orgId !== undefined ? { orgId } : {}) },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: PERSONAL_SCHEDULES_MAX,
        select: PERSONAL_SELECT
    })) as PersonalRow[];
    const known = await sessionsOf(rows, userId);
    return rows.map((row) => personalView(row, known));
}

/** Why a task was refused, as a code the screen words itself. */
export type PersonalScheduleRefusal =
    "notFound" | "tooMany" | "past" | "repo" | "session" | "invalid";

/**
 * Create one of the person's tasks, or change one of theirs. The repository
 * must be one they own and the session one they started: a task acts as them
 * and reaches nothing they could not.
 */
export async function savePersonalSchedule(
    input: PersonalScheduleInput,
    userId: string,
    now = new Date(),
    /** The workspace shelf it is saved on: a new task is stamped with it, and
     *  only that shelf's tasks may be changed. Absent is any shelf (the MCP
     *  tools), a new one personal. */
    orgId?: string | null
): Promise<{ view: PersonalScheduleView } | { refusal: PersonalScheduleRefusal }> {
    const onShelf = orgId !== undefined ? { orgId } : {};
    let runOnceAt: Date | null = null;
    if (input.kind === "once") {
        runOnceAt = runOnceInstant(input.runAt, input.timezone);
        if (!runOnceAt) return { refusal: "invalid" };
        if (runOnceAt.getTime() <= now.getTime()) return { refusal: "past" };
    }
    let cli = input.cli ?? "";
    let repoId: string | null = null;
    let targetSessionId: string | null = null;
    if (input.target === "session") {
        const target = await prisma.agentSession.findFirst({
            where: { id: input.sessionId ?? "", startedById: userId },
            select: { id: true, cli: true, repoId: true }
        });
        if (!target) return { refusal: "session" };
        targetSessionId = target.id;
        repoId = target.repoId;
        cli = target.cli;
    } else if (input.repoId) {
        const repo = await prisma.agentRepo.findFirst({
            where: { id: input.repoId, ownerId: userId },
            select: { id: true }
        });
        if (!repo) return { refusal: "repo" };
        repoId = repo.id;
    }
    // Every other repository it names is checked to be theirs too.
    const extraRepoIds =
        input.target === "new" && repoId
            ? [...new Set(input.extraRepoIds)].filter((id) => id !== repoId)
            : [];
    const events = input.kind === "event" ? input.events : [];
    const named = [
        ...extraRepoIds,
        ...events.flatMap((entry) => (entry.on === "pull" && entry.repoId ? [entry.repoId] : []))
    ];
    if (named.length > 0) {
        const owned = await prisma.agentRepo.findMany({
            where: { id: { in: named }, ownerId: userId },
            select: { id: true }
        });
        if (new Set(named).size !== owned.length) return { refusal: "repo" };
    }
    const schedule = input.kind === "recurring" ? input.schedule : "";
    let nextRunAt: Date | null;
    try {
        const clock = {
            schedule,
            timezone: input.timezone,
            enabled: input.enabled,
            runOnceAt,
            endedReason: null
        };
        // Nothing on the clock for a task that waits for events.
        nextRunAt = events.length ? null : nextFiringOf(clock, now);
    } catch {
        return { refusal: "invalid" };
    }
    const data = {
        name: input.name,
        cli,
        schedule,
        timezone: input.timezone,
        runOnceAt,
        prompt: input.prompt,
        enabled: input.enabled,
        notify: input.notify,
        events,
        eventNames: eventNamesOf(events),
        pendingAt: null,
        extraRepoIds,
        archiveEmpty: input.archiveEmpty,
        // Only a session of its own with a repository has work to send anywhere.
        finish: targetSessionId || !repoId ? null : input.finish,
        repoId,
        targetSessionId,
        endedReason: null,
        nextRunAt
    };
    if (input.id) {
        const changed = await prisma.agentSessionSchedule.updateMany({
            where: { id: input.id, createdById: userId, ...onShelf },
            data
        });
        if (changed.count === 0) return { refusal: "notFound" };
        // Events gathered for the filters it had are not these filters' news.
        if (events.length) await prisma.agentSessionScheduleEvent.deleteMany({ where: { scheduleId: input.id } });
    } else {
        const held = await prisma.agentSessionSchedule.count({ where: { createdById: userId } });
        if (held >= PERSONAL_SCHEDULES_MAX) return { refusal: "tooMany" };
    }
    const row = input.id
        ? await prisma.agentSessionSchedule.findFirst({
              where: { id: input.id, createdById: userId },
              select: PERSONAL_SELECT
          })
        : await prisma.agentSessionSchedule.create({
              data: { ...data, createdById: userId, orgId: orgId ?? null },
              select: PERSONAL_SELECT
          });
    if (!row) return { refusal: "notFound" };
    return { view: personalView(row as PersonalRow, await sessionsOf([row as PersonalRow], userId)) };
}

/** Switch one of the person's tasks on or off. A run-once task whose moment
 *  passed while it was off, or that already fired, cannot be switched back on:
 *  it is given a new time instead. */
export async function setPersonalScheduleEnabled(
    userId: string,
    id: string,
    enabled: boolean,
    now = new Date()
): Promise<{ ok: true } | { refusal: "notFound" | "past" }> {
    const row = await prisma.agentSessionSchedule.findFirst({
        where: { id, createdById: userId },
        select: { schedule: true, timezone: true, runOnceAt: true, endedReason: true, eventNames: true }
    });
    if (!row) return { refusal: "notFound" };
    if (
        enabled &&
        row.runOnceAt &&
        (row.endedReason === "fired" || row.runOnceAt.getTime() <= now.getTime())
    )
        return { refusal: "past" };
    let nextRunAt: Date | null = null;
    try {
        const clock = { ...row, enabled, endedReason: enabled ? null : row.endedReason };
        nextRunAt = row.eventNames?.length ? null : nextFiringOf(clock, now);
    } catch {
        return { refusal: "notFound" };
    }
    await prisma.agentSessionSchedule.updateMany({
        where: { id, createdById: userId },
        data: { enabled, nextRunAt, pendingAt: null, ...(enabled ? { endedReason: null } : {}) }
    });
    // What happened while it was off does not start it later.
    if (row.eventNames?.length) await prisma.agentSessionScheduleEvent.deleteMany({ where: { scheduleId: id } });
    return { ok: true };
}

/** Remove one of the person's tasks and its history. */
export async function deletePersonalSchedule(userId: string, id: string): Promise<boolean> {
    const removed = await prisma.agentSessionSchedule.deleteMany({
        where: { id, createdById: userId }
    });
    return removed.count > 0;
}

/** How soon a task can be fired by hand again: a double press is one firing. */
export const FIRE_NOW_GAP_MS = 10_000;

/**
 * "Run now": fire one of the person's tasks at once, outside its schedule,
 * which it keeps. Claimed with a compare-and-set on `lastRunAt` so a double
 * press, or two tabs, fire it once.
 */
export async function firePersonalScheduleNow(
    userId: string,
    id: string,
    now = new Date()
): Promise<{ status: PersonalRunStatus } | { refusal: "notFound" | "busy" }> {
    const row = await prisma.agentSessionSchedule.findFirst({
        where: { id, createdById: userId },
        select: FIRE_SELECT
    });
    if (!row) return { refusal: "notFound" };
    const claimed = await prisma.agentSessionSchedule.updateMany({
        where: {
            id,
            createdById: userId,
            OR: [
                { lastRunAt: null },
                { lastRunAt: { lt: new Date(now.getTime() - FIRE_NOW_GAP_MS) } }
            ]
        },
        data: { lastRunAt: now }
    });
    if (claimed.count === 0) return { refusal: "busy" };
    const status = await fire(row as FireRow, "manual", now);
    await pruneRuns(id);
    return { status };
}

/** A task's firings, newest first, for its history. */
export async function personalScheduleRuns(
    userId: string,
    id: string
): Promise<PersonalRunView[] | null> {
    const owned = await prisma.agentSessionSchedule.findFirst({
        where: { id, createdById: userId },
        select: { id: true }
    });
    if (!owned) return null;
    const runs = await prisma.agentSessionScheduleRun.findMany({
        where: { scheduleId: id },
        orderBy: { createdAt: "desc" },
        take: SCHEDULE_HISTORY_SHOWN,
        select: {
            id: true,
            status: true,
            trigger: true,
            sessionId: true,
            error: true,
            createdAt: true,
            finishedAt: true,
            outcome: true
        }
    });
    return runs.map(runView);
}

/** Start one run of a task for the events gathered for it (`schedule-events.ts`),
 *  which has already claimed it. */
export async function fireForEvents(
    id: string,
    happened: readonly string[],
    now: Date
): Promise<PersonalRunStatus | null> {
    const row = await prisma.agentSessionSchedule.findFirst({
        where: { id, enabled: true },
        select: FIRE_SELECT
    });
    if (!row) return null;
    const status = await fire(row as FireRow, "event", now, happened);
    await pruneRuns(id);
    return status;
}
