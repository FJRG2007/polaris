"use client";

/**
 * What a repository's reviews remember: replies suggested as guidance, the
 * guidance confirmed, and the findings dismissed, each editable and removable.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Input, Skeleton, Textarea, cn, settingType } from "@polaris/ui";
import {
    changeReviewMemoryAction,
    readReviewMemoryAction,
    type MemoryView
} from "./review-memory-actions";

export type MemoryTarget = { repoId: string } | { projectId: number };

const GUIDANCE_MAX = 800;
const REASON_MAX = 500;

export function ReviewMemory({ target, canManage }: { target: MemoryTarget; canManage: boolean }) {
    const t = useTranslations("polar");
    const [view, setView] = useState<MemoryView | null>(null);
    const [page, setPage] = useState(1);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const key = JSON.stringify(target);

    const load = useCallback(async () => {
        const answer = await readReviewMemoryAction({ target: JSON.parse(key), page }).catch(
            () => ({ error: t("codeReview.memory.errors.failed") })
        );
        if ("error" in answer) return setError(answer.error);
        setError(null);
        setView(answer.memory);
    }, [key, page, t]);

    useEffect(() => {
        void load();
    }, [load]);

    const change = async (input: { kind: string; id: string; text?: string }) => {
        setBusy(true);
        setError(null);
        const answer = await changeReviewMemoryAction(input).catch(() => ({
            error: t("codeReview.memory.errors.failed")
        }));
        setBusy(false);
        if (answer.error) return setError(answer.error);
        await load();
    };

    return (
        <section className="flex min-w-0 flex-col gap-3" aria-label={t("codeReview.memory.title")}>
            <div className="flex min-w-0 flex-col gap-1">
                <h3 className={cn(settingType.body, "font-medium")}>
                    {t("codeReview.memory.title")}
                </h3>
                <p className={settingType.hint}>{t("codeReview.memory.intro")}</p>
            </div>
            {error ? (
                <div className="flex flex-wrap items-center gap-2" role="alert">
                    <p className={settingType.error}>{error}</p>
                    <Button size="sm" variant="secondary" onClick={() => void load()}>
                        {t("codeReview.memory.retry")}
                    </Button>
                </div>
            ) : null}
            {!view ? (
                error ? null : (
                    <Skeleton className="h-24 w-full" />
                )
            ) : view.suggestions.length + view.saved.length + view.dismissed.length === 0 ? (
                <p className={cn(settingType.hint, "rounded-md border border-border p-3")}>
                    {t("codeReview.memory.empty")}
                </p>
            ) : (
                <>
                    {view.suggestions.length > 0 ? (
                        <Group title={t("codeReview.memory.suggestions")}>
                            {view.suggestions.map((row) => (
                                <Suggestion
                                    key={row.id}
                                    row={row}
                                    canManage={canManage}
                                    busy={busy}
                                    onSave={(text) =>
                                        void change({ kind: "save", id: row.id, text })
                                    }
                                    onIgnore={() => void change({ kind: "ignore", id: row.id })}
                                />
                            ))}
                        </Group>
                    ) : null}
                    {view.saved.length > 0 ? (
                        <Group title={t("codeReview.memory.saved")}>
                            {view.saved.map((row) => (
                                <Editable
                                    key={row.id}
                                    value={row.text}
                                    max={GUIDANCE_MAX}
                                    label={t("codeReview.memory.guidanceLabel")}
                                    canManage={canManage}
                                    busy={busy}
                                    required
                                    onSave={(text) =>
                                        void change({ kind: "save", id: row.id, text })
                                    }
                                    removeLabel={t("codeReview.memory.remove")}
                                    onRemove={() => void change({ kind: "ignore", id: row.id })}
                                />
                            ))}
                        </Group>
                    ) : null}
                    {view.dismissed.length > 0 ? (
                        <Group title={t("codeReview.memory.dismissed")}>
                            {view.dismissed.map((row) => (
                                <li key={row.id} className="flex min-w-0 flex-col gap-2 p-3">
                                    <Heading
                                        title={row.title}
                                        path={row.path}
                                        prNumber={row.prNumber}
                                    />
                                    <Editable
                                        bare
                                        value={row.reason}
                                        max={REASON_MAX}
                                        label={t("codeReview.memory.reasonLabel")}
                                        canManage={canManage}
                                        busy={busy}
                                        onSave={(text) =>
                                            void change({ kind: "reason", id: row.id, text })
                                        }
                                        removeLabel={t("codeReview.memory.restore")}
                                        onRemove={() =>
                                            void change({ kind: "restore", id: row.id })
                                        }
                                    />
                                </li>
                            ))}
                        </Group>
                    ) : null}
                    {view.pages > 1 ? (
                        <div className="flex flex-wrap items-center justify-end gap-2">
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={page <= 1}
                                onClick={() => setPage(page - 1)}
                            >
                                {t("codeReview.memory.previous")}
                            </Button>
                            <span className={settingType.hint}>
                                {t("codeReview.memory.pageOf", { page, pages: view.pages })}
                            </span>
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={page >= view.pages}
                                onClick={() => setPage(page + 1)}
                            >
                                {t("codeReview.memory.next")}
                            </Button>
                        </div>
                    ) : null}
                </>
            )}
        </section>
    );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <h4 className={cn(settingType.small, "font-medium text-muted-foreground")}>{title}</h4>
            <ul className="min-w-0 divide-y divide-border rounded-md border border-border">
                {children}
            </ul>
        </div>
    );
}

function Heading({ title, path, prNumber }: { title: string; path: string; prNumber: number }) {
    const t = useTranslations("polar");
    return (
        <div className="flex min-w-0 flex-col">
            <span className={cn(settingType.body, "break-words font-medium")}>{title || path}</span>
            <span className={cn(settingType.hint, "truncate")} title={path}>
                {t("codeReview.memory.where", { path, number: prNumber })}
            </span>
        </div>
    );
}

function Suggestion({
    row,
    canManage,
    busy,
    onSave,
    onIgnore
}: {
    row: MemoryView["suggestions"][number];
    canManage: boolean;
    busy: boolean;
    onSave: (text: string) => void;
    onIgnore: () => void;
}) {
    const t = useTranslations("polar");
    const [text, setText] = useState(row.reply.slice(0, GUIDANCE_MAX));
    return (
        <li className="flex min-w-0 flex-col gap-2 p-3">
            <Heading title={row.title} path={row.path} prNumber={row.prNumber} />
            <p className={cn(settingType.hint, "break-words")}>
                {t("codeReview.memory.replied", { author: row.author })}
            </p>
            <Textarea
                rows={2}
                value={text}
                maxLength={GUIDANCE_MAX}
                disabled={!canManage}
                aria-label={t("codeReview.memory.guidanceLabel")}
                onChange={(event) => setText(event.target.value)}
            />
            {canManage ? (
                <div className="flex flex-wrap justify-end gap-2">
                    <Button size="sm" variant="ghost" disabled={busy} onClick={onIgnore}>
                        {t("codeReview.memory.ignore")}
                    </Button>
                    <Button size="sm" disabled={busy || !text.trim()} onClick={() => onSave(text)}>
                        {t("codeReview.memory.confirm")}
                    </Button>
                </div>
            ) : null}
        </li>
    );
}

/** One line of text that can be rewritten, with its removal beside it. */
function Editable({
    value,
    max,
    label,
    canManage,
    busy,
    required,
    bare,
    removeLabel,
    onSave,
    onRemove
}: {
    value: string;
    max: number;
    label: string;
    canManage: boolean;
    busy: boolean;
    required?: boolean;
    bare?: boolean;
    removeLabel: string;
    onSave: (text: string) => void;
    onRemove: () => void;
}) {
    const t = useTranslations("polar");
    const [text, setText] = useState(value);
    useEffect(() => setText(value), [value]);
    const dirty = text.trim() !== value.trim() && (!required || text.trim() !== "");
    const body = (
        <form
            className="flex min-w-0 flex-wrap items-center gap-2"
            onSubmit={(event) => {
                event.preventDefault();
                if (dirty) onSave(text);
            }}
        >
            <Input
                className="min-w-0 flex-1 basis-56"
                value={text}
                maxLength={max}
                disabled={!canManage}
                placeholder={label}
                aria-label={label}
                onChange={(event) => setText(event.target.value)}
            />
            {canManage ? (
                <div className="ms-auto flex gap-2">
                    {dirty ? (
                        <Button type="submit" size="sm" disabled={busy}>
                            {t("codeReview.memory.save")}
                        </Button>
                    ) : null}
                    <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={onRemove}
                    >
                        {removeLabel}
                    </Button>
                </div>
            ) : null}
        </form>
    );
    return bare ? body : <li className="min-w-0 p-3">{body}</li>;
}
