"use client";

/**
 * A list a repository (or any tier above it) either follows or keeps for
 * itself, as a table.
 *
 * Following shows what is inherited in a line and one button to take it over.
 * Keeping it shows the entries as a table with a search, an Add button, and an
 * edit and a remove on every row; adding and editing happen in a dialog, and a
 * removal asks first. The badge and the way back to inheriting are the ones every
 * other setting on these pages has (`InheritedField`), so a page reads the same
 * whether a setting is a switch, a number or a list.
 *
 * `InheritedStrings` and `InheritedEntries` are the two shapes the review lists
 * come in: a plain value per row, and a name with its instructions.
 */

import * as core from "@polaris/core";
import { useState, type ReactNode } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { InheritedField } from "@/components/agents/inherited-choice";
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
    SearchField,
    Select,
    Textarea
} from "@polaris/ui";
import { ACTIONS_CELL, ACTIONS_ROW } from "@/components/paged-list/paged-table";

export interface ListColumn<T> {
    label: string;
    className?: string;
    cell: (row: T) => ReactNode;
}

interface DialogState<T> {
    /** The row being edited, or null for a new one. */
    at: number | null;
    draft: T;
}

export function InheritedList<T>({
    label,
    hint,
    value,
    inherited,
    summary,
    columns,
    text,
    identity,
    blank,
    normalize,
    isValid,
    form,
    caseInsensitive = false,
    max = core.REVIEW_LIST_MAX,
    onChange
}: {
    label: string;
    hint?: string;
    /** This tier's own rows; null follows the tiers above. */
    value: T[] | null;
    inherited: readonly T[];
    /** What following means, in words ("None", "3 entries"). */
    summary: (rows: readonly T[]) => string;
    columns: ReadonlyArray<ListColumn<T>>;
    /** What the search matches a row against. */
    text: (row: T) => string;
    /** What names a row: in the confirmation, and what two rows may not share. */
    identity: (row: T) => string;
    blank: () => T;
    normalize: (row: T) => T;
    isValid: (row: T) => boolean;
    form: (draft: T, set: (next: T) => void) => ReactNode;
    caseInsensitive?: boolean;
    max?: number;
    onChange: (next: T[] | null) => void;
}) {
    const t = useTranslations("agents");
    const [query, setQuery] = useState("");
    const [dialog, setDialog] = useState<DialogState<T> | null>(null);
    const [removing, setRemoving] = useState<number | null>(null);
    const key = (row: T) => (caseInsensitive ? identity(row).toLowerCase() : identity(row));

    if (value === null)
        return (
            <InheritedField label={label} hint={hint} inheriting>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="min-w-0 truncate text-sm text-muted-foreground" title={summary(inherited)}>
                        {t("settingsFields.inherit", { value: summary(inherited) })}
                    </span>
                    <Button type="button" size="sm" variant="outline" onClick={() => onChange([...inherited])}>
                        {t("review.override")}
                    </Button>
                </div>
            </InheritedField>
        );

    const needle = query.trim().toLowerCase();
    const shown = value
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => needle === "" || text(row).toLowerCase().includes(needle));
    const draft = dialog ? normalize(dialog.draft) : null;
    const clash =
        dialog && draft !== null && value.some((row, index) => index !== dialog.at && key(row) === key(draft));
    const save = () => {
        if (!dialog || draft === null || !isValid(draft) || clash) return;
        onChange(dialog.at === null ? [...value, draft] : value.map((row, at) => (at === dialog.at ? draft : row)));
        setDialog(null);
    };
    const full = value.length >= max;

    return (
        <InheritedField label={label} hint={hint} inheriting={false}>
            <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <SearchField
                        wrapperClassName="flex-1"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("list.search")}
                        aria-label={t("list.searchIn", { name: label })}
                    />
                    <Button
                        type="button"
                        size="sm"
                        disabled={full}
                        title={full ? t("list.full", { max }) : undefined}
                        onClick={() => setDialog({ at: null, draft: blank() })}
                    >
                        <Plus className="size-4 shrink-0" aria-hidden />
                        {t("list.add")}
                    </Button>
                </div>
                {value.length === 0 ? (
                    <p className="rounded-md border border-border px-3 py-4 text-center text-sm text-muted-foreground">
                        {t("list.empty")}
                    </p>
                ) : shown.length === 0 ? (
                    <p className="rounded-md border border-border px-3 py-4 text-center text-sm text-muted-foreground">
                        {t("list.noMatch")}
                    </p>
                ) : (
                    <div className="max-h-72 overflow-auto overscroll-contain rounded-md border border-border">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-start">
                                    {columns.map((column) => (
                                        <th key={column.label} className={column.className ?? "px-3 py-2 text-start"}>
                                            {column.label}
                                        </th>
                                    ))}
                                    <th className="sr-only">{t("list.actions")}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {shown.map(({ row, index }) => (
                                    <tr key={index} className="border-t border-border">
                                        {columns.map((column, at) => (
                                            <td
                                                key={column.label}
                                                className={
                                                    at === 0
                                                        ? "w-full max-w-0 px-3 py-2 align-middle"
                                                        : "px-3 py-2 align-middle"
                                                }
                                            >
                                                {column.cell(row)}
                                            </td>
                                        ))}
                                        <td className={ACTIONS_CELL}>
                                            <div className={ACTIONS_ROW}>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    aria-label={t("list.edit", { name: identity(row) })}
                                                    title={t("list.editTitle")}
                                                    onClick={() => setDialog({ at: index, draft: row })}
                                                >
                                                    <Pencil className="size-4 shrink-0" aria-hidden />
                                                </Button>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    aria-label={t("list.remove", { name: identity(row) })}
                                                    title={t("list.removeTitle")}
                                                    onClick={() => setRemoving(index)}
                                                >
                                                    <Trash2 className="size-4 shrink-0" aria-hidden />
                                                </Button>
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <Button type="button" size="sm" variant="ghost" className="self-start" onClick={() => onChange(null)}>
                    {t("review.useInherited")}
                </Button>
            </div>

            <Dialog open={dialog !== null} onOpenChange={(open) => (open ? undefined : setDialog(null))}>
                <DialogContent>
                    <form
                        onSubmit={(event) => {
                            event.preventDefault();
                            save();
                        }}
                    >
                        <DialogHeader>
                            <DialogTitle>
                                {dialog?.at === null ? t("list.addTitle", { name: label }) : t("list.editIn", { name: label })}
                            </DialogTitle>
                            <DialogDescription>{hint ?? t("list.dialogBody")}</DialogDescription>
                        </DialogHeader>
                        <div className="flex min-w-0 flex-col gap-4">
                            {dialog ? form(dialog.draft, (next) => setDialog({ ...dialog, draft: next })) : null}
                            {clash ? (
                                <p role="alert" className="text-xs text-danger">
                                    {t("list.duplicate")}
                                </p>
                            ) : null}
                        </div>
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => setDialog(null)}>
                                {t("list.cancel")}
                            </Button>
                            <Button type="submit" disabled={draft === null || !isValid(draft) || Boolean(clash)}>
                                {t("list.save")}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => (open ? undefined : setRemoving(null))}
                kind={t("list.kind")}
                requireTyping={false}
                name={removing === null || !value[removing] ? "" : identity(value[removing])}
                description={t("list.removeBody")}
                onConfirm={() => {
                    if (removing !== null) onChange(value.filter((_, at) => at !== removing));
                    setRemoving(null);
                }}
            />
        </InheritedField>
    );
}

/** A list of short values: one column, one field in the dialog. */
export function InheritedStrings({
    label,
    hint,
    placeholder,
    value,
    inherited,
    caseInsensitive = true,
    onChange
}: {
    label: string;
    hint?: string;
    placeholder: string;
    value: string[] | null;
    inherited: readonly string[];
    caseInsensitive?: boolean;
    onChange: (next: string[] | null) => void;
}) {
    const t = useTranslations("agents");
    return (
        <InheritedList<string>
            label={label}
            hint={hint}
            value={value}
            inherited={inherited}
            summary={(rows) => (rows.length === 0 ? t("review.none") : rows.join(", "))}
            columns={[
                {
                    label: t("list.value"),
                    cell: (row) => (
                        <span className="block truncate" title={row}>
                            {row}
                        </span>
                    )
                }
            ]}
            text={(row) => row}
            identity={(row) => row}
            blank={() => ""}
            normalize={(row) => row.trim().slice(0, 100)}
            isValid={(row) => row !== ""}
            caseInsensitive={caseInsensitive}
            form={(draft, set) => (
                <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
                    {t("list.value")}
                    <Input
                        autoFocus
                        maxLength={100}
                        value={draft}
                        placeholder={placeholder}
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        onChange={(event) => set(event.target.value)}
                    />
                </label>
            )}
            onChange={onChange}
        />
    );
}

/** A row of a name (or glob) and what to do about it, optionally with a level. */
export interface Entry {
    key: string;
    instructions: string;
    level?: core.ReviewCheckLevel;
}

/** A list of named instructions: the name, what it says, and a level when it has one. */
export function InheritedEntries({
    label,
    hint,
    keyLabel,
    withLevel = false,
    value,
    inherited,
    onChange
}: {
    label: string;
    hint?: string;
    /** What the first column is called: a name, a glob. */
    keyLabel: string;
    withLevel?: boolean;
    value: Entry[] | null;
    inherited: readonly Entry[];
    onChange: (next: Entry[] | null) => void;
}) {
    const t = useTranslations("agents");
    const levels = core.REVIEW_CHECK_LEVELS.map((level) => ({
        value: level,
        label: t(`reviewOutput.levels.${level}`)
    }));
    return (
        <InheritedList<Entry>
            label={label}
            hint={hint}
            value={value}
            inherited={inherited}
            summary={(rows) => (rows.length === 0 ? t("review.none") : t("reviewOutput.count", { count: rows.length }))}
            columns={[
                {
                    label: keyLabel,
                    cell: (row) => (
                        <span className="block truncate font-medium" title={row.key}>
                            {row.key}
                        </span>
                    )
                },
                ...(withLevel
                    ? [
                          {
                              label: t("reviewOutput.level"),
                              cell: (row: Entry) => (
                                  <span className="whitespace-nowrap text-muted-foreground">
                                      {t(`reviewOutput.levels.${row.level ?? "warning"}`)}
                                  </span>
                              )
                          }
                      ]
                    : []),
                {
                    label: t("reviewOutput.instructions"),
                    className: "hidden px-3 py-2 text-start md:table-cell",
                    cell: (row: Entry) => (
                        <span className="line-clamp-2 text-muted-foreground" title={row.instructions}>
                            {row.instructions}
                        </span>
                    )
                }
            ]}
            text={(row) => `${row.key} ${row.instructions}`}
            identity={(row) => row.key}
            caseInsensitive
            blank={() => ({ key: "", instructions: "", ...(withLevel ? { level: "warning" as const } : {}) })}
            normalize={(row) => ({ ...row, key: row.key.trim().slice(0, 100), instructions: row.instructions.trim() })}
            isValid={(row) => row.key !== "" && row.instructions !== ""}
            form={(draft, set) => (
                <>
                    <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
                        {keyLabel}
                        <Input
                            autoFocus
                            maxLength={100}
                            value={draft.key}
                            onChange={(event) => set({ ...draft, key: event.target.value })}
                        />
                    </label>
                    {withLevel ? (
                        <div className="flex min-w-0 flex-col gap-1 text-sm font-medium">
                            {t("reviewOutput.level")}
                            <Select
                                value={draft.level ?? "warning"}
                                onValueChange={(next) => set({ ...draft, level: next as core.ReviewCheckLevel })}
                                options={levels}
                            />
                        </div>
                    ) : null}
                    <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
                        {t("reviewOutput.instructions")}
                        <Textarea
                            rows={4}
                            maxLength={core.REVIEW_PROSE_MAX}
                            value={draft.instructions}
                            onChange={(event) => set({ ...draft, instructions: event.target.value })}
                        />
                    </label>
                </>
            )}
            onChange={onChange}
        />
    );
}
