"use client";

/**
 * What every section of a repository shares: the save bar, the save itself and
 * the two reads a section may need after first paint (what Polaris advises, and
 * the model sources). A section draws at once from the repository the server
 * sent; the reads fill in behind it.
 *
 * A save sends the repository's whole config with only the section's own
 * fields changed, because the action takes one config - and sends the optional
 * parts (setup, cues, roles) only when the section edited them, so saving one
 * page never puts back what another page just changed.
 */

import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { Button, cn, settingType } from "@polaris/ui";
import type { RoleAgents } from "@/lib/agents/agent-roles";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AgentRepoView } from "@/lib/agents/agent-repo-service";
import type { RepoModelChoices } from "@/lib/agents/repo-model-service";
import * as polls from "@/app/(app)/polar/settings/code-review/agent-polls";
import { updateRepoConfigAction } from "@/app/(app)/polar/settings/code-review/agent-actions";
import {
    DEFAULT_REVIEW,
    type AgentPolicy,
    type ExecutionAdvice,
    type ResolvedReview
} from "@polaris/core";

/** What one section changes. Anything left out stays as the repository has it. */
export interface RepoPatch {
    config?: Partial<{
        execution: AgentRepoView["execution"];
        poolId: string | null;
        model: string;
        effort: string;
        push: string;
        shell: string;
        enabled: boolean;
        pullRequests: boolean | null;
        issues: boolean | null;
        gate: string | null;
        review: AgentRepoView["review"];
        learnings: string;
    }>;
    setup?: { script: string; required: boolean };
    cues?: string;
    previewCommand?: string;
    roles?: RoleAgents;
}

/** Save one section's changes onto the repository. */
export function saveRepo(repo: AgentRepoView, patch: RepoPatch) {
    const own = patch.config ?? {};
    return updateRepoConfigAction({
        repoId: repo.id,
        config: {
            execution: repo.execution,
            poolId: repo.poolId,
            model: repo.model,
            effort: repo.effort,
            push: repo.push,
            shell: repo.shell,
            enabled: repo.enabled,
            pullRequests: repo.pullRequests,
            issues: repo.issues,
            gate: repo.gate,
            review: repo.review,
            ...own,
            // Sent only when this section edited the notes, so a save never puts
            // back notes a run rewrote while the page was open.
            learnings:
                own.learnings !== undefined && own.learnings.trim() !== repo.learnings.trim()
                    ? own.learnings
                    : null
        },
        ...(patch.setup ? { setup: patch.setup } : {}),
        ...(patch.cues !== undefined ? { cues: patch.cues } : {}),
        ...(patch.previewCommand !== undefined ? { previewCommand: patch.previewCommand } : {}),
        ...(patch.roles ? { roles: patch.roles } : {})
    });
}

/**
 * A section's fields with the bar that saves them. The bar only offers Save
 * once something differs from what is stored, and a person who cannot manage
 * the repository reads every field and is told so.
 */
export function SectionForm({
    repo,
    canManage,
    title,
    intro,
    dirty,
    valid = true,
    patch,
    children
}: {
    repo: AgentRepoView;
    canManage: boolean;
    title: string;
    intro?: string;
    dirty: boolean;
    valid?: boolean;
    patch: () => RepoPatch;
    children: ReactNode;
}) {
    const t = useTranslations("agents");
    const router = useRouter();
    const [error, setError] = useState<string | null>(null);
    const [warning, setWarning] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);

    // Editing again takes the "Saved" away: it describes what was stored, not what is typed.
    useEffect(() => {
        if (dirty) setSaved(false);
    }, [dirty]);

    const save = async () => {
        setSaving(true);
        setError(null);
        setWarning(null);
        const result = await runAction(() => saveRepo(repo, patch()), setError);
        setSaving(false);
        if (!result) return;
        if (result.error) return setError(result.error);
        if (result.warning) setWarning(result.warning);
        setSaved(true);
        router.refresh();
    };

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-col gap-1">
                <h2 className="text-sm font-semibold">{title}</h2>
                {intro ? <p className={settingType.hint}>{intro}</p> : null}
            </div>
            {!canManage ? <p className={settingType.hint}>{t("repoPage.readOnly")}</p> : null}
            <fieldset
                disabled={!canManage}
                className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0"
            >
                {children}
            </fieldset>
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {warning ? (
                <p role="status" className={cn(settingType.hint, "text-warning")}>
                    {warning}
                </p>
            ) : null}
            {canManage ? (
                <div className="flex items-center gap-3 border-t border-border pt-3">
                    <Button onClick={() => void save()} disabled={saving || !dirty || !valid}>
                        {saving ? t("rules.saving") : t("rules.save")}
                    </Button>
                    {dirty ? (
                        <span role="status" className={settingType.hint}>
                            {t("repoPage.unsaved")}
                        </span>
                    ) : null}
                    {saved && !dirty ? (
                        <span role="status" className={settingType.hint}>
                            {t("repoPage.saved")}
                        </span>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

/** What Polaris advises for this repository, its pools, and what it inherits. */
export interface RepoAdvice {
    advice: ExecutionAdvice | null;
    pools: Array<{ id: string; name: string }>;
    allPools: Array<{ id: string; name: string }>;
    policy: AgentPolicy | null;
    review: ResolvedReview;
    loaded: boolean;
}

export function useRepoAdvice(repo: Pick<AgentRepoView, "repoFullName" | "isPrivate">): RepoAdvice {
    const [state, setState] = useState<RepoAdvice>({
        advice: null,
        pools: [],
        allPools: [],
        policy: null,
        review: DEFAULT_REVIEW,
        loaded: false
    });
    useEffect(() => {
        const controller = new AbortController();
        void polls
            .repoAdvice(
                { repoFullName: repo.repoFullName, isPrivate: repo.isPrivate },
                controller.signal
            )
            .then((result) => {
                if (controller.signal.aborted) return;
                setState({
                    advice: result.advice ?? null,
                    pools: result.pools ?? [],
                    allPools: result.allPools ?? [],
                    policy: result.policy ?? null,
                    review: result.review ?? DEFAULT_REVIEW,
                    loaded: true
                });
            })
            .catch(() => undefined);
        return () => controller.abort();
    }, [repo.repoFullName, repo.isPrivate]);
    return state;
}

/** Every model source, null while they are on their way. */
export function useRepoModels(): { choices: RepoModelChoices | null; failed: boolean } {
    const [choices, setChoices] = useState<RepoModelChoices | null>(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        const controller = new AbortController();
        void polls
            .repoModels(controller.signal)
            .then((answer) => !controller.signal.aborted && setChoices(answer))
            .catch(() => !controller.signal.aborted && setFailed(true));
        return () => controller.abort();
    }, []);
    return { choices, failed };
}
