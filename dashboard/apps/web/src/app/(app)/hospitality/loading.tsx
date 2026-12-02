/**
 * Hospitality while its page is being drawn: the frame the screens sit in -
 * edge to edge, the title row on top, the work area under it - rather than the
 * generic heading-and-rows sketch, which sat in the padded content area and then
 * jumped to the full-bleed frame the moment the page arrived (BUG-0203). The
 * page then draws its own sketch of the screen in the same place.
 */

import { PAGE_BLEED, Skeleton } from "@polaris/ui";

export default function Loading() {
    return (
        <div className={`${PAGE_BLEED} flex flex-col`} aria-busy="true">
            <div className="flex min-h-11 min-w-0 shrink-0 items-center border-b px-3">
                <Skeleton className="h-4 w-32" />
            </div>
            <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                    <Skeleton key={i} className="h-24" />
                ))}
            </div>
        </div>
    );
}
