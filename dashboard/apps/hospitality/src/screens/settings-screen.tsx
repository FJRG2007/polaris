"use client";

/**
 * The rail's Settings: the chosen venue's settings as pages, listed in
 * Polaris' rail while one is open (its name and ticket footer, this device, taxes, service,
 * payments, invoicing, staff, printers and links), the same ones the menu's
 * "..." opens as a dialog. A manager's only: the page
 * answers a waiter with a 404, as saving them does (`hospitality.manage`).
 */

import type { MenuView } from "../lib/catalog";
import { LoadFailed, SetupStart } from "./states";
import { useHospitalityLive } from "./live-client";
import { readMenuAction } from "../actions/catalog";
import { VenueSettingsPage } from "./venue-settings";
import { useCallback, useEffect, useState } from "react";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { usePathname } from "next/navigation";
import { settingsPageAt } from "../model/settings-sections";
import { SettingsSkeleton } from "./settings-skeleton";

export function SettingsScreen() {
    const t = useHospitalityT();
    // The venue is picked in Polaris' rail (BUG-0194); a new pick draws this screen afresh.
    const [venueId] = useState<string | null>(() => chosenVenue());
    // Which page: `/hospitality/settings/<page>`, the first one at `/hospitality/settings`.
    const page = settingsPageAt(usePathname()) ?? undefined;
    const [menu, setMenu] = useState<MenuView | null>(() => readCache<MenuView>("menu"));
    const [failed, setFailed] = useState<string | null>(null);

    const load = useCallback(() => {
        unwrap(() => readMenuAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => {
                setMenu(answer.menu);
                setFailed(null);
                writeCache("menu", answer.menu);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [venueId, t]);
    useEffect(load, [load]);
    useHospitalityLive(menu?.venueId ?? null, load);

    const venue = menu?.venues.find((v) => v.id === menu.venueId) ?? null;

    if (failed && !menu) return <LoadFailed message={failed} onRetry={load} />;
    if (menu === null) return <SettingsSkeleton page={page} />;
    if (menu.venues.length === 0 || !venue) return <SetupStart onReady={load} />;
    return (
        <>
            {/* Keyed by venue: another venue starts from its own values, not from what was typed for this one. */}
            <VenueSettingsPage key={venue.id} venue={venue} assignOrg={menu.assignOrg} onSaved={load} page={page} />
        </>
    );
}
