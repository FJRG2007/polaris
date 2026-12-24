/**
 * Finance while its page is being drawn: the frame the screens sit in - edge
 * to edge, the title row on top, rows under it - so nothing jumps when the
 * page arrives and draws its own sketch in the same place.
 */

import { PAGE_BLEED, Skeleton } from "@polaris/ui";

export default function Loading() {
    return (
        <div className={`${PAGE_BLEED} flex flex-col`} aria-busy="true">
            <div className="flex min-h-11 min-w-0 shrink-0 items-center border-b px-3">
                <Skeleton className="h-4 w-32" />
            </div>
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 p-4 sm:p-6">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                    <Skeleton key={i} className="h-10" />
                ))}
            </div>
        </div>
    );
}
