/**
 * Both halves of a round trip to a provider, for the two things one can end in:
 * linking an outside account to this one, and signing in with an account that is
 * already linked.
 *
 * A random state is stored in an httpOnly cookie and echoed back, so neither can
 * be started on somebody else's behalf: without it, sending somebody a callback
 * URL would put the sender's account on their profile. The provider and what the
 * trip is for travel in the same cookie, so a code minted for one service can
 * never be spent as another, and a code minted to link an account can never be
 * spent to open a session.
 *
 * The callback path is fixed per provider - it is registered on the operator's
 * own application, and an application cannot learn a new one without somebody
 * editing it - which is why one callback serves both and reads the cookie to
 * find out which it is.
 *
 * So is the address underneath it. Every URL here comes from `connectionFlowOrigin`
 * rather than from the request, because the request arrives from the proxy on the
 * socket the server binds and a redirect URI built from that is one no provider
 * accepts - and because the whole round trip has to happen on one host: the state
 * cookie set at the start only exists on the host the provider returns to.
 *
 * Every outcome ends on the screen the person started from, with a flag saying
 * what happened, rather than on a bare error page.
 */

import { auth } from "@/lib/auth";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import * as hostCookies from "@/lib/host-cookies";
import { requireUser } from "@/lib/session";
import { markConnectionProven } from "./proven";
import { clientIp } from "@/lib/request-context";
import { strictSafeRedirect } from "@/lib/safe-redirect";
import { RETURN_PARAM } from "@/lib/connections/hub-href";
import { rateLimit } from "@/lib/rate-limit-service";
import * as core from "@polaris/core";
import { findConnectionProvider, sameAddress } from "@polaris/core";
import { publicAppUrl, requestOrigin } from "@/lib/domain-service";
import type { CalendarLinkProvider } from "@/lib/calendar-host";
import { connectionSignInChallenged } from "@/lib/instance-security";
import { signInWithConnection, type ConnectionSignInResult } from "@polaris/auth";
import { FAILURE_RECORDED } from "./outcome-params";
import { clearConnectionFailure, describeFailure, recordConnectionFailure } from "./attention";
import { readSteamPersona, steamAuthorizeUrl, STEAM_PROVIDER, verifySteamReturn } from "./steam";
import {
    ConnectionClaimedError,
    ConnectionLimitError,
    saveConnection,
    signInConnection
} from "./store";
import {
    connectionAuthorizeUrl,
    connectionCallbackUrl,
    connectionFlowOrigin,
    connectionIdentity,
    connectionLinkAvailable,
    connectionOAuthClient,
    connectionSignInOffered,
    exchangeConnectionCode
} from "./oauth";

const STATE_COOKIE = "polaris_connection_state";
const CONNECTIONS_SCREEN = "/account/connections";

/** Where a link started from the Mail app comes back to. */
const MAIL_SCREEN = "/mail/settings/accounts";
/** Where a link started from the Calendar app comes back to. */
const CALENDAR_SCREEN = "/calendar/settings/accounts";
/** Where a link started from Office - Google Drive, for importing - comes back to. */
const OFFICE_SCREEN = "/office";

/** The services the Calendar links accounts of. A calendar link is exempt from
 *  the per-person cap, so it is honored for these and no others. */
const CALENDAR_PROVIDERS: Record<CalendarLinkProvider, true> = { google: true, microsoft: true };

function linksCalendars(provider: string): boolean {
    return Object.hasOwn(CALENDAR_PROVIDERS, provider);
}
const LOGIN_SCREEN = "/oauth/login";
const CHALLENGE_SCREEN = "/oauth/2fa";
/** Where a finished sign-in lands when the screen asked for nothing else. The
 *  same default the sign-in form uses. */
const DEFAULT_TARGET = "/drive";

/** How long the round trip may take. Longer than any consent screen needs, short
 *  enough that an abandoned one is not left standing. */
const STATE_TTL_SECONDS = 600;

/** Sign-in attempts one address may start in the window. The round trip is
 *  cheap for the caller and costs this deployment a request to the provider, so
 *  it is capped before anything else happens. */
const SIGN_IN_LIMIT = 10;
const SIGN_IN_WINDOW_MS = 10 * 60 * 1000;

/** What the round trip was started for. */
/** `storage` is a link that also asks for access to the files Polaris creates,
 *  and `mail` one that asks for the mailbox. Everything downstream treats both
 *  as a link; only the consent screen and where it lands afterwards differ. */
type ConnectionMode = "link" | "signin" | "storage" | "mail" | "calendar" | "office";

/** The screen a link trip returns to, when it is not the account's own list.
 *  `calendar` is a link that asks to read and write the account's calendars. */
function screenFor(mode: ConnectionMode | undefined): string | undefined {
    if (mode === "mail") return MAIL_SCREEN;
    if (mode === "calendar") return CALENDAR_SCREEN;
    if (mode === "office") return OFFICE_SCREEN;
    return undefined;
}

/** What the round trip came back with, as the screen reads it. */
export type LinkOutcome =
    | "linked"
    | "cancelled"
    | "state_error"
    | "taken"
    | "limit"
    | "unavailable"
    /** This dashboard has no address the provider could send anybody back to. */
    | "not_public"
    /** The provider vouched for a different account than the one this was
     *  started for. Nothing was linked - see `finishLink`. */
    | "wrong_account"
    | "error";

/**
 * What a sign-in came back with.
 *
 * `refused` covers every way an account can fail to be a way in here - not
 * linked to anybody, linked but not allowed to sign in by its owner, or refused
 * by the operator - deliberately as one answer. Telling them apart would tell
 * whoever holds a Google account whether it is linked on this deployment, which
 * is nobody's business but its owner's.
 */
export type SignInOutcome = "cancelled" | "state_error" | "refused" | "unavailable" | "error";

/** The state cookie's payload: which service, what for, the value to echo back,
 *  and where the person was headed. */
interface FlowState {
    provider: string;
    mode: ConnectionMode;
    state: string;
    target?: string;
    /**
     * The address this trip was started FOR, when it was started for one.
     *
     * A mailbox is typed before it is authorized, and the two are not the same
     * question: somebody types `me@gmail.com`, Google opens on whichever account
     * that browser is signed into, and one press later Polaris holds a token for
     * a different mailbox than the one on the form. It then stored a mailbox
     * under the address they typed and reached somebody else's mail with it - or,
     * more often, simply failed to log in and said nothing anybody could act on.
     *
     * So the address travels with the trip, in the cookie rather than in the URL
     * where it could be edited between the two halves, and the account that
     * comes back has to be it.
     */
    wanted?: string;
    /** The mailbox being re-authorized, so the screen it came from opens again on
     *  it rather than on a list. */
    edit?: string;
}

/** Where a mail trip goes back to, as parameters on `MAIL_SCREEN`: the dialog
 *  somebody was standing in, open again. Without it an authorization lands on a
 *  closed form and the address has to be typed a second time. */
function mailReturn(
    held: Pick<FlowState, "mode" | "edit"> | null
): Record<string, string> | undefined {
    if (held?.mode !== "mail") return undefined;
    return held.edit ? { edit: held.edit } : { connect: "1" };
}

/**
 * The screen a link trip should offer to go back to, as a `return` parameter on
 * the connections list. An app that sends somebody to Connected accounts passes
 * `?return=` with its own path; the list then offers the way back once they are
 * done. Held in the state cookie between the two halves, and only ever a
 * same-origin path (`safeTarget`), so it is never a way off this deployment.
 */
function returnParam(
    held: Pick<FlowState, "mode" | "target"> | null
): Record<string, string> | undefined {
    if (!held?.target || held.mode === "signin" || held.mode === "mail") return undefined;
    return { [RETURN_PARAM]: held.target };
}

function backToConnections(
    origin: string,
    provider: string,
    outcome: LinkOutcome,
    screen?: string,
    extra?: Record<string, string>
): URL {
    const url = new URL(screen ?? CONNECTIONS_SCREEN, origin);
    url.searchParams.set("provider", provider);
    url.searchParams.set("connection", outcome);
    // Never the address: it is the person's own, they are about to be shown it
    // on the screen anyway, and a query string is the one place it would outlive
    // this redirect - in their history, and in whatever logs the way here.
    for (const [key, value] of Object.entries(extra ?? {})) url.searchParams.set(key, value);
    return url;
}

function backToLogin(origin: string, provider: string, outcome: SignInOutcome): URL {
    const url = new URL(LOGIN_SCREEN, origin);
    url.searchParams.set("provider", provider);
    url.searchParams.set("signin", outcome);
    return url;
}

/**
 * Where a finished sign-in goes, as the screen asked for it.
 *
 * Only ever a same-origin relative path: the parameter is the caller's to write,
 * and following it anywhere else would make this an open redirect.
 */
function safeTarget(value: string | null): string | undefined {
    return strictSafeRedirect(value) ?? undefined;
}

/**
 * Send somebody to the provider's own screen, remembering what for.
 *
 * Without the operator's application there is nowhere to send them, so the trip
 * ends before it starts - on the screen it was started from, which is the only
 * one that can explain what is missing.
 */
async function begin(
    request: Request,
    provider: string,
    mode: ConnectionMode,
    target?: string,
    /** What a mail trip is for: the mailbox address typed on the form, and the
     *  mailbox being re-authorized when it is one that already exists. */
    about?: { wanted?: string; edit?: string }
): Promise<Response> {
    const origin = await connectionFlowOrigin();
    const moved = moveOnto(request, origin);
    if (moved) return moved;
    // Steam has no application to look up: it proves an account over OpenID, so
    // the trip can start on an instance where nothing has been connected.
    if (provider === STEAM_PROVIDER) return beginSteam(origin, mode, target);
    // A link goes through the application this person's link will use, which
    // may be their own; a sign-in only ever through the deployment's.
    const client = await connectionOAuthClient(
        provider,
        mode === "signin" ? undefined : (await requireUser()).id
    );
    if (!client) {
        return mode === "signin"
            ? endSignIn(origin, provider, "unavailable")
            : endLink(origin, provider, "unavailable", undefined, returnParam({ mode, target }));
    }

    /**
     * The trip has to be able to end.
     *
     * A provider returns somebody to the address this deployment hands it, and
     * on a LAN-only install that address is a name only this network knows -
     * `http://polaris.local`, say. Google will not take it, and what a person
     * gets instead is a consent screen that authorizes nothing and a browser
     * left on an address that does not resolve. It looked like the mail app
     * being broken; it was the dashboard having no public name.
     *
     * Refused here rather than at the provider, so the answer is a Polaris
     * screen that says what is missing and where to set it.
     */
    if (mode !== "signin" && !(await publicAppUrl())) {
        return endLink(
            origin,
            provider,
            "not_public",
            screenFor(mode),
            mailReturn({ mode, ...(about?.edit ? { edit: about.edit } : {}) })
        );
    }

    const state = randomBytes(16).toString("hex");
    const payload: FlowState = {
        provider,
        mode,
        state,
        ...(target ? { target } : {}),
        ...(about?.wanted ? { wanted: about.wanted } : {}),
        ...(about?.edit ? { edit: about.edit } : {})
    };
    const authorize = connectionAuthorizeUrl(
        provider,
        client,
        connectionCallbackUrl(provider, origin),
        state,
        mode,
        // Opens the consent screen on the mailbox being connected rather than on
        // whichever account this browser is signed into. A hint and nothing
        // more: what settles it is the address the token comes back for.
        about?.wanted
    );

    const response = NextResponse.redirect(authorize);
    const transport = hostCookies.transportAt(origin);
    hostCookies.setOwnedResponseCookie(response, transport, STATE_COOKIE, JSON.stringify(payload), {
        httpOnly: true,
        sameSite: "lax",
        secure: origin.startsWith("https:"),
        path: "/",
        maxAge: STATE_TTL_SECONDS
    });
    return response;
}

/** Marks the pass that has already been moved, so it happens at most once. */
const MOVED = "moved";

/**
 * Start the trip over on the address it has to finish on, when the browser is
 * somewhere else.
 *
 * Somebody can reach this dashboard by several names - polaris.local on the LAN,
 * its domain from outside - but the provider returns to exactly one, the one
 * registered on the operator's application. The state cookie set a few lines
 * below, and the session that authorized this, belong to whichever host the
 * browser is on, so the trip has to move before either is written rather than
 * after, or the callback arrives with neither.
 *
 * The marker is what stops a second move: this route sees the proxy's internal
 * address however it was reached, so an address it could not compare would send
 * it round again.
 */
function moveOnto(request: Request, origin: string): Response | null {
    const requested = new URL(request.url);
    if (requestOrigin(request) === origin || requested.searchParams.get(MOVED) === "1") return null;
    const target = new URL(requested.pathname, origin);
    for (const [key, value] of requested.searchParams) target.searchParams.set(key, value);
    target.searchParams.set(MOVED, "1");
    return NextResponse.redirect(target);
}

/**
 * The same trip for Steam, whose assertion comes back in the URL rather than as a
 * code to spend.
 *
 * The state rides in `return_to` because that is a parameter Steam signs and
 * returns unchanged, so it comes back beside the assertion and can be matched
 * against the cookie exactly as every other provider's is.
 */
function beginSteam(origin: string, mode: ConnectionMode, target?: string): Response {
    const state = randomBytes(16).toString("hex");
    const payload: FlowState = {
        provider: STEAM_PROVIDER,
        mode,
        state,
        ...(target ? { target } : {})
    };
    const returnTo = new URL(connectionCallbackUrl(STEAM_PROVIDER, origin));
    returnTo.searchParams.set("state", state);

    const response = NextResponse.redirect(steamAuthorizeUrl(returnTo.toString(), `${origin}/`));
    const transport = hostCookies.transportAt(origin);
    hostCookies.setOwnedResponseCookie(response, transport, STATE_COOKIE, JSON.stringify(payload), {
        httpOnly: true,
        sameSite: "lax",
        secure: origin.startsWith("https:"),
        path: "/",
        maxAge: STATE_TTL_SECONDS
    });
    return response;
}

/**
 * Send somebody to the provider's own authorization screen, and nowhere else.
 *
 * `?scope=storage` asks for the extra permission a backup destination needs -
 * lasting access to the files Polaris creates. It is a separate request rather
 * than part of the ordinary link so that somebody connecting Google to see their
 * calendar is never shown a consent screen asking to reach their files.
 */
export async function startConnectionLink(request: Request, provider: string): Promise<Response> {
    const user = await requireUser();
    const url = new URL(request.url);
    // The app that sent somebody here, to be offered the way back to it.
    const returnTo = safeTarget(url.searchParams.get(RETURN_PARAM));
    // Refused here and not only on the card that offers it: the card is a link, and
    // a link is something anybody can type. Administrators pass while the service is
    // unproven because somebody has to be the first one through it.
    if (
        !findConnectionProvider(provider) ||
        !(await connectionLinkAvailable(provider, { admin: user.isAdmin, userId: user.id }))
    ) {
        return NextResponse.redirect(
            backToConnections(
                await connectionFlowOrigin(),
                provider,
                "unavailable",
                undefined,
                returnTo ? { [RETURN_PARAM]: returnTo } : undefined
            )
        );
    }
    const scope = url.searchParams.get("scope");
    if (scope === "calendar" && linksCalendars(provider))
        return begin(request, provider, "calendar", returnTo);
    // Google Drive for Office: reading the Docs, Sheets and Slides somebody has.
    if (scope === "office" && provider === "google")
        return begin(request, provider, "office", returnTo);
    if (scope !== "mail") {
        return begin(request, provider, scope === "storage" ? "storage" : "link", returnTo);
    }
    // Validated rather than carried as typed: what this becomes is a value in a
    // cookie, a hint on somebody else's consent screen, and the thing the
    // account that comes back is measured against.
    const wanted = core.mailAddress.safeParse(url.searchParams.get("address") ?? "");
    const edit = z
        .string()
        .uuid()
        .safeParse(url.searchParams.get("edit") ?? "");
    return begin(request, provider, "mail", undefined, {
        ...(wanted.success ? { wanted: wanted.data } : {}),
        ...(edit.success ? { edit: edit.data } : {})
    });
}

/**
 * Start signing in with a linked account.
 *
 * Deliberately open to anybody signed out - that is the whole point - so what
 * stands in for a session is the operator's switch and a limit per address. It
 * says nothing about any account: an unknown provider and one the operator has
 * closed come back the same way.
 */
export async function startConnectionSignIn(request: Request, provider: string): Promise<Response> {
    const url = new URL(request.url);
    if (!(await connectionSignInOffered(provider))) {
        return NextResponse.redirect(
            backToLogin(await connectionFlowOrigin(), provider, "unavailable")
        );
    }
    const throttle = await rateLimit(
        `connection-signin:${(await clientIp()) ?? "unknown"}`,
        SIGN_IN_LIMIT,
        SIGN_IN_WINDOW_MS
    );
    if (!throttle.ok)
        return NextResponse.redirect(backToLogin(await connectionFlowOrigin(), provider, "error"));

    return begin(request, provider, "signin", safeTarget(url.searchParams.get("redirect")));
}

/**
 * Spend the code the provider handed back.
 *
 * What it is spent on is decided by the cookie this deployment set when the trip
 * started, never by anything in the URL - which is what stops a code minted on
 * the connections screen from being redeemed as a sign-in.
 */
export async function finishConnectionCallback(
    request: Request,
    provider: string
): Promise<Response> {
    const url = new URL(request.url);
    const origin = await connectionFlowOrigin();
    const held = readState(request);
    if (provider === STEAM_PROVIDER) return finishSteam(url, origin, held);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const valid = held?.provider === provider && held.state === state && Boolean(state);

    if (held?.mode === "signin") {
        if (!code) return endSignIn(origin, provider, "cancelled");
        if (!valid) return endSignIn(origin, provider, "state_error");
        return finishSignIn(request, origin, provider, code, held.target);
    }

    // Anything that is not a sign-in is a link, including a callback that
    // arrived with no cookie at all: it lands on the screen it was started from,
    // which for a link is the one that says what went wrong.
    const screen = screenFor(held?.mode);
    const back = mailReturn(held) ?? returnParam(held);
    if (!code) return endLink(origin, provider, "cancelled", screen, back);
    if (!valid) return endLink(origin, provider, "state_error", screen, back);
    return finishLink(
        origin,
        provider,
        code,
        screen,
        back,
        held?.wanted,
        held?.mode === "calendar" && linksCalendars(provider)
    );
}

/**
 * Record the Steam account somebody came back with.
 *
 * Two things have to hold and neither is enough alone: the state has to match the
 * cookie this deployment set, so the trip was started here and by this person,
 * and Steam has to say the assertion is its own, so the id is not one somebody
 * typed into the URL.
 *
 * Linking only. Signing in with Steam is not offered, and a callback that says it
 * is gets the same refusal as one with no cookie at all.
 */
async function finishSteam(url: URL, origin: string, held: FlowState | null): Promise<Response> {
    if (url.searchParams.get("openid.mode") === "cancel")
        return endLink(origin, STEAM_PROVIDER, "cancelled", undefined, returnParam(held));
    const state = url.searchParams.get("state");
    if (
        !held ||
        held.provider !== STEAM_PROVIDER ||
        held.mode === "signin" ||
        !state ||
        held.state !== state
    ) {
        return endLink(origin, STEAM_PROVIDER, "state_error", undefined, returnParam(held));
    }
    const user = await requireUser();
    const steamId = await verifySteamReturn(url.searchParams).catch(() => null);
    if (!steamId) return endLink(origin, STEAM_PROVIDER, "error", undefined, returnParam(held));

    try {
        // The name is a nicety and Steam may not be willing to give it - no key,
        // or a private profile - so a link is never held up by it.
        const persona = await readSteamPersona(steamId).catch(() => null);
        await saveConnection(user.id, {
            provider: STEAM_PROVIDER,
            accountId: steamId,
            label: persona?.name ?? steamId,
            avatarUrl: persona?.avatarUrl ?? null,
            method: "oauth",
            email: null,
            // Nothing to act with: proving who somebody is was the whole point,
            // and Polaris asks Steam for nothing else on their behalf.
            credential: null
        });
        return endLink(origin, STEAM_PROVIDER, "linked", undefined, returnParam(held));
    } catch (caught) {
        if (caught instanceof ConnectionClaimedError)
            return endLink(origin, STEAM_PROVIDER, "taken", undefined, returnParam(held));
        if (caught instanceof ConnectionLimitError)
            return endLink(origin, STEAM_PROVIDER, "limit", undefined, returnParam(held));
        return endLink(origin, STEAM_PROVIDER, "error", undefined, returnParam(held));
    }
}

/** Record the account the provider vouched for against the signed-in user. */
async function finishLink(
    origin: string,
    provider: string,
    code: string,
    screen?: string,
    extra?: Record<string, string>,
    /** The address this was started for - see `FlowState.wanted`. */
    wanted?: string,
    /** A calendar link: somebody linking their work and their personal Google
     *  calendars is the ordinary case, so the per-person cap does not apply. */
    beyondLimit = false
): Promise<Response> {
    const user = await requireUser();

    const client = await connectionOAuthClient(provider, user.id);
    if (!client) return endLink(origin, provider, "unavailable", screen, extra);

    try {
        const authorized = await exchangeConnectionCode(
            provider,
            client,
            code,
            connectionCallbackUrl(provider, origin)
        );
        /**
         * The account that came back is not the one this was started for.
         *
         * The ordinary mistake rather than an attack: somebody types one
         * address, the consent screen opens on the account their browser is
         * already signed into, and they press Continue. What followed was a
         * mailbox stored under the address on the form and a token for a
         * different one.
         *
         * Nothing is linked. Linking it anyway would put an account on their
         * profile they never meant to connect, and it would still not be the
         * mailbox they asked for.
         */
        if (wanted && !sameAddress(authorized.email ?? "", wanted)) {
            return endLink(origin, provider, "wrong_account", screen, extra);
        }
        const saved = await saveConnection(user.id, {
            provider,
            accountId: authorized.accountId,
            label: authorized.label,
            avatarUrl: authorized.avatarUrl,
            method: "oauth",
            scope: authorized.scope,
            // Held for its owner, so nobody else can be given an account here
            // under the address the provider just vouched for.
            email: authorized.email,
            credential: authorized.credential,
            beyondLimit
        });
        // A mailbox this account authorizes may have been paused for a refused
        // token, and authorizing again is what fixes that. Tried behind the
        // redirect, and reached only here so this module does not carry the
        // mail sync into every link.
        void import("@/lib/mailbox/refused")
            .then((refused) => refused.retryRefusedMailboxes(saved.id))
            .catch(() => undefined);
        // The one thing that settles whether this application works, and the only
        // moment it can be observed: the provider took somebody all the way through
        // and handed back an account. From here the service is offered to everybody.
        // Only when it went through the operator's application: somebody's own
        // app working says nothing about the one everybody else is offered.
        if ((await connectionOAuthClient(provider))?.clientId === client.clientId) {
            await markConnectionProven(provider);
            // Whatever it last refused, it does not refuse now.
            await clearConnectionFailure(provider, "refusal");
        }
        return endLink(origin, provider, "linked", screen, extra);
    } catch (caught) {
        // The two refusals somebody can actually do something about are named;
        // everything else is a provider that did not complete the authorization.
        if (caught instanceof ConnectionClaimedError)
            return endLink(origin, provider, "taken", screen, extra);
        if (caught instanceof ConnectionLimitError)
            return endLink(origin, provider, "limit", screen, extra);
        // Those two are this person's to resolve. This one is the operator's, and
        // they are not the person standing at the redirect - so they are told.
        const recorded =
            (await connectionOAuthClient(provider))?.clientId === client.clientId &&
            (await recordConnectionFailure(provider, describeFailure(caught)));
        return endLink(
            origin,
            provider,
            "error",
            screen,
            recorded ? { ...extra, [FAILURE_RECORDED]: "1" } : extra
        );
    }
}

/**
 * Open a session for whoever linked the account the provider just vouched for.
 *
 * Both switches are re-read here rather than trusted from the start of the trip:
 * a minute has passed, and the one that matters is the one in force when the
 * session is issued. The session itself is better-auth's - the challenge, the
 * record of how this sign-in proved itself, and the remembered-device pass all
 * hang off it - so an account that is challenged here lands on the challenge
 * screen with no session, exactly as it would after a password.
 *
 * Whether it is challenged is asked here rather than assumed, because the answer
 * is a deployment setting and an account setting and neither belongs in the auth
 * package. The default is no: the provider has just run its own sign-in, which is
 * a second step in everything but name, and asking for a code on top of it turns
 * the shortest way in into the longest one.
 */
async function finishSignIn(
    request: Request,
    origin: string,
    provider: string,
    code: string,
    target: string | undefined
): Promise<Response> {
    if (!(await connectionSignInOffered(provider)))
        return endSignIn(origin, provider, "unavailable");

    const client = await connectionOAuthClient(provider);
    if (!client) return endSignIn(origin, provider, "unavailable");

    let accountId: string;
    try {
        accountId = (
            await connectionIdentity(
                provider,
                client,
                code,
                connectionCallbackUrl(provider, origin)
            )
        ).accountId;
    } catch (caught) {
        // An application that refuses a sign-in is as broken as one that refuses
        // a link, and the person it refused is signed out - so they have no way
        // to report it even if they knew who to report it to.
        await recordConnectionFailure(provider, describeFailure(caught));
        return endSignIn(origin, provider, "error");
    }

    const match = await signInConnection(provider, accountId);
    if (!match) return endSignIn(origin, provider, "refused");
    // Refused before a session exists rather than after the guard kills one, so a
    // suspended account never holds a session for even a moment.
    if (match.banned) {
        const response = NextResponse.redirect(new URL(`${LOGIN_SCREEN}?banned=1`, origin));
        hostCookies.clearOwnedResponseCookie(response, hostCookies.transportAt(origin), STATE_COOKIE);
        return response;
    }

    let issued: ConnectionSignInResult;
    try {
        issued = await signInWithConnection(
            auth,
            {
                userId: match.userId,
                provider,
                challenge: await connectionSignInChallenged(match.userId)
            },
            hostCookies.stemmedHeaders(request.headers)
        );
    } catch {
        // The account was there a moment ago, so this is one that has just been
        // deleted, or a session better-auth could not create.
        return endSignIn(origin, provider, "error");
    }
    const response = NextResponse.redirect(
        new URL(issued.challenged ? CHALLENGE_SCREEN : (target ?? DEFAULT_TARGET), origin)
    );
    const transport = hostCookies.transportAt(origin);
    for (const cookie of issued.cookies)
        hostCookies.setOwnedResponseCookie(response, transport, cookie.name, cookie.value, cookie.options);
    hostCookies.clearOwnedResponseCookie(response, transport, STATE_COOKIE);
    return response;
}

/**
 * Land the person back where they pressed Connect.
 *
 * `screen` is only ever one this deployment chose - the mail flow's, so somebody
 * adding a mailbox comes back to the mailbox form rather than to the account's
 * connections list, which would leave them to find their way back. It is never
 * read from the request: that would make this an open redirect.
 */
function endLink(
    origin: string,
    provider: string,
    outcome: LinkOutcome,
    screen?: string,
    extra?: Record<string, string>
): Response {
    const response = NextResponse.redirect(
        backToConnections(origin, provider, outcome, screen, extra)
    );
    hostCookies.clearOwnedResponseCookie(response, hostCookies.transportAt(origin), STATE_COOKIE);
    return response;
}

function endSignIn(origin: string, provider: string, outcome: SignInOutcome): Response {
    const response = NextResponse.redirect(backToLogin(origin, provider, outcome));
    hostCookies.clearOwnedResponseCookie(response, hostCookies.transportAt(origin), STATE_COOKIE);
    return response;
}

/** The flow this browser started, or null when there is none Polaris wrote. */
function readState(request: Request): FlowState | null {
    // Under whichever name it was written (`__Host-` over HTTPS, lib/host-cookies).
    const raw = hostCookies.ownedCookieValue(request.headers.get("cookie"), STATE_COOKIE);
    if (!raw) return null;
    try {
        const parsed: unknown = JSON.parse(decodeURIComponent(raw));
        const held = parsed as Partial<FlowState>;
        if (typeof held?.provider !== "string" || typeof held.state !== "string") return null;
        return {
            provider: held.provider,
            mode:
                held.mode === "signin" ||
                held.mode === "storage" ||
                held.mode === "mail" ||
                held.mode === "calendar" ||
                held.mode === "office"
                    ? held.mode
                    : "link",
            state: held.state,
            target: typeof held.target === "string" ? safeTarget(held.target) : undefined
        };
    } catch {
        return null;
    }
}
