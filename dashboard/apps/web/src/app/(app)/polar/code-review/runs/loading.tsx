import { PageHead } from "../page-head";
import { getTranslations } from "@/lib/i18n/request";
import { SectionSkeleton } from "../../settings/section-skeleton";

export default async function Loading() {
    const t = await getTranslations("agents");
    return (
        <div data-wide="" className="flex min-w-0 flex-col gap-4">
            <SectionSkeleton
                head={<PageHead title={t("pages.runsTitle")} description={t("pages.runs")} />}
                parts={[{ kind: "rows", count: 8 }]}
            />
        </div>
    );
}
