/**
 * What a hospitality screen's work area shows from the first byte of the page
 * until the screen itself is running (BUG-0203).
 *
 * A screen is a browser module the dashboard loads after the page is up, and
 * until it is there the work area had nothing in it: the title row, then a blank
 * box. This is drawn by the server in the same place, shaped like the screen's
 * own loading state, so the hand-over is one sketch replaced by the next.
 *
 * It goes after the screen in the work area and shows only while it is the
 * area's one child (`only:`): the moment the screen draws anything - its
 * cached copy, its own skeleton, an error - this hides, with no script of its
 * own. Hidden by default, so a dashboard whose stylesheet predates the rule
 * shows the blank box it always did rather than a sketch that never leaves.
 */

import type { HospitalityScreenId } from "./sections";
import { settingsPage, type SettingsPage } from "../model/settings-sections";
import { SettingsSkeleton } from "./settings-skeleton";
import { BarsSkeleton, BillSkeleton, BoardSkeleton, LinesSkeleton, ListSkeleton, NumberTilesSkeleton, ProductCardsSkeleton, TableSkeleton, TicketsSkeleton } from "./skeleton-shapes";
import { Skeleton } from "@polaris/ui";

/** What each screen sketches while it waits, from the same shapes its own loading state draws. */
function shapeOf(tab: HospitalityScreenId, settings: SettingsPage | undefined) {
    switch (tab) {
        case "":
        case "menu":
            return (
                <div className="flex min-w-0 flex-col gap-4 p-4 sm:p-6">
                    <Skeleton className="h-9 w-full sm:max-w-md" />
                    <ProductCardsSkeleton />
                </div>
            );
        case "kitchen":
        case "pass":
            return <TicketsSkeleton className="p-4 sm:p-6" />;
        case "calling":
            return (
                <div className="grid gap-4 p-4 sm:p-6 md:grid-cols-2">
                    {[0, 1].map((i) => (
                        <div key={i} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-4 sm:p-6">
                            <Skeleton className="h-7 w-40" />
                            <NumberTilesSkeleton />
                        </div>
                    ))}
                </div>
            );
        case "delivery":
            return (
                <div className="p-3 sm:p-4">
                    <BoardSkeleton columns={4} />
                </div>
            );
        case "display":
            return (
                <div className="flex p-4">
                    <BillSkeleton className="mx-auto" />
                </div>
            );
        case "reports":
            return (
                <div className="flex min-w-0 flex-col gap-4 p-4">
                    <Skeleton className="h-9 w-full max-w-md" />
                    <LinesSkeleton count={6} />
                    <BarsSkeleton />
                </div>
            );
        case "reservations":
        case "stock":
        case "customers":
            return (
                <div className="flex min-w-0 flex-col gap-3 p-4">
                    <Skeleton className="h-9 w-full max-w-md" />
                    <ListSkeleton count={5} framed />
                </div>
            );
        case "settings":
            return <SettingsSkeleton page={settings} />;
        case "devices":
        case "clock":
            return (
                <div className="p-4">
                    <TableSkeleton rows={4} columns={4} />
                </div>
            );
        default:
            return (
                <div className="p-4">
                    <ListSkeleton count={5} framed />
                </div>
            );
    }
}

/** `settings` is the settings page segment of the address, when the tab is Settings. */
export function ScreenSkeleton(props: { tab: HospitalityScreenId; settings?: string }) {
    return (
        <div data-hospitality-screen-skeleton aria-busy="true" className="hidden min-w-0 only:block">
            {shapeOf(props.tab, settingsPage(props.settings) ?? undefined)}
        </div>
    );
}
