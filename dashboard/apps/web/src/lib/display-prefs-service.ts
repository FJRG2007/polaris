/**
 * Where display preferences are stored and how a request resolves them.
 *
 * The platform default is one Setting row an operator owns; a user's own choices
 * are a JSON blob on their row. Reads are memoized per request (React cache), so
 * a page that formats in a dozen places still costs one query - the layout
 * resolves them once and hands the result to the client provider.
 */

import { cache } from "react";
import { headers } from "next/headers";
import { prisma } from "@polaris/db";
import {
    AUTOMATIC_TIME_ZONE,
    DISPLAY_DEFAULTS,
    effectiveRegion,
    effectiveTimeZone,
    parseAcceptLanguage,
    isTextSize,
    isThemeId,
    isTimeZone,
    parseDisplayPreferences,
    resolveDisplayPreferences,
    stringifyDisplayPreferences,
    createDisplayFormat,
    type DisplayFormat,
    type DisplayPreferences,
    type Locale,
    type ThemeId,
    type UserDisplayPreferences
} from "@polaris/core";
import { getSetting, setSetting } from "./setting-store";
import { resolveSession } from "./session";
import { getLocale } from "./i18n/request";
import { forgetDeploymentLocale, getUserLocale, PLATFORM_DISPLAY_KEY } from "./i18n/locale-service";

/** The Setting key holding the deployment-wide defaults. */
const PLATFORM_KEY = PLATFORM_DISPLAY_KEY;

/** Whether an account may choose its own theme. Its own key rather than a field
 *  in the defaults blob: it is a policy about who decides, not a format. */
const THEME_POLICY_KEY = "display.userThemes";

/** The operator's defaults for the whole deployment. */
export const getPlatformDisplayPreferences = cache(async (): Promise<UserDisplayPreferences> => {
    return parseDisplayPreferences(await getSetting(PLATFORM_KEY));
});

/** What one account holds: the choices it made, and what its browser reported. */
interface AccountDisplay {
    readonly preferences: UserDisplayPreferences;
    /** The zone this account's browser last said it was in, or null before one
     *  ever has. Not a choice - see `effectiveTimeZone`. */
    readonly deviceTimeZone: string | null;
}

const NOTHING_HELD: AccountDisplay = { preferences: {}, deviceTimeZone: null };

/** Both halves in one read, memoized per request: everything below wants the
 *  reported zone the moment it wants the choices. */
const readAccountDisplay = cache(async (userId: string): Promise<AccountDisplay> => {
    const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { displayPrefs: true, deviceTimeZone: true }
    });
    return {
        preferences: parseDisplayPreferences(row?.displayPrefs),
        deviceTimeZone: row?.deviceTimeZone ?? null
    };
});

/** One user's own choices, which may be partial or empty. */
export async function getUserDisplayPreferences(userId: string): Promise<UserDisplayPreferences> {
    return (await readAccountDisplay(userId)).preferences;
}

/** The zone this account's browser reported, for the screens that have to say
 *  which of the two is deciding. */
export async function getReportedTimeZone(userId: string): Promise<string | null> {
    return (await readAccountDisplay(userId)).deviceTimeZone;
}

/**
 * The languages the browser making this request lists, most wanted first - the
 * list it exposes as `navigator.languages`, sent as `Accept-Language`.
 *
 * Only for the person making the request: resolving somebody else's formats (a
 * notification sent while another account's request is being served) must not
 * borrow this browser's. Empty outside a request - a background job has no
 * browser - and on any failure, since a region is not worth failing a page over.
 */
const requestBrowserLanguages = cache(async (userId: string | null): Promise<string[]> => {
    try {
        if (userId && (await resolveSession())?.id !== userId) return [];
        return parseAcceptLanguage((await headers()).get("accept-language")).map((range) => range.tag);
    } catch {
        return [];
    }
});

/**
 * The effective set for a user: built-in defaults, then what their language
 * implies, then platform, then their own.
 *
 * `locale` is the language the result is for - the reader's, when the caller is
 * drawing a page (an administrator viewing as somebody still reads in their own
 * language). Left out, it is the account's own.
 *
 * With one substitution the layering cannot express: a zone left on "automatic"
 * is resolved to what this account's browser reported. Automatic means the
 * device's, and every one of these callers is on the server, where there is no
 * device - so without it a date rendered into a page and a status schedule
 * deciding whether somebody is hidden both quietly used the deployment's clock.
 *
 * A region left on "automatic" is resolved here too, so the page is rendered
 * with the same "12,50 €" the browser would work out and hydration has nothing
 * to correct: the browser's language list when this is its own request, then
 * the zone (the chosen one, or the one its browser reported), then the language.
 */
export async function resolveDisplayPreferencesFor(
    userId: string | null,
    locale?: Locale
): Promise<DisplayPreferences> {
    const [platform, account, language, browserLanguages] = await Promise.all([
        getPlatformDisplayPreferences(),
        userId ? readAccountDisplay(userId) : Promise.resolve(NOTHING_HELD),
        locale ?? (userId ? getUserLocale(userId) : undefined),
        requestBrowserLanguages(userId)
    ]);
    const resolved = resolveDisplayPreferences(platform, account.preferences, language);
    const timeZone = effectiveTimeZone(resolved.timeZone, account.deviceTimeZone);
    return {
        ...resolved,
        timeZone,
        region: effectiveRegion(resolved.region, {
            languages: browserLanguages,
            timeZone: timeZone === AUTOMATIC_TIME_ZONE ? null : timeZone,
            language: resolved.language
        })
    };
}

/**
 * Write down the zone a browser says it is in.
 *
 * Reported rather than asked for: the alternative is a screen telling somebody
 * to go and pick a timezone before their own schedule works, which is a setup
 * step for something the browser already knows. Refused unless it is a zone this
 * runtime recognizes, because it arrives from one.
 *
 * Returns whether anything changed, so the caller can leave the page alone when
 * nothing did - which is every load after the first.
 */
export async function recordDeviceTimeZone(userId: string, zone: string): Promise<boolean> {
    const wanted = zone.trim();
    if (wanted === AUTOMATIC_TIME_ZONE || !isTimeZone(wanted)) return false;
    // Read, compare, write. The obvious version of this - one update with "where
    // the column is not already this" - writes nothing at all on the row that
    // matters: the column is null until a browser has ever said, and in SQL a
    // null is not "not equal to Madrid", it is unknown, so the account this
    // exists for was the one account it skipped.
    const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { deviceTimeZone: true }
    });
    if (!row || row.deviceTimeZone === wanted) return false;
    await prisma.user.update({ where: { id: userId }, data: { deviceTimeZone: wanted } });
    return true;
}

/**
 * Formatters for whoever is asking, for server components. Unauthenticated
 * surfaces (a shared link, a drop point) resolve to the platform defaults, which
 * is the closest thing to a house style a visitor can be shown.
 */
export async function getDisplayFormat(): Promise<DisplayFormat> {
    const [session, locale] = await Promise.all([resolveSession(), getLocale()]);
    return createDisplayFormat(await resolveDisplayPreferencesFor(session?.id ?? null, locale));
}

export async function saveUserDisplayPreferences(
    userId: string,
    preferences: UserDisplayPreferences
): Promise<void> {
    await prisma.user.update({
        where: { id: userId },
        data: { displayPrefs: stringifyDisplayPreferences(preferences) }
    });
}

/**
 * Change one field and leave the rest of an account's choices alone.
 *
 * The formats form replaces the whole blob, which is right for it: a field left
 * on "Platform default" has to be able to go back to being absent, and a merge
 * cannot express that. A second form on the same page cannot work that way
 * though - it would write back whatever the page loaded and quietly undo
 * anything the other one had saved since - so the fields it owns are read and
 * written here instead.
 */
export async function patchUserDisplayPreferences(
    userId: string,
    change: UserDisplayPreferences
): Promise<void> {
    const current = await getUserDisplayPreferences(userId);
    await saveUserDisplayPreferences(userId, { ...current, ...change });
}

export async function savePlatformDisplayPreferences(
    preferences: DisplayPreferences
): Promise<void> {
    await setSetting(PLATFORM_KEY, stringifyDisplayPreferences(preferences));
    // The default language is among them, and it is kept in memory elsewhere.
    forgetDeploymentLocale();
}

/**
 * Whether accounts may pick their own theme.
 *
 * On unless an operator has said otherwise, because which theme somebody reads
 * a screen in for eight hours is theirs to decide - an instance that wants one
 * look everywhere turns it off, and every account then follows the default.
 */
export const usersMayChooseTheme = cache(async (): Promise<boolean> => {
    return (await getSetting(THEME_POLICY_KEY)) !== "off";
});

export async function setUsersMayChooseTheme(allowed: boolean): Promise<void> {
    await setSetting(THEME_POLICY_KEY, allowed ? "on" : "off");
}

/**
 * The theme a request is drawn in.
 *
 * The platform's choice, then the account's own on top of it - unless the
 * operator has taken that away, in which case the account's stored choice is
 * ignored rather than deleted: turning the setting back on gives everybody their
 * theme back instead of resetting the instance.
 *
 * Never throws. It is read by the root layout, which renders before anything
 * else and also renders when there is no database to ask - a build prerendering
 * a page, an instance that has not been migrated yet - and a theme is not worth
 * failing a page over.
 */
/**
 * The root size to serve the document at.
 *
 * Resolved here, on the server, for the same reason the theme is: the first
 * paint is then already the right size, with no script to run and nothing to
 * correct afterwards. A deployment with no database answers with the default
 * rather than failing a page render.
 */
export async function resolveTextSize(userId: string | null): Promise<number> {
    try {
        const [platform, mine] = await Promise.all([
            getPlatformDisplayPreferences(),
            userId ? getUserDisplayPreferences(userId) : ({} as UserDisplayPreferences)
        ]);
        const chosen = mine.textSize ?? platform.textSize;
        return isTextSize(chosen) ? chosen : DISPLAY_DEFAULTS.textSize;
    } catch {
        return DISPLAY_DEFAULTS.textSize;
    }
}

export async function resolveTheme(userId: string | null): Promise<ThemeId> {
    try {
        const [platform, allowed] = await Promise.all([
            getPlatformDisplayPreferences(),
            usersMayChooseTheme()
        ]);
        const mine = allowed && userId ? await getUserDisplayPreferences(userId) : {};
        const chosen = mine.theme ?? platform.theme;
        return isThemeId(chosen) ? chosen : "dark";
    } catch {
        return "dark";
    }
}
