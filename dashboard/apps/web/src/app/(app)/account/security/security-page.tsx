/**
 * The Security pages: the controls that decide how the account is proven and how
 * long a session survives. Four addresses share this loader and `SecurityView`:
 * /account/security (password, PIN, other ways in, session limits),
 * /account/security/two-factor, /account/security/passkeys and
 * /account/security/recovery.
 *
 * The page only reports state; every change goes through a server action that
 * re-verifies the password or another proof of identity.
 *
 * It also resolves whether this browser is old enough on the account to change
 * any of it. The actions refuse a device that is not either way; this is so the
 * page says so up front instead of letting somebody fill in a dialog that was
 * never going to be accepted.
 */

import { passkeysPage } from "@/lib/account-lists/passkeys";
import { passkeySummaryOf } from "@/lib/passkey-directory";
import { backfillPasskeyNames } from "@/lib/passkey-naming";
import { PASSKEY_FILTER_ALL, passkeyListSchema } from "@/lib/account-lists/filters";
import { cn, settingType } from "@polaris/ui";
import { loadTwoFactorPolicy } from "@/lib/two-factor-policy-store";
import { auth } from "@/lib/auth";
import { prisma } from "@polaris/db";
import { requireUser } from "@/lib/session";
import { SecurityView, type SecurityPart } from "./security-view";
import { getAuthMailStatus } from "@/lib/auth-mail";
import { getVault } from "@/lib/vault/account";
import { getSuccessor } from "@/lib/successor-service";
import { securityRecommendations } from "@/lib/security-recommendations";
import { Messages } from "@/components/i18n/messages";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { currentDeviceStanding } from "@/lib/device-grace";
import { listUserSessions } from "@/lib/session-directory";
import { accountLifecycle } from "@/lib/account-lifecycle";
import { getInstanceSecurity } from "@/lib/instance-security";
import {
    getInstanceAlwaysAsk,
    getInstanceSecurityProfile,
    securityProfileOf
} from "@/lib/security-profile";
import { SecurityProfileCard } from "./security-profile-card";
import { accountSecurityFloor } from "@/lib/security-profile-floor";
import { SignInRiskCard } from "./sign-in-risk-card";
import { RiskStatus } from "@/components/session-risk/risk-status";
import { recentRiskDecisions, sessionRiskStatus } from "@/lib/session-risk/engine";
import type { ConnectedSignIn } from "./connected-sign-in-card";
import { describeTwoFactorMethods } from "@/lib/two-factor-delivery";
import { CONNECTION_PROVIDERS, findConnectionProvider, accountProfileView } from "@polaris/core";
import { passkeyFloor } from "@/lib/passkey-floor";
import { connectionSignInAllowed, listConnections } from "@/lib/connections/store";
import {
    ADVANCED_PROTECTION_MIN_PASSKEYS,
    backupCodesRemaining,
    countTrustedDevices,
    getUserSecurity,
    listSecurityQuestions,
    sessionOpenedWithPasskey,
    twoFactorEnabled,
    type DeviceStanding
} from "@polaris/auth";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Why this browser may not change anything here yet, in the reader's language.
 * The same sentence `newDeviceWaitMessage` in @polaris/auth writes in English.
 */
function waitMessage(standing: DeviceStanding, t: NamespaceTranslator<"accountSecurity">): string {
    if (!standing.settlesAt) return t("newDevice.unrecognized");
    const left = Math.max(1, Math.ceil((standing.settlesAt.getTime() - Date.now()) / DAY_MS));
    return t("newDevice.waiting", { grace: standing.graceDays, left });
}

/**
 * The accounts this person has connected, each with what the operator has
 * decided about that service. Both halves travel together because the switch is
 * meaningless without the other: on, under a service the operator has closed, it
 * would sit there looking like a way in that works.
 */
async function connectedSignIns(userId: string): Promise<ConnectedSignIn[]> {
    const linked = await listConnections(userId);
    const allowed = new Map<string, boolean>(
        await Promise.all(
            CONNECTION_PROVIDERS.map(
                async (provider) =>
                    [provider.slug, await connectionSignInAllowed(provider.slug)] as const
            )
        )
    );
    // A typed name is not an account anybody signed in to, so it is not offered
    // as a way in - a switch beside it would be one that can never turn on.
    return linked
        .filter((account) => account.method !== "manual")
        .map((account) => {
            const provider = findConnectionProvider(account.provider);
            return {
                id: account.id,
                provider: account.provider,
                providerName: provider?.name ?? account.provider,
                label: account.label,
                signInEnabled: account.signInEnabled,
                allowedHere: allowed.get(account.provider) ?? false,
                warning: provider?.signInWarning
            };
        });
}

const PASSKEYS_UNNARROWED = { query: "", filter: PASSKEY_FILTER_ALL };

/** Each page's heading, by the keys it reads in `accountSecurity`. */
const HEADINGS = {
    "sign-in": { title: "page.title", intro: "page.intro" },
    "two-factor": { title: "pages.twoFactor.title", intro: "pages.twoFactor.intro" },
    passkeys: { title: "pages.passkeys.title", intro: "pages.passkeys.intro" },
    recovery: { title: "pages.recovery.title", intro: "pages.recovery.intro" }
} as const satisfies Record<SecurityPart, { title: string; intro: string }>;

export async function SecurityPage({ part }: { part: SecurityPart }) {
    const user = await requireUser();
    // Before the list is read, so a row stored without a name is listed with one.
    if (part === "passkeys") {
        await backfillPasskeyNames(user.id).catch((error: unknown) =>
            console.error("passkey names not filled in:", error)
        );
    }
    const [
        settings,
        questions,
        hasTwoFactor,
        passkeys,
        methods,
        sessions,
        trustedDevices,
        backupCodes,
        standing,
        connections,
        instancePolicy,
        successor,
        mail,
        lifecycle,
        account,
        t,
        twoFactorPolicy,
        vault,
        optIn,
        passkeySession,
        instanceProfile,
        profile,
        session,
        instanceAlwaysAsk,
        floor,
        riskStatus,
        riskDecisions,
        profileFloor,
        passkeysFirst
    ] = await Promise.all([
        getUserSecurity(user.id),
        listSecurityQuestions(user.id),
        twoFactorEnabled(user.id),
        passkeySummaryOf(user.id),
        describeTwoFactorMethods(user.id),
        // Approving a sign-in is done from another open session, so the card says
        // how many there are rather than offering a gate with nothing behind it.
        listUserSessions(user.id, user.sessionId),
        countTrustedDevices(user.id),
        // The count only. The codes are never read out to a page.
        backupCodesRemaining(auth, user.id),
        currentDeviceStanding(user),
        // The outside accounts this person has connected, and whether each may
        // sign them in - which is theirs to decide and the operator's to allow.
        connectedSignIns(user.id),
        // Only for the switch that asks for the second step after one of them:
        // the instance can have settled it already, and a switch that says
        // otherwise would be lying about what happens at the next sign-in.
        getInstanceSecurity(),
        getSuccessor(user.id),
        // Only for the emailed-link switch: with no channel to send from there is
        // nowhere for the link to go, and the switch says so instead of turning on.
        getAuthMailStatus(),
        // What the account is doing to itself: locked down, switched off, or on
        // its way out.
        accountLifecycle(user.id),
        // The handle itself, so the username switch names it rather than talking
        // about a concept.
        prisma.user.findUnique({ where: { id: user.id }, select: { username: true } }),
        getTranslations("accountSecurity"),
        loadTwoFactorPolicy(user.id),
        // Whether this account's own vault could hold the secret being created,
        // which it must not: the vault is unlocked by the factor it would hold.
        getVault(user.id),
        // The two opt-in switches, read on their own: neither belongs to the
        // settings object every other control is drawn from.
        prisma.userSecurity.findUnique({
            where: { userId: user.id },
            select: { advancedProtectionAt: true, polarLockdown: true, alwaysAskSecondStep: true }
        }),
        sessionOpenedWithPasskey(user.sessionId),
        // The security profile: the instance's floor, what the account is held
        // to, and when this session began, to say whether it follows it yet.
        getInstanceSecurityProfile(),
        securityProfileOf(user.id),
        prisma.session.findUnique({ where: { id: user.sessionId }, select: { createdAt: true } }),
        getInstanceAlwaysAsk(),
        // How many passkeys must stay on, for the switch that turns one off.
        passkeyFloor(user.id),
        // The risk engine's view of this session and its recent decisions.
        sessionRiskStatus(user.sessionId),
        part === "sign-in" ? recentRiskDecisions(user.id).catch(() => []) : Promise.resolve([]),
        // The loosest the account's own profile may be, for Custom's locked rules.
        accountSecurityFloor(user.isAdmin),
        // The passkeys table's first page, so it paints with the screen.
        part === "passkeys"
            ? passkeysPage(user.id, passkeyListSchema.parse(PASSKEYS_UNNARROWED), null)
            : Promise.resolve(undefined)
    ]);
    const lock = standing.settled ? undefined : { reason: waitMessage(standing, t) };
    const activeKeys = passkeys.enabled;
    // The card offers the levels and Custom only. An account with no profile, one
    // that always asks for the second step, or one that enrolled in advanced
    // protection on its own reads as Custom with the rules it is already held to.
    const { level: effectiveLevel, rules: effectiveRules } = accountProfileView({
        profile,
        floor: profileFloor,
        enrolled: Boolean(optIn?.advancedProtectionAt),
        ownAlwaysAsk: optIn?.alwaysAskSecondStep === true
    });

    return (
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
            <div>
                <div className="flex items-center justify-between gap-2">
                    <h1 className="min-w-0 text-[1.0625rem] font-semibold tracking-tight">
                        {t(HEADINGS[part].title)}
                    </h1>
                    <Messages namespaces={["accountSecurity"]}>
                        <RiskStatus status={riskStatus} />
                    </Messages>
                </div>
                <p className={cn(settingType.body, "text-muted-foreground")}>
                    {t(HEADINGS[part].intro)}
                </p>
            </div>
            <Messages namespaces={["accountSecurity", "validation"]}>
                {part === "sign-in" ? (
                    <SecurityProfileCard
                        lock={lock}
                        state={{
                            effective: effectiveLevel,
                            effectiveRules,
                            instance: instanceProfile?.level ?? "off",
                            floor: profileFloor,
                            fromInstance:
                                effectiveLevel !== "custom" &&
                                profile !== null &&
                                profile.level === instanceProfile?.level &&
                                profile.since.getTime() === instanceProfile.since.getTime(),
                            sessionPredates:
                                profile !== null &&
                                session !== null &&
                                session.createdAt.getTime() < profile.since.getTime(),
                            hasTwoFactor,
                            hasPasskey: activeKeys > 0,
                            passkeys: activeKeys,
                            minPasskeys: ADVANCED_PROTECTION_MIN_PASSKEYS,
                            passkeySession,
                            instanceAlwaysAsk,
                            ownAlwaysAsk: optIn?.alwaysAskSecondStep === true,
                            noProfile: profile === null
                        }}
                    />
                ) : null}
                <SecurityView
                    part={part}
                    lock={lock}
                    vaultHere={vault !== null}
                    account={user.email}
                    newDeviceGraceDays={settings.newDeviceGraceDays}
                    hasPin={settings.hasPin}
                    idleLockMinutes={settings.idleLockMinutes}
                    bindSessionsToClient={settings.bindSessionsToClient}
                    pinSessionsToAddress={settings.pinSessionsToAddress}
                    standing={lifecycle}
                    sessionMaxMinutes={settings.sessionMaxMinutes}
                    requireLoginApproval={settings.requireLoginApproval}
                    loginApprovalEnforced={instancePolicy.requireLoginApproval}
                    emailLinkSignIn={settings.emailLinkSignIn}
                    usernameSignIn={settings.usernameSignIn}
                    autoPasskey={settings.autoPasskey}
                    username={account?.username ?? ""}
                    canSendMail={mail.channelId !== null}
                    twoFactorEnabled={hasTwoFactor}
                    backupCodesRemaining={backupCodes}
                    questions={questions.map((entry) => entry.question)}
                    passkeys={passkeys}
                    passkeyFloor={floor.floor}
                    passkeysFirst={passkeysFirst}
                    twoFactorMethods={methods}
                    trustedDevices={trustedDevices}
                    twoFactorPreferred={settings.twoFactorPreferred}
                    twoFactorPolicy={twoFactorPolicy}
                    connections={connections}
                    connectionChallenge={{
                        enabled: settings.challengeConnectionSignIn,
                        enforced: instancePolicy.challengeConnectionSignIn
                    }}
                    otherSessions={sessions.filter((session) => !session.current).length}
                    advanced={{
                        polarLockdown: optIn?.polarLockdown === true,
                        recommendations: securityRecommendations({
                            sessions,
                            passkeys: passkeys.enabled,
                            twoFactorEnabled: hasTwoFactor,
                            backupCodesRemaining: backupCodes ?? 0,
                            hasSuccessor: successor !== null,
                            advancedEnrolled: effectiveRules.advancedProtection,
                            advancedMinPasskeys: ADVANCED_PROTECTION_MIN_PASSKEYS
                        })
                    }}
                    successor={
                        successor
                            ? {
                                  userId: successor.userId,
                                  name: successor.name,
                                  contact: successor.contact
                              }
                            : null
                    }
                />
                {part === "sign-in" ? <SignInRiskCard decisions={riskDecisions} /> : null}
            </Messages>
        </div>
    );
}
