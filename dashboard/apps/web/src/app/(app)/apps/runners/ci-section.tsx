import { getTranslations } from "@/lib/i18n/request";
import { RepoCiList, type RepoCiView } from "./repo-ci-list";
import { listCiRepos, listWorkflows, readCiChoice } from "@/lib/runners/ci-repos";

/** How many repositories one view asks GitHub about. */
const MAX_SHOWN = 10;

/** Where each connected repository's CI runs, asked of GitHub rather than
 *  assumed, so it streams in after the pools are on screen. */
export async function CiSection({ ownerId }: { ownerId: string }) {
    const [t, repos] = await Promise.all([getTranslations("runners"), listCiRepos(ownerId)]);
    const views: RepoCiView[] = await Promise.all(
        repos.slice(0, MAX_SHOWN).map(async (repo) => {
            const [{ choice, denied }, workflows] = await Promise.all([readCiChoice(repo), listWorkflows(repo)]);
            return {
                key: repo.key,
                up: repo.up,
                mode: choice?.mode ?? "github",
                workflowModes: choice?.workflows ?? {},
                adopted: workflows?.filter((entry) => entry.plan.adopted).map((entry) => entry.file) ?? null,
                denied
            };
        })
    );

    return (
        <section className="flex flex-col gap-2">
            <h2 className="text-sm font-medium">{t("ci.title")}</h2>
            {views.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("ci.noRepos")}</p>
            ) : (
                <RepoCiList repos={views} />
            )}
        </section>
    );
}
