import * as core from "@polaris/core";
import { PageHeader } from "@polaris/ui";
import { ForgesView } from "./forges-view";
import { listForges } from "@/lib/forges/store";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { listRunnerPools } from "@/lib/runners/runner-service";

export const dynamic = "force-dynamic";

/** Repositories on any forge, their pipelines and latest runs. From the database
 *  only, so the screen never waits on a forge. */
export default async function RunnerForgesPage() {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runnerForges");
    const [accounts, pools] = await Promise.all([listForges(user.id), listRunnerPools(user.id)]);

    return (
        <>
            <PageHeader title={t("title")} description={t("description")} />
            <ForgesView
                accounts={accounts.map((account) => ({
                    ...account,
                    kind: account.kind as core.ForgeKind,
                    pipelines: account.pipelines.map((pipeline) => ({
                        ...pipeline,
                        triggers: core.forgeTriggersSchema.catch([]).parse(pipeline.triggers),
                        gaps: pipeline.gaps as { file: string; gaps: core.WorkflowGap[] }[],
                        runs: pipeline.runs.map((run) => ({
                            ...run,
                            createdAt: run.createdAt.toISOString()
                        }))
                    }))
                }))}
                pools={pools
                    .filter((pool) => pool.isolation === "container")
                    .map((pool) => ({ id: pool.id, name: pool.name }))}
            />
        </>
    );
}
