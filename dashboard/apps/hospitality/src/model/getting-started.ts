/**
 * "Getting started" on the Hospitality home: what a new venue still needs
 * before a service, worked out from what is really there (a product on the
 * menu, a till printer, a staff member, a paired device, taxes, a table).
 * Each step opens the page that sets it up; the list goes once all are done,
 * or when a manager hides it for the venue.
 */

import { settingsHref } from "./settings-sections";

/** What the venue has, as read on the server (each an existence check, never a full count). */
export interface SetupFacts {
    readonly products: boolean;
    readonly printer: boolean;
    readonly staff: boolean;
    readonly device: boolean;
    readonly taxes: boolean;
    readonly tables: boolean;
    /** The legal name, tax id and address a Spanish venue's receipts need; null (or missing on a cached copy): not asked. */
    readonly business?: boolean | null;
}

export const SETUP_STEPS = ["business", "products", "taxes", "tables", "printer", "staff", "device"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** Where a step is set up: a page, or the floor's edit mode on the home itself. */
export type SetupTarget = { readonly href: string } | { readonly editFloor: true };

export interface SetupItem {
    readonly step: SetupStep;
    readonly done: boolean;
    readonly target: SetupTarget;
}

const TARGETS: Record<SetupStep, SetupTarget> = {
    business: { href: settingsHref("invoicing") },
    products: { href: "/hospitality/menu" },
    taxes: { href: settingsHref("taxes") },
    tables: { editFloor: true },
    printer: { href: settingsHref("printers") },
    staff: { href: settingsHref("staff") },
    device: { href: "/hospitality/devices" }
};

/** The steps in the order a venue is usually set up. */
export function setupItems(facts: SetupFacts): SetupItem[] {
    return SETUP_STEPS.flatMap((step) => {
        const done = facts[step];
        return done === null || done === undefined ? [] : [{ step, done, target: TARGETS[step] }];
    });
}

/** True once every step is done: the list is not shown any more. */
export function setupComplete(items: readonly SetupItem[]): boolean {
    return items.every((item) => item.done);
}

/** The browser storage key that hides the list for one venue. */
export function setupDismissKey(venueId: string): string {
    return `polaris.hospitality.gettingStarted.hidden.${venueId}`;
}
