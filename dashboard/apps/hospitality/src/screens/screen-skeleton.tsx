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

import { Skeleton } from "@polaris/ui";
import type { HospitalityScreenId } from "./sections";

const CARDS = [0, 1, 2, 3, 4, 5, 6, 7];

/** The grid each screen sketches while it waits, as its own loading state draws it. */
function shapeOf(tab: HospitalityScreenId) {
    switch (tab) {
        case "":
        case "menu":
            return (
                <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
                    {CARDS.map((i) => <Skeleton key={i} className="h-24" />)}
                </div>
            );
        case "kitchen":
        case "pass":
            return (
                <div className="grid gap-4 p-4 sm:grid-cols-2 sm:p-6 lg:grid-cols-3 xl:grid-cols-4">
                    {[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}
                </div>
            );
        case "calling":
            return (
                <div className="grid gap-4 p-4 md:grid-cols-2">
                    <Skeleton className="h-32" />
                    <Skeleton className="h-32" />
                </div>
            );
        case "delivery":
            return (
                <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-4">
                    {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-48" />)}
                </div>
            );
        case "display":
            return (
                <div className="p-4">
                    <Skeleton className="mx-auto h-40 w-full max-w-xl" />
                </div>
            );
        case "reports":
            return (
                <div className="flex flex-col gap-4 p-4">
                    <Skeleton className="h-9 w-full max-w-md" />
                    <Skeleton className="h-28" />
                    <Skeleton className="h-40" />
                </div>
            );
        case "reservations":
        case "stock":
            return (
                <div className="flex flex-col gap-3 p-4">
                    <Skeleton className="h-9 w-full max-w-md" />
                    {[0, 1, 2].map((i) => <Skeleton key={i} className="h-16" />)}
                </div>
            );
        case "settings":
            return (
                <div className="mx-auto flex w-full max-w-2xl flex-col gap-3 px-4 py-6 sm:px-6">
                    {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
                </div>
            );
        case "devices":
            return (
                <div className="flex flex-col gap-2 p-4">
                    {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10" />)}
                </div>
            );
        case "clock":
            return <Skeleton className="m-4 h-40" />;
        default:
            return <Skeleton className="m-4 h-48" />;
    }
}

export function ScreenSkeleton(props: { tab: HospitalityScreenId }) {
    return (
        <div data-hospitality-screen-skeleton aria-busy="true" className="hidden min-w-0 only:block">
            {shapeOf(props.tab)}
        </div>
    );
}
