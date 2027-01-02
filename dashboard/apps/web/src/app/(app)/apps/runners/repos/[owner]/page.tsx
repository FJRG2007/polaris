import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@polaris/ui";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { listServedRepos } from "@/lib/runners/served-repos";
import { RepoSettings } from "@/app/(app)/apps/runners/repo-settings";

export const dynamic = "force-dynamic";

/** An organization-level registration: one runner for every repository, so it has
 *  settings and no runs of its own. */
export default async function RunnerOrgPage({ params }: { params: Promise<{ owner: string }> }) {
    const user = await requirePermission("system.manage");
    const owner = decodeURIComponent((await params).owner);
    const entry = (await listServedRepos(user.id)).find((served) => served.key === owner);
    if (!entry) notFound();
    const t = await getTranslations("runners");
    return (
        <>
            <Link href="/apps/runners" className="text-xs underline">
                {t("page.title")}
            </Link>
            <PageHeader title={owner} description={t("repos.orgNote")} />
            <RepoSettings ownerId={user.id} repoKey={owner} />
        </>
    );
}
