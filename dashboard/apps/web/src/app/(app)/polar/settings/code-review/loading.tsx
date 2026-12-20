import { getTranslations } from "@/lib/i18n/request";
import { settingType } from "@polaris/ui";
import { SectionSkeleton } from "../section-skeleton";

export default async function Loading() {
    const t = await getTranslations("polar");
    const head = (
        <div className="flex flex-col gap-1">
            <h1 className="text-base font-semibold tracking-tight">{t("codeReview.title")}</h1>
            <p className={settingType.hint}>{t("codeReview.intro")}</p>
        </div>
    );
    return (
        <SectionSkeleton
            head={head}
            parts={[
                { kind: "rows", count: 5 },
                { kind: "rows", count: 3 }
            ]}
        />
    );
}
