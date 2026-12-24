"use client";

/**
 * Venues: a business's bars and restaurants, read from the app that runs them
 * through the `venue-ledger/1` feed, with no automation to build. "Connect a
 * <app> venue" shows only on an organization's books, to someone who manages
 * them, when an installed app offers venues the reader may see there. Each
 * connected venue shows its sales, purchases, food cost, margin, tips and
 * refunds for a period, sales by day and by category, purchases by supplier
 * and the price alerts its purchases raised. Opening the screen reads again,
 * in the background, any venue not read in the last 15 minutes.
 */

import Link from "next/link";
import { cn } from "@polaris/ui";
import * as actions from "../actions/books";
import { hostUi } from "@polaris/app-host/client";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { RefreshCw, Store, TriangleAlert, Unplug } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, EmptyState, Select, Skeleton, useToast } from "@polaris/ui";
import type { AccountView, SettingsView, VenueLinkView, VenueMetricsView, VenuesPageView } from "../model/views";

type Period = "thisMonth" | "lastMonth" | "last3" | "thisYear" | "last12";
const PERIODS: readonly Period[] = ["thisMonth", "lastMonth", "last3", "thisYear", "last12"];

function shift(month: string, by: number): string {
    const [year, number] = month.split("-").map(Number) as [number, number];
    const index = year * 12 + (number - 1) + by;
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** The months a period covers, as of today. */
export function periodMonths(period: Period, today = new Date().toISOString().slice(0, 7)): { from: string; to: string } {
    switch (period) {
        case "lastMonth":
            return { from: shift(today, -1), to: shift(today, -1) };
        case "last3":
            return { from: shift(today, -2), to: today };
        case "thisYear":
            return { from: `${today.slice(0, 4)}-01`, to: today };
        case "last12":
            return { from: shift(today, -11), to: today };
        default:
            return { from: today, to: today };
    }
}

export function VenuesScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [connecting, setConnecting] = useState<string | null>(null);
    const [selected, setSelected] = useState<string | null>(null);
    const [syncing, setSyncing] = useState<string | null>(null);
    const read = useCallback(async () => (await unwrap(() => actions.readVenuesAction(), t("errors.readFailed"))).page, [t]);
    const page = useFinanceRead<VenuesPageView>("venues", read);
    const data = page.data;
    const staleChecked = useRef(false);

    // After the screen is drawn, anything not read lately is read again; the figures swap in when it is done.
    useEffect(() => {
        if (staleChecked.current || !data || !manager || data.links.length === 0) return;
        staleChecked.current = true;
        void actions.syncStaleVenuesAction().then((answer) => {
            if (answer.ok && answer.synced > 0) page.refresh();
        });
    }, [data, manager, page]);

    const links = data?.links ?? [];
    const current = links.find((link) => link.id === selected) ?? links[0] ?? null;
    const linked = new Set(links.map((link) => `${link.provider}:${link.venueId}`));

    const syncNow = async (link: VenueLinkView) => {
        setSyncing(link.id);
        try {
            const { months } = await unwrap(() => actions.syncVenueAction({ id: link.id }), t("venues.syncFailed"));
            toast.show({ title: t("venues.synced", { months }) });
        } catch (caught) {
            toast.show({ title: t("venues.syncFailed"), body: (caught as Error).message });
        } finally {
            setSyncing(null);
            page.refresh();
        }
    };

    const disconnect = async (link: VenueLinkView) => {
        const ok = await confirm({ title: t("venues.disconnectTitle"), description: t("venues.disconnectBody"), confirmLabel: t("venues.disconnect"), danger: true });
        if (!ok || !data) return;
        const before = data;
        page.replace({ ...before, links: before.links.filter((one) => one.id !== link.id) });
        try {
            await unwrap(() => actions.unlinkVenueAction({ id: link.id }), t("errors.saveFailed"));
        } catch (caught) {
            page.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    if (data === null) return page.error ? <ReadFailed message={page.error} retry={page.refresh} /> : <RowsSkeleton rows={4} />;
    if (!data.business) return <EmptyState icon={<Store className="size-6" />} title={t("venues.personalTitle")} description={t("venues.personalBody")} />;
    const offers = data.providers.filter((provider) => provider.venues.some((venue) => !linked.has(`${provider.app}:${venue.id}`)));
    return (
        <section className="flex flex-col gap-4">
            {confirmNode}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                {links.length > 1 ? (
                    <Select className="min-w-0 sm:max-w-xs" value={current?.id ?? ""} onValueChange={setSelected} options={links.map((link) => ({ value: link.id, label: link.venueName }))} aria-label={t("venues.venue")} />
                ) : null}
                <div className="ms-auto flex shrink-0 flex-wrap gap-2">
                    {data.canManage
                        ? offers.map((provider) => (
                              <Button key={provider.app} onClick={() => setConnecting(provider.app)}>
                                  <Store className="size-4 shrink-0" aria-hidden />
                                  {t("venues.connect", { app: provider.appName })}
                              </Button>
                          ))
                        : null}
                </div>
            </div>
            {links.length === 0 ? (
                <EmptyState
                    icon={<Store className="size-6" />}
                    title={t("venues.emptyTitle")}
                    description={!data.canManage ? t("venues.readOnly") : data.providers.length === 0 ? t("venues.noProviderBody") : offers.length === 0 ? t("venues.allLinked") : t("venues.emptyBody")}
                />
            ) : current ? (
                <>
                    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border px-3 py-2">
                        <div className="flex min-w-0 flex-[1_1_16rem] flex-col">
                            <span className="truncate text-sm font-medium" title={current.venueName}>
                                {current.venueName}
                            </span>
                            <span className="truncate text-xs text-muted-foreground">
                                {[current.costCenterName, current.accountName, current.lastSyncAt ? t("venues.syncedAt", { date: format.dateTime(current.lastSyncAt) }) : t("venues.neverSynced")].filter(Boolean).join(" - ")}
                            </span>
                        </div>
                        {current.lastError ? (
                            <Badge variant="warning" title={t(current.lastError as Parameters<typeof t>[0])}>
                                <TriangleAlert className="size-3 shrink-0" aria-hidden />
                                {t(current.lastError as Parameters<typeof t>[0])}
                            </Badge>
                        ) : null}
                        {data.canManage ? (
                            <div className="ms-auto flex shrink-0 gap-1">
                                <Button size="sm" variant="outline" onClick={() => void syncNow(current)} aria-disabled={syncing === current.id}>
                                    <RefreshCw className={cn("size-4 shrink-0", syncing === current.id && "animate-spin")} aria-hidden />
                                    {t("venues.syncNow")}
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => void disconnect(current)}>
                                    <Unplug className="size-4 shrink-0" aria-hidden />
                                    {t("venues.disconnect")}
                                </Button>
                            </div>
                        ) : null}
                    </div>
                    <VenueMetrics key={`${current.id}:${current.lastSyncAt ?? ""}`} link={current} />
                </>
            ) : null}
            {connecting ? (
                <ConnectDialog
                    provider={data.providers.find((one) => one.app === connecting)!}
                    linked={linked}
                    onClose={() => setConnecting(null)}
                    onConnected={(id, months) => {
                        toast.show({ title: t("venues.connected", { months }) });
                        setSelected(id);
                        page.refresh();
                    }}
                />
            ) : null}
        </section>
    );
}

function Tile({ label, value, hint, tone }: { label: string; value: string | null; hint?: string; tone?: "good" | "bad" }) {
    return (
        <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border px-3 py-2">
            <span className="truncate text-xs text-muted-foreground" title={label}>{label}</span>
            {value === null ? (
                <Skeleton className="h-6 w-24" />
            ) : (
                <span className={cn("truncate font-mono text-lg font-semibold tabular-nums", tone === "bad" && "text-danger-ink", tone === "good" && "text-success-ink")} title={value}>
                    {value}
                </span>
            )}
            {hint ? <span className="truncate text-xs text-muted-foreground">{hint}</span> : null}
        </div>
    );
}

function Ranked({ title, rows, currency, empty }: { title: string; rows: readonly { name: string; cents: number }[]; currency: string; empty: string }) {
    const money = useMoney();
    const top = rows[0]?.cents ?? 0;
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
            <h3 className="text-sm font-semibold">{title}</h3>
            {rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{empty}</p>
            ) : (
                <ul className="flex flex-col gap-1.5">
                    {rows.slice(0, 8).map((row) => (
                        <li key={row.name} className="flex min-w-0 flex-col gap-0.5">
                            <span className="flex min-w-0 items-center gap-2 text-sm">
                                <span className="min-w-0 flex-1 truncate" title={row.name}>
                                    {row.name}
                                </span>
                                <span className="shrink-0 font-mono tabular-nums">{money(row.cents, currency)}</span>
                            </span>
                            <span className="h-1 rounded bg-muted">
                                <span className="block h-1 rounded bg-primary" style={{ width: `${top > 0 ? Math.max(2, (row.cents / top) * 100) : 0}%` }} />
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

function VenueMetrics({ link }: { link: VenueLinkView }) {
    const t = useFinanceT();
    const money = useMoney();
    const locale = hostUi.i18nProvider.useLocale();
    const format = hostUi.displayFormat.useDisplayFormat();
    const [period, setPeriod] = useState<Period>("thisMonth");
    const range = useMemo(() => periodMonths(period), [period]);
    const read = useCallback(async () => (await unwrap(() => actions.readVenueMetricsAction({ linkId: link.id, ...range }), t("errors.readFailed"))).metrics, [link.id, range, t]);
    const view = useFinanceRead<VenueMetricsView>(`venue:${link.id}:${range.from}:${range.to}`, read);
    const data = view.data;
    const m = data?.metrics ?? null;
    const currency = link.currency;
    const percent = (bps: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(bps / 10_000);
    const peak = Math.max(1, ...(data?.days ?? []).map((one) => one.salesCents));
    return (
        <div className="flex flex-col gap-3">
            <Select className="w-48" value={period} onValueChange={(value) => setPeriod(value as Period)} options={PERIODS.map((value) => ({ value, label: t(`venues.period.${value}`) }))} aria-label={t("venues.period.thisMonth")} />
            {view.error && !data ? <ReadFailed message={view.error} retry={view.refresh} /> : null}
            <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <Tile label={t("venues.sales")} value={m ? money(m.salesCents, currency) : null} hint={m ? t("venues.orders", { count: m.orders }) : undefined} />
                <Tile label={t("venues.purchases")} value={m ? money(m.purchasesCents, currency) : null} />
                <Tile label={t("venues.foodCost")} value={m ? (m.foodCostBps === null ? "-" : percent(m.foodCostBps)) : null} hint={t("venues.foodCostHint")} />
                <Tile label={t("venues.margin")} value={m ? money(m.marginCents, currency) : null} tone={m ? (m.marginCents < 0 ? "bad" : "good") : undefined} />
                <Tile label={t("venues.averageTicket")} value={m ? money(m.averageTicketCents, currency) : null} />
                <Tile label={t("venues.tips")} value={m ? money(m.tipsCents, currency) : null} />
                <Tile label={t("venues.refunds")} value={m ? money(m.refundsCents, currency) : null} />
            </div>
            <div className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
                <h3 className="text-sm font-semibold">{t("venues.byDay")}</h3>
                {data === null ? (
                    <Skeleton className="h-24 w-full" />
                ) : data.days.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("venues.nothingInPeriod")}</p>
                ) : (
                    <div className="flex h-24 min-w-0 items-end gap-px overflow-hidden" role="list">
                        {data.days.map((one) => (
                            <span
                                key={one.day}
                                role="listitem"
                                className="min-w-[2px] flex-1 rounded-t bg-primary/70 hover:bg-primary"
                                style={{ height: `${Math.max(2, (one.salesCents / peak) * 100)}%` }}
                                title={`${format.date(`${one.day}T12:00:00Z`)}: ${money(one.salesCents, currency)}`}
                                aria-label={`${format.date(`${one.day}T12:00:00Z`)}: ${money(one.salesCents, currency)}`}
                            />
                        ))}
                    </div>
                )}
            </div>
            <div className="grid gap-3 md:grid-cols-2">
                {m ? (
                    <>
                        <Ranked title={t("venues.byCategory")} rows={m.categories.map((one) => ({ name: one.name || t("venues.noCategory"), cents: one.cents }))} currency={currency} empty={t("venues.nothingInPeriod")} />
                        <Ranked title={t("venues.bySupplier")} rows={m.suppliers} currency={currency} empty={t("venues.nothingInPeriod")} />
                    </>
                ) : (
                    <>
                        <Skeleton className="h-40 w-full" />
                        <Skeleton className="h-40 w-full" />
                    </>
                )}
            </div>
            <div className="flex min-w-0 flex-col gap-2 rounded-lg border p-3">
                <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold">{t("venues.priceAlerts")}</h3>
                    <Link href="/finance/prices" className="ms-auto text-sm text-primary hover:underline">
                        {t("venues.seeAllPrices")}
                    </Link>
                </div>
                {data === null ? (
                    <RowsSkeleton rows={2} />
                ) : data.alerts.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("venues.noPriceAlerts")}</p>
                ) : (
                    <ul className="flex flex-col divide-y">
                        {data.alerts.map((alert) => (
                            <li key={alert.id} className="flex min-w-0 items-center gap-2 py-1.5 text-sm">
                                <span className="min-w-0 flex-1 truncate" title={alert.description}>
                                    {alert.description}
                                </span>
                                <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">{alert.supplierName}</span>
                                {alert.status === "alert" ? <Badge variant="danger">{t("prices.rise", { percent: percent(alert.changeBps ?? 0) })}</Badge> : <Badge variant="warning">{t("prices.attention")}</Badge>}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}

function ConnectDialog(props: { provider: VenuesPageView["providers"][number]; linked: ReadonlySet<string>; onClose: () => void; onConnected: (id: string, months: number) => void }) {
    const t = useFinanceT();
    const venues = props.provider.venues.filter((venue) => !props.linked.has(`${props.provider.app}:${venue.id}`));
    const [venueId, setVenueId] = useState(venues[0]?.id ?? "");
    const [costCenterId, setCostCenterId] = useState("");
    const [accountId, setAccountId] = useState("");
    const readSettings = useCallback(async () => (await unwrap(() => actions.readSettingsAction(), t("errors.readFailed"))).settings, [t]);
    const settings = useFinanceRead<SettingsView>("settings", readSettings);
    const readAccounts = useCallback(async () => (await unwrap(() => actions.listAccountsAction(), t("errors.readFailed"))).accounts, [t]);
    const accounts = useFinanceRead<AccountView[]>("accounts", readAccounts);
    const venue = venues.find((one) => one.id === venueId);
    return (
        <FormDialog
            title={t("venues.connectTitle")}
            ready={Boolean(venue)}
            onClose={props.onClose}
            submit={async () => {
                const answer = await unwrap(() => actions.linkVenueAction({ provider: props.provider.app, venueId, costCenterId: costCenterId || null, accountId: accountId || null }), t("errors.saveFailed"));
                props.onConnected(answer.id, answer.months);
            }}
        >
            <Field label={t("venues.venue")} required>
                <Select value={venueId} onValueChange={setVenueId} options={venues.map((one) => ({ value: one.id, label: `${one.name} (${one.currency})` }))} />
            </Field>
            <Field label={t("venues.costCenter")}>
                <Select value={costCenterId} onValueChange={setCostCenterId} options={[{ value: "", label: t("venues.newNamed") }, ...(settings.data?.costCenters ?? []).map((one) => ({ value: one.id, label: one.name }))]} />
            </Field>
            <Field label={t("venues.account")}>
                <Select
                    value={accountId}
                    onValueChange={setAccountId}
                    options={[{ value: "", label: t("venues.newNamed") }, ...(accounts.data ?? []).filter((one) => !venue || one.currency === venue.currency).map((one) => ({ value: one.id, label: one.name }))]}
                />
            </Field>
            <p className="text-sm text-muted-foreground">{t("venues.connectHint")}</p>
        </FormDialog>
    );
}
