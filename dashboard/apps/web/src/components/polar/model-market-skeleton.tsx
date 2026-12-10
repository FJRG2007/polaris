/**
 * What the marketplace page shows while its first answer is on the way: the
 * heading, the filter bar and a grid of cards in the shape they will have.
 */

import { Card, CardBody, Skeleton } from "@polaris/ui";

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

/** One card's shape while the catalog loads: no text, so no translations. */
export function ModelCardSkeleton() {
    return (
        <Card className="h-full" aria-hidden>
            <CardBody className="space-y-2">
                <div className="flex items-start gap-3">
                    <div className="size-8 shrink-0 animate-pulse rounded-md bg-muted" />
                    <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
                        <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
                    </div>
                </div>
                <div className="h-3 w-full animate-pulse rounded bg-muted" />
                <div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
                <div className="h-8 w-24 animate-pulse rounded bg-muted" />
            </CardBody>
        </Card>
    );
}
