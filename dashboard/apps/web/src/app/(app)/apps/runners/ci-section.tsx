import { getTranslations } from "@/lib/i18n/request";
import { RepoCiList } from "./repo-ci-list";
import { actionsHealth } from "@/lib/runners/actions-health";
import { listWorkflows, pickOutdated, readCiChoice, type CiRepo } from "@/lib/runners/ci-repos";

/** Where one repository's CI runs, asked of GitHub rather than assumed, so it
 *  streams in after the rest of its settings are on screen. */
export async function CiSection({ repo }: { repo: CiRepo }) {
    const [t, { choice, denied }, workflows, outdated] = await Promise.all([
        getTranslations("runners"),
        readCiChoice(repo),
        listWorkflows(repo),
        pickOutdated(repo)
    ]);

    return (
        <section className="flex flex-col gap-2">
            <h2 className="text-sm font-medium">{t("ci.title")}</h2>
            <RepoCiList
                repos={[
                    {
                        key: repo.key,
                        up: repo.up,
                        trouble: actionsHealth(repo.key).level !== "ok",
                        mode: choice?.mode ?? "github",
                        workflowModes: choice?.workflows ?? {},
                        adopted: workflows?.filter((entry) => entry.plan.adopted).map((entry) => entry.file) ?? null,
                        denied,
                        outdated
                    }
                ]}
            />
        </section>
    );
}
