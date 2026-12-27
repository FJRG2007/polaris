/**
 * Which place the person looking at Polaris is currently in.
 *
 * Every screen in this app is about one place: the wall, what happened, what was
 * kept, the alerts. So the choice is made once, in the header, and read
 * everywhere - the same shape as the workspace shelf switch, and for the same
 * reason it is a cookie: it has to survive a reload and a new tab, and it has to
 * be readable by a server component before anything paints. A place fetched
 * after the fact is a screenful of the wrong building.
 *
 * An unknown or deleted id silently falls back to the first place rather than
 * erroring. The cookie is whatever the browser presents, and "the first one" is
 * an answer that is always true.
 *
 * Server-only.
 */

import { cache } from "react";
import { cookies } from "next/headers";
import { HomeError } from "./home-error";
import { LIMIT_REFUSAL, listed, placesLimit } from "./limit";
import { openPlaceShelf } from "./shelf";
import { host } from "@polaris/app-host";
import { listPlaces, type PlaceView } from "./places";

/** The cookie the switch writes. Not http-only: the switcher reads it to draw
 *  itself, and it names an id that is checked server-side on every read. */
export const PLACE_COOKIE = "polaris.place";

/** A year. Which building somebody watches is a standing preference, not a
 *  detail of one session. */
export const PLACE_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

export interface PlaceContext {
    readonly current: PlaceView;
    readonly places: readonly PlaceView[];
}

/**
 * The chosen place and everything to choose from, resolved once per render.
 *
 * `cache` because several things on one screen ask - the header draws the
 * switcher, the page reads the id, the rail counts what is in it - and they must
 * agree as well as not repeat the query.
 *
 * Somebody who lives here sees the places of the workspace they have open; an
 * organization they are no longer a member of is refused rather than shown as
 * their personal one. A visitor is not cut by workspace: what they were lent is
 * what they reach, wherever it is, and the caller narrows the list to that.
 */
export const currentPlace = cache(async (installedAppId: string): Promise<PlaceContext> => {
    const user = await host.session.requireUser();
    const shelf = (await host.session.sessionCan(user, "home.read")) ? await openPlaceShelf(user) : undefined;
    if (shelf && !shelf.member) throw new HomeError("You do not have access to that");
    const only = listed(await placesLimit(user.id), "view");
    const places = await listPlaces(installedAppId, shelf, only);
    if (places.length === 0) throw new HomeError(LIMIT_REFUSAL);
    const chosen = (await cookies()).get(PLACE_COOKIE)?.value ?? "";
    // Never empty here: listPlaces creates the first one, and a limit that leaves none was refused.
    const current = places.find((place) => place.id === chosen) ?? places[0]!;
    return { current, places };
});
