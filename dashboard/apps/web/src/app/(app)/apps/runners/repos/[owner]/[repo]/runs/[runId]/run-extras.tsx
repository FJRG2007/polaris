"use client";

/** What a run left behind: a job's annotations and the run's artifacts. */

import { formatBytes } from "@polaris/core";
import { readPoll } from "@/lib/poll-fetch";
import { useState, useTransition } from "react";
import { Download, Trash2 } from "lucide-react";
import type { Read } from "@/lib/runners/actions-api";
import type { Locked } from "@/app/(app)/apps/runners/reads";
import { startDownload } from "@/lib/drive/downloads";
import { useDisplayFormat } from "@/components/display-format";
import { Badge, Button, ConfirmDeleteDialog } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Annotation, Artifact } from "@/lib/runners/run-extras";
import { ProblemNote, useLive } from "@/app/(app)/apps/runners/live";
import { deleteArtifactAction } from "@/app/(app)/apps/runners/manage-actions";

export function Annotations({ repo, jobId }: { repo: string; jobId: number }) {
    const t = useTranslations("runners");
    const live = useLive<Annotation[]>(
        `annotations:${repo}:${jobId}`,
        (signal) => readPoll<Read<Annotation[]>>("/api/runners/annotations", { repo, job: String(jobId) }, signal),
        () => null
    );
    if (!live.data?.length) return <ProblemNote problem={live.problem} />;
    return (
        <div className="flex flex-col gap-1">
            <h3 className="text-xs font-medium">{t("view.run.annotations")}</h3>
            <ul className="flex max-h-64 flex-col divide-y divide-border overflow-y-auto overscroll-contain rounded-lg border border-border">
                {live.data.map((entry, index) => (
                    <li key={index} className="flex min-w-0 items-start gap-2 px-3 py-1.5 text-xs">
                        <Badge variant={entry.level === "failure" ? "danger" : "neutral"}>
                            {t(
                                entry.level === "failure"
                                    ? "view.log.error"
                                    : entry.level === "warning"
                                      ? "view.log.warning"
                                      : "view.run.notice"
                            )}
                        </Badge>
                        <span className="min-w-0 flex-1 break-words">
                            {entry.title ? <span className="block font-medium">{entry.title}</span> : null}
                            <span className="block whitespace-pre-wrap">{entry.message}</span>
                            <span className="block font-mono text-muted-foreground">{`${entry.path}:${entry.line}`}</span>
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}

export function Artifacts({
    repo,
    runId,
    finished,
    locked
}: {
    repo: string;
    runId: number;
    finished: boolean;
    locked: Locked;
}) {
    const t = useTranslations("runners");
    const format = useDisplayFormat();
    const live = useLive<Artifact[]>(
        `artifacts:${repo}:${runId}:${finished}`,
        (signal) => readPoll<Read<Artifact[]>>("/api/runners/artifacts", { repo, run: String(runId) }, signal),
        () => (finished ? null : 30_000)
    );
    const [asking, setAsking] = useState<Artifact | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    if (!live.data?.length) return <ProblemNote problem={live.problem} />;

    function remove(artifact: Artifact) {
        setError(null);
        startTransition(async () => {
            const result = await deleteArtifactAction({ repo, artifact: artifact.id });
            if (result.error) return setError(result.error);
            setAsking(null);
            live.refresh();
        });
    }

    return (
        <section className="flex flex-col gap-1">
            <h2 className="text-sm font-medium">{t("view.run.artifacts")}</h2>
            <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                {live.data.map((artifact) => (
                    <li key={artifact.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs">
                        <span className="min-w-0 flex-1 basis-48 truncate" title={artifact.name}>
                            {artifact.name}
                        </span>
                        <span className="tabular-nums text-muted-foreground">{formatBytes(artifact.size)}</span>
                        <span className="text-muted-foreground">
                            {artifact.expired
                                ? t("view.run.expired")
                                : artifact.expiresAt
                                  ? t("view.run.expires", { date: format.dateTime(artifact.expiresAt) })
                                  : ""}
                        </span>
                        {artifact.expired ? null : (
                            <Button asChild size="icon-sm" variant="ghost">
                                <a
                                    href={`/api/runners/artifact?${new URLSearchParams({ repo, artifact: String(artifact.id) })}`}
                                    download
                                    onClick={(event) => {
                                        event.preventDefault();
                                        startDownload(event.currentTarget.href, `${artifact.name}.zip`);
                                    }}
                                    aria-label={t("view.log.download")}
                                    title={t("view.log.download")}
                                >
                                    <Download className="size-4" />
                                </a>
                            </Button>
                        )}
                        <Button
                            size="icon-sm"
                            variant="ghost"
                            disabled={locked !== null}
                            aria-label={t("view.manage.deleteArtifact")}
                            title={locked ? t(`view.locked.${locked}`) : t("view.manage.deleteArtifact")}
                            onClick={() => {
                                setError(null);
                                setAsking(artifact);
                            }}
                        >
                            <Trash2 className="size-4" />
                        </Button>
                    </li>
                ))}
            </ul>
            {asking ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setAsking(null))}
                    name={asking.name}
                    kind={t("view.manage.artifactKind")}
                    requireTyping={false}
                    pending={pending}
                    error={error}
                    onConfirm={() => remove(asking)}
                />
            ) : null}
        </section>
    );
}
