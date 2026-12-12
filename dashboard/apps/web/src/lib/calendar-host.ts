/**
 * What the Calendar app needs from the dashboard beyond what other apps take:
 * the outside accounts people link for it, a way to seal a server password, a
 * fetch that is safe to point at an address somebody typed, the people and
 * teams it shares with and invites, the tasks it shows, and mail that can carry
 * an invitation.
 *
 * Each function is one of the dashboard's own services narrowed to the question
 * the app asks, so `lib/app-host/server.ts` can hand it over without handing the
 * app the whole module behind it.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import { loadEnv } from "@polaris/config";
import { prisma, VISIBLE_USER } from "@polaris/db";
import { CredentialDecryptError, decryptSecret, encryptSecret } from "@polaris/storage";
import { getConnection, listConnections, readCredential } from "@/lib/connections/store";
import {
    GOOGLE_CALENDAR_SCOPE,
    GOOGLE_TASKS_SCOPE,
    GoogleAuthExpiredError,
    getGoogleOAuthClient,
    googleAccessToken
} from "@/lib/google-calendar/service";
import {
    MICROSOFT_CALENDAR_SCOPES,
    MicrosoftAuthExpiredError,
    getMicrosoftOAuthClient,
    microsoftAccessToken
} from "@/lib/connections/microsoft";
import { sendAuthEmail } from "@/lib/auth-mail";
import { sendSms, smsAvailable } from "@/lib/notifications/sms-service";
import { configuredRequest } from "@/lib/safe-fetch";
import type { EmailMessage } from "@/lib/mail/types";
import { resolveDisplayPreferencesFor } from "@/lib/display-prefs-service";
import {
    accountsByIdInReach,
    searchAccounts,
    type AccountCandidate
} from "@/lib/rich-text/mention-service";

/** The providers a calendar can be linked from through a linked account. */
export type CalendarLinkProvider = "google" | "microsoft";

/** One outside account somebody linked, as the Calendar's accounts screen needs it. */
export interface CalendarLink {
    readonly id: string;
    readonly provider: CalendarLinkProvider;
    readonly label: string;
    /** Whether it was granted reading and writing calendars. A link made for
     *  something else (a backup, mail) reaches everything but the calendars and
     *  has to be authorized again for them. */
    readonly grantsCalendar: boolean;
    /** Whether its tasks can be shown beside the calendars. A Google account
     *  linked before tasks were asked for has to grant them; Microsoft has no
     *  tasks here, so it never lacks them. */
    readonly grantsTasks: boolean;
}

/** The scope that decides whether a link reaches calendars, by provider. */
const CALENDAR_SCOPE: Record<CalendarLinkProvider, string> = {
    google: GOOGLE_CALENDAR_SCOPE,
    microsoft: "Calendars.ReadWrite"
};

/** Whether a granted scope string holds this scope. */
function holds(scope: string, wanted: string): boolean {
    return scope
        .split(/\s+/)
        .some((granted) => granted === wanted || granted.endsWith(`/${wanted}`));
}

/** Whether a granted scope string carries calendar read and write access. */
export function grantsCalendar(provider: CalendarLinkProvider, scope: string): boolean {
    return holds(scope, CALENDAR_SCOPE[provider]);
}

/** Whether a granted scope string carries the account's tasks. */
export function grantsTasks(provider: CalendarLinkProvider, scope: string): boolean {
    return provider !== "google" || holds(scope, GOOGLE_TASKS_SCOPE);
}

/** Every Google and Microsoft account this person linked. */
export async function listCalendarLinks(userId: string): Promise<CalendarLink[]> {
    const links = await Promise.all(
        (["google", "microsoft"] as const).map(async (provider) =>
            (await listConnections(userId, provider))
                .filter((link) => link.method === "oauth")
                .map((link) => ({
                    id: link.id,
                    provider,
                    label: link.label,
                    grantsCalendar: grantsCalendar(provider, link.scope),
                    grantsTasks: grantsTasks(provider, link.scope)
                }))
        )
    );
    return links.flat();
}

/** Where somebody starts linking an account for their calendars. */
export async function calendarLinkUrl(provider: CalendarLinkProvider): Promise<string> {
    return `/api/connections/${provider}/link?scope=calendar`;
}

/**
 * Whether linking this provider can work for this person right now - the same
 * question the link route asks before it sends anybody anywhere. Without the
 * operator's OAuth application there is no consent screen to reach, so the
 * Calendar says what is missing instead of offering a button that bounces.
 */
export async function calendarLinkAvailable(
    provider: CalendarLinkProvider,
    options: { admin: boolean }
): Promise<boolean> {
    const { connectionLinkAvailable } = await import("@/lib/connections/oauth");
    return connectionLinkAvailable(provider, { admin: options.admin });
}

/** The Cloud project number of the operator's Google OAuth client, when its id
 *  names one: where a switched-off API is turned on while nothing better is known. */
export async function googleClientProject(): Promise<string | null> {
    const { getGoogleOAuthClient } = await import("@/lib/google-calendar/service");
    const { projectFromGoogleClientId } = await import("@polaris/core");
    const client = await getGoogleOAuthClient();
    return client ? projectFromGoogleClientId(client.clientId) : null;
}

/**
 * The link stopped being accepted - revoked, a changed password, or never
 * granted calendars. The app says "connect it again" rather than an error.
 */
export class CalendarLinkExpiredError extends Error {
    constructor() {
        super("The linked account needs authorizing again.");
        this.name = "CalendarLinkExpiredError";
    }
}

/**
 * A fresh access token for one of this person's links, minted for calendars.
 *
 * Refuses a link that is not theirs: the id comes from a row the app stored, and
 * a row is not proof of whose account it is.
 */
export async function calendarAccessToken(userId: string, connectionId: string): Promise<string> {
    const link = await getConnection(userId, connectionId);
    if (!link || (link.provider !== "google" && link.provider !== "microsoft")) {
        throw new CalendarLinkExpiredError();
    }
    const refreshToken = (await readCredential(connectionId))?.refreshToken;
    if (!refreshToken) throw new CalendarLinkExpiredError();
    try {
        if (link.provider === "google") {
            const client = await getGoogleOAuthClient();
            if (!client) throw new CalendarLinkExpiredError();
            return await googleAccessToken(client, refreshToken);
        }
        const client = await getMicrosoftOAuthClient();
        if (!client) throw new CalendarLinkExpiredError();
        return await microsoftAccessToken(
            client,
            refreshToken,
            MICROSOFT_CALENDAR_SCOPES.filter((scope) => scope !== "openid" && scope !== "email")
        );
    } catch (caught) {
        if (
            caught instanceof GoogleAuthExpiredError ||
            caught instanceof MicrosoftAuthExpiredError
        ) {
            throw new CalendarLinkExpiredError();
        }
        throw caught;
    }
}

/** A secret sealed under the instance master key, as three columns. */
export interface SealedSecret {
    readonly encryptedSecret: Buffer;
    readonly secretNonce: Buffer;
    readonly secretKeyId: string;
}

/** Seal a CalDAV app password for storing. */
export async function sealCalendarSecret(secret: string): Promise<SealedSecret> {
    const blob = encryptSecret(secret, loadEnv().POLARIS_MASTER_KEY);
    return { encryptedSecret: blob.ciphertext, secretNonce: blob.nonce, secretKeyId: blob.keyId };
}

/** The stored password, or null when there is none or the master key it was
 *  sealed under is gone - which reads as "enter it again", like every other
 *  credential in Polaris. */
export async function openCalendarSecret(sealed: {
    readonly encryptedSecret: Uint8Array | null;
    readonly secretNonce: Uint8Array | null;
    readonly secretKeyId: string | null;
}): Promise<string | null> {
    if (!sealed.encryptedSecret || !sealed.secretNonce) return null;
    try {
        return decryptSecret(
            {
                ciphertext: Buffer.from(sealed.encryptedSecret),
                nonce: Buffer.from(sealed.secretNonce),
                keyId: sealed.secretKeyId ?? ""
            },
            loadEnv().POLARIS_MASTER_KEY
        );
    } catch (caught) {
        if (caught instanceof CredentialDecryptError) return null;
        throw caught;
    }
}

/**
 * A request to a calendar server or feed somebody configured.
 *
 * Public addresses only, unless whoever configured it administers this Polaris:
 * a CalDAV server on the operator's own network is an ordinary thing to link,
 * and letting any member point Polaris at the LAN would make the calendar a way
 * to probe it.
 */
export async function calendarFetch(
    url: string,
    init: RequestInit & { timeoutMs?: number },
    options: { allowPrivate: boolean }
): Promise<Response> {
    return configuredRequest(url, init, options);
}

/** One Polaris account, as an attendee or a sharee is drawn. */
export interface CalendarPerson {
    readonly id: string;
    readonly name: string;
    readonly email: string;
    readonly username: string | null;
}

/** Accounts by id. Hidden and deleted accounts are left out. */
export async function peopleByIds(ids: readonly string[]): Promise<CalendarPerson[]> {
    if (ids.length === 0) return [];
    return prisma.user.findMany({
        where: { id: { in: [...new Set(ids)] }, ...VISIBLE_USER },
        select: { id: true, name: true, email: true, username: true }
    });
}

/**
 * The accounts that own these addresses - their main address or any address
 * they added and proved. Used to deliver an invitation inside Polaris rather
 * than by mail; never shown to the organizer.
 */
export async function accountsByEmail(
    emails: readonly string[]
): Promise<{ id: string; email: string }[]> {
    const wanted = [...new Set(emails.map((email) => email.trim().toLowerCase()))].filter(Boolean);
    if (wanted.length === 0) return [];
    const [primary, extra] = await Promise.all([
        prisma.user.findMany({
            where: { email: { in: wanted }, ...VISIBLE_USER },
            select: { id: true, email: true }
        }),
        prisma.userEmail.findMany({
            where: { email: { in: wanted }, verifiedAt: { not: null }, user: VISIBLE_USER },
            select: { userId: true, email: true }
        })
    ]);
    return [
        ...primary.map((row) => ({ id: row.id, email: row.email.toLowerCase() })),
        ...extra.map((row) => ({ id: row.userId, email: row.email.toLowerCase() }))
    ];
}

/** People this account may pick, by the same reach as every other picker. */
export async function searchPeople(
    actor: { id: string; isAdmin: boolean },
    query: string
): Promise<AccountCandidate[]> {
    return searchAccounts(actor, query);
}

/** Which of these accounts this one may pick, by the same reach as the search
 *  above, asked by id in one question. */
export async function peopleInReach(
    actor: { id: string; isAdmin: boolean },
    ids: readonly string[]
): Promise<string[]> {
    return (await accountsByIdInReach(actor, ids)).map((candidate) => candidate.id);
}

/** One team, as a share target. */
export interface CalendarTeam {
    readonly id: string;
    readonly name: string;
    readonly orgName: string;
}

/** The teams this account is in - the ones it may share a calendar with. */
export async function teamsOf(userId: string): Promise<CalendarTeam[]> {
    const rows = await prisma.teamMember.findMany({
        where: { userId },
        select: { team: { select: { id: true, name: true, org: { select: { name: true } } } } }
    });
    return rows.map((row) => ({
        id: row.team.id,
        name: row.team.name,
        orgName: row.team.org.name
    }));
}

/** Who is on a team, for a share or an invitation to it. */
export async function teamMemberIds(teamId: string): Promise<string[]> {
    const rows = await prisma.teamMember.findMany({ where: { teamId }, select: { userId: true } });
    return rows.map((row) => row.userId);
}

/** The teams an account is on, for reading a calendar shared with one of them. */
export async function teamIdsOf(userId: string): Promise<string[]> {
    const rows = await prisma.teamMember.findMany({ where: { userId }, select: { teamId: true } });
    return rows.map((row) => row.teamId);
}

/** The zone an account's dates are drawn in: the one it chose, else the one its
 *  browser last reported, else "auto". */
export async function displayTimeZone(userId: string): Promise<string> {
    return (await resolveDisplayPreferencesFor(userId)).timeZone;
}

/**
 * Send one message through the instance's mail channel, the one sign-in codes
 * and notifications leave by. An error string when there is no channel or it
 * refused - the caller records it and tells the organizer, since an invitation
 * that never left is worth knowing about.
 */
export async function sendCalendarEmail(message: EmailMessage): Promise<{ error?: string }> {
    return sendAuthEmail(message, { kind: "calendar" });
}

/** Whether an account has a text-message sender that works, for a booking page
 *  that offers reminders by text. */
export async function calendarSmsAvailable(ownerId: string): Promise<boolean> {
    return smsAvailable(ownerId);
}

/** Send one text through the account's own SMS sender: a booking page's
 *  reminder goes out through its owner's. An error string when it did not go. */
export async function sendCalendarSms(
    ownerId: string,
    to: string,
    text: string
): Promise<{ error?: string }> {
    // A booking page's guest, who has no account here to check a receipt with.
    return sendSms(ownerId, to, text, null);
}

/** One Tasks task, as the calendar draws it. */
export interface CalendarTask {
    readonly id: string;
    readonly name: string;
    readonly reference: string;
    readonly due: string | null;
    readonly timed: boolean;
    readonly done: boolean;
    readonly listName: string;
    /** Its status, as Tasks draws its round mark. */
    readonly statusType: core.TaskStatusType;
    readonly statusColor: string;
    readonly statusName: string;
}

/**
 * The Tasks work assigned to this account: with a due date inside the window,
 * or with none at all for the unscheduled panel. Only what is assigned to them -
 * a calendar is somebody's own day, and every task they can see would bury it.
 */
export async function assignedTasks(
    userId: string,
    window: { from: Date; to: Date } | "unscheduled",
    limit = 500
): Promise<CalendarTask[]> {
    const rows = await prisma.task.findMany({
        where: {
            archived: false,
            assignees: { some: { userId } },
            ...(window === "unscheduled"
                ? { dueDate: null, completedAt: null }
                : { dueDate: { gte: window.from, lt: window.to } })
        },
        select: TASK_SELECT,
        orderBy: { dueDate: "asc" },
        take: limit
    });
    return rows.map(toCalendarTask);
}

const TASK_SELECT = {
    id: true,
    name: true,
    number: true,
    dueDate: true,
    timed: true,
    completedAt: true,
    list: { select: { name: true } },
    space: { select: { prefix: true } },
    status: { select: { type: true, color: true, name: true } }
} as const;

function toCalendarTask(row: {
    id: string;
    name: string;
    number: number;
    dueDate: Date | null;
    timed: boolean;
    completedAt: Date | null;
    list: { name: string };
    space: { prefix: string };
    status: { type: string; color: string; name: string } | null;
}): CalendarTask {
    return {
        id: row.id,
        name: row.name,
        reference: `${row.space.prefix}-${row.number}`,
        due: row.dueDate?.toISOString() ?? null,
        timed: row.timed,
        done: row.completedAt !== null,
        listName: row.list.name,
        statusType: statusTypeOf(row.status?.type, row.completedAt !== null),
        statusColor: row.status?.color ?? DEFAULT_STATUS_COLOR,
        statusName: row.status?.name ?? ""
    };
}

/**
 * Some tasks by id, as far as this account may read them in Tasks: one gone,
 * archived or not theirs to see is left out. For another app that keeps a
 * link to tasks (a CRM record's), in the order the ids were given.
 */
export async function tasksByIds(
    actor: { id: string; isAdmin: boolean },
    ids: readonly string[]
): Promise<CalendarTask[]> {
    if (ids.length === 0) return [];
    const { userHasPermission } = await import("@polaris/auth");
    if (!actor.isAdmin && !(await userHasPermission(actor.id, "tasks.read"))) return [];
    const access = await import("@/lib/tasks/access");
    const scope = await access.visibleScope(actor);
    const rows = await prisma.task.findMany({
        where: {
            AND: [{ id: { in: ids.slice(0, 200) }, archived: false }, access.scopeTaskWhere(scope)]
        },
        select: TASK_SELECT
    });
    const found = new Map(rows.map((row) => [row.id, toCalendarTask(row)]));
    return ids.flatMap((id) => found.get(id) ?? []);
}

/** A stored status kind, or - for a task with none, or one that does not read -
 *  the kind its completion says. */
function statusTypeOf(type: string | undefined, done: boolean): core.TaskStatusType {
    if (type && core.isTaskStatusType(type)) return type;
    return done ? "done" : "open";
}

/** What a task with no status of its own is drawn in: Tasks' own default. */
const DEFAULT_STATUS_COLOR = "#64748b";

/**
 * Tick a task off, or back, from the calendar - as its round mark does in
 * Tasks: to the first done status of its space, or back to the first not
 * started one. Through the Tasks service, so history, automations and
 * watchers see it as a change made on the task. A space with no status to
 * move it to answers with the reason, in the reader's words.
 */
export async function setTaskDone(
    actor: { id: string; isAdmin: boolean },
    taskId: string,
    done: boolean
): Promise<{ refused?: string }> {
    const access = await import("@/lib/tasks/access");
    const { readerWords } = await import("@/lib/i18n/reader-words");
    const tasks = await import("@/lib/tasks/task-service");
    await access.requireTask(actor, taskId, "member");
    const task = await prisma.task.findUnique({ where: { id: taskId }, select: { spaceId: true } });
    if (!task) return { refused: (await readerWords("tasks"))("refusals.taskGone") };
    const statuses = await prisma.taskStatus.findMany({
        where: { spaceId: task.spaceId },
        select: { id: true, type: true },
        orderBy: { order: "asc" }
    });
    const target = statuses.find((status) =>
        done ? status.type === "done" : status.type === "open"
    );
    if (!target)
        return {
            refused: (await readerWords("tasks"))(
                done ? "refusals.noDoneStatus" : "refusals.noOpenStatus"
            )
        };
    await tasks.updateTask(actor.id, { taskId, statusId: target.id });
    return {};
}

/**
 * Give a task a due date (or take it away), as somebody who may change it.
 * Goes through the Tasks service, so its history, automations and watchers see
 * the change exactly as if it was made on the task.
 */
export async function scheduleTask(
    actor: { id: string; isAdmin: boolean },
    taskId: string,
    due: { at: string; timed: boolean } | null
): Promise<void> {
    const access = await import("@/lib/tasks/access");
    const tasks = await import("@/lib/tasks/task-service");
    await access.requireTask(actor, taskId, "member");
    await tasks.updateTask(actor.id, {
        taskId,
        dueDate: due?.at ?? null,
        ...(due ? { timed: due.timed } : {})
    });
}

/** A Tasks list somebody may create work in, as the calendar offers it. */
export interface CalendarTaskList {
    readonly id: string;
    readonly name: string;
    readonly spaceName: string;
}

/**
 * The Tasks lists this account may add work to - member or better on the list's
 * branch - or null when it may not create tasks at all. One read of the same
 * tree the Tasks sidebar draws, so a folder grant reaches exactly what it
 * reaches there.
 */
export async function taskListsFor(actor: {
    id: string;
    isAdmin: boolean;
}): Promise<CalendarTaskList[] | null> {
    const { userHasPermission } = await import("@polaris/auth");
    if (!actor.isAdmin && !(await userHasPermission(actor.id, "tasks.manage"))) return null;
    const access = await import("@/lib/tasks/access");
    const spaces = await import("@/lib/tasks/space-service");
    const core = await import("@polaris/core");
    const tree = await spaces.listSpaceTree(
        actor.id,
        await access.visibleScope(actor),
        actor.isAdmin
    );
    const writes = (role: string) =>
        role === "owner" ||
        core.spaceRoleAtLeast(role as Parameters<typeof core.spaceRoleAtLeast>[0], "member");
    return tree.flatMap((space) => [
        ...(writes(space.role) ? space.lists : []).map((list) => ({
            id: list.id,
            name: list.name,
            spaceName: space.name
        })),
        ...space.folders
            .filter((folder) => writes(folder.role))
            .flatMap((folder) =>
                folder.lists.map((list) => ({
                    id: list.id,
                    name: list.name,
                    spaceName: space.name
                }))
            )
    ]);
}

/**
 * Create a Tasks task due at a moment, assigned to whoever made it so it shows
 * on their calendar. Goes through the Tasks service and its access rules, so
 * numbering, history, automations and the live boards see it as their own. A
 * refusal (the list is gone, no longer theirs to add to) comes back in the
 * reader's words rather than as an error.
 */
export async function createDueTask(
    actor: { id: string; isAdmin: boolean },
    input: { listId: string; name: string; due?: { at: string; timed: boolean } | null }
): Promise<{ id: string; reference: string } | { refused: string }> {
    const { userHasPermission } = await import("@polaris/auth");
    const access = await import("@/lib/tasks/access");
    const { TaskRefusal } = await import("@/lib/tasks/refusal");
    const { readerWords } = await import("@/lib/i18n/reader-words");
    const core = await import("@polaris/core");
    const tasks = await import("@/lib/tasks/task-service");
    const { publishTaskChange } = await import("@/lib/tasks/live");
    try {
        if (!actor.isAdmin && !(await userHasPermission(actor.id, "tasks.manage")))
            throw new access.TaskAccessError();
        const { spaceId } = await access.requireList(actor, input.listId, "member");
        const created = await tasks.createTask(
            actor.id,
            spaceId,
            core.taskCreateSchema.parse({
                listId: input.listId,
                name: input.name,
                dueDate: input.due?.at ?? null,
                timed: input.due?.timed ?? false,
                assigneeIds: [actor.id]
            })
        );
        publishTaskChange({ spaceId, actorId: actor.id });
        return created;
    } catch (caught) {
        if (caught instanceof TaskRefusal)
            return { refused: (await readerWords("tasks"))(caught.key, caught.params) };
        throw caught;
    }
}

/**
 * A Polaris meeting link for an event - Nextcloud's "add a Talk room", Google's
 * Meet link. Only for somebody allowed to hand out meeting links, and only
 * while calls work on this Polaris; otherwise the reason, in the reader's words,
 * so the editor can say why the button did nothing.
 */
export async function createMeetingLink(
    userId: string,
    input: { title: string; scheduledAt: Date | null }
): Promise<{ link: string } | { refused: string }> {
    const { userHasPermission } = await import("@polaris/auth");
    const calls = await import("@/lib/chat/call-server");
    const meetings = await import("@/lib/chat/meetings");
    const { readerWords } = await import("@/lib/i18n/reader-words");
    const allowed =
        (await userHasPermission(userId, "chat.use")) &&
        (await userHasPermission(userId, "chat.meetings"));
    const admin = await prisma.user.findUnique({
        where: { id: userId },
        select: { isAdmin: true }
    });
    if (!allowed && !admin?.isAdmin)
        return { refused: (await readerWords("api"))("refusals.calendar.noMeetings") };
    const off = await calls.callsUnavailable();
    if (off) return { refused: off };
    const created = await meetings.createMeeting(
        { id: userId },
        {
            title: input.title,
            scheduledAt: input.scheduledAt,
            approveGuests: false,
            requireAccount: false
        }
    );
    const { appBaseUrl } = await import("@/lib/domain-service");
    return { link: `${await appBaseUrl()}/m/${created.guestToken}` };
}

/**
 * The photo of a booking page's host, for a page anybody may open: their
 * avatar address when their privacy settings show it to somebody who is not
 * signed in, else null - the page then draws their initials. Asked as the
 * anonymous viewer, so a page never shows more than the profile would.
 */
export async function publicAvatar(userId: string): Promise<string | null> {
    const { maySee } = await import("@/lib/privacy-service");
    const { avatarUrl } = await import("@/lib/avatar-url");
    return (await maySee(userId, "avatar", { id: "", isAdmin: false })) ? avatarUrl(userId) : null;
}

/** The Polaris account the caller is signed in with, or null: a public page
 *  uses it to fill in who is booking and to warn about their own busy time. */
export async function signedInPerson(): Promise<{ id: string; name: string; email: string } | null> {
    const { guardedUser } = await import("@/lib/session");
    const user = await guardedUser({ touch: false }).catch(() => null);
    return user ? { id: user.id, name: user.name, email: user.email } : null;
}

/**
 * Whether a visitor booking a page passes the instance's reputation checks:
 * their address through Dymo's email verification and their IP through the
 * same check every other public form makes. Allowed whenever a check cannot
 * be made - no integration, no key, the provider unreachable.
 */
export async function bookerAllowed(
    email: string,
    ip: string | undefined
): Promise<{ allowed: boolean; reason?: string }> {
    const { dymoEmailAllowed, dymoIpAllowed } = await import("@/lib/dymo-service");
    const [byIp, byEmail] = await Promise.all([dymoIpAllowed(ip), dymoEmailAllowed(email)]);
    if (!byIp.allowed) return byIp;
    return byEmail;
}
