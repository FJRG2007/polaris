import { settingType } from "@polaris/ui";
import { getTranslations } from "@/lib/i18n/request";
import { SectionSkeleton } from "../../settings/section-skeleton";

export default async function Loading() {
    const t = await getTranslations("agents");
    return (
        <div data-wide="" className="flex min-w-0 flex-col gap-4">
            <SectionSkeleton
                head={<p className={settingType.hint}>{t("pages.runs")}</p>}
                parts={[{ kind: "rows", count: 8 }]}
            />
        </div>
    );
}
