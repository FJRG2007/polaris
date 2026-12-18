"use client";

/** The static DNS entries of a router: one row each, and the dialog that adds or edits one. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { issueAt } from "./ip-shared";
import { Field } from "../router-field";
import { Pencil, Trash2 } from "lucide-react";
import { findListed } from "@/lib/list-entry";
import type { useTranslations } from "@/components/i18n/i18n-provider";
import {
    AlreadyListed,
    LISTED_ROW_FOCUS,
    listedRowId,
    useRevealListed
} from "@/components/already-listed";
import {
    staticEntryKey,
    staticInputKey,
    staticEntrySchema,
    DEFAULT_TTL,
    STATIC_TYPES,
    type StaticEntry,
    type StaticType
} from "@/lib/router/equipment/ros-dns";

type Translate = ReturnType<typeof useTranslations>;

const entryRowId = (entry: StaticEntry) => listedRowId("dns-entry", entry.id);

export function EntryRow({
    entry,
    busy,
    onEdit,
    onRemove,
    t
}: {
    entry: StaticEntry;
    busy: boolean;
    onEdit: () => void;
    onRemove: () => void;
    t: Translate;
}) {
    return (
        <li
            id={entryRowId(entry)}
            tabIndex={-1}
            className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2 ${LISTED_ROW_FOCUS}`}
        >
            <span className="w-14 shrink-0 font-mono text-xs text-muted-foreground">
                {entry.type}
            </span>
            <div className="min-w-0 flex-1 basis-56">
                <p className="truncate text-sm font-medium" title={entry.name}>
                    {entry.name}
                </p>
                <p className="truncate font-mono text-xs text-muted-foreground" title={entry.value}>
                    {entry.value || "-"}
                    {entry.disabled ? ` - ${t("ipServices.entries.disabled")}` : ""}
                </p>
            </div>
            {entry.editable ? (
                <div className="flex shrink-0 gap-1">
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("edit")}
                        aria-disabled={busy}
                        onClick={() => !busy && onEdit()}
                    >
                        <Pencil className="size-4" aria-hidden />
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        aria-label={t("remove")}
                        aria-disabled={busy}
                        onClick={() => !busy && onRemove()}
                    >
                        <Trash2 className="size-4" aria-hidden />
                    </ui.Button>
                </div>
            ) : (
                <span className="shrink-0 text-xs text-muted-foreground">
                    {t("ipServices.entries.readOnly")}
                </span>
            )}
        </li>
    );
}

export function EntryDialog({
    routerId,
    entry,
    entries,
    busy,
    onClose,
    onSave,
    t
}: {
    routerId: string;
    entry: StaticEntry | null;
    /** The router's entries as the page holds them: a repeat is refused as it is typed. */
    entries: readonly StaticEntry[];
    busy: boolean;
    onClose: () => void;
    onSave: (input: unknown, id: string | null) => void;
    t: Translate;
}) {
    const { reveal, onCloseAutoFocus } = useRevealListed();
    const [type, setType] = useState<StaticType>(
        STATIC_TYPES.find((one) => one === entry?.type) ?? "A"
    );
    const [name, setName] = useState(entry?.name ?? "");
    const [value, setValue] = useState(entry?.value ?? "");
    const [ttl, setTtl] = useState(String(entry?.ttl ?? DEFAULT_TTL));
    const [comment, setComment] = useState(entry?.comment ?? "");
    const parsed = staticEntrySchema.safeParse({
        routerId,
        type,
        name,
        ...(type === "CNAME" ? { cname: value } : { address: value }),
        ttl: Number(ttl),
        comment
    });
    const issues = parsed.success ? undefined : parsed.error;
    const valueError = issueAt(t, issues, type === "CNAME" ? "cname" : "address");
    const listed = parsed.success
        ? findListed(
              entries.filter((one) => one.id !== entry?.id),
              staticInputKey(parsed.data),
              (one) => staticEntryKey(one.type, one.name, one.value),
              (key) => key
          )
        : null;
    const ready = parsed.success && listed === null && !busy;
    return (
        <ui.Dialog open onOpenChange={(open) => !open && onClose()}>
            <ui.DialogContent
                className="max-h-[90vh] overflow-y-auto overscroll-contain"
                onCloseAutoFocus={onCloseAutoFocus}
            >
                <ui.DialogHeader>
                    <ui.DialogTitle>
                        {entry
                            ? t("ipServices.entries.editTitle")
                            : t("ipServices.entries.addTitle")}
                    </ui.DialogTitle>
                    <ui.DialogDescription>{t("ipServices.entries.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <form
                    className="contents"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (ready) onSave(parsed.data, entry?.id ?? null);
                    }}
                >
                    <div className="flex min-w-0 flex-col gap-3">
                        <Field id="dns-entry-type" label={t("ipServices.entries.type")}>
                            <ui.Select
                                id="dns-entry-type"
                                aria-label={t("ipServices.entries.type")}
                                value={type}
                                disabled={entry !== null}
                                onValueChange={(next) =>
                                    setType(STATIC_TYPES.find((one) => one === next) ?? "A")
                                }
                                options={STATIC_TYPES.map((one) => ({
                                    value: one,
                                    label: t(`ipServices.entries.types.${one}`)
                                }))}
                            />
                        </Field>
                        <Field
                            id="dns-entry-name"
                            label={`${t("ipServices.entries.name")} *`}
                            hint={t("ipServices.entries.nameHint")}
                            error={name ? issueAt(t, issues, "name") : ""}
                        >
                            <ui.Input
                                id="dns-entry-name"
                                className="font-mono"
                                placeholder="printer.example.test"
                                value={name}
                                onChange={(event) => setName(event.target.value)}
                            />
                        </Field>
                        <Field
                            id="dns-entry-value"
                            label={`${type === "CNAME" ? t("ipServices.entries.target") : t("ipServices.entries.address")} *`}
                            error={value ? valueError : ""}
                        >
                            <ui.Input
                                id="dns-entry-value"
                                className="font-mono"
                                value={value}
                                onChange={(event) => setValue(event.target.value)}
                            />
                        </Field>
                        {listed ? (
                            <AlreadyListed
                                name={`${listed.name} ${listed.value}`}
                                onShow={() => {
                                    reveal(entryRowId(listed));
                                    onClose();
                                }}
                            />
                        ) : null}
                        <Field
                            id="dns-entry-ttl"
                            label={t("ipServices.entries.ttl")}
                            hint={t("ipServices.entries.ttlHint")}
                            error={issueAt(t, issues, "ttl")}
                        >
                            <ui.Input
                                id="dns-entry-ttl"
                                inputMode="numeric"
                                value={ttl}
                                onChange={(event) => setTtl(event.target.value)}
                            />
                        </Field>
                        <Field
                            id="dns-entry-comment"
                            label={t("ipServices.entries.comment")}
                            error={issueAt(t, issues, "comment")}
                        >
                            <ui.Input
                                id="dns-entry-comment"
                                maxLength={64}
                                value={comment}
                                onChange={(event) => setComment(event.target.value)}
                            />
                        </Field>
                    </div>
                    <ui.DialogFooter>
                        <ui.Button type="button" variant="ghost" size="sm" onClick={onClose}>
                            {t("cancel")}
                        </ui.Button>
                        <ui.Button type="submit" size="sm" aria-disabled={!ready}>
                            {t("save")}
                        </ui.Button>
                    </ui.DialogFooter>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
