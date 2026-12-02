/**
 * The loading sketches of the hospitality screens, one per kind of content they
 * wait on: a list of rows, a table, label/value lines, bars, kitchen tickets,
 * product cards, order-number tiles, a board's columns, form fields, a bill.
 * Each is drawn at the size of what replaces it - a row the height of a row, a
 * ticket with its header and lines - so the content lands where the sketch
 * showed it rather than over a grey block of a guessed height.
 *
 * Pure markup with no script: the server's sketch before a screen loads
 * (`screen-skeleton.tsx`) and the screen's own loading state draw the same ones.
 */

import { Skeleton, cn } from "@polaris/ui";

const keys = (count: number) => Array.from({ length: count }, (_, at) => at);

/** Rows of a list: a name over a quieter detail, a value at the end. */
export function ListSkeleton(props: { count?: number; framed?: boolean; className?: string }) {
    return (
        <ul aria-busy="true" className={cn("flex min-w-0 flex-col divide-y divide-border/60", props.framed && "overflow-hidden rounded-lg border border-border", props.className)}>
            {keys(props.count ?? 3).map((at) => (
                <li key={at} className="flex min-h-10 min-w-0 items-center gap-3 px-3 py-2">
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <Skeleton className="h-3.5 w-2/5" />
                        <Skeleton className="h-3 w-1/4" />
                    </div>
                    <Skeleton className="h-3.5 w-14 shrink-0" />
                </li>
            ))}
        </ul>
    );
}

/** A table's header and rows, the first column wide and the rest short numbers. */
export function TableSkeleton(props: { rows?: number; columns?: number }) {
    const columns = keys(props.columns ?? 4);
    return (
        <div aria-busy="true" className="flex min-w-0 flex-col">
            <div className="flex min-w-0 gap-3 py-1.5">
                {columns.map((at) => <Skeleton key={at} className={cn("h-3", at === 0 ? "w-1/3" : "ms-auto w-12")} />)}
            </div>
            {keys(props.rows ?? 4).map((row) => (
                <div key={row} className="flex min-h-9 min-w-0 items-center gap-3 border-t border-border/60">
                    {columns.map((at) => <Skeleton key={at} className={cn("h-3.5", at === 0 ? "w-2/5" : "ms-auto w-14")} />)}
                </div>
            ))}
        </div>
    );
}

/** Label and value lines, as a report's totals are drawn. */
export function LinesSkeleton(props: { count?: number }) {
    return (
        <div aria-busy="true" className="flex min-w-0 flex-col gap-2">
            {keys(props.count ?? 5).map((at) => (
                <div key={at} className="flex min-w-0 items-center justify-between gap-3">
                    <Skeleton className="h-3.5 w-32" />
                    <Skeleton className="h-3.5 w-16" />
                </div>
            ))}
        </div>
    );
}

/** A bar chart's rows: a label, a bar of falling length, a value. */
export function BarsSkeleton(props: { count?: number }) {
    const widths = ["w-11/12", "w-3/4", "w-2/3", "w-1/2", "w-2/5", "w-1/3", "w-1/4", "w-1/5"];
    return (
        <div aria-busy="true" className="flex min-w-0 flex-col gap-2">
            {keys(props.count ?? 6).map((at) => (
                <div key={at} className="flex min-w-0 items-center gap-2">
                    <Skeleton className="h-3 w-12 shrink-0" />
                    <div className="min-w-0 flex-1">
                        <Skeleton className={cn("h-4", widths[at % widths.length])} />
                    </div>
                    <Skeleton className="h-3 w-14 shrink-0" />
                </div>
            ))}
        </div>
    );
}

/** Kitchen tickets: the table and its time, the lines with their quantity, the button that bumps it. */
export function TicketsSkeleton(props: { count?: number; className?: string }) {
    return (
        <div aria-busy="true" className={cn("grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4", props.className)}>
            {keys(props.count ?? 3).map((at) => (
                <div key={at} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-3">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                        <Skeleton className="h-5 w-24" />
                        <Skeleton className="h-5 w-12 rounded-full" />
                    </div>
                    {keys(3 + (at % 2)).map((line) => (
                        <div key={line} className="flex min-w-0 items-center gap-2">
                            <Skeleton className="h-4 w-6 shrink-0" />
                            <Skeleton className="h-4 w-3/5" />
                        </div>
                    ))}
                    <Skeleton className="h-10 w-full" />
                </div>
            ))}
        </div>
    );
}

/** Product cards: the name over the price, at a card's height. */
export function ProductCardsSkeleton(props: { count?: number; className?: string; tall?: boolean }) {
    return (
        <div aria-busy="true" className={cn("grid grid-cols-2 gap-3 sm:grid-cols-4", props.className)}>
            {keys(props.count ?? 8).map((at) => (
                <div key={at} className={cn("flex min-w-0 flex-col justify-between gap-2 rounded-lg border border-border bg-background p-3", props.tall ? "h-28" : "h-24")}>
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-4 w-12" />
                </div>
            ))}
        </div>
    );
}

/** The order numbers on the pickup screen, tile by tile. */
export function NumberTilesSkeleton(props: { count?: number }) {
    return (
        <div aria-busy="true" className="flex flex-wrap gap-3">
            {keys(props.count ?? 4).map((at) => <Skeleton key={at} className="h-14 w-20 rounded-lg" />)}
        </div>
    );
}

/** A board's columns, each with its heading and the first cards. */
export function BoardSkeleton(props: { columns: number }) {
    return (
        <div aria-busy="true" className="grid min-w-0 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {keys(props.columns).map((at) => (
                <div key={at} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-2">
                    <Skeleton className="h-4 w-24" />
                    {keys(2).map((card) => (
                        <div key={card} className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border/60 p-2">
                            <Skeleton className="h-4 w-2/3" />
                            <Skeleton className="h-3 w-1/2" />
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
}

/** A form's labelled fields, at an input's height. */
export function FieldsSkeleton(props: { count?: number }) {
    return (
        <div aria-busy="true" className="flex min-w-0 flex-col gap-3">
            {keys(props.count ?? 3).map((at) => (
                <div key={at} className="flex min-w-0 flex-col gap-1.5">
                    <Skeleton className="h-3.5 w-28" />
                    <Skeleton className="h-9 w-full" />
                </div>
            ))}
        </div>
    );
}

/** A bill on the customer's screen: its lines and the total under them. */
export function BillSkeleton(props: { className?: string }) {
    return (
        <div aria-busy="true" className={cn("flex w-full min-w-0 max-w-xl flex-col gap-3 rounded-lg border border-border p-4", props.className)}>
            {keys(4).map((at) => (
                <div key={at} className="flex min-w-0 items-center justify-between gap-3">
                    <Skeleton className="h-5 w-1/2" />
                    <Skeleton className="h-5 w-16" />
                </div>
            ))}
            <div className="flex min-w-0 items-center justify-between gap-3 border-t border-border pt-3">
                <Skeleton className="h-7 w-24" />
                <Skeleton className="h-7 w-28" />
            </div>
        </div>
    );
}
