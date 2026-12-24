/**
 * What the marketplace page shows while its first answer is on the way: the
 * heading, the filter bar and the table in the shape it will have, as wide as
 * the page will be (`data-wide`).
 */

import { Skeleton } from "@polaris/ui";

export function MarketSkeleton() {
    return (
        <div className="flex min-w-0 flex-col gap-4" aria-hidden data-wide="">
            <div className="flex flex-col gap-1.5">
                <Skeleton className="h-4 w-40" />
                <Skeleton className="h-3 w-full max-w-md" />
            </div>
            <Skeleton className="h-8 w-64" />
            <div className="flex flex-wrap gap-2">
                <Skeleton className="h-8 flex-[1_1_14rem]" />
                <Skeleton className="h-8 w-20" />
                <Skeleton className="h-8 w-24" />
                <Skeleton className="h-8 w-20" />
            </div>
            <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
                <Skeleton className="h-4 w-full" />
                {Array.from({ length: 8 }, (_, at) => (
                    <Skeleton key={at} className="h-6 w-full" />
                ))}
            </div>
        </div>
    );
}
