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
 * Every transfer action goes through `withTransferProof` (or
 * `transferProofRefusal`, when there is nothing to hand back); none keeps its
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

type ProofHolder = { readonly id: string; readonly sessionId: string };

const PURPOSE = "ownership-transfer";

/**
 * Spend this session's proof, answering when it would have run out, or null
 * when there was none to spend. The delete is conditional, so two transfers
 * sent at once cannot both ride on one proof.
 */
async function spendProof(user: ProofHolder): Promise<Date | null> {
    const now = new Date();
    const grant = await prisma.stepUpGrant.findUnique({
        where: { sessionId_purpose: { sessionId: user.sessionId, purpose: PURPOSE } },
        select: { id: true, userId: true, expiresAt: true }
    });
    if (!grant || grant.userId !== user.id || grant.expiresAt <= now) return null;
    const spent = await prisma.stepUpGrant.deleteMany({
        where: {
            id: grant.id,
            userId: user.id,
            sessionId: user.sessionId,
            purpose: PURPOSE,
            expiresAt: { gt: now }
        }
    });
    return spent.count > 0 ? grant.expiresAt : null;
}

/** Give back a proof spent on a transfer that did not happen, for what was
 *  left of its window. A proof given since is kept as it is. */
async function returnProof(user: ProofHolder, expiresAt: Date): Promise<void> {
    if (expiresAt.getTime() <= Date.now()) return;
    try {
        await prisma.stepUpGrant.upsert({
            where: { sessionId_purpose: { sessionId: user.sessionId, purpose: PURPOSE } },
            create: { userId: user.id, sessionId: user.sessionId, purpose: PURPOSE, expiresAt },
            update: {}
        });
    } catch (error) {
        console.error("polaris: could not return a transfer proof:", error);
    }
}

async function refusalFor(
    user: ProofHolder
): Promise<{ refusal: TransferProofRefusal } | { expiresAt: Date }> {
    const t = await getTranslations("ownership");
    if (!(await hasSecondFactor(user.id))) {
        return { refusal: { error: t("errors.noSecondFactor"), code: "no-second-factor" } };
    }
    const expiresAt = await spendProof(user);
    if (expiresAt) return { expiresAt };
    return { refusal: { error: t("errors.confirmFirst"), code: "confirm-first", stepUp: true } };
}

/**
 * Null when the transfer may go ahead, having spent this session's proof;
 * otherwise the refusal the action returns as is.
 *
 * The proof is spent before the move rather than after, so two transfers sent
 * at once cannot both ride on one proof.
 */
export async function transferProofRefusal(
    user: ProofHolder
): Promise<TransferProofRefusal | null> {
    const answer = await refusalFor(user);
    return "refusal" in answer ? answer.refusal : null;
}

/**
 * Spend this session's proof and run the move. A move that throws, or whose
 * answer `failed` calls a refusal, gives the proof back, so somebody whose
 * transfer was refused for another reason can try again without a new code.
 */
export async function withTransferProof<T>(
    user: ProofHolder,
    move: () => Promise<T>,
    failed: (done: T) => boolean = () => false
): Promise<{ refused: TransferProofRefusal } | { done: T }> {
    const answer = await refusalFor(user);
    if ("refusal" in answer) return { refused: answer.refusal };
    let done: T;
    try {
        done = await move();
    } catch (caught) {
        await returnProof(user, answer.expiresAt);
        throw caught;
    }
    if (failed(done)) await returnProof(user, answer.expiresAt);
    return { done };
}

/**
 * Whether moving something held at `from` to the caller's own account takes it
 * from anybody: false when it is already the caller's, or sits in an
 * organization the caller alone owns with nobody else on its roster.
 */
export async function selfMoveTakesFromOthers(
    actor: OrgActor,
    from: { readonly orgId: string | null; readonly userId: string | null }
): Promise<boolean> {
    if (from.orgId === null) return from.userId !== actor.id;
    const org = await prisma.organization.findUnique({
        where: { id: from.orgId },
        select: { ownerId: true }
    });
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
