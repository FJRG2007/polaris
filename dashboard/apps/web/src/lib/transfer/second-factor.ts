/**
 * The second factor every transfer asks for, every time.
 *
 * Giving something away is the move a device left signed in would make first,
 * and a proof window shared by several moves lets one code give away several
 * things. So a transfer is refused unless this session proved itself with a
 * second factor for `ownership-transfer` a moment ago, and that proof is spent
 * by the transfer it allowed: the next one asks again.
 *
 * An account with no second factor cannot transfer at all - the password it
 * would be asked for instead is exactly what a stolen session may already
 * have. The refusal says so and the screen offers the way to set one up.
 *
 * Moving something to your own account needs nothing when it already only
 * answers to you (it is yours, or it sits in an organization you alone own and
 * nobody else is on); moving it out of an organization other people are in
 * takes it from them, and asks like any other transfer.
 *
 * Every transfer action goes through `transferProofRefusal`; none keeps its
 * own check.
 */

import { prisma } from "@polaris/db";
import { getTranslations } from "@/lib/i18n/request";
import { adapterFor } from "./registry";
import type { OrgActor } from "@/lib/orgs/org-service";
import type { TransferKind, TransferTarget } from "./kinds";

/** Why a transfer waits. `stepUp`: the screen asks for the proof and retries;
 *  `no-second-factor`: the screen offers to set one up. */
export interface TransferProofRefusal {
    readonly error: string;
    readonly code: "confirm-first" | "no-second-factor";
    readonly stepUp?: true;
}

/** Whether the account has a second factor it can be asked for right now. */
export async function hasSecondFactor(userId: string): Promise<boolean> {
    // Loaded on use: the delivery module reaches sign-in and its environment,
    // and every action that can start a transfer imports this one.
    const { describeTwoFactorMethods } = await import("@/lib/two-factor-delivery");
    const methods = await describeTwoFactorMethods(userId);
    return methods.some((method) => method.enabled && method.available);
}

/**
 * Null when the transfer may go ahead, having spent this session's proof;
 * otherwise the refusal the action returns as is.
 *
 * The proof is spent before the move rather than after, so two transfers sent
 * at once cannot both ride on one proof.
 */
export async function transferProofRefusal(user: {
    readonly id: string;
    readonly sessionId: string;
}): Promise<TransferProofRefusal | null> {
    const t = await getTranslations("ownership");
    if (!(await hasSecondFactor(user.id))) {
        return { error: t("errors.noSecondFactor"), code: "no-second-factor" };
    }
    const spent = await prisma.stepUpGrant.deleteMany({
        where: {
            userId: user.id,
            sessionId: user.sessionId,
            purpose: "ownership-transfer",
            expiresAt: { gt: new Date() }
        }
    });
    if (spent.count > 0) return null;
    return { error: t("errors.confirmFirst"), code: "confirm-first", stepUp: true };
}

/**
 * Whether moving something held at `from` to the caller's own account takes it
 * from anybody: false when it is already the caller's, or sits in an
 * organization the caller alone owns with nobody else on its roster.
 */
export async function selfMoveTakesFromOthers(
    actor: OrgActor,
    from: { readonly orgId: string | null; readonly userId: string | null; }
): Promise<boolean> {
    if (from.orgId === null) return from.userId !== actor.id;
    const org = await prisma.organization.findUnique({ where: { id: from.orgId }, select: { ownerId: true } });
    if (!org || org.ownerId !== actor.id) return true;
    const others = await prisma.organizationMember.count({
        where: { orgId: from.orgId, userId: { not: actor.id } }
    });
    return others > 0;
}

/**
 * Whether this transfer has to be confirmed with the second factor: always,
 * except a move to the caller's own account of things that already only
 * answer to them. Something that no longer loads is left to the transfer to
 * refuse, and asks like any other.
 */
export async function transferNeedsProof(
    actor: OrgActor,
    kind: TransferKind,
    ids: readonly string[],
    target: TransferTarget
): Promise<boolean> {
    if (target.type !== "self") return true;
    const adapter = adapterFor(kind);
    const subjects = await Promise.all([...new Set(ids)].map((id) => adapter.load(id)));
    for (const subject of subjects) {
        if (!subject || (await selfMoveTakesFromOthers(actor, subject))) return true;
    }
    return false;
}
