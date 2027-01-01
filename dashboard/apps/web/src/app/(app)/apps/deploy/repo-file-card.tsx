"use client";

/**
 * `polaris.yaml` in the service's repository: what the last deploy took from it, and the
 * file as this service's settings of now would write it, to copy or add on GitHub.
 */

import { repoFileAction } from "./repo-file-actions";
import { CodeView } from "@/components/json-view";
import { parseGithubRepo } from "@/lib/repo-reference";
import { useCallback, useEffect, useState } from "react";
import type { RepoFileView } from "@/lib/deploy/repo-config";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CardError, CardSkeleton, SettingsCard } from "./settings-kit";
import {
    Button,
    buttonVariants,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

/** Past this GitHub refuses the address the file travels in. */
const MAX_ADDRESS = 7000;

const SETTINGS = {
    "build.install": "repoFile.setting.install",
    "build.command": "repoFile.setting.command",
    "build.start": "repoFile.setting.start",
    "build.output": "repoFile.setting.output",
    "build.dockerfile": "repoFile.setting.dockerfile",
    "deploy.before": "repoFile.setting.before",
    "deploy.health": "repoFile.setting.health",
    jobs: "repoFile.setting.jobs"
} as const;

/** GitHub's own "new file" page with the file already in it, when it fits. */
function githubPage(
    repoUrl: string,
    branch: string,
    path: string,
    text: string
): string | null {
    const repo = parseGithubRepo(repoUrl);
    if (!repo || !branch) return null;
    const query = new URLSearchParams({ filename: path, value: text });
    const url = `https://github.com/${repo.owner}/${repo.repo}/new/${encodeURIComponent(branch)}?${query}`;
    return url.length > MAX_ADDRESS ? null : url;
}

export function RepoFileCard({
    applicationId,
    repoUrl,
    branch
}: {
    applicationId: string;
    repoUrl: string;
    branch: string;
}) {
    const t = useTranslations("deployService");
    const [view, setView] = useState<RepoFileView | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [open, setOpen] = useState(false);

    const load = useCallback(() => {
        setFailed(null);
        void repoFileAction(applicationId).then(
            (result) =>
                result.view
                    ? setView(result.view)
                    : setFailed(result.error ?? t("behaviour.loadFailed")),
            () => setFailed(t("behaviour.loadFailed"))
        );
    }, [applicationId, t]);
    useEffect(load, [load]);

    const title = t("repoFile.title");
    if (failed !== null)
        return <CardError entry="repoFile" title={title} message={failed} onRetry={load} />;
    if (!view) return <CardSkeleton entry="repoFile" title={title} rows={1} />;

    const { applied, path, text } = view;
    const page = applied ? null : githubPage(repoUrl, branch, path, text);
    return (
        <SettingsCard entry="repoFile" title={title} description={applied ? path : t("repoFile.short", { path })}>
            <div className="flex min-w-0 flex-col items-start gap-3">
                {applied ? (
                    <div className="flex min-w-0 flex-col gap-2">
                        <p className="text-sm text-muted-foreground">
                            {applied.sha
                                ? t("repoFile.readAt", { sha: applied.sha.slice(0, 7) })
                                : t("repoFile.read")}
                        </p>
                        <ul className="flex flex-wrap gap-1.5">
                            {applied.settings.map((key) => (
                                <li
                                    key={key}
                                    className="rounded-md bg-muted px-2 py-0.5 text-sm text-foreground"
                                >
                                    {key in SETTINGS
                                        ? t(SETTINGS[key as keyof typeof SETTINGS])
                                        : key}
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
                <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
                        {applied ? t("repoFile.show") : t("repoFile.create")}
                    </Button>
            </div>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>{path}</DialogTitle>
                        <DialogDescription>{t("repoFile.dialog")}</DialogDescription>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-3">
                        <CodeView
                            value={text}
                            language="yaml"
                            label={t("repoFile.copy")}
                            className="max-h-96"
                        />
                    </div>
                    <DialogFooter className="flex-wrap">
                        {page ? (
                            <a
                                href={page}
                                target="_blank"
                                rel="noreferrer"
                                className={buttonVariants()}
                            >
                                {t("repoFile.addOnGithub")}
                            </a>
                        ) : null}
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </SettingsCard>
    );
}
