"use client";

/**
 * How pull requests are reviewed here: when, what the review says, the checks
 * it runs, and what it is told about the repository.
 */

import { ReviewMemory } from "../../review-memory";
import { useState } from "react";
import { CodeEditor } from "@/components/json-view";
import { REPO_CUES_MAX } from "@/lib/agents/session-cues";
import { SectionForm, useRepoAdvice } from "./section-shell";
import { Switch, Textarea, cn, isDirty, settingType } from "@polaris/ui";
import { ReviewFields } from "@/components/agents/review-fields";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AgentRepoView } from "@/lib/agents/agent-repo-service";
import { InheritedSwitch } from "@/components/agents/inherited-choice";
import { PREVIEW_COMMAND_MAX } from "@/lib/agents/session-preview-command";
import { RepoMemorySection } from "@/app/(app)/polar/code-review/repo-memory-section";
import { AGENT_LEARNINGS_MAX, DEFAULT_AGENT_POLICY, type ReviewSettings } from "@polaris/core";
import { RepoSchedulesSection } from "@/app/(app)/polar/code-review/repo-schedules-section";
import {
    ReviewOutputFields,
    type ReviewOutputPart
} from "@/components/agents/review-output-fields";

interface SectionProps {
    repo: AgentRepoView;
    canManage: boolean;
}

export function ReviewsSection({ repo, canManage }: SectionProps) {
    const t = useTranslations("agents");
    const advice = useRepoAdvice(repo);
    const [pullRequests, setPullRequests] = useState<boolean | null>(repo.pullRequests);
    const [review, setReview] = useState<ReviewSettings>(repo.review);
    const resolved = advice.policy ?? DEFAULT_AGENT_POLICY;
    return (
        <SectionForm
            repo={repo}
            canManage={canManage}
            title={t("repoPage.sections.reviews")}
            intro={t("repoPage.intros.reviews")}
            dirty={isDirty(
                { pullRequests: repo.pullRequests, review: repo.review },
                { pullRequests, review }
            )}
            patch={() => ({ config: { pullRequests, review } })}
        >
            <InheritedSwitch
                label={t("repoPage.autoReviews")}
                hint={t("settingsFields.pullRequestsHint")}
                value={pullRequests}
                inherited={resolved.pullRequests}
                onChange={setPullRequests}
            />
            <ReviewFields value={review} inherited={advice.review} onChange={setReview} />
        </SectionForm>
    );
}

/** One block of what a review contains, as a page: its words, or its checks. */
export function ReviewPartSection({
    repo,
    canManage,
    part,
    title,
    intro
}: SectionProps & { part: ReviewOutputPart; title: string; intro: string }) {
    const advice = useRepoAdvice(repo);
    const [review, setReview] = useState<ReviewSettings>(repo.review);
    return (
        <SectionForm
            repo={repo}
            canManage={canManage}
            title={title}
            intro={intro}
            dirty={isDirty({ review: repo.review }, { review })}
            patch={() => ({ config: { review } })}
        >
            <ReviewOutputFields
                part={part}
                value={review}
                inherited={advice.review}
                onChange={setReview}
            />
        </SectionForm>
    );
}

/** What the agent is told and what it has learned about this repository. */
export function KnowledgeSection({ repo, canManage }: SectionProps) {
    return (
        <div className="flex min-w-0 flex-col gap-8">
            <KnowledgeForm repo={repo} canManage={canManage} />
            <ReviewMemory target={{ repoId: repo.id }} canManage={canManage} />
        </div>
    );
}

function KnowledgeForm({ repo, canManage }: SectionProps) {
    const t = useTranslations("agents");
    const advice = useRepoAdvice(repo);
    const [review, setReview] = useState<ReviewSettings>(repo.review);
    const [learnings, setLearnings] = useState(repo.learnings);
    const [cues, setCues] = useState(repo.cues);
    return (
        <SectionForm
            repo={repo}
            canManage={canManage}
            title={t("repoPage.sections.knowledge")}
            intro={t("repoPage.intros.knowledge")}
            dirty={isDirty(
                { review: repo.review, learnings: repo.learnings.trim(), cues: repo.cues.trim() },
                { review, learnings: learnings.trim(), cues: cues.trim() }
            )}
            patch={() => ({ config: { review, learnings }, cues })}
        >
            <ReviewOutputFields
                part="knowledge"
                value={review}
                inherited={advice.review}
                onChange={setReview}
            />
            <div className="flex min-w-0 flex-col gap-1">
                <label className={cn(settingType.body, "font-medium")} htmlFor="repo-cues">
                    {t("repoDialog.cues")}
                </label>
                <Textarea
                    id="repo-cues"
                    rows={4}
                    maxLength={REPO_CUES_MAX}
                    value={cues}
                    onChange={(event) => setCues(event.target.value)}
                    placeholder={t("repoDialog.cuesPlaceholder")}
                />
                <p className={settingType.hint}>{t("repoDialog.cuesHint")}</p>
            </div>
            <details className="group min-w-0 rounded-md border border-border p-3">
                <summary className={cn("cursor-pointer font-medium", settingType.body)}>
                    {t("repoPage.advanced")}
                </summary>
                <div className="mt-3 flex min-w-0 flex-col gap-1">
                    <label className={cn(settingType.body, "font-medium")} htmlFor="repo-learnings">
                        {t("repoDialog.learnings")}
                    </label>
                    <Textarea
                        id="repo-learnings"
                        rows={6}
                        maxLength={AGENT_LEARNINGS_MAX}
                        spellCheck={false}
                        className={cn(settingType.small, "font-mono")}
                        value={learnings}
                        onChange={(event) => setLearnings(event.target.value)}
                        placeholder={t("repoDialog.learningsPlaceholder")}
                    />
                    <p className={settingType.hint}>{t("repoDialog.learningsHint")}</p>
                </div>
                <div className="mt-4">
                    <RepoMemorySection repoFullName={repo.repoFullName} />
                </div>
            </details>
        </SectionForm>
    );
}

/** What runs before a session starts, how its preview starts, and when it starts by itself. */
export function ScheduleSection({ repo, canManage }: SectionProps) {
    const t = useTranslations("agents");
    const [setupScript, setSetupScript] = useState(repo.setupScript);
    const [setupRequired, setSetupRequired] = useState(repo.setupRequired);
    const [previewCommand, setPreviewCommand] = useState(repo.previewCommand);
    return (
        <div className="flex min-w-0 flex-col gap-8">
            <SectionForm
                repo={repo}
                canManage={canManage}
                title={t("repoPage.sections.schedule")}
                intro={t("repoPage.intros.schedule")}
                dirty={isDirty(
                    {
                        setupScript: repo.setupScript.trim(),
                        setupRequired: repo.setupRequired,
                        previewCommand: repo.previewCommand.trim()
                    },
                    {
                        setupScript: setupScript.trim(),
                        setupRequired,
                        previewCommand: previewCommand.trim()
                    }
                )}
                patch={() => ({
                    setup: { script: setupScript, required: setupRequired },
                    previewCommand
                })}
            >
                <div className="flex min-w-0 flex-col gap-1">
                    <label
                        className={cn(settingType.body, "font-medium")}
                        htmlFor="repo-setup-script"
                    >
                        {t("repoDialog.setup")}
                    </label>
                    <CodeEditor
                        id="repo-setup-script"
                        language="bash"
                        maxLength={8000}
                        value={setupScript}
                        onChange={setSetupScript}
                        placeholder={t("repoDialog.setupPlaceholder")}
                        className="max-h-72"
                    />
                    <p className={settingType.hint}>{t("repoDialog.setupHint")}</p>
                </div>
                {setupScript.trim() ? (
                    <div className="flex items-center gap-2">
                        <Switch
                            checked={setupRequired}
                            onChange={setSetupRequired}
                            aria-label={t("repoDialog.setupRequired")}
                        />
                        <span className={settingType.body}>{t("repoDialog.setupRequired")}</span>
                    </div>
                ) : null}
                <div className="flex min-w-0 flex-col gap-1">
                    <label
                        className={cn(settingType.body, "font-medium")}
                        htmlFor="repo-preview-command"
                    >
                        {t("repoDialog.previewCommand")}
                    </label>
                    <CodeEditor
                        id="repo-preview-command"
                        language="bash"
                        singleLine
                        maxLength={PREVIEW_COMMAND_MAX}
                        value={previewCommand}
                        onChange={setPreviewCommand}
                        placeholder={t("repoDialog.previewCommandPlaceholder")}
                    />
                    <p className={settingType.hint}>{t("repoDialog.previewCommandHint")}</p>
                </div>
            </SectionForm>
            <fieldset disabled={!canManage} className="m-0 min-w-0 border-0 p-0">
                <RepoSchedulesSection repoId={repo.id} />
            </fieldset>
        </div>
    );
}
