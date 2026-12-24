"use client";

/**
 * The names a router answers itself, as a table in the Network filter's Local DNS
 * style: a card with an add button, one row per name, the name opens its edit,
 * and a search once the list is long enough to need one.
 */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { ttlText } from "./dns-fields";
import { entryRowId } from "./dns-entries";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { LISTED_ROW_FOCUS } from "@/components/already-listed";
import type { useTranslations } from "@/components/i18n/i18n-provider";
import { MAX_STATIC, type StaticEntry } from "@/lib/router/equipment/ros-dns";

type Translate = ReturnType<typeof useTranslations>;

/** The list is searchable from this many names on. */
const SEARCH_FROM = 7;

export function EntriesCard({
    entries,
    busy,
    onAdd,
    onEdit,
    onRemove,
    t
}: {
    entries: readonly StaticEntry[];
    /** What is being changed now: an entry's id, or a word for the rest. */
    busy: string | null;
    onAdd: () => void;
    onEdit: (entry: StaticEntry) => void;
    onRemove: (entry: StaticEntry) => void;
    t: Translate;
}) {
    const [search, setSearch] = useState("");
    const needle = search.trim().toLowerCase();
    const shown = needle
        ? entries.filter((one) =>
              `${one.name} ${one.value} ${one.comment}`.toLowerCase().includes(needle)
          )
        : entries;
    const full = entries.length >= MAX_STATIC;
    return (
        <ui.Card>
            <ui.CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 basis-56">
                    <ui.CardTitle>{t("ipServices.entries.title")}</ui.CardTitle>
                    <p className="text-xs text-muted-foreground">{t("ipServices.entries.intro")}</p>
                </div>
                <ui.Button
                    size="sm"
                    disabled={full}
                    title={full ? t("ipServices.entries.full") : undefined}
                    onClick={onAdd}
                >
                    <Plus className="size-4" aria-hidden />
                    {t("ipServices.entries.add")}
                </ui.Button>
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-3">
                {entries.length >= SEARCH_FROM ? (
                    <ui.Input
                        aria-label={t("ipServices.entries.search")}
                        placeholder={t("ipServices.entries.search")}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                ) : null}
                {entries.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("ipServices.entries.empty")}</p>
                ) : shown.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("ipServices.entries.noMatch")}</p>
                ) : (
                    <div className="overflow-x-auto rounded-lg border border-border">
                        <table className="w-full text-sm">
                            <thead className="bg-surface/60 text-xs text-muted-foreground">
                                <tr>
                                    {(["type", "name", "answer", "kept"] as const).map((column) => (
                                        <th
                                            key={column}
                                            scope="col"
                                            className="px-3 py-2 text-start font-medium"
                                        >
                                            {t(`ipServices.entries.${column}`)}
                                        </th>
                                    ))}
                                    <th scope="col" className="px-3 py-2">
                                        <span className="sr-only">{t("ipServices.entries.actions")}</span>
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {shown.map((entry) => (
                                    <EntryRow
                                        key={entry.id}
                                        entry={entry}
                                        busy={busy === entry.id}
                                        onEdit={() => onEdit(entry)}
                                        onRemove={() => onRemove(entry)}
                                        t={t}
                                    />
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                {entries.length > 0 ? (
                    <p className="text-xs text-muted-foreground">
                        {t("ipServices.entries.count", {
                            shown: shown.length,
                            total: entries.length
                        })}
                    </p>
                ) : null}
            </ui.CardBody>
        </ui.Card>
    );
}

function EntryRow({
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
        <tr id={entryRowId(entry)} tabIndex={-1} className={`border-t border-border ${LISTED_ROW_FOCUS}`}>
            <td className="w-16 px-3 py-2 align-middle font-mono text-xs text-muted-foreground">
                {entry.type}
            </td>
            <td className="max-w-0 px-3 py-2 align-middle">
                {entry.editable ? (
                    <button
                        type="button"
                        className="block max-w-full truncate text-start font-medium hover:underline"
                        title={entry.name}
                        onClick={onEdit}
                    >
                        {entry.name}
                    </button>
                ) : (
                    <span className="block truncate font-medium" title={entry.name}>
                        {entry.name}
                    </span>
                )}
                {entry.comment ? (
                    <span
                        className="block truncate text-xs text-muted-foreground"
                        title={entry.comment}
                    >
                        {entry.comment}
                    </span>
                ) : null}
            </td>
            <td className="max-w-0 px-3 py-2 align-middle">
                <span className="flex min-w-0 items-center gap-2">
                    <code className="min-w-0 truncate text-xs" title={entry.value}>
                        {entry.value || "-"}
                    </code>
                    {entry.disabled ? (
                        <ui.Badge className="shrink-0">{t("ipServices.entries.disabled")}</ui.Badge>
                    ) : null}
                </span>
            </td>
            <td className="whitespace-nowrap px-3 py-2 align-middle text-xs text-muted-foreground">
                {entry.ttl === null ? "-" : ttlText(entry.ttl, t)}
            </td>
            <td className="px-3 py-2 align-middle">
                {entry.editable ? (
                    <span className="flex justify-end gap-1">
                        <ui.Button
                            size="icon"
                            variant="ghost"
                            aria-label={`${t("edit")}: ${entry.name}`}
                            title={t("edit")}
                            aria-disabled={busy}
                            onClick={() => !busy && onEdit()}
                        >
                            <Pencil className="size-4" aria-hidden />
                        </ui.Button>
                        <ui.Button
                            size="icon"
                            variant="ghost"
                            aria-label={`${t("remove")}: ${entry.name}`}
                            title={t("remove")}
                            aria-disabled={busy}
                            onClick={() => !busy && onRemove()}
                        >
                            <Trash2 className="size-4" aria-hidden />
                        </ui.Button>
                    </span>
                ) : (
                    <span className="block text-end text-xs text-muted-foreground">
                        {t("ipServices.entries.readOnly")}
                    </span>
                )}
            </td>
        </tr>
    );
}
