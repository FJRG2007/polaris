/**
 * One section of a repository, as a page of its own. The repository comes from
 * the server; what a section also needs (the advice, the model sources) fills
 * in behind it, so the page is never a loader.
 */

import type { Metadata } from "next";
import { loadRepo } from "../repo-data";
import { notFound } from "next/navigation";
import { isRepoSection } from "../sections";
import { RulesSection } from "../sections-rules";
import { SecuritySection, UsageSection } from "../sections-insight";
import { readStoredRules } from "@/lib/rules/store";
import { getTranslations } from "@/lib/i18n/request";
import { ModelSection, PermissionsSection, RunsOnSection } from "../sections-run";
import {
    KnowledgeSection,
    ReviewPartSection,
    ReviewsSection,
    ScheduleSection
} from "../sections-review";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
    const title = await getTranslations("polar");
    return { title: title("settings.title") };
}

export default async function Page({
    params
}: {
    params: Promise<{ repoId: string; section: string }>;
}) {
    const { repoId, section } = await params;
    if (!isRepoSection(section)) notFound();
    const [{ user, repo, canManage }, t] = await Promise.all([
        loadRepo(repoId),
        getTranslations("agents")
    ]);
    const props = { repo, canManage };
    switch (section) {
        case "runs-on":
            return <RunsOnSection {...props} />;
        case "model":
            return <ModelSection {...props} />;
        case "permissions":
            return <PermissionsSection {...props} />;
        case "reviews":
            return <ReviewsSection {...props} />;
        case "review-content":
            return (
                <ReviewPartSection
                    {...props}
                    part="content"
                    title={t("repoPage.sections.review-content")}
                    intro={t("repoPage.intros.reviewContent")}
                />
            );
        case "checks":
            return (
                <ReviewPartSection
                    {...props}
                    part="checks"
                    title={t("repoPage.sections.checks")}
                    intro={t("repoPage.intros.checks")}
                />
            );
        case "rules":
            return <RulesSection {...props} stored={await readStoredRules(repo.id)} />;
        case "knowledge":
            return <KnowledgeSection {...props} />;
        case "schedule":
            return <ScheduleSection {...props} />;
        case "security":
            return <SecuritySection {...props} />;
        case "usage":
            return <UsageSection user={user} repo={repo} />;
    }
}
