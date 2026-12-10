/**
 * What the marketplace page shows while its first answer is on the way: the
 * heading, the filter bar and a grid of cards in the shape they will have.
 */

import { Skeleton } from "@polaris/ui";
import { ModelCardSkeleton } from "@/components/polar/model-market-card";

export function MarketSkeleton() {
    return (
        <div className="flex min-w-0 flex-col gap-4" aria-hidden>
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
            <MarketGridSkeleton />
        </div>
    );
}

export function MarketGridSkeleton({ count = 6 }: { count?: number }) {
    return (
        <div className="grid gap-3 sm:grid-cols-2">
            {Array.from({ length: count }, (_, at) => <ModelCardSkeleton key={at} />)}
        </div>
    );
}
