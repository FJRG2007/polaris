"use client";

/**
 * A pull request's files and checks under its description, each read when it is
 * opened. A line's number opens a comment on that line.
 */

import * as ui from "@polaris/ui";
import { readPoll } from "@/lib/poll-fetch";
import { useEffect, useState } from "react";
import type { CheckRow } from "@/lib/polar/issues/pulls";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { patchRows, type ChangedFile, type PatchRow } from "@/lib/polar/issues/patch";

/** Rows of one file drawn; the rest is read on the host. */
const ROWS = 1500;

export interface LinePlace {
    readonly path: string;
    readonly oldPath: string;
    readonly before: number | null;
    readonly after: number | null;
}

function usePart<T>(source: string, number: number, part: "files" | "checks", turn: string) {
    const [value, setValue] = useState<T | "failed" | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        readPoll<T | { error: string }>(
            "/api/polar/issues",
            { source, number: String(number), kind: "pull", part },
            controller.signal
        )
            .then((answer) =>
                setValue(answer && typeof answer === "object" && "error" in answer ? "failed" : (answer as T))
            )
            .catch(() => !controller.signal.aborted && setValue("failed"));
        return () => controller.abort();
    }, [source, number, part, turn]);
    return value;
}

export function PullParts({
    source,
    number,
    sha,
    actsAs,
    onComment
}: {
    source: string;
    number: number;
    /** The commit shown; read again when it moves. */
    sha: string;
    /** Who a comment is made as, in a sentence; null where none can be made. */
    actsAs: string | null;
    onComment: (place: LinePlace, body: string) => Promise<boolean>;
}) {
    const t = useTranslations("polar");
    const [shown, setShown] = useState<"files" | "checks" | null>(null);
    return (
        <section className="space-y-2">
            <div className="flex flex-wrap gap-2">
                {(["files", "checks"] as const).map((each) => (
                    <ui.Button
                        key={each}
                        size="sm"
                        variant={shown === each ? "outline" : "ghost"}
                        aria-expanded={shown === each}
                        className="[@media(pointer:coarse)]:h-11"
                        onClick={() => setShown(shown === each ? null : each)}
                    >
                        {t(`issues.pulls.${each}`)}
                    </ui.Button>
                ))}
            </div>
            {shown === "files" ? (
                <Files source={source} number={number} sha={sha} actsAs={actsAs} onComment={onComment} />
            ) : shown === "checks" ? (
                <Checks source={source} number={number} sha={sha} />
            ) : null}
        </section>
    );
}

function Waiting({ value }: { value: "failed" | null }) {
    const t = useTranslations("polar");
    return value === "failed" ? (
        <p role="alert" className="text-[0.8125rem] text-muted-foreground">
            {t("issues.pulls.unread")}
        </p>
    ) : (
        <ui.Skeleton className="h-16 w-full" />
    );
}

function Checks({ source, number, sha }: { source: string; number: number; sha: string }) {
    const t = useTranslations("polar");
    const value = usePart<{ checks: readonly CheckRow[] }>(source, number, "checks", sha);
    if (value === null || value === "failed") return <Waiting value={value} />;
    if (!value.checks.length)
        return <p className="text-[0.8125rem] text-muted-foreground">{t("issues.pulls.noChecks")}</p>;
    return (
        <ul className="space-y-1">
            {value.checks.map((check, index) => (
                <li key={index} className="flex min-w-0 items-center gap-2 text-[0.8125rem]">
                    <span
                        className={ui.cn(
                            "shrink-0 text-xs",
                            check.state === "failed"
                                ? "text-danger-ink"
                                : check.state === "passed"
                                  ? "text-success-ink"
                                  : "text-warning-ink"
                        )}
                    >
                        {t(`issues.pulls.check.${check.state}`)}
                    </span>
                    {check.url ? (
                        <a
                            href={check.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-w-0 truncate hover:underline"
                        >
                            {check.name}
                        </a>
                    ) : (
                        <span className="min-w-0 truncate" title={check.name}>
                            {check.name}
                        </span>
                    )}
                </li>
            ))}
        </ul>
    );
}

function Files({
    source,
    number,
    sha,
    actsAs,
    onComment
}: {
    source: string;
    number: number;
    sha: string;
    actsAs: string | null;
    onComment: (place: LinePlace, body: string) => Promise<boolean>;
}) {
    const t = useTranslations("polar");
    const value = usePart<{ files: readonly ChangedFile[]; more: boolean }>(
        source,
        number,
        "files",
        sha
    );
    const [open, setOpen] = useState("");
    if (value === null || value === "failed") return <Waiting value={value} />;
    return (
        <div className="space-y-1">
            {value.files.map((file) => (
                <div key={file.path} className="rounded-md border border-border">
                    <button
                        type="button"
                        aria-expanded={open === file.path}
                        onClick={() => setOpen(open === file.path ? "" : file.path)}
                        className="block min-h-6 w-full break-all px-2 py-1 text-start font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
                    >
                        {file.oldPath === file.path ? file.path : `${file.oldPath} -> ${file.path}`}
                    </button>
                    {open === file.path ? (
                        <Patch file={file} actsAs={actsAs} onComment={onComment} />
                    ) : null}
                </div>
            ))}
            {value.more ? (
                <p className="text-xs text-muted-foreground">{t("issues.pulls.moreFiles")}</p>
            ) : null}
        </div>
    );
}

function Patch({
    file,
    actsAs,
    onComment
}: {
    file: ChangedFile;
    actsAs: string | null;
    onComment: (place: LinePlace, body: string) => Promise<boolean>;
}) {
    const t = useTranslations("polar");
    const [at, setAt] = useState<number | null>(null);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const rows = patchRows(file.patch);
    if (!rows.length)
        return <p className="px-2 pb-2 text-xs text-muted-foreground">{t("issues.pulls.noPatch")}</p>;
    const send = async (row: PatchRow) => {
        if (busy || !draft.trim()) return;
        setBusy(true);
        const done = await onComment(
            { path: file.path, oldPath: file.oldPath, before: row.old, after: row.new },
            draft
        );
        setBusy(false);
        if (!done) return;
        setDraft("");
        setAt(null);
    };
    return (
        <div className="overflow-x-auto overscroll-contain border-t border-border font-mono text-xs leading-5">
            {rows.slice(0, ROWS).map((row, index) => (
                <div key={index}>
                    <div
                        className={ui.cn(
                            "flex min-w-max",
                            row.kind === "add" && "bg-success-soft",
                            row.kind === "del" && "bg-danger-soft",
                            (row.kind === "hunk" || row.kind === "note") && "text-muted-foreground"
                        )}
                    >
                        {actsAs && (row.old !== null || row.new !== null) ? (
                            <button
                                type="button"
                                aria-label={t("issues.pulls.commentLine", {
                                    line: row.new ?? row.old ?? 0
                                })}
                                aria-expanded={at === index}
                                onClick={() => {
                                    setAt(at === index ? null : index);
                                    setDraft("");
                                }}
                                className="min-h-6 w-12 shrink-0 select-none pe-2 text-end text-muted-foreground outline-none hover:bg-foreground/10 focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-9"
                            >
                                {row.new ?? row.old}
                            </button>
                        ) : (
                            <span className="w-12 shrink-0 select-none pe-2 text-end text-muted-foreground">
                                {row.new ?? row.old}
                            </span>
                        )}
                        <span className="whitespace-pre pe-2">{row.text || " "}</span>
                    </div>
                    {at === index && actsAs ? (
                        <form
                            className="max-w-xl space-y-2 p-2 font-sans"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void send(row);
                            }}
                        >
                            <ui.Textarea
                                autoFocus
                                value={draft}
                                rows={3}
                                maxLength={20_000}
                                aria-label={t("issues.comment")}
                                placeholder={t("issues.comment")}
                                onChange={(event) => setDraft(event.target.value)}
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-xs text-muted-foreground">{actsAs}</p>
                                <ui.Button type="submit" size="sm" disabled={busy || !draft.trim()}>
                                    {t("issues.send")}
                                </ui.Button>
                            </div>
                        </form>
                    ) : null}
                </div>
            ))}
            {rows.length > ROWS ? (
                <p className="p-2 font-sans text-muted-foreground">{t("issues.pulls.cutPatch")}</p>
            ) : null}
        </div>
    );
}
