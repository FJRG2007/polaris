"use client";

/**
 * A RouterOS router's queues. Simple: a smart queue on each internet line (the
 * fix for lag when the line is busy) with the line's real speeds. Advanced: every
 * simple queue with its live rate, the device caps of the Clients screen beside
 * them (one record, changed through the same action), and an editor for the rest.
 * Applied behind the router's own two-minute undo.
 */

import { useOptimisticRemove } from "@polaris/ui";
import * as ui from "@polaris/ui";
import * as reads from "../reads";
import { Field } from "../router-field";
import * as actions from "./queue-actions";
import { ReadFailure } from "../read-failure";
import { LISTED_ROW_FOCUS, listedRowId, useRevealListed } from "@/components/already-listed";
import { ShowMore, useVisible } from "../port-filter";
import { Pencil, Plus, Trash2 } from "lucide-react";
import * as clientActions from "../clients/actions";
import { useEffect, useMemo, useRef, useState } from "react";
import { AdvancedSection } from "./advanced-section";
import { CapDialog, QueueDialog } from "./queue-dialogs";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ROLLBACK_SECONDS } from "@/lib/router/equipment/reconcile";
import {
    formatRate,
    MAX_SMART,
    SMART_KINDS,
    smartInputSchema,
    type QueueRow,
    type SmartKind,
    type SmartLine
} from "@/lib/router/equipment/queues";

/** How often the live rates are read while the tab is open. */
const POLL_MS = 5_000;

interface Draft {
    on: boolean;
    kind: SmartKind;
    down: string;
    up: string;
}

const draftOf = (row: QueueRow | undefined): Draft => ({
    on: row !== undefined,
    kind: row?.smart ?? "cake",
    down: row?.maxDown ? String(Math.round(row.maxDown / 1e6)) : "",
    up: row?.maxUp ? String(Math.round(row.maxUp / 1e6)) : ""
});

export function QueuesPanel({
    routerId,
    lines
}: {
    routerId: string;
    /** The ports that carry the internet, from the router's own status. */
    lines: readonly string[];
}) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [confirm, confirmElement] = useConfirm();
    const read = useVpnRead(
        `router:equipment:queues:${routerId}`,
        () => reads.readQueuesAction({ id: routerId }),
        t("errors.generic")
    );
    const [busy, setBusy] = useState(false);
    const [drafts, setDrafts] = useState<Record<string, Draft>>({});
    const [editing, setEditing] = useState<QueueRow | "new" | null>(null);
    const [capping, setCapping] = useState<QueueRow | null>(null);
    const rows = read.data?.rows ?? null;
    const removal = useOptimisticRemove(rows ?? [], (row) => rowKey(row));
    const shown = useVisible(routerId);
    const pending = useRef(false);
    const { reveal, onCloseAutoFocus } = useRevealListed();
    const ports = useMemo(() => [...new Set(lines)].slice(0, MAX_SMART), [lines]);

    // The live rates follow the router; a draft being typed in is never replaced.
    const { poll } = read;
    useEffect(() => {
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") poll();
        }, POLL_MS);
        return () => clearInterval(timer);
    }, [poll]);

    const smart = useMemo(
        () =>
            new Map((rows ?? []).filter((one) => one.kind === "smart").map((one) => [one.id, one])),
        [rows]
    );
    const draft = (port: string): Draft => drafts[port] ?? draftOf(smart.get(port));
    const patch = (port: string, change: Partial<Draft>) =>
        setDrafts((now) => ({ ...now, [port]: { ...draft(port), ...change } }));

    const wanted: SmartLine[] = ports.flatMap((port) => {
        const one = draft(port);
        return one.on
            ? [{ interface: port, kind: one.kind, down: Number(one.down), up: Number(one.up) }]
            : [];
    });
    const checked = smartInputSchema.safeParse({ routerId, lines: wanted });
    const same =
        wanted.length === smart.size &&
        wanted.every((one) => {
            const row = smart.get(one.interface);
            return (
                row &&
                row.smart === one.kind &&
                Math.round((row.maxDown ?? 0) / 1e6) === one.down &&
                Math.round((row.maxUp ?? 0) / 1e6) === one.up
            );
        });
    const dirty = rows !== null && !same;

    /** Runs a change under the router's undo window and says how it went. */
    async function run(
        call: () => Promise<{ error?: string }>,
        done: string,
        after?: () => void
    ): Promise<boolean> {
        if (pending.current) return false;
        pending.current = true;
        setBusy(true);
        const answer = await call().catch(() => ({ error: t("errors.generic") }));
        pending.current = false;
        setBusy(false);
        if (answer.error !== undefined) {
            await confirm({ title: answer.error, alert: true });
            return false;
        }
        toast.show({ title: done });
        after?.();
        read.reload();
        return true;
    }

    async function applySmart() {
        if (!checked.success || pending.current) return;
        const yes = await confirm({
            title: t("queues.applyTitle"),
            description: t("queues.applyBody", { seconds: ROLLBACK_SECONDS }),
            confirmLabel: t("apply")
        });
        if (yes)
            await run(
                () => actions.saveSmartQueueAction(checked.data),
                t("queues.applied"),
                () => setDrafts({})
            );
    }

    async function remove(row: QueueRow) {
        if (pending.current) return;
        const yes = await confirm({
            title: t("queues.removeTitle", { name: row.name }),
            description: t(row.kind === "client" ? "queues.removeCapBody" : "queues.removeBody"),
            confirmLabel: t("remove"),
            danger: true
        });
        if (!yes) return;
        await removal.remove(
            rowKey(row),
            () =>
                row.kind === "client"
                    ? clientActions.limitClientAction({ routerId, mac: row.mac ?? "", limit: null })
                    : actions.removeQueueAction({ routerId, id: row.id }),
            {
                onRemoved: () => {
                    toast.show({ title: t("queues.removed") });
                    read.reload();
                }
            }
        );
    }

    return (
        <section className="flex min-w-0 flex-col gap-2">
            <h3 className="text-sm font-medium">{t("queues.title")}</h3>
            <p className="text-xs text-muted-foreground">{t("queues.smartHint")}</p>
            <ReadFailure error={read.error} onRetry={read.reload} />
            {rows === null ? (
                read.error ? null : (
                    <ui.Skeleton className="h-16 w-full" />
                )
            ) : ports.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("queues.noLines")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col gap-2">
                    {ports.map((port) => {
                        const one = draft(port);
                        const live = smart.get(port);
                        return (
                            <li
                                key={port}
                                className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-2"
                            >
                                <div className="flex min-w-0 items-center justify-between gap-3">
                                    <div className="min-w-0">
                                        <p className="truncate text-sm font-medium" title={port}>
                                            {port}
                                        </p>
                                        <p className="text-xs text-muted-foreground">
                                            {live
                                                ? t("queues.liveLine", {
                                                      down: formatRate(live.liveDown),
                                                      up: formatRate(live.liveUp)
                                                  })
                                                : t("queues.lineOff")}
                                        </p>
                                    </div>
                                    <ui.Switch
                                        checked={one.on}
                                        onChange={(on) => patch(port, { on })}
                                        aria-label={t("queues.smartFor", { port })}
                                    />
                                </div>
                                {one.on ? (
                                    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
                                        <Field
                                            id={`sqm-down-${port}`}
                                            label={`${t("queues.lineDown")} *`}
                                            hint={t("queues.lineHint")}
                                        >
                                            <ui.Input
                                                id={`sqm-down-${port}`}
                                                inputMode="numeric"
                                                className="font-mono"
                                                value={one.down}
                                                onChange={(event) =>
                                                    patch(port, {
                                                        down: event.target.value.replace(
                                                            /[^0-9]/g,
                                                            ""
                                                        )
                                                    })
                                                }
                                            />
                                        </Field>
                                        <Field
                                            id={`sqm-up-${port}`}
                                            label={`${t("queues.lineUp")} *`}
                                        >
                                            <ui.Input
                                                id={`sqm-up-${port}`}
                                                inputMode="numeric"
                                                className="font-mono"
                                                value={one.up}
                                                onChange={(event) =>
                                                    patch(port, {
                                                        up: event.target.value.replace(
                                                            /[^0-9]/g,
                                                            ""
                                                        )
                                                    })
                                                }
                                            />
                                        </Field>
                                        <Field id={`sqm-kind-${port}`} label={t("queues.method")}>
                                            <ui.Select
                                                id={`sqm-kind-${port}`}
                                                aria-label={t("queues.method")}
                                                value={one.kind}
                                                onValueChange={(kind) =>
                                                    patch(port, { kind: kind as SmartKind })
                                                }
                                                options={SMART_KINDS.map((value) => ({
                                                    value,
                                                    label: t(`queues.kinds.${value}`)
                                                }))}
                                            />
                                        </Field>
                                    </div>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}
            {dirty ? (
                <div className="flex min-w-0 justify-end">
                    <ui.Button
                        size="sm"
                        aria-disabled={busy || !checked.success}
                        onClick={() => void applySmart()}
                    >
                        {t("apply")}
                    </ui.Button>
                </div>
            ) : null}
            <AdvancedSection className="mt-1">
                <div className="flex min-w-0 flex-col gap-2 sm:col-span-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <p className="text-sm font-medium">{t("queues.listTitle")}</p>
                        <ui.Button
                            className="ms-auto"
                            size="sm"
                            variant="outline"
                            onClick={() => setEditing("new")}
                        >
                            <Plus className="size-4" aria-hidden />
                            {t("queues.add")}
                        </ui.Button>
                    </div>
                    {rows === null ? null : rows.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("queues.empty")}</p>
                    ) : (
                        <div className="min-w-0 overflow-x-auto">
                            <table className="w-full min-w-[40rem] text-start text-sm">
                                <thead>
                                    <tr>
                                        {(["name", "target", "limit", "now", ""] as const).map(
                                            (key, at) => (
                                                <th key={at} className="pb-1 pe-3 font-normal">
                                                    {key ? t(`queues.cols.${key}`) : ""}
                                                </th>
                                            )
                                        )}
                                    </tr>
                                </thead>
                                <tbody>
                                    {removal.among(rows).slice(0, shown.visible).map((row) => (
                                        <QueueTableRow
                                            key={rowKey(row)}
                                            row={row}
                                            busy={busy}
                                            onEdit={() =>
                                                row.kind === "client"
                                                    ? setCapping(row)
                                                    : setEditing(row)
                                            }
                                            onRemove={() => void remove(row)}
                                        />
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {rows ? (
                        <ShowMore remaining={rows.length - shown.visible} onMore={shown.more} />
                    ) : null}
                </div>
            </AdvancedSection>
            {editing ? (
                <QueueDialog
                    routerId={routerId}
                    row={editing === "new" ? null : editing}
                    listed={rows ?? []}
                    busy={busy}
                    onClose={() => setEditing(null)}
                    onShow={(existing) => {
                        reveal(listedRowId("queues", rowKey(existing)));
                        setEditing(null);
                    }}
                    onCloseAutoFocus={onCloseAutoFocus}
                    onSave={(input) =>
                        void run(
                            () => actions.saveQueueAction(input),
                            t("queues.saved"),
                            () => setEditing(null)
                        )
                    }
                />
            ) : null}
            {capping ? (
                <CapDialog
                    row={capping}
                    busy={busy}
                    onClose={() => setCapping(null)}
                    onSave={(limit) =>
                        void run(
                            () =>
                                clientActions.limitClientAction({
                                    routerId,
                                    mac: capping.mac ?? "",
                                    limit
                                }),
                            t("queues.saved"),
                            () => setCapping(null)
                        )
                    }
                />
            ) : null}
            {confirmElement}
        </section>
    );
}

const rowKey = (row: QueueRow) => `${row.kind}:${row.id}`;

function QueueTableRow({
    row,
    busy,
    onEdit,
    onRemove
}: {
    row: QueueRow;
    busy: boolean;
    onEdit: () => void;
    onRemove: () => void;
}) {
    const t = useTranslations("router");
    const editable = row.kind === "custom" || row.kind === "client";
    return (
        <tr
            id={listedRowId("queues", rowKey(row))}
            tabIndex={-1}
            className={`border-t border-border align-top ${LISTED_ROW_FOCUS}`}
        >
            <td className="max-w-[14rem] py-1.5 pe-3">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="truncate" title={row.name}>
                        {row.name}
                    </span>
                    <ui.Badge variant={row.kind === "other" ? "neutral" : "primary"}>
                        {t(`queues.kindNames.${row.kind}`)}
                    </ui.Badge>
                    {row.disabled ? (
                        <ui.Badge variant="warning">{t("queues.paused")}</ui.Badge>
                    ) : null}
                </div>
                {row.schedule ? (
                    <p className="text-xs text-muted-foreground">
                        {t("queues.scheduled", { from: row.schedule.from, to: row.schedule.to })}
                    </p>
                ) : null}
            </td>
            <td
                className="max-w-[12rem] truncate py-1.5 pe-3 font-mono text-xs"
                title={row.targets.join(", ")}
            >
                {row.targets.join(", ") || "-"}
            </td>
            <td className="py-1.5 pe-3 whitespace-nowrap">
                {row.maxDown === null && row.maxUp === null
                    ? t("queues.noLimit")
                    : t("queues.rates", {
                          down: formatRate(row.maxDown),
                          up: formatRate(row.maxUp)
                      })}
            </td>
            <td className="py-1.5 pe-3 whitespace-nowrap text-muted-foreground">
                {t("queues.rates", { down: formatRate(row.liveDown), up: formatRate(row.liveUp) })}
            </td>
            <td className="py-1.5 text-end whitespace-nowrap">
                {editable ? (
                    <>
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("edit")}
                            aria-disabled={busy}
                            onClick={onEdit}
                        >
                            <Pencil className="size-4" aria-hidden />
                        </ui.Button>
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            aria-label={t("remove")}
                            aria-disabled={busy}
                            onClick={onRemove}
                        >
                            <Trash2 className="size-4" aria-hidden />
                        </ui.Button>
                    </>
                ) : null}
            </td>
        </tr>
    );
}
