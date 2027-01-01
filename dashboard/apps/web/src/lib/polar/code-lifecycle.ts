/**
 * Polar Code's session lifecycle, as the `/api/polar/code/*` routes ask for
 * it: the Sessions screen (tags, status, archive), a session's children and
 * its webhooks, a message from one session to another, and "My scheduled
 * tasks".
 *
 * Each handler checks the Agents permission it needs before anything else -
 * reading needs `agents.read`, changing anything `agents.manage` - and then
 * acts only on what the caller started (the libraries below scope every
 * query to them). Refusals come back as a sentence in the caller's language.
 *
 * Server-only.
 */

import * as inbox from "@/lib/agents/schedule-inbox";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { readSessionCursor, sessionCursor } from "@/lib/agents/session-cursor";
import { getTranslations } from "@/lib/i18n/request";
import { userHasManage, type SessionUser } from "@/lib/session";
import { sessionStateWord } from "@/lib/agents/words";
import * as tags from "@/lib/agents/session-tags";
import * as lifecycle from "@/lib/agents/session-lifecycle";
import * as schedules from "@/lib/agents/session-schedules";
import * as agentShelf from "@/lib/agents/shelf";
import * as webhooks from "@/lib/agents/session-webhooks";
import { agentChoicesFor } from "@/lib/agents/agent-readiness";
import {
    SESSION_TAGS_MAX,
    sessionArchiveSchema,
    sessionChildActionSchema,
    sessionListQuerySchema,
    sessionSendSchema,
    sessionTagEditSchema,
    type SessionListRow
} from "@/lib/agents/session-lifecycle-shared";
import {
    PERSONAL_SCHEDULES_MAX,
    personalScheduleActionSchema,
    personalScheduleInputSchema,
    inboxQuerySchema,
    inboxActionSchema,
    type PersonalRunStatus,
    type PersonalRunView,
    type PersonalScheduleView
} from "@/lib/agents/session-schedule-input";

type Level = "read" | "manage";

async function may(user: SessionUser, level: Level): Promise<boolean> {
    return userHasManage(user, level === "manage" ? "agents.manage" : "agents.read");
}

async function stateLabel() {
    const t = await getTranslations("agents");
    // A row says "starting" until the agent first reports, as the history does.
    return (state: string) => sessionStateWord(t, state === "starting" ? "working" : state, true);
}

/** A page of the Sessions screen. */
export async function codeSessionList(
    user: SessionUser,
    raw: unknown
): Promise<{ rows: SessionListRow[]; next: string | null } | { error: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "read"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const query = sessionListQuerySchema.safeParse(raw);
    if (!query.success) return { error: t("sessionLifecycle.errors.invalid") };
    return lifecycle.listSessionRows(user.id, query.data, await stateLabel());
}

/** The person's own tags, for the filters. */
export async function codeTagList(
    user: SessionUser
): Promise<{ tags: string[] } | { error: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "read"))) return { error: t("sessionLifecycle.errors.noAccess") };
    return { tags: await tags.listTags(user.id) };
}

/** Add, remove, rename or delete a tag. */
export async function codeTagEdit(
    user: SessionUser,
    raw: unknown
): Promise<{ tags?: string[]; changed?: number; error?: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const edit = sessionTagEditSchema.safeParse(raw);
    if (!edit.success) return { error: t("sessionLifecycle.errors.tagInvalid") };
    const change = edit.data;
    if (change.action === "rename")
        return { changed: await tags.renameTag(user.id, change.from, change.to) };
    if (change.action === "delete") return { changed: await tags.deleteTag(user.id, change.tag) };
    const result = await tags.editSessionTags(
        user.id,
        change.sessionId,
        change.action === "add" ? { add: change.tags } : { remove: change.tags }
    );
    if ("refusal" in result)
        return {
            error:
                result.refusal === "tooMany"
                    ? t("sessionLifecycle.errors.tooManyTags", { max: SESSION_TAGS_MAX })
                    : result.refusal === "busy"
                      ? t("sessionLifecycle.errors.busy")
                      : t("sessionLifecycle.errors.gone")
        };
    return { tags: result.tags };
}

/** Archive a finished session, or bring an archived one back. Only needs to
 *  read: it is the person's own list, as taking one out of the history is. */
export async function codeArchive(
    user: SessionUser,
    raw: unknown
): Promise<{ ok: boolean; error?: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "read")))
        return { ok: false, error: t("sessionLifecycle.errors.noAccess") };
    const parsed = sessionArchiveSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, error: t("sessionLifecycle.errors.invalid") };
    const archived = parsed.data.action === "archive";
    if (await lifecycle.setArchived(user.id, parsed.data.sessionId, archived)) return { ok: true };
    return {
        ok: false,
        error: archived
            ? t("sessionLifecycle.errors.archiveLive")
            : t("sessionLifecycle.errors.gone")
    };
}

const sessionIdQuery = z.object({ sessionId: z.string().trim().uuid() }).strict();

/** The children of one of the person's sessions. */
export async function codeChildren(
    user: SessionUser,
    raw: unknown
): Promise<{ rows: SessionListRow[] } | { error: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "read"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = sessionIdQuery.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.invalid") };
    const rows = await lifecycle.listChildSessions(
        user.id,
        parsed.data.sessionId,
        await stateLabel()
    );
    return rows ? { rows } : { error: t("sessionLifecycle.errors.gone") };
}

/** Interrupt, stop or archive a child session. */
export async function codeChildAction(
    user: SessionUser,
    raw: unknown
): Promise<{ ok: boolean; error?: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage")))
        return { ok: false, error: t("sessionLifecycle.errors.noAccess") };
    const parsed = sessionChildActionSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, error: t("sessionLifecycle.errors.invalid") };
    const result = await lifecycle.actOnChild(
        user.id,
        parsed.data.parentId,
        parsed.data.childId,
        parsed.data.action
    );
    if ("ok" in result) return { ok: true };
    return { ok: false, error: t(`sessionLifecycle.errors.child.${result.refusal}`) };
}

/** Send a message to one of the person's sessions, from another or from them. */
export async function codeSend(
    user: SessionUser,
    raw: unknown
): Promise<{ outcome?: "sent" | "queued" | "reopened"; error?: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = sessionSendSchema.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.invalid") };
    const result = await lifecycle.sendBetweenSessions(
        user.id,
        parsed.data.from,
        parsed.data.to,
        parsed.data.text,
        true
    );
    if ("outcome" in result) return { outcome: result.outcome };
    return { error: t(`sessionLifecycle.errors.send.${result.refusal}`) };
}

/** The webhooks of one of the person's sessions. */
export async function codeWebhooks(
    user: SessionUser,
    raw: unknown
): Promise<{ hooks: webhooks.SessionWebhookView[] } | { error: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = sessionIdQuery.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.invalid") };
    const hooks = await webhooks.listSessionWebhooks(user.id, parsed.data.sessionId);
    return hooks ? { hooks } : { error: t("sessionLifecycle.errors.gone") };
}

const webhookEditSchema = z.discriminatedUnion("action", [
    z
        .object({
            action: z.literal("create"),
            sessionId: z.string().trim().uuid(),
            name: z.string().trim().max(80).default("")
        })
        .strict(),
    z.object({ action: z.literal("revoke"), id: z.string().trim().uuid() }).strict()
]);

/** Create a webhook (its secret answered once) or revoke one. */
export async function codeWebhookEdit(
    user: SessionUser,
    raw: unknown
): Promise<{ hook?: webhooks.SessionWebhookView; secret?: string; ok?: boolean; error?: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = webhookEditSchema.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.invalid") };
    if (parsed.data.action === "revoke")
        return (await webhooks.revokeSessionWebhook(user.id, parsed.data.id))
            ? { ok: true }
            : { error: t("sessionLifecycle.errors.gone") };
    const made = await webhooks.createSessionWebhook(
        user.id,
        parsed.data.sessionId,
        parsed.data.name
    );
    if ("refusal" in made)
        return {
            error:
                made.refusal === "tooMany"
                    ? t("sessionLifecycle.errors.tooManyHooks", {
                          max: webhooks.WEBHOOKS_PER_SESSION
                      })
                    : t("sessionLifecycle.errors.gone")
        };
    return { hook: made.hook, secret: made.secret };
}

/** "My scheduled tasks", with the agents a fresh session may run. */
export async function codeSchedules(
    user: SessionUser
): Promise<
    | { schedules: PersonalScheduleView[]; agents: { id: string; label: string }[] }
    | { error: string }
> {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    // The open workspace's tasks; an organization this person left lists none.
    const shelf = agentShelf.agentShelfOrg(await agentShelf.openAgentShelf(user));
    const [rows, choices] = await Promise.all([
        shelf ? schedules.listPersonalSchedules(user.id, shelf.orgId) : [],
        agentChoicesFor(user.id)
    ]);
    return {
        schedules: rows,
        agents: choices.map((choice) => ({ id: choice.id, label: choice.label }))
    };
}

/** Save one of the person's tasks. */
export async function codeScheduleSave(
    user: SessionUser,
    raw: unknown
): Promise<{ schedule?: PersonalScheduleView; error?: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = personalScheduleInputSchema.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.scheduleInvalid") };
    // A task is saved on the open workspace, where this person's role there
    // lets them start the organization's agent work.
    const shelf = await agentShelf.openAgentShelf(user);
    if (!shelf.member || !shelf.canManage) return { error: t("sessionLifecycle.errors.noAccess") };
    const saved = await schedules.savePersonalSchedule(
        parsed.data,
        user.id,
        undefined,
        shelf.orgId
    );
    if ("refusal" in saved)
        return {
            error:
                saved.refusal === "tooMany"
                    ? t("sessionLifecycle.errors.schedule.tooMany", { max: PERSONAL_SCHEDULES_MAX })
                    : t(`sessionLifecycle.errors.schedule.${saved.refusal}`)
        };
    return { schedule: saved.view };
}

/** Switch, remove or fire one of the person's tasks. */
export async function codeScheduleAction(
    user: SessionUser,
    raw: unknown
): Promise<{ ok?: boolean; status?: PersonalRunStatus; error?: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = personalScheduleActionSchema.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.invalid") };
    const action = parsed.data;
    if (action.action === "delete")
        return (await schedules.deletePersonalSchedule(user.id, action.id))
            ? { ok: true }
            : { error: t("sessionLifecycle.errors.schedule.notFound") };
    if (action.action === "enable") {
        const result = await schedules.setPersonalScheduleEnabled(
            user.id,
            action.id,
            action.enabled
        );
        return "ok" in result
            ? { ok: true }
            : { error: t(`sessionLifecycle.errors.schedule.${result.refusal}`) };
    }
    const fired = await schedules.firePersonalScheduleNow(user.id, action.id);
    if ("refusal" in fired)
        return { error: t(`sessionLifecycle.errors.schedule.${fired.refusal}`) };
    return { ok: true, status: fired.status };
}

const runsQuery = z.object({ id: z.string().trim().uuid() }).strict();

/** One task's history. */
export async function codeScheduleRuns(
    user: SessionUser,
    raw: unknown
): Promise<{ runs: PersonalRunView[] } | { error: string }> {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = runsQuery.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.invalid") };
    const runs = await schedules.personalScheduleRuns(user.id, parsed.data.id);
    return runs ? { runs } : { error: t("sessionLifecycle.errors.schedule.notFound") };
}

/** One page of the person's inbox of scheduled runs. */
export async function codeScheduleInbox(user: SessionUser, raw: unknown) {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = inboxQuerySchema.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.invalid") };
    return inbox.scheduleInbox(user.id, parsed.data);
}

/** Mark runs read, unread, put away or back. */
export async function codeScheduleInboxChange(user: SessionUser, raw: unknown) {
    const t = await getTranslations("polar");
    if (!(await may(user, "manage"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = inboxActionSchema.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.invalid") };
    await inbox.changeInbox(user.id, parsed.data.action, parsed.data.ids);
    return { ok: true };
}

const optionsQuery = z
    .object({
        query: z.string().trim().max(100).optional().default(""),
        cursor: z.string().trim().max(200).optional(),
        /** Comma-separated: the sessions a picker is resolving by id. */
        ids: z.string().trim().max(400).optional(),
        /** A session not to offer: the one a message is sent from. */
        exclude: z.string().trim().uuid().optional()
    })
    .strict();

const OPTIONS_PAGE = 30;

/**
 * A page of the sessions this person started, searched by title in the
 * database: the picker a scheduled task or a message is pointed with.
 */
export async function codeSessionOptions(
    user: SessionUser,
    raw: unknown
): Promise<
    | { items: { id: string; name: string; detail: string }[]; next: string | null }
    | { error: string }
> {
    const t = await getTranslations("polar");
    if (!(await may(user, "read"))) return { error: t("sessionLifecycle.errors.noAccess") };
    const parsed = optionsQuery.safeParse(raw);
    if (!parsed.success) return { error: t("sessionLifecycle.errors.invalid") };
    const { query, cursor, exclude } = parsed.data;
    const ids = parsed.data.ids
        ?.split(",")
        .filter((id) => z.string().uuid().safeParse(id).success)
        .slice(0, 10);
    const after = cursor ? readSessionCursor(cursor) : null;
    const rows = await prisma.agentSession.findMany({
        where: {
            startedById: user.id,
            ...(ids ? { id: { in: ids } } : {}),
            ...(exclude ? { NOT: { id: exclude } } : {}),
            ...(query ? { title: { contains: query, mode: "insensitive" as const } } : {}),
            ...(after
                ? {
                      OR: [
                          { createdAt: { lt: after.at } },
                          { createdAt: after.at, id: { lt: after.id } }
                      ]
                  }
                : {})
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: OPTIONS_PAGE + 1,
        select: { id: true, title: true, createdAt: true, repo: { select: { repoFullName: true } } }
    });
    const page = rows.slice(0, OPTIONS_PAGE);
    const last = page.at(-1);
    return {
        items: page.map((row) => ({
            id: row.id,
            name: row.title,
            detail: row.repo?.repoFullName ?? ""
        })),
        next:
            rows.length > OPTIONS_PAGE && last
                ? sessionCursor({ id: last.id, createdAt: last.createdAt.toISOString() })
                : null
    };
}
