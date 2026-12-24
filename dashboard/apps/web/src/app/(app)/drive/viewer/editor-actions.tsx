"use client";

/**
 * The action bar every editable viewer shares: overwrite the file, write a named
 * copy beside it, or download the edited bytes without storing anything. Each
 * editor only supplies the exporter; write access, name validation, collisions
 * and failures are handled identically here.
 */

import { useEffect, useState, useRef } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Copy, Download, Save } from "lucide-react";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input } from "@polaris/ui";
import { downloadBytes } from "@/lib/download";
import {
    copyNameFor,
    fileNameSchema,
    saveFileBytes,
    siblingNames,
    withExtension,
    type NameProblem
} from "./save";
import type { EditorExport, ViewerTarget } from "./types";

const NAME_PROBLEMS: readonly string[] = [
    "nameEmpty",
    "nameTooLong",
    "nameIllegalChars",
    "nameInvalid"
] satisfies NameProblem[];

/** The `NameProblem` a name issue carries, read defensively from zod's message. */
function nameProblem(message: string | undefined): NameProblem {
    return message && NAME_PROBLEMS.includes(message) ? (message as NameProblem) : "nameInvalid";
}

export function EditorActions({
    target,
    exportAs,
    dirty,
    exportExtension,
    onSaved
}: {
    target: ViewerTarget;
    exportAs: EditorExport;
    /** Whether there is anything to write back (drives the Save button). */
    dirty: boolean;
    /** Set when the editor can only write another format ("xlsx" for a legacy .xls),
     *  which rules out overwriting the original and renames every export. */
    exportExtension?: string;
    /** Called with the written name after a successful save, to refresh the listing. */
    onSaved?: (name: string) => void;
}) {
    const t = useTranslations("driveViewer");
    const [busy, setBusy] = useState<"save" | "download" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [copyOpen, setCopyOpen] = useState(false);

    const exportName = exportExtension ? withExtension(target.name, exportExtension) : target.name;
    // A format change must never overwrite the original: the copy keeps the source
    // file intact and carries the extension the editor can actually write.
    const canOverwrite = !exportExtension;
    const local = target.local;

    async function overwrite() {
        setBusy("save");
        setError(null);
        // A file on this computer: write access is asked while the press still
        // counts, before the bytes take their time.
        const refused = local ? await local.prepare() : null;
        const blob = refused ? null : await exportAs(target.name).catch(() => null);
        const problem =
            refused ??
            (blob
                ? await (local ? local.write(blob) : saveFileBytes(target, target.name, blob))
                : "prepareFailed");
        setBusy(null);
        if (problem) {
            setError(t(`editorActions.problems.${problem}`));
            return;
        }
        onSaved?.(target.name);
    }

    async function download() {
        setBusy("download");
        setError(null);
        const blob = await exportAs(exportName).catch(() => null);
        setBusy(null);
        if (!blob) {
            setError(t("editorActions.problems.prepareFailed"));
            return;
        }
        downloadBytes(blob, exportName);
    }

    // The screen around a local file guards its unsaved changes and answers
    // Ctrl+S; both learn of them here, the one place every editor saves from.
    const saveNow = useRef<() => void>(() => undefined);
    saveNow.current = () => {
        if (!dirty || busy !== null) return;
        void (canOverwrite ? overwrite() : download());
    };
    useEffect(() => {
        if (!local) return;
        local.setDirty(dirty);
        local.bindSave(() => saveNow.current());
        return () => {
            local.setDirty(false);
            local.bindSave(null);
        };
    }, [local, dirty]);

    return (
        <div className="flex items-center gap-2">
            {error ? <span className="text-xs text-danger">{error}</span> : null}
            <Button size="sm" variant="ghost" onClick={download} disabled={busy !== null}>
                <Download className="size-4" />
                {busy === "download" ? t("editorActions.preparing") : t("editorActions.download")}
            </Button>
            {local ? null : (
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setCopyOpen(true)}
                    disabled={busy !== null}
                >
                    <Copy className="size-4" />
                    {t("editorActions.saveACopy")}
                </Button>
            )}
            {canOverwrite ? (
                <Button size="sm" onClick={overwrite} disabled={!dirty || busy !== null}>
                    <Save className="size-4" />
                    {busy === "save" ? t("editorActions.saving") : t("editorActions.save")}
                </Button>
            ) : null}
            {local ? null : (
                <SaveCopyDialog
                    open={copyOpen}
                    onOpenChange={setCopyOpen}
                    target={target}
                    exportAs={exportAs}
                    defaultName={copyNameFor(target.name, exportExtension)}
                    onSaved={onSaved}
                />
            )}
        </div>
    );
}

/** Name-and-save dialog for "Save a copy", including a replace warning. */
function SaveCopyDialog({
    open,
    onOpenChange,
    target,
    exportAs,
    defaultName,
    onSaved
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    target: ViewerTarget;
    exportAs: EditorExport;
    defaultName: string;
    onSaved?: (name: string) => void;
}) {
    const t = useTranslations("driveViewer");
    const [name, setName] = useState(defaultName);
    const [taken, setTaken] = useState<Set<string>>(new Set());
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!open) return;
        setName(defaultName);
        setError(null);
        let alive = true;
        void siblingNames(target).then((names) => {
            if (alive) setTaken(names);
        });
        return () => {
            alive = false;
        };
    }, [open, defaultName, target]);

    const parsed = fileNameSchema.safeParse(name);
    const problem = parsed.success
        ? null
        : t(`editorActions.problems.${nameProblem(parsed.error.issues[0]?.message)}`);
    const replaces = parsed.success && taken.has(parsed.data.toLowerCase());

    async function submit(event: React.FormEvent) {
        event.preventDefault();
        if (!parsed.success || saving) return;
        setSaving(true);
        setError(null);
        const blob = await exportAs(parsed.data).catch(() => null);
        const failed = blob
            ? await saveFileBytes(target, parsed.data, blob, replaces ? "replace" : "fail")
            : "prepareFailed";
        setSaving(false);
        if (failed) {
            setError(t(`editorActions.problems.${failed}`));
            return;
        }
        onOpenChange(false);
        onSaved?.(parsed.data);
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("editorActions.saveACopy")}</DialogTitle>
                </DialogHeader>
                <form onSubmit={submit} className="flex flex-col gap-3">
                    <label className="flex flex-col gap-1.5 text-sm">
                        <span className="text-muted-foreground">{t("editorActions.name")}</span>
                        <Input
                            autoFocus
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            spellCheck={false}
                        />
                    </label>
                    {problem ? (
                        <p className="text-xs text-danger">{problem}</p>
                    ) : replaces ? (
                        <p className="text-xs text-warning">
                            {t("editorActions.aFileWithThisName")}
                        </p>
                    ) : null}
                    {error ? <p className="text-xs text-danger">{error}</p> : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => onOpenChange(false)}
                            disabled={saving}
                        >
                            {t("editorActions.cancel")}
                        </Button>
                        <Button type="submit" size="sm" disabled={!parsed.success || saving}>
                            {saving
                                ? t("editorActions.saving")
                                : replaces
                                  ? t("editorActions.replace")
                                  : t("editorActions.saveCopy")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
