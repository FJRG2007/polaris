/**
 * The screenshots an app's Marketplace page shows.
 *
 * Only Polaris's own apps have them, and only the ones the README's demo media
 * already captured: each shot is the same file as `docs/assets/media`, copied
 * under `public/marketplace` because the dashboard image is built from
 * `dashboard/` and cannot reach the repository's docs. An app with no entry
 * here shows no screenshots - none is ever drawn or mocked up for it.
 */

import { BUNDLED_APPS } from "@/lib/apps/bundled-apps";

/** Which captures belong to which catalog app, in the order they are shown. */
const CORE_SHOTS: Readonly<Record<string, readonly string[]>> = {
    tools: ["tools"],
    "mail-server": ["mail-server"],
    "dns-blocker": ["network-filter"]
};

/** The same for every app: an app under `dashboard/apps/` lists its captures in its manifest (`store.screenshots`). */
const SHOTS: Readonly<Record<string, readonly string[]>> = {
    ...CORE_SHOTS,
    ...Object.fromEntries(BUNDLED_APPS.flatMap((app) => (app.store?.screenshots ? [[app.id, app.store.screenshots]] : [])))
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
 * Every capture that pictures each built-in app, by its switcher id, in the
 * order its page shows them - the README's own first, then the rest the capture
 * script takes (`scripts/readme-media/scenes`). The public site's page for the
 * app reads this; an app with no entry has no capture yet and its page shows none.
 */
const BUILT_IN_SCENES: Readonly<Record<string, readonly string[]>> = {
    drive: ["drive", "drive-links"],
    vault: ["vault", "vault-sends"],
    apps: ["deploy-project", "deploy", "deploy-logs"],
    tasks: ["tasks", "task-panel"],
    chat: [
        "chat",
        "in-call",
        "call-direct",
        "call-group",
        "soundboard",
        "chat-thread",
        "chat-media",
        "chat-poll",
        "chat-direct",
        "call",
        "call-meeting",
        "chat-channel-settings",
        "chat-rules",
        "chat-privacy"
    ],
    mail: ["mail", "mail-thread"],
    notes: ["notes"],
    polar: ["polar"],
    automations: ["automations"],
    office: ["office", "office-doc"],
    servers: ["cloud-servers", "security-scans"],
    network: ["network"],
    code: ["code"],
    databases: ["databases"],
    backups: ["backups"],
    watch: ["watch"],
    router: ["router"]
};

/** The capture scenes of built-in app `appId`; empty for one nobody has captured. */
export function builtInScenes(appId: string): readonly string[] {
    return BUILT_IN_SCENES[appId] ?? [];
}

/**
 * The card preview of built-in app `appId`: its first scene, copied to
 * `public/marketplace` like a catalog app's captures. The rest of its scenes
 * stay in `docs/`, read only by the public site.
 */
export function builtInPreview(appId: string, locale: string): AppScreenshot | null {
    return builtInScreenshots(appId, locale)[0] ?? null;
}

/** Every capture of built-in app `appId`, for its own page. */
export function builtInScreenshots(appId: string, locale: string): AppScreenshot[] {
    return builtInScenes(appId).map((slug) => shotFiles(slug, locale));
}
