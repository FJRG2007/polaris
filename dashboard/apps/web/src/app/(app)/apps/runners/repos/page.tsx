import { getTranslations } from "@/lib/i18n/request";
import { PageHeader } from "@polaris/ui";
import { prisma } from "@polaris/db";
import { ReposView } from "./repos-view";
import { SecretsView } from "../secrets/secrets-view";
import { listRunnerSecrets } from "@/lib/runners/runner-secrets";
import { requirePermission } from "@/lib/session";
import { listRunnerRepos } from "@/lib/runners/runner-repo-config";

export const dynamic = "force-dynamic";

/**
 * Every repository the operator's pools serve, and what each one is allowed to
 * make those machines do.
 *
 * The list is stored state - what the scopes last resolved to - so it paints at
 * once. Whether a repository is public is read from GitHub on the reconcile pass
 * rather than here: it is the answer that decides whether a repository is served
 * at all, and a screen that asked for it would be showing something the pass had
 * already acted on.
 */
export default async function RunnerReposPage() {
    const user = await requirePermission("system.manage");
    const pools = await listRunnerRepos(user.id);
    const t = await getTranslations("runners");
    const secretPools = await prisma.runnerPool.findMany({
        where: { ownerId: user.id },
        select: { id: true, name: true, scope: true, targets: { select: { key: true }, orderBy: { key: "asc" } } },
        orderBy: { createdAt: "asc" }
    });

    const withSecrets = await Promise.all(
        secretPools.map(async (pool) => ({
            id: pool.id,
            name: pool.name,
            // An organization-level pool registers one runner for every repository
            // at once, so nothing it carries can be narrowed to one of them.
            perRepo: pool.scope !== "org",
            targets: pool.targets.map((target) => target.key),
            secrets: await listRunnerSecrets(pool.id, user.id)
        }))
    );


    return (
        <>
            <PageHeader
                title={t("repos.title")}
                description={t("repos.description")}
            />
            <div className="flex flex-col gap-6">
                <ReposView pools={pools} />
                {withSecrets.length > 0 ? (
                    <section className="flex flex-col gap-2">
                        <h2 className="text-sm font-medium">{t("secrets.title")}</h2>
                        <p className="text-xs text-muted-foreground">{t("secrets.description")}</p>
                        <SecretsView pools={withSecrets} />
                    </section>
                ) : null}
            </div>
        </>
    );
}
