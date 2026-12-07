"use client";

/**
 * Reports: the voids and adjustments log for the days the report shows -
 * every item taken off after it was sent, every check closed with sent items,
 * every paid ticket reopened or refunded, every comp, discount and walk-out,
 * with who, when, what, how much and why. Filter by person; the totals per
 * kind sit on top. Read from the audit trail, a page at a time.
 */

import { HINT, TOUCH } from "./touch";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { Button, Select, cn } from "@polaris/ui";
import { LinesSkeleton } from "./skeleton-shapes";
import { useCallback, useEffect, useState } from "react";
import { readVoidLogAction } from "../actions/cash-settings";
import { voidTotals, voidsByPerson, type VoidEntry } from "../model/void-log";

const EVERYONE = "\u0000all";

export function VoidLogPanel(props: { venueId: string; start: string; end: string; money: (cents: number) => string }) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const [by, setBy] = useState<string>(EVERYONE);
    const [people, setPeople] = useState<string[]>([]);
    const [entries, setEntries] = useState<VoidEntry[] | null>(null);
    const [orders, setOrders] = useState<Record<string, { ticketNo: string | null; place: string }>>({});
    const [next, setNext] = useState<string | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [more, setMore] = useState(false);

    const read = useCallback(
        (before?: string) =>
            unwrap(() => readVoidLogAction({ venueId: props.venueId, from: props.start, to: props.end, ...(by !== EVERYONE ? { by } : {}), ...(before ? { before } : {}) }), t("errors.loadFailed")),
        [props.venueId, props.start, props.end, by, t]
    );
    useEffect(() => {
        let live = true;
        setEntries(null);
        read()
            .then((page) => {
                if (!live) return;
                setEntries(page.entries);
                setOrders(page.orders);
                setNext(page.next);
                if (by === EVERYONE) setPeople(page.people);
                setFailed(null);
            })
            .catch((caught: Error) => live && setFailed(caught.message));
        return () => {
            live = false;
        };
    }, [read, by]);
    const loadMore = () => {
        if (!next) return;
        setMore(true);
        read(next)
            .then((page) => {
                setEntries((e) => [...(e ?? []), ...page.entries]);
                setOrders((o) => ({ ...o, ...page.orders }));
                setNext(page.next);
            })
            .catch((caught: Error) => setFailed(caught.message))
            .finally(() => setMore(false));
    };
    const amount = (cents: number | null) => (cents === null ? t("voids.notRecorded") : props.money(cents));
    return (
        <section className="flex min-w-0 flex-col gap-3 rounded-lg border p-3 sm:p-4" aria-labelledby="hospitality-void-log">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h3 id="hospitality-void-log" className="min-w-0 text-base font-semibold">{t("voids.title")}</h3>
                <div className="w-full min-w-0 sm:w-56">
                    <Select
                        value={by}
                        onValueChange={setBy}
                        aria-label={t("voids.byPerson")}
                        options={[{ value: EVERYONE, label: t("voids.everyone") }, ...people.map((p) => ({ value: p, label: p }))]}
                    />
                </div>
            </div>
            <p className={HINT}>{t("voids.hint")}</p>
            {failed && entries === null ? <p className="text-sm text-destructive" role="alert">{failed}</p> : null}
            {entries === null && !failed ? <LinesSkeleton count={4} /> : null}
            {entries && entries.length === 0 ? <p className="text-sm text-muted-foreground">{t("voids.empty")}</p> : null}
            {entries && entries.length > 0 ? (
                <>
                    <div className="flex min-w-0 flex-wrap gap-2">
                        {voidTotals(entries).map((x) => (
                            <span key={x.kind} className="rounded-md border border-border bg-background px-2 py-1 text-xs">
                                {t(`voids.kinds.${x.kind}`)}: {format.number(x.count)} - {props.money(x.amount)}
                            </span>
                        ))}
                    </div>
                    {by === EVERYONE ? (
                        <p className="text-xs text-muted-foreground">
                            {voidsByPerson(entries)
                                .slice(0, 6)
                                .map((p) => `${p.by || t("reports.none.waiter")}: ${format.number(p.count)} - ${props.money(p.amount)}`)
                                .join(" | ")}
                        </p>
                    ) : null}
                    <ul className="flex min-w-0 flex-col divide-y divide-border">
                        {entries.map((e) => {
                            const order = e.orderId ? orders[e.orderId] : undefined;
                            const where = [e.ticketNo ?? order?.ticketNo, order?.place].filter(Boolean).join(" - ");
                            return (
                                <li key={e.id} className="flex min-w-0 flex-col gap-0.5 py-2">
                                    <div className="flex min-w-0 items-baseline justify-between gap-3">
                                        <span className="min-w-0 truncate text-sm font-medium" title={e.what || t(`voids.kinds.${e.kind}`)}>
                                            {t(`voids.kinds.${e.kind}`)}
                                            {e.what ? `: ${e.what}` : ""}
                                        </span>
                                        <span className={cn("shrink-0 text-sm tabular-nums", e.amount === null && "text-muted-foreground")}>{amount(e.amount)}</span>
                                    </div>
                                    <span className="min-w-0 truncate text-xs text-muted-foreground" title={e.reason}>
                                        {[`${format.date(new Date(e.at))} ${format.time(new Date(e.at))}`, e.by || t("reports.none.waiter"), e.approvedBy && e.approvedBy !== e.by ? t("voids.approvedBy", { name: e.approvedBy }) : null, where || null, e.reason || t("reports.none.reason")]
                                            .filter(Boolean)
                                            .join(" - ")}
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                    {next ? (
                        <Button type="button" className={TOUCH} variant="outline" disabled={more} onClick={loadMore}>
                            {t("voids.more")}
                        </Button>
                    ) : null}
                </>
            ) : null}
        </section>
    );
}
