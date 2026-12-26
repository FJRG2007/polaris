"use client";

/**
 * Who a network lets in: which kinds of device, and whether new ones wait to be
 * approved. Under the rule, the devices waiting, approved and refused, each decided
 * with one press or in bulk. A kind is a guess and the screen says so; "only
 * approved devices" is the one a renamed device cannot get past.
 */

import * as reads from "../../reads";
import { useState } from "react";
import * as ui from "@polaris/ui";
import { ChevronDown, Download } from "lucide-react";
import { useConfirm } from "@/components/confirm-dialog";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { DeviceList, type RowAction } from "./device-list";
import * as actions from "@/app/(app)/router/access-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DEVICE_KINDS } from "@/lib/router/equipment/access/shapes";
import type { NetworkAccessView } from "@/lib/router/equipment/access/service";

type Tab = "waiting" | "approved" | "refusedKind" | "denied";
type Kind = (typeof DEVICE_KINDS)[number];

const ACTIONS: Record<Tab, readonly RowAction[]> = {
    waiting: ["approve", "deny"],
    approved: ["forget", "deny"],
    refusedKind: ["approve", "deny"],
    denied: ["forget", "approve"]
};

/** The view as it is once `macs` are decided, shown before the router answers. */
function decided(view: NetworkAccessView, macs: readonly string[], action: RowAction) {
    const gone = new Set(macs);
    const all = [...view.waiting, ...view.approved, ...view.refusedKind, ...view.denied];
    const moved = all.filter((row) => gone.has(row.mac));
    const keep = (rows: NetworkAccessView["waiting"]) => rows.filter((row) => !gone.has(row.mac));
    const rows = {
        waiting: keep(view.waiting),
        approved: keep(view.approved),
        refusedKind: keep(view.refusedKind),
        denied: keep(view.denied)
    };
    if (action === "approve") rows.approved = [...moved, ...rows.approved];
    if (action === "deny") rows.denied = [...moved, ...rows.denied];
    const before = (list: readonly { mac: string }[]) => list.filter((one) => gone.has(one.mac)).length;
    return {
        ...view,
        ...rows,
        counts: {
            ...view.counts,
            waiting: view.counts.waiting - before(view.waiting),
            refusedKind: view.counts.refusedKind - before(view.refusedKind),
            denied: view.counts.denied - before(view.denied) + (action === "deny" ? moved.length : 0),
            approved:
                view.counts.approved +
                (action === "approve" ? moved.length : 0) -
                before(view.approved)
        }
    } satisfies NetworkAccessView;
}

export function NetworkAccess({
    routerId,
    networkId
}: {
    routerId: string;
    networkId: string;
}) {
    const t = useTranslations("router");
    const toast = ui.useToast();
    const [confirm, confirmElement] = useConfirm();
    const read = useVpnRead<NetworkAccessView>(
        `router:access:${routerId}:${networkId}`,
        () => reads.readNetworkAccessAction({ routerId, networkId }),
        t("errors.generic")
    );
    const view = read.data;
    const [strict, setStrict] = useState<boolean | null>(null);
    const [kinds, setKinds] = useState<readonly Kind[] | null | undefined>(undefined);
    const [approveCurrent, setApproveCurrent] = useState(true);
    const [tab, setTab] = useState<Tab>("waiting");
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [busy, setBusy] = useState(false);

    const shownStrict = strict ?? view?.strict ?? false;
    const shownKinds = kinds === undefined ? (view?.kinds ?? null) : kinds;
    const dirty =
        view !== null &&
        (shownStrict !== view.strict ||
            JSON.stringify(shownKinds ? [...shownKinds].sort() : null) !==
                JSON.stringify(view.kinds ? [...view.kinds].sort() : null));
    // A kind rule with no kind ticked is not a rule yet.
    const incomplete = shownKinds !== null && shownKinds.length === 0;

    async function fail(error: string) {
        await confirm({ title: error, alert: true });
    }

    async function save(confirmSelf = false) {
        if (!view || busy || incomplete) return;
        setBusy(true);
        const answer = await actions
            .saveRuleAction({
                routerId,
                networkId,
                kinds: shownKinds,
                strict: shownStrict,
                approveCurrent,
                confirmSelf
            })
            .catch(() => ({ error: t("errors.generic"), code: undefined }));
        setBusy(false);
        if (answer.error !== undefined) {
            if (answer.code === "clientSelf" && !confirmSelf) {
                const yes = await confirm({
                    title: t("access.self.title"),
                    description: t("access.self.body"),
                    confirmLabel: t("access.self.confirm"),
                    danger: true
                });
                if (yes) return save(true);
                return;
            }
            return fail(answer.error);
        }
        setStrict(null);
        setKinds(undefined);
        toast.show({ title: t("access.saved") });
        read.reload();
    }

    async function decide(macs: string[], action: RowAction) {
        if (!view || macs.length === 0 || busy) return;
        const before = view;
        setBusy(true);
        read.set(decided(view, macs, action));
        setSelected(new Set());
        const answer = await actions
            .decideAction({ routerId, networkId, macs, decision: action })
            .catch(() => ({ error: t("errors.generic") }));
        setBusy(false);
        if (answer.error !== undefined) {
            read.set(before);
            await fail(answer.error);
        } else toast.show({ title: t(`access.done.${action}`, { count: macs.length }) });
        read.reload();
    }

    async function exportCsv() {
        const answer = await actions.exportApprovedAction({ routerId, networkId });
        if ("error" in answer && answer.error) return fail(answer.error);
        if (!("csv" in answer)) return;
        const url = URL.createObjectURL(new Blob([answer.csv], { type: "text/csv" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = `approved-${networkId}.csv`;
        link.click();
        URL.revokeObjectURL(url);
    }

    const rows = view?.[tab] ?? [];
    const tabs = (["waiting", "approved", "refusedKind", "denied"] as const)
        .filter(
            (one) =>
                one === "waiting" || one === "approved" || (view?.counts[one] ?? 0) > 0 || tab === one
        )
        .map((one) => ({
            value: one,
            label: `${t(`access.tabs.${one}`)} (${view?.counts[one] ?? 0})`
        }));

    return (
        <section className="flex min-w-0 flex-col gap-4 rounded-lg border border-border p-4">
            <div className="flex min-w-0 flex-col gap-1">
                <h3 className="text-base font-semibold">{t("access.title")}</h3>
                <p className="text-sm text-muted-foreground">{t("access.intro")}</p>
            </div>
            {read.error && !view ? (
                <p role="alert" className="text-sm text-danger">
                    {read.error}
                </p>
            ) : view === null ? (
                <ui.Skeleton className="h-32 w-full" />
            ) : (
                <>
                    <div className="flex min-w-0 flex-col gap-3">
                        <label className="flex min-w-0 items-start gap-3">
                            <ui.Switch
                                checked={shownStrict}
                                onChange={setStrict}
                                aria-label={t("access.strict")}
                            />
                            <span className="flex min-w-0 flex-col">
                                <span className="text-sm font-medium">{t("access.strict")}</span>
                                <span className="text-xs text-muted-foreground">
                                    {t("access.strictHint")}
                                </span>
                            </span>
                        </label>
                        {shownStrict && !view.strict ? (
                            <label className="flex min-w-0 items-center gap-2 ps-12 text-sm">
                                <ui.Checkbox
                                    checked={approveCurrent}
                                    onChange={(event) => setApproveCurrent(event.target.checked)}
                                />
                                {t("access.approveCurrent")}
                            </label>
                        ) : null}
                        <label className="flex min-w-0 items-start gap-3">
                            <ui.Switch
                                checked={shownKinds !== null}
                                onChange={(on) => setKinds(on ? [...DEVICE_KINDS.slice(0, 1)] : null)}
                                aria-label={t("access.kindsSwitch")}
                            />
                            <span className="flex min-w-0 flex-col">
                                <span className="text-sm font-medium">{t("access.kindsSwitch")}</span>
                                <span className="text-xs text-muted-foreground">
                                    {t("access.kindsHint")}
                                </span>
                            </span>
                        </label>
                        {shownKinds !== null ? (
                            <div className="flex min-w-0 flex-col gap-2 ps-12">
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                    {DEVICE_KINDS.map((kind) => (
                                        <label key={kind} className="flex min-w-0 items-center gap-2 text-sm">
                                            <ui.Checkbox
                                                checked={shownKinds.includes(kind)}
                                                onChange={(event) =>
                                                    setKinds(
                                                        event.target.checked
                                                            ? [...shownKinds, kind]
                                                            : shownKinds.filter((one) => one !== kind)
                                                    )
                                                }
                                            />
                                            <span className="min-w-0 truncate">
                                                {t(`devices.kind.${kind}`)}
                                            </span>
                                        </label>
                                    ))}
                                </div>
                                <p className="text-xs text-muted-foreground">{t("access.guessNote")}</p>
                                {incomplete ? (
                                    <p role="status" className="text-xs text-warning">
                                        {t("access.pickKind")}
                                    </p>
                                ) : null}
                            </div>
                        ) : null}
                        <Advanced />
                        <div className="flex flex-wrap items-center gap-2">
                            <ui.Button
                                onClick={() => void save()}
                                disabled={!dirty || busy}
                                aria-disabled={incomplete || undefined}
                            >
                                {t("access.save")}
                            </ui.Button>
                            {view.limited ? (
                                <span className="text-xs text-muted-foreground">
                                    {t("access.partial")}
                                </span>
                            ) : null}
                        </div>
                    </div>

                    <div className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                            <ui.SegmentedControl
                                value={tab}
                                onValueChange={(next) => {
                                    setTab(next);
                                    setSelected(new Set());
                                }}
                                options={tabs}
                                aria-label={t("access.tabsLabel")}
                            />
                            {tab === "approved" && view.counts.approved > 0 ? (
                                <ui.Button size="sm" variant="ghost" onClick={() => void exportCsv()}>
                                    <Download aria-hidden="true" />
                                    {t("access.export")}
                                </ui.Button>
                            ) : null}
                        </div>
                        {selected.size > 0 ? (
                            <div
                                role="toolbar"
                                className="flex min-w-0 flex-wrap items-center gap-2 rounded-md bg-muted px-3 py-2"
                            >
                                <span className="text-sm">
                                    {t("access.selected", { count: selected.size })}
                                </span>
                                {ACTIONS[tab].map((action) => (
                                    <ui.Button
                                        key={action}
                                        size="sm"
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={() => void decide([...selected], action)}
                                    >
                                        {t(`access.actions.${action}`)}
                                    </ui.Button>
                                ))}
                            </div>
                        ) : tab === "waiting" && rows.length > 1 ? (
                            <div>
                                <ui.Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={busy}
                                    onClick={() =>
                                        void decide(
                                            rows.map((row) => row.mac),
                                            "approve"
                                        )
                                    }
                                >
                                    {t("access.approveAll", { count: rows.length })}
                                </ui.Button>
                            </div>
                        ) : null}
                        {rows.length === 0 ? (
                            <ui.EmptyState bare title={t(`access.empty.${tab}`)} />
                        ) : (
                            <DeviceList
                                rows={rows}
                                actions={ACTIONS[tab]}
                                selected={selected}
                                onSelect={(mac, on) =>
                                    setSelected((now) => {
                                        const next = new Set(now);
                                        if (on) next.add(mac);
                                        else next.delete(mac);
                                        return next;
                                    })
                                }
                                onAct={(macs, action) => void decide(macs, action)}
                                busy={busy}
                            />
                        )}
                        {view.counts[tab] > rows.length ? (
                            <p className="text-xs text-muted-foreground">
                                {t("access.moreRows", { shown: rows.length, total: view.counts[tab] })}
                            </p>
                        ) : null}
                    </div>
                </>
            )}
            {confirmElement}
        </section>
    );
}

/** The part a technician reads: what the rule does on the router, and what a repeater changes. */
function Advanced() {
    const t = useTranslations("router");
    const [open, setOpen] = useState(false);
    return (
        <div className="flex min-w-0 flex-col gap-2">
            <button
                type="button"
                onClick={() => setOpen((now) => !now)}
                aria-expanded={open}
                className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
            >
                <ChevronDown
                    className={`size-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
                    aria-hidden="true"
                />
                {t("access.advanced")}
            </button>
            {open ? (
                <div className="flex min-w-0 flex-col gap-2 rounded-md bg-muted/50 p-3 text-xs text-muted-foreground">
                    <p>{t("access.advancedRouter")}</p>
                    <p>{t("access.advancedRepeater")}</p>
                    <p>{t("access.advancedSync")}</p>
                </div>
            ) : null}
        </div>
    );
}
