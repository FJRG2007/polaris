"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { PageHeader } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RowsWaiting } from "@/app/(app)/apps/runners/waiting";

/** The repository is in the address, so its name is there from the start. */
export default function RunnerRepoLoading() {
    const t = useTranslations("runners");
    const { owner, repo } = useParams<{ owner: string; repo: string }>();
    return (
        <>
            <Link href="/apps/runners" className="text-xs underline">
                {t("page.title")}
            </Link>
            <PageHeader title={`${decodeURIComponent(owner)}/${decodeURIComponent(repo)}`} />
            <RowsWaiting />
        </>
    );
}
