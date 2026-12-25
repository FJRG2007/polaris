"use client";

/**
 * What is in the trash: put one back, delete one for good, or empty it.
 *
 * Restoring and deleting are drawn at once and sent in the background; a
 * refusal puts the row back with the reason. Emptying asks first, because it is
 * the one thing on this screen that cannot be taken back.
 */

import { useState } from "react";
import { sendAction } from "@/lib/poll-fetch";
import { runAction } from "@/lib/run-action";
import { RelativeTime } from "@/components/relative-time";
import { FileText, RotateCcw, Trash2 } from "lucide-react";
import type { TrashedNote } from "@/lib/notes/note-service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, ConfirmDeleteDialog, EmptyState } from "@polaris/ui";

/** A change to the trash. A route sent with `keepalive`, not an action: it has to land even when the
 *  screen is left as soon as the row is gone. */
const writeTrash = (body: { op: "restore" | "purge"; input: { noteId: string } } | { op: "empty" }) =>
    sendAction<{ error?: string }>("/api/notes/write", body, undefined, true);

export function TrashView({ notes: served }: { notes: readonly TrashedNote[] }) {
    const t = useTranslations("notes");
    // Rows taken off here and not answered yet, or answered and gone.
    const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
    const [error, setError] = useState("");
    const [deleting, setDeleting] = useState<TrashedNote | null>(null);
    const [emptying, setEmptying] = useState(false);
    const [busy, setBusy] = useState(false);
    const notes = served.filter((note) => !gone.has(note.id));

    const take = (ids: readonly string[]) => setGone((was) => new Set([...was, ...ids]));
    const putBack = (ids: readonly string[]) =>
        setGone((was) => new Set([...was].filter((id) => !ids.includes(id))));

    /** Off the list at once; back on it, with why, if the server refuses. */
    const run = async (ids: readonly string[], call: () => Promise<{ error?: string }>) => {
        setError("");
        take(ids);
        const result = await runAction(call, setError);
        if (!result || result.error) {
            putBack(ids);
            if (result?.error) setError(result.error);
        }
    };

    if (notes.length === 0) {
        return (
            <EmptyState
                icon={<Trash2 />}
                title={t("trash.emptyTitle")}
                description={t("trash.emptyDescription")}
            />
        );
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">{t("trash.count", { count: notes.length })}</p>
                <Button size="sm" variant="secondary" onClick={() => setEmptying(true)}>
                    <Trash2 className="size-4" />
                    {t("trash.empty")}
                </Button>
            </div>
            {error && (
                <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink">
                    {error}
                </p>
            )}

            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
                {notes.map((note) => (
                    <li
                        key={note.id}
                        className="flex flex-wrap items-center gap-3 bg-card px-3 py-2 transition-colors hover:bg-card-hover"
                    >
                        <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center text-sm">
                            {note.icon ?? <FileText className="size-4 text-muted-foreground" />}
                        </span>
                        <span className="min-w-0 flex-[1_1_12rem]">
                            <span className="block truncate text-sm font-medium" title={note.title}>
                                {note.title}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                                {t.rich("trash.trashedAt", {
                                    time: () => <RelativeTime key="time" iso={note.trashedAt} />
                                })}
                            </span>
                        </span>
                        <span className="ms-auto flex items-center gap-1">
                            <Button
                                size="xs"
                                variant="ghost"
                                aria-label={t("trash.restoreNamed", { name: note.title })}
                                onClick={() => void run([note.id], () => writeTrash({ op: "restore", input: { noteId: note.id } }))}
                            >
                                <RotateCcw className="size-3.5" />
                                {t("trash.restore")}
                            </Button>
                            <button
                                type="button"
                                aria-label={t("trash.deleteNamed", { name: note.title })}
                                title={t("trash.deleteForever")}
                                onClick={() => setDeleting(note)}
                                className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-danger"
                            >
                                <Trash2 className="size-4" />
                            </button>
                        </span>
                    </li>
                ))}
            </ul>

            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting?.title ?? ""}
                kind="note"
                requireTyping={false}
                title={t("trash.deleteForever")}
                question={t.rich("view.deleteQuestion", {
                    name: deleting?.title ?? "",
                    strong: (chunks) => (
                        <span key="name" className="font-medium text-foreground">
                            {chunks}
                        </span>
                    )
                })}
                description={t("trash.deleteForeverBody")}
                confirmLabel={t("trash.deleteForever")}
                onConfirm={() => {
                    const note = deleting;
                    setDeleting(null);
                    if (note) void run([note.id], () => writeTrash({ op: "purge", input: { noteId: note.id } }));
                }}
            />
            <ConfirmDeleteDialog
                open={emptying}
                onOpenChange={setEmptying}
                name={t("trash.title")}
                kind="note"
                requireTyping={false}
                title={t("trash.emptyConfirmTitle")}
                question={t("trash.emptyConfirmQuestion", { count: notes.length })}
                description={t("trash.emptyConfirmBody")}
                confirmLabel={t("trash.empty")}
                pending={busy}
                onConfirm={async () => {
                    setBusy(true);
                    await run(
                        notes.map((note) => note.id),
                        () => writeTrash({ op: "empty" })
                    );
                    setBusy(false);
                    setEmptying(false);
                }}
            />
        </div>
    );
}
