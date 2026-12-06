"use client";

/**
 * Import computers from Windows Remote Desktop files (`.rdp`). The files are
 * read here, in the browser, only to show what each one holds; the server reads
 * every draft again through the single add's schema and skips what is already
 * there. A file's saved password is never carried (see `model/rdp-file.ts`).
 *
 * Opens empty every time: the screen mounts it only while it is open.
 */

import { unwrap, useRemoteT } from "./i18n";
import * as actions from "../actions/computers";
import { FileUp, Monitor, X } from "lucide-react";
import type { ComputerCard } from "../model/computers";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { RDP_FILE_MAX_BYTES, RDP_IMPORT_MAX_FILES, computerKey, parseRdpFile, type RdpEntry } from "../model/rdp-file";
import { Button, Checkbox, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Skeleton, useToast } from "@polaris/ui";

interface Row {
    readonly id: number;
    readonly entry: RdpEntry;
    readonly duplicate: boolean;
    readonly selected: boolean;
    /** What the server said when it did not add this one. */
    readonly error: string | null;
}

/** A file too large is not read at all, so a renamed video never reaches memory. */
async function readEntry(file: File): Promise<RdpEntry> {
    if (file.size > RDP_FILE_MAX_BYTES) return { fileName: file.name, draft: null, problem: "fileTooLarge", notCarried: [], hadPassword: false };
    try {
        return parseRdpFile(new Uint8Array(await file.arrayBuffer()), file.name);
    } catch {
        // The browser could not read it (moved, or a folder): it is not a file to import.
        return { fileName: file.name, draft: null, problem: "notRdp", notCarried: [], hadPassword: false };
    }
}

export function ImportDialog({ onOpenChange, onImported }: { onOpenChange: (open: boolean) => void; onImported: (computers: ComputerCard[]) => void }) {
    const t = useRemoteT();
    const toast = useToast();
    const picker = useRef<HTMLInputElement>(null);
    const live = useRef(true);
    const nextId = useRef(0);
    const [rows, setRows] = useState<Row[]>([]);
    const [reading, setReading] = useState(false);
    const [dragging, setDragging] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [importing, setImporting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        live.current = true;
        return () => {
            live.current = false;
        };
    }, []);

    const add = async (files: File[]) => {
        if (files.length === 0 || reading || importing) return;
        const room = RDP_IMPORT_MAX_FILES - rows.length;
        const taken = files.slice(0, Math.max(0, room));
        setNotice(files.length > taken.length ? t("import.tooMany", { max: RDP_IMPORT_MAX_FILES }) : null);
        if (taken.length === 0) return;
        setReading(true);
        setError(null);
        const entries = await Promise.all(taken.map(readEntry));
        const candidates = entries.flatMap((entry) => (entry.draft && !entry.problem ? [entry.draft] : []));
        let existing = new Set<string>();
        if (candidates.length > 0) {
            try {
                const answer = await unwrap(
                    () =>
                        actions.existingComputersAction({
                            computers: candidates.map((draft) => ({ host: draft.host, port: Number(draft.port), username: draft.username }))
                        }),
                    t("errors.generic")
                );
                existing = new Set(answer.keys);
            } catch {
                // Only the preview loses its "already added" marks; the server skips duplicates anyway.
                if (live.current) setNotice(t("import.checkFailed"));
            }
        }
        if (!live.current) return;
        setRows((current) => {
            // The same computer picked twice in this dialog counts as already added too.
            const listed = new Set(current.flatMap((row) => (row.entry.draft ? [computerKey(row.entry.draft)] : [])));
            const added = entries.map((entry): Row => {
                const key = entry.draft ? computerKey(entry.draft) : null;
                const duplicate = key !== null && (existing.has(key) || listed.has(key));
                if (key) listed.add(key);
                return { id: nextId.current++, entry, duplicate, selected: !entry.problem && !duplicate, error: null };
            });
            return [...current, ...added];
        });
        setReading(false);
    };

    const dropped = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragging(false);
        void add([...event.dataTransfer.files]);
    };

    const selectable = rows.filter((row) => !row.entry.problem);
    const chosen = rows.filter((row) => row.selected && !row.entry.problem);
    const allChosen = selectable.length > 0 && chosen.length === selectable.length;
    const busy = reading || importing;

    const toggle = (id: number, selected: boolean) => setRows((current) => current.map((row) => (row.id === id ? { ...row, selected } : row)));
    const toggleAll = (selected: boolean) => setRows((current) => current.map((row) => (row.entry.problem ? row : { ...row, selected })));
    const drop = (id: number) => setRows((current) => current.filter((row) => row.id !== id));

    const submit = async () => {
        if (chosen.length === 0 || busy) return;
        setImporting(true);
        setError(null);
        try {
            const answer = await unwrap(() => actions.importComputersAction({ computers: chosen.map((row) => row.entry.draft) }), t("errors.generic"));
            if (!live.current) return;
            if (answer.created.length > 0) onImported(answer.created);
            const failed = new Map(answer.failures.map((failure) => [chosen[failure.index]?.id, failure.error]));
            const summary = {
                title: t("import.done", { count: answer.created.length }),
                body: answer.duplicates.length > 0 ? t("import.skipped", { count: answer.duplicates.length }) : undefined
            };
            if (failed.size === 0) {
                toast.show(summary);
                onOpenChange(false);
                return;
            }
            // Keep only what did not go in, each with the server's reason, to fix or remove.
            const settled = new Set(chosen.map((row) => row.id));
            setRows((current) =>
                current
                    .filter((row) => !settled.has(row.id) || failed.has(row.id))
                    .map((row) => (failed.has(row.id) ? { ...row, error: failed.get(row.id) ?? null } : row))
            );
            if (answer.created.length > 0) toast.show(summary);
        } catch (caught) {
            if (live.current) setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            if (live.current) setImporting(false);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !importing && onOpenChange(open)}>
            <DialogContent className="max-w-xl">
                {/* DialogContent sets no gap of its own. */}
                <div className="flex min-w-0 flex-col gap-4">
                    <DialogHeader>
                        <DialogTitle className="truncate">{t("import.title")}</DialogTitle>
                        <DialogDescription>{t("import.body")}</DialogDescription>
                    </DialogHeader>
                    <div className="flex min-w-0 flex-col gap-3">
                        <div
                            onDragOver={(event) => {
                                event.preventDefault();
                                if (!busy) setDragging(true);
                            }}
                            onDragLeave={() => setDragging(false)}
                            onDrop={dropped}
                            className={`flex flex-wrap items-center justify-center gap-3 rounded-md border border-dashed p-4 text-center text-sm transition-colors ${
                                dragging ? "border-primary bg-primary/5" : "border-border"
                            }`}
                        >
                            <input
                                ref={picker}
                                type="file"
                                multiple
                                accept=".rdp,application/x-rdp"
                                className="hidden"
                                onChange={(event) => {
                                    const files = [...(event.target.files ?? [])];
                                    event.target.value = "";
                                    void add(files);
                                }}
                            />
                            <FileUp className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                            <span className="min-w-0 text-muted-foreground">{t("import.drop")}</span>
                            <Button type="button" variant="outline" size="sm" aria-disabled={busy} onClick={() => !busy && picker.current?.click()}>
                                {t("import.choose")}
                            </Button>
                        </div>
                        <p className="text-xs text-muted-foreground">{t("import.reach")}</p>
                        {notice ? <p className="text-xs text-warning">{notice}</p> : null}
                        {rows.length > 0 ? (
                            <>
                                {selectable.length > 1 ? (
                                    <label className="flex items-center gap-2 text-sm">
                                        <Checkbox
                                            checked={allChosen}
                                            indeterminate={chosen.length > 0 && !allChosen}
                                            disabled={busy}
                                            onChange={(event) => toggleAll(event.target.checked)}
                                        />
                                        {t("import.selectAll")}
                                    </label>
                                ) : null}
                                <ul className="flex max-h-80 min-w-0 flex-col gap-2 overflow-y-auto">
                                    {rows.map((row) => (
                                        <ImportRow
                                            key={row.id}
                                            row={row}
                                            disabled={busy}
                                            onToggle={(selected) => toggle(row.id, selected)}
                                            onRemove={() => drop(row.id)}
                                        />
                                    ))}
                                </ul>
                                <p className="text-xs text-muted-foreground">{t("import.passwordNote")}</p>
                            </>
                        ) : null}
                        {reading ? (
                            <div className="flex flex-col gap-2" aria-label={t("import.reading")}>
                                <Skeleton className="h-14 rounded-md" />
                                <Skeleton className="h-14 rounded-md" />
                            </div>
                        ) : null}
                        {error ? <p className="text-sm text-danger">{error}</p> : null}
                    </div>
                    <DialogFooter>
                        <Button type="button" variant="outline" aria-disabled={importing} onClick={() => !importing && onOpenChange(false)}>
                            {t("form.cancel")}
                        </Button>
                        <Button
                            type="button"
                            aria-disabled={chosen.length === 0 || busy}
                            className={chosen.length === 0 || busy ? "opacity-60" : undefined}
                            onClick={() => void submit()}
                        >
                            {importing ? t("import.importing") : t("import.submit", { count: chosen.length })}
                        </Button>
                    </DialogFooter>
                </div>
            </DialogContent>
        </Dialog>
    );
}

function ImportRow({ row, disabled, onToggle, onRemove }: { row: Row; disabled: boolean; onToggle: (selected: boolean) => void; onRemove: () => void }) {
    const t = useRemoteT();
    const { entry } = row;
    const draft = entry.draft;
    const name = draft?.name || entry.fileName;
    const where = draft && draft.host ? `${draft.host}:${draft.port}` : null;
    const user = draft ? (draft.username ? (draft.domain ? `${draft.domain}\\${draft.username}` : draft.username) : t("import.noUser")) : null;
    const missing = entry.notCarried.map((feature) => t(`import.feature.${feature}`)).join(", ");
    return (
        <li className="flex min-w-0 items-start gap-3 rounded-md border border-border bg-background p-2">
            <Checkbox
                className="mt-1"
                checked={row.selected && !entry.problem}
                disabled={disabled || Boolean(entry.problem)}
                aria-label={name}
                onChange={(event) => onToggle(event.target.checked)}
            />
            <Monitor className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-sm font-medium" title={entry.fileName}>
                    {name}
                </span>
                {where ? (
                    <span className="truncate text-xs text-muted-foreground" title={`${where} · ${user}`}>
                        {where} · {user}
                    </span>
                ) : null}
                {row.duplicate ? <span className="text-xs text-muted-foreground">{t("import.already")}</span> : null}
                {missing ? <span className="text-xs text-muted-foreground">{t("import.notCarried", { list: missing })}</span> : null}
                {entry.problem ? <span className="text-xs text-danger">{t(`errors.${entry.problem}`)}</span> : null}
                {row.error ? <span className="text-xs text-danger">{row.error}</span> : null}
            </div>
            <Button type="button" variant="ghost" size="sm" aria-label={t("import.remove", { name })} disabled={disabled} onClick={onRemove}>
                <X className="size-4 shrink-0" aria-hidden />
            </Button>
        </li>
    );
}
