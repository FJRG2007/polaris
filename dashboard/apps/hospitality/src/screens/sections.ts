/**
 * The screens of the dashboard's hospitality page, one route each under
 * `/hospitality`. Polaris' own rail and phone drawer list them (the
 * `hospitality` entry of `APP_SECTIONS` in the dashboard's `lib/apps.ts`, with
 * its icons and its labels in every language); this is the route table the page
 * serves, and a test holds the two together. A linked device draws its own
 * switch from its role instead (`model/device-roles`).
 */

import { settingsPage } from "../model/settings-sections";

export type HospitalityScreenId =
    | ""
    | "kitchen"
    | "pass"
    | "calling"
    | "delivery"
    | "reservations"
    | "display"
    | "till"
    | "reports"
    | "clock"
    | "stock"
    | "customers"
    | "menu"
    | "devices"
    | "settings";

/** A screen's name in the messages: service is the one whose path is empty. */
export type HospitalityScreenName = Exclude<HospitalityScreenId, ""> | "service";

export type HospitalityScreenRoute = {
    /** The path segment under `/hospitality`; empty for service. */
    readonly path: HospitalityScreenId;
    readonly key: `tabs.${HospitalityScreenName}`;
    /** Only a manager (`hospitality.manage`) is offered it at all. */
    readonly manager: boolean;
};

export const HOSPITALITY_SCREENS: readonly HospitalityScreenRoute[] = [
    { path: "", key: "tabs.service", manager: false },
    { path: "calling", key: "tabs.calling", manager: false },
    // Its own daily screen: the dispatcher works the board all service long (docs/app-boundaries.md).
    { path: "delivery", key: "tabs.delivery", manager: false },
    { path: "reservations", key: "tabs.reservations", manager: false },
    { path: "display", key: "tabs.display", manager: false },
    { path: "kitchen", key: "tabs.kitchen", manager: false },
    { path: "pass", key: "tabs.pass", manager: false },
    { path: "till", key: "tabs.till", manager: true },
    { path: "reports", key: "tabs.reports", manager: true },
    { path: "customers", key: "tabs.customers", manager: true },
    { path: "menu", key: "tabs.menu", manager: false },
    { path: "stock", key: "tabs.stock", manager: true },
    { path: "clock", key: "tabs.clock", manager: false },
    { path: "devices", key: "tabs.devices", manager: true },
    // The venue's name, taxes, tickets and payments: the owner looks for them in the rail, not under the menu's "...".
    { path: "settings", key: "tabs.settings", manager: true }
];

/**
 * The screen at `path` (the segments after `/hospitality`), or null when there
 * is none. Settings has a page per part (`/hospitality/settings/taxes`).
 */
export function hospitalityScreen(path: readonly string[]): HospitalityScreenRoute | null {
    if (path.length === 2 && path[0] === "settings" && settingsPage(path[1]) !== null && path[1] !== "") return HOSPITALITY_SCREENS.find((x) => x.path === "settings") ?? null;
    if (path.length > 1) return null;
    const tab = path[0] ?? "";
    return HOSPITALITY_SCREENS.find((x) => x.path === tab) ?? null;
}

/** The dashboard address of a screen. */
export function hospitalityHref(screen: HospitalityScreenRoute): string {
    return screen.path ? `/hospitality/${screen.path}` : "/hospitality";
}
