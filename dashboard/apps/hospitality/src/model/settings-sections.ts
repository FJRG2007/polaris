/**
 * The pages of a venue's settings, one address each under
 * `/hospitality/settings/<page>`; `/hospitality/settings` is the first. The
 * venue-settings dialog (the menu's "...") draws them in this order, all but
 * Stations, which saves on its own and opens dialogs of its own.
 */

export const SETTINGS_PAGES = [
    "venue",
    "device",
    "taxes",
    "service",
    "rooms",
    "stations",
    "extras",
    "payments",
    "invoicing",
    "staff",
    "printers",
    "guests",
    "gifts",
    "import"
] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

/** The page at `segment` (the part after `/hospitality/settings/`), the first one when there is none, null when it is no page. */
export function settingsPage(segment: string | undefined): SettingsPage | null {
    if (segment === undefined || segment === "") return SETTINGS_PAGES[0];
    return (SETTINGS_PAGES as readonly string[]).includes(segment)
        ? (segment as SettingsPage)
        : null;
}

/** The page a dashboard address shows, read from the path (null on any other screen). */
export function settingsPageAt(pathname: string | null | undefined): SettingsPage | null {
    const match = /^\/hospitality\/settings(?:\/([^/?#]*))?\/?$/.exec(pathname ?? "");
    return match ? settingsPage(match[1]) : null;
}

/** The address of a settings page. */
export function settingsHref(page: SettingsPage): string {
    return page === SETTINGS_PAGES[0] ? "/hospitality/settings" : `/hospitality/settings/${page}`;
}
