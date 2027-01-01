"use server";

/**
 * Polar settings > Rules > External checks. An organization's or the whole
 * instance's; a person's own list has none.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { requireUser } from "@/lib/session";
import * as checks from "@/lib/polar/checkpoints/store";
import { testCheck } from "@/lib/polar/checkpoints/gate";
import * as events from "@/lib/polar/checkpoints/events";
import { checkInputSchema } from "@/lib/polar/checkpoints/schema";
import { rulesScope, RulesAccessError } from "@/lib/polar/rules/access";
import { done, fail, guarded, type RulesResult } from "@/lib/polar/rules/result";

const id = z.string().uuid();

async function checksScope(input: unknown, write: boolean) {
    const user = await requireUser();
    const scope = await rulesScope(user, input, write);
    if (scope.level === "user") throw new RulesAccessError();
    return { user, scope };
}

export interface ChecksPage {
    checks: checks.CheckView[];
    teams: Array<{ id: string; label: string }>;
}

export async function checksPageAction(input: unknown): Promise<RulesResult<ChecksPage>> {
    return guarded(async () => {
        const { scope } = await checksScope(input, false);
        const [list, teams] = await Promise.all([
            checks.listChecks(scope),
            prisma.team.findMany({
                where: scope.level === "org" ? { orgId: scope.ownerId } : {},
                select: { id: true, name: true },
                orderBy: { name: "asc" },
                take: 200
            })
        ]);
        return done({ checks: list, teams: teams.map((team) => ({ id: team.id, label: team.name })) });
    });
}

export type SavedCheck = { saved: true; secret: string | null } | { saved: false; reason: "address" | "teams" };

export async function saveCheckAction(
    input: unknown,
    checkId: string | null,
    value: unknown
): Promise<RulesResult<SavedCheck>> {
    return guarded(async () => {
        const { user, scope } = await checksScope(input, true);
        const parsed = checkInputSchema.parse(value);
        const result = await checks.saveCheck(scope, checkId === null ? null : id.parse(checkId), parsed, user.id);
        if (result.ok) return done<SavedCheck>({ saved: true, secret: result.secret });
        if (result.reason === "full") return fail("full");
        if (result.reason === "missing") return fail("stale");
        return done<SavedCheck>({ saved: false, reason: result.reason });
    });
}

export async function deleteCheckAction(input: unknown, checkId: string): Promise<RulesResult<null>> {
    return guarded(async () => {
        const { user, scope } = await checksScope(input, true);
        return (await checks.removeCheck(scope, id.parse(checkId), user.id)) ? done(null) : fail("stale");
    });
}

export async function rotateCheckSecretAction(input: unknown, checkId: string): Promise<RulesResult<string>> {
    return guarded(async () => {
        const { user, scope } = await checksScope(input, true);
        const secret = await checks.rotateCheckSecret(scope, id.parse(checkId), user.id);
        return secret ? done(secret) : fail("stale");
    });
}

export type CheckTest =
    | { answered: true; allowed: boolean; ms: number }
    | { answered: false; failure: string; status: number | null; ms: number };

/** Asks the address now. Writing rights, because it makes a request. */
export async function testCheckAction(input: unknown, checkId: string): Promise<RulesResult<CheckTest>> {
    return guarded(async () => {
        const { scope } = await checksScope(input, true);
        const check = await checks.checkOf(scope, id.parse(checkId));
        if (!check) return fail("stale");
        const answer = await testCheck(check);
        return done<CheckTest>(
            "verdict" in answer
                ? { answered: true, allowed: answer.verdict.allowed, ms: answer.ms }
                : { answered: false, failure: answer.failure, status: answer.status ?? null, ms: answer.ms }
        );
    });
}

export async function checkEventsAction(
    input: unknown,
    filter: unknown
): Promise<RulesResult<{ rows: events.CheckEventView[]; next: string | null }>> {
    return guarded(async () => {
        const { scope } = await checksScope(input, false);
        return done(await events.listCheckEvents(scope, events.eventFilterSchema.parse(filter)));
    });
}
