/**
 * What holds a list's place while it is read for the first time: a few thin
 * lines, the height of its rows, never a block the size of the whole screen.
 */

import { Skeleton, cn } from "@polaris/ui";

const WIDTHS = ["w-1/2", "w-2/5", "w-1/3"];

export function RowsWaiting({ rows = 3 }: { rows?: number }) {
    return (
        <div aria-hidden className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {Array.from({ length: rows }, (_, row) => (
                <div key={row} className="flex items-center gap-3 px-3 py-2.5">
                    <Skeleton className="size-4 shrink-0 rounded-full" />
                    <Skeleton className={cn("h-3 max-w-80", WIDTHS[row % WIDTHS.length])} />
                </div>
            ))}
        </div>
    );
}
