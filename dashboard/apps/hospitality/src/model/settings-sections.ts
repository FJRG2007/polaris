/**
 * The pages of a venue's settings, one address each under
 * `/hospitality/settings/<page>`; `/hospitality/settings` is the first. The
 * venue-settings dialog (the menu's "...") draws them in this order, all but
 * Stations, which saves on its own and opens dialogs of its own. The rail draws
 * them under the headings of `SETTINGS_GROUPS`, so the order keeps each group's
 * pages together.
 */

export const SETTINGS_PAGES = [
    "venue",
    "taxes",
    "invoicing",
    "staff",
    "service",
    "rooms",
    "stations",
    "extras",
    "payments",
    "guests",
    "gifts",
    "device",
    "printers",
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

/**
 * The headings the settings rail is read under, each with its pages in order.
 * The name is the rail's group label (translated through the dashboard's nav
 * catalog) and the `group` every settings section of the manifest carries.
 */
export const SETTINGS_GROUPS: readonly { readonly name: string; readonly pages: readonly SettingsPage[] }[] = [
    { name: "Venue", pages: ["venue", "taxes", "invoicing"] },
    { name: "Team", pages: ["staff"] },
    { name: "Floor", pages: ["service", "rooms", "stations"] },
    { name: "Sales", pages: ["extras", "payments", "guests", "gifts"] },
    { name: "Devices", pages: ["device", "printers"] },
    { name: "Data", pages: ["import"] }
];

/** The heading a settings page is listed under. */
export function settingsGroup(page: SettingsPage): string {
    const group = SETTINGS_GROUPS.find((entry) => entry.pages.includes(page));
    if (!group) throw new Error(`settings page ${page} is in no group`);
    return group.name;
}
