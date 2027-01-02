"use client";

/**
 * Polar settings > Rules > External checks: the company's own services that are
 * asked before a message, a tool call or an answer goes on, and what they
 * refused.
 */

import { useDisplayFormat } from "@/components/display-format";
import { CheckEditor } from "./check-editor";
import { CopyButton } from "@/components/copy-button";
import type { ScopeInput } from "@/lib/polar/rules/access";
import type { CheckView } from "@/lib/polar/checkpoints/store";
import type { CheckMode } from "@/lib/polar/checkpoints/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as actions from "@/app/(app)/polar/settings/checks-actions";
import type { CheckEventView } from "@/lib/polar/checkpoints/events";
import { KeyRound, MoreHorizontal, Pencil, Trash2, Webhook } from "lucide-react";
import {
    Badge,
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    Input,
    Select,
    settingType,
    Skeleton
} from "@polaris/ui";

const KNOWN = ["refused", "timeout", "network", "http", "unreadable", "too_large", "paused"] as const;
type Failure = (typeof KNOWN)[number];

export function ChecksPanel({ scope, readOnly }: { scope: ScopeInput; readOnly: boolean }) {
    const t = useTranslations("polar");
    const [page, setPage] = useState<actions.ChecksPage | null>(null);
    const [failed, setFailed] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState<CheckView | "new" | null>(null);
    const [deleting, setDeleting] = useState<CheckView | null>(null);
    const [rotating, setRotating] = useState<CheckView | null>(null);
    const [pending, setPending] = useState(false);
    const [secret, setSecret] = useState<string | null>(null);
    const [tests, setTests] = useState<Record<string, actions.CheckTest | "running">>({});

    const asked = useRef(0);
    const load = useCallback(async () => {
        const turn = ++asked.current;
        const answer = await actions.checksPageAction(scope).catch(() => null);
        if (turn !== asked.current) return;
        setFailed(!answer?.ok);
        if (answer?.ok) setPage(answer.value);
    }, [scope]);
    useEffect(() => {
        void load();
    }, [load]);

    /** The words for why an address gave no verdict. */
    const why = (failure: string, status: number | string | null): string =>
        t(`rules.checks.failures.${KNOWN.includes(failure as Failure) ? (failure as Failure) : "network"}`, {
            status: status ?? ""
        });

    const setMode = async (check: CheckView, mode: CheckMode) => {
        const before = page;
        if (!before) return;
        setPage({ ...before, checks: before.checks.map((entry) => (entry.id === check.id ? { ...entry, mode } : entry)) });
        const { id, host: _host, headerNames: _names, ...rest } = check;
        const answer = await actions
            .saveCheckAction(scope, id, { ...rest, mode, url: null, headers: null })
            .catch(() => null);
        const saved = answer?.ok && answer.value.saved;
        setError(saved ? null : t(`rules.errors.${answer && !answer.ok ? answer.error : "failed"}`));
        if (!saved) setPage(before);
    };

    const test = async (check: CheckView) => {
        setTests((current) => ({ ...current, [check.id]: "running" }));
        const answer = await actions.testCheckAction(scope, check.id).catch(() => null);
        setTests((current) => {
            const { [check.id]: _done, ...rest } = current;
            return answer?.ok ? { ...rest, [check.id]: answer.value } : rest;
        });
        setError(answer?.ok ? null : t(`rules.errors.${answer?.error ?? "failed"}`));
    };

    const said = (result: actions.CheckTest): string =>
        result.answered
            ? t(result.allowed ? "rules.checks.test.allowed" : "rules.checks.test.denied", { ms: result.ms })
            : t("rules.checks.test.failed", { reason: why(result.failure, result.status) });

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1 basis-64">
                    <p className={`${settingType.body} text-muted-foreground`}>{t("rules.checks.intro")}</p>
                    <p className={settingType.hint}>{t("rules.checks.scope")}</p>
                </div>
                <Button size="sm" disabled={readOnly || !page} onClick={() => setEditing("new")}>
                    {t("rules.checks.new")}
                </Button>
            </div>
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {failed ? (
                <p className="flex flex-wrap items-center gap-2 text-danger">
                    <span className={settingType.error}>{t("rules.loadFailed")}</span>
                    <Button variant="outline" size="sm" onClick={() => void load()}>
                        {t("rules.retry")}
                    </Button>
                </p>
            ) : null}
            {!page && !failed ? <Skeleton className="h-24 w-full" /> : null}
            {page?.checks.length === 0 ? (
                <EmptyState
                    icon={<Webhook className="size-5" />}
                    title={t("rules.checks.empty.title")}
                    description={t("rules.checks.empty.body")}
                />
            ) : null}
            {page?.checks.length ? (
                <ul className="flex min-w-0 flex-col gap-2">
                    {page.checks.map((check) => {
                        const result = tests[check.id];
                        return (
                            <li
                                key={check.id}
                                className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-2.5"
                            >
                                <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5">
                                    <span className={`truncate ${settingType.title}`} title={check.name}>
                                        {check.name}
                                    </span>
                                    <span className={`min-w-0 break-words ${settingType.hint}`}>
                                        {[
                                            check.host,
                                            check.phases.map((phase) => t(`rules.checks.phase.${phase}`)).join(", ")
                                        ].join(" · ")}
                                    </span>
                                    {result && result !== "running" ? (
                                        <span
                                            role="status"
                                            className={result.answered ? settingType.hint : settingType.error}
                                        >
                                            {said(result)}
                                        </span>
                                    ) : null}
                                </div>
                                <div className="ms-auto flex flex-wrap items-center gap-1">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={readOnly || result === "running"}
                                        onClick={() => void test(check)}
                                    >
                                        {t("rules.checks.test.run")}
                                    </Button>
                                    <Select
                                        className="w-36"
                                        value={check.mode}
                                        disabled={readOnly}
                                        aria-label={t("rules.checks.row.mode", { name: check.name })}
                                        onValueChange={(mode) => void setMode(check, mode as CheckMode)}
                                        options={(["on", "monitor", "off"] as const).map((value) => ({
                                            value,
                                            label: t(`rules.modes.${value}`)
                                        }))}
                                    />
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                disabled={readOnly}
                                                aria-label={t("rules.checks.row.menu", { name: check.name })}
                                            >
                                                <MoreHorizontal className="size-4" />
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="end">
                                            <DropdownMenuItem onSelect={() => setEditing(check)}>
                                                <Pencil className="size-4" />
                                                {t("rules.checks.row.edit")}
                                            </DropdownMenuItem>
                                            <DropdownMenuItem onSelect={() => setRotating(check)}>
                                                <KeyRound className="size-4" />
                                                {t("rules.checks.secret.rotate")}
                                            </DropdownMenuItem>
                                            <DropdownMenuItem className="text-danger" onSelect={() => setDeleting(check)}>
                                                <Trash2 className="size-4" />
                                                {t("rules.checks.row.delete")}
                                            </DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                </div>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
            {page?.checks.length ? <CheckLog scope={scope} why={why} /> : null}
            {editing && page ? (
                <CheckEditor
                    scope={scope}
                    teams={page.teams}
                    existing={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                    onSaved={(fresh) => {
                        setEditing(null);
                        setSecret(fresh);
                        setError(null);
                        void load();
                    }}
                />
            ) : null}
            {deleting ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => !open && setDeleting(null)}
                    name={deleting.name}
                    kind={t("rules.checks.delete.kind")}
                    title={t("rules.checks.delete.title", { name: deleting.name })}
                    note={t("rules.checks.delete.body")}
                    requireTyping={false}
                    pending={pending}
                    onConfirm={async () => {
                        setPending(true);
                        const answer = await actions.deleteCheckAction(scope, deleting.id).catch(() => null);
                        setPending(false);
                        setDeleting(null);
                        setError(answer?.ok ? null : t(`rules.errors.${answer?.error ?? "failed"}`));
                        void load();
                    }}
                />
            ) : null}
            {rotating ? (
                <Dialog open onOpenChange={(open) => !open && !pending && setRotating(null)}>
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>{t("rules.checks.secret.confirmTitle")}</DialogTitle>
                            <DialogDescription>{t("rules.checks.secret.confirmBody")}</DialogDescription>
                        </DialogHeader>
                        <DialogFooter>
                            <Button variant="ghost" disabled={pending} onClick={() => setRotating(null)}>
                                {t("rules.checks.cancel")}
                            </Button>
                            <Button
                                disabled={pending}
                                onClick={async () => {
                                    setPending(true);
                                    const answer = await actions.rotateCheckSecretAction(scope, rotating.id).catch(() => null);
                                    setPending(false);
                                    setRotating(null);
                                    if (answer?.ok) setSecret(answer.value);
                                    setError(answer?.ok ? null : t(`rules.errors.${answer?.error ?? "failed"}`));
                                }}
                            >
                                {t("rules.checks.secret.rotate")}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
            {secret ? (
                <Dialog open onOpenChange={(open) => !open && setSecret(null)}>
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>{t("rules.checks.secret.title")}</DialogTitle>
                            <DialogDescription>{t("rules.checks.secret.body")}</DialogDescription>
                        </DialogHeader>
                        <div className="flex min-w-0 items-center gap-2">
                            <Input readOnly value={secret} className="min-w-0 flex-1" aria-label={t("rules.checks.secret.title")} />
                            <CopyButton value={secret} />
                        </div>
                        <DialogFooter>
                            <Button onClick={() => setSecret(null)}>{t("rules.checks.secret.done")}</Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            ) : null}
        </div>
    );
}

/** What was refused or went unanswered, newest first, a page at a time. */
function CheckLog({ scope, why }: { scope: ScopeInput; why: (failure: string, status: string | null) => string }) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const [rows, setRows] = useState<CheckEventView[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const load = useCallback(
        async (cursor?: string) => {
            const answer = await actions.checkEventsAction(scope, cursor ? { cursor } : {}).catch(() => null);
            setFailed(!answer?.ok);
            if (!answer?.ok) return;
            setRows((current) => (cursor ? [...(current ?? []), ...answer.value.rows] : answer.value.rows));
            setNext(answer.value.next);
        },
        [scope]
    );
    useEffect(() => {
        void load();
    }, [load]);

    const detail = (row: CheckEventView): string => {
        if (row.result === "denied") return row.detail;
        const [failure = "", status = null] = row.detail.split(" ");
        const reason = why(failure, status);
        return reason.charAt(0).toLocaleUpperCase() + reason.slice(1);
    };

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <h2 className={settingType.title}>{t("rules.checks.log.title")}</h2>
            {failed ? (
                <p className="flex flex-wrap items-center gap-2">
                    <span className={settingType.error}>{t("rules.loadFailed")}</span>
                    <Button variant="outline" size="sm" onClick={() => void load()}>
                        {t("rules.retry")}
                    </Button>
                </p>
            ) : null}
            {rows === null && !failed ? <Skeleton className="h-16 w-full" /> : null}
            {rows?.length === 0 ? <p className={settingType.hint}>{t("rules.checks.log.empty")}</p> : null}
            {rows?.length ? (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                    {rows.map((row) => (
                        <li key={row.id} className="flex min-w-0 flex-col gap-1 p-2.5">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <span className={`min-w-0 truncate ${settingType.title}`} title={row.checkName}>
                                    {row.checkName}
                                </span>
                                <Badge variant={row.result === "denied" ? "danger" : "warning"}>
                                    {t(row.result === "denied" ? "rules.checks.log.denied" : "rules.checks.log.failed")}
                                </Badge>
                                {row.watching ? <Badge>{t("rules.log.watched")}</Badge> : null}
                            </div>
                            {detail(row) ? (
                                <p className={`min-w-0 break-words text-muted-foreground ${settingType.body}`}>{detail(row)}</p>
                            ) : null}
                            <p className={`min-w-0 break-words ${settingType.hint}`}>
                                {[
                                    display.dateTime(row.at),
                                    row.person,
                                    t(`rules.checks.phase.${row.phase}` as never),
                                    [row.provider, row.model].filter(Boolean).join("/"),
                                    row.reference ? t("rules.checks.log.reference", { id: row.reference }) : ""
                                ]
                                    .filter(Boolean)
                                    .join(" · ")}
                            </p>
                        </li>
                    ))}
                </ul>
            ) : null}
            {next ? (
                <Button variant="outline" size="sm" className="self-start" onClick={() => void load(next)}>
                    {t("rules.log.more")}
                </Button>
            ) : null}
        </section>
    );
}
