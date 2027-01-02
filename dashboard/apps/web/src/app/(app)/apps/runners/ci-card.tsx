"use client";

import { useKept } from "./kept";
import { RowsWaiting } from "./waiting";
import { RepoCiList, type RepoCiView } from "./repo-ci-list";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function CiCard({ repo }: { repo: RepoCiView }) {
    const t = useTranslations("runners");
    return (
        <section className="flex flex-col gap-2">
            <h2 className="text-sm font-medium">{t("ci.title")}</h2>
            <RepoCiList repos={[repo]} />
        </section>
    );
}

export function CiKept({ repoKey }: { repoKey: string }) {
    const repo = useKept<RepoCiView>(`ci.${repoKey}`);
    return repo ? <CiCard repo={repo} /> : <RowsWaiting rows={2} />;
}
