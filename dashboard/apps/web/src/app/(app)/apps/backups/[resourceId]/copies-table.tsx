"use client";

/**
 * One protected thing's copies, in the table every other list here is: searched,
 * cut, sorted and read a page at a time from the server, so a daily plan's
 * thousands of copies cost a screenful.
 *
 * Choosing rows works as Drive's list does (checkbox, Shift, Ctrl+A, Escape) and
 * the bar above the table deletes the lot. Deleting never gets quieter as it
 * gets bigger: the one copy that can still be put back is the one a bulk delete
 * asks to be typed for, and the server refuses it unless told it was meant.
 */

import { formatBytes } from "@polaris/core";
import { SelectionBar } from "@/components/selection-bar";
import { saveFile } from "@/components/transfers/move-file";
import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Download, Loader2, Lock, LockOpen, RotateCcw, Trash2 } from "lucide-react";
import {
    ACTIONS_CELL,
    ACTIONS_ROW,
    CELL,
    PagedTable,
    PagedTableFilter,
    PagedTableToolbar,
    usePagedTable,
    type Narrowing
} from "@/components/paged-list/paged-table";
import type { NamespaceKey, NamespaceTranslator } from "@/lib/i18n/types";
import type { CopyRow, PointCut, PointRow } from "../types";
import { DEFAULT_LOCAL_DESTINATION } from "@/lib/backups/kinds";
import type { LoadPage } from "@/components/paged-list/use-paged-list";
import type { VirtualRowProps } from "@/components/paged-list/virtual-table-body";
import { deletePointsAction, listPointsAction, pointCountsAction } from "../actions";
import {
    Badge,
    Button,
    Checkbox,
    ConfirmDeleteDialog,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuLabel,
    ContextMenuSeparator,
    ContextMenuTrigger,
    useRowSelection,
    cn,
    removingRow
} from "@polaris/ui";

const COPY_STATUSES = new Set(["available", "failed", "pending", "creating", "deleted", "missing"]);

const FIRST_CUT: PointCut = { status: "all", sort: "takenAt", direction: "desc" };

const CUTS: readonly PointCut["status"][] = ["all", "restorable", "partial", "failed", "kept"];

/** How often a list with copies being deleted is read again. */
const DELETING_POLL_MS = 2500;

type Words = NamespaceTranslator<"backups">;

/** Where a copy is, in words: the two seeded destinations by what they are, the rest by their name. */
export function whereLabel(
    t: Words,
    copy: Pick<CopyRow, "destinationKind" | "destinationName">
): string {
    if (copy.destinationKind === "source-local") return t("detail.where.sourceLocal");
    if (copy.destinationKind === "local" && copy.destinationName === DEFAULT_LOCAL_DESTINATION) {
        return t("detail.where.local");
    }
    return copy.destinationName;
}

/** What deleting one backup does, by how many copies of it there are. */
function deleteBody(t: Words, point: PointRow): string {
    const [first, second] = point.copies;
    if (!first) return t("detail.deleteNone");
    return second
        ? t("detail.deleteAll", { count: point.copies.length })
        : t("detail.deleteOne", { where: whereLabel(t, first) });
}

export function CopiesTable({
    resourceId,
    resourceName,
    runs,
    canRestore,
    onRestore,
    onChanged
}: {
    resourceId: string;
    resourceName: string;
    /** Goes up when a backup or a restore ended: the list is read again. */
    runs: number;
    canRestore: boolean;
    /** Asks the page to confirm and run a restore from one copy. */
    onRestore: (copyId: string, where: string) => void;
    /** The page's own numbers moved: read them again. */
    onChanged: () => Promise<void>;
}) {
    const t = useTranslations("backups");
    const tc = useTranslations("components");
    const format = useDisplayFormat();
    const load = useCallback<LoadPage<PointRow, Narrowing<PointCut>>>(
        (cursor, params, limit) => listPointsAction(resourceId, cursor, params, limit),
        [resourceId]
    );
    const table = usePagedTable<PointRow, PointCut>({
        cacheKey: `backup-copies:${resourceId}`,
        load,
        filter: FIRST_CUT
    });
    const { items } = table.list;
    const ids = useMemo(() => items.map((point) => point.id), [items]);
    const selection = useRowSelection(ids);
    const [counts, setCounts] = useState<{ total: number; restorable: number } | null>(null);
    const [doomed, setDoomed] = useState<PointRow[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    /** The server said this would delete the last restorable copy. */
    const [refusedLast, setRefusedLast] = useState(false);

    const readCounts = useCallback(async () => {
        const result = await pointCountsAction(resourceId).catch(() => null);
        setCounts(result && result.error === undefined ? result : null);
    }, [resourceId]);

    useEffect(() => {
        void readCounts();
    }, [readCounts]);

    const { refresh, loading } = table.list;
    const seenRuns = useRef(runs);
    useEffect(() => {
        if (seenRuns.current === runs) return;
        seenRuns.current = runs;
        void refresh();
        void readCounts();
    }, [runs, refresh, readCounts]);

    // Copies go behind the request that deleted them: watch until they are gone,
    // then let the page read its own numbers again. Each read waits for the one
    // before it, and for a next page on its way, rather than throwing it away.
    const deleting = items.some((point) => point.status === "deleting");
    const wasDeleting = useRef(false);
    useEffect(() => {
        if (!deleting) {
            if (wasDeleting.current) void onChanged();
            wasDeleting.current = false;
            return;
        }
        wasDeleting.current = true;
        if (loading) return;
        const timer = setTimeout(() => void refresh(), DELETING_POLL_MS);
        return () => clearTimeout(timer);
    }, [deleting, loading, refresh, onChanged]);

    const chosen = useMemo(
        () => items.filter((point) => selection.chosen.includes(point.id) && !point.busy),
        [items, selection.chosen]
    );
    const doomedRestorable = doomed?.filter((point) => point.restorable).length ?? 0;
    // Unknown counts are not "fine": the server holds the line when this cannot.
    const lastOne =
        refusedLast ||
        (counts !== null && doomedRestorable > 0 && counts.restorable - doomedRestorable <= 0);

    const askToDelete = (points: PointRow[]) => {
        setError(null);
        setRefusedLast(false);
        setDoomed(points);
    };

    const filter = table.filter;
    const sortBy = (key: string) =>
        table.setFilter({
            ...filter,
            sort: key as PointCut["sort"],
            direction: filter.sort === key && filter.direction === "desc" ? "asc" : "desc"
        });

    async function onConfirmDelete() {
        if (!doomed) return;
        setBusy(true);
        setError(null);
        const result = await deletePointsAction({
            resourceId,
            pointIds: doomed.map((point) => point.id),
            acknowledgeLast: lastOne
        }).catch(() => ({ error: t("errors.failed"), last: false }));
        setBusy(false);
        if (result.error !== undefined) {
            if (result.last) setRefusedLast(true);
            else setError(result.error);
            await Promise.all([refresh(), readCounts()]);
            return;
        }
        selection.forget(doomed.map((point) => point.id));
        setDoomed(null);
        setNotice(result.skipped > 0 ? t("detail.skipped", { count: result.skipped }) : null);
        await Promise.all([refresh(), readCounts(), onChanged()]);
    }

    const columns = [
        {
            label: t("detail.selectAll"),
            className: "w-8 px-2",
            header: (
                <Checkbox
                    aria-label={t("detail.selectAll")}
                    checked={selection.all}
                    indeterminate={selection.some}
                    disabled={ids.length === 0}
                    onChange={selection.toggleAll}
                />
            )
        },
        { label: t("detail.columns.taken"), sortKey: "takenAt" },
        { label: t("table.columns.size"), sortKey: "sizeBytes", className: "text-end" },
        { label: t("detail.columns.where") },
        { label: t("detail.columns.expires"), sortKey: "expiresAt" },
        { label: t("table.actions"), className: "sr-only" }
    ];

    const empty = (
        <p className="rounded-lg border border-border px-3 py-10 text-center text-sm text-muted-foreground">
            {t("detail.none")}
        </p>
    );

    return (
        <div className="flex min-w-0 flex-col gap-2" onKeyDown={selection.onKeyDown}>
            <PagedTableToolbar
                query={table.query}
                setQuery={table.setQuery}
                searchLabel={t("detail.searchCopies")}
            >
                <PagedTableFilter
                    label={t("detail.filterCopies")}
                    value={filter.status}
                    options={CUTS.map((cut) => ({ value: cut, label: t(`detail.cuts.${cut}`) }))}
                    onChange={(status) => table.setFilter({ ...filter, status })}
                />
            </PagedTableToolbar>

            {error && !doomed ? <p className="text-sm text-danger">{error}</p> : null}
            {notice ? <p className="text-xs text-muted-foreground">{notice}</p> : null}

            {chosen.length > 0 ? (
                <SelectionBar
                    count={chosen.length}
                    label={t("detail.selection")}
                    busy={busy}
                    onDelete={() => askToDelete(chosen)}
                    onClear={selection.clear}
                />
            ) : null}

            <PagedTable<PointRow>
                state={table}
                columns={columns}
                estimate={56}
                getKey={(point) => point.id}
                empty={empty}
                noMatch={t("detail.noMatch")}
                sort={{ key: filter.sort, direction: filter.direction, onSort: sortBy }}
                messages={{
                    failed: tc("pagedTable.failed"),
                    retry: tc("pagedTable.retry"),
                    loadingMore: tc("pagedTable.loadingMore")
                }}
                renderRow={(point, row) => (
                    <CopyLine
                        key={point.id}
                        point={point}
                        row={row}
                        chosen={selection.isChosen(point.id)}
                        leaving={busy && (doomed?.some((one) => one.id === point.id) ?? false)}
                        canRestore={canRestore}
                        format={format}
                        onPress={(event) => selection.pressBox(point.id, event)}
                        onRestore={onRestore}
                        onDelete={() => askToDelete([point])}
                    />
                )}
            />

            {doomed ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => !open && !busy && setDoomed(null)}
                    name={lastOne ? resourceName : format.dateTime(doomed[0]?.takenAt ?? "")}
                    kind={t("detail.kind")}
                    requireTyping={lastOne}
                    title={t("detail.bulkTitle", { count: doomed.length })}
                    description={
                        <>
                            {doomed.length === 1 && doomed[0]
                                ? deleteBody(t, doomed[0])
                                : t("detail.bulkBody", { count: doomed.length })}
                            {lastOne ? (
                                <span className="mt-2 block font-medium text-danger">
                                    {t("detail.lastWarning")}
                                </span>
                            ) : null}
                        </>
                    }
                    confirmLabel={t("detail.deleteConfirm")}
                    pending={busy}
                    error={error}
                    onConfirm={() => void onConfirmDelete()}
                />
            ) : null}
        </div>
    );
}

/** One copy: what it is, where it is kept, and every verb a person reaches for. */
function CopyLine({
    point,
    row,
    chosen,
    leaving,
    canRestore,
    format,
    onPress,
    onRestore,
    onDelete
}: {
    point: PointRow;
    row: VirtualRowProps;
    chosen: boolean;
    /** Its removal is waiting for the server. */
    leaving: boolean;
    canRestore: boolean;
    format: ReturnType<typeof useDisplayFormat>;
    onPress: (event: MouseEvent) => void;
    onRestore: (copyId: string, where: string) => void;
    onDelete: () => void;
}) {
    const t = useTranslations("backups");
    const readable = point.copies.filter((copy) => copy.downloadable);
    const first = readable[0];
    const busyLabel = point.status === "deleting" ? t("detail.deleting") : t("detail.unfinished");
    const download = (copy: CopyRow) =>
        saveFile(`/api/backups/copies/${copy.id}/download`, `backup-${copy.id}`);

    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <tr
                    {...row}
                    aria-selected={chosen}
                    inert={leaving || undefined}
                    className={cn(
                        "border-t border-border align-top hover:bg-card-hover",
                        chosen && "bg-primary/5",
                        leaving && removingRow
                    )}
                >
                    <td className={`${CELL} w-8 px-2`}>
                        <Checkbox
                            aria-label={t("detail.selectNamed", {
                                when: format.dateTime(point.takenAt)
                            })}
                            checked={chosen}
                            onClick={(event) => {
                                event.stopPropagation();
                                onPress(event);
                            }}
                            // enigma: the press is read in onClick, which knows about shift for a range
                            onChange={() => undefined}
                        />
                    </td>
                    <td className={CELL}>
                        <span className="whitespace-nowrap">{format.dateTime(point.takenAt)}</span>
                        {point.status === "partial" ? (
                            <Badge variant="warning" className="ms-2">
                                {t("detail.partialBadge")}
                            </Badge>
                        ) : null}
                        {point.busy ? (
                            <Badge variant="neutral" className="ms-2">
                                <Loader2 className="size-3 animate-spin" />
                                {busyLabel}
                            </Badge>
                        ) : null}
                        {point.error ? <p className="text-xs text-danger">{point.error}</p> : null}
                    </td>
                    <td className={`${CELL} text-end tabular-nums text-muted-foreground`}>
                        {formatBytes(BigInt(point.sizeBytes))}
                    </td>
                    <td className={CELL}>
                        <ul className="flex flex-col gap-1">
                            {point.copies.map((copy) => (
                                <li
                                    key={copy.id}
                                    className="flex min-w-0 items-center gap-2 text-xs"
                                >
                                    <span
                                        className={`min-w-0 truncate ${copy.status === "available" ? "text-foreground" : "text-danger"}`}
                                        title={copy.destinationName}
                                    >
                                        {whereLabel(t, copy)}
                                    </span>
                                    {copy.status === "available" ? (
                                        copy.sealed ? (
                                            <Lock
                                                className="size-3.5 shrink-0 text-muted-foreground"
                                                aria-label={t("detail.encrypted")}
                                            >
                                                <title>{t("detail.encryptedHint")}</title>
                                            </Lock>
                                        ) : (
                                            <LockOpen
                                                className="size-3.5 shrink-0 text-muted-foreground"
                                                aria-label={t("detail.plain")}
                                            >
                                                <title>{t("detail.plainHint")}</title>
                                            </LockOpen>
                                        )
                                    ) : (
                                        <span
                                            className="shrink-0 text-danger"
                                            title={copy.error ?? ""}
                                        >
                                            {COPY_STATUSES.has(copy.status)
                                                ? t(
                                                      `detail.copyStatuses.${copy.status}` as NamespaceKey<"backups">
                                                  )
                                                : copy.status}
                                        </span>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </td>
                    <td className={`${CELL} text-xs text-muted-foreground`}>
                        {point.expiresAt
                            ? format.dateTime(point.expiresAt)
                            : point.status === "available" || point.status === "partial"
                              ? t("detail.kept")
                              : "-"}
                    </td>
                    <td className={ACTIONS_CELL}>
                        <div className={ACTIONS_ROW}>
                            {first ? (
                                <Button
                                    size="icon"
                                    variant="ghost"
                                    aria-label={t("detail.download", {
                                        where: whereLabel(t, first)
                                    })}
                                    title={t("detail.downloadTitle")}
                                    onClick={() => download(first)}
                                >
                                    <Download className="size-4" />
                                </Button>
                            ) : null}
                            {first && canRestore ? (
                                <Button
                                    size="icon"
                                    variant="ghost"
                                    aria-label={t("detail.restoreFrom", {
                                        where: whereLabel(t, first)
                                    })}
                                    title={t("detail.putBack")}
                                    onClick={() => onRestore(first.id, whereLabel(t, first))}
                                >
                                    <RotateCcw className="size-4" />
                                </Button>
                            ) : null}
                            <Button
                                size="icon"
                                variant="ghost"
                                aria-label={t("detail.delete")}
                                title={
                                    point.status === "deleting"
                                        ? busyLabel
                                        : point.busy
                                          ? t("detail.unfinishedHint")
                                          : t("detail.deleteEverywhere")
                                }
                                disabled={point.busy}
                                onClick={onDelete}
                            >
                                <Trash2 className="size-4" />
                            </Button>
                        </div>
                    </td>
                </tr>
            </ContextMenuTrigger>
            <ContextMenuContent>
                <ContextMenuLabel>{format.dateTime(point.takenAt)}</ContextMenuLabel>
                {readable.map((copy) => (
                    <ContextMenuItem key={`d-${copy.id}`} onSelect={() => download(copy)}>
                        {t("detail.downloadFrom", { where: whereLabel(t, copy) })}
                    </ContextMenuItem>
                ))}
                {canRestore
                    ? readable.map((copy) => (
                          <ContextMenuItem
                              key={`r-${copy.id}`}
                              onSelect={() => onRestore(copy.id, whereLabel(t, copy))}
                          >
                              {t("detail.restoreFrom", { where: whereLabel(t, copy) })}
                          </ContextMenuItem>
                      ))
                    : null}
                <ContextMenuSeparator />
                <ContextMenuItem variant="danger" disabled={point.busy} onSelect={onDelete}>
                    {t("detail.delete")}
                </ContextMenuItem>
            </ContextMenuContent>
        </ContextMenu>
    );
}
