/**
 * Server-side session and authorization helpers. Every protected page, action,
 * and route resolves the session here and checks permissions server-side - the
 * client capability/role state is only ever cosmetic, so authorization decisions
 * never trust it.
 *
 * This is also the one place a session becomes an identity. An administrator can
 * be looking at Polaris as another account or through a role's grants (see
 * view-as-service), and requireUser is where that is applied - once, on the way
 * in - so no surface can accidentally resolve the administrator's own access
 * while the rest of the page shows somebody else's.
 */

import { cache } from "react";
import { auth } from "@/lib/auth";
import { headers } from "next/headers";
import { stemmedHeaders } from "@/lib/host-cookies";
import { redirect } from "next/navigation";
import {
    ENROLL_PATH,
    SECURITY_KEY_PATH,
    guardSession,
    type SessionVerdict
} from "@/lib/session-guard";
import { appLockRedirect } from "@/lib/app-lock-service";
import { signInHref, withReturn } from "@/lib/safe-redirect";
import { canAny, scopeFor, userHasPermission, activeSuspensions, suspensionOf } from "@polaris/auth";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { hasPermission, type GrantSubject, type Permission } from "@polaris/core";
import { homePathFor, type AppAccessInput } from "@/lib/app-access";
import { castActing } from "@/lib/cast/acting";
import { resolveViewAs, type ViewAsIdentity } from "@/lib/view-as-service";

export interface SessionUser {
    id: string;
    email: string;
    name: string;
    image?: string | null;
    isAdmin: boolean;
    /** The session this request arrived on, so a user can manage their own. */
    sessionId: string;
    /** Set when an administrator is looking at Polaris as somebody else. The
     *  fields above are then the identity being looked at, not the
     *  administrator's - who they really are is in here. */
    viewingAs?: ViewAsIdentity;
}

/**
 * The current session, or null when unauthenticated. A cookie that cannot be
 * verified (for example one signed with a previous POLARIS_AUTH_SECRET) makes
 * better-auth throw "Unsupported state or unable to authenticate data"; treat
 * that as simply logged-out so the user is sent to sign in again with a fresh
 * cookie, instead of the raw error surfacing on a protected page.
 *
 * Read without renewing. A renewal moves the session's expiry in the database
 * and hands the browser a new cookie in the same breath - but a page or an action
 * has no response to put that cookie on, so it was dropped while the database was
 * moved. The row then looked fresh, nothing ever renewed the cookie, and it ran
 * out a week after signing in, in the middle of whatever somebody was doing (a
 * call, once). Renewal belongs to `SessionKeeper`, which asks better-auth's own
 * endpoint, whose response does reach the browser.
 */
// Once per request: the root layout, the app layout, a nested layout and the
// page each ask, and each ask was the session and the user read again.
export const getSession = cache(async function getSession() {
    try {
        return await auth.api.getSession({
            // Stemmed again for an API route, which the middleware does not
            // reach (lib/host-cookies); a no-op for a screen it already did.
            headers: stemmedHeaders(await headers()),
            query: { disableRefresh: true }
        });
    } catch {
        return null;
    }
});

/**
 * Resolve the current user or redirect. Beyond "is there a session", this is
 * where every account-security control is enforced: a ban, an expired or refused
 * session, a sign-in still waiting for approval, and the inactivity lock all end
 * here as a redirect (see session-guard). The screens that resolve those states
 * use resolveSession() instead, or they would redirect to themselves.
 *
 * The guard always runs against the real session - the administrator's own - so
 * viewing another account never borrows or bypasses that account's controls.
 */
export async function requireUser(): Promise<SessionUser> {
    const cleared = await clearedSession(true);
    if (cleared === null) redirect(await signInTarget());
    if ("redirect" in cleared) redirect(cleared.redirect);
    return cleared.user;
}

/** The sign-in screen, set to bring somebody back to the screen they asked for:
 *  a link opened signed out, an invitation above all, must survive signing in. */
async function signInTarget(): Promise<string> {
    const back = await requestedScreen();
    return back && back !== "/" ? signInHref(back) : "/oauth/login";
}

/** The screen this request asked for, with its query: a sign-in code or an
 *  invitation's token is in it, and whoever sends the reader away brings it back. */
async function requestedScreen(): Promise<string | null> {
    const sent = await headers();
    const path = sent.get("x-polaris-path");
    return path ? `${path}${sent.get("x-polaris-query") ?? ""}` : null;
}

/**
 * The guard's answer for this request's session, worked out once per request
 * and per kind of caller.
 *
 * Every layout and the page each call requireUser, and every one of those ran
 * the whole guard again - the account's standing, the session's state, the view
 * an administrator may be using. Nothing it reads can change between two of them
 * inside one request. `touch` is part of the key: a background caller must never
 * be handed an answer that counted as activity, or the other way round.
 */
const clearedSession = cache(async function clearedSession(
    touch: boolean
): Promise<{ user: SessionUser } | { redirect: string } | null> {
    const resolved = await resolveSession();
    if (!resolved) return null;
    const verdict = await guardSession({
        userId: resolved.id,
        sessionId: resolved.sessionId,
        sessionCreatedAt: resolved.sessionCreatedAt,
        touch
    });
    if (!verdict.ok) return { redirect: withReturn(verdict.redirect, await requestedScreen()) };
    // A PIN-locked app is checked on the screens and actions a person drives,
    // never on a background poll, which must not count as activity in it.
    if (touch) {
        const back = await requestedScreen();
        const locked = back ? await appLockRedirect(resolved.id, resolved.sessionId, back) : null;
        if (locked) return { redirect: locked };
    }
    return { user: await identityFor(resolved, verdict.view) };
});

/**
 * The same answer as requireUser, but null instead of a redirect.
 *
 * For the handful of pages that are readable without an account and only want to
 * know whether to draw the signed-in chrome around themselves - a public profile
 * is the whole of it today. Sending that reader to sign in would be turning them
 * away from a page built to be handed out, and drawing the app's navigation for
 * somebody whose session is locked or still waiting for approval would be a rail
 * full of links that all bounce them back to the gate.
 *
 * So a gate that requireUser would redirect on reads as "no chrome" here, not as
 * "no session": who the page is shown to is still resolveSession's answer and is
 * decided by each account's privacy, exactly as it is for a signed-out reader.
 */
export async function guardedUser(options: { touch?: boolean } = {}): Promise<SessionUser | null> {
    // A TV fetching a cast: the grant was verified and the person loaded by the
    // route that set this (`lib/cast/acting`).
    const acting = castActing.getStore();
    if (acting) return acting;
    const cleared = await clearedSession(options.touch ?? true);
    return cleared && "user" in cleared ? cleared.user : null;
}

/**
 * The caller of a stream, a poll or a beacon: every control requireUser applies -
 * a ban, a refused address, a sign-in still waiting for approval, the inactivity
 * lock, a second factor the instance demands - and null when any of them says no.
 *
 * What it does not do is count as activity. A tab left open polls on its own, and
 * if that refreshed the stamp the idle lock reads, the lock would never close.
 * Reading resolveSession here instead, which is what these routes used to do,
 * skipped every one of those controls: a session held for approval, or locked,
 * could still read and write through them.
 */
export async function backgroundUser(): Promise<SessionUser | null> {
    return guardedUser({ touch: false });
}

/**
 * The lock screen's address when this session has the app owning `path` behind
 * its PIN and not unlocked, else null. For API routes: no `x-polaris-path` is
 * stamped on them, so requireUser cannot apply the lock itself. Checked against
 * the real account, and without counting as activity.
 */
export async function lockedScreenFor(path: string): Promise<string | null> {
    const resolved = await resolveSession();
    if (!resolved) return null;
    return appLockRedirect(resolved.id, resolved.sessionId, path, Date.now(), false);
}

/** Which identity a cleared session is acting as. */
async function identityFor(
    resolved: SessionUser & { sessionCreatedAt: Date },
    view: Extract<SessionVerdict, { ok: true }>["view"]
): Promise<SessionUser> {
    const resolvedView = await resolveViewAs(resolved, view);
    if (!resolvedView) return resolved;
    // A user view swaps the identity outright; a role view keeps the
    // administrator's own and only takes their grants away, admin flag included -
    // a preview that still passed every check would not be a preview.
    if (resolvedView.mode === "user" && resolvedView.user) {
        return { ...resolvedView.user, sessionId: resolved.sessionId, viewingAs: resolvedView };
    }
    return { ...resolved, isAdmin: false, viewingAs: resolvedView };
}

/** The signed-in user with no security gate applied, or null. Only the screens
 *  that exist to clear a gate (lock, pending approval) may use this, plus the
 *  controls that start and end a view - those must see the real session. */
export async function resolveSession(): Promise<(SessionUser & { sessionCreatedAt: Date }) | null> {
    const session = await getSession();
    if (!session?.user || !session.session) return null;
    const user = session.user as { id: string; email: string; name: string; image?: string | null };
    return {
        id: user.id,
        email: user.email,
        name: user.name,
        image: user.image,
        isAdmin: (session.user as { isAdmin?: boolean }).isAdmin === true,
        sessionId: session.session.id,
        sessionCreatedAt: new Date(session.session.createdAt)
    };
}

/** The gates whose own screen proves the account password: the idle lock, the
 *  second factor an instance demands, and the security key it demands. */
function passwordGates(): readonly string[] {
    return ["/oauth/lock", ENROLL_PATH, SECURITY_KEY_PATH];
}

/**
 * The real session when it is cleared or held only at a gate whose screen checks
 * the account password (docs/chat-e2ee-phase1.md, "Password flows over OPAQUE"),
 * or null. Every other refusal - a ban, a lockdown, a refused address, a sign-in
 * waiting for approval or a step-up - still answers null, exactly as
 * backgroundUser does. Only the OPAQUE proof start of those screens may use it;
 * nothing else widens for a gated session.
 */
export async function passwordGateSession(): Promise<
    (SessionUser & { sessionCreatedAt: Date }) | null
> {
    const resolved = await resolveSession();
    if (!resolved) return null;
    const verdict = await guardSession({
        userId: resolved.id,
        sessionId: resolved.sessionId,
        sessionCreatedAt: resolved.sessionCreatedAt,
        touch: false
    });
    return verdict.ok || passwordGates().includes(verdict.redirect) ? resolved : null;
}

/**
 * Whether a resolved user holds a capability right now. One answer for all three
 * cases: a role preview is judged on the previewed grants alone, an administrator
 * passes everything, and anybody else is resolved against their roles and
 * policies.
 */
export async function sessionCan(user: SessionUser, permission: Permission): Promise<boolean> {
    if (user.viewingAs?.mode === "role")
        return hasPermission(user.viewingAs.grants ?? [], permission);
    if (user.isAdmin) return true;
    return userHasPermission(user.id, permission);
}

/**
 * Whether this user holds a capability globally, or on at least one thing.
 *
 * The question navigation asks, and only navigation. Somebody given one game
 * server holds no global `games.read`, so on the strict answer the rail hides Game
 * servers and "home" sends them to their account - they would reach the one screen
 * they were given access to only by being sent the link, every time.
 *
 * Never a substitute for sessionCan: creating a server, or anything else that is
 * not about a particular thing, stays on the global question.
 */
export async function sessionCanAny(user: SessionUser, permission: Permission): Promise<boolean> {
    if (user.viewingAs?.mode === "role")
        return hasPermission(user.viewingAs.grants ?? [], permission);
    if (user.isAdmin) return true;
    return canAny(user.id, permission);
}

/** The grant subjects that open an app to somebody who holds none of its
 *  permissions: a server in Watch, the connectivity record in Router, one
 *  Analytics site, one Telemetry project. Every other app that lends single things is an extension. */
const LENT_SUBJECTS: Record<string, GrantSubject[]> = {
    watch: ["place.server"],
    router: ["watch.connectivity"],
    analytics: ["analytics.site"],
    telemetry: ["telemetry.project"]
};

/** This user's own capability check, in the shape the app registry asks for. Built
 *  on the "anywhere at all" answer, because that is what deciding whether to draw
 *  a link means. Carries the install probe too, so an app that only exists once
 *  somebody adds it is answered for here rather than at each screen that lists
 *  apps. */
export function accessFor(user: SessionUser): AppAccessInput {
    return {
        isAdmin: user.isAdmin,
        can: (permission) => sessionCanAny(user, permission),
        isInstalled: isAppInstalled,
        // An app a single item of can be lent to somebody who holds none of
        // its permissions - Places: one door, one camera - is an app they can
        // open. Asked only after the permission has said no, and imported here
        // rather than in the app registry because that one is read in the
        // browser.
        // A role preview carries only the role's grants, never the things
        // lent to the person previewing it.
        alsoReaches: async (appId) =>
            appId === "analytics" && user.viewingAs?.mode !== "role" && (await analyticsLimit(user))
                ? ((await analyticsLimit(user))?.size ?? 0) > 0
                : appId in LENT_SUBJECTS
                  ? user.viewingAs?.mode !== "role" &&
                    (await import("@/lib/access/grants")).reachesAnySubject(
                        user.id,
                        LENT_SUBJECTS[appId]!
                    )
                  : (await import("@/lib/app-extensions/registry")).appReaches(appId, user.id),
        reachesSubject: async (subject) => {
            if (user.viewingAs?.mode === "role") return false;
            const limit = subject === "analytics.site" ? await analyticsLimit(user) : null;
            if (limit) return limit.size > 0;
            return (await import("@/lib/access/grants")).reachesAnySubject(user.id, [subject]);
        },
        limitScope: async (app) =>
            user.viewingAs?.mode === "role" ? null : scopeFor(user.id, app),
        // Polar and the VPN read only statements that name them, so a role
        // holding `*` does not open either: the same answer every Polar and VPN
        // route checks - never merely being signed in.
        closes: async (appId) => {
            if (user.viewingAs?.mode === "role") return false;
            const suspended = user.isAdmin ? [] : await activeSuspensions(user.id);
            if (
                suspended.some(
                    (row) =>
                        row.scope === "" &&
                        (row.app === appId || row.permissions.includes(`${appId}.*`))
                )
            )
                return true;
            if (appId === "analytics") return (await analyticsLimit(user))?.size === 0;
            if (appId === "home" && !user.isAdmin) {
                return (await scopeFor(user.id, "places"))?.size === 0;
            }
            if (appId === "polar")
                return !(await (await import("@/lib/polar/access")).polarAccessFor(user.id)).use;
            if (appId === "vpn")
                return (
                    (await (await import("@/lib/vpn/wireguard-service")).accessOf(user)) === null
                );
            return false;
        }
    };
}

/** The sites this account is limited to in Analytics, or null when it is not. */
async function analyticsLimit(user: SessionUser) {
    if (user.isAdmin) return null;
    return scopeFor(user.id, "analytics");
}

/** Where this user belongs: the first app they can open, or their own account. */
export async function homePathForUser(user: SessionUser): Promise<string> {
    return homePathFor(accessFor(user));
}

/** Where a refusal lands. A suspension says so on the account's standing page,
 *  with when it ends; anything else goes home. */
async function refusedPath(user: SessionUser, permission: Permission): Promise<string> {
    if (!user.viewingAs && !user.isAdmin && (await suspensionOf(user.id, permission)))
        return "/account/standing";
    return `${await homePathForUser(user)}?denied=1`;
}

/**
 * Require a specific permission. A user who lacks it is sent to whichever app
 * they can actually reach - for an account that reaches none, that is their own
 * account page. Sending everybody to Drive would loop forever for exactly the
 * people who most need to land somewhere.
 */
export async function requirePermission(permission: Permission): Promise<SessionUser> {
    const user = await requireUser();
    if (await sessionCan(user, permission)) return user;
    redirect(await refusedPath(user, permission));
}

/**
 * Require a permission held globally or on at least one thing.
 *
 * For the landing page of an app whose contents are then narrowed thing by thing -
 * the game server list, which shows what you own and what you were given, and
 * refuses each of them separately. Anything that acts on one thing uses
 * requireResource; anything instance-wide stays on requirePermission.
 */
export async function requirePermissionAny(permission: Permission): Promise<SessionUser> {
    const user = await requireUser();
    if (await sessionCanAny(user, permission)) return user;
    redirect(await refusedPath(user, permission));
}

/** Require the admin flag (the second gate for operator-only surfaces). */
export async function requireAdmin(): Promise<SessionUser> {
    const user = await requireUser();
    if (!user.isAdmin) redirect(`${await homePathForUser(user)}?denied=1`);
    return user;
}

/** Non-redirecting permission check for a resolved user. Admins always pass.
 *  Use to decide whether to surface an operator-only affordance to a user who
 *  is allowed on the page but may not manage it. */
export async function userHasManage(user: SessionUser, permission: Permission): Promise<boolean> {
    return sessionCan(user, permission);
}
