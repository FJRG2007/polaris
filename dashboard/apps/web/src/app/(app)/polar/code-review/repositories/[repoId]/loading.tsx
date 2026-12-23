/**
 * What a repository's pages show while the repository is read: the way back,
 * the tab row and the shape of a section, so nothing jumps when it arrives.
 */

import { getTranslations } from "@/lib/i18n/request";
import { Skeleton, settingType } from "@polaris/ui";
import { ChevronLeft } from "lucide-react";
import { SectionSkeleton } from "../../../settings/section-skeleton";

export default async function Loading() {
    const t = await getTranslations("agents");
    const head = (
        <div className="flex min-w-0 flex-col gap-3">
            <span
                className={`inline-flex w-fit items-center gap-1 text-muted-foreground ${settingType.small}`}
            >
                <ChevronLeft className="size-3.5 shrink-0" aria-hidden />
                {t("repoPage.back")}
            </span>
            <Skeleton className="h-5 w-56" />
            <Skeleton className="h-8 w-full max-w-xl" />
        </div>
    );
    return <SectionSkeleton head={head} parts={[{ kind: "rows", count: 4 }, { kind: "block" }]} />;
}
