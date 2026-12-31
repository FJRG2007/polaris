/**
 * "Is this you?" on the phone: a second factor answered from the Polaris app.
 *
 * Somebody at the second-factor challenge asks for it; the account's phone app,
 * which keeps `/api/mobile/notices` open, shows Approve and Deny; the answer comes
 * back signed by the phone's own key (`device-proof`), so a browser tab holding a
 * session cannot answer it. The waiting browser then collects the approval and is
 * handed a one-time code for the challenge it holds, which it spends through the
 * same verify-otp endpoint every sent code goes through - so the session is still
 * created by better-auth, with its attempt counter, trust-device handling and the
 * sign-in record, and nothing here mints a session of its own.
 *
 * Each request is bound to one challenge by a hash of its identifier, lives two
 * minutes, is answered once and collected once. The raw identifier is never
 * stored: it is what finishes the challenge.
 *
 * Number matching (as GitHub Mobile and Microsoft Authenticator do it): the
 * browser shows a two-digit number and the phone lists it among three, so a
 * prompt the person did not cause - somebody else holding their password and
 * pressing the button over and over - cannot be approved by a reflexive tap.
 * A wrong pick denies the request, and three in an hour switch phone approval
 * off for the account until the hour has passed.
 *
 * The phone only ever approves a sign-in that already gave its password: it is
 * a second factor and never replaces the password (`PHONE_PURPOSES`). The same
 * requests are also answered from a signed-in browser with the quick-unlock PIN
 * (`lib/device-approval`), which is the only way the other purposes are answered.
 * A row is collected only for the purpose it was asked for.
 */

import { prisma } from "@polaris/db";
import { noteSecondFactor } from "@polaris/auth";
import { createHash, randomInt, timingSafeEqual } from "node:crypto";

/** How long the phone has to answer. */
export const APPROVAL_TTL_MS = 2 * 60_000;
/** How long the handed-over code is good for: it is spent straight away. */
const CODE_TTL_MS = 60_000;
/** Wrong picks tolerated in `MISMATCH_WINDOW_MS` before phone approval rests. */
export const MISMATCH_LIMIT = 3;
const MISMATCH_WINDOW_MS = 60 * 60_000;

export type ApprovalDecision = "approve" | "deny";

/**
 * What a request lets in once approved:
 * - `second-factor`: the dashboard's challenge, password already given.
 * - `key-step`: a session waiting on a passkey or security key.
 * - `portal`: a guest-network identification, password already given.
 * - `portal-web`: a guest-network identification with no password, or for an
 *   account that only opens with a key.
 * - `device-code`: the code on a sign-in screen (see `CODE_PURPOSE`).
 */
export type ApprovalPurpose = "second-factor" | "key-step" | "portal" | "portal-web" | "device-code";

/**
 * A sign-in code sent to the account's devices (`lib/device-code-notify`). Its
 * row only carries the number to match: the answer is given on the code's own
 * approval screen, so no other path here may decide one.
 */
export const CODE_PURPOSE = "device-code";

/** The purposes the phone app is asked about: each one already gave the password. */
export const PHONE_PURPOSES: ApprovalPurpose[] = ["second-factor", "portal"];

/** How a phone's answer landed. */
export type DecisionOutcome = "approved" | "denied" | "mismatch" | "outdated" | "gone";

/** What the waiting browser learns when it asks. */
export type ApprovalState =
    | { state: "pending" }
    | { state: "denied"; reason: "not-me" | "mismatch" }
    | { state: "expired" }
    | { state: "approved"; code: string };

/** What the phone is told about a request, and when it is settled. */
export type ApprovalChange =
    | {
          kind: "requested";
          userId: string;
          id: string;
          device: string | null;
          ip: string | null;
          place: string | null;
          choices: number[] | null;
          expiresAt: Date;
      }
    | { kind: "settled"; userId: string; id: string }
    | CodeNotice;

/** A sent sign-in code, as the phone is told about it: opening it lands on the code's screen. */
export interface CodeNotice {
    kind: "code";
    userId: string;
    id: string;
    device: string | null;
    ip: string | null;
    place: string | null;
    path: string;
    expiresAt: Date;
}

type Listener = (change: ApprovalChange) => void;
const REGISTRY = Symbol.for("polaris.signInApprovals");

function listeners(): Set<Listener> {
    const holder = globalThis as { [REGISTRY]?: Set<Listener> };
    if (!holder[REGISTRY]) holder[REGISTRY] = new Set();
    return holder[REGISTRY];
}

function publish(change: ApprovalChange): void {
    for (const listener of listeners()) {
        try {
            listener(change);
        } catch (caught) {
            console.error(caught);
        }
    }
}

/** Listen until the returned function is called. */
export function subscribeSignInApprovals(listener: Listener): () => void {
    listeners().add(listener);
    return () => listeners().delete(listener);
}

const CODE_REGISTRY = Symbol.for("polaris.signInCodeNotices");

/** Code notices still live, for a phone that connects after one was sent. */
function codeNotices(): Map<string, CodeNotice> {
    const holder = globalThis as { [CODE_REGISTRY]?: Map<string, CodeNotice> };
    const all = (holder[CODE_REGISTRY] ??= new Map());
    for (const [id, notice] of all) if (notice.expiresAt <= new Date()) all.delete(id);
    return all;
}

export function announceCodeNotice(notice: CodeNotice): void {
    codeNotices().set(notice.id, notice);
    publish(notice);
}

export function pendingCodeNotices(userId: string): CodeNotice[] {
    return [...codeNotices().values()].filter((notice) => notice.userId === userId);
}

/** What a code's row is bound to: the short code, which its screen shows. */
const codeIdentifier = (userCode: string) => `device-code:${userCode}`;

export function requestCodeApproval(input: {
    userId: string;
    userCode: string;
    matchNumber: number;
    expiresAt: Date;
    device: string | null;
    ip: string | null;
    place: string | null;
}): Promise<{ id: string }> {
    const { userCode, ...rest } = input;
    return requestApproval({ ...rest, identifier: codeIdentifier(userCode), purpose: CODE_PURPOSE });
}

/** The number this account has to pick for this code, or null when it was not sent to it. */
export async function pendingCodeApproval(
    userId: string,
    userCode: string
): Promise<{ id: string; matchNumber: number; place: string | null } | null> {
    const row = await prisma.signInApproval.findFirst({
        where: {
            userId,
            challengeHash: hashChallenge(codeIdentifier(userCode)),
            purpose: CODE_PURPOSE,
            status: "pending",
            expiresAt: { gt: new Date() }
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, matchNumber: true, place: true }
    });
    if (!row || row.matchNumber === null) return null;
    return { id: row.id, matchNumber: row.matchNumber, place: row.place };
}

/** Record how a sent code was answered; wrong picks count towards resting approval. */
export async function settleCodeApproval(
    userId: string,
    id: string,
    outcome: "approved" | "denied" | "mismatch",
    by: string
): Promise<void> {
    await prisma.signInApproval.updateMany({
        where: { id, userId, status: "pending" },
        data: {
            status: outcome === "approved" ? "used" : "denied",
            reason: outcome === "denied" ? "not-me" : outcome === "mismatch" ? "mismatch" : null,
            decidedAt: new Date(),
            approvedBy: by
        }
    });
    codeNotices().delete(id);
    publish({ kind: "settled", userId, id });
}

function hashChallenge(identifier: string): string {
    return createHash("sha256").update(identifier).digest("hex");
}

function sameHash(left: string, right: string): boolean {
    const a = Buffer.from(left, "hex");
    const b = Buffer.from(right, "hex");
    return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The three numbers the phone offers: the right one and two others, in an order
 * that does not give it away. Worked out from the request's id, so a phone that
 * connects later - or reconnects - is offered the same three.
 */
export function matchChoices(id: string, matchNumber: number): number[] {
    const seed = createHash("sha256").update(`choices:${id}`).digest();
    const others: number[] = [];
    for (let index = 0; others.length < 2; index += 1) {
        const candidate = 10 + ((seed[index % seed.length]! + index * 37) % 90);
        if (candidate !== matchNumber && !others.includes(candidate)) others.push(candidate);
    }
    others.splice(seed[31]! % 3, 0, matchNumber);
    return others;
}

/** Whether wrong picks have switched approval off for this account for now. */
export async function approvalResting(userId: string): Promise<boolean> {
    const wrong = await prisma.signInApproval
        .count({
            where: { userId, reason: "mismatch", decidedAt: { gt: new Date(Date.now() - MISMATCH_WINDOW_MS) } }
        })
        .catch(() => 0);
    return wrong >= MISMATCH_LIMIT;
}

/** Whether the account has the phone app on a phone that could answer, and is not resting it. */
export async function phoneCanApprove(userId: string): Promise<boolean> {
    const key = await prisma.mobileDeviceKey
        .findFirst({ where: { userId, platform: "android" }, select: { id: true } })
        .catch(() => null);
    return key ? !(await approvalResting(userId)) : false;
}

/** Ask the phone. Any earlier request for the same challenge stops counting. */
export async function requestApproval(input: {
    userId: string;
    identifier: string;
    device: string | null;
    ip: string | null;
    place: string | null;
    purpose?: ApprovalPurpose;
    /** Given when the asking screen already shows a number. */
    matchNumber?: number;
    /** Given when the request ends with something else, as a sign-in code does. */
    expiresAt?: Date;
}): Promise<{ id: string; matchNumber: number }> {
    const purpose = input.purpose ?? "second-factor";
    const challengeHash = hashChallenge(input.identifier);
    const now = new Date();
    const earlier = await prisma.signInApproval.findMany({
        where: { userId: input.userId, challengeHash, status: "pending", expiresAt: { gt: now } },
        select: { id: true }
    });
    if (earlier.length > 0) {
        await prisma.signInApproval.updateMany({
            where: { id: { in: earlier.map((row) => row.id) } },
            data: { expiresAt: now }
        });
        for (const row of earlier) publish({ kind: "settled", userId: input.userId, id: row.id });
    }
    const expiresAt = input.expiresAt ?? new Date(now.getTime() + APPROVAL_TTL_MS);
    const matchNumber = input.matchNumber ?? randomInt(10, 100);
    const place = input.place?.slice(0, 120) ?? null;
    const created = await prisma.signInApproval.create({
        data: {
            userId: input.userId,
            challengeHash,
            device: input.device?.slice(0, 200) ?? null,
            ip: input.ip?.slice(0, 64) ?? null,
            place,
            matchNumber,
            purpose,
            expiresAt
        },
        select: { id: true }
    });
    if (!PHONE_PURPOSES.includes(purpose)) return { id: created.id, matchNumber };
    publish({
        kind: "requested",
        userId: input.userId,
        id: created.id,
        device: input.device,
        ip: input.ip,
        place,
        choices: matchChoices(created.id, matchNumber),
        expiresAt
    });
    return { id: created.id, matchNumber };
}

/** Requests still waiting on an answer, for a phone that connects after they were made. */
export async function pendingApprovals(userId: string) {
    const rows = await prisma.signInApproval.findMany({
        where: {
            userId,
            status: "pending",
            purpose: { in: PHONE_PURPOSES },
            expiresAt: { gt: new Date() }
        },
        select: { id: true, device: true, ip: true, place: true, matchNumber: true, expiresAt: true },
        orderBy: { createdAt: "desc" },
        take: 5
    });
    return rows.map(({ matchNumber, ...row }) => ({
        ...row,
        choices: matchNumber === null ? null : matchChoices(row.id, matchNumber)
    }));
}

/**
 * An answer. `by` is the signed-in session answering from a browser; without it
 * the answer is the phone's, which reaches `PHONE_PURPOSES` only.
 * `picked` is the number chosen on the phone; a request that
 * carries a number is approved only with the right one. An approval without a
 * pick, from a phone app that predates number matching, changes nothing and is
 * answered "outdated" so the phone can say to update - denying still works.
 */
export async function decideApproval(
    userId: string,
    id: string,
    decision: ApprovalDecision,
    picked: number | null = null,
    by: string | null = null
): Promise<DecisionOutcome> {
    const live = {
        id,
        userId,
        status: "pending",
        expiresAt: { gt: new Date() },
        purpose: by ? { not: CODE_PURPOSE } : { in: PHONE_PURPOSES }
    };
    const row = await prisma.signInApproval.findFirst({ where: live, select: { matchNumber: true } });
    if (!row) return "gone";
    let outcome: DecisionOutcome;
    if (decision === "deny") outcome = "denied";
    else if (row.matchNumber === null) outcome = "approved";
    else if (picked === null) return "outdated";
    else outcome = picked === row.matchNumber ? "approved" : "mismatch";
    const { count } = await prisma.signInApproval.updateMany({
        where: live,
        data: {
            status: outcome === "approved" ? "approved" : "denied",
            reason: outcome === "denied" ? "not-me" : outcome === "mismatch" ? "mismatch" : null,
            decidedAt: new Date(),
            ...(by ? { approvedBy: by } : {})
        }
    });
    publish({ kind: "settled", userId, id });
    return count === 1 ? outcome : "gone";
}

/** How a device approval stands for whoever is waiting on it. */
export type CollectedApproval =
    | Exclude<ApprovalState, { state: "approved" }>
    | { state: "approved"; userId: string; approvedBy: string | null };

/**
 * `collectApproval` for the purposes that need no code to finish: the key step
 * and the guest network. Spends the approval, once.
 */
export async function collectDeviceApproval(
    identifier: string,
    id: string,
    purpose: Exclude<ApprovalPurpose, "second-factor">
): Promise<CollectedApproval> {
    const row = await prisma.signInApproval.findUnique({
        where: { id },
        select: {
            userId: true,
            challengeHash: true,
            status: true,
            reason: true,
            expiresAt: true,
            purpose: true,
            approvedBy: true
        }
    });
    const settled = await settle(row, identifier, purpose, id);
    if (settled.state !== "approved") return settled;
    return row ? { state: "approved", userId: row.userId, approvedBy: row.approvedBy } : { state: "expired" };
}

/**
 * The waiting browser asking how its request stands. `identifier` is the
 * challenge its own signed cookie names, so a request id alone - for a challenge
 * somebody else holds - answers nothing but "expired".
 */
export async function collectApproval(identifier: string, id: string): Promise<ApprovalState> {
    const row = await prisma.signInApproval.findUnique({
        where: { id },
        select: { userId: true, challengeHash: true, status: true, reason: true, expiresAt: true, purpose: true }
    });
    const settled = await settle(row, identifier, "second-factor", id);
    if (settled.state !== "approved") return settled;
    if (!row) return { state: "expired" };

    // The same row better-auth's send-otp writes for this challenge (`2fa-otp-`
    // plus the identifier, a SHA-256 base64url hash and the attempt count), so
    // verify-otp checks and consumes it exactly as it would a sent code.
    const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
    const hashed = createHash("sha256").update(code).digest("base64url");
    const otpIdentifier = `2fa-otp-${identifier}`;
    await prisma.$transaction([
        prisma.verification.deleteMany({ where: { identifier: otpIdentifier } }),
        prisma.verification.create({
            data: {
                identifier: otpIdentifier,
                value: `${hashed}:0`,
                expiresAt: new Date(Date.now() + CODE_TTL_MS)
            }
        })
    ]);
    await noteSecondFactor(row.userId, "phone-approval");
    return { state: "approved", code };
}

type Settled = Exclude<ApprovalState, { state: "approved" }> | { state: "approved" };

/**
 * Where a request stands for the browser asking, spending an approval on the
 * way: a request of another purpose, or for another browser's identifier,
 * answers "expired" like one that does not exist.
 */
async function settle(
    row: {
        challengeHash: string;
        status: string;
        reason: string | null;
        expiresAt: Date;
        purpose: string;
    } | null,
    identifier: string,
    purpose: ApprovalPurpose,
    id: string
): Promise<Settled> {
    if (!row || row.purpose !== purpose || !sameHash(row.challengeHash, hashChallenge(identifier)))
        return { state: "expired" };
    if (row.status === "denied") return { state: "denied", reason: row.reason === "mismatch" ? "mismatch" : "not-me" };
    if (row.status === "pending") return row.expiresAt > new Date() ? { state: "pending" } : { state: "expired" };
    if (row.status !== "approved") return { state: "expired" };
    // Spent here, once: a second collector finds it already used.
    const { count } = await prisma.signInApproval.updateMany({
        where: { id, status: "approved" },
        data: { status: "used" }
    });
    return count === 1 ? { state: "approved" } : { state: "expired" };
}

