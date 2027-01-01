"use client";

/** What can be done with one workflow: run it by hand, turn it on or off, read
 *  its file and copy its status badge. */

import { readPoll } from "@/lib/poll-fetch";
import { useState, useTransition } from "react";
import type { Read } from "@/lib/runners/actions-api";
import { CodeSurface } from "@/components/code-surface";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ProblemNote, useLive } from "@/app/(app)/apps/runners/live";
import { checkInputs, type DispatchInput } from "@/lib/runners/dispatch-inputs";
import type { DispatchForm, Locked, PinnableWorkflow } from "@/app/(app)/apps/runners/reads";
import { dispatchWorkflowAction, setWorkflowEnabledAction } from "@/app/(app)/apps/runners/manage-actions";
import {
    Button,
    ConfirmDeleteDialog,
    CopyButton,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Skeleton,
    Switch
} from "@polaris/ui";

/** The markdown GitHub's own "Create status badge" gives. */
export function badgeMarkdown(repo: string, workflow: { name: string; path: string }): string {
    const file = encodeURIComponent(workflow.path.split("/").pop() ?? "");
    const url = `https://github.com/${repo}/actions/workflows/${file}`;
    return `[![${workflow.name.replace(/[[\]\\\r\n]/g, "")}](${url}/badge.svg)](${url})`;
}

export function WorkflowTools({
    repo,
    workflow,
    changed
}: {
    repo: string;
    workflow: PinnableWorkflow;
    changed: () => void;
}) {
    const t = useTranslations("runners");
    const access = useLive<{ locked: Locked }>(
        `access:${repo}`,
        (signal) => readPoll<Read<{ locked: Locked }>>("/api/runners/access", { repo }, signal),
        () => null
    );
    const [open, setOpen] = useState<"run" | "file" | "off" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();
    const locked = access.data ? access.data.locked : "permission";
    const why = access.data?.locked ? t(`view.locked.${access.data.locked}`) : null;

    const enable = (enabled: boolean) => {
        setError(null);
        startTransition(async () => {
            const result = await setWorkflowEnabledAction({ repo, workflow: workflow.id, enabled });
            if (result.error) return setError(result.error);
            setOpen(null);
            changed();
        });
    };

    return (
        <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-1">
                <Button size="sm" disabled={locked !== null || !workflow.active} onClick={() => setOpen("run")}>
                    {t("view.manage.run")}
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    disabled={locked !== null || pending}
                    onClick={() => (workflow.active ? setOpen("off") : enable(true))}
                >
                    {t(workflow.active ? "view.manage.disable" : "view.manage.enable")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setOpen("file")}>
                    {t("view.manage.viewFile")}
                </Button>
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    {t("view.manage.badge")}
                    <CopyButton value={badgeMarkdown(repo, workflow)} label={t("view.manage.badge")} />
                </span>
            </div>
            {why ? <p className="text-xs text-muted-foreground">{why}</p> : null}
            {error && open !== "off" ? <p className="text-xs text-danger">{error}</p> : null}
            {open === "off" ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(next) => (next ? undefined : setOpen(null))}
                    name={workflow.name}
                    kind={t("view.filters.workflow")}
                    requireTyping={false}
                    title={t("view.manage.disable")}
                    question={t("view.manage.disableQuestion", { name: workflow.name })}
                    confirmLabel={t("view.manage.disable")}
                    pendingLabel={t("view.manage.disable")}
                    pending={pending}
                    error={error}
                    onConfirm={() => enable(false)}
                />
            ) : null}
            {open === "file" ? <FileDialog repo={repo} workflow={workflow} close={() => setOpen(null)} /> : null}
            {open === "run" ? <RunDialog repo={repo} workflow={workflow} close={() => setOpen(null)} /> : null}
        </div>
    );
}

type Props = { repo: string; workflow: PinnableWorkflow; close: () => void };

function FileDialog({ repo, workflow, close }: Props) {
    const live = useLive<string>(
        `file:${repo}:${workflow.path}`,
        (signal) => readPoll<Read<string>>("/api/runners/workflow-file", { repo, path: workflow.path }, signal),
        () => null
    );
    return (
        <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
            <DialogContent className="flex max-h-[85vh] max-w-3xl flex-col">
                <DialogHeader>
                    <DialogTitle className="truncate">{workflow.path}</DialogTitle>
                </DialogHeader>
                {live.data !== null ? (
                    <CodeSurface code={live.data} language="yaml" ariaLabel={workflow.path} />
                ) : live.problem ? (
                    <ProblemNote problem={live.problem} />
                ) : (
                    <Skeleton className="h-64 w-full" />
                )}
            </DialogContent>
        </Dialog>
    );
}

function RunDialog({ repo, workflow, close }: Props) {
    const t = useTranslations("runners");
    const [branch, setBranch] = useState("");
    const live = useLive<DispatchForm>(
        `dispatch:${repo}:${workflow.id}:${branch}`,
        (signal) =>
            readPoll<Read<DispatchForm>>(
                "/api/runners/dispatch-form",
                { repo, workflow: String(workflow.id), ref: branch },
                signal
            ),
        () => null
    );
    const [values, setValues] = useState<Record<string, string>>({});
    const [error, setError] = useState<string | null>(null);
    const [sent, setSent] = useState(false);
    const [pending, startTransition] = useTransition();
    const form = live.data;
    const wrong = form?.inputs ? checkInputs(form.inputs, values, form.environments) : {};

    const submit = () => {
        if (!form) return;
        setError(null);
        startTransition(async () => {
            const result = await dispatchWorkflowAction({ repo, workflow: workflow.id, ref: form.ref, inputs: values });
            if (result.error) setError(result.error);
            else setSent(true);
        });
    };

    const field = (input: DispatchInput) => {
        const value = values[input.name] ?? input.fallback;
        const set = (next: string) => setValues((now) => ({ ...now, [input.name]: next }));
        const options = input.type === "environment" ? (form?.environments ?? null) : input.options;
        if (input.type === "boolean") {
            return (
                <Switch
                    aria-label={input.name}
                    checked={value === "true"}
                    onChange={(next) => set(String(next))}
                />
            );
        }
        if ((input.type === "choice" || input.type === "environment") && options) {
            return (
                <Select
                    aria-label={input.name}
                    value={value}
                    onValueChange={set}
                    options={options.map((option) => ({ value: option, label: option }))}
                />
            );
        }
        return (
            <Input
                aria-label={input.name}
                inputMode={input.type === "number" ? "decimal" : undefined}
                value={value}
                onChange={(event) => set(event.target.value)}
            />
        );
    };

    return (
        <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
            <DialogContent className="max-h-[85vh] max-w-md overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("view.manage.runTitle", { name: workflow.name })}</DialogTitle>
                </DialogHeader>
                {sent ? (
                    <p role="status" className="text-sm">
                        {t("view.manage.started")}
                    </p>
                ) : !form ? (
                    live.problem ? (
                        <ProblemNote problem={live.problem} />
                    ) : (
                        <Skeleton className="h-32 w-full" />
                    )
                ) : (
                    <div className="flex flex-col gap-3">
                        <label className="flex flex-col gap-1 text-xs">
                            {t("view.filters.branch")}
                            <Select
                                aria-label={t("view.filters.branch")}
                                value={form.ref}
                                onValueChange={(next) => {
                                    setValues({});
                                    setBranch(next);
                                }}
                                options={form.branches.map((name) => ({ value: name, label: name }))}
                            />
                        </label>
                        {form.inputs === null ? (
                            <p className="text-sm text-muted-foreground">{t("view.manage.notByHand")}</p>
                        ) : (
                            form.inputs.map((input) => (
                                <div key={input.name} className="flex flex-col gap-1 text-xs">
                                    <span className="break-words font-medium">
                                        {input.required ? `${input.name} *` : input.name}
                                    </span>
                                    {input.description ? (
                                        <span className="break-words text-muted-foreground">{input.description}</span>
                                    ) : null}
                                    {field(input)}
                                    {wrong[input.name] ? (
                                        <span className="text-danger">
                                            {t(`view.manage.input.${wrong[input.name]!}`)}
                                        </span>
                                    ) : null}
                                </div>
                            ))
                        )}
                        {error ? <p className="text-sm text-danger">{error}</p> : null}
                        <Button
                            className="self-end"
                            disabled={pending || form.inputs === null || Object.keys(wrong).length > 0}
                            onClick={submit}
                        >
                            {t("view.manage.run")}
                        </Button>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
