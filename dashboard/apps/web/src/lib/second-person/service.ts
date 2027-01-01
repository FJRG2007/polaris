/**
 * A second administrator for changes that could hand somebody the instance.
 *
 * While it is on, such a change is not made on one person's word: `secondPerson`
 * keeps what was asked, tells the other administrators, and answers that it is
 * waiting. Another administrator, with a fresh proof of who they are, approves
 * it, and only then does it run, exactly as it was asked.
 *
 * What keeps one stolen administrator session from answering itself:
 *
 * - The person is the real one behind the session, never the account they are
 *   viewing as.
 * - An account another administrator reset, re-addressed or promoted in the last
 *   day cannot approve, so taking a colleague's account over is not a shortcut.
 * - Suspending every other administrator does not leave a change free to make:
 *   that only happens once they have been out for a day.
 *
 * An instance with nobody else to ask is not stuck: with no other administrator
 * at all, a change runs on its own, as it did before.
 *
 * Server-only.
 */

import * as kinds from "./kinds";
import { prisma } from "@polaris/db";
import { changeOf } from "./changes";
import { readSecondPerson } from "./settings";
import { readerWords } from "@/lib/i18n/reader-words";
import { recordAudit } from "@/lib/audit-service";
import { notify } from "@/lib/notifications/dispatch";
import { wordsFor } from "@/lib/notifications/notice-words";
import { resolveCondition } from "@/lib/notification-service";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** How long an account stays unable to approve after somebody else touched it. */
export const SETTLE_MS = DAY_MS;

/** How long a decided request is kept. The audit log has it for good. */
const KEEP_MS = 90 * DAY_MS;

/** Most requests one person may have waiting. */
const WAITING_MOST = 20;

const LISTED_MOST = 50;

/** What somebody else doing to an account means it may no longer be its owner's. */
const TAKEOVER_ACTIONS = [
    "user.password.reset-link",
    "user.password.reset-mail",
    "user.password.temporary",
    "user.email.change",
    "account.recovery.approved",
    "user.promote"
];

const HREF = "/admin/security#second-person";
const EVENT = "admin.change.approval";
const conditionOf = (id: string) => `second-person:${id}`;

export interface Administrator {
    id: string;
    /** Set while the session shows Polaris as another account. */
    viewingAs?: { actorId: string } | null | undefined;
}

export interface Approvers {
    /** Who can approve now. */
    able: string[];
    /** When the first of those who cannot yet will count, or stop counting. */
    settlesAt: Date | null;
}

/** Everybody but `userId` who could approve something of theirs. */
export async function approversBesides(userId: string, now = new Date()): Promise<Approvers> {
    const since = new Date(now.getTime() - SETTLE_MS);
    const others = await prisma.user.findMany({
        where: { isAdmin: true, id: { not: userId } },
        select: { id: true, bannedAt: true, disabledAt: true }
    });
    if (others.length === 0) return { able: [], settlesAt: null };
    const touched = await prisma.auditLog.findMany({
        where: {
            action: { in: TAKEOVER_ACTIONS },
            targetType: "user",
            targetId: { in: others.map((other) => other.id) },
            at: { gt: since }
        },
        select: { targetId: true, at: true },
        orderBy: { at: "asc" }
    });
    const touchedAt = new Map(touched.map((row) => [row.targetId, row.at]));
    const able: string[] = [];
    const settling: number[] = [];
    for (const other of others) {
        const out = [other.bannedAt, other.disabledAt].filter((at): at is Date => at !== null);
        const last = Math.max(0, ...out.map((at) => at.getTime()));
        const moved = touchedAt.get(other.id)?.getTime() ?? 0;
        if (last === 0 && moved === 0) able.push(other.id);
        else if (Math.max(last, moved) > since.getTime())
            settling.push(Math.max(last, moved) + SETTLE_MS);
    }
    return { able, settlesAt: settling.length > 0 ? new Date(Math.min(...settling)) : null };
}

/**
 * Null when the change may be made now; otherwise why it waits.
 *
 * Called by an action after everything it checks on its own, and right before it
 * would make the change. `input` is what `changeOf(kind).run` is given later.
 */
export async function secondPerson(
    admin: Administrator,
    kind: kinds.HeldKind,
    input: unknown
): Promise<kinds.HeldAnswer | null> {
    const settings = await readSecondPerson();
    if (!settings.enabled) return null;
    const t = await readerWords("admin");
    const refused = (error: string): kinds.HeldAnswer => ({ error, held: true });
    if (admin.viewingAs) return refused(t("secondPerson.errors.viewingAs"));

    const now = new Date();
    const { able, settlesAt } = await approversBesides(admin.id, now);
    if (able.length === 0) {
        if (!settlesAt) return null;
        const hours = Math.max(1, Math.ceil((settlesAt.getTime() - now.getTime()) / HOUR_MS));
        return refused(t("secondPerson.errors.nobodyYet", { hours }));
    }

    const change = changeOf(kind);
    const parsed = change.input.parse(input);
    const before = await change.state(parsed);
    if (!before) return refused(t("secondPerson.errors.gone"));
    const asked = { kind, input: kinds.stable(parsed), before: kinds.stable(before) };
    const waiting = await prisma.heldChange.findMany({
        where: { requestedById: admin.id, status: "pending", expiresAt: { gt: now } },
        select: { kind: true, input: true, before: true },
        take: WAITING_MOST
    });
    if (
        waiting.some(
            (row) =>
                row.kind === asked.kind && row.input === asked.input && row.before === asked.before
        )
    )
        return refused(t("secondPerson.alreadyAsked"));
    if (waiting.length >= WAITING_MOST) return refused(t("secondPerson.errors.tooMany"));

    const userId = change.userOf?.(parsed) ?? null;
    const [requester, row] = await Promise.all([
        prisma.user.findUnique({ where: { id: admin.id }, select: { name: true } }),
        prisma.heldChange.create({
            data: {
                ...asked,
                requestedById: admin.id,
                targetUserId: userId,
                targetLabel: typeof before.email === "string" ? before.email : null,
                expiresAt: new Date(now.getTime() + settings.hours * HOUR_MS)
            },
            select: { id: true, targetLabel: true }
        }),
        prisma.heldChange.deleteMany({
            where: { createdAt: { lt: new Date(now.getTime() - KEEP_MS) } }
        })
    ]);
    await recordAudit({
        actorId: admin.id,
        action: "change.requested",
        ...(userId ? { targetType: "user", targetId: userId } : {}),
        metadata: { change: kind, request: row.id }
    });
    await Promise.all(
        able.map(async (id) => {
            const words = await wordsFor(id, "notices");
            await notify({
                userId: id,
                event: EVENT,
                title: words("secondPerson.askedTitle", { name: requester?.name ?? "" }),
                body: words(`secondPerson.kinds.${kinds.KIND_KEYS[kind]}`, {
                    account: row.targetLabel ?? ""
                }),
                href: HREF,
                actionRequired: true,
                condition: conditionOf(row.id)
            }).catch(() => undefined);
        })
    );
    return refused(t("secondPerson.asked"));
}

/** The setting, who could approve, and the requests: those waiting first. */
export async function secondPersonState(readerId: string): Promise<kinds.SecondPersonState> {
    const now = new Date();
    const [settings, { able }, waiting, decided] = await Promise.all([
        readSecondPerson(),
        approversBesides(readerId, now),
        prisma.heldChange.findMany({
            where: { status: "pending", expiresAt: { gt: now } },
            orderBy: { createdAt: "desc" },
            take: LISTED_MOST
        }),
        prisma.heldChange.findMany({
            where: { OR: [{ status: { not: "pending" } }, { expiresAt: { lte: now } }] },
            orderBy: { createdAt: "desc" },
            take: 10
        })
    ]);
    const rows = [...waiting, ...decided];
    const people = await prisma.user.findMany({
        where: {
            id: {
                in: [
                    ...new Set(
                        rows.flatMap((row) =>
                            row.decidedById
                                ? [row.requestedById, row.decidedById]
                                : [row.requestedById]
                        )
                    )
                ]
            }
        },
        select: { id: true, name: true, email: true }
    });
    const nameOf = new Map(people.map((person) => [person.id, person.name || person.email]));
    return {
        settings,
        approvers: able.length,
        changes: rows.flatMap((row): kinds.HeldChangeView[] => {
            if (!kinds.isHeldKind(row.kind)) return [];
            const change = changeOf(row.kind);
            const parsed = change.input.safeParse(JSON.parse(row.input));
            const expired = row.status === "pending" && row.expiresAt <= now;
            return [
                {
                    id: row.id,
                    kind: row.kind,
                    status: expired ? "expired" : (row.status as kinds.HeldStatus),
                    target: row.targetLabel,
                    details:
                        change.after && parsed.success
                            ? kinds.differences(
                                  JSON.parse(row.before) as Record<string, unknown>,
                                  change.after(parsed.data)
                              )
                            : [],
                    requestedBy: nameOf.get(row.requestedById) ?? "",
                    own: row.requestedById === readerId,
                    decidedBy: row.decidedById ? (nameOf.get(row.decidedById) ?? null) : null,
                    createdAt: row.createdAt.toISOString(),
                    expiresAt: row.expiresAt.toISOString(),
                    decidedAt: row.decidedAt?.toISOString() ?? null,
                    error: row.error
                }
            ];
        })
    };
}

/** Close a request once, whoever gets there first. */
async function close(
    id: string,
    status: kinds.HeldStatus,
    decidedById: string,
    who: { requestedById?: string | { not: string } }
): Promise<boolean> {
    const done = await prisma.heldChange.updateMany({
        where: { id, status: "pending", expiresAt: { gt: new Date() }, ...who },
        data: { status, decidedById, decidedAt: new Date() }
    });
    return done.count === 1;
}

/** Take back what one asked for. */
export async function withdrawChange(
    admin: Administrator,
    id: string
): Promise<{ error?: string }> {
    const t = await readerWords("admin");
    if (admin.viewingAs) return { error: t("secondPerson.errors.viewingAs") };
    if (!(await close(id, "withdrawn", admin.id, { requestedById: admin.id })))
        return { error: t("secondPerson.errors.decided") };
    await resolveCondition(conditionOf(id));
    await recordAudit({
        actorId: admin.id,
        action: "change.withdrawn",
        metadata: { request: id }
    });
    return {};
}

/** Approve and make somebody else's change, or refuse it. */
export async function decideChange(
    admin: Administrator,
    id: string,
    approve: boolean
): Promise<{ error?: string }> {
    const t = await readerWords("admin");
    if (admin.viewingAs) return { error: t("secondPerson.errors.viewingAs") };
    const row = await prisma.heldChange.findUnique({ where: { id } });
    if (!row || !kinds.isHeldKind(row.kind) || row.status !== "pending")
        return { error: t("secondPerson.errors.decided") };
    if (row.requestedById === admin.id) return { error: t("secondPerson.errors.own") };
    if (approve && !(await approversBesides(row.requestedById)).able.includes(admin.id))
        return { error: t("secondPerson.errors.tooRecent") };
    const kind = row.kind;
    const others = { requestedById: { not: admin.id } };

    const finish = async (status: "approved" | "rejected" | "outdated" | "failed") => {
        await resolveCondition(conditionOf(id));
        await recordAudit({
            actorId: admin.id,
            action: `change.${status}`,
            ...(row.targetUserId ? { targetType: "user", targetId: row.targetUserId } : {}),
            metadata: { change: kind, request: id, requestedBy: row.requestedById }
        });
        const words = await wordsFor(row.requestedById, "notices");
        await notify({
            userId: row.requestedById,
            event: EVENT,
            level: status === "approved" ? "success" : "warning",
            title: words(`secondPerson.${status}Title`),
            body: words(`secondPerson.kinds.${kinds.KIND_KEYS[kind]}`, {
                account: row.targetLabel ?? ""
            }),
            href: HREF
        }).catch(() => undefined);
    };

    if (!approve) {
        if (!(await close(id, "rejected", admin.id, others)))
            return { error: t("secondPerson.errors.decided") };
        await finish("rejected");
        return {};
    }

    const change = changeOf(kind);
    const input = change.input.safeParse(JSON.parse(row.input));
    const [requester, state] = await Promise.all([
        prisma.user.findFirst({
            where: { id: row.requestedById, isAdmin: true, bannedAt: null, disabledAt: null },
            select: { id: true }
        }),
        input.success ? change.state(input.data) : null
    ]);
    if (!input.success || !requester || !state || kinds.stable(state) !== row.before) {
        if (!(await close(id, "outdated", admin.id, others)))
            return { error: t("secondPerson.errors.decided") };
        await finish("outdated");
        return { error: t("secondPerson.errors.outdated") };
    }

    // Claimed before it runs, so two approvals at once make it once.
    if (!(await close(id, "approved", admin.id, others)))
        return { error: t("secondPerson.errors.decided") };
    let error: string | undefined;
    try {
        error = (await change.run(row.requestedById, input.data)).error;
    } catch (caught) {
        console.error("second person: an approved change failed", caught);
        error = t("secondPerson.errors.failed");
    }
    if (error)
        await prisma.heldChange.update({ where: { id }, data: { status: "failed", error } });
    await finish(error ? "failed" : "approved");
    return error ? { error } : {};
}
