/**
 * One repository, at a glance: whether it is reviewed, and what each page
 * beneath currently says, each a link to change it.
 */

import type { Metadata } from "next";
import { loadRepo } from "./repo-data";
import { RepoOverview } from "./overview";
import { agentWord } from "@/lib/agents/words";
import { getTranslations } from "@/lib/i18n/request";
import { listRepoRules } from "@/lib/agents/repo-rules";
import { sessionCan } from "@/lib/session";
import { repoPath, type RepoSection } from "./sections";
import { repoModelNames } from "@/lib/code-review/model-names";
import { failureSentence, repoFailure } from "@/lib/code-review/run-problem";
import { isAutomaticRepoModel } from "@/lib/agents/repo-model";
import { githubPullRequestsResolver } from "@/lib/code-review/repo-listing";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const title = await getTranslations("polar");
    return { title: title("settings.title") };
}

export default async function Page({ params }: { params: Promise<{ repoId: string }> }) {
    const { repoId } = await params;
    const [{ user, repo, canManage }, t] = await Promise.all([
        loadRepo(repoId),
        getTranslations("agents")
    ]);
    const [pullRequestsOf, names, rules, canAutomate] = await Promise.all([
        githubPullRequestsResolver(user.id),
        repoModelNames(user.id, [repo.model]),
        listRepoRules(repo.id, user.id),
        sessionCan(user, "automations.use")
    ]);
    const on = repo.enabled && pullRequestsOf(repo.repoFullName, repo.pullRequests);
    const model = isAutomaticRepoModel(repo.model)
        ? t("repoModel.automatic")
        : (names[repo.model] ?? repo.model);
    const failure = repoFailure(repo, repo.latestRun);
    const row = (id: RepoSection, value: string) => ({
        id,
        label: t(`repoPage.sections.${id}`),
        value,
        href: repoPath(repo.id, id)
    });
    return (
        <RepoOverview
            // Only the sentence reaches the browser, never the stored text.
            repo={{ ...repo, latestRun: null, error: failure ? failureSentence(t, failure) : null }}
            canManage={canManage}
            on={on}
            rules={rules.map((rule) => ({
                id: rule.automationId,
                label: agentWord(t, "trigger", rule.trigger),
                enabled: rule.enabled,
                href: canAutomate && rule.own ? `/automations/${rule.automationId}` : null
            }))}
            rows={[
                row(
                    "runs-on",
                    repo.execution === "runners" && repo.poolName
                        ? `${agentWord(t, "execution", repo.execution)}: ${repo.poolName}`
                        : agentWord(t, "execution", repo.execution)
                ),
                row("model", model),
                row(
                    "permissions",
                    t("repoPage.permissionsValue", {
                        git: agentWord(t, "pushPolicy", repo.push),
                        shell: agentWord(t, "shellPolicy", repo.shell)
                    })
                ),
                row("reviews", on ? t("settingsFields.on") : t("settingsFields.off")),
                row("review-content", t("repoPage.intros.reviewContent")),
                row("checks", t("repoPage.intros.checks")),
                row("knowledge", t("repoPage.intros.knowledge")),
                row("schedule", t("repoPage.intros.schedule")),
                row("security", t("repoPage.intros.security")),
                row("usage", t("repoPage.intros.usage"))
            ]}
        />
    );
}
