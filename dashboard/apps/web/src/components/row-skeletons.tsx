/**
 * Rows still on their way: the shape of a list, in place of a spinner, so the
 * region keeps its height and the rows land where the bars were.
 */

import { Skeleton, cn } from "@polaris/ui";

export function RowSkeletons({ count = 3, className }: { count?: number; className?: string }) {
    return (
        <div aria-busy="true" className={cn("flex flex-col", className)}>
            {Array.from({ length: count }, (_, index) => (
                <div
                    key={index}
                    className="flex items-center gap-3 border-b border-border/40 px-3 py-2.5 last:border-0"
                >
                    <Skeleton className="size-5 shrink-0 rounded-full" />
                    <Skeleton className="h-3.5 w-2/5" />
                    <Skeleton className="ms-auto h-3.5 w-16" />
                </div>
            ))}
        </div>
    );
}
