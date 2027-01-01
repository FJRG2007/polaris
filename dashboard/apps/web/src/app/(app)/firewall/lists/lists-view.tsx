"use client";

/**
 * The saved address lists: what each holds, how many places use it, and the editor.
 *
 * A list is written the way people already have one, a line per address, pasted or read
 * from a file. What does not read as an address is shown before it can be saved, never
 * dropped quietly.
 */

import { useConfirm } from "@/components/confirm-dialog";
import { Pencil, Plus, Trash2, Upload } from "lucide-react";
import type { SearchField } from "@polaris/core/search-text";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useEffect, useState, useTransition } from "react";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { ListFilter, ListFilterEmpty, useListFilter } from "@/components/list-filter";
import { deleteWafListAction, getWafListEntriesAction, getWafListsAction, saveWafListAction } from "./actions";
import {
    parseListEntries,
    WAF_LIST_ENTRIES_MAX,
    WAF_LIST_NAME_MAX,
    type WafListSummary
} from "@/lib/waf-lists-schema";
import {
    Button,
    Card,
    CardBody,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Skeleton,
    Textarea
} from "@polaris/ui";

const FIELDS: readonly SearchField<WafListSummary>[] = [{ text: (list) => list.name }];

/** The list being edited, or an empty one being made. */
type Editing = { readonly id: string; readonly name: string } | { readonly id: null };

export function ListsView({ initial }: { initial: WafListSummary[] }) {
    const t = useTranslations("firewall");
    const format = useDisplayFormat();
    const [lists, setLists] = useState(initial);
    const [editing, setEditing] = useState<Editing | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [confirm, confirmElement] = useConfirm();
    const filter = useListFilter(lists, FIELDS);

    const reload = () => void getWafListsAction().then(setLists, () => undefined);

    const remove = async (list: WafListSummary) => {
        const ok = await confirm({
            title: t("lists.deleteTitle", { name: list.name }),
            description: t("lists.deleteBody"),
            confirmLabel: t("list.delete"),
            danger: true
        });
        if (!ok) return;
        setError(null);
        setLists((current) => current.filter((each) => each.id !== list.id));
        const result = await deleteWafListAction(list.id).catch(() => ({ error: t("lists.errors.save") }));
        if (result.error) setError(result.error);
        reload();
    };

    const add = (
        <Button type="button" size="sm" onClick={() => setEditing({ id: null })}>
            <Plus className="size-4" aria-hidden="true" />
            {t("lists.create")}
        </Button>
    );

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                {error ? (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                ) : null}
                {lists.length === 0 ? (
                    <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-border px-4 py-8 text-center">
                        <p className="text-sm text-muted-foreground">{t("lists.empty")}</p>
                        {add}
                    </div>
                ) : (
                    <>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                                <ListFilter
                                    value={filter.query}
                                    onChange={filter.setQuery}
                                    label={t("lists.search")}
                                />
                            </div>
                            {add}
                        </div>
                        {filter.shown.length === 0 ? (
                            <ListFilterEmpty
                                query={filter.term}
                                className="break-words py-4 text-center text-sm text-muted-foreground"
                            />
                        ) : (
                            <ul className="divide-y divide-border">
                                {filter.shown.map((list) => (
                                    <li key={list.id} className="flex items-center gap-2 py-2.5">
                                        <button
                                            type="button"
                                            onClick={() => setEditing({ id: list.id, name: list.name })}
                                            className="min-w-0 flex-1 text-start"
                                        >
                                            <span className="block truncate text-sm font-medium" title={list.name}>
                                                {list.name}
                                            </span>
                                            <span className="block text-xs text-muted-foreground">
                                                {[
                                                    t("lists.count", { count: list.count }),
                                                    list.usedBy > 0
                                                        ? t("lists.usedBy", { count: list.usedBy })
                                                        : t("lists.unused"),
                                                    format.dateTime(list.updatedAt)
                                                ].join(" - ")}
                                            </span>
                                        </button>
                                        <Button
                                            type="button"
                                            size="icon"
                                            variant="ghost"
                                            aria-label={t("framing.rules.edit", { name: list.name })}
                                            title={t("framing.rules.edit", { name: list.name })}
                                            onClick={() => setEditing({ id: list.id, name: list.name })}
                                        >
                                            <Pencil className="size-4" aria-hidden="true" />
                                        </Button>
                                        <Button
                                            type="button"
                                            size="icon"
                                            variant="ghost"
                                            disabled={list.usedBy > 0}
                                            aria-label={t("framing.rules.remove", { name: list.name })}
                                            title={
                                                list.usedBy > 0
                                                    ? t("lists.errors.used")
                                                    : t("framing.rules.remove", { name: list.name })
                                            }
                                            onClick={() => void remove(list)}
                                        >
                                            <Trash2 className="size-4" aria-hidden="true" />
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </>
                )}
            </CardBody>
            {editing ? (
                <ListDialog
                    key={editing.id ?? "new"}
                    editing={editing}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                        setEditing(null);
                        setError(null);
                        reload();
                    }}
                />
            ) : null}
            {confirmElement}
        </Card>
    );
}

function ListDialog({
    editing,
    onClose,
    onSaved
}: {
    editing: Editing;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("firewall");
    const tcommon = useTranslations("common");
    const [name, setName] = useState(editing.id === null ? "" : editing.name);
    /** Null while the saved entries are on their way. */
    const [text, setText] = useState<string | null>(editing.id === null ? "" : null);
    const [error, setError] = useState<string | null>(null);
    const [saving, startSaving] = useTransition();
    const [chooseFiles, chooser] = useChooseFiles();

    useEffect(() => {
        if (editing.id === null) return;
        let active = true;
        void getWafListEntriesAction(editing.id)
            .catch(() => ({ entries: undefined, error: t("lists.errors.read") }))
            .then((result) => {
                if (!active) return;
                if (result.entries) setText(result.entries.join("\n"));
                else setError(result.error ?? t("lists.errors.read"));
            });
        return () => {
            active = false;
        };
    }, [editing.id, t]);

    const { entries, invalid } = parseListEntries(text ?? "");
    const tooMany = entries.length > WAF_LIST_ENTRIES_MAX;
    const ready = name.trim() !== "" && entries.length > 0 && invalid.length === 0 && !tooMany && !saving;
    const problem =
        invalid.length > 0
            ? t("lists.invalid", { count: invalid.length, shown: invalid.slice(0, 3).join(", ") })
            : tooMany
              ? t("lists.tooMany", { max: WAF_LIST_ENTRIES_MAX })
              : null;

    const save = () => {
        if (!ready) return;
        setError(null);
        startSaving(async () => {
            const result = await saveWafListAction({
                ...(editing.id === null ? {} : { id: editing.id }),
                name: name.trim(),
                entries
            }).catch(() => ({ error: t("lists.errors.save") }));
            if (result.error) setError(result.error);
            else onSaved();
        });
    };

    const addFile = async (chosen: File | undefined) => {
        if (!chosen) return;
        const added = await chosen.text();
        setText((current) => (current?.trim() ? `${current.trimEnd()}\n${added}` : added));
    };

    return (
        <Dialog open onOpenChange={(next) => !next && !saving && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t(editing.id === null ? "lists.createTitle" : "lists.editTitle")}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        save();
                    }}
                >
                    <label className="flex flex-col gap-1.5 text-sm">
                        <span>
                            {t("lists.name")} <span aria-hidden="true">*</span>
                        </span>
                        <Input
                            value={name}
                            autoFocus={editing.id === null}
                            maxLength={WAF_LIST_NAME_MAX}
                            placeholder={t("lists.namePlaceholder")}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </label>
                    <div className="flex flex-col gap-1.5 text-sm">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <label htmlFor="waf-list-entries">
                                {t("lists.entries")} <span aria-hidden="true">*</span>
                            </label>
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={text === null}
                                onClick={() =>
                                    void chooseFiles({
                                        accept: ".txt,.csv,.list,text/plain,text/csv",
                                        onFailed: setError
                                    }).then(([chosen]) => addFile(chosen))
                                }
                            >
                                <Upload className="size-4" aria-hidden="true" />
                                {t("lists.fromFile")}
                            </Button>
                            {chooser}
                        </div>
                        {text === null && !error ? (
                            <Skeleton className="h-48 w-full" />
                        ) : (
                            <Textarea
                                id="waf-list-entries"
                                value={text ?? ""}
                                rows={10}
                                disabled={text === null}
                                spellCheck={false}
                                autoCapitalize="none"
                                autoCorrect="off"
                                className="font-mono text-xs"
                                placeholder={"203.0.113.4\n198.51.100.0/24"}
                                aria-invalid={problem ? true : undefined}
                                aria-describedby="waf-list-entries-hint"
                                onChange={(event) => setText(event.target.value)}
                            />
                        )}
                        <p
                            id="waf-list-entries-hint"
                            className={
                                problem
                                    ? "text-xs text-danger [overflow-wrap:anywhere]"
                                    : "text-xs text-muted-foreground"
                            }
                        >
                            {problem ??
                                (entries.length > 0
                                    ? t("lists.count", { count: entries.length })
                                    : t("lists.entriesHint"))}
                        </p>
                    </div>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <DialogFooter className="mt-0">
                        <Button type="button" variant="ghost" disabled={saving} onClick={onClose}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button type="submit" aria-disabled={!ready} disabled={!ready}>
                            {tcommon("actions.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
