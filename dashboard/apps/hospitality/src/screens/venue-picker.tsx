"use client";

/**
 * Which venue the hospitality screens work on, chosen in the app bar beside the
 * app switcher - the place a Deploy project, a firewall scope and an Analytics
 * site are chosen, and drawn the same way: `PagedPicker` in the bar where it has
 * room, the same control at the top of the page where it does not, never both.
 *
 * The choice is the address's (`?venue=<id>`, `model/venue-choice`) and is kept
 * as this account's pick in this tab and on this browser, so a screen opened
 * from the rail stays on it. What is named is what the server says the screen
 * is on (`venuePickAction`), never the address taken at its word. A linked
 * device is held to its own venue: it is shown that venue's name and nothing to
 * open. "New venue" is a manager's - the picker's shared "New ..." entry, last
 * with its +, as in Deploy's - and opens the dialog over the open screen.
 */

import { Skeleton, dropAsyncOptions } from "@polaris/ui";
import { onVenueSaved } from "./venue-events";
import { useHospitalityT } from "./i18n";
import { hostUi } from "@polaris/app-host/client";
import { Suspense, useEffect, useState } from "react";
import { chosenVenue, memoryKey, rememberVenue, venueHref } from "./venue-choice";
import { venueOptionsAction, venuePickAction } from "../actions/venues";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { NEW_VENUE_PARAM, NEW_VENUE_VALUE, VENUE_PARAM, venueIdOrNull } from "../model/venue-choice";

const { PagedPicker } = hostUi.pagedPicker;
const { HeaderPortal } = hostUi.headerPortal;

/** The fixed entry that opens "New venue"; never a venue id. */
export const NEW_VENUE_OPTION = "new-venue";

/** The venue the open screen is on, as the server answered it. */
export interface VenuePick {
    readonly venue: { readonly id: string; readonly name: string } | null;
    readonly locked: boolean;
}

/**
 * The last answer, kept so the bar names the venue before the server answers
 * again: for this tab, and for this account on this browser, so a new tab opens
 * on the name rather than on a sketch of the control.
 */
const PICK_CACHE = "hospitality:venue-pick";

/** This account's copy on this browser; a linked device has no account key and keeps only the tab's. */
function accountPickKey(): string | null {
    const key = memoryKey();
    return key ? `${key}:pick` : null;
}

function readPick(storage: Storage, key: string | null): VenuePick | null {
    if (!key) return null;
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as VenuePick) : null;
}

function cachedPick(wanted: string | null): VenuePick | null {
    try {
        // Only an answer about the venue asked for now - or a device's, which never changes.
        const fits = (pick: VenuePick | null) => pick !== null && (pick.locked || (wanted !== null && pick.venue?.id === wanted));
        const tab = readPick(window.sessionStorage, PICK_CACHE);
        if (fits(tab)) return tab;
        const browser = readPick(window.localStorage, accountPickKey());
        return fits(browser) ? browser : null;
    } catch {
        return null;
    }
}

function keepPick(pick: VenuePick): void {
    try {
        window.sessionStorage.setItem(PICK_CACHE, JSON.stringify(pick));
        const key = accountPickKey();
        if (key && !pick.locked) window.localStorage.setItem(key, JSON.stringify(pick));
    } catch {
        // Not kept: the next screen asks the server again.
    }
}

/** The picker's page cache: dropped when a venue is renamed, so its list names it the new way. */
const OPTIONS_CACHE = "hospitality-venues";

/** The control's width in the bar and on the page: the standard's, beside Deploy's and the firewall's. */
const CONTROL = "h-8 min-w-0 flex-1 font-medium tb-md:w-60 tb-md:min-w-[15rem] tb-md:flex-none";

export function VenuePicker(props: { manager: boolean }) {
    return (
        <Suspense fallback={null}>
            <Picker {...props} />
        </Suspense>
    );
}

function Picker({ manager }: { manager: boolean }) {
    const t = useHospitalityT();
    const router = useRouter();
    const pathname = usePathname();
    const search = useSearchParams();
    const asked = venueIdOrNull(search.get(VENUE_PARAM));
    const [pick, setPick] = useState<VenuePick | null>(null);

    useEffect(() => {
        const wanted = chosenVenue();
        const cached = cachedPick(wanted);
        if (cached) setPick(cached);
        let live = true;
        venuePickAction({ venueId: wanted })
            .then((answer) => {
                if (!live) return;
                if (!answer.ok) {
                    // Still a picker: the list asks the server on its own.
                    setPick((before) => before ?? { venue: null, locked: false });
                    return;
                }
                const next: VenuePick = { venue: answer.venue, locked: answer.locked };
                setPick(next);
                keepPick(next);
                // An address naming a venue that exists is the latest pick.
                if (!answer.locked && asked && answer.venue?.id === asked) rememberVenue(asked);
            })
            .catch(() => {
                if (live) setPick((before) => before ?? { venue: null, locked: false });
            });
        return () => {
            live = false;
        };
    }, [asked]);

    // A venue renamed in Settings, here or in another tab: the bar names it the new way at once (BUG-0329).
    useEffect(
        () =>
            onVenueSaved((saved) => {
                dropAsyncOptions(OPTIONS_CACHE);
                setPick((before) => {
                    if (!before?.venue || before.venue.id !== saved.id || before.venue.name === saved.name) return before;
                    const next: VenuePick = { ...before, venue: { id: saved.id, name: saved.name } };
                    keepPick(next);
                    return next;
                });
            }),
        []
    );

    function choose(id: string, item: { id: string; name: string } | null) {
        if (id === NEW_VENUE_OPTION) {
            const params = new URLSearchParams(search.toString());
            params.set(NEW_VENUE_PARAM, NEW_VENUE_VALUE);
            router.push(`${pathname}?${params.toString()}`);
            return;
        }
        if (id === pick?.venue?.id) return;
        rememberVenue(id);
        setPick({ venue: { id, name: item?.name ?? "" }, locked: false });
        router.push(venueHref(pathname, search.toString(), id));
    }

    const control =
        pick === null ? (
            // The shape of the control that is coming, rather than a gap the bar closes and reopens.
            <Skeleton className={CONTROL} />
        ) : pick.locked ? (
            <span data-venue-locked="" className="min-w-0 truncate text-sm font-medium" title={pick.venue?.name ?? ""} aria-label={`${t("venue.pick")}: ${pick.venue?.name ?? ""}`}>
                {pick.venue?.name ?? ""}
            </span>
        ) : (
            <PagedPicker<{ id: string; name: string }>
                read={venueOptionsAction}
                scope={{}}
                cache={OPTIONS_CACHE}
                value={pick.venue?.id ?? null}
                selectedLabel={pick.venue?.name}
                create={manager ? { value: NEW_VENUE_OPTION, label: t("venue.new") } : undefined}
                onValueChange={choose}
                aria-label={t("venue.pick")}
                placeholder={t("venue.pick")}
                searchPlaceholder={t("venue.search")}
                emptyText={t("venue.noMatch")}
                className={CONTROL}
            />
        );

    return (
        <>
            {/* In the top bar where there is room beside the app switcher, and at the
                top of the page where there is not - the same control, never both. */}
            <HeaderPortal>
                <span className="hidden text-muted-foreground/40 tb-md:inline">/</span>
                <span className="hidden min-w-0 items-center gap-2 tb-md:flex">{control}</span>
            </HeaderPortal>
            <div data-venue-picker-page="" className="flex min-w-0 shrink-0 items-center gap-2 border-b px-3 py-1.5 md:hidden under-tb-md:flex">
                {control}
            </div>
        </>
    );
}
