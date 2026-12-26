"use client";

/** Folders and tags, managed from the automations table. */

import * as core from "@polaris/core";
import { useState, useTransition } from "react";
import { FolderPlus, Pencil, Trash2, X } from "lucide-react";
import type { FolderRow } from "@/lib/automations/organize";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { createFolderAction, deleteFolderAction, renameFolderAction } from "./actions";
import {
    Button,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    isDirty,
    useToast
} from "@polaris/ui";

export function FoldersDialog({
    folders,
    counts,
    onClose,
    onChange
}: {
    folders: readonly FolderRow[];
    counts: (id: string) => number;
    onClose: () => void;
    /** The new folder list; `emptied` names a deleted folder whose automations are now in none. */
    onChange: (folders: FolderRow[], emptied?: string) => void;
}) {
    const t = useTranslations("automations");
    const toast = useToast();
    const [name, setName] = useState("");
    const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
    const [deleting, setDeleting] = useState<FolderRow | null>(null);
    const [pending, start] = useTransition();
    const fresh = core.automationFolderNameSchema.safeParse(name);
    const taken = (value: string, except?: string) =>
        folders.some(
            (entry) => entry.id !== except && entry.name.toLowerCase() === value.toLowerCase()
        );
    const editCheck = editing ? core.automationFolderNameSchema.safeParse(editing.value) : null;
    const atLimit = folders.length >= core.AUTOMATION_ORGANIZE_LIMITS.foldersPerShelf;

    const create = () => {
        if (!fresh.success || taken(fresh.data) || atLimit) return;
        start(async () => {
            const answer = await createFolderAction({ name: fresh.data }).catch(() => null);
            if (!answer?.ok)
                return void toast.show({ title: answer?.error ?? t("errors.generic") });
            onChange([...folders, answer.folder].sort((a, b) => a.name.localeCompare(b.name)));
            setName("");
        });
    };

    const rename = async (folder: FolderRow, value: string) => {
        setEditing(null);
        const parsed = core.automationFolderNameSchema.safeParse(value);
        if (!parsed.success || parsed.data === folder.name || taken(parsed.data, folder.id)) return;
        const before = [...folders];
        onChange(
            folders.map((entry) =>
                entry.id === folder.id ? { ...entry, name: parsed.data } : entry
            )
        );
        const answer = await renameFolderAction({ folderId: folder.id, name: parsed.data }).catch(
            () => null
        );
        if (!answer?.ok) {
            onChange(before);
            toast.show({ title: answer?.error ?? t("errors.generic") });
        }
    };

    return (
        <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("folders.title")}</DialogTitle>
                    <DialogDescription>{t("folders.hint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex min-w-0 gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        create();
                    }}
                >
                    <Input
                        className="min-w-0 flex-1"
                        value={name}
                        maxLength={core.AUTOMATION_ORGANIZE_LIMITS.folderNameLength}
                        placeholder={t("folders.namePlaceholder")}
                        aria-label={t("folders.name")}
                        aria-invalid={fresh.success && taken(fresh.data) ? true : undefined}
                        onChange={(event) => setName(event.target.value)}
                    />
                    <Button
                        type="submit"
                        disabled={!fresh.success || taken(fresh.data) || atLimit || pending}
                        aria-disabled={!fresh.success}
                    >
                        <FolderPlus aria-hidden="true" />
                        {t("folders.add")}
                    </Button>
                </form>
                {fresh.success && taken(fresh.data) ? (
                    <p className="text-xs text-danger">{t("folders.taken")}</p>
                ) : atLimit ? (
                    <p className="text-xs text-muted-foreground">{t("folders.atLimit")}</p>
                ) : null}
                {folders.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("folders.empty")}</p>
                ) : (
                    <ul className="max-h-80 divide-y divide-border overflow-y-auto overscroll-contain rounded-lg border border-border">
                        {folders.map((folder) => (
                            <li key={folder.id} className="flex min-w-0 items-center gap-2 p-2">
                                {editing?.id === folder.id ? (
                                    <Input
                                        autoFocus
                                        className="min-w-0 flex-1"
                                        value={editing.value}
                                        maxLength={core.AUTOMATION_ORGANIZE_LIMITS.folderNameLength}
                                        aria-label={t("folders.name")}
                                        aria-invalid={
                                            editCheck &&
                                            (!editCheck.success || taken(editCheck.data, folder.id))
                                                ? true
                                                : undefined
                                        }
                                        onChange={(event) =>
                                            setEditing({ id: folder.id, value: event.target.value })
                                        }
                                        onBlur={() => void rename(folder, editing.value)}
                                        onKeyDown={(event) => {
                                            if (event.key === "Enter") {
                                                event.preventDefault();
                                                void rename(folder, editing.value);
                                            } else if (event.key === "Escape") {
                                                event.preventDefault();
                                                event.stopPropagation();
                                                setEditing(null);
                                            }
                                        }}
                                    />
                                ) : (
                                    <span
                                        className="min-w-0 flex-1 truncate text-sm"
                                        title={folder.name}
                                    >
                                        {folder.name}
                                        <span className="ms-2 text-xs text-muted-foreground">
                                            {t("folders.count", { count: counts(folder.id) })}
                                        </span>
                                    </span>
                                )}
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("folders.rename")}
                                    title={t("folders.rename")}
                                    onClick={() =>
                                        setEditing({ id: folder.id, value: folder.name })
                                    }
                                >
                                    <Pencil aria-hidden="true" />
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("folders.delete")}
                                    title={t("folders.delete")}
                                    onClick={() => setDeleting(folder)}
                                >
                                    <Trash2 aria-hidden="true" />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {t("folders.done")}
                    </Button>
                </DialogFooter>
                {deleting ? (
                    <ConfirmDeleteDialog
                        open
                        onOpenChange={(open) => !open && setDeleting(null)}
                        name={deleting.name}
                        kind={t("folders.kind")}
                        requireTyping={false}
                        description={t("folders.deleteHint")}
                        confirmLabel={t("folders.delete")}
                        pending={pending}
                        onConfirm={() =>
                            start(async () => {
                                const folder = deleting;
                                const answer = await deleteFolderAction(folder.id).catch(
                                    () => null
                                );
                                setDeleting(null);
                                if (!answer?.ok)
                                    return void toast.show({
                                        title: answer?.error ?? t("errors.generic")
                                    });
                                onChange(
                                    folders.filter((entry) => entry.id !== folder.id),
                                    folder.id
                                );
                            })
                        }
                    />
                ) : null}
            </DialogContent>
        </Dialog>
    );
}

export function TagsDialog({
    row,
    known,
    onClose,
    onSave
}: {
    row: { readonly name: string; readonly tags: readonly string[] };
    known: readonly string[];
    onClose: () => void;
    onSave: (tags: string[]) => void;
}) {
    const t = useTranslations("automations");
    const [tags, setTags] = useState<string[]>([...row.tags]);
    const [draft, setDraft] = useState("");
    const typed = core.automationTagSchema.safeParse(draft);
    const full = tags.length >= core.AUTOMATION_ORGANIZE_LIMITS.tagsPerAutomation;
    // The same tags, in any order, are nothing to save.
    const unchanged = !isDirty(new Set(row.tags), new Set(tags));
    const add = (value: string) => {
        const parsed = core.automationTagSchema.safeParse(value);
        if (!parsed.success || tags.includes(parsed.data) || full) return;
        setTags([...tags, parsed.data]);
        setDraft("");
    };
    const suggestions = known
        .filter((entry) => !tags.includes(entry) && (!typed.success || entry.includes(typed.data)))
        .slice(0, 8);
    return (
        <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("tags.title")}</DialogTitle>
                    <DialogDescription className="truncate" title={row.name}>
                        {row.name}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex min-h-8 flex-wrap gap-1">
                    {tags.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("tags.none")}</p>
                    ) : null}
                    {tags.map((entry) => (
                        <span
                            key={entry}
                            className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs text-foreground"
                        >
                            <span className="truncate">#{entry}</span>
                            <button
                                type="button"
                                className="shrink-0 rounded hover:text-foreground"
                                aria-label={t("tags.remove", { tag: entry })}
                                title={t("tags.remove", { tag: entry })}
                                onClick={() => setTags(tags.filter((other) => other !== entry))}
                            >
                                <X className="size-3" aria-hidden="true" />
                            </button>
                        </span>
                    ))}
                </div>
                <form
                    className="flex min-w-0 gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        add(draft);
                    }}
                >
                    <Input
                        className="min-w-0 flex-1"
                        value={draft}
                        maxLength={core.AUTOMATION_ORGANIZE_LIMITS.tagLength + 8}
                        placeholder={t("tags.placeholder")}
                        aria-label={t("tags.add")}
                        aria-invalid={draft.trim() !== "" && !typed.success ? true : undefined}
                        disabled={full}
                        onChange={(event) => setDraft(event.target.value)}
                    />
                    <Button
                        type="submit"
                        variant="outline"
                        disabled={!typed.success || tags.includes(typed.data) || full}
                        aria-disabled={!typed.success}
                    >
                        {t("tags.add")}
                    </Button>
                </form>
                {full ? (
                    <p className="text-xs text-muted-foreground">{t("tags.full")}</p>
                ) : draft.trim() !== "" && !typed.success ? (
                    <p className="text-xs text-danger">{t("tags.tooLong")}</p>
                ) : null}
                {suggestions.length > 0 && !full ? (
                    <div className="flex flex-wrap gap-1">
                        {suggestions.map((entry) => (
                            <Button
                                key={entry}
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 max-w-[10rem] px-2"
                                title={entry}
                                onClick={() => add(entry)}
                            >
                                <span className="truncate">#{entry}</span>
                            </Button>
                        ))}
                    </div>
                ) : null}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {t("create.cancel")}
                    </Button>
                    <Button onClick={() => onSave(tags)} disabled={unchanged}>
                        {t("tags.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
