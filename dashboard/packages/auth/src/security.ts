/**
 * A user's own security settings: the quick-unlock PIN, the session limits, the
 * login-approval switch, the recovery questions, and the network rules that
 * govern where the account may sign in from.
 *
 * Secrets are hashed through better-auth's context, the same slow hasher that
 * stores passwords, so there is one source of truth for how a credential is
 * protected. Every mutation that weakens a control (setting or clearing the PIN,
 * replacing the recovery questions) re-verifies the current password first, so
 * a hijacked session cannot quietly install its own way back in.
 */

import { prisma } from "@polaris/db";
import { hashPassword, verifyPassword as verifyHash } from "better-auth/crypto";
import type { Auth } from "./auth.js";
import { repairCredentialAccounts } from "./provision.js";
import { securityProfileFor } from "./security-profile.js";
import {
    parseStringList,
    profileWindowMs,
    securityProfileForSession,
    securityProfileRules,
    stringifyList,
    TWO_FACTOR_DELIVERY_METHODS,
    TWO_FACTOR_METHODS,
    type AccessRulesInput,
    type ActiveSecurityProfile,
    type AddressPinScope,
    type TwoFactorDeliveryMethod,
    type TwoFactorMethod,
    type TwoFactorPreferencesInput
} from "@polaris/core";

/** The effective settings for a user, with the defaults an absent row implies. */
export interface UserSecuritySettings {
    hasPin: boolean;
    /** How many digits the PIN has, or null when none is set or it is not
     *  known yet. Not a secret: the prompt shows it, as a phone does. */
    pinLength: number | null;
    idleLockMinutes: number;
    sessionMaxMinutes: number;
    requireLoginApproval: boolean;
    /** Answer the challenge after a sign-in with a connected account as well.
     *  What this account asks of itself; the instance can ask for it regardless. */
    challengeConnectionSignIn: boolean;
    /** A link emailed to this account signs it in, with no password. Off unless
     *  the account asked for it. */
    emailLinkSignIn: boolean;
    /** Whether the username may stand in for the address at sign-in. */
    usernameSignIn: boolean;
    /** Ask for a passkey as soon as a sign-in or vault unlock screen opens, on a
     *  browser that has already used one of this account's passkeys itself. */
    autoPasskey: boolean;
    /** Second-factor methods that send a code, beyond the authenticator. */
    twoFactorMethods: TwoFactorDeliveryMethod[];
    /** The method the challenge offers first. */
    twoFactorPreferred: TwoFactorMethod;
    /** The factor is armed, but with a TOTP secret the owner was never shown -
     *  they met the requirement with an email code. Nothing may offer them an
     *  authenticator while this is true. */
    totpUnclaimed: boolean;
    /** Days a device newly seen on the account waits before it may change any
     *  of this. 0 when the account asks for no wait. */
    newDeviceGraceDays: number;
    /** Refuse a session used from a different browser or system than the one it
     *  was opened in. On unless the account turned it off. */
    bindSessionsToClient: boolean;
    /** Which of this account's sessions are tied to the address they were opened
     *  at: off | all | desktop | mobile. */
    pinSessionsToAddress: AddressPinScope;
    allowedCidrs: string[];
    allowedCountries: string[];
    allowedContinents: string[];
    groupIds: string[];
}

const DEFAULTS: UserSecuritySettings = {
    hasPin: false,
    pinLength: null,
    idleLockMinutes: 0,
    sessionMaxMinutes: 0,
    requireLoginApproval: false,
    challengeConnectionSignIn: false,
    emailLinkSignIn: false,
    // On, because it is how every account has always worked: an account with no
    // row of its own must behave exactly as it did before this setting existed.
    usernameSignIn: true,
    // On: it saves a press and nothing else - the passkey still asks for the
    // face, finger or PIN that guards it.
    autoPasskey: true,
    twoFactorMethods: [],
    twoFactorPreferred: "totp",
    // An account with no row of its own armed its factor through better-auth
    // directly, which is to say by scanning a QR code. Its authenticator is real.
    totpUnclaimed: false,
    newDeviceGraceDays: 0,
    // On for an account that has never opened Security, which is most of them.
    // It costs nothing anybody notices and it is the whole of the answer to a
    // cookie pasted into another browser.
    bindSessionsToClient: true,
    pinSessionsToAddress: "off",
    allowedCidrs: [],
    allowedCountries: [],
    allowedContinents: [],
    groupIds: []
};

/** Read the credential password hash for a user, or null if they have none. */
async function credentialHash(userId: string): Promise<string | null> {
    const account = await prisma.account.findFirst({
        where: { userId, providerId: "credential" },
        select: { password: true }
    });
    return account?.password ?? null;
}

/** Verify a user's current password against their stored credential hash. */
async function verifyPassword(auth: Auth, userId: string, password: string): Promise<boolean> {
    const hash = await credentialHash(userId);
    if (!hash) return false;
    const ctx = await auth.$context;
    return ctx.password.verify({ hash, password });
}

/**
 * Hash a low-entropy secret (PIN, recovery answer, a sent code) with the password
 * hasher, so everything short enough to be guessed is stored the same slow way.
 * better-auth's own hasher, not the account's (`ctx.password`): these are never
 * an account password, so its OPAQUE fallback and timing floor are not theirs.
 */
export async function hashSecret(_auth: Auth, value: string): Promise<string> {
    return hashPassword(value);
}

/** Check a value against a hash written by hashSecret. */
export async function verifySecret(_auth: Auth, hash: string, value: string): Promise<boolean> {
    return verifyHash({ hash, password: value });
}

/**
 * The user's effective security settings, including the groups they attached
 * themselves. Groups an administrator enforced are deliberately absent: this
 * feeds the account's own editor, and what it does not show it cannot detach.
 */
export async function getUserSecurity(userId: string): Promise<UserSecuritySettings> {
    const [row, bindings] = await Promise.all([
        prisma.userSecurity.findUnique({ where: { userId } }),
        prisma.userAccessGroup.findMany({
            where: { userId, enforced: false },
            select: { groupId: true }
        })
    ]);
    const groupIds = bindings.map((binding) => binding.groupId);
    if (!row) return { ...DEFAULTS, groupIds };
    return {
        hasPin: row.pinHash !== null,
        pinLength: row.pinHash !== null ? row.pinLength : null,
        idleLockMinutes: row.idleLockMinutes,
        sessionMaxMinutes: row.sessionMaxMinutes,
        requireLoginApproval: row.requireLoginApproval,
        challengeConnectionSignIn: row.challengeConnectionSignIn,
        emailLinkSignIn: row.emailLinkSignIn,
        usernameSignIn: row.usernameSignIn,
        autoPasskey: row.autoPasskey,
        twoFactorMethods: parseDeliveryMethods(row.twoFactorMethods),
        twoFactorPreferred: parsePreferredMethod(row.twoFactorPreferred),
        totpUnclaimed: row.totpUnclaimed,
        newDeviceGraceDays: row.newDeviceGraceDays,
        bindSessionsToClient: row.bindSessionsToClient,
        pinSessionsToAddress: row.pinSessionsToAddress as AddressPinScope,
        allowedCidrs: parseStringList(row.allowedCidrs),
        allowedCountries: parseStringList(row.allowedCountries),
        allowedContinents: parseStringList(row.allowedContinents),
        groupIds
    };
}

/** Create-or-update the settings row for a user with a partial change. Exported
 *  for this package only - the row holds the transient sign-in note as well as
 *  the settings, and both are written the same way; it is deliberately not part
 *  of the package's public surface. */
export async function upsertSecurity(
    userId: string,
    data: Parameters<typeof prisma.userSecurity.update>[0]["data"]
): Promise<void> {
    await prisma.userSecurity.upsert({
        where: { userId },
        create: { userId, ...data } as Parameters<typeof prisma.userSecurity.create>[0]["data"],
        update: data
    });
}

/** Set how long a session may idle before locking, and how long it may live. */
export async function updateSessionLimits(
    userId: string,
    limits: { idleLockMinutes: number; sessionMaxMinutes: number }
): Promise<void> {
    await upsertSecurity(userId, limits);
}

/** Turn the "new sign-ins need approval" gate on or off. */
export async function setLoginApprovalRequired(userId: string, required: boolean): Promise<void> {
    await upsertSecurity(userId, { requireLoginApproval: required });
}

/**
 * Ask for the second-factor challenge after a sign-in with a connected account,
 * or stop asking.
 *
 * No password check, unlike the controls above: this only ever adds a step to
 * the account's own sign-in. Turning it back off costs nothing an attacker
 * holding the session could not already do - they are signed in - and the
 * instance's own demand is read separately, so this cannot drop that.
 */
export async function setConnectionSignInChallenge(
    userId: string,
    challenge: boolean
): Promise<void> {
    await upsertSecurity(userId, { challengeConnectionSignIn: challenge });
}

/**
 * Let a link emailed to this account sign it in, or stop letting it.
 *
 * The account's own decision, and it is a real one: with it on, whoever can read
 * that mailbox can open the account without knowing the password. Off is the
 * default and stays the default for an account that never says otherwise.
 */
export async function setEmailLinkSignIn(userId: string, enabled: boolean): Promise<void> {
    await upsertSecurity(userId, { emailLinkSignIn: enabled });
}

export async function setUsernameSignIn(userId: string, enabled: boolean): Promise<void> {
    await upsertSecurity(userId, { usernameSignIn: enabled });
}

/**
 * Ask for the passkey on its own when a sign-in or unlock screen opens, or wait
 * for the button.
 *
 * Convenience only, in both directions: the passkey still proves who is there,
 * so neither value lets anybody in who could not get in by pressing the button.
 */
export async function setAutoPasskey(userId: string, enabled: boolean): Promise<void> {
    await upsertSecurity(userId, { autoPasskey: enabled });
}

/**
 * The address behind a username, when that account allows being reached that
 * way.
 *
 * The whole of the setting is here. A username is public in this deployment - it
 * is how somebody is mentioned, searched for and linked to - so an account that
 * accepts it at sign-in has published the first half of its credential. Turning
 * this off means an attacker needs the address as well, which is not handed out.
 *
 * Null for a username nobody has, for an account that has turned this off, and
 * for one that is banned - all the same answer, so the sign-in screen cannot be
 * used to find out which usernames exist or which have this on.
 */
export async function emailForUsername(username: string): Promise<string | null> {
    const value = username.trim().toLowerCase();
    if (!value) return null;
    const user = await prisma.user.findUnique({
        where: { username: value },
        select: { id: true, email: true, bannedAt: true }
    });
    if (!user || user.bannedAt) return null;
    return (await getUserSecurity(user.id)).usernameSignIn ? user.email : null;
}

/**
 * The address behind a phone number, for signing in with the number and the
 * password (or the phone approval) instead of the address.
 *
 * Only a number its owner has verified counts, and only when exactly one
 * account holds it verified - any of its numbers, not only the primary. A
 * number two accounts share names neither, so it
 * never picks one of them at random. Null for a number nobody has, for one that
 * is not verified, for one shared, and for a banned account - all the same
 * answer, so the sign-in screen cannot be used to find out which is which.
 *
 * `phone` is already in international form (`phoneShapeField`); both the form
 * it was typed in and its E.164 spelling are looked for, since numbers stored
 * before that check existed are kept as they were typed.
 */
export async function emailForPhone(phone: string, e164: string | null): Promise<string | null> {
    const spellings = [
        ...new Set([phone, e164].filter((value): value is string => Boolean(value)))
    ];
    if (spellings.length === 0) return null;
    const rows = await prisma.userPhone.findMany({
        where: { phone: { in: spellings }, verifiedAt: { not: null } },
        select: { user: { select: { email: true, bannedAt: true } } },
        // Per account: one account may hold both spellings of the same number.
        distinct: ["userId"],
        take: 2
    });
    if (rows.length !== 1) return null;
    const user = rows[0]!.user;
    return user.bannedAt ? null : user.email;
}

/**
 * Whether an emailed link may sign this address in.
 *
 * Answered from the address rather than from a user id because that is all the
 * sign-in screen and the send path ever have. An address with no account answers
 * the same as one that has not asked for this - false - so neither the screen nor
 * the mail says which addresses are registered here.
 */
export async function emailLinkSignInAllowed(email: string): Promise<boolean> {
    const user = await prisma.user.findUnique({
        where: { email: email.trim().toLowerCase() },
        select: { id: true, bannedAt: true }
    });
    if (!user || user.bannedAt) return false;
    // Advanced protection only lets a passkey in, so a link that could never
    // finish the sign-in is not sent at all.
    if (await advancedProtectionEnrolled(user.id)) return false;
    return (await getUserSecurity(user.id)).emailLinkSignIn;
}

/**
 * Whether advanced protection holds this account: every session opened with a
 * passkey or a security key, and no way in that a phished password, mailbox or
 * connected account could stand in for. The account enrolled itself (Lockdown, or
 * Custom with it ticked, and accounts that enrolled before it was part of the
 * profile), or the profile it is held to - the instance's Lockdown - turns it on.
 */
export async function advancedProtectionEnrolled(userId: string): Promise<boolean> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { advancedProtectionAt: true }
    });
    if (row?.advancedProtectionAt) return true;
    const profile = await securityProfileFor(userId);
    return profile !== null && securityProfileRules(profile).advancedProtection;
}

/**
 * Whether advanced protection asks this session for a passkey sign-in: the
 * account is enrolled, and the session was opened after it enrolled some way
 * other than a passkey. Sessions already open when the owner enrolled keep
 * working - enrolling is never what signs somebody out of their own devices.
 *
 * A sign-in let in by scanning or typing its code on a device of the same
 * account that itself signed in with a passkey counts as one (`keyVouched`).
 * That is the way in for a device whose browser cannot answer a passkey at all,
 * such as the iPhone app's web view on a self-hosted address, and refusing it
 * left an enrolled owner with no way into the app (docs/bugs BUG-0508).
 */
export async function advancedProtectionOwesKey(
    userId: string,
    sessionId: string
): Promise<boolean> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { advancedProtectionAt: true }
    });
    if (!row?.advancedProtectionAt) return false;
    const [session, passkey] = await Promise.all([
        prisma.session.findUnique({ where: { id: sessionId }, select: { createdAt: true } }),
        sessionMeetsKeyRequirement(sessionId)
    ]);
    if (passkey) return false;
    if (session && session.createdAt < row.advancedProtectionAt) return false;
    return true;
}

/**
 * Whether the security profile this account is held to asks this session for a
 * passkey sign-in: the profile is Maximum, the session was opened after it was
 * chosen, and some other way than a passkey. Like advanced protection, a session
 * already open when the profile was chosen keeps working - choosing it is never
 * what signs anybody out.
 *
 * `known` is the profile when the caller already read it this request.
 */
export async function securityProfileOwesKey(
    userId: string,
    sessionId: string,
    known?: ActiveSecurityProfile | null
): Promise<boolean> {
    const profile = known === undefined ? await securityProfileFor(userId) : known;
    if (!profile || !securityProfileRules(profile).phishingResistant) return false;
    const session = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { createdAt: true }
    });
    if (!session) return false;
    const bound = securityProfileForSession(profile, session.createdAt);
    if (!bound || !securityProfileRules(bound).phishingResistant) return false;
    return !(await sessionOpenedWithPasskey(sessionId));
}

/** How long a spent backup code keeps the way open to register a new key. */
export const KEY_RECOVERY_WINDOW_MS = 15 * 60 * 1000;

/** Whether a backup code spent on this session still lets it register a key. */
export async function keyRecoveryOpen(sessionId: string): Promise<boolean> {
    const state = await prisma.sessionState.findUnique({
        where: { sessionId },
        select: { keyRecoveryAt: true }
    });
    return Boolean(
        state?.keyRecoveryAt && Date.now() - state.keyRecoveryAt.getTime() < KEY_RECOVERY_WINDOW_MS
    );
}

/** Whether the profile this account is held to asks it for passkey sign-ins at all. */
export async function securityProfileRequiresKey(userId: string): Promise<boolean> {
    const profile = await securityProfileFor(userId);
    return profile !== null && securityProfileRules(profile).phishingResistant;
}

/** Whether this session's sign-in was recorded as a passkey or a security key. */
export async function sessionOpenedWithPasskey(sessionId: string): Promise<boolean> {
    return signInChainHas(sessionId, false);
}

/**
 * Whether this session meets an instance's requirement for a passkey or a
 * security key: it was opened with one, or it was let in by scanning or typing
 * the sign-in code on a device that itself had (`keyVouched`). Advanced
 * protection reads this too; only a Maximum security profile asks for the key
 * itself on every device.
 */
export async function sessionMeetsKeyRequirement(sessionId: string): Promise<boolean> {
    return signInChainHas(sessionId, true);
}

/**
 * The sign-in behind a session. A session carried to another address of this
 * Polaris (the desktop app moving to its LAN address,
 * `/api/instance/handoff/redeem`) is the same client continuing, so it was
 * opened the way the session it came from was. Without this the move lands on
 * the passkey gate at an address the passkey is not registered for, where the
 * key cannot answer at all. Only that method is followed: a QR or approval
 * sign-in is another device and still has to prove itself.
 */
async function signInChainHas(sessionId: string, vouchedCounts: boolean): Promise<boolean> {
    let current: string | null = sessionId;
    let owner: string | null = null;
    for (let hop = 0; current && hop < HANDOFF_HOPS; hop += 1) {
        const state: {
            userId: string;
            signInMethod: string | null;
            keyVouched: boolean;
            authorizedBySessionId: string | null;
        } | null = await prisma.sessionState.findUnique({
            where: { sessionId: current },
            select: {
                userId: true,
                signInMethod: true,
                keyVouched: true,
                authorizedBySessionId: true
            }
        });
        if (!state || (owner !== null && state.userId !== owner)) return false;
        owner = state.userId;
        if (state.signInMethod === "passkey") return true;
        if (vouchedCounts && state.keyVouched === true) return true;
        if (state.signInMethod !== "address-handoff") return false;
        current = state.authorizedBySessionId;
    }
    return false;
}

/** How many address moves are followed back to the sign-in they continue. */
const HANDOFF_HOPS = 4;

export { ADVANCED_PROTECTION_MIN_PASSKEYS } from "@polaris/core";

/** What became of a passkey removal held to a floor. */
export type FlooredPasskeyRemoval = "removed" | "floor" | "gone" | "retry";

/**
 * Remove one of an account's passkeys, and the vault's copy of it, only while
 * more than `floor` remain. Serializable, so two removals racing over the last
 * ones cannot both see a spare: one of them is retried by its caller instead.
 * Every door that removes a passkey under a floor goes through here - the
 * account page's action and better-auth's own endpoint alike.
 */
export async function removePasskeyAboveFloor(
    userId: string,
    passkeyId: string,
    floor: number
): Promise<FlooredPasskeyRemoval> {
    return prisma
        .$transaction(
            async (tx) => {
                const passkey = await tx.passkey.findFirst({
                    where: { id: passkeyId, userId },
                    select: { credentialID: true, disabledAt: true }
                });
                if (!passkey) return "gone" as const;
                // A turned-off passkey signs nobody in, so only the ones that
                // still can count toward the floor, and removing a turned-off
                // one never takes the account under it.
                if (
                    !passkey.disabledAt &&
                    (await tx.passkey.count({ where: { userId, disabledAt: null } })) <= floor
                )
                    return "floor" as const;
                const removed = await tx.passkey.deleteMany({ where: { id: passkeyId, userId } });
                if (removed.count === 0) return "gone" as const;
                await tx.vaultPasskey.deleteMany({
                    where: { userId, credentialId: passkey.credentialID }
                });
                return "removed" as const;
            },
            { isolationLevel: "Serializable" }
        )
        .catch(() => "retry" as const);
}

/** What became of turning a passkey off or on. `same`: it already was. */
export type PasskeyToggle = "changed" | "same" | "floor" | "gone" | "retry";

/**
 * Turn one of an account's passkeys off, or back on. Turning one off is held to
 * the same floor as removing it - a turned-off passkey signs nobody in - and in
 * the same serializable step, so two changes racing over the last enabled ones
 * cannot both see a spare. Turning one on is never held.
 */
export async function setPasskeyDisabled(
    userId: string,
    passkeyId: string,
    disabled: boolean,
    floor: number
): Promise<PasskeyToggle> {
    return prisma
        .$transaction(
            async (tx) => {
                const passkey = await tx.passkey.findFirst({
                    where: { id: passkeyId, userId },
                    select: { disabledAt: true }
                });
                if (!passkey) return "gone" as const;
                if (Boolean(passkey.disabledAt) === disabled) return "same" as const;
                if (
                    disabled &&
                    floor > 0 &&
                    (await tx.passkey.count({ where: { userId, disabledAt: null } })) <= floor
                )
                    return "floor" as const;
                const changed = await tx.passkey.updateMany({
                    where: { id: passkeyId, userId, disabledAt: disabled ? null : { not: null } },
                    data: { disabledAt: disabled ? new Date() : null }
                });
                return changed.count === 0 ? ("gone" as const) : ("changed" as const);
            },
            { isolationLevel: "Serializable" }
        )
        .catch(() => "retry" as const);
}

/** Enroll the account in advanced protection, or take it back out. */
export async function setAdvancedProtection(userId: string, enrolled: boolean): Promise<void> {
    await upsertSecurity(userId, { advancedProtectionAt: enrolled ? new Date() : null });
}

/** Whether Polar and the agents acting for this account are kept off the network. */
export async function polarLockdownOn(userId: string): Promise<boolean> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { polarLockdown: true }
    });
    return row?.polarLockdown === true;
}

/** Keep Polar off the network for this account, or let it back on. */
export async function setPolarLockdown(userId: string, on: boolean): Promise<void> {
    await upsertSecurity(userId, { polarLockdown: on });
}

// ---------------------------------------------------------------------------
// Second-factor methods
// ---------------------------------------------------------------------------

/** Read the stored method list, dropping anything this build no longer knows. */
function parseDeliveryMethods(stored: string): TwoFactorDeliveryMethod[] {
    const known: readonly string[] = TWO_FACTOR_DELIVERY_METHODS;
    return parseStringList(stored).filter((value): value is TwoFactorDeliveryMethod =>
        known.includes(value)
    );
}

/** An unknown or absent preference falls back to the authenticator, which is the
 *  one method that is always accepted while the factor is on. */
function parsePreferredMethod(stored: string | null): TwoFactorMethod {
    const known: readonly string[] = TWO_FACTOR_METHODS;
    return stored !== null && known.includes(stored) ? (stored as TwoFactorMethod) : "totp";
}

/**
 * Replace which methods the account accepts and which it offers first.
 *
 * Turning a method on widens the ways into the account, so it re-verifies the
 * password like every other control that does. Whether a method can actually
 * deliver right now - a channel to send through, a proved address or number - is
 * the caller's to check: this package knows the settings, not the deployment.
 */
export async function setTwoFactorPreferences(
    auth: Auth,
    userId: string,
    input: TwoFactorPreferencesInput,
    currentPassword: string
): Promise<{ error?: string }> {
    if (!(await verifyPassword(auth, userId, currentPassword))) {
        return { error: "Current password is incorrect." };
    }
    await upsertSecurity(userId, {
        twoFactorMethods: stringifyList(input.methods),
        twoFactorPreferred: input.preferred
    });
    return {};
}

/**
 * Record whether the armed factor's authenticator secret belongs to anybody.
 *
 * Set when the factor is armed to satisfy the instance's requirement by email,
 * and cleared the moment a real authenticator is verified - including on an
 * account that started out email-only and added one later, which is the whole
 * point of clearing it rather than only ever setting it.
 *
 * Deliberately not password-gated. It widens nothing: it is a note about what the
 * account already did, written by the code that watched it happen, and the two
 * ceremonies it is written from have each just proved identity in their own way.
 */
export async function setTotpUnclaimed(userId: string, unclaimed: boolean): Promise<void> {
    await upsertSecurity(userId, { totpUnclaimed: unclaimed });
}

/**
 * How long a rotation pass stays valid. Long enough to cover the round trip that
 * replaces the session and the navigation that follows it, short enough that it
 * is not a standing hole in the approval gate.
 */
const ROTATION_GRACE_MS = 2 * 60 * 1000;

/**
 * Issue a pass that lets the session replacing this one skip the approval gate.
 *
 * better-auth replaces the current session when an authenticator is armed or
 * removed: it creates a new one, copies the old one's details onto it, and
 * deletes the old. To the guard that is a session it has never seen, so with
 * "Approve new sign-ins" on it was held pending and the user was asked to
 * approve themselves from another session - with the session that would have
 * done the approving already gone.
 *
 * The pass is bound to the address that asked for it and consumed on first use,
 * so it only ever covers the continuation it was issued for.
 */
export async function beginSessionRotation(userId: string, ip: string | null): Promise<void> {
    await upsertSecurity(userId, {
        rotationGraceUntil: new Date(Date.now() + ROTATION_GRACE_MS),
        rotationGraceIp: ip
    });
}

/**
 * Spend the rotation pass, if there is an unexpired one for this address.
 * Always clears it, so a pass is good for exactly one session.
 */
export async function consumeSessionRotation(userId: string, ip: string | null): Promise<boolean> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { rotationGraceUntil: true, rotationGraceIp: true }
    });
    if (!row?.rotationGraceUntil) return false;
    await prisma.userSecurity.update({
        where: { userId },
        data: { rotationGraceUntil: null, rotationGraceIp: null }
    });
    return row.rotationGraceUntil.getTime() > Date.now() && row.rotationGraceIp === ip;
}

/**
 * How long a password confirmation stands. Long enough to finish the ceremony it
 * was asked for, including a prompt the user dismissed and reopened; short enough
 * that a screen somebody walked away from is not still carrying one.
 */
const REAUTH_MS = 5 * 60 * 1000;

/**
 * Prove the account password, so the step that asked for it may go ahead.
 *
 * Registering a passkey is adding a way in, and better-auth's ceremony asks the
 * device rather than the account: an open session was enough to attach a new
 * credential, which makes a borrowed screen a permanent one. This is the proof
 * that ceremony is gated on.
 *
 * Bound to the session that gave it. A proof belongs to the browser that made it,
 * and another session of the same account borrowing it would defeat the point.
 */
export async function confirmAccountPassword(
    auth: Auth,
    userId: string,
    sessionId: string,
    password: string
): Promise<boolean> {
    if (!(await verifyPassword(auth, userId, password))) return false;
    // A security profile can only shorten the window, never lengthen it.
    const window = profileWindowMs(await securityProfileFor(userId), "reauthMs", REAUTH_MS);
    await upsertSecurity(userId, {
        reauthUntil: new Date(Date.now() + window),
        reauthSessionId: sessionId
    });
    return true;
}

/** Whether this session proved the password recently enough to still count. */
export async function passwordConfirmed(userId: string, sessionId: string): Promise<boolean> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { reauthUntil: true, reauthSessionId: true }
    });
    if (!row?.reauthUntil || row.reauthSessionId !== sessionId) return false;
    return row.reauthUntil.getTime() > Date.now();
}

/** Drop the confirmation, once whatever asked for it is over. */
export async function clearPasswordConfirmation(userId: string): Promise<void> {
    await upsertSecurity(userId, { reauthUntil: null, reauthSessionId: null });
}

/** Set the quick-unlock PIN after re-verifying the account password. */
export async function setQuickPin(
    auth: Auth,
    userId: string,
    pin: string,
    currentPassword: string
): Promise<{ error?: string }> {
    if (!/^\d{4,6}$/.test(pin)) return { error: "The PIN must be 4 to 6 digits." };
    if (!(await verifyPassword(auth, userId, currentPassword))) {
        return { error: "Current password is incorrect." };
    }
    await upsertSecurity(userId, {
        pinHash: await hashSecret(auth, pin),
        pinLength: pin.length,
        pinUpdatedAt: new Date()
    });
    return {};
}

/** Remove the quick-unlock PIN. Locked sessions then need the password. */
export async function clearQuickPin(
    auth: Auth,
    userId: string,
    currentPassword: string
): Promise<{ error?: string }> {
    if (!(await verifyPassword(auth, userId, currentPassword))) {
        return { error: "Current password is incorrect." };
    }
    await upsertSecurity(userId, { pinHash: null, pinLength: null, pinUpdatedAt: null });
    return {};
}

/**
 * Check a PIN against the stored hash. Returns false when no PIN is set, so a
 * caller can never unlock an account that never armed one. Guess-throttling is
 * the caller's responsibility - a 4-digit secret needs it.
 *
 * A PIN set before its length was kept records it here, the first time it is
 * typed right, so the prompts learn it without anybody setting it again. Only
 * for the PIN that was just checked: a change in between leaves it alone.
 */
export async function verifyQuickPin(auth: Auth, userId: string, pin: string): Promise<boolean> {
    const row = await prisma.userSecurity.findUnique({
        where: { userId },
        select: { pinHash: true, pinLength: true }
    });
    if (!row?.pinHash) return false;
    const matched = await verifySecret(auth, row.pinHash, pin);
    if (matched && row.pinLength === null) {
        await prisma.userSecurity.updateMany({
            where: { userId, pinHash: row.pinHash, pinLength: null },
            data: { pinLength: pin.length }
        });
    }
    return matched;
}

/** Whether the account password matches - the fallback unlock and the gate on
 *  every setting below. Exported so the lock screen can offer both factors. */
export async function verifyAccountPassword(
    auth: Auth,
    userId: string,
    password: string
): Promise<boolean> {
    return verifyPassword(auth, userId, password);
}

// ---------------------------------------------------------------------------
// Recovery questions
// ---------------------------------------------------------------------------

/** Answers are compared case- and spacing-insensitively; people do not retype
 *  an answer exactly the way they first wrote it. */
function normalizeAnswer(answer: string): string {
    return answer.trim().toLowerCase().replace(/\s+/g, " ");
}

/** The questions a user has set, in a stable order. Never returns the answers. */
export async function listSecurityQuestions(
    userId: string
): Promise<Array<{ id: string; question: string }>> {
    return prisma.securityQuestion.findMany({
        where: { userId },
        orderBy: { createdAt: "asc" },
        select: { id: true, question: true }
    });
}

/** Replace the user's recovery questions wholesale, after a password check. */
export async function setSecurityQuestions(
    auth: Auth,
    userId: string,
    currentPassword: string,
    entries: ReadonlyArray<{ question: string; answer: string }>
): Promise<{ error?: string }> {
    if (!(await verifyPassword(auth, userId, currentPassword))) {
        return { error: "Current password is incorrect." };
    }
    const rows = await Promise.all(
        entries.map(async (entry) => ({
            userId,
            question: entry.question.trim(),
            answerHash: await hashSecret(auth, normalizeAnswer(entry.answer))
        }))
    );
    await prisma.$transaction([
        prisma.securityQuestion.deleteMany({ where: { userId } }),
        prisma.securityQuestion.createMany({ data: rows })
    ]);
    return {};
}

/** Drop every recovery question, after a password check. */
export async function clearSecurityQuestions(
    auth: Auth,
    userId: string,
    currentPassword: string
): Promise<{ error?: string }> {
    if (!(await verifyPassword(auth, userId, currentPassword))) {
        return { error: "Current password is incorrect." };
    }
    await prisma.securityQuestion.deleteMany({ where: { userId } });
    return {};
}

/**
 * Verify answers positionally against the questions as listed. Every answer must
 * match: a partial score proves nothing. Returns false when no questions are
 * set, so an account without this factor can never be recovered through it.
 */
export async function verifySecurityAnswers(
    auth: Auth,
    userId: string,
    answers: readonly string[]
): Promise<boolean> {
    const rows = await prisma.securityQuestion.findMany({
        where: { userId },
        orderBy: { createdAt: "asc" },
        select: { answerHash: true }
    });
    if (rows.length === 0 || rows.length !== answers.length) return false;
    let allMatch = true;
    for (const [index, row] of rows.entries()) {
        // Verify every answer rather than short-circuiting, so the time taken
        // does not reveal which answer was the wrong one.
        const match = await verifySecret(
            auth,
            row.answerHash,
            normalizeAnswer(answers[index] ?? "")
        );
        if (!match) allMatch = false;
    }
    return allMatch;
}

/** A hash nothing matches, written once, so checking answers for an account
 *  that does not exist costs what checking them for one that does costs. */
let unmatchableHash: Promise<string> | null = null;

/**
 * Verify answers given without their questions, in any order - for the public
 * recovery form, which never shows an account's questions to whoever types its
 * address. Every answer has to match a different question and every question
 * has to be answered.
 *
 * The same number of checks run whatever the outcome, and for an account that
 * does not exist (`userId` null) they run against a hash nothing matches, so the
 * time taken says nothing about whether the address belongs to anyone.
 */
export async function verifySecurityAnswersAnyOrder(
    auth: Auth,
    userId: string | null,
    answers: readonly string[]
): Promise<boolean> {
    const rows = userId
        ? await prisma.securityQuestion.findMany({
              where: { userId },
              select: { answerHash: true }
          })
        : [];
    const hashes =
        rows.length > 0
            ? rows.map((row) => row.answerHash)
            : Array.from({ length: answers.length }, () => null);
    const dummy = await (unmatchableHash ??= hashSecret(
        auth,
        `unmatchable:${crypto.randomUUID()}`
    ));
    const typed = answers.map(normalizeAnswer);
    const matches: boolean[][] = [];
    for (const hash of hashes) {
        const row: boolean[] = [];
        for (const answer of typed) row.push(await verifySecret(auth, hash ?? dummy, answer));
        matches.push(row);
    }
    if (rows.length === 0 || rows.length !== answers.length) return false;
    return perfectMatch(matches, 0, new Set());
}

/** Whether each question from `index` on can take a different matching answer. */
function perfectMatch(matches: boolean[][], index: number, used: Set<number>): boolean {
    if (index === matches.length) return true;
    return (matches[index] ?? []).some((hit, answer) => {
        if (!hit || used.has(answer)) return false;
        used.add(answer);
        const rest = perfectMatch(matches, index + 1, used);
        used.delete(answer);
        return rest;
    });
}

/**
 * Write a new password without knowing the old one. The caller MUST have proven
 * identity another way first (recovery questions or a verified authenticator
 * code) - this function performs no check of its own. Every other session is
 * revoked, since a password change is also how a user evicts an intruder. An
 * account that signs in only through a provider or a passkey is given a password
 * sign-in here, so the password written is always one that can be used.
 */
export async function resetUserPassword(
    auth: Auth,
    userId: string,
    newPassword: string,
    minLength = 10
): Promise<{ error?: string }> {
    if (newPassword.length < minLength) {
        return { error: `New password must be at least ${minLength} characters.` };
    }
    const ctx = await auth.$context;
    const hash = await ctx.password.hash(newPassword);
    const { count } = await prisma.account.updateMany({
        where: { userId, providerId: "credential" },
        data: { password: hash }
    });
    if (count === 0) {
        await ctx.internalAdapter.linkAccount({
            userId,
            providerId: "credential",
            accountId: userId,
            password: hash
        });
    } else {
        await repairCredentialAccounts(userId);
    }
    return {};
}

// ---------------------------------------------------------------------------
// Sign-in network rules
// ---------------------------------------------------------------------------

/** Replace the account's own sign-in restrictions and attached access groups. */
/** Store what this account ties its sessions to. */
export async function updateSessionBinding(
    userId: string,
    binding: { bindSessionsToClient: boolean; pinSessionsToAddress: AddressPinScope }
): Promise<void> {
    await upsertSecurity(userId, binding);
}

export async function updateSignInRules(userId: string, rules: AccessRulesInput): Promise<void> {
    await upsertSecurity(userId, {
        allowedCidrs: stringifyList(rules.allowedCidrs),
        allowedCountries: stringifyList(rules.allowedCountries),
        allowedContinents: stringifyList(rules.allowedContinents)
    });
    // Only the caller's own groups may be attached; a foreign id is dropped
    // rather than rejected, so a stale client cannot bind someone else's rules.
    const owned = await prisma.accessGroup.findMany({
        where: { ownerId: userId, id: { in: rules.groupIds } },
        select: { id: true }
    });
    await prisma.$transaction([
        // Enforced bindings are an administrator's, not this editor's, so they
        // survive a save that never offered them in the first place.
        prisma.userAccessGroup.deleteMany({ where: { userId, enforced: false } }),
        prisma.userAccessGroup.createMany({
            data: owned.map((group) => ({ userId, groupId: group.id })),
            // A group an administrator already enforced stays theirs: the binding
            // is one row, and re-attaching it here would only demote it.
            skipDuplicates: true
        })
    ]);
}

/**
 * Replace the restrictions an administrator imposes on an account. The rules are
 * judged separately from the account's own (a sign-in must satisfy both), so
 * this is the only way to narrow where someone may connect from and the user
 * cannot undo it from their own security page.
 *
 * Groups are resolved against the administrator who is attaching them: an access
 * group belongs to its creator, and a foreign id is dropped rather than
 * rejected, so a stale client cannot bind rules it was never shown.
 */
export async function updateEnforcedRules(
    userId: string,
    imposedBy: string,
    rules: AccessRulesInput
): Promise<void> {
    await upsertSecurity(userId, {
        adminCidrs: stringifyList(rules.allowedCidrs),
        adminCountries: stringifyList(rules.allowedCountries),
        adminContinents: stringifyList(rules.allowedContinents)
    });
    const owned = await prisma.accessGroup.findMany({
        where: { ownerId: imposedBy, id: { in: rules.groupIds } },
        select: { id: true }
    });
    const groupIds = owned.map((group) => group.id);
    await prisma.$transaction([
        // A binding is one row per pair, so a group the user had attached
        // themselves is taken over rather than duplicated - an enforced rule has
        // to outrank whatever the account chose for itself.
        prisma.userAccessGroup.deleteMany({
            where: { userId, OR: [{ enforced: true }, { groupId: { in: groupIds } }] }
        }),
        prisma.userAccessGroup.createMany({
            data: groupIds.map((groupId) => ({ userId, groupId, enforced: true }))
        })
    ]);
}

/** The restrictions an administrator has imposed, as their editor shows them. */
export async function getEnforcedRules(userId: string): Promise<AccessRulesInput> {
    const [row, bindings] = await Promise.all([
        prisma.userSecurity.findUnique({
            where: { userId },
            select: { adminCidrs: true, adminCountries: true, adminContinents: true }
        }),
        prisma.userAccessGroup.findMany({
            where: { userId, enforced: true },
            select: { groupId: true }
        })
    ]);
    return {
        groupIds: bindings.map((binding) => binding.groupId),
        allowedCidrs: parseStringList(row?.adminCidrs),
        allowedCountries: parseStringList(row?.adminCountries),
        allowedContinents: parseStringList(row?.adminContinents)
    };
}
