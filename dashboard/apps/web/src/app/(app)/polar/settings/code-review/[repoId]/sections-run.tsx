"use client";

/**
 * Where a repository runs, what it runs on, and what the agent may do: the
 * three sections that decide a run's machine, model and reach.
 */

import Link from "next/link";
import { useState } from "react";
import { Select, cn, isDirty, settingType } from "@polaris/ui";
import {
    AGENT_EFFORTS,
    AGENT_PUSH_POLICIES,
    AGENT_SHELL_POLICIES,
    type AgentExecution,
    type AgentGateMode,
    AGENT_GATE_MODES,
    type AgentPushPolicy,
    type AgentShellPolicy,
    DEFAULT_AGENT_POLICY
} from "@polaris/core";
import { agentWord } from "@/lib/agents/words";
import type { RoleAgents } from "@/lib/agents/agent-roles";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AgentRepoView } from "@/lib/agents/agent-repo-service";
import { RepoModelField } from "@/components/agents/repo-model-field";
import { useAiProvidersHref } from "@/components/use-connections-href";
import { isAutomaticRepoModel } from "@/lib/agents/repo-model";
import { SectionForm, useRepoAdvice, useRepoModels } from "./section-shell";
import { RepoRoleFields } from "@/app/(app)/polar/settings/code-review/repo-role-fields";
import { ExecutionPicker } from "@/app/(app)/polar/settings/code-review/execution-picker";
import { InheritedChoice, InheritedSwitch } from "@/components/agents/inherited-choice";

interface SectionProps {
    repo: AgentRepoView;
    canManage: boolean;
}

export function RunsOnSection({ repo, canManage }: SectionProps) {
    const t = useTranslations("agents");
    const advice = useRepoAdvice(repo);
    const [execution, setExecution] = useState<AgentExecution>(repo.execution);
    const [poolId, setPoolId] = useState<string | null>(repo.poolId);
    return (
        <SectionForm
            repo={repo}
            canManage={canManage}
            title={t("repoPage.sections.runs-on")}
            intro={t("repoPage.intros.runsOn")}
            dirty={isDirty(
                { execution: repo.execution, poolId: repo.poolId },
                { execution, poolId }
            )}
            valid={execution !== "runners" || poolId !== null}
            patch={() => ({
                config: { execution, poolId: execution === "runners" ? poolId : null }
            })}
        >
            <ExecutionPicker
                value={execution}
                advice={advice.advice}
                pools={advice.pools}
                allPools={advice.allPools}
                poolId={poolId}
                onChange={setExecution}
                onPoolChange={setPoolId}
            />
        </SectionForm>
    );
}

export function ModelSection({ repo, canManage }: SectionProps) {
    const t = useTranslations("agents");
    const keysHref = useAiProvidersHref();
    const { choices, failed } = useRepoModels();
    const [model, setModel] = useState(isAutomaticRepoModel(repo.model) ? "auto" : repo.model);
    const [effort, setEffort] = useState(repo.effort);
    const [roles, setRoles] = useState<RoleAgents>(repo.roleAgents);

    // What the chosen model offers: the catalog's own steps when it publishes them,
    // none when it is a known model that publishes none, all of them otherwise
    // (Automatic lands on whichever model it picks at run time).
    const rungs = choices?.efforts[model];
    const known = choices?.names[model] !== undefined;
    const offered = isAutomaticRepoModel(model) || !known ? AGENT_EFFORTS : (rungs ?? []);
    const steps = AGENT_EFFORTS.filter((step) => (offered as readonly string[]).includes(step));
    const usable = choices ? Object.keys(choices.slugs).length > 0 : true;
    const chooseModel = (next: string) => {
        setModel(next);
        const wanted = choices?.efforts[next];
        // A step the new model does not have lands on the closest one it does.
        if (wanted && wanted.length > 0 && !wanted.includes(effort))
            setEffort(
                wanted.includes("medium")
                    ? "medium"
                    : (wanted[Math.floor(wanted.length / 2)] ?? effort)
            );
    };
    // Held to the same name whether stored empty or as the word.
    const stored = isAutomaticRepoModel(repo.model) ? "auto" : repo.model;
    return (
        <SectionForm
            repo={repo}
            canManage={canManage}
            title={t("repoPage.sections.model")}
            intro={t("repoPage.intros.model")}
            dirty={isDirty(
                { model: stored, effort: repo.effort, roles: repo.roleAgents },
                { model, effort, roles }
            )}
            patch={() => ({ config: { model, effort }, roles })}
        >
            <div className="flex min-w-0 flex-col gap-1">
                <label className={cn(settingType.body, "font-medium")}>{t("repos.model")}</label>
                <RepoModelField
                    value={model}
                    onChange={chooseModel}
                    choices={choices}
                    execution={repo.execution}
                />
                {failed ? (
                    <p role="alert" className={settingType.error}>
                        {t("repoModel.failed")}
                    </p>
                ) : null}
                {isAutomaticRepoModel(model) ? (
                    <p className={settingType.hint}>{t("repoModel.automaticNote")}</p>
                ) : null}
                {!usable ? (
                    <p className={cn(settingType.small, "text-warning")}>
                        {t.rich("repoModel.noKeys", {
                            link: (chunks) => (
                                <Link href={keysHref} className="underline">
                                    {chunks}
                                </Link>
                            )
                        })}
                    </p>
                ) : null}
            </div>

            {steps.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-1">
                    <label className={cn(settingType.body, "font-medium")}>
                        {t("repoDialog.effort")}
                    </label>
                    <Select
                        value={effort}
                        onValueChange={setEffort}
                        options={steps.map((value) => ({ value, label: t(`efforts.${value}`) }))}
                    />
                    <p className={settingType.hint}>{t("repoModel.effortHint")}</p>
                </div>
            ) : null}

            <RepoRoleFields value={roles} onChange={setRoles} choices={choices} />
        </SectionForm>
    );
}

export function PermissionsSection({ repo, canManage }: SectionProps) {
    const t = useTranslations("agents");
    const advice = useRepoAdvice(repo);
    const [push, setPush] = useState<AgentPushPolicy>(repo.push as AgentPushPolicy);
    const [shell, setShell] = useState<AgentShellPolicy>(repo.shell as AgentShellPolicy);
    const [issues, setIssues] = useState<boolean | null>(repo.issues);
    const [gate, setGate] = useState<AgentGateMode | null>(repo.gate as AgentGateMode | null);
    const resolved = advice.policy ?? DEFAULT_AGENT_POLICY;
    return (
        <SectionForm
            repo={repo}
            canManage={canManage}
            title={t("repoPage.sections.permissions")}
            intro={t("repoPage.intros.permissions")}
            dirty={isDirty(
                { push: repo.push, shell: repo.shell, issues: repo.issues, gate: repo.gate },
                { push, shell, issues, gate }
            )}
            patch={() => ({ config: { push, shell, issues, gate } })}
        >
            <div className="flex min-w-0 flex-col gap-1">
                <label className={cn(settingType.body, "font-medium")}>{t("repoDialog.git")}</label>
                <Select
                    value={push}
                    onValueChange={(next) => setPush(next as AgentPushPolicy)}
                    options={AGENT_PUSH_POLICIES.map((value) => ({
                        value,
                        label: agentWord(t, "pushPolicy", value)
                    }))}
                />
                <p className={settingType.hint}>{agentWord(t, "pushPolicyNote", push)}</p>
            </div>
            <div className="flex min-w-0 flex-col gap-1">
                <label className={cn(settingType.body, "font-medium")}>
                    {t("repoDialog.shell")}
                </label>
                <Select
                    value={shell}
                    onValueChange={(next) => setShell(next as AgentShellPolicy)}
                    options={AGENT_SHELL_POLICIES.map((value) => ({
                        value,
                        label: agentWord(t, "shellPolicy", value)
                    }))}
                />
                <p className={settingType.hint}>{agentWord(t, "shellPolicyNote", shell)}</p>
                {!repo.isPrivate && shell === "enabled" ? (
                    <p className={cn(settingType.small, "text-warning")}>
                        {t("repoDialog.publicShell")}
                    </p>
                ) : null}
            </div>
            <InheritedSwitch
                label={t("settingsFields.issues")}
                hint={t("repoPage.issuesHint")}
                value={issues}
                inherited={resolved.issues}
                onChange={setIssues}
            />
            <InheritedChoice<AgentGateMode>
                label={t("settingsFields.gate")}
                hint={agentWord(t, "gateModeNote", gate ?? resolved.gate)}
                value={gate}
                inherited={agentWord(t, "gateMode", resolved.gate)}
                options={AGENT_GATE_MODES.map((value) => ({
                    value,
                    label: agentWord(t, "gateMode", value)
                }))}
                onChange={setGate}
            />
        </SectionForm>
    );
}
