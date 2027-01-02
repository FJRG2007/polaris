import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { PageHeader } from "@polaris/ui";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { findServedRepo } from "@/lib/runners/served-repos";
import { RepoTabs } from "@/app/(app)/apps/runners/repo-tabs";
import { RepoSettings } from "@/app/(app)/apps/runners/repo-settings";
import { SettingsKept } from "@/app/(app)/apps/runners/repo-settings-view";

export const dynamic = "force-dynamic";

export default async function RunnerRepoPage({
    params,
    searchParams
}: {
    params: Promise<{ owner: string; repo: string }>;
    searchParams: Promise<{ tab?: string }>;
}) {
    const user = await requirePermission("system.manage");
    const { owner, repo } = await params;
    const key = `${decodeURIComponent(owner)}/${decodeURIComponent(repo)}`;
    if (!(await findServedRepo(user.id, key))) notFound();
    const t = await getTranslations("runners");
    const asked = (await searchParams).tab;

    return (
        <>
            <Link href="/apps/runners" className="text-xs underline">
                {t("page.title")}
            </Link>
            <PageHeader title={key} />
            <RepoTabs
                repo={key}
                settings={
                    asked === "settings" ? (
                        <Suspense fallback={<SettingsKept repo={key} />}>
                            <RepoSettings ownerId={user.id} repoKey={key} />
                        </Suspense>
                    ) : null
                }
            />
        </>
    );
}
