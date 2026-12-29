/**
 * Where one account stands, worked out from what actually happened to it.
 *
 * Nothing here is a new record: there is no strikes table and there should not
 * be one. A moderator taking a message down after a report is already written
 * down - it is the report row, settled as `removed`, naming the person who wrote
 * it - and a second table saying the same thing would be a second thing to keep
 * in step. The same goes for what is limiting somebody right now: a timeout is a
 * moment on their membership row and a ban is a row in a space's ban list, and
 * both are read here rather than copied anywhere.
 *
 * The ladder itself is `accountStanding` in core, which is pure. This is the
 * part that needs a database.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { activeSuspensions } from "@polaris/auth";
import { chatRestrictions } from "@/lib/chat/restrictions";
import { restrictionCatalog } from "@/lib/limits/catalog";
import {
    accountStanding,
    ACCOUNT_STANDING_WINDOW_DAYS,
    type AccountStanding
} from "@polaris/core";

/** Something in force against an account, as its owner is shown it. */
export interface AccountRestriction {
    /** `timeout` and `spam` end by themselves; `ban` does not. `spam` is the
     *  automatic restriction on reaching new people (`chat/spam-restriction`),
     *  and its `where` is how many people blocked or reported the account. */
    readonly kind: "timeout" | "ban" | "spam" | "app";
    /** The conversation or space it applies in, named the way its owner sees it. */
    readonly where: string;
    /** When it lifts, or null for one that does not lift on its own. */
    readonly until: Date | null;
    /** Why, where whoever decided said. */
    readonly reason?: string;
}

export interface AccountStandingView {
    readonly standing: AccountStanding;
    /** How many things of theirs were taken down inside the window. */
    readonly upheld: number;
    /** When the window this counts over began. */
    readonly since: Date;
    /** What is actually stopping them doing something, right now. Usually none:
     *  a step on the ladder is a record, and this is a restriction. */
    readonly restrictions: AccountRestriction[];
}

export async function accountStandingFor(userId: string): Promise<AccountStandingView> {
    const now = new Date();
    const since = new Date(now.getTime() - ACCOUNT_STANDING_WINDOW_DAYS * 24 * 60 * 60 * 1000);

    const [user, upheld, chat, apps] = await Promise.all([
        prisma.user.findUnique({ where: { id: userId }, select: { bannedAt: true } }),
        // Upheld rather than reported: anybody can report anything, and a
        // standing that moved on accusations is a standing anybody can push
        // somebody down. `removed` is a moderator having agreed.
        prisma.chatReport.count({
            where: { authorId: userId, status: "removed", handledAt: { gte: since } }
        }),
        chatRestrictions(userId, now),
        appSuspensionRestrictions(userId)
    ]);
    const restrictions = [...apps, ...chat];

    return {
        standing: accountStanding({ suspended: user?.bannedAt !== null && user?.bannedAt !== undefined, upheld }),
        upheld,
        since,
        restrictions
    };
}

/** The apps this account is suspended from, named in the reader's words. */
async function appSuspensionRestrictions(userId: string): Promise<AccountRestriction[]> {
    const rows = await activeSuspensions(userId);
    if (rows.length === 0) return [];
    const catalog = new Map((await restrictionCatalog()).map((entry) => [entry.app, entry]));
    return rows.map((row) => {
        const entry = catalog.get(row.app);
        const part = entry?.scopes.find((scope) => scope.id === row.scope)?.label;
        const name = entry?.name ?? row.app;
        return {
            kind: "app" as const,
            where: part ? `${name} - ${part}` : name,
            until: row.until,
            reason: row.reason
        };
    });
}
