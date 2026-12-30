"use client";

/** The change itself: one lens at a time, files folded and hidden by the
 *  reader's settings, summaries where a model wrote them. */

import { useBoard } from "./board-context";
import { useEffect, useState } from "react";
import { fileKey } from "@/lib/review-boards/present";
import { ChevronDown, ChevronRight } from "lucide-react";
import { CodeRows, useLineHighlighter } from "./code-rows";
import { splitLines } from "@/lib/review-boards/diff/structural";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { lensRanges, rowInRanges } from "@/lib/review-boards/lenses";
import { Badge, Button, Checkbox, EmptyState, Select, Skeleton } from "@polaris/ui";
import { summarizeFileAction } from "@/app/(app)/polar/reviews/actions";
import type { DiffFile } from "@/lib/review-boards/diff-files";

type LoadedFile = DiffFile;

interface Segment {
    from: number;
    to: number;
    reason?: LoadedFile["folds"][number]["reason"];
    text?: string;
}

/** The rows of a file as runs: shown, or folded with the reason why. */
function segments(file: LoadedFile): Segment[] {
    const folds: Segment[] = file.folds.map((fold) => ({ ...fold }));
    // A summary stands for its function's lines, over whatever folded there.
    for (const summary of file.summaries) {
        const from = file.rows.findIndex((row) => row.head === summary.start + 1);
        const to = file.rows.findIndex((row) => row.head === summary.end - 1);
        if (from < 0 || to <= from) continue;
        for (let i = folds.length - 1; i >= 0; i -= 1)
            if (folds[i]!.from <= to && folds[i]!.to >= from) folds.splice(i, 1);
        folds.push({ from, to, reason: "summary", text: summary.text });
    }
    folds.sort((a, b) => a.from - b.from);
    const out: Segment[] = [];
    let at = 0;
    for (const fold of folds) {
        if (fold.from > at) out.push({ from: at, to: fold.from - 1 });
        out.push(fold);
        at = fold.to + 1;
    }
    if (at < file.rows.length) out.push({ from: at, to: file.rows.length - 1 });
    return out;
}

function FileDiff({
    file,
    ranges,
    onName
}: {
    file: LoadedFile;
    ranges: ReturnType<typeof lensRanges>;
    onName: (name: string) => void;
}) {
    const t = useTranslations("polar");
    const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
    const highlight = useLineHighlighter(file.path);
    const base = splitLines(file.base ?? "");
    const head = splitLines(file.head ?? "");
    if (file.base === null && file.head === null)
        return <p className="px-3 py-2 text-xs text-muted-foreground">{t("reviews.diff.noText")}</p>;
    if (file.rows.every((row) => row.kind === "same") && file.base !== file.head)
        return <p className="px-3 py-2 text-xs text-muted-foreground">{t("reviews.diff.unchanged")}</p>;
    const rows = (from: number, to: number) => {
        let list = file.rows.slice(from, to + 1);
        if (ranges && ranges !== "all") list = list.filter((row) => rowInRanges(row, ranges));
        return list.length ? <CodeRows key={from} rows={list} base={base} head={head} highlight={highlight} onName={onName} /> : null;
    };
    // A range lens shows exactly its lines, so nothing of them stays folded.
    if (ranges && ranges !== "all") return rows(0, file.rows.length - 1);
    return (
        <>
            {segments(file).map((segment) =>
                !segment.reason || open.has(segment.from) ? (
                    rows(segment.from, segment.to)
                ) : (
                    <button
                        key={segment.from}
                        type="button"
                        aria-expanded={false}
                        onClick={() => setOpen(new Set([...open, segment.from]))}
                        className="block w-full border-y border-border bg-muted/50 px-3 py-1 text-start text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        {t(`reviews.diff.fold.${segment.reason}`, { count: segment.to - segment.from + 1 })}
                        {segment.text ? (
                            <span className="mt-1 block whitespace-pre-wrap font-mono text-foreground">{segment.text}</span>
                        ) : null}
                    </button>
                )
            )}
        </>
    );
}

export function DiffView({ onName }: { onName: (name: string) => void }) {
    const t = useTranslations("polar");
    const { board, viewed, setViewed, loadDiff, guest } = useBoard();
    const [lensId, setLensId] = useState("");
    const [showHidden, setShowHidden] = useState(false);
    const [loaded, setLoaded] = useState<ReadonlyMap<string, LoadedFile>>(new Map());
    const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
    const [shown, setShown] = useState(20);
    const [busy, setBusy] = useState<string | null>(null);
    const [note, setNote] = useState<{ path: string; text: string } | null>(null);
    const [reload, setReload] = useState(0);
    const lens = board.lenses.find((item) => item.id === lensId);
    const changed = board.files.filter((file) => file.status !== "context");
    const inLens = changed.filter((file) => !lens || lensRanges(lens, file.path) !== null);
    const page = inLens.slice(0, shown);
    const paths = page.map((file) => file.path).join("\n");

    useEffect(() => {
        let alive = true;
        const list = paths ? paths.split("\n") : [];
        if (!list.length) return;
        void loadDiff(list).then((files) => {
            if (alive) setLoaded(new Map(files.map((file) => [file.path, file])));
        });
        return () => {
            alive = false;
        };
    }, [board.version, loadDiff, paths, reload]);

    if (!changed.length) return <EmptyState title={t("reviews.diff.none")} />;

    const hidden = page.filter((file) => loaded.get(file.path)?.hidden).length;
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
                {board.lenses.length ? (
                    <Select
                        value={lensId || "all"}
                        onValueChange={(value) => setLensId(value === "all" ? "" : value)}
                        aria-label={t("reviews.diff.lens")}
                        className="w-60 max-w-full"
                        options={[
                            { value: "all", label: t("reviews.diff.everything") },
                            ...board.lenses.map((item) => ({ value: item.id, label: item.title }))
                        ]}
                    />
                ) : null}
                {hidden ? (
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Checkbox checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} />
                        {t("reviews.diff.showHidden")} ({t("reviews.diff.hidden", { count: hidden })})
                    </label>
                ) : null}
            </div>
            {page.map((entry) => {
                const file = loaded.get(entry.path);
                if (file?.hidden && !showHidden) return null;
                const key = fileKey(entry.path, entry.additions, entry.deletions);
                const seen = viewed.has(key);
                const open = toggled.has(entry.path) ? seen : !seen;
                return (
                    <section key={entry.path} id={`file-${entry.path}`} className="overflow-hidden rounded-md border border-border">
                        <header className="flex flex-wrap items-center gap-2 bg-surface px-2 py-1">
                            <button
                                type="button"
                                aria-expanded={open}
                                onClick={() => {
                                    const next = new Set(toggled);
                                    if (!next.delete(entry.path)) next.add(entry.path);
                                    setToggled(next);
                                }}
                                className="flex min-w-0 flex-1 items-center gap-1 rounded text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                {open ? <ChevronDown className="size-4 shrink-0" /> : <ChevronRight className="size-4 shrink-0" />}
                                <span className="truncate font-mono text-xs" title={entry.path}>
                                    {entry.previousPath && entry.previousPath !== entry.path ? `${entry.previousPath} -> ` : ""}
                                    {entry.path}
                                </span>
                            </button>
                            {file?.tags.map((tag) => <Badge key={tag}>{t(`reviews.diff.tag.${tag}`)}</Badge>)}
                            <span className="font-mono text-xs">
                                <span className="text-success-ink">+{entry.additions}</span>{" "}
                                <span className="text-danger-ink">-{entry.deletions}</span>
                            </span>
                            {board.mine ? (
                                <Button
                                    size="xs"
                                    variant="ghost"
                                    disabled={busy !== null}
                                    onClick={async () => {
                                        setBusy(entry.path);
                                        setNote(null);
                                        const result = await summarizeFileAction(board.id, entry.path);
                                        setBusy(null);
                                        if (!result.ok) setNote({ path: entry.path, text: result.error });
                                        else if (!result.value) setNote({ path: entry.path, text: t("reviews.diff.summaryNone") });
                                        else setReload((n) => n + 1);
                                    }}
                                >
                                    {busy === entry.path ? t("reviews.diff.summarizing") : t("reviews.diff.summarize")}
                                </Button>
                            ) : null}
                            {guest ? null : (
<label className="flex items-center gap-1 text-xs">
                                <Checkbox
                                    checked={seen}
                                    onChange={(event) => {
                                        setViewed(key, event.target.checked);
                                        setToggled(new Set([...toggled].filter((path) => path !== entry.path)));
                                    }}
                                />
                                {t("reviews.viewed")}
                            </label>
)}
                        </header>
                        {note?.path === entry.path ? <p className="px-3 py-1 text-xs text-muted-foreground">{note.text}</p> : null}
                        {!open ? null : file ? (
                            <FileDiff file={file} ranges={lens ? lensRanges(lens, file.path) : null} onName={onName} />
                        ) : (
                            <Skeleton className="m-2 h-24" />
                        )}
                    </section>
                );
            })}
            {inLens.length > page.length ? (
                <Button variant="outline" size="sm" onClick={() => setShown(shown + 20)}>
                    {t("reviews.more")}
                </Button>
            ) : null}
        </div>
    );
}
