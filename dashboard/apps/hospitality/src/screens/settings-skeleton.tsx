/**
 * Each settings page's shape while its values are on their way: the fields,
 * switches and lists that page really has, at their real sizes, inside the
 * same frame the page draws (`SettingsForm`) - so the values land where the
 * sketch already showed them instead of replacing a stack of gray bars.
 *
 * Pure markup with no script, so the server draws it before the screen's
 * module has loaded (`ScreenSkeleton`) and the screen draws the same one while
 * it reads the venue.
 */

import { Skeleton } from "@polaris/ui";
import { SETTINGS_PAGES, type SettingsPage } from "../model/settings-sections";

/** One piece of a page: a labeled input, a labeled text box, a row with a switch, a grid of short fields, a list, a segmented choice with its hint, a QR. */
type Bone =
    | { readonly kind: "field" }
    | { readonly kind: "text" }
    | { readonly kind: "switch" }
    | { readonly kind: "grid"; readonly count: number }
    | { readonly kind: "rows"; readonly count: number }
    | { readonly kind: "legend" }
    | { readonly kind: "segments" }
    | { readonly kind: "qr" };

const field: Bone = { kind: "field" };
const legend: Bone = { kind: "legend" };
const toggle: Bone = { kind: "switch" };
const rows = (count: number): Bone => ({ kind: "rows", count });
const grid = (count: number): Bone => ({ kind: "grid", count });

/** What each page holds, top to bottom (`venue-settings.tsx`). */
const SHAPES: Readonly<Record<SettingsPage, readonly Bone[]>> = {
    venue: [field, { kind: "text" }, grid(2), legend, field],
    device: [{ kind: "segments" }, { kind: "segments" }],
    taxes: [legend, grid(3), toggle, field],
    service: [legend, rows(2), field, legend, rows(2), field, legend, grid(3)],
    rooms: [legend, rows(2), legend, rows(3)],
    stations: [legend, rows(4), legend, toggle, toggle, toggle],
    extras: [legend, rows(3), legend, rows(2)],
    payments: [legend, rows(4), toggle, field, legend, field],
    invoicing: [legend, field, grid(2), field, field],
    staff: [legend, field, rows(3), legend, rows(2)],
    printers: [legend, rows(3), field],
    guests: [legend, toggle, { kind: "qr" }, legend, toggle, toggle, field],
    gifts: [{ kind: "segments" }, field, rows(4)],
    import: [legend, field, grid(2), rows(2)]
};

/** A label above its control, at the label's and the input's own heights. */
function Labelled(props: { control: string }) {
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className={props.control} />
        </div>
    );
}

function Piece({ bone }: { bone: Bone }) {
    switch (bone.kind) {
        case "field":
            return <Labelled control="h-9 w-full" />;
        case "text":
            return <Labelled control="h-20 w-full" />;
        case "legend":
            return <Skeleton className="mt-2 h-4 w-40" />;
        case "switch":
            return (
                <div className="flex min-w-0 items-center justify-between gap-3">
                    <Skeleton className="h-3.5 w-48 max-w-[70%]" />
                    <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
                </div>
            );
        case "grid":
            return (
                <div className={bone.count === 2 ? "grid grid-cols-2 gap-3" : "grid grid-cols-2 gap-3 sm:grid-cols-3"}>
                    {Array.from({ length: bone.count }, (_, at) => <Labelled key={at} control="h-9 w-full" />)}
                </div>
            );
        case "rows":
            return (
                <div className="flex min-w-0 flex-col divide-y rounded-md border">
                    {Array.from({ length: bone.count }, (_, at) => (
                        <div key={at} className="flex min-h-10 min-w-0 items-center gap-3 px-3 py-2">
                            <Skeleton className="size-4 shrink-0 rounded" />
                            <Skeleton className="h-3.5 w-40 max-w-[50%]" />
                            <Skeleton className="ms-auto h-8 w-16 shrink-0" />
                        </div>
                    ))}
                </div>
            );
        case "segments":
            return (
                <div className="flex min-w-0 flex-col gap-1.5">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-9 w-full rounded-lg" />
                    <Skeleton className="h-3 w-3/4" />
                </div>
            );
        case "qr":
            return <Skeleton className="size-36 self-start" />;
    }
}

/** The page at `page` (the first one when none is named), shaped as it will be drawn. */
export function SettingsSkeleton(props: { page?: SettingsPage }) {
    const shape = SHAPES[props.page ?? SETTINGS_PAGES[0]];
    return (
        <div data-settings-skeleton={props.page ?? SETTINGS_PAGES[0]} aria-busy="true" className="mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-3 px-4 pt-6 sm:px-6">
            {shape.map((bone, at) => <Piece key={at} bone={bone} />)}
        </div>
    );
}
