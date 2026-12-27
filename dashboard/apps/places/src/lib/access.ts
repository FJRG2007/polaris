/**
 * Who may look at the house, and whether there is one yet.
 *
 * Home is one install per Polaris rather than one per person: there is a single
 * house, and everybody who lives in it is looking at the same cameras. That is
 * the whole reason this is not modeled on the game servers, where every owner
 * runs their own.
 *
 * The install carries the owner whose storage and servers the cameras run on, so
 * every camera call needs it, not just the ones that check a permission.
 *
 * Server-only.
 */

import { currentPlace } from "./current-place";
import { placesLimit, type PlaceFeature } from "./limit";
import { prisma } from "@polaris/db";
import { HomeError } from "./home-error";
import { redirect } from "next/navigation";
import type { Permission } from "@polaris/core";
import { placesReach, reachesNothing, type PlacesReach } from "./sharing";
import { host } from "@polaris/app-host";
import type { AppHostTypes } from "@polaris/app-host";

const { homePathForUser, requirePermission, requireUser, sessionCanAny } = host.session;
type SessionUser = AppHostTypes["SessionUser"];

export interface HomeInstall {
    readonly id: string;
    /** Whose shelf the relay, the storage and the servers belong to. */
    readonly ownerId: string;
    readonly name: string;
}

/** What a limit holds on the place open on screen; null when unlimited. */
async function openHeld(userId: string, installedAppId: string): Promise<ReadonlySet<string> | null> {
    const limit = await placesLimit(userId);
    if (!limit) return null;
    const { current } = await currentPlace(installedAppId);
    return limit.get(current.id) ?? new Set();
}

/** The house, or null when nobody has set one up. */
export async function homeInstall(): Promise<HomeInstall | null> {
    const row = await prisma.installedApp.findFirst({
        where: { catalogId: "home", status: { not: "removed" } },
        orderBy: { createdAt: "asc" },
        select: { id: true, ownerId: true, name: true }
    });
    return row ?? null;
}

/**
 * The house, refusing rather than answering when there is none.
 *
 * For everything below the screens: an action that edits a camera has no useful
 * behavior without an install, and returning null would make every caller invent
 * its own message for a state the screen above it has already handled.
 */
export async function requireHomeInstall(): Promise<HomeInstall> {
    const install = await homeInstall();
    if (!install) throw new HomeError("Home is not set up yet");
    return install;
}

/**
 * The session and the house together, for a screen or an action.
 *
 * Two things come back and they are not the same: `user` is who is doing this
 * and belongs in anything recorded, `install.ownerId` is whose machines and
 * storage the work happens on.
 */
export async function requireHome(
    permission: Permission
): Promise<{ user: SessionUser; install: HomeInstall }> {
    const user = await requirePermission(permission);
    return { user, install: await requireHomeInstall() };
}

/**
 * The same, for a screen, plus what to draw.
 *
 * A screen needs more than "may they be here": it decides whether to draw a
 * button at all, and drawing one that the action behind it will refuse is worse
 * than leaving it out. So the two wider grants come back with the session.
 *
 * Somebody who reaches /house before anybody has installed Home is not shown an
 * empty room - they are sent to the marketplace, where installing it is the
 * thing to do. Sent to their own landing page instead if they could not install
 * it anyway, since the marketplace would only refuse them next.
 */
export async function requireHomeUser(
    permission: Permission,
    /** What the screen needs of the open place under a limit; "house" for one
     *  that is over every place, which no limited account opens. */
    needs: PlaceFeature | "house" = "view"
): Promise<{
    user: SessionUser;
    install: HomeInstall;
    canControl: boolean;
    canManage: boolean;
}> {
    const user = await requirePermission(permission);
    const install = await homeInstall();
    if (!install) redirect(user.isAdmin ? "/admin/apps?app=home" : await homePathForUser(user));
    const [control, manage, held] = await Promise.all([
        sessionCanAny(user, "home.control"),
        sessionCanAny(user, "home.manage"),
        openHeld(user.id, install.id)
    ]);
    if (held && (needs === "house" || !held.has(needs))) {
        redirect(`${await homePathForUser(user)}?denied=1`);
    }
    return {
        user,
        install,
        canControl: control && (held?.has("control") ?? true),
        canManage: manage && (held?.has("edit") ?? true)
    };
}

/**
 * The same for an action, which refuses rather than redirecting.
 *
 * A server action's caller is a screen that is already drawn, so sending it to
 * another page is not an answer it can use - it gets the sentence and shows it.
 */
export async function requireHomeShared(): Promise<{
    user: SessionUser;
    install: HomeInstall;
    reach: PlacesReach;
}> {
    const user = await requireUser();
    const reach = await placesReach(user);
    if (reachesNothing(reach)) {
        throw new HomeError("You do not have access to that");
    }
    return { user, install: await requireHomeInstall(), reach };
}

/** Whether this account runs the house, for a read a visitor shares with the
 *  people who live there. A lent thing is never a standing over the house. */
export async function managesHome(user: SessionUser, reach: PlacesReach): Promise<boolean> {
    return reach.everything && (await sessionCanAny(user, "home.manage"));
}

/**
 * The same, for the screens that a visitor can be on.
 *
 * `home.read` is what the people who live somewhere hold, and it is still the
 * whole answer for them. But one camera or one door can be lent to somebody who
 * holds nothing at all - the cleaner, the neighbor, a security team given the
 * yard - and for them the permission check is not the question: what they were
 * lent is. So this asks both, and hands back what they reach so the screen can
 * draw that and nothing else.
 *
 * Somebody who was lent nothing and holds nothing is sent where every other
 * refusal sends them, rather than to an empty house.
 */
export async function requireHomeReach(): Promise<{
    user: SessionUser;
    install: HomeInstall;
    reach: PlacesReach;
    canControl: boolean;
    canManage: boolean;
    /** What a visitor may do with each device they were lent, for the screen to
     *  draw those buttons and no others. Empty for a resident. */
    lent: Record<string, readonly string[]>;
}> {
    const user = await requireUser();
    const reach = await placesReach(user);
    if (reachesNothing(reach)) {
        redirect(`${await homePathForUser(user)}?denied=1`);
    }
    const install = await homeInstall();
    if (!install) redirect(user.isAdmin ? "/admin/apps?app=home" : await homePathForUser(user));
    // A visitor holds neither, whatever they were lent: those two are what the
    // house's own people hold, and a lent door is not a standing over the house.
    const held = await openHeld(user.id, install.id);
    const [canControl, canManage] = reach.everything
        ? await Promise.all([
              sessionCanAny(user, "home.control").then((may) => may && (held?.has("control") ?? true)),
              sessionCanAny(user, "home.manage").then((may) => may && (held?.has("edit") ?? true))
          ])
        : [false, false];
    return {
        user,
        install,
        reach,
        canControl,
        canManage,
        lent: Object.fromEntries(reach.deviceActions)
    };
}
