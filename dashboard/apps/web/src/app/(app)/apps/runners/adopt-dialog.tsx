"use client";

/**
 * The consent step for changing a repository's workflows: which jobs move, the
 * exact lines that change, and a pull request rather than a push.
 */

import { useState } from "react";
import { lineDiff } from "@/lib/runners/line-diff";
import type { NamespaceKey } from "@/lib/i18n/types";
import { PICK_FILES } from "@/lib/runners/pick-files";
import { adoptWorkflow } from "@/lib/runners/adopt-workflow";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { openAdoptionAction, previewAdoptionAction, type AdoptionPreview } from "./ci-actions";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
    Skeleton,
    cn,
    useResetOnOpen
} from "@polaris/ui";

export function AdoptDialog({ repo }: { repo: string }) {
    const t = useTranslations("runners");
    const [open, setOpen] = useState(false);
    const [workflows, setWorkflows] = useState<AdoptionPreview[] | null>(null);
    const [off, setOff] = useState<Set<string>>(new Set());
    const [error, setError] = useState<string | null>(null);
    const [url, setUrl] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    // Last time's choices never carry into the next opening.
    useResetOnOpen(open, () => setOff(new Set()));

    async function load() {
        setWorkflows(null);
        setOff(new Set());
        setError(null);
        setUrl(null);
        const result = await previewAdoptionAction(repo);
        if (result.error) setError(result.error);
        setWorkflows(result.workflows ?? []);
    }

    const jobsOf = (workflow: AdoptionPreview) =>
        workflow.eligible.filter((job) => !off.has(`${workflow.file}/${job}`));
    const offered = (workflows ?? []).filter((workflow) => workflow.eligible.length > 0 || workflow.skipped.length > 0);
    const chosen = offered
        .map((workflow) => ({ file: workflow.file, jobs: jobsOf(workflow) }))
        .filter((entry) => entry.jobs.length > 0);

    async function send() {
        setSending(true);
        setError(null);
        const result = await openAdoptionAction({ repo, workflows: chosen });
        setSending(false);
        if (result.error) setError(result.error);
        else setUrl(result.url ?? null);
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (next) void load();
            }}
        >
            <DialogTrigger asChild>
                <Button size="sm" variant="secondary">
                    {t("ci.addToWorkflows")}
                </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("ci.adoptTitle", { repo })}</DialogTitle>
                    <DialogDescription>{t("ci.adoptIntro")}</DialogDescription>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    {workflows === null ? (
                        <>
                            <Skeleton className="h-5 w-48" />
                            <Skeleton className="h-24 w-full" />
                        </>
                    ) : offered.length === 0 && !error ? (
                        <p className="text-sm text-muted-foreground">{t("ci.noWorkflows")}</p>
                    ) : (
                        offered.map((workflow) => (
                            <section key={workflow.file} className="flex min-w-0 flex-col gap-2">
                                <h3 className="break-all font-mono text-xs font-medium">{workflow.file}</h3>
                                {workflow.eligible.map((job) => {
                                    const id = `${workflow.file}/${job}`;
                                    return (
                                        <label key={job} className="flex items-center gap-2 text-sm">
                                            <Checkbox
                                                checked={!off.has(id)}
                                                onChange={() =>
                                                    setOff((current) => {
                                                        const next = new Set(current);
                                                        if (!next.delete(id)) next.add(id);
                                                        return next;
                                                    })
                                                }
                                            />
                                            <span className="min-w-0 break-all">{job}</span>
                                        </label>
                                    );
                                })}
                                {workflow.skipped.map((entry) => (
                                    <p key={entry.job} className="text-xs text-muted-foreground">
                                        {t(`ci.skipped.${entry.reason}` as NamespaceKey<"runners">, { job: entry.job })}
                                    </p>
                                ))}
                                <Diff before={workflow.text} after={adoptWorkflow(workflow.text, jobsOf(workflow))} />
                            </section>
                        ))
                    )}
                    {chosen.length > 0 ? (
                        <p className="text-xs text-muted-foreground">
                            {t("ci.alsoAdds", { files: PICK_FILES.map((file) => file.path).join(", ") })}
                        </p>
                    ) : null}
                    {error ? <p className="text-sm text-danger">{error}</p> : null}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        {url ? (
                            <Button asChild size="sm">
                                <a href={url} target="_blank" rel="noreferrer noopener">
                                    {t("ci.openPull")}
                                </a>
                            </Button>
                        ) : (
                            <Button size="sm" disabled={sending || chosen.length === 0} onClick={() => void send()}>
                                {sending ? t("ci.opening") : t("ci.createPull")}
                            </Button>
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function Diff({ before, after }: { before: string; after: string }) {
    if (before === after) return null;
    return (
        <pre className="max-h-64 overflow-auto overscroll-contain rounded-md border border-border bg-background p-2 font-mono text-xs">
            {lineDiff(before, after).map((line, index) => (
                <div
                    key={index}
                    className={cn(
                        line.kind === "added" && "bg-success-soft",
                        line.kind === "removed" && "bg-danger-soft",
                        (line.kind === "same" || line.kind === "gap") && "text-muted-foreground"
                    )}
                >
                    {line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  "}
                    {line.text}
                </div>
            ))}
        </pre>
    );
}
