import { auth } from "@/lib/auth";
import { Messages } from "@/components/i18n/messages";
import { RiskStatus } from "@/components/session-risk/risk-status";
import { getInstanceSecurityProfile } from "@/lib/security-profile";
import { securityProfileRules } from "@polaris/core";
import { prisma } from "@polaris/db";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { hasAnyUser } from "@polaris/auth";
import { resolveSession } from "@/lib/session";
import { CONNECTION_PROVIDERS } from "@polaris/core";
import { MAX_DEVICE_ACCOUNTS, deviceAccountRoom, listDeviceAccounts } from "@polaris/auth";
import { safeRedirect } from "./post-login-target";
import { withReturn } from "@/lib/safe-redirect";
import { endStaleSession, guardSession } from "@/lib/session-guard";
import { isPageLoad } from "@/lib/redirect-loop";
import { SessionRestore } from "./session-restore";
import { LoginForm, type SignInProvider } from "./login-form";
import { passwordLockEnabled, sealedChatServed } from "@/lib/chat/e2ee/flag";
import { connectionSignInOffered } from "@/lib/connections/oauth";
import { pendingTwoFactorUserId } from "@/lib/two-factor-challenge";
import { requestPhoneCountry } from "@/lib/phone-country";
import type { SignedInHere } from "./signed-in-match";
import type { DeviceAccount } from "@polaris/auth";
import { stemmedHeaders } from "@/lib/host-cookies";
import { clientIp } from "@/lib/request-context";
import { locate } from "@/lib/ip-location";
import { endedAccounts, presentedDigests, type EndedAccount } from "@/lib/ended-sessions";

export const dynamic = "force-dynamic";

/**
 * The outside services this deployment can sign somebody in with right now: the
 * operator allows them, there is an application to authorize against, and that
 * application has taken somebody through at least once - a button that leads to a
 * consent screen refusing everybody reads as "your account is not welcome here"
 * rather than as a setup nobody finished.
 *
 * Says nothing about any account. A button appears for a service the deployment
 * supports whether or not the person at the screen has one - a list that shrank
 * to what a given browser could use would be a list of who has linked what.
 */
async function signInProviders(): Promise<SignInProvider[]> {
    const offered = await Promise.all(
        CONNECTION_PROVIDERS.map(async (provider): Promise<SignInProvider | null> =>
            (await connectionSignInOffered(provider.slug))
                ? { slug: provider.slug, name: provider.name }
                : null
        )
    );
    return offered.filter((provider): provider is SignInProvider => provider !== null);
}

/**
 * The accounts this browser holds, with what a typed identifier can name each
 * by. Their verified phone numbers are read here, for these accounts only - the
 * ones whose sessions the browser already carries - so nothing on the page says
 * anything about an account it is not signed in to.
 */
async function signedInHere(accounts: readonly DeviceAccount[]): Promise<SignedInHere[]> {
    if (accounts.length === 0) return [];
    const phones = await prisma.userPhone
        .findMany({
            where: {
                userId: { in: accounts.map((account) => account.userId) },
                verifiedAt: { not: null }
            },
            select: { userId: true, phone: true, primary: true },
            orderBy: [{ primary: "desc" }, { createdAt: "asc" }],
            take: accounts.length * 10
        })
        .catch(() => []);
    const phonesOf = new Map<string, string[]>();
    for (const row of phones)
        phonesOf.set(row.userId, [...(phonesOf.get(row.userId) ?? []), row.phone]);
    return accounts.map((account) => ({
        id: account.sessionId,
        userId: account.userId,
        name: account.name,
        email: account.email,
        image: null,
        active: account.active,
        username: account.username,
        phone: phonesOf.get(account.userId)?.[0] ?? null,
        phones: phonesOf.get(account.userId) ?? []
    }));
}

/**
 * The accounts Polaris signed out of this browser, and why. The request that
 * ended a session is often one whose redirect never reaches the address bar, so
 * the reason is looked up by the dead session's token, which the browser still
 * presents (lib/ended-sessions). Never fails the page: without it the screen is
 * only missing an explanation.
 *
 * `stillOpen` is the account turned away here without its session ending: what an
 * older session of it ended for is not why it is at this screen.
 */
async function signedOutHere(
    onDevice: readonly DeviceAccount[],
    stillOpen: string | null
): Promise<EndedAccount[]> {
    try {
        const sessionCookie = (await auth.$context).authCookies.sessionToken.name;
        const presented = presentedDigests(
            stemmedHeaders(await headers()).get("cookie"),
            sessionCookie
        );
        return await endedAccounts(
            presented,
            [...onDevice.map((account) => account.userId), ...(stillOpen ? [stillOpen] : [])]
        );
    } catch (error) {
        console.error("polaris: could not read why this browser was signed out:", error);
        return [];
    }
}

/**
 * Where this request appears to come from, for the refusal notice: the caller's own
 * address and the country it was read as, so a wrong answer is something they can
 * see and report rather than a dead end. Nothing about the rule that refused it.
 */
async function detectedHere(): Promise<{ ip: string; countryCode: string | null } | null> {
    try {
        const ip = await clientIp();
        if (!ip) return null;
        const { countryCode } = await locate(ip);
        return countryCode ? { ip, countryCode } : null;
    } catch {
        return null;
    }
}

export default async function LoginPage({
    searchParams
}: {
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    // A sign-in already half done belongs on the challenge screen, not back at the
    // password field. An emailed link lands here for that reason: the link stands
    // in for the password, so what is left to answer is the second factor. The
    // challenge screen can send somebody back here deliberately, which drops the
    // challenge first so this does not bounce them straight into it again.
    const params = await searchParams;
    // The destination goes with it, or the second factor ends on the dashboard.
    const sent = await headers();
    if (await pendingTwoFactorUserId()) {
        redirect(
            typeof params.redirect === "string"
                ? `/oauth/2fa?redirect=${encodeURIComponent(safeRedirect(params.redirect))}`
                : "/oauth/2fa"
        );
    }

    // Already signed in. Asking again is not a safe default, it is a dead end:
    // there is nothing this screen can do that has not been done, and the person
    // typing has no way to tell that the session they already have is the answer.
    // Sent where the sign-in would have sent them, so a link with a destination
    // on it - the one a bookmark or a shared address carries - still lands there
    // rather than dropping them on the dashboard root.
    //
    // Checked after the challenge above, which is the more specific state: a
    // session plus a live challenge is somebody deliberately signing in as
    // somebody else, and that belongs at the challenge.
    //
    // Unless they asked to add another account: then this screen is exactly
    // what they came for, and the account they are signed in to stays signed in.
    const adding = params.add === "1";
    let session = await resolveSession().catch(() => null);
    // The session being turned away here, when there is one.
    let refused: string | null = null;
    let stillOpen: string | null = null;
    if (session && !adding) {
        const back = safeRedirect(typeof params.redirect === "string" ? params.redirect : null);
        // Asked of the guard, not only of the cookie: sending a session it
        // refuses back into the app sends it straight back here, for ever.
        const verdict = await guardSession({
            userId: session.id,
            sessionId: session.sessionId,
            sessionCreatedAt: session.sessionCreatedAt,
            touch: false
        });
        if (verdict.ok) redirect(back);
        // Held at a gate: that screen, which brings them on to `back`.
        if (!/^\/oauth\/login(\?|$)/.test(verdict.redirect))
            redirect(withReturn(verdict.redirect, back));
        // Its own device key can settle it: nobody types anything. `fresh=2` is
        // where that comes back when the key did not answer.
        if (verdict.stale && verdict.provable && params.fresh !== "2")
            return <SessionRestore back={back} />;
        // An outdated rotating token on a page load. A request that merely
        // arrived late is answered by the next one, which carries what the
        // browser holds now; still outdated then, the session is over.
        if (verdict.stale && isPageLoad(sent)) {
            if (params.fresh !== "1" && params.fresh !== "2")
                redirect(`/oauth/login?fresh=1&redirect=${encodeURIComponent(back)}`);
            await endStaleSession(session.id, session.sessionId);
        } else if (verdict.stale) stillOpen = session.id;
        refused = session.sessionId;
        session = null;
    }
    // Where to get an account from is only worth saying while there is no way in
    // at all. Once the instance has its first account the answer is "ask whoever
    // runs it", and the setup command has stopped working anyway.
    const [awaitingSetup, providers, onDevice] = await Promise.all([
        hasAnyUser().then((exists) => !exists),
        signInProviders(),
        listDeviceAccounts(auth, new Headers(await headers()))
            .then((accounts) => accounts.filter((account) => account.sessionId !== refused))
            .catch(() => [])
    ]);
    const add = session
        ? {
              name: session.name,
              back: safeRedirect(typeof params.back === "string" ? params.back : null),
              full: deviceAccountRoom(onDevice.length) === 0,
              max: MAX_DEVICE_ACCOUNTS
          }
        : null;
    const [signedIn, phoneCountry, ended] = await Promise.all([
        signedInHere(onDevice),
        requestPhoneCountry().catch(() => null),
        session ? ([] as EndedAccount[]) : signedOutHere(onDevice, stillOpen)
    ]);
    // The accounts still signed in here, offered when none of them is active.
    const chooser = session
        ? []
        : onDevice.map((account) => ({
              id: account.sessionId,
              userId: account.userId,
              name: account.name,
              email: account.email,
              image: null,
              active: false
          }));
    return (
        <LoginForm
            blockedFrom={params.blocked === "1" ? await detectedHere() : null}
            awaitingSetup={awaitingSetup}
            providers={providers}
            add={add}
            chooser={chooser}
            ended={ended}
            signedIn={signedIn}
            phoneCountry={phoneCountry}
            opaqueSignIn={passwordLockEnabled()}
            chatKeys={await sealedChatServed()}
            riskStatus={
                <Messages namespaces={["accountSecurity"]}>
                    <RiskStatus ceilingMinutes={await signInCeilingMinutes()} />
                </Messages>
            }
        />
    );
}

/** The instance profile's session ceiling, which the sign-in screen's status
 *  popover reads as the most this browser could get. 0 for none. */
async function signInCeilingMinutes(): Promise<number> {
    const profile = await getInstanceSecurityProfile().catch(() => null);
    return profile ? securityProfileRules(profile).sessionMaxMinutes : 0;
}
