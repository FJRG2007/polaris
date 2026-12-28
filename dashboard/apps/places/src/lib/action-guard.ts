/**
 * How a Places action turns what went wrong into what the screen is told.
 *
 * Only a `HomeError` is shown, because only a `HomeError` was written to be
 * read. Everything else that lands here is a fault, and a fault's own words are
 * about columns, drivers and connection strings - a camera that would not save
 * once told whoever was adding it about a uuid column, which is a sentence that
 * helps nobody and describes the schema to anyone passing.
 *
 * The real one is not swallowed: it goes to the log, whole, where the operator
 * can find it and the person adding a camera does not have to read it.
 *
 * Its own module rather than a function in an actions file, because every
 * export of a `"use server"` module is an action anybody can call.
 *
 * Server-only.
 */

import { placesT } from "./i18n";
import { HomeError } from "./home-error";
import { currentPlace } from "./current-place";
import { mayAt, placesLimit, type PlaceFeature, type PlaceThing } from "./limit";
import { placesRefusalText } from "./refusal-text";

export async function guard<T>(run: () => Promise<T>): Promise<{ value?: T; error?: string }> {
    try {
        return { value: await run() };
    } catch (caught) {
        const t = await placesT();
        if (caught instanceof HomeError) return { error: placesRefusalText(t, caught.message) };
        console.error("places: an action failed", caught);
        return { error: t("refusals.failed") };
    }
}

/** What an action answers when the account's limit does not allow it, or null
 *  when it does. */
export async function overLimit(
    userId: string,
    feature: PlaceFeature,
    thing: PlaceThing
): Promise<string | null> {
    return (await mayAt(userId, feature, thing)) ? null : (await placesT())("refusals.limited");
}

/** The same for what belongs to the whole house, which no limit reaches. */
export async function overHouse(userId: string): Promise<string | null> {
    return (await placesLimit(userId)) ? (await placesT())("refusals.limited") : null;
}

/** The place open on screen, or null when the limit leaves none. */
export async function openPlaceId(installedAppId: string): Promise<string | null> {
    return currentPlace(installedAppId).then(
        ({ current }) => current.id,
        () => null
    );
}
