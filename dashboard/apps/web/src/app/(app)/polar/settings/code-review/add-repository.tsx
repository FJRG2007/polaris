"use client";

/**
 * Connecting a repository: pick it, done. The picker is the one Deploy uses
 * (search, the account's own repositories, a pasted URL, public repositories),
 * and a pick connects the repository on the defaults - Automatic model,
 * inherited settings - without asking another thing. Everything else is on the
 * repository's own pages.
 */

import * as core from "@polaris/core";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    SegmentedControl,
    settingType,
    useResetOnOpen
} from "@polaris/ui";
import { runAction } from "@/lib/run-action";
import { IntegrationLogo } from "@/components/logos";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useConnectionsHref } from "@/components/use-connections-href";
import { forgetPickerCache, RepoPicker, type PickerRepo } from "@/components/repo-picker";
import {
    listAgentRepoChoices,
    searchAgentRepoChoices
} from "@/app/(app)/polar/settings/code-review/agent-actions";
import { codeReviewRepos } from "./repos-poll";
import { setCodeReviewRepoAction } from "./actions";

const PROVIDER_NAMES: Record<core.CodeReviewProvider, string> = {
    github: "GitHub", // i18n-ignore: product name
    gitlab: "GitLab" // i18n-ignore: product name
};

export function AddRepository({
    open,
    onOpenChange,
    onAdded
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Told the full name, and the id of its pages, once the repository is connected. */
    onAdded: (fullName: string, repoId: string | null) => void;
}) {
    const t = useTranslations("polar");
    const [provider, setProvider] = useState<core.CodeReviewProvider>("github");
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const connectHref = useConnectionsHref(provider);
    // Each time it opens it is the picker on GitHub with nothing said yet.
    useResetOnOpen(open, () => {
        setProvider("github");
        setError(null);
        setBusy(null);
    });
    // GitLab connects by project id, which the picker's rows do not carry.
    const projects = useRef(new Map<string, number>());

    const rememberProjects = (
        rows: Array<{ fullName: string; projectId: number | null; private: boolean }>
    ) =>
        rows.map((row) => {
            if (row.projectId !== null) projects.current.set(row.fullName, row.projectId);
            return { fullName: row.fullName, defaultBranch: "", private: row.private };
        });
    const gitlabList = useCallback(async () => {
        const answer = await codeReviewRepos({ provider: "gitlab", search: "", cursor: null });
        if (answer.error) return { connected: answer.connected, repos: [] };
        return { connected: answer.connected, repos: rememberProjects(answer.repos) };
    }, []);
    const gitlabSearch = useCallback(async (query: string) => {
        const answer = await codeReviewRepos({ provider: "gitlab", search: query, cursor: null });
        return { repos: answer.error ? [] : rememberProjects(answer.repos) };
    }, []);
    const githubList = useCallback(async () => {
        const answer = await listAgentRepoChoices();
        return { connected: answer.connected, repos: answer.repos };
    }, []);

    const pick = async (repo: PickerRepo) => {
        setBusy(repo.fullName);
        setError(null);
        const input = {
            provider,
            fullName: repo.fullName,
            projectId: provider === "gitlab" ? (projects.current.get(repo.fullName) ?? null) : null,
            isPrivate: repo.private,
            enabled: true
        };
        if (!core.codeReviewRepoToggleSchema.safeParse(input).success) {
            setBusy(null);
            return setError(t("codeReview.errors.checkRequest"));
        }
        const answer = await runAction(() => setCodeReviewRepoAction(input), setError);
        setBusy(null);
        if (!answer) return;
        if (answer.error) return setError(answer.error);
        forgetPickerCache(`code-review-${provider}`);
        onAdded(repo.fullName, answer.repoId ?? null);
        onOpenChange(false);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("codeReview.add.title")}</DialogTitle>
                    <DialogDescription>{t("codeReview.add.body")}</DialogDescription>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <SegmentedControl
                        aria-label={t("codeReview.repos.provider")}
                        value={provider}
                        onValueChange={(next) => {
                            setProvider(next);
                            setError(null);
                        }}
                        options={core.CODE_REVIEW_PROVIDERS.map((value) => ({
                            value,
                            label: (
                                <span className="flex items-center gap-1.5">
                                    <IntegrationLogo slug={value} className="size-3.5 shrink-0" />
                                    {PROVIDER_NAMES[value]}
                                </span>
                            )
                        }))}
                    />
                    {/* Keyed by host: each has its own list and cache. */}
                    <fieldset disabled={busy !== null} className="m-0 min-w-0 border-0 p-0">
                        <RepoPicker
                            key={provider}
                            cacheKey={`code-review-${provider}`}
                            autoFocus
                            list={provider === "github" ? githubList : gitlabList}
                            search={provider === "github" ? searchAgentRepoChoices : gitlabSearch}
                            onPick={(repo) => void pick(repo)}
                            maxHeightClass="max-h-72"
                        />
                    </fieldset>
                    {busy ? (
                        <p role="status" className={settingType.hint}>
                            {t("codeReview.add.adding", { name: busy })}
                        </p>
                    ) : null}
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                    <p className={settingType.hint}>
                        {t.rich("codeReview.add.notListed", {
                            provider: PROVIDER_NAMES[provider],
                            link: (chunks) => (
                                <Link href={connectHref} className="text-primary underline">
                                    {chunks}
                                </Link>
                            )
                        })}
                    </p>
                </div>
                <div className="flex justify-end">
                    <Button variant="ghost" onClick={() => onOpenChange(false)}>
                        {t("codeReview.add.close")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
