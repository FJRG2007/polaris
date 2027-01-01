"use client";

/**
 * Trusted addresses, as the table every list in Polaris is: searchable, one row per
 * address with its note, who added it and when, remove one or many, and an empty state
 * that says what the list is for.
 *
 * Every change lands on screen first and is confirmed after: an address appears the
 * moment it is added, leaves the moment it is removed, and only a refusal puts it back,
 * with the reason in words. What the save does NOT wait for is reaching the servers'
 * own firewalls - that follows on the server and is reported on the row, because
 * waiting for it is what used to freeze the page.
 */

import { useEffect, useRef, useState } from "react";
import { Plus, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Checkbox,
    Skeleton,
    useRowSelection
} from "@polaris/ui";
import { AddressLink } from "./address-link";
import type { Mutate } from "./instance-panels";
import type { TrustedEntry } from "@/lib/waf-trusted";
import { TrustedAddDialog } from "./trusted-add-dialog";
import { useConfirm } from "@/components/confirm-dialog";
import { SelectionBar } from "@/components/selection-bar";
import type { SearchField } from "@polaris/core/search-text";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ListFilter, ListFilterEmpty, useListFilter } from "@/components/list-filter";
import { addWafTrustedAction, removeWafTrustedAction, retryWafTrustedLiftAction } from "./actions";

/** Long enough for the machines to have answered; the lift is bounded well under it. */
const LIFT_SETTLE_MS = 15_000;

const FIELDS: readonly SearchField<TrustedEntry>[] = [
    { text: (entry) => entry.address },
    { text: (entry) => entry.note ?? "" },
    { text: (entry) => entry.addedBy ?? "" }
];

export function TrustedTable({
    entries,
    loading,
    callerIp,
    mutate,
    onReload,
    onInspect
}: {
    entries: TrustedEntry[] | undefined;
    loading: boolean;
    callerIp?: string | null;
    mutate: Mutate;
    onReload: () => void;
    onInspect: (ip: string) => void;
}) {
    const t = useTranslations("firewall");
    const format = useDisplayFormat();
    const [confirm, confirmElement] = useConfirm();
    const [adding, setAdding] = useState(false);
    const rows = entries ?? [];
    const filter = useListFilter(rows, FIELDS);
    const selection = useRowSelection(filter.shown.map((entry) => entry.address));
    const canAddSelf =
        callerIp !== null &&
        callerIp !== undefined &&
        !rows.some((entry) => entry.address === callerIp);

    // The machines are reached after the save has answered, so the row cannot say how
    // that went until it has. Read the list again once it should have.
    const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(settle.current), []);
    const reloadSoon = () => {
        clearTimeout(settle.current);
        settle.current = setTimeout(onReload, LIFT_SETTLE_MS);
    };

    const add = (items: { address: string; note?: string }[]) => {
        const now = new Date().toISOString();
        mutate(
            (current) => {
                const have = new Set(current.trustedEntries?.map((entry) => entry.address));
                const fresh = items
                    .filter((item) => !have.has(item.address))
                    .map<TrustedEntry>((item) => ({
                        address: item.address,
                        note: item.note ?? null,
                        addedBy: null,
                        addedAt: now,
                        liftFailed: false
                    }));
                return {
                    ...current,
                    trustedEntries: [...(current.trustedEntries ?? []), ...fresh],
                    trusted: [...(current.trusted ?? []), ...fresh.map((entry) => entry.address)]
                };
            },
            () => addWafTrustedAction(items)
        );
        reloadSoon();
    };

    const remove = (addresses: string[]) => {
        const gone = new Set(addresses);
        mutate(
            (current) => ({
                ...current,
                trustedEntries: current.trustedEntries?.filter((entry) => !gone.has(entry.address)),
                trusted: current.trusted?.filter((address) => !gone.has(address))
            }),
            () => removeWafTrustedAction(addresses)
        );
        selection.clear();
    };

    const removeChosen = async () => {
        const chosen = selection.chosen;
        const ok = await confirm({
            title: t("trusted.removeManyTitle", { count: chosen.length }),
            description: t("trusted.removeManyBody"),
            confirmLabel: t("trusted.remove"),
            danger: true
        });
        if (ok) remove(chosen);
    };

    return (
        <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                    <ShieldCheck className="size-4 text-muted-foreground" />
                    {t("trusted.title")}
                    {rows.length > 0 ? <Badge>{String(rows.length)}</Badge> : null}
                </CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                    {canAddSelf ? (
                        <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={loading}
                            onClick={() => add([{ address: callerIp }])}
                        >
                            {t.rich("trusted.trustSelf", {
                                ip: callerIp,
                                mono: (chunks) => (
                                    <span key="ip" className="font-mono">
                                        {chunks}
                                    </span>
                                )
                            })}
                        </Button>
                    ) : null}
                    <Button type="button" size="sm" disabled={loading} onClick={() => setAdding(true)}>
                        <Plus className="size-4" />
                        {t("trusted.add")}
                    </Button>
                </div>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                <p className="text-xs text-muted-foreground">{t("trusted.intro")}</p>
                {loading ? (
                    <Skeleton className="h-24 w-full" />
                ) : rows.length === 0 ? (
                    <div className="flex flex-col items-center gap-3 rounded-md border border-dashed border-border px-4 py-8 text-center">
                        <p className="text-sm text-muted-foreground">{t("trusted.none")}</p>
                        <Button type="button" size="sm" onClick={() => setAdding(true)}>
                            <Plus className="size-4" />
                            {t("trusted.add")}
                        </Button>
                    </div>
                ) : (
                    <>
                        <ListFilter
                            value={filter.query}
                            onChange={filter.setQuery}
                            label={t("trusted.search")}
                        />
                        {selection.chosen.length > 0 ? (
                            <SelectionBar
                                count={selection.chosen.length}
                                label={t("trusted.selection")}
                                busy={false}
                                onDelete={() => void removeChosen()}
                                onClear={selection.clear}
                            />
                        ) : null}
                        {filter.shown.length === 0 ? (
                            <ListFilterEmpty
                                query={filter.term}
                                className="break-words py-4 text-center text-sm text-muted-foreground"
                            />
                        ) : (
                            <div className="-mx-2 overflow-x-auto" onKeyDown={selection.onKeyDown}>
                                <table className="w-full min-w-[40rem] text-sm">
                                    <thead>
                                        <tr className="text-start text-xs text-muted-foreground">
                                            <th scope="col" className="w-8 px-2 pb-2">
                                                <Checkbox
                                                    aria-label={t("trusted.selectAll")}
                                                    checked={selection.all}
                                                    indeterminate={selection.some}
                                                    onChange={selection.toggleAll}
                                                />
                                            </th>
                                            <th scope="col" className="px-2 pb-2 font-medium">
                                                {t("trusted.columns.address")}
                                            </th>
                                            <th scope="col" className="px-2 pb-2 font-medium">
                                                {t("trusted.columns.note")}
                                            </th>
                                            <th scope="col" className="px-2 pb-2 font-medium">
                                                {t("trusted.columns.addedBy")}
                                            </th>
                                            <th scope="col" className="px-2 pb-2 font-medium">
                                                {t("trusted.columns.added")}
                                            </th>
                                            <th scope="col" className="sr-only">
                                                {t("list.columns.actions")}
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {filter.shown.map((entry) => (
                                            <TrustedRow
                                                key={entry.address}
                                                entry={entry}
                                                chosen={selection.isChosen(entry.address)}
                                                callerIp={callerIp}
                                                when={format.dateTime}
                                                onChoose={(event) =>
                                                    selection.pressBox(entry.address, event)
                                                }
                                                onInspect={onInspect}
                                                onRemove={() => remove([entry.address])}
                                                onRetry={() => {
                                                    void retryWafTrustedLiftAction(entry.address);
                                                    reloadSoon();
                                                }}
                                            />
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </>
                )}
            </CardBody>
            <TrustedAddDialog
                open={adding}
                existing={rows.map((entry) => entry.address)}
                onClose={() => setAdding(false)}
                onAdd={(item) => {
                    setAdding(false);
                    add([item]);
                }}
            />
            {confirmElement}
        </Card>
    );
}

function TrustedRow({
    entry,
    chosen,
    callerIp,
    when,
    onChoose,
    onInspect,
    onRemove,
    onRetry
}: {
    entry: TrustedEntry;
    chosen: boolean;
    callerIp?: string | null;
    when: (iso: string) => string;
    onChoose: (event: React.MouseEvent) => void;
    onInspect: (ip: string) => void;
    onRemove: () => void;
    onRetry: () => void;
}) {
    const t = useTranslations("firewall");
    return (
        <tr
            aria-selected={chosen}
            className={chosen ? "border-t border-border bg-primary/5" : "border-t border-border"}
        >
            <td className="px-2 py-2 align-top">
                <Checkbox
                    aria-label={t("trusted.selectNamed", { ip: entry.address })}
                    checked={chosen}
                    onClick={onChoose}
                    onChange={() => undefined}
                />
            </td>
            <td className="px-2 py-2 align-top text-xs">
                {entry.address.includes("/") ? (
                    <span className="font-mono">{entry.address}</span>
                ) : (
                    <AddressLink ip={entry.address} callerIp={callerIp} onInspect={onInspect} />
                )}
                {entry.liftFailed ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Badge variant="danger">{t("trusted.liftFailed")}</Badge>
                        <button
                            type="button"
                            onClick={onRetry}
                            title={t("trusted.liftFailedHint")}
                            className="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
                        >
                            <RotateCcw className="size-3" />
                            {t("trusted.retry")}
                        </button>
                    </div>
                ) : null}
            </td>
            <td
                className="max-w-0 px-2 py-2 align-top text-xs text-muted-foreground"
                title={entry.note ?? undefined}
            >
                <span className="block truncate">{entry.note ?? "-"}</span>
            </td>
            <td className="px-2 py-2 align-top text-xs text-muted-foreground">
                {entry.addedBy ?? "-"}
            </td>
            <td className="whitespace-nowrap px-2 py-2 align-top text-xs text-muted-foreground">
                {entry.addedAt ? when(entry.addedAt) : t("trusted.before")}
            </td>
            <td className="px-2 py-2 text-end align-top">
                <button
                    type="button"
                    aria-label={t("trusted.removeNamed", { ip: entry.address })}
                    title={t("trusted.remove")}
                    onClick={onRemove}
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    <Trash2 className="size-3.5" />
                </button>
            </td>
        </tr>
    );
}
