"use client";

/**
 * The rail's Settings: the chosen venue's settings as a page (its name and
 * ticket footer, taxes, payments, invoicing, staff, printers and links), the
 * same ones the menu's "..." opens as a dialog. A manager's only: the page
 * answers a waiter with a 404, as saving them does (`hospitality.manage`).
 */

import { Select, Skeleton } from "@polaris/ui";
import type { MenuView } from "../lib/catalog";
import { LoadFailed, SetupStart } from "./states";
import { useHospitalityLive } from "./live-client";
import { readMenuAction } from "../actions/catalog";
import { VenueSettingsPage } from "./venue-settings";
import { useCallback, useEffect, useState } from "react";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";

export function SettingsScreen() {
    const t = useHospitalityT();
    const [venueId, setVenueId] = useState<string | null>(() => readCache<string>("venue"));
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
    if (menu === null) {
        return (
            <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-4 py-6 sm:px-6" aria-busy>
                {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
            </div>
        );
    }
    if (menu.venues.length === 0 || !venue) return <SetupStart onReady={load} />;
    return (
        <>
            {menu.venues.length > 1 ? (
                <div className="mx-auto w-full min-w-0 max-w-2xl px-4 pt-6 sm:px-6">
                    <Select
                        aria-label={t("venue.pick")}
                        value={venue.id}
                        onValueChange={(id) => {
                            setVenueId(id);
                            writeCache("venue", id);
                        }}
                        options={menu.venues.map((v) => ({ value: v.id, label: v.name }))}
                    />
                </div>
            ) : null}
            {/* Keyed by venue: another venue starts from its own values, not from what was typed for this one. */}
            <VenueSettingsPage key={venue.id} venue={venue} onSaved={load} />
        </>
    );
}
