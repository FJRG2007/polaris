"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { PageHeader } from "@polaris/ui";
import { RepoTabs } from "@/app/(app)/apps/runners/repo-tabs";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** The repository is in the address, so its name and tabs are there from the
 *  start, each with what this tab last showed. */
export default function RunnerRepoLoading() {
    const t = useTranslations("runners");
    const { owner, repo } = useParams<{ owner: string; repo: string }>();
    const key = `${decodeURIComponent(owner)}/${decodeURIComponent(repo)}`;
    return (
        <>
            <Link href="/apps/runners" className="text-xs underline">
                {t("page.title")}
            </Link>
            <PageHeader title={key} />
            <RepoTabs repo={key} />
        </>
    );
}
