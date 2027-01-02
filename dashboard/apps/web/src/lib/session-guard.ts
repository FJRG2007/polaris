/**
 * The per-request verdict on a session: may it be used right now, and if not,
 * where does the user go? Everything a user configures under Account > Security
 * that can stop a request is decided here, in one place, so no protected surface
 * can accidentally skip a control.
 *
 * The checks run in order of severity - a banned account or an expired session
 * ends the session outright, a refused location or a denied approval ends it too,
 * an idle timeout only locks it. State lives in SessionState (Polaris-owned)
 * because better-auth owns the Session row's columns.
 *
 * Cost matters: this runs on every authenticated request. The common path is one
 * query for the user plus their settings and this session's state, and a write
 * only when the activity stamp has gone stale.
 *
 * The same verdict is also applied out of band, once, when the rules themselves
 * change (revokeSessionsRefusedByRules) - a session sitting at an address it has
 * been at all along is not re-judged per request, so something has to re-judge
 * it the moment the rules underneath it move.
 */

import { prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { recordEndedSession, type EndedReason } from "@/lib/ended-sessions";
import { sessionClient } from "@/lib/session-device";
import { followClientVersion } from "@/lib/session-client-version";
import {
    changedMarks,
    deviceKeyFor,
    isDeviceBlocked,
    requestDeviceClaim,
    requestDeviceMarks,
    type DeviceMarks
} from "@/lib/device-sessions/device-key";
import { restoreAccount } from "@/lib/account-lifecycle";
import { notifySessionCompromised } from "@/lib/notifications/session-breach";
import { reportStolenAddress } from "@/lib/session-risk/firewall";
import {
    afterStolenSession,
    deviceMarkOf,
    deviceMarksOf,
    judgeSessionRisk,
    noteDeviceMarks,
    openSessionRisk,
    standingCeiling,
    type RiskVerdict
} from "@/lib/session-risk/engine";
import {
    bindingBreach,
    describeClient,
    describeDevice,
    geoRefusalOutcome,
    newDeviceAction,
    type EffectiveSessionLimits,
    type NewDeviceAction,
    isHandheld,
    securityProfileForSession,
    securityProfileRules,
    sessionCeilingMinutes,
    shorterCeiling,
    type ActiveSecurityProfile,
    type AddressPinScope,
    type BindingBreach
} from "@polaris/core";
import { notify } from "@/lib/notifications/dispatch";
import type { ViewAsRow } from "@/lib/view-as-service";
import { describeOrigin } from "@/lib/session-directory";
import { wordsFor } from "@/lib/notifications/notice-words";
import { evaluateAccountRequest, listAccountRules } from "@/lib/account-rules";
import { onOwnVpn } from "@/lib/vpn/own-exit";
import { addressStep, type AddressStep } from "@/lib/vpn/own-exit-policy";
import { approvalDemanded } from "@/lib/login-approval";
import {
    getInstanceSecurity,
    owesPhishingResistantSignIn,
    owesPhone
} from "@/lib/instance-security";
import { beginSignInStepUp, planAskAgain, STEP_UP_PATH } from "@/lib/two-factor-policy-service";
import { securityProfileOf } from "@/lib/security-profile";
import {
    notifyNewDevice,
    notifySessionOpened,
    notifySessionsClosed
} from "@/lib/notifications/session-events";
import * as seats from "@/lib/session-limits";
import * as deviceRegistry from "@/lib/device-sessions/device-registry";
import { takeContinuation } from "@/lib/handoff-continuation";
import {
    consumeSessionRotation,
    rememberAccountDevice,
    takeSignInRecord,
    type CollectedSignIn
} from "@polaris/auth";
import {
    clientHost,
    clientIp,
    clientUserAgent,
    clientUserAgentBrands,
    clientUserAgentPlatform
} from "@/lib/request-context";

/**
 * Where a refused session is sent, or - when it may proceed - whether it is
 * currently looking at Polaris as somebody else. The view rides along with the
 * verdict because the row it lives on is one this function already reads: an
 * administrator viewing an account must not cost every request a second query.
 */
export type SessionVerdict = { ok: true; view: ViewAsRow } | { ok: false; redirect: string; stale?: boolean; provable?: boolean };

/** A session that is simply itself. */
const ALLOWED: SessionVerdict = {
    ok: true,
    view: { viewAsUserId: null, viewAsRoleId: null, viewAsAt: null }
};

/** How stale the activity stamp may get before it is worth a write. */
export const ACTIVITY_WRITE_INTERVAL_MS = 60_000;

interface GuardInput {
    userId: string;
    sessionId: string;
    /** When the session was issued, for the absolute-lifetime check. */
    sessionCreatedAt: Date;
    /**
     * Whether this request counts as somebody being here. False for a stream, a
     * poll or a beacon: every control still applies to them, but they must not
     * refresh the stamp the idle lock measures, or a tab nobody is sitting at
     * would hold an unattended session open forever. Defaults to true.
     */
    touch?: boolean;
}

/**
 * End a session for good: the row is what the cookie is validated against.
 *
 * Answers whether this call was the one that ended it. A single navigation
 * resolves the session more than once - the layout and the page render at the
 * same moment - so two requests can reach the same refusal together, and the
 * account was told twice that it had been used by somebody else. The loser of
 * that race deletes nothing, and says nothing.
 */
async function revokeSession(sessionId: string, reason: EndedReason): Promise<boolean> {
    // The token is read before the row goes: it is what the browser keeps
    // presenting afterwards, and so the only key the reason can be found by on
    // the sign-in page (lib/ended-sessions). The request ending the session is
    // often one whose redirect never reaches the address bar.
    const held = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { token: true, userId: true }
    });
    const { count } = await prisma.session.deleteMany({ where: { id: sessionId } });
    if (count > 0 && held)
        await recordEndedSession({ token: held.token, userId: held.userId, sessionId, reason });
    return count > 0;
}

/**
 * End the sessions that a change to an account's network rules now refuses, and
 * leave every other one running. Narrowing where an account may connect from is
 * not a reason to sign it out of the places the new rules still allow: ending
 * them all logged people out of the very machine they had just been restricted
 * to, which is the one session the change was never meant to touch.
 *
 * Each session is judged on the address it was last seen at, so what survives is
 * what the new rules would let in anyway. Addresses repeat across one person's
 * sessions - a laptop and a phone behind one router - so a verdict is computed
 * once per distinct address, which keeps the geolocation lookups to one each.
 *
 * A session Polaris has never guarded has no recorded address and is left alone:
 * guardSession evaluates it in full the first time it serves a request.
 */
/**
 * Record that a signed-in person was here, from a page the guard does not run on.
 *
 * The dashboard stamps activity through guardSession, so a public page - a drop
 * point, a share - left an account looking untouched for days while its owner was
 * demonstrably using Polaris. The directory reads that stamp to say who was last
 * here, and it was wrong by whole days.
 *
 * Only for a real page load. It must not be called from a heartbeat: the idle lock
 * measures the same stamp, and a poll from a tab nobody is sitting at would hold an
 * unattended session open forever. The write is throttled by the same interval the
 * guard uses, in the WHERE clause, so calling it on every render costs one
 * no-op statement.
 */
export async function noteActivity(sessionId: string | undefined | null): Promise<void> {
    if (!sessionId) return;
    await prisma.sessionState
        .updateMany({
            where: {
                sessionId,
                lastSeenAt: { lt: new Date(Date.now() - ACTIVITY_WRITE_INTERVAL_MS) }
            },
            data: { lastSeenAt: new Date() }
        })
        .catch(() => undefined);
}

type GeoSoftened = Extract<ReturnType<typeof geoRefusalOutcome>, { action: "challenge" }>;

/**
 * What a refusal that rests on location alone turns into (`geoRefusalOutcome` in
 * core). Null when the verdict is not a location-only refusal, and for a refusal that
 * stands (a corroborated one on a new sign-in).
 */
export async function softenGeoRefusal(
    decision: Awaited<ReturnType<typeof evaluateAccountRequest>>,
    who: { userId: string; existingSession: boolean; isAdmin: boolean; twoFactorEnabled: boolean }
): Promise<GeoSoftened | null> {
    if (decision.action !== "block" || !decision.geo) return null;
    // Only worth the query when it can change the answer: a corroborated new sign-in.
    const strong =
        who.isAdmin &&
        !who.existingSession &&
        decision.geo.corroborated &&
        (who.twoFactorEnabled || (await prisma.passkey.count({ where: { userId: who.userId } })) > 0);
    const outcome = geoRefusalOutcome({
        existingSession: who.existingSession,
        corroborated: decision.geo.corroborated,
        adminWithStrongFactor: strong
    });
    return outcome.action === "challenge" ? outcome : null;
}

/** The audit entry and the notice for a sign-in held for a check over its location alone. */
async function recordGeoStepUp(
    decision: Awaited<ReturnType<typeof evaluateAccountRequest>>,
    why: GeoSoftened["why"],
    sessionId: string,
    userId: string,
    ip: string | null
): Promise<void> {
    await recordAudit({
        actorId: userId,
        action: why === "admin" ? "account.signin.geo-admin-stepup" : "account.signin.geo-challenged",
        targetType: "session",
        targetId: sessionId,
        metadata: { why, ip, country: decision.country, corroborated: decision.geo?.corroborated ?? false }
    });
    try {
        const words = await wordsFor(userId, "notices");
        await notify({
            userId,
            event: "account.signin",
            title: words("session.geoHeld"),
            body: words("session.geoHeldBody", { country: decision.country ?? "?", ip: ip ?? "?" }),
            href: "/account/sessions",
            actionRequired: false
        });
    } catch (error) {
        // The check already holds the session; a notice that cannot be sent must not undo it.
        console.error("polaris: could not tell the owner about the held sign-in:", error);
    }
}

export async function revokeSessionsRefusedByRules(userId: string): Promise<number> {
    const states = await prisma.sessionState.findMany({
        where: { userId, session: { expiresAt: { gt: new Date() } } },
        select: {
            sessionId: true,
            ip: true,
            userAgent: true,
            userAgentBrands: true,
            userAgentPlatform: true,
            lockedAt: true,
            vpnExitIp: true
        }
    });
    if (states.length === 0) return 0;

    // Each session is judged on what it recorded about itself: its address and
    // the browser it said it was. Sessions that share both share one verdict.
    const ownRules = await listAccountRules(userId);
    const verdicts = new Map<string, Awaited<ReturnType<typeof evaluateAccountRequest>>>();
    const refused: string[] = [];
    const refusedBy = new Map<string, Awaited<ReturnType<typeof evaluateAccountRequest>>>();
    const challenged: string[] = [];
    for (const state of states) {
        // A session opened on the account's own Polaris VPN has only that exit as
        // its address; it is judged as the guard would judge it there. Any other
        // session on the VPN keeps the address it had outside, judged as usual.
        const ownVpn =
            state.ip !== null && state.vpnExitIp === state.ip && (await onOwnVpn(userId, state.ip));
        const key = `${state.ip}|${state.userAgent}|${state.userAgentBrands}|${state.userAgentPlatform}|${ownVpn}`;
        let decision = verdicts.get(key);
        if (decision === undefined) {
            decision = await evaluateAccountRequest(
                userId,
                state.ip,
                {
                    userAgent: state.userAgent,
                    brands: state.userAgentBrands,
                    platform: state.userAgentPlatform
                },
                ownRules,
                // This runs in the request that saved the rules, so nothing in
                // it says what device those other sessions are on. A rule that
                // allows a VPN only on a trusted device is given the benefit
                // here and judged for real by the session guard on that
                // session's next request, which reads its own request.
                true,
                ownVpn
            );
            verdicts.set(key, decision);
        }
        // A refusal that rests on location alone never ends a session that exists:
        // it is locked and its holder proves who they are again (BUG-0432).
        if (decision.action === "block" && !decision.geo) {
            refused.push(state.sessionId);
            refusedBy.set(state.sessionId, decision);
        } else if ((decision.action === "challenge" || decision.action === "block") && !state.lockedAt)
            challenged.push(state.sessionId);
    }
    if (challenged.length > 0) {
        await prisma.sessionState.updateMany({
            where: { userId, sessionId: { in: challenged } },
            data: { lockedAt: new Date() }
        });
    }
    if (refused.length === 0) return 0;

    // The tokens are read before the rows go, so each browser that held one is
    // told why on its next visit to the sign-in page (lib/ended-sessions), and
    // the owner's activity names the rule that ended each one.
    const held = await prisma.session.findMany({
        where: { userId, id: { in: refused } },
        select: { id: true, token: true }
    });
    const { count } = await prisma.session.deleteMany({ where: { userId, id: { in: refused } } });
    for (const session of held) {
        const decision = refusedBy.get(session.id);
        await recordEndedSession({
            token: session.token,
            userId,
            sessionId: session.id,
            reason: "blocked"
        });
        await recordAudit({
            actorId: userId,
            action: "account.signin.blocked",
            targetType: "session",
            targetId: session.id,
            metadata: {
                reason: decision?.source === "enforced" ? "enforced" : "rule",
                rule: decision?.ruleName ?? null
            }
        });
    }
    await notifySessionsClosed({
        userId,
        count,
        reason: "Your sign-in rules no longer allow the addresses they were at."
    });
    return count;
}

/** Where an account with no second factor is sent to arm one. */
export const ENROLL_PATH = "/oauth/enroll";

/** Where an account holding a temporary password picks its own. */
export const PASSWORD_CHANGE_PATH = "/oauth/change-password";

/**
 * The instance's own demand, as a verdict: an account carrying no second factor
 * on a deployment that requires one goes to the step that arms one, and nowhere
 * else.
 *
 * Read from the record the guard already has rather than from a second query, and
 * only consulted for an account that has no factor - so a deployment that requires
 * one costs nothing extra for everybody who already complies, which after the
 * first week is everybody.
 *
 * Retroactive by construction: it asks what the account carries now, not when the
 * account was made, so an instance that turns the requirement on meets every
 * existing account at its next request.
 */
/** Whether the profile binds this session and asks it for a second factor -
 *  every preset does; Custom may leave it to the instance. */
function profileOwesSecondFactor(
    profile: ActiveSecurityProfile | null,
    sessionCreatedAt: Date
): boolean {
    const bound = securityProfileForSession(profile, sessionCreatedAt);
    return bound !== null && securityProfileRules(bound).secondFactor;
}

async function secondFactorVerdict(
    hasFactor: boolean,
    profileBinds: boolean
): Promise<SessionVerdict | null> {
    if (hasFactor) return null;
    // A security profile asks for a factor as well - of a session opened once it
    // was in force, so one already open when it was chosen is never held for it.
    if (profileBinds) return { ok: false, redirect: ENROLL_PATH };
    const { requireSecondFactor } = await getInstanceSecurity();
    return requireSecondFactor ? { ok: false, redirect: ENROLL_PATH } : null;
}

/**
 * The instance's demand for a confirmed phone, as a verdict. Same step, same
 * redirect and same retroactivity as the second factor: the enrollment screen
 * asks for whichever is owed, the factor first. Free for an account that already
 * has a confirmed number and for every instance that does not ask for one.
 */
async function phoneVerdict(
    userId: string,
    isAdmin: boolean,
    phoneVerified: boolean
): Promise<SessionVerdict | null> {
    if (isAdmin || phoneVerified) return null;
    if (!(await getInstanceSecurity()).requirePhone) return null;
    return (await owesPhone(userId, { isAdmin, phoneVerified }))
        ? { ok: false, redirect: ENROLL_PATH }
        : null;
}

/**
 * Whether a sign-in was let in by a session of the same account that itself
 * signed in with a passkey or a security key, or was let in by one that had.
 * Read once, while the approving session is a few seconds old news, and kept on
 * the new session: an approval must not stop counting the moment the device
 * that gave it signs out.
 */
async function keyVouchedBy(userId: string, signIn: CollectedSignIn): Promise<boolean> {
    if (signIn.method !== "qr-code" || !signIn.authorizedBy) return false;
    const authorizer = await prisma.sessionState.findFirst({
        where: {
            sessionId: signIn.authorizedBy.sessionId,
            userId,
            approval: "approved",
            session: { expiresAt: { gt: new Date() } }
        },
        select: { signInMethod: true, keyVouched: true }
    });
    return authorizer?.signInMethod === "passkey" || authorizer?.keyVouched === true;
}

/** Where a session the instance wants opened with a passkey or security key is sent. */
export const SECURITY_KEY_PATH = "/oauth/security-key";

/**
 * The instance's demand for a phishing-resistant sign-in, as a verdict. Retroactive
 * the same way the second-factor demand is: a session opened with a password before
 * an administrator turned it on meets it at its next request. Read only while the
 * requirement is on.
 */
async function phishingResistantVerdict(
    userId: string,
    sessionId: string,
    isAdmin: boolean,
    held?: { newDeviceRule: string | null; signInMethod: string | null }
): Promise<SessionVerdict | null> {
    return (await owesPhishingResistantSignIn(userId, sessionId, isAdmin, held))
        ? { ok: false, redirect: SECURITY_KEY_PATH }
        : null;
}

/**
 * End a session whose browser can only present an outdated rotating token.
 * Signing in again is the way out, and the screen says why.
 */
export async function endStaleSession(userId: string, sessionId: string): Promise<void> {
    if (!(await revokeSession(sessionId, "stale"))) return;
    await recordAudit({
        actorId: userId,
        action: "account.session.expired",
        targetType: "session",
        targetId: sessionId,
        metadata: { reasons: ["stale-rotor"] }
    });
}

/**
 * Decide whether a session may serve this request, creating its Polaris-side
 * state on first sight. Callers redirect on a refusal; the pages that handle a
 * refusal (the lock, approval and enrollment screens) must not call this, or they
 * would bounce forever.
 */
export async function guardSession({
    userId,
    sessionId,
    sessionCreatedAt,
    touch = true
}: GuardInput): Promise<SessionVerdict> {
    const [record, state] = await Promise.all([
        prisma.user.findUnique({
            where: { id: userId },
            select: {
                bannedAt: true,
                // The owner's own two, which behave nothing like a ban: a new
                // session is what undoes them rather than what they refuse.
                disabledAt: true,
                deletionRequestedAt: true,
                // The other way a sign-in proves itself. The approval gate stands
                // in for a second factor rather than stacking on top of one.
                twoFactorEnabled: true,
                // Who the instance's passkey requirement covers when it is set
                // to administrators only.
                isAdmin: true,
                // A temporary password an administrator handed out, still unreplaced.
                passwordChangeRequired: true,
                // Whether any number on the account is confirmed, for the
                // instance's phone requirement.
                phones: { where: { verifiedAt: { not: null } }, select: { id: true }, take: 1 },
                security: {
                    select: {
                        idleLockMinutes: true,
                        sessionMaxMinutes: true,
                        requireLoginApproval: true,
                        // Only whether one exists: allowing a sign-in asks for it.
                        pinHash: true,
                        bindSessionsToClient: true,
                        pinSessionsToAddress: true,
                        lockdownAt: true,
                        // The account's own session limits; the rest of the
                        // stack is read only when a seat check is due.
                        sessionLimits: true
                    }
                }
            }
        }),
        prisma.sessionState.findUnique({ where: { sessionId }, include: { risk: true } })
    ]);

    if (!record) return { ok: false, redirect: "/oauth/login" };
    if (record.bannedAt) {
        await revokeSession(sessionId, "banned");
        return { ok: false, redirect: "/oauth/login?banned=1" };
    }

    const settings = record.security;
    const now = Date.now();
    // The security profile this account is held to, if any. Everything it
    // tightens applies to sessions opened once it was in force, never to one
    // already open when it was chosen.
    const profile = await securityProfileOf(userId);
    // The session limits and new-device rule that apply (lib/session-limits).
    // Read at most once, and only on a request that needs them.
    let limitsRead: Promise<EffectiveSessionLimits> | null = null;
    const limits = () =>
        (limitsRead ??= seats.sessionLimitsFor({
            userId,
            isAdmin: record.isAdmin === true,
            account: settings?.sessionLimits ?? null
        }));

    // 0. What the owner did to their own account, which is decided before
    //    anything about this session because it decides whether there is an
    //    account to have one on.
    //
    //    A session that already exists is one from before any of this and is left
    //    alone; `state` being absent is what says this is a new one, which is the
    //    only kind either half of this concerns.
    if (!state) {
        // Switched off, or waiting to be deleted: signing in is how it comes
        // back, and it is deliberately the only thing anybody has to do.
        if (record.disabledAt || record.deletionRequestedAt) {
            await restoreAccount(userId);
        }
        // Locked down: no new session, whatever the password was. The ones
        // already open keep working, which is the point - the owner has to be
        // able to reach the screen that lifts it.
        else if (settings?.lockdownAt) {
            await revokeSession(sessionId, "lockdown");
            await recordAudit({
                actorId: userId,
                action: "account.lockdown.refused-signin",
                targetType: "session",
                targetId: sessionId
            });
            return { ok: false, redirect: "/oauth/login?lockdown=1" };
        }
    }

    // 1. Absolute lifetime. A session past its ceiling is over, not locked:
    //    the user signs in again with their password.
    //    The shorter of the account's own ceiling and its security profile's.
    //    And the risk engine's own, set at sign-in from what it saw (a private
    //    window, a new device) - only ever shorter, never past the profile.
    const ceilingMinutes = shorterCeiling(
        sessionCeilingMinutes(settings?.sessionMaxMinutes ?? 0, profile, sessionCreatedAt),
        state?.risk ? await standingCeiling(state.risk, sessionCreatedAt) : null
    );
    if (ceilingMinutes > 0) {
        const expiresAt = sessionCreatedAt.getTime() + ceilingMinutes * 60_000;
        if (now >= expiresAt) {
            if (await revokeSession(sessionId, "expired")) {
                await recordAudit({
                    actorId: userId,
                    action: "account.session.expired",
                    targetType: "session",
                    targetId: sessionId,
                    metadata: {
                        sessionMinutes: ceilingMinutes,
                        level: state?.risk?.level ?? null,
                        reasons: state?.risk?.reasons ?? [],
                        policy: state?.risk?.policyReasons ?? []
                    }
                });
            }
            return { ok: false, redirect: "/oauth/login?expired=1" };
        }
    }

    const ip = await clientIp();

    // 1a. Whether this request comes out of one of this instance's own VPN nodes
    //     on a tunnel this account holds right now (`lib/vpn/own-exit`) - asked
    //     only when the address is not the one the session already sits on, so
    //     an ordinary request pays nothing. Turning on Polaris's own VPN is not
    //     leaving the account's own network: the pin stays held to the address
    //     outside the tunnel, and address rules stand aside (`addressStep`).
    const askExit =
        Boolean(ip) && (!state || state.ip !== (ip ?? null) || state.vpnExitIp === (ip ?? null));
    const ownExit = askExit ? await onOwnVpn(userId, ip) : false;
    const step: AddressStep | null = state
        ? addressStep({
              recorded: state.ip ?? null,
              onExit: state.vpnExitIp ?? null,
              ip: ip ?? null,
              ownExit
          })
        : null;
    // What the rules are told: the request is on the account's own VPN exit.
    const onOwnExit = step ? ip !== undefined && step.next.vpnExitIp === ip : ownExit;

    // 1b. A device its owner blocked. The key is the one this request claims
    //     (Polaris Desktop sends it on every request), or the one the session
    //     recorded, so dropping the header does not undo the block for a
    //     session already known to be on that device. A browser claims none
    //     and costs no query.
    const device = await requestDeviceClaim();
    const claimedKey = deviceKeyFor(userId, device.id);
    if (await isDeviceBlocked(userId, claimedKey ?? state?.deviceKey ?? null)) {
        if (await revokeSession(sessionId, "blocked")) {
            await recordAudit({
                actorId: userId,
                action: "account.device.refused",
                targetType: "session",
                targetId: sessionId,
                metadata: { ip: ip ?? null }
            });
        }
        return { ok: false, redirect: "/oauth/login?blocked=1" };
    }
    // Recorded once, and again only if the claim changes. Never cleared by a
    // request that leaves the header out.
    if (
        state &&
        claimedKey &&
        (claimedKey !== state.deviceKey || (device.name && device.name !== state.deviceName))
    ) {
        await prisma.sessionState
            .update({
                where: { sessionId },
                data: { deviceKey: claimedKey, deviceName: device.name ?? state.deviceName }
            })
            .catch((error: unknown) =>
                console.error("polaris: could not record the device:", error)
            );
    }
    // Which browser and computer the session lives in (`device-key`
    // `requestDeviceMarks`): what lets a device reported lost on another
    // account reach this session, and only on that device. Follows the last
    // one presented, never cleared by a request that carries none.
    const marks = await requestDeviceMarks(device.id);
    const markChanges = state ? changedMarks(state, marks) : null;
    if (markChanges) {
        await prisma.sessionState
            .update({ where: { sessionId }, data: markChanges })
            .catch((error: unknown) =>
                console.error("polaris: could not record the device marks:", error)
            );
    }
    // The physical device the session is on, for Account > Sessions: placed
    // once the session row exists, again when what proves its device changes,
    // and each new address it moves to kept on that device's history. Never
    // waited on and never fatal - it decides nothing about this request.
    trackSessionDevice({
        userId,
        sessionId,
        state,
        marks,
        claimedKey,
        moved: state && step?.next.ip && step.next.ip !== (state.ip ?? null) ? step.next.ip : null,
        changed: markChanges !== null || (claimedKey !== null && claimedKey !== state?.deviceKey)
    });

    // 2. Somebody else holding this session.
    //
    //    Everything else an account can arm guards the moment of signing in and
    //    says nothing about the hours afterwards - which is exactly the window a
    //    stolen cookie is worth something in. This is the window. It runs before
    //    the network rules because it is about the cookie rather than about the
    //    account, and a session that is not this person's should not get as far
    //    as being judged as if it were.
    if (state) {
        const asked = await requestClient();
        const found = breachOf(state, settings, asked, ip ?? null);
        // A move to (or, for a session opened there, off) the account's own VPN
        // is not somebody else's address. The browser and system still have to
        // be the same ones.
        const breach = found === "address" && step?.pinExcused ? null : found;
        if (breach) {
            // Only the request that actually ended the session reports it.
            if (await revokeSession(sessionId, "compromised")) {
                await recordAudit({
                    actorId: userId,
                    action: "account.session.compromised",
                    targetType: "session",
                    targetId: sessionId,
                    metadata: {
                        breach,
                        ip: ip ?? null,
                        // What the two readings were, and the headers they were
                        // taken from. Without them a refusal is a word -
                        // "client" - and working out which half disagreed, and
                        // whether it should have, means reproducing it.
                        was: sessionClient({ userAgent: null, state }).label,
                        wasBrands: state.userAgentBrands,
                        wasPlatform: state.userAgentPlatform,
                        now: describeClient(asked.userAgent, asked.brands, asked.platform).label,
                        nowBrands: asked.brands,
                        nowPlatform: asked.platform
                    }
                });
                await notifySessionCompromised({
                    userId,
                    report: {
                        device: sessionClient({ userAgent: null, state }).label,
                        breach,
                        ip: ip ?? null,
                        userAgent: asked.userAgent,
                        brands: asked.brands,
                        platform: asked.platform,
                        at: new Date()
                    }
                });
            }
            return { ok: false, redirect: "/oauth/login?compromised=1" };
        }
        await followClientVersion(sessionId, state, asked);

        // 2a. The risk engine's hard signals (lib/session-risk): an old copy of
        //     the rotating token, a hinted system no emulator explains, a device
        //     key that answered wrongly. Each is proof of a second copy, so each
        //     ends the session; soft signals never do. A device key that is only
        //     gone unbinds the session and is served.
        const stolen = await judgeSessionRisk({
            sessionId,
            sessionCreatedAt,
            risk: state.risk,
            ip: ip ?? null,
            platform: asked.platform,
            bindClient: settings?.bindSessionsToClient ?? true
        });
        // The generation just before the newest, late: a phone's request that
        // stalled across a network change. This request is refused; the
        // session, and the browser holding the newest generation, go on.
        //    The guard never ends it: a redirected page load carries the cookies
        //    the browser holds now, so only the sign-in screen can tell a late
        //    request from a browser that never got the newest one.
        if (stolen === "stale") {
            console.warn(`polaris: refused a stale rotating token on session ${sessionId.slice(0, 8)}`);
            // A bound session's own browser can still prove itself with the device
            // key and be handed the newest generation (`/api/session/risk`): a
            // copy of the cookies cannot, so the sign-in screen lets it try (BUG-0572).
            return state.risk?.keyId
                ? { ok: false, redirect: "/oauth/login", stale: true, provable: true }
                : { ok: false, redirect: "/oauth/login", stale: true };
        }
        if (stolen) {
            await endStolenSession({
                userId,
                sessionId,
                state,
                verdict: stolen,
                ip: ip ?? null,
                asked
            });
            return { ok: false, redirect: "/oauth/login?compromised=1" };
        }
    }

    // 3. First sight of this session, a move to a new address, or the periodic
    //    re-check: re-run the account's access rules rather than trusting an old
    //    verdict forever. The periodic pass rides on the activity stamp's own
    //    interval, so a rule about the time of day or the device reaches a session
    //    already open without a lookup on every request.
    const recheck =
        touch && state !== null && now - state.lastSeenAt.getTime() >= ACTIVITY_WRITE_INTERVAL_MS;
    const firstSight = !state || step?.judge === true;
    if (firstSight || recheck) {
        let decision = await evaluateAccountRequest(
            userId,
            ip ?? null,
            await requestClient(),
            undefined,
            { sessionId, recordedDeviceKey: state?.deviceKey ?? null },
            onOwnExit
        );
        const geoOutcome = await softenGeoRefusal(decision, {
            userId,
            existingSession: state !== null,
            isAdmin: record.isAdmin === true,
            twoFactorEnabled: record.twoFactorEnabled === true
        });
        if (geoOutcome?.action === "challenge") {
            // Only where the address was just judged: the periodic pass would lock
            // the same session again a minute after its owner unlocked it.
            if (firstSight) await recordGeoStepUp(decision, geoOutcome.why, sessionId, userId, ip ?? null);
            decision = { ...decision, action: firstSight ? "challenge" : "allow" };
        }
        if (decision.action === "block") {
            await revokeSession(sessionId, "blocked");
            await recordAudit({
                actorId: userId,
                action: "account.signin.blocked",
                targetType: "session",
                targetId: sessionId,
                metadata: {
                    reason: decision.source === "enforced" ? "enforced" : "rule",
                    rule: decision.ruleName,
                    ...(decision.vpnExcused.length > 0 ? { vpnExcused: decision.vpnExcused } : {}),
                    ...(decision.ownVpnExcused.length > 0
                        ? { ownVpnExcused: decision.ownVpnExcused }
                        : {})
                }
            });
            return { ok: false, redirect: "/oauth/login?blocked=1" };
        }
        // A location rule stood aside because this server saw the address as a
        // VPN exit. Recorded on first sight and on a move, not on the periodic
        // re-check, so a session sitting on one VPN address is one entry.
        if (decision.vpnExcused.length > 0 && firstSight) {
            await recordAudit({
                actorId: userId,
                action: "account.signin.vpn-allowed",
                targetType: "session",
                targetId: sessionId,
                metadata: { rules: decision.vpnExcused, ip: ip ?? null, country: decision.country }
            });
        }
        // The same, for the account's own Polaris VPN, once per exit.
        if (decision.ownVpnExcused.length > 0 && firstSight) {
            await recordAudit({
                actorId: userId,
                action: "account.signin.own-vpn-allowed",
                targetType: "session",
                targetId: sessionId,
                metadata: {
                    rules: decision.ownVpnExcused,
                    ip: ip ?? null,
                    country: decision.country
                }
            });
        }
        // A rule asking the person to prove it is them again locks the session:
        // the lock screen asks for the factor, and the session carries on after.
        //    Only on first sight or a move: the periodic pass would otherwise lock
        //    the same session again a minute after its owner unlocked it.
        const challenge = decision.action === "challenge" && firstSight;
        if (challenge) {
            await recordAudit({
                actorId: userId,
                action: "account.signin.challenged",
                targetType: "session",
                targetId: sessionId,
                metadata: { rule: decision.ruleName }
            });
        }
        if (!state) {
            const created = await createSessionState({
                userId,
                sessionId,
                ip,
                country: decision.country,
                requireApproval: approvalDemanded({
                    chosen: settings?.requireLoginApproval === true,
                    twoFactor: record.twoFactorEnabled === true,
                    hasPin: Boolean(settings?.pinHash),
                    demanded: (await getInstanceSecurity()).requireLoginApproval === true
                }),
                twoFactorEnabled: record.twoFactorEnabled === true,
                deviceKey: claimedKey,
                deviceName: claimedKey ? device.name : null,
                marks,
                vpnExitIp: ownExit ? (ip ?? null) : null,
                sessionCreatedAt,
                limits: await limits(),
                isAdmin: record.isAdmin === true
            });
            // Refused as a device the account never used, or gone under us
            // (the request that won the race refused it): nothing is served.
            if (created.approval === "refused")
                return { ok: false, redirect: "/oauth/login?newdevice=1" };
            if (created.approval === "denied") return { ok: false, redirect: "/oauth/login" };
            if (created.approval === "pending") return { ok: false, redirect: "/oauth/pending" };
            // The sign-in owes more factors than the one it answered: held until
            // it pays them, exactly like a session waiting for approval.
            if (created.stepUp) return { ok: false, redirect: STEP_UP_PATH };
            if (challenge) {
                await prisma.sessionState.update({
                    where: { sessionId },
                    data: { lockedAt: new Date() }
                });
                return { ok: false, redirect: "/oauth/lock" };
            }
            // The session is real from here, so it faces the same demand every
            // later request faces. Returning early without asking would let one
            // request through per sign-in, which is one more than none.
            const owedFirst =
                (await secondFactorVerdict(
                    record.twoFactorEnabled === true,
                    profileOwesSecondFactor(profile, sessionCreatedAt)
                )) ??
                (await phoneVerdict(userId, record.isAdmin === true, record.phones.length > 0)) ??
                (await phishingResistantVerdict(userId, sessionId, record.isAdmin === true));
            if (owedFirst) return owedFirst;
            // Last: a seat under the session limits, once nothing else holds it.
            const seat = await seats.seatVerdict({
                state: {
                    sessionId,
                    userId,
                    lastSeenAt: new Date(now),
                    limitHeldAt: created.limitHeld ? new Date(now) : null,
                    displacedAt: null,
                    browserMark: marks.browserMark ?? null,
                    machineMark: marks.machineMark ?? null
                },
                limits: await limits(),
                touch,
                firstSight: true,
                now: new Date(now)
            });
            return seat ? { ok: false, redirect: seat } : ALLOWED;
        }
        // On the account's own VPN the session keeps the address (and country) it
        // had outside the tunnel; the exit is recorded beside it.
        const next = step?.next ?? { ip: ip ?? null, vpnExitIp: null };
        await prisma.sessionState.update({
            where: { sessionId },
            data: {
                ip: next.ip,
                vpnExitIp: next.vpnExitIp,
                ...(next.ip === (ip ?? null) ? { country: decision.country } : {}),
                ...(challenge ? { lockedAt: new Date() } : {})
            }
        });
        if (challenge) return { ok: false, redirect: "/oauth/lock" };
    } else if (step?.changed) {
        // Back from the VPN on the address it had outside, or a tunnel that went
        // quiet: nothing to judge, only the record to put right.
        await prisma.sessionState
            .update({
                where: { sessionId },
                data: { ip: step.next.ip, vpnExitIp: step.next.vpnExitIp }
            })
            .catch((error: unknown) =>
                console.error("polaris: could not record the session's address:", error)
            );
    }

    // 4. An explicit decision from another session wins over everything below.
    if (state.approval === "denied") {
        await revokeSession(sessionId, "denied");
        return { ok: false, redirect: "/oauth/login?denied=1" };
    }
    if (state.approval === "pending") return { ok: false, redirect: "/oauth/pending" };
    // 4b. A sign-in that has answered some of the factors its policy asks for and
    //     not all of them. Nothing is served until the rest are answered.
    if (state.stepUp) return { ok: false, redirect: STEP_UP_PATH };

    // 5. The idle lock. Already locked, or idle long enough to lock now.
    if (state.lockedAt) return { ok: false, redirect: "/oauth/lock" };
    const idleMinutes = settings?.idleLockMinutes ?? 0;
    if (idleMinutes > 0 && now - state.lastSeenAt.getTime() >= idleMinutes * 60_000) {
        await prisma.sessionState.update({ where: { sessionId }, data: { lockedAt: new Date() } });
        return { ok: false, redirect: "/oauth/lock" };
    }

    // 6. The instance's demand for a second factor. After the lock, because a
    //    locked screen is the same person needing to prove themselves and asking
    //    them to arm a factor through it would be asking the wrong question first.
    const owed = await secondFactorVerdict(
        record.twoFactorEnabled === true,
        profileOwesSecondFactor(profile, sessionCreatedAt)
    );
    if (owed) return owed;

    // 6. (cont.) The instance's demand for a confirmed phone, on the same step.
    const phoneOwed = await phoneVerdict(userId, record.isAdmin === true, record.phones.length > 0);
    if (phoneOwed) return phoneOwed;

    // 6a. The instance's demand that this session was opened with a passkey or a
    //     security key. After the second factor, so an account that has neither
    //     arms the factor first and is not asked two things at once.
    const keyOwed = await phishingResistantVerdict(userId, sessionId, record.isAdmin === true, {
        newDeviceRule: state.newDeviceRule ?? null,
        signInMethod: state.signInMethod ?? null
    });
    if (keyOwed) return keyOwed;

    // 6b. A temporary password from an administrator. Nothing else is served
    //     until the account replaces it with one only its owner knows.
    if (record.passwordChangeRequired) return { ok: false, redirect: PASSWORD_CHANGE_PATH };

    // 6b'. Every factor is in: the sign-in is now one, and is said once.
    if (state.signInIncomplete) await announceCompleted(userId, sessionId, state);

    // 6c. A sign-in from a new device that has cleared what its rule asked - an
    //     approval, a second step, a passkey: the device is a known one now.
    if (state.newDeviceRule) await seats.releaseNewDevice(state);

    // 6d. A seat under the session limits: the signed-in cap for a new sign-in
    //     still waiting for one, the in-use cap for a device coming back after
    //     the window. Checked only when the stamp below is due anyway, or the
    //     session is held by one of them, so the session in steady use pays
    //     nothing - and with no limits configured it is never a query.
    if (
        seats.seatCheckDue(state, {
            firstSight: false,
            touch,
            now,
            staleAfterMs: ACTIVITY_WRITE_INTERVAL_MS
        })
    ) {
        const seat = await seats.seatVerdict({
            state,
            limits: await limits(),
            touch,
            firstSight: false,
            now: new Date(now)
        });
        if (seat) return { ok: false, redirect: seat };
    }

    // 7. Keep the activity stamp fresh, but not on every single request. A
    //    session opened before the host was recorded adopts it here, which is the
    //    only way an already-open one ever gets a name against it.
    const host = state.host ?? (await clientHost()) ?? null;
    const stale = touch && now - state.lastSeenAt.getTime() >= ACTIVITY_WRITE_INTERVAL_MS;
    if (host !== state.host || stale) {
        await prisma.sessionState
            .update({
                where: { sessionId },
                data: { ...(stale ? { lastSeenAt: new Date() } : {}), host }
            })
            .catch(() => undefined);
    }
    // 7a. The device behind a session that is through every gate is one the
    //     account knows from now on, under every mark it shows - on the same
    //     clock as the stamp, and at once when a mark arrives the first request
    //     did not carry. Never fatal.
    if (stale || markChanges) {
        await noteDeviceMarks({
            userId,
            sessionId,
            sessionCreatedAt,
            marks: {
                browserMark: marks.browserMark ?? state.browserMark,
                machineMark: marks.machineMark ?? state.machineMark
            },
            risk: state.risk ?? null
        });
    }

    return { ok: true, view: state };
}

/**
 * End a session the risk engine proved was in two places, and say so: the audit
 * entry with what was compared, the account's alert, the device flagged, the
 * sessions it let in ended with it, and the address handed to the firewall as a
 * browser check (never a block - it may be a network the owner shares).
 * Only the request that actually ended it reports.
 */
async function endStolenSession(input: {
    userId: string;
    sessionId: string;
    state: {
        userAgent: string | null;
        userAgentBrands: string | null;
        userAgentPlatform: string | null;
        browserMark: string | null;
        machineMark: string | null;
    };
    verdict: RiskVerdict;
    ip: string | null;
    asked: { userAgent: string | null; brands: string | null; platform: string | null };
}): Promise<void> {
    const { userId, sessionId, state, verdict, ip, asked } = input;
    if (!(await revokeSession(sessionId, "compromised"))) return;
    const family = await afterStolenSession({
        userId,
        sessionId,
        breach: verdict.breach,
        mark: deviceMarkOf(state)
    });
    for (const member of family) await revokeSession(member, "compromised");
    await recordAudit({
        actorId: userId,
        action: "account.session.compromised",
        targetType: "session",
        targetId: sessionId,
        metadata: {
            breach: verdict.breach,
            reasons: [verdict.breach],
            ip,
            was: sessionClient({ userAgent: null, state }).label,
            now: describeClient(asked.userAgent, asked.brands, asked.platform).label,
            nowPlatform: asked.platform,
            family: family.length,
            ...verdict.detail
        }
    });
    await notifySessionCompromised({
        userId,
        report: {
            device: sessionClient({ userAgent: null, state }).label,
            breach: verdict.breach,
            ip,
            userAgent: asked.userAgent,
            brands: asked.brands,
            platform: asked.platform,
            at: new Date()
        }
    });
    await reportStolenAddress(ip, verdict.breach);
}

/**
 * End a session as stolen from outside the guard: the browser's own proof call
 * found a device key that answered wrongly, or a session that lost its key.
 */
export async function revokeStolenSession(
    userId: string,
    sessionId: string,
    verdict: RiskVerdict
): Promise<void> {
    const state = await prisma.sessionState.findUnique({
        where: { sessionId },
        select: {
            userId: true,
            userAgent: true,
            userAgentBrands: true,
            userAgentPlatform: true,
            browserMark: true,
            machineMark: true
        }
    });
    if (!state || state.userId !== userId) return;
    await endStolenSession({
        userId,
        sessionId,
        state,
        verdict,
        ip: (await clientIp()) ?? null,
        asked: await requestClient()
    });
}

/** What this request said it was, in the three headers that say it. Read once:
 *  the refusal, the log entry and the alert all describe the same request. */
async function requestClient(): Promise<{
    userAgent: string | null;
    brands: string | null;
    platform: string | null;
}> {
    const [userAgent, brands, platform] = await Promise.all([
        clientUserAgent(),
        clientUserAgentBrands(),
        clientUserAgentPlatform()
    ]);
    return { userAgent: userAgent ?? null, brands: brands ?? null, platform: platform ?? null };
}

/**
 * Whether this request is somebody other than whoever opened the session.
 *
 * Read off the session's own recorded client rather than better-auth's column,
 * which is written once at sign-in and never followed - the same reading every
 * screen names the device by, so what refuses a session is what the alert about
 * it will say.
 *
 * The comparison itself is `bindingBreach` and lives in core, because every one
 * of its judgment calls is a false positive waiting to happen and each of them
 * is worth being able to state and check on its own.
 */
function breachOf(
    state: {
        userAgent: string | null;
        userAgentBrands: string | null;
        userAgentPlatform: string | null;
        ip: string | null;
        pinToAddress: boolean | null;
    },
    settings: { bindSessionsToClient: boolean; pinSessionsToAddress: string } | null | undefined,
    asked: { userAgent: string | null; brands: string | null; platform: string | null },
    ip: string | null
): BindingBreach | null {
    // No settings row means the account has never opened Security, which is the
    // common case and carries the defaults - the client binding among them.
    const bindClient = settings?.bindSessionsToClient ?? true;
    const pinScope = (settings?.pinSessionsToAddress ?? "off") as AddressPinScope;
    if (!bindClient && pinScope === "off" && state.pinToAddress !== true) return null;

    const was = sessionClient({ userAgent: null, state });
    const here = describeClient(asked.userAgent, asked.brands, asked.platform);
    return bindingBreach(
        { bindClient, pinScope, pinThisSession: state.pinToAddress },
        {
            os: was.os,
            browser: was.browser,
            claimedOs: was.claimedOs,
            claimedBrowser: was.claimedBrowser,
            // Which headers the session was recorded WITH. A session opened over
            // http, or before Polaris kept them, has neither - and each half of
            // its reading has to be compared against the user-agent's rather
            // than against a hinted one that names things it never could.
            brandHinted: state.userAgentBrands !== null,
            platformHinted: state.userAgentPlatform !== null,
            ip: state.ip,
            handheld: isHandheld(was.os)
        },
        {
            os: here.os,
            browser: here.browser,
            claimedOs: here.claimedOs,
            claimedBrowser: here.claimedBrowser,
            brandHinted: asked.brands !== null,
            platformHinted: asked.platform !== null,
            ip
        }
    );
}

/** What a new session owes while the request that claimed it is still working
 *  out what its sign-in proved. Read as owing a step, never as owing nothing. */
const STEP_UP_DECIDING = "deciding";

/**
 * The request that lost the race to create a session's row. It takes the
 * winner's answer - once the winner has one. Waiting is bounded: past it, a row
 * still deciding is reported as owing a step, which only ever holds a session
 * back.
 */
async function adoptRacedState(sessionId: string): Promise<{ approval: string; stepUp: boolean }> {
    for (let attempt = 0; attempt < 30; attempt += 1) {
        const existing = await prisma.sessionState.findUnique({
            where: { sessionId },
            select: { approval: true, stepUp: true }
        });
        // No row means the insert failed for a reason other than the race (a
        // session deleted mid-request, say); refuse rather than guess.
        if (!existing) return { approval: "denied", stepUp: false };
        if (existing.stepUp !== STEP_UP_DECIDING) {
            return { approval: existing.approval, stepUp: existing.stepUp !== null };
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return { approval: "approved", stepUp: true };
}

/**
 * Whether a brand-new session continues one this account already holds, carried
 * to another address of this Polaris by `/api/instance/handoff/redeem`.
 *
 * Three things have to agree, so a real sign-in is never mistaken for one: the
 * sign-in note says it was a move, the redeem marked this very session (the note
 * alone is per account, and another browser's sign-in at the same moment could
 * collect it), and the session it came from is still this account's, live,
 * approved and owing nothing. The redeem already refused a ticket presented by
 * another browser than the one that asked for it.
 */
async function continuesSession(
    userId: string,
    sessionId: string,
    signIn: CollectedSignIn
): Promise<boolean> {
    if (signIn.method !== "address-handoff" || !signIn.authorizedBy) return false;
    if (!(await takeContinuation(sessionId))) return false;
    const from = await prisma.sessionState
        .findFirst({
            where: {
                sessionId: signIn.authorizedBy.sessionId,
                userId,
                approval: "approved",
                stepUp: null,
                newDeviceRule: null,
                session: { expiresAt: { gt: new Date() } }
            },
            select: { sessionId: true }
        })
        .catch(() => null);
    return from !== null;
}

/**
 * Record a newly seen session. It starts pending only when the user asked for
 * approvals AND there is another live, approved session that could grant one -
 * otherwise the requirement would strand them with no way in.
 *
 * An account with an authenticator armed is never held: the sign-in already
 * answered a challenge, and asking a second session to allow it as well would
 * gate one sign-in twice for one proof of identity. Which of the two an account
 * uses is its own choice, made in Account > Security.
 *
 * A session that continues an approved one is exempt: better-auth replaces the
 * session when an authenticator is armed or removed, and the replacement is the
 * same person on the same device. The session being replaced leaves a
 * single-use, address-bound pass behind for it (see beginSessionRotation).
 *
 * This is also where the sign-in that opened the session is collected. The sign-in
 * itself happened in an earlier request - two earlier requests when a second
 * factor was answered - so what each of them proved was left on the account and
 * is picked up here, once, and written against the session it belongs to.
 *
 * A single navigation resolves the session more than once (the layout and the
 * page render concurrently), so two callers can reach this at the same moment for
 * the same brand-new session. The loser of that race adopts the row the winner
 * wrote rather than failing the request, and only the winner announces it.
 */
async function createSessionState(input: {
    userId: string;
    sessionId: string;
    ip: string | undefined;
    country: string | null;
    requireApproval: boolean;
    twoFactorEnabled: boolean;
    /** The device the session runs on, when its client claimed one. */
    deviceKey?: string | null;
    deviceName?: string | null;
    /** The browser and computer it lives in (`requestDeviceMarks`). */
    marks?: DeviceMarks;
    /** The exit of the account's own VPN the session was opened on, if any. */
    vpnExitIp?: string | null;
    sessionCreatedAt: Date;
    /** The session limits and new-device rule that apply to the account. */
    limits: EffectiveSessionLimits;
    isAdmin: boolean;
}): Promise<{ approval: string; stepUp: boolean; limitHeld?: boolean }> {
    let approval = "approved";
    const limitHeld = input.limits.maxSignedIn !== null;
    if (input.requireApproval && !(await consumeSessionRotation(input.userId, input.ip ?? null))) {
        const approver = await prisma.sessionState.findFirst({
            where: {
                userId: input.userId,
                approval: "approved",
                // A session still owing factors is not signed in yet, so it
                // cannot be the device asked to let another one in.
                stepUp: null,
                newDeviceRule: null,
                sessionId: { not: input.sessionId },
                session: { expiresAt: { gt: new Date() } }
            },
            select: { sessionId: true }
        });
        if (approver) approval = "pending";
    }

    const [userAgent, userAgentBrands, userAgentPlatform, host] = await Promise.all([
        clientUserAgent(),
        clientUserAgentBrands(),
        clientUserAgentPlatform(),
        clientHost()
    ]);
    // The row is claimed before the sign-in's note is collected, and it starts
    // out owing a step that is still being decided. Two requests racing for the
    // same new session must not both collect the note: the one that loses the
    // insert would see no second factor, decide nothing is owed, and let the
    // session through before the other had worked out it owed more. Claiming
    // first means only the winner collects, and the loser waits for its answer.
    try {
        await prisma.sessionState.create({
            data: {
                sessionId: input.sessionId,
                userId: input.userId,
                approval,
                ip: input.ip ?? null,
                vpnExitIp: input.vpnExitIp ?? null,
                country: input.country,
                stepUp: STEP_UP_DECIDING,
                userAgent: userAgent ?? null,
                userAgentBrands: userAgentBrands ?? null,
                userAgentPlatform: userAgentPlatform ?? null,
                host: host ?? null,
                deviceKey: input.deviceKey ?? null,
                deviceName: input.deviceName ?? null,
                browserMark: input.marks?.browserMark ?? null,
                machineMark: input.marks?.machineMark ?? null,
                // Waiting for a seat under the signed-in cap, which it is given
                // (or not) once every other gate has let it through.
                limitHeldAt: limitHeld ? new Date() : null
            }
        });
    } catch {
        return { ...(await adoptRacedState(input.sessionId)), limitHeld };
    }

    const signIn = await takeSignInRecord(input.userId, input.sessionId, input.ip ?? null);
    // A tab carried here from another address of this Polaris is the session it
    // came from, on the same browser: it is not held for approval, owes no
    // factor that session already answered, and is not announced as a sign-in.
    const continued = await continuesSession(input.userId, input.sessionId, signIn);
    if (continued && approval === "pending") approval = "approved";
    // What the sign-in still owes under the account's second-factor policy, and
    // the country it came from when the policy had to look it up.
    let policy: { stepUp: string | null; country: string | null } = {
        stepUp: null,
        country: input.country
    };
    if (!continued) {
        policy = await beginSignInStepUp({
            userId: input.userId,
            sessionId: input.sessionId,
            ip: input.ip,
            country: input.country,
            // No note at all for an account with a second factor - it ran out
            // because the first page came late, or another sign-in took it - says
            // nothing about which factor answered. It counts as one factor that is
            // none of the methods, so the policy still asks for what it asks of
            // every other sign-in; reading it as "no challenge" would let a sign-in
            // skip the extra step just by waiting before its first page.
            factor:
                signIn.secondFactor ??
                (signIn.method === null && input.twoFactorEnabled ? "code" : null),
            method: signIn.method,
            userAgent: userAgent ?? null
        });
    }
    // A device the account has never used, under the new-device rule. Decided
    // before the row is written below, so everything the sign-in owes lands in
    // one statement: a request racing this one waits for that write and must
    // never read a row that owes less than it will.
    const device = continued
        ? null
        : await judgeNewDevice({
              userId: input.userId,
              sessionId: input.sessionId,
              marks: deviceMarksOf(input.marks),
              limits: input.limits,
              isAdmin: input.isAdmin,
              signIn,
              owesStep: policy.stepUp !== null,
              approval
          });
    const origin = () =>
        describeOrigin(input.ip, input.country, userAgent, userAgentBrands, userAgentPlatform);
    if (device?.action === "refuse") {
        if (await revokeSession(input.sessionId, "new-device")) {
            await recordAudit({
                actorId: input.userId,
                action: "account.signin.new-device-refused",
                targetType: "session",
                targetId: input.sessionId,
                metadata: { ip: input.ip ?? null }
            });
            await notifyNewDevice({
                userId: input.userId,
                sessionId: input.sessionId,
                outcome: "refused",
                origin: origin()
            });
        }
        return { approval: "refused", stepUp: false };
    }
    const heldApproval = device?.action === "approve" && approval !== "pending";
    if (heldApproval) approval = "pending";
    const stepUp = policy.stepUp ?? device?.stepUp ?? null;
    const decided = await prisma.sessionState.updateMany({
        where: { sessionId: input.sessionId },
        data: {
            ...(continued || heldApproval ? { approval } : {}),
            ...(device?.held ? { newDeviceRule: device.held } : {}),
            country: policy.country,
            stepUp,
            signInMethod: signIn.method,
            secondFactor: signIn.secondFactor,
            // Set only for a sign-in somebody else had to answer for - a
            // scanned code. The other way in that needs an answer, the
            // approval on Account > Sessions, comes after this row exists
            // and writes itself onto it there.
            authorizedBySessionId: signIn.authorizedBy?.sessionId ?? null,
            authorizedByDevice: signIn.authorizedBy?.device ?? null,
            keyVouched: signIn.keyVouched === true || (await keyVouchedBy(input.userId, signIn))
        }
    });
    // The row went away under us (the session was ended mid-request). What is
    // left must not read as a session that owes nothing.
    if (decided.count === 0) return { approval, stepUp: true, limitHeld };

    // The risk engine's first look: dates the device, scores the sign-in and
    // sets what this session is allowed (lib/session-risk). Never throws.
    await openSessionRisk({
        userId: input.userId,
        sessionId: input.sessionId,
        sessionCreatedAt: input.sessionCreatedAt,
        marks: input.marks,
        platform: userAgentPlatform ?? null,
        country: policy.country,
        // A device still held by the new-device rule is dated once it clears.
        recordDevice: !device?.held,
        signInMethod: signIn.method
    });
    if (device && !device.known && input.limits.newDeviceSessionMinutes !== null)
        await seats.capNewDeviceSession(input.sessionId, input.limits.newDeviceSessionMinutes);

    // The account's register of the browsers it has ever been signed in from,
    // which is what dates a device for the new-device wait. Written here because
    // this runs exactly once per session, at the sign-in that opened it.
    await rememberAccountDevice(input.userId, {
        userAgent,
        userAgentBrands,
        userAgentPlatform,
        ip: input.ip,
        host
    });

    // The session carries this too, but a session ends and this does not: it is
    // what lets somebody read back how their account was signed into last month.
    await recordAudit({
        actorId: input.userId,
        action: "account.signin",
        targetType: "session",
        targetId: input.sessionId,
        sessionId: input.sessionId,
        metadata: {
            method: signIn.method,
            secondFactor: signIn.secondFactor,
            // The session row holds these too, and goes when the session does:
            // this is what an ended session is still described from.
            device: describeDevice(userAgent, userAgentBrands, userAgentPlatform),
            ...(policy.country ? { country: policy.country } : {}),
            // Named in the log as well as on the session: the session ends, this
            // does not, and "which of my devices let that one in" is a question
            // asked long after the answer has been signed out.
            ...(signIn.authorizedBy ? { authorizedBy: signIn.authorizedBy.device } : {}),
            // A move to another address of this Polaris rather than a sign-in:
            // kept in the log as what it was, and not announced.
            ...(continued ? { continued: true } : {}),
            // What the new-device rule did with this sign-in, when it applied.
            ...(device && !device.known ? { newDevice: device.action } : {})
        }
    });
    // Announced as a new device rather than as an ordinary sign-in when the
    // account has a rule about new devices: one alert, the one worth reading.
    const announceNewDevice = device !== null && !device.known && input.limits.newDevice !== "off";
    // A sign-in that still owes a factor is not signed in yet: it is neither
    // listed nor announced until the guard lets it through (`announceCompleted`).
    const incomplete =
        !continued &&
        (stepUp !== null ||
            (await owesPhishingResistantSignIn(input.userId, input.sessionId, input.isAdmin)));
    if (incomplete)
        await prisma.sessionState.update({
            where: { sessionId: input.sessionId },
            data: { signInIncomplete: true }
        });
    const heldNow = incomplete || (device !== null && device.held !== null);
    // A sign-in waiting for approval has its own alert below, which says the same.
    if (announceNewDevice && approval !== "pending") {
        await notifyNewDevice({
            userId: input.userId,
            sessionId: input.sessionId,
            outcome: heldNow ? "held" : "signed-in",
            origin: origin()
        });
    }

    if (approval === "pending") {
        await recordAudit({
            actorId: input.userId,
            action: "account.signin.awaiting-approval",
            targetType: "session",
            targetId: input.sessionId
        });
        await notify({
            userId: input.userId,
            event: "account.signin",
            title: (await wordsFor(input.userId, "notices"))("session.awaitingApproval"),
            body: describeOrigin(
                input.ip,
                input.country,
                userAgent,
                userAgentBrands,
                userAgentPlatform
            ),
            href: "/account/sessions",
            actionRequired: true
        });
    } else if (!continued && !announceNewDevice && !incomplete) {
        // Only for a session that can actually be used. One still waiting has its
        // own alert above, and announcing it twice would report a sign-in that
        // has not happened yet as one that has. Nor for a continuation: the same
        // person on the same browser, moved to another address of this Polaris by
        // the page itself - an alert for that is one they learn to dismiss, and
        // the next one may be real.
        await notifySessionOpened({
            userId: input.userId,
            sessionId: input.sessionId,
            origin: describeOrigin(
                input.ip,
                input.country,
                userAgent,
                userAgentBrands,
                userAgentPlatform
            )
        });
    }
    return { approval, stepUp: stepUp !== null, limitHeld };
}

/** Marks a held sign-in as complete and announces it, once however many requests race. */
async function announceCompleted(
    userId: string,
    sessionId: string,
    state: {
        ip: string | null;
        country: string | null;
        userAgent: string | null;
        userAgentBrands: string | null;
        userAgentPlatform: string | null;
    }
): Promise<void> {
    const { count } = await prisma.sessionState.updateMany({
        where: { sessionId, signInIncomplete: true },
        data: { signInIncomplete: false }
    });
    if (count !== 1) return;
    await notifySessionOpened({
        userId,
        sessionId,
        origin: describeOrigin(
            state.ip,
            state.country,
            state.userAgent,
            state.userAgentBrands,
            state.userAgentPlatform
        )
    });
}

/**
 * What the new-device rule does with a sign-in (core `newDeviceAction`), with
 * what it needs read only when the answer depends on it. Null when neither the
 * rule nor the new-device ceiling is set, which costs nothing.
 *
 * `held` is the rule the session is held to until it clears - the device is
 * dated as known only then. A step that cannot be asked degrades to an alert:
 * a rule must never ask for something nobody can answer.
 */
async function judgeNewDevice(input: {
    userId: string;
    sessionId: string;
    marks: string[];
    limits: EffectiveSessionLimits;
    isAdmin: boolean;
    signIn: CollectedSignIn;
    owesStep: boolean;
    approval: string;
}): Promise<{
    known: boolean;
    action: NewDeviceAction;
    held: "second-step" | "passkey" | "block" | null;
    stepUp: string | null;
} | null> {
    const { limits } = input;
    if (limits.newDevice === "off" && limits.newDeviceSessionMinutes === null) return null;
    try {
        const standing = await seats.deviceStanding(input.userId, input.sessionId, input.marks);
        if (standing.known) return { known: true, action: "allow", held: null, stepUp: null };
        const rule = limits.newDevice;
        const [hasPasskey, approver] = await Promise.all([
            rule === "passkey" || rule === "block"
                ? prisma.passkey
                      .count({ where: { userId: input.userId, disabledAt: null } })
                      .then((count) => count > 0)
                : false,
            rule === "block"
                ? input.approval === "pending" || seats.hasApprover(input.userId, input.sessionId)
                : false
        ]);
        let action = newDeviceAction({
            rule,
            ruleFrom: limits.from.newDevice,
            known: false,
            firstDevice: standing.firstDevice,
            isAdmin: input.isAdmin,
            signInMethod: input.signIn.method,
            secondFactor: input.signIn.secondFactor,
            alreadyOwesStep: input.owesStep,
            // Whether a code can reach the account is asked by planning one.
            canAskStep: true,
            hasPasskey,
            hasApprover: approver
        });
        let stepUp: string | null = null;
        if (action === "second-step" && !input.owesStep) {
            stepUp = await planAskAgain(input.userId, "new-device");
            if (!stepUp) action = "notify";
        }
        const held =
            action === "second-step"
                ? "second-step"
                : action === "passkey"
                  ? "passkey"
                  : action === "approve"
                    ? "block"
                    : null;
        return { known: false, action, held, stepUp };
    } catch (error) {
        // An unreadable answer is no rule, the behavior before rules existed:
        // a lookup failing must not be what locks somebody out.
        console.error("polaris: new-device rule not applied:", error);
        return null;
    }
}

/** Where `guardSession` hands a session's device to the registry; see the call. */
function trackSessionDevice(input: {
    userId: string;
    sessionId: string;
    state: {
        ip?: string | null;
        country?: string | null;
        deviceId?: string | null;
        deviceKey?: string | null;
        mobileKeyId?: string | null;
        browserMark?: string | null;
        machineMark?: string | null;
        lastSeenAt: Date;
    } | null;
    marks: { browserMark?: string | null; machineMark?: string | null };
    claimedKey: string | null;
    moved: string | null;
    changed: boolean;
}): void {
    const { state } = input;
    if (state?.deviceId && input.moved) {
        void deviceRegistry.noteDeviceAddress({
            userId: input.userId,
            deviceId: state.deviceId,
            from: state.ip ?? null,
            to: input.moved
        });
    }
    // A new session has no row to place yet; its next request places it.
    if (!state || (state.deviceId && !input.changed)) return;
    const machine = input.marks.machineMark ?? state.machineMark ?? null;
    const key = input.claimedKey ?? state.deviceKey ?? null;
    void deviceRegistry.settleSessionDevice(input.userId, {
        kind: "session",
        id: input.sessionId,
        browserMark: input.marks.browserMark ?? state.browserMark ?? null,
        machineMark: machine,
        deviceKey: key,
        phoneKey: state.mobileKeyId ?? null,
        app: state.mobileKeyId ? "phone" : machine || key ? "desktop" : "browser",
        ip: state.ip ?? null,
        country: state.country ?? null,
        lastSeenAt: state.lastSeenAt
    });
}
