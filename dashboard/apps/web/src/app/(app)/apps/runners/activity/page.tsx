import Link from "next/link";
import { Keep } from "../kept";
import { RunList } from "../run-list";
import { PageHeader } from "@polaris/ui";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { listServedRepos } from "@/lib/runners/served-repos";

export const dynamic = "force-dynamic";

/** The runs of every repository the pools serve, whatever machine they ran on. */
export default async function RunnerActivityPage() {
    const user = await requirePermission("system.manage");
    const repos = (await listServedRepos(user.id)).flatMap((entry) => (entry.repo ? [entry.key] : []));
    const t = await getTranslations("runners");
    return (
        <>
            <Link href="/apps/runners" className="text-xs underline">
                {t("page.title")}
            </Link>
            <PageHeader title={t("view.list.allRuns")} />
            <Keep name="activity" value={repos} />
            <RunList repos={repos} />
        </>
    );
}
