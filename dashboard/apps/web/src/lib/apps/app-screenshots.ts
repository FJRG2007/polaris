/**
 * The screenshots an app's Marketplace page shows.
 *
 * Only Polaris's own apps have them, and only the screens the README's demo
 * media captures: each shot is the same file as `docs/assets/media`, copied
 * under `public/marketplace` because the dashboard image is built from
 * `dashboard/` and cannot reach the repository's docs. An app with none shows
 * no screenshots - none is ever drawn or mocked up for it.
 *
 * Which captures belong to which app is not listed here: every capture scene
 * names its app, and the capture writes the copies and the index below from
 * that (`scripts/readme-media/marketplace-shots.mjs`).
 */

import CAPTURED from "./app-screenshots.generated.json";
import { BUNDLED_APPS } from "@/lib/apps/bundled-apps";

/**
 * Each app's captures, in the order they are shown, by its catalog id or its
 * switcher id. An app under `dashboard/apps/` may still list its own in its
 * manifest (`store.screenshots`); the scenes that name it replace that list.
 */
const SHOTS: Readonly<Record<string, readonly string[]>> = {
    ...Object.fromEntries(BUNDLED_APPS.flatMap((app) => (app.store?.screenshots ? [[app.id, app.store.screenshots]] : []))),
    ...(CAPTURED as Record<string, readonly string[]>)
};

export interface AppScreenshot {
    /** Per theme, the desktop and the phone capture. */
    readonly dark: { readonly desktop: string; readonly mobile: string };
    readonly light: { readonly desktop: string; readonly mobile: string };
}

/** The language a capture was taken in: Spanish for a Spanish reader, English otherwise. */
export function screenshotLanguage(locale: string): "en" | "es" {
    return locale.toLowerCase().startsWith("es") ? "es" : "en";
}

/** One capture slug as the files `public/marketplace` ships for it, in the reader's language. */
function shotFiles(slug: string, locale: string): AppScreenshot {
    const language = screenshotLanguage(locale);
    const file = (theme: string, form: string) =>
        `/marketplace/${slug}-${theme}-${language}-${form}.webp`;
    return {
        dark: { desktop: file("dark", "desktop"), mobile: file("dark", "mobile") },
        light: { desktop: file("light", "desktop"), mobile: file("light", "mobile") }
    };
}

export function appScreenshots(catalogId: string, locale: string): AppScreenshot[] {
    return (SHOTS[catalogId] ?? []).map((slug) => shotFiles(slug, locale));
}

/**
 * The one capture a store card shows: the app's first screenshot, or null for an
 * app that has none, which the card answers with its designed placeholder rather
 * than with a picture of something the app is not.
 */
export function appPreview(catalogId: string, locale: string): AppScreenshot | null {
    return appScreenshots(catalogId, locale)[0] ?? null;
}

/** Whether a real capture of the app exists at all. */
export function hasScreenshots(catalogId: string): boolean {
    return (SHOTS[catalogId]?.length ?? 0) > 0;
}

/**
 * The capture scenes of built-in app `appId`, by its switcher id, in the order
 * its page shows them; empty for one nobody has captured. The public site's
 * page for the app reads this too.
 */
export function builtInScenes(appId: string): readonly string[] {
    return SHOTS[appId] ?? [];
}

/** The card preview of built-in app `appId`: its first scene. */
export function builtInPreview(appId: string, locale: string): AppScreenshot | null {
    return builtInScreenshots(appId, locale)[0] ?? null;
}

/** Every capture of built-in app `appId`, for its own page. */
export function builtInScreenshots(appId: string, locale: string): AppScreenshot[] {
    return builtInScenes(appId).map((slug) => shotFiles(slug, locale));
}
