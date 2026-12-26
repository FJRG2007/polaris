"use client";

import { holdForSecondFactor } from "@/lib/chat/e2ee/held-password";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import Link from "next/link";
import { Building2, KeyRound } from "lucide-react";
import { QrSignInPanel } from "./qr-panel";
import { useRouter } from "next/navigation";
import { loginSchema } from "@polaris/core";
import { useZodForm } from "@/lib/use-zod-form";
import { IntegrationLogo } from "@/components/logos";
import { landAfterSignIn, postLoginTarget } from "./post-login-target";
import { refusalMessage, signInRefusal } from "@/app/oauth/sign-in-refusal";
import { authClient, signIn } from "@/lib/auth-client";
import { CAPTCHA_REFUSED } from "@/lib/captcha/shared";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { EnrollView } from "@/app/oauth/enroll/enroll-view";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { validationMessage } from "@/components/i18n/validation-message";
import { DesktopBrowserSignIn } from "@/components/desktop-browser-sign-in";
import {
    signInWithPasskeys,
    type PasskeyDescriptor,
    type PasskeySignInResult
} from "@/lib/passkey-sign-in";
import * as localPasskeys from "@/lib/local-passkeys";
import { PasskeyElsewhere } from "@/components/passkey-elsewhere";
import { settlePasskeyHost, type PasskeyHost } from "@/lib/passkey-relying-party";
import {
    accountHasPasskey,
    automaticPasskeys,
    emailLinkOffered,
    passkeysFor,
    resolveIdentifier,
    ssoOffered
} from "./actions";
import { pendingEnrollmentAction, type PendingEnrollment } from "@/app/oauth/enroll/actions";
import { AccountChooser } from "./account-chooser";
import type { PhoneCountry } from "@polaris/core";
import { SignedInNotice, useSignedInMatch, type SignedInHere } from "./signed-in-match";
import type { EndedAccount } from "@/lib/ended-sessions";
import { prepareAddAccountAction, type DeviceAccountView } from "@/app/device-account-actions";
import { Button, Card, CardBody, CardHeader, CardTitle, Input, PolarisMark, cn } from "@polaris/ui";

/** Where the last-used identifier is remembered so the field is prefilled. */
const LAST_IDENTIFIER_KEY = "polaris:last-identifier";

/** Why the previous session ended, when it ended for a reason worth explaining.
 *  Deliberately vague about network rules: the page is public, so it says the
 *  access was refused without describing the rule that refused it. */
const SESSION_NOTICES: Readonly<Record<string, NamespaceKey<"auth">>> = {
    banned: "login.sessionNotices.banned",
    expired: "login.sessionNotices.expired",
    blocked: "login.sessionNotices.blocked",
    denied: "login.sessionNotices.denied",
    // The one notice that is about the person reading it rather than about the
    // session: whoever is at this screen may be the owner, and may be whoever
    // took the cookie. It says what happened and nothing about the account, and
    // the owner has the full account of it waiting on the other side.
    compromised: "login.sessionNotices.compromised",
    // Said plainly, because whoever is reading it is either the owner - who
    // pressed this themselves and needs to know it worked - or somebody holding
    // their password, who learns only that it did not.
    lockdown: "login.sessionNotices.lockdown",
    // The desktop app's sign-in through the browser came back with a code that
    // was late, already used, or not this app's.
    desktop: "login.sessionNotices.desktop",
    desktopBusy: "login.sessionNotices.desktopBusy",
    desktopSignedOut: "login.sessionNotices.desktopSignedOut",
    desktopSso: "login.sessionNotices.desktopSso",
    // A device the account has never used, under a rule that accepts known
    // devices only. Says what to do, since the owner is usually who reads it.
    newdevice: "login.sessionNotices.newDevice"
};

/**
 * How a sign-in with a linked account ended, when it did not end signed in.
 *
 * `refused` is deliberately one answer for several: the account is not linked
 * here, its owner does not allow it as a way in, or the operator does not. Any
 * more detail would tell whoever holds that account something about this
 * deployment that is not theirs to know.
 */
const CONNECTION_NOTICES: Readonly<Record<string, NamespaceKey<"auth">>> = {
    refused: "login.connectionNotices.refused",
    unavailable: "login.connectionNotices.unavailable",
    cancelled: "login.connectionNotices.cancelled",
    state_error: "login.connectionNotices.stateError",
    error: "login.connectionNotices.error"
};

/** The notice's key, translated where it is drawn. */
function sessionNotice(): NamespaceKey<"auth"> | null {
    const params = new URLSearchParams(window.location.search);
    for (const [key, message] of Object.entries(SESSION_NOTICES)) {
        if (params.get(key) === "1") return message;
    }
    // Checked for ownership rather than indexed straight: the value is the
    // caller's to write, and "toString" would otherwise resolve through the
    // prototype into something that is not a message at all.
    if (params.get("error") === "sso") return "login.ssoNotice";
    const outcome = params.get("signin") ?? "";
    return Object.hasOwn(CONNECTION_NOTICES, outcome) ? CONNECTION_NOTICES[outcome]! : null;
}

/** A country's name in the reader's language, or its code, or a plain "an unknown place". */
function countryName(code: string | null, locale: string): string {
    if (!code) return "?";
    try {
        return new Intl.DisplayNames([locale], { type: "region" }).of(code) ?? code;
    } catch {
        return code;
    }
}

/** An outside service this deployment can sign somebody in with. */
export interface SignInProvider {
    slug: string;
    name: string;
}

/** Signing in to one more account while another stays signed in. */
export interface AddingAccount {
    /** The account already signed in, which stays so. */
    name: string;
    /** Where "back" returns to. */
    back: string;
    /** The browser holds as many accounts as it may. */
    full: boolean;
    /** How many accounts the browser may hold. */
    max: number;
}

export function LoginForm({
    blockedFrom = null,
    awaitingSetup,
    providers,
    add = null,
    chooser = [],
    ended = [],
    signedIn = [],
    phoneCountry = null,
    opaqueSignIn = false,
    chatKeys = false,
    riskStatus = null
}: {
    awaitingSetup: boolean;
    /** The password lock (`passwordLockEnabled()`): prove the password over
     *  OPAQUE, and move an account onto it after a password sign-in. With it
     *  false - the kill switch - the old password sign-in runs first and
     *  nothing is moved; only a password it refuses is tried over OPAQUE, for
     *  the accounts whose password exists nowhere else. */
    opaqueSignIn?: boolean;
    /** Chat end-to-end encryption's internal flag: passkey PRF locks and the
     *  account key carried over a QR approval. */
    chatKeys?: boolean;
    /** The services offered as a way in. Empty on a deployment whose operator
     *  has connected none or allows none. */
    providers: SignInProvider[];
    add?: AddingAccount | null;
    /** Accounts still signed in on this browser, none of them active. */
    chooser?: DeviceAccountView[];
    /** Accounts Polaris signed out of this browser, and why, until dismissed or
     *  signed in to again. */
    ended?: EndedAccount[];
    /** Every account signed in on this browser, active or not: a typed
     *  identifier that names one is offered the switch instead of a sign-in. */
    signedIn?: SignedInHere[];
    /** The country a phone number typed without its code is read in. */
    phoneCountry?: PhoneCountry | null;
    /** The session-security status icon (components/session-risk). */
    riskStatus?: ReactNode;
    /** After a refusal over location: the address this request came from and the
     *  country it was read as, so a wrong reading can be seen and reported. */
    blockedFrom?: { ip: string; countryCode: string | null } | null;
}) {
    const router = useRouter();
    const t = useTranslations("auth");
    const locale = useLocale();
    const tv = useTranslations("validation");
    const form = useZodForm(loginSchema);
    const [values, setValues] = useState({ identifier: "", password: "" });
    const [error, setError] = useState<string | null>(null);
    const [passkeyHost, setPasskeyHost] = useState<PasskeyHost | null>(null);

    // Which relying party this browser's prompts run under here, settled before
    // any of them is raised (`lib/passkey-relying-party`).
    useEffect(() => {
        void settlePasskeyHost().then(setPasskeyHost);
    }, []);
    const [notice, setNotice] = useState<NamespaceKey<"auth"> | null>(null);
    const [pending, setPending] = useState(false);
    const passwordRef = useRef<HTMLInputElement>(null);
    const identifierRef = useRef<HTMLInputElement>(null);
    // Whether this submit is running the password key stretching right now:
    // it picks the line a slow submit shows (components/slow-submit-label.tsx).
    const [protecting, setProtecting] = useState(false);
    const [securing, setSecuring] = useState(false);
    const [canEmailLink, setCanEmailLink] = useState(false);
    const [linkSent, setLinkSent] = useState(false);
    const [hasPasskey, setHasPasskey] = useState(false);
    const [canSso, setCanSso] = useState(false);
    /** Set when signing in worked and this deployment still wants a second
     *  factor from the account. The whole screen becomes that step. */
    const [enrollment, setEnrollment] = useState<PendingEnrollment | null>(null);
    /** The account on this browser the identifier names: signing in to it again
     *  would open a second session, so every way in waits while it is typed. */
    const alreadyHere = useSignedInMatch(values.identifier, signedIn, phoneCountry);
    const blocked = alreadyHere !== null;

    // Prefill the identifier with the one used last on this device, and explain
    // why the last session ended if it ended for a reason.
    useEffect(() => {
        // Not when adding an account: the one used last is the one already in.
        const remembered = add ? null : window.localStorage.getItem(LAST_IDENTIFIER_KEY);
        if (remembered) setValues((prev) => ({ ...prev, identifier: remembered }));
        // The address carries the reason only when the request that ended the
        // session was a page load. Any other request - a stream, a poll, a
        // prefetch - lost it, and the record the browser's own cookies still
        // name is what says it then.
        setNotice(sessionNotice() ?? (ended[0] ? SESSION_NOTICES[ended[0].reason]! : null));
    }, []);

    /** Start signing in again to an account Polaris signed out, its address
     *  already typed. */
    function signInAgain(account: EndedAccount) {
        setValues((prev) => ({ ...prev, identifier: account.email, password: "" }));
        setError(null);
        passwordRef.current?.focus();
    }

    // However this screen was reached, the account already signed in keeps its
    // own cookie, so the sign-in about to happen adds to it instead of replacing it.
    useEffect(() => {
        if (add && !add.full) void prepareAddAccountAction().catch(() => undefined);
    }, [add?.full]);

    // Look up the ways in the typed account has beyond its password - a passkey,
    // a link it can be sent - so each is offered without the user having to
    // remember they set it up, and neither is offered to an account that would
    // get nothing out of pressing it. Debounced because it runs as they type, and
    // re-asked from scratch whenever the identifier changes.
    useEffect(() => {
        const identifier = values.identifier.trim();
        if (!identifier || alreadyHere) {
            setHasPasskey(false);
            setCanEmailLink(false);
            setCanSso(false);
            return;
        }
        let current = true;
        const timer = setTimeout(() => {
            void accountHasPasskey(identifier).then((found) => {
                if (current) setHasPasskey(found);
            });
            void emailLinkOffered(identifier).then((offered) => {
                if (current) setCanEmailLink(offered);
            });
            void ssoOffered(identifier).then((offered) => {
                if (current) setCanSso(offered);
            });
        }, 400);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [values.identifier, alreadyHere]);

    /**
     * Hand the browser to a provider's own screen.
     *
     * A full navigation rather than a fetch: what comes back is a redirect chain
     * that ends by setting this deployment's own cookies, and where it lands is
     * decided by the callback - the app, or the second-factor challenge.
     */
    function signInWithProvider(slug: string) {
        setPending(true);
        window.location.href = `/api/connections/${slug}/signin?redirect=${encodeURIComponent(postLoginTarget())}`;
    }

    /**
     * Hand the browser to the identity provider for the typed account's domain.
     * The return address is a path here; the server refuses anything else.
     */
    async function signInWithSso() {
        const identifier = values.identifier.trim();
        if (!identifier) {
            form.markTouched("identifier");
            return;
        }
        setPending(true);
        setError(null);
        const email = await resolveIdentifier(identifier);
        const started = email
            ? await authClient
                  .$fetch<{ url?: string }>("/sign-in/sso", {
                      method: "POST",
                      body: {
                          email,
                          callbackURL: postLoginTarget(),
                          errorCallbackURL: "/oauth/login?error=sso"
                      }
                  })
                  .catch(() => null)
            : null;
        const url = started?.data?.url;
        if (!url) {
            setPending(false);
            setError(t("login.ssoFailed"));
            return;
        }
        window.location.href = url;
    }

    /**
     * The passkey ceremony. Behind the internal flag only, it also asks the
     * authenticator for its PRF output and, once signed in, uses it to open or
     * seal the chat account key before the page moves on; an authenticator
     * without PRF changes nothing. With the flag off it is exactly the plain
     * ceremony and never loads the chat key code.
     */
    async function passkeySignIn(
        allow: readonly PasskeyDescriptor[]
    ): Promise<PasskeySignInResult> {
        if (!chatKeys) return signInWithPasskeys(allow);
        const prf = await import("@polaris/chat-crypto/passkey-lock");
        const result = await signInWithPasskeys(allow, await prf.prfExtension());
        if (result.error || !result.credentialId) return result;
        const output = prf.prfOutputOf(result.extensionResults);
        if (output) {
            const keys = await import("@/lib/chat/e2ee/account-key-client");
            await keys.settleAfterPasskey(result.credentialId, output);
        }
        return { error: null };
    }

    /** Sign in with the device's passkey. The ceremony is the browser's; a
     *  canceled prompt just leaves the form as it was. With an account typed,
     *  the prompt is narrowed to that account's passkeys so it goes straight to
     *  it - Windows Hello in the desktop app otherwise asks which one to use. */
    async function signInWithPasskey() {
        setPending(true);
        setError(null);
        const identifier = values.identifier.trim();
        const allow = identifier ? await passkeysFor(identifier).catch(() => []) : [];
        // With no account typed, an empty list is the browser's own chooser -
        // what `signIn.passkey()` asks for - through the one path that notes a
        // passkey this device holds, so the next visit can ask for it on its own.
        const result = await passkeySignIn(allow);
        setPending(false);
        if (result.error) {
            if (result.error.code === "SSO_REQUIRED") {
                setCanSso(true);
                setError(t("login.ssoRequired"));
                return;
            }
            setError(
                result.error.code === "PASSKEY_DISABLED"
                    ? t("login.passkeyDisabled")
                    : t("login.passkeyFailed")
            );
            return;
        }
        if (identifier) window.localStorage.setItem(LAST_IDENTIFIER_KEY, identifier);
        landAfterSignIn(router);
    }

    // Ask for the passkey the moment the screen opens, when this browser has
    // used one of the account's passkeys itself and the account has not turned
    // this off (`lib/local-passkeys`, `automaticPasskeys`). Never while adding
    // an account - the one this device knows is the one already signed in -
    // nor right after a deliberate sign-out, nor again in a tab that dismissed
    // it once. A dismissed prompt leaves the screen exactly as it was.
    useEffect(() => {
        if (add || localPasskeys.automaticPasskeyPaused()) return;
        const ids = localPasskeys.localPasskeyIds();
        if (ids.length === 0) return;
        const controller = new AbortController();
        void (async () => {
            await settlePasskeyHost();
            const allow = await automaticPasskeys(ids).catch(() => []);
            if (allow.length === 0 || controller.signal.aborted) return;
            const attended = await localPasskeys.whenAttended(controller.signal);
            if (!attended || controller.signal.aborted) return;
            const result = await passkeySignIn(allow);
            if (result.error) {
                if (result.error.code === "SSO_REQUIRED") {
                    setCanSso(true);
                    setError(t("login.ssoRequired"));
                    localPasskeys.pauseAutomaticPasskey();
                    return;
                }
                if (result.error.code === "AUTH_CANCELLED") {
                    localPasskeys.missedLocalPasskeys(allow.map((passkey) => passkey.id));
                } else {
                    localPasskeys.pauseAutomaticPasskey();
                }
                return;
            }
            landAfterSignIn(router);
        })();
        return () => controller.abort();
    }, []);

    /**
     * Email a one-time sign-in link. The answer is the same whether or not the
     * address has an account: the page must not become a way to find out which
     * addresses are registered here.
     */
    async function sendLink() {
        const identifier = values.identifier.trim();
        if (!identifier) {
            form.markTouched("identifier");
            return;
        }
        setPending(true);
        setError(null);
        const email = await resolveIdentifier(identifier);
        if (email) {
            const { error: linkError } = await authClient.signIn.magicLink({
                email,
                callbackURL: postLoginTarget()
            });
            if (signInRefusal(linkError) === "captcha") {
                setPending(false);
                setError(t("captcha.refused"));
                return;
            }
        }
        setPending(false);
        setLinkSent(true);
    }

    function update(field: "identifier" | "password", value: string) {
        const next = { ...values, [field]: value };
        setValues(next);
        form.revalidate(next);
    }

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        // The button says it is not live with aria-disabled, never `disabled`:
        // a disabled default button makes the browser drop Enter without a word.
        // Enter lands here instead, and what is in the way gets the focus.
        if (pending) return;
        if (blocked) {
            event.currentTarget
                .querySelector<HTMLElement>("[data-testid='signed-in-match'] button")
                ?.focus();
            return;
        }
        const parsed = form.submit(values);
        if (!parsed) {
            (values.identifier.trim() ? passwordRef : identifierRef).current?.focus();
            return;
        }
        setPending(true);
        setProtecting(false);
        setSecuring(false);
        setError(null);
        // An identifier may be an email or a username; resolve it to the email.
        const email = await resolveIdentifier(parsed.identifier);
        if (!email) {
            setPending(false);
            setError(t("login.invalid"));
            passwordRef.current?.focus();
            return;
        }
        // With the password lock on: the OPAQUE sign-in first (one Argon2id, in a
        // worker), and the password sign-in below whenever it does not end in a
        // session.
        let e2ee = opaqueSignIn ? await import("@/lib/chat/e2ee/sign-in-client") : null;
        let viaOpaque = e2ee
            ? await e2ee.signInWithOpaque(email, parsed.password, () => setProtecting(true))
            : null;
        // An account this browser has seen on OPAQUE never sends its password
        // in the clear (VULN-0057): the refusal reads as a wrong password.
        const opaqueOnly = !viaOpaque && e2ee ? await e2ee.knownOnOpaque(email) : false;
        let { data, error: signInError } = viaOpaque
            ? { data: { twoFactorRedirect: viaOpaque.challenged } as unknown, error: null }
            : opaqueOnly
              ? {
                    data: null as unknown,
                    // The sign-in check refusing is said as such; anything else reads as a wrong password.
                    error: {
                        code: e2ee?.refusedByCheck()
                            ? CAPTCHA_REFUSED
                            : "INVALID_EMAIL_OR_PASSWORD",
                        status: 401
                    } as unknown as never
                }
              : await signIn.email({
                    email,
                    password: parsed.password
                });
        // The kill switch never locks anybody out: an account whose password was
        // set over OPAQUE has no usable hash, so a password the old route refused
        // is tried over OPAQUE before the form says it is wrong. Nothing is moved
        // onto OPAQUE here (no adoption below), and an account the server has
        // not got on OPAQUE simply fails the second try too.
        if (
            !opaqueSignIn &&
            signInError &&
            (signInError as { code?: string }).code !== "SSO_REQUIRED" &&
            signInRefusal(signInError) === "credentials"
        ) {
            const fallback = await import("@/lib/chat/e2ee/sign-in-client");
            viaOpaque = await fallback.signInWithOpaque(email, parsed.password, () =>
                setProtecting(true)
            );
            if (viaOpaque) {
                e2ee = fallback;
                data = { twoFactorRedirect: viaOpaque.challenged };
                signInError = null;
            }
        }
        setPending(false);
        if (signInError) {
            // A domain that must use its identity provider is told so, and
            // offered it, rather than told the password was wrong.
            if ((signInError as { code?: string }).code === "SSO_REQUIRED") {
                setCanSso(true);
                setError(t("login.ssoRequired"));
                return;
            }
            setError(await refusalMessage(signInRefusal(signInError) ?? "credentials", t));
            passwordRef.current?.focus();
            return;
        }
        // The password was just accepted the old way: move the account onto
        // OPAQUE while this tab still holds it. Queued behind the sign-in and
        // waited for below before the page moves on; it never fails the
        // sign-in, and an adoption cut short is retried at the next one.
        if (opaqueSignIn && e2ee && !viaOpaque) {
            const challenged =
                (data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect === true;
            void e2ee.adoptInBackground(email, parsed.password, !challenged);
        }
        window.localStorage.setItem(LAST_IDENTIFIER_KEY, parsed.identifier);
        // With a second factor armed, the password alone issues no session: the
        // challenge page completes the sign-in. Carry the destination across.
        if ((data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
            // Behind the internal flag only: the challenge page settles the
            // account key once the session is whole, with the password this
            // form typed (held in memory across the client-side move only).
            if (e2ee) holdForSecondFactor(parsed.password);
            router.push(`/oauth/2fa?redirect=${encodeURIComponent(postLoginTarget())}`);
            return;
        }
        // An account that owes this deployment a second factor is about to be
        // sent to the enrollment screen by the session guard - and arming one
        // costs the password, which that screen would have to ask for again.
        // Asked here instead, so it happens on the page still holding the
        // password typed two seconds ago. Nothing is stored to make that work:
        // it is the value in this form's own state, and the page never
        // navigates. The same hand-off registering and accepting an invite
        // already do.
        // Held busy across the question: the screen is about to change either
        // way, and a form that goes live again for half a second invites a
        // second sign-in nobody meant to make.
        setPending(true);
        // The account key is opened (or the account moved onto OPAQUE) on this
        // page, with the password it holds: leaving before that finished cut
        // off its last request, and the phone app's move is a whole page load,
        // so a new phone never received the key (BUG-0257). Bounded, and a
        // wait that runs out still signs in.
        if (e2ee) {
            setSecuring(true);
            await e2ee.settledWithin();
        }
        const owed = await pendingEnrollmentAction().catch(() => null);
        if (owed) {
            setEnrollment(owed);
            return;
        }
        landAfterSignIn(router);
    }

    if (enrollment) {
        return (
            <EnrollView
                account={enrollment.account}
                name={enrollment.name}
                options={enrollment.options}
                password={values.password}
                onDone={() => {
                    landAfterSignIn(router);
                }}
            />
        );
    }

    return (
        <main className="grid min-h-dvh grid-cols-[minmax(0,1fr)] place-items-center safe-p-4">
            <Card className="w-full max-w-sm sm:max-w-2xl">
                <CardHeader className="relative items-center">
                    {riskStatus ? <div className="absolute end-3 top-3">{riskStatus}</div> : null}
                    <PolarisMark className="mb-1" />
                    <CardTitle>{add ? t("login.addTitle") : t("login.title")}</CardTitle>
                    {add ? (
                        <p className="text-center text-sm text-muted-foreground">
                            {t("login.addIntro", { name: add.name })}
                        </p>
                    ) : null}
                </CardHeader>
                {/* The QR sits beside the form from the `sm` breakpoint up, and is
                    left out below it - a phone cannot scan its own screen. */}
                <CardBody className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                    <div className="min-w-0">
                        {chooser.length > 0 || ended.length > 0 ? (
                            <AccountChooser
                                accounts={chooser}
                                ended={ended}
                                onSignInAgain={signInAgain}
                            />
                        ) : null}
                        {add?.full ? (
                            <p className="mb-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                                {t("login.addFull", { max: add.max })}
                            </p>
                        ) : null}
                        {notice ? (
                            <p className="mb-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                                {notice === "login.sessionNotices.blocked" && blockedFrom
                                    ? t("login.sessionNotices.blockedFrom", {
                                          country: countryName(blockedFrom.countryCode, locale),
                                          ip: blockedFrom.ip
                                      })
                                    : t(notice)}
                            </p>
                        ) : null}
                        <form
                            onSubmit={onSubmit}
                            noValidate
                            className={cn("flex flex-col gap-3", add?.full && "hidden")}
                        >
                            <div className="flex flex-col gap-1">
                                <Input
                                    ref={identifierRef}
                                    name="identifier"
                                    placeholder={t("login.identifier")}
                                    aria-label={t("login.identifier")}
                                    aria-required
                                    aria-describedby={
                                        form.error("identifier") ? "login-identifier-error" : undefined
                                    }
                                    autoComplete="username"
                                    value={values.identifier}
                                    onChange={(event) => update("identifier", event.target.value)}
                                    onBlur={() =>
                                        values.identifier.trim() && form.markTouched("identifier")
                                    }
                                    aria-invalid={Boolean(form.error("identifier"))}
                                />
                                {form.error("identifier") ? (
                                    <p
                                        id="login-identifier-error"
                                        role="alert"
                                        className="text-xs text-danger"
                                    >
                                        {validationMessage(tv, form.error("identifier"))}
                                    </p>
                                ) : null}
                            </div>
                            {alreadyHere ? (
                                <SignedInNotice account={alreadyHere} back={add?.back ?? null} />
                            ) : null}
                            <div className="flex flex-col gap-1">
                                <Input
                                    ref={passwordRef}
                                    type="password"
                                    name="password"
                                    placeholder={t("login.password")}
                                    aria-label={t("login.password")}
                                    aria-required
                                    aria-describedby={
                                        [
                                            form.error("password") ? "login-password-error" : null,
                                            error ? "login-error" : null
                                        ]
                                            .filter(Boolean)
                                            .join(" ") || undefined
                                    }
                                    autoComplete="current-password"
                                    value={values.password}
                                    onChange={(event) => update("password", event.target.value)}
                                    onBlur={() => values.password && form.markTouched("password")}
                                    aria-invalid={Boolean(form.error("password"))}
                                />
                                {form.error("password") ? (
                                    <p
                                        id="login-password-error"
                                        role="alert"
                                        className="text-xs text-danger"
                                    >
                                        {validationMessage(tv, form.error("password"))}
                                    </p>
                                ) : null}
                            </div>
                            {error ? (
                                <p id="login-error" role="alert" className="text-sm text-danger">
                                    {error}
                                </p>
                            ) : null}
                            <Button
                                type="submit"
                                aria-disabled={pending || blocked}
                                aria-busy={pending}
                                className={pending ? "aria-disabled:opacity-100" : undefined}
                            >
                                {pending ? (
                                    <SlowSubmitLabel
                                        busyLabel={t("login.submitting")}
                                        protecting={protecting}
                                        securing={securing}
                                    />
                                ) : (
                                    t("login.submit")
                                )}
                            </Button>
                            <DesktopBrowserSignIn />
                            {canSso ? (
                                <Button
                                    type="button"
                                    variant="secondary"
                                    disabled={pending}
                                    onClick={() => void signInWithSso()}
                                >
                                    <Building2 className="size-4 shrink-0" aria-hidden />
                                    {t("login.sso")}
                                </Button>
                            ) : null}
                            {hasPasskey ? (
                                <Button
                                    type="button"
                                    variant="secondary"
                                    disabled={pending}
                                    onClick={() => void signInWithPasskey()}
                                >
                                    <KeyRound className="size-4" />
                                    {t("login.passkey")}
                                </Button>
                            ) : null}
                            <PasskeyElsewhere host={passkeyHost} className="text-center" />
                            {providers.length > 0 ? (
                                <div className="flex flex-col gap-2">
                                    <span className="text-center text-xs text-muted-foreground">
                                        {t("login.or")}
                                    </span>
                                    {providers.map((provider) => (
                                        <Button
                                            key={provider.slug}
                                            type="button"
                                            variant="secondary"
                                            disabled={pending}
                                            onClick={() => signInWithProvider(provider.slug)}
                                        >
                                            <IntegrationLogo
                                                slug={provider.slug}
                                                className="size-4"
                                            />
                                            {t("login.continueWith", { provider: provider.name })}
                                        </Button>
                                    ))}
                                </div>
                            ) : null}
                            {canEmailLink ? (
                                linkSent ? (
                                    <p className="text-center text-xs text-muted-foreground">
                                        {t("login.linkSent")}
                                    </p>
                                ) : (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        disabled={pending}
                                        onClick={() => void sendLink()}
                                    >
                                        {t("login.emailLink")}
                                    </Button>
                                )
                            ) : null}
                        </form>
                        {add ? (
                            <p className="mt-4 text-center text-sm">
                                {/* A full load: the page behind it is the other
                                    account's, drawn fresh. */}
                                <a
                                    href={add.back}
                                    className="underline underline-offset-2 hover:text-foreground"
                                >
                                    {t("login.addBack", { name: add.name })}
                                </a>
                            </p>
                        ) : null}
                        <p className="mt-4 text-center text-xs text-muted-foreground">
                            <Link
                                href="/oauth/recover"
                                className="underline underline-offset-2 hover:text-foreground"
                            >
                                {t("login.forgot")}
                            </Link>
                        </p>
                        {awaitingSetup ? (
                            <p className="mt-2 text-center text-xs text-muted-foreground">
                                {t.rich("login.awaitingSetup", {
                                    code: (chunks) => (
                                        <code key="code" className="rounded bg-muted px-1">
                                            {chunks}
                                        </code>
                                    )
                                })}
                            </p>
                        ) : null}
                    </div>
                    {add?.full ? null : <QrSignInPanel carryKeys={chatKeys} />}
                </CardBody>
            </Card>
        </main>
    );
}
