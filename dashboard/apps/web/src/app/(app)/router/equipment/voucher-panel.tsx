"use client";

/**
 * The access codes of a portal network as a table: searched, cut and sorted on
 * the server a page at a time, with rows that can be chosen and changed together.
 * Issuing and editing take the table's place rather than opening over the dialog.
 */

import * as ui from "@polaris/ui";
import * as actions from "./portal-actions";
import { writeClipboardText } from "@polaris/ui/clipboard";
import { downloadBytes } from "@/lib/download";
import { durationText } from "./duration-field";
import { VoucherIssueForm } from "./voucher-issue";
import { useCallback, useMemo, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { SelectionBar } from "@/components/selection-bar";
import { vouchersCsv } from "@/lib/router/portal/voucher-csv";
import type { VoucherView } from "@/lib/router/portal/service";
import { useDisplayFormat } from "@/components/display-format";
import { VoucherEditForm, type EditKind } from "./voucher-edit";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { LoadPage } from "@/components/paged-list/use-paged-list";
import { bytesLabel, dataLabel, printVouchers } from "./voucher-labels";
import { Ban, Copy, Download, Pencil, Plus, Printer } from "lucide-react";
import type { VirtualRowProps } from "@/components/paged-list/virtual-table-body";
import {
    applyPatch,
    optimisticPatch,
    type VoucherOp,
    type VoucherPatch
} from "@/lib/router/portal/voucher-optimistic";
import {
    formatCode,
    MAX_BULK_VOUCHERS,
    VOUCHER_STATUSES,
    type VoucherCut,
    type VoucherSort
} from "@/lib/router/portal/schema";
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

const FIRST_CUT: VoucherCut = { status: "all", sort: "createdAt", direction: "desc" };

const TONE = {
    scheduled: "neutral",
    unused: "success",
    used: "primary",
    spent: "warning",
    expired: "neutral",
    revoked: "danger"
} as const;

const usable = (row: VoucherView) =>
    row.status === "scheduled" || row.status === "unused" || row.status === "used";

type View =
    | { kind: "table" }
    | { kind: "issue" }
    | { kind: EditKind; rows: VoucherView[] };

export function VoucherPanel({
    routerId,
    networkId,
    networkName
}: {
    routerId: string;
    networkId: string;
    networkName: string;
}) {
    const t = useTranslations("router");
    const tc = useTranslations("components");
    const format = useDisplayFormat();
    const [confirm, confirmElement] = useConfirm();
    const load = useCallback<LoadPage<VoucherView, Narrowing<VoucherCut>>>(
        (cursor, params, limit) =>
            actions.listVouchersAction({ r: routerId, n: networkId }, cursor, params, limit),
        [routerId, networkId]
    );
    const table = usePagedTable<VoucherView, VoucherCut>({
        cacheKey: `router:portal:vouchers:${routerId}:${networkId}`,
        load,
        filter: FIRST_CUT
    });
    const [patch, setPatch] = useState<VoucherPatch>(new Map());
    const items = useMemo(() => applyPatch(table.list.items, patch), [table.list.items, patch]);
    const ids = useMemo(() => items.map((row) => row.id), [items]);
    const selection = ui.useRowSelection(ids);
    const chosen = useMemo(
        () => items.filter((row) => selection.chosen.includes(row.id)),
        [items, selection.chosen]
    );
    const [view, setView] = useState<View>({ kind: "table" });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [fresh, setFresh] = useState<VoucherView[]>([]);

    async function act(rows: readonly VoucherView[], op: VoucherOp) {
        if (busy || rows.length === 0) return;
        setBusy(true);
        setError(null);
        setNotice(null);
        setView({ kind: "table" });
        setPatch(optimisticPatch(rows, op, new Date()));
        const answer = await actions
            .bulkVouchersAction({
                ...op,
                r: routerId,
                n: networkId,
                ids: rows.map((row) => row.id)
            })
            .catch(() => ({ error: t("errors.generic") }));
        if (answer.error !== undefined) setError(answer.error);
        else {
            if (op.op === "delete") selection.forget(rows.map((row) => row.id));
            await table.list.refresh();
        }
        setPatch(new Map());
        setBusy(false);
    }

    async function revoke(rows: readonly VoucherView[]) {
        const agreed = await confirm({
            title: t("portal.revokeVoucherTitle", { count: rows.length }),
            description: t("portal.revokeVoucherBody"),
            confirmLabel: t("portal.revoke"),
            danger: true
        });
        if (agreed) void act(rows, { op: "revoke" });
    }

    async function remove(rows: readonly VoucherView[]) {
        const agreed = await confirm({
            title: t("portal.deleteVoucherTitle", { count: rows.length }),
            description: t("portal.deleteVoucherBody"),
            confirmLabel: t("portal.deleteGuest"),
            danger: true
        });
        if (agreed) void act(rows, { op: "delete" });
    }

    function print(rows: readonly VoucherView[]) {
        setError(null);
        const cards = rows.filter(usable);
        if (cards.length === 0) return setError(t("portal.nothingToPrint"));
        if (!printVouchers(cards, networkName, t)) setError(t("portal.popup"));
    }

    function exportCsv(rows: readonly VoucherView[]) {
        const headings = [
            t("portal.columns.code"),
            t("portal.columns.status"),
            t("portal.assignedTo"),
            t("portal.contact"),
            t("portal.label"),
            t("portal.devices"),
            t("portal.csv.usedMinutes"),
            t("portal.csv.limitMinutes"),
            t("portal.csv.usedMegabytes"),
            t("portal.csv.limitMegabytes"),
            t("portal.columns.expires"),
            t("portal.columns.created")
        ];
        const csv = vouchersCsv(headings, rows, (status) => t(`portal.status.${status}`));
        downloadBytes(
            new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }),
            `codes-${networkId}.csv`
        );
    }

    async function copy(rows: readonly VoucherView[]) {
        setError(null);
        try {
            await writeClipboardText(rows.map((row) => formatCode(row.code)).join("\n"));
            setNotice(t("portal.copied", { count: rows.length }));
        } catch {
            setError(t("errors.generic"));
        }
    }

    const filter = table.filter;
    const sortBy = (key: string) =>
        table.setFilter({
            ...filter,
            sort: key as VoucherSort,
            direction: filter.sort === key && filter.direction === "desc" ? "asc" : "desc"
        });

    if (view.kind === "issue")
        return (
            <VoucherIssueForm
                routerId={routerId}
                networkId={networkId}
                onCancel={() => setView({ kind: "table" })}
                onIssued={(made, said) => {
                    setFresh(made);
                    setNotice(said);
                    setView({ kind: "table" });
                    void table.list.refresh();
                }}
            />
        );
    if (view.kind !== "table")
        return (
            <VoucherEditForm
                kind={view.kind}
                rows={view.rows}
                onCancel={() => setView({ kind: "table" })}
                onSubmit={(op) => void act(view.rows, op)}
            />
        );

    const columns = [
        {
            label: t("portal.selectAll"),
            className: "w-8 px-2",
            header: (
                <ui.Checkbox
                    aria-label={t("portal.selectAll")}
                    checked={selection.all}
                    indeterminate={selection.some}
                    disabled={ids.length === 0}
                    onChange={selection.toggleAll}
                />
            )
        },
        { label: t("portal.columns.code"), sortKey: "code" },
        { label: t("portal.columns.status") },
        { label: t("portal.assignedTo"), sortKey: "assignedName" },
        { label: t("portal.label"), sortKey: "label" },
        { label: t("portal.devices"), sortKey: "devices" },
        { label: t("portal.columns.time"), sortKey: "usedSeconds" },
        { label: t("portal.dataLimit"), sortKey: "usedBytes" },
        { label: t("portal.columns.expires"), sortKey: "expiresAt" },
        { label: t("portal.columns.created"), sortKey: "createdAt" },
        {
            label: t("portal.columns.actions"),
            header: <span className="sr-only">{t("portal.columns.actions")}</span>
        }
    ];
    const tooMany = chosen.length > MAX_BULK_VOUCHERS;
    const blocked = busy || tooMany;

    return (
        <div className="flex min-w-0 flex-col gap-2" onKeyDown={selection.onKeyDown}>
            <PagedTableToolbar
                query={table.query}
                setQuery={table.setQuery}
                searchLabel={t("portal.search")}
            >
                <PagedTableFilter
                    label={t("portal.columns.status")}
                    value={filter.status}
                    options={(["all", ...VOUCHER_STATUSES] as const).map((status) => ({
                        value: status,
                        label:
                            status === "all"
                                ? t("portal.allStatuses")
                                : t(`portal.status.${status}`)
                    }))}
                    onChange={(status) => table.setFilter({ ...filter, status })}
                />
                <ui.Button type="button" onClick={() => setView({ kind: "issue" })}>
                    <Plus aria-hidden />
                    {t("portal.issue")}
                </ui.Button>
            </PagedTableToolbar>

            {error ? (
                <p role="alert" className="text-xs text-danger">
                    {error}
                </p>
            ) : null}
            {notice ? (
                <p role="status" className="text-xs text-muted-foreground">
                    {notice}
                </p>
            ) : null}
            {fresh.length > 0 ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-2 text-sm">
                    <span className="min-w-0 flex-1">
                        {t("portal.issued", { count: fresh.length })}
                    </span>
                    <ui.Button type="button" size="sm" onClick={() => print(fresh)}>
                        <Printer aria-hidden />
                        {t("portal.print")}
                    </ui.Button>
                </div>
            ) : null}

            {chosen.length > 0 ? (
                <SelectionBar
                    count={chosen.length}
                    label={t("portal.selection")}
                    busy={blocked}
                    onDelete={() => void remove(chosen)}
                    onClear={selection.clear}
                >
                    <ui.Button size="sm" variant="ghost" disabled={blocked} onClick={() => void revoke(chosen)}>
                        <Ban aria-hidden />
                        {t("portal.revoke")}
                    </ui.Button>
                    {(["extend", "note", "assign"] as const).map((kind) => (
                        <ui.Button
                            key={kind}
                            size="sm"
                            variant="ghost"
                            disabled={blocked}
                            onClick={() => setView({ kind, rows: chosen })}
                        >
                            {t(`portal.bulk.${kind}`)}
                        </ui.Button>
                    ))}
                    <ui.Button size="sm" variant="ghost" onClick={() => print(chosen)}>
                        <Printer aria-hidden />
                        {t("portal.print")}
                    </ui.Button>
                    <ui.Button size="sm" variant="ghost" onClick={() => exportCsv(chosen)}>
                        <Download aria-hidden />
                        {t("portal.exportCsv")}
                    </ui.Button>
                    <ui.Button size="sm" variant="ghost" onClick={() => void copy(chosen)}>
                        <Copy aria-hidden />
                        {t("portal.copy")}
                    </ui.Button>
                </SelectionBar>
            ) : null}
            {tooMany ? (
                <p role="alert" className="text-xs text-danger">
                    {t("portal.tooMany", { max: MAX_BULK_VOUCHERS })}
                </p>
            ) : null}

            {/* Its own scrolling box, which the table windows its rows against. */}
            <div
                data-shell-scroll=""
                className="max-h-[55dvh] min-w-0 overflow-auto overscroll-contain [&>div]:w-max [&>div]:min-w-full [&>div]:overflow-visible"
            >
                <PagedTable<VoucherView>
                    state={{ ...table, list: { ...table.list, items } }}
                    columns={columns}
                    estimate={52}
                    getKey={(row) => row.id}
                    empty={
                        <p className="rounded-lg border border-border px-3 py-10 text-center text-sm text-muted-foreground">
                            {t("portal.noVouchers")}
                        </p>
                    }
                    noMatch={t("portal.noMatch")}
                    sort={{ key: filter.sort, direction: filter.direction, onSort: sortBy }}
                    messages={{
                        failed: tc("pagedTable.failed"),
                        retry: tc("pagedTable.retry"),
                        loadingMore: tc("pagedTable.loadingMore")
                    }}
                    renderRow={(row, line: VirtualRowProps) => (
                        <tr
                            key={row.id}
                            {...line}
                            aria-selected={selection.isChosen(row.id)}
                            className={`border-t border-border align-middle hover:bg-card-hover ${selection.isChosen(row.id) ? "bg-primary/5" : ""}`}
                        >
                            <td className={`${CELL} w-8 px-2`}>
                                <ui.Checkbox
                                    aria-label={t("portal.selectNamed", { code: formatCode(row.code) })}
                                    checked={selection.isChosen(row.id)}
                                    onClick={(event) => {
                                        event.stopPropagation();
                                        selection.pressBox(row.id, event);
                                    }}
                                    // enigma: the press is read in onClick, which knows about shift for a range
                                    onChange={() => undefined}
                                />
                            </td>
                            <td className={`${CELL} whitespace-nowrap`}>
                                <span className="inline-flex items-center gap-1">
                                    <span className="font-mono text-xs">{formatCode(row.code)}</span>
                                    <ui.CopyButton value={row.code} label={t("portal.code")} />
                                </span>
                            </td>
                            <td className={`${CELL} whitespace-nowrap`}>
                                <ui.Badge variant={TONE[row.status]}>
                                    {t(`portal.status.${row.status}`)}
                                </ui.Badge>
                            </td>
                            <td className={CELL}>
                                <span className="block max-w-48 truncate" title={row.assignedName}>
                                    {row.assignedName || "-"}
                                </span>
                                {row.assignedContact ? (
                                    <span
                                        className="block max-w-48 truncate text-xs text-muted-foreground"
                                        title={row.assignedContact}
                                    >
                                        {row.assignedContact}
                                    </span>
                                ) : null}
                            </td>
                            <td className={CELL}>
                                <span className="block max-w-40 truncate" title={row.label}>
                                    {row.label || "-"}
                                </span>
                            </td>
                            <td className={`${CELL} whitespace-nowrap tabular-nums`}>
                                {row.online ?? "-"} / {row.devices}
                            </td>
                            <td className={`${CELL} whitespace-nowrap text-xs`}>
                                {row.usedSeconds === null
                                    ? "-"
                                    : durationText(Math.floor(row.usedSeconds / 60), t)}
                                {" / "}
                                {row.limitMinutes === null
                                    ? t("portal.noLimit")
                                    : durationText(row.limitMinutes, t)}
                            </td>
                            <td className={`${CELL} whitespace-nowrap text-xs`}>
                                {row.usedBytes === null ? "-" : bytesLabel(row.usedBytes)}
                                {" / "}
                                {row.limitMegabytes === null
                                    ? t("portal.noLimit")
                                    : dataLabel(row.limitMegabytes, t)}
                            </td>
                            <td className={`${CELL} whitespace-nowrap text-xs text-muted-foreground`}>
                                {format.dateTime(row.expiresAt)}
                                {row.status === "scheduled" && row.startsAt ? (
                                    <span className="block">
                                        {t("portal.startsOn", { date: format.dateTime(row.startsAt) })}
                                    </span>
                                ) : null}
                            </td>
                            <td className={`${CELL} whitespace-nowrap text-xs text-muted-foreground`}>
                                {format.dateTime(row.createdAt)}
                            </td>
                            <td className={ACTIONS_CELL}>
                                <div className={ACTIONS_ROW}>
                                    <ui.Button
                                        type="button"
                                        size="icon-sm"
                                        variant="ghost"
                                        aria-label={t("portal.edit")}
                                        title={t("portal.edit")}
                                        disabled={busy}
                                        onClick={() => setView({ kind: "edit", rows: [row] })}
                                    >
                                        <Pencil aria-hidden />
                                    </ui.Button>
                                    {usable(row) || row.status === "spent" ? (
                                        <ui.Button
                                            type="button"
                                            size="icon-sm"
                                            variant="ghost"
                                            aria-label={t("portal.revoke")}
                                            title={t("portal.revoke")}
                                            disabled={busy}
                                            onClick={() => void revoke([row])}
                                        >
                                            <Ban aria-hidden />
                                        </ui.Button>
                                    ) : null}
                                </div>
                            </td>
                        </tr>
                    )}
                />
            </div>
            {confirmElement}
        </div>
    );
}
