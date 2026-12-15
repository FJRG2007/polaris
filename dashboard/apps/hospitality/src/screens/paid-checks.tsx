"use client";

/**
 * The register's paid checks: money given back (whole, an amount, or by item,
 * in the way it was paid) and a check reopened to change it, each with a
 * reason and a manager. A check paid before the last Z is found by its ticket
 * number and corrected in today's shift. The list draws from the last copy
 * this device saw while it asks for the new one; a refund shows at once and
 * goes back if the server refuses it.
 */

import { TOUCH, TOUCH_ROW } from "./touch";
import { ListSkeleton } from "./skeleton-shapes";
import { useEffect, useState } from "react";
import type { PaidCheck } from "../lib/refunds";
import type { PrintOutcome } from "../lib/printing";
import { parsePrice } from "../model/catalog-csv";
import { ApprovalDialog } from "./approval-dialog";
import { useHospitalityFormat } from "./format";
import { ArrowRightLeft, Printer, RotateCcw, Search, Undo2 } from "lucide-react";
import { useReasons } from "./reason-picker";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { Button, Input, Select, Switch, cn, settingType, useToast } from "@polaris/ui";
import {
    printReceiptAction,
    printRefundAction,
    readPaidChecksAction,
    refundAction,
    reopenOrderAction
} from "../actions/till";
import { sendOrQueue, type OfflineQueue } from "./offline";
import { ReceiptQrButton } from "./receipt-qr";
import { InvoiceButton } from "./invoice-dialog";
import { methodLabel, type Tender } from "../model/tenders";

export function PaidChecks(props: {
    venueId: string;
    money: (c: number) => string;
    manager: boolean;
    refreshKey: number;
    onChanged: () => void;
    queue: OfflineQueue;
    tenders?: readonly Tender[];
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const cacheKey = `paid-checks:${props.venueId}`;
    const [checks, setChecks] = useState<PaidCheck[] | undefined>(
        () => readCache<PaidCheck[]>(cacheKey) ?? undefined
    );
    const [ticket, setTicket] = useState("");
    const [found, setFound] = useState<PaidCheck[] | null>(null);
    const [refunding, setRefunding] = useState<PaidCheck | null>(null);
    const [reopening, setReopening] = useState<PaidCheck | null>(null);
    /** Reopening because it was charged on the wrong table: the same step, its reason already picked. */
    const [wrongTable, setWrongTable] = useState(false);
    const correctionReasons = useReasons(null, "correction");
    /** Checks reopened here: shown reopened at once, and back if the server refuses. */
    const [reopenedHere, setReopenedHere] = useState<ReadonlySet<string>>(new Set());
    /** Checks with a refund or reopen taken offline, waiting for the server to confirm the manager. */
    const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<string>>(new Set());
    const awaiting = (id: string) => {
        setUnconfirmed((all) => new Set(all).add(id));
        toast.show({ title: t("offline.pendingConfirmation") });
    };
    const load = () =>
        unwrap(() => readPaidChecksAction({ venueId: props.venueId }), t("errors.loadFailed"))
            .then((answer) => {
                setChecks(answer.checks);
                writeCache(cacheKey, answer.checks);
            })
            .catch(() => setChecks((now) => now ?? []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => void load(), [props.venueId, props.refreshKey]);
    const find = () => {
        const no = ticket.trim();
        if (!no) return setFound(null);
        unwrap(
            () => readPaidChecksAction({ venueId: props.venueId, ticketNo: no }),
            t("errors.loadFailed")
        )
            .then((answer) => {
                setFound(answer.checks);
                if (answer.checks.length === 0) toast.show({ title: t("refund.notFound") });
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    };
    const shown = found ?? checks;
    const changed = () => {
        setFound(null);
        load();
        props.onChanged();
    };
    return (
        <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-4">
            <h3 className="text-base font-semibold">{t("refund.paidTitle")}</h3>
            <form
                className="flex min-w-0 gap-2"
                onSubmit={(e) => {
                    e.preventDefault();
                    find();
                }}
            >
                <Input
                    className="min-w-0 flex-1"
                    value={ticket}
                    maxLength={40}
                    onChange={(e) => {
                        setTicket(e.target.value);
                        if (!e.target.value.trim()) setFound(null);
                    }}
                    placeholder={t("refund.find")}
                    aria-label={t("refund.find")}
                />
                <Button type="submit" className={TOUCH} variant="outline" disabled={!ticket.trim()}>
                    <Search aria-hidden /> {t("refund.search")}
                </Button>
            </form>
            {shown === undefined ? (
                <ListSkeleton count={2} />
            ) : shown.length === 0 ? (
                <p className={cn(settingType.body, "py-4 text-center text-muted-foreground")}>
                    {found ? t("refund.notFound") : t("refund.paidEmpty")}
                </p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border/60">
                    {shown.map((c) => {
                        const left = c.refundable.reduce((s, r) => s + r.amount + (r.tip ?? 0), 0);
                        return (
                            <li
                                key={c.id}
                                className="flex min-w-0 flex-col gap-2 py-3 first:pt-0 last:pb-0"
                            >
                                <div className="flex min-w-0 items-start gap-3">
                                    <div className="flex min-w-0 flex-1 flex-col">
                                        <span className="truncate font-medium" title={c.place}>
                                            {c.place || t("till.noPlace")}
                                        </span>
                                        <span
                                            className={cn(
                                                settingType.small,
                                                "truncate text-muted-foreground tabular-nums"
                                            )}
                                            title={c.ticketNo ?? ""}
                                        >
                                            {[
                                                c.ticketNo,
                                                c.refunded
                                                    ? t("refund.refunded", {
                                                          amount: props.money(c.refunded)
                                                      })
                                                    : null
                                            ]
                                                .filter(Boolean)
                                                .join(" - ")}
                                        </span>
                                    </div>
                                    {c.status === "walkout" ? (
                                        <Badge>{t("refund.walkoutBadge")}</Badge>
                                    ) : null}
                                    {c.reopenedTo || reopenedHere.has(c.id) ? (
                                        <Badge>{t("refund.reopenedBadge")}</Badge>
                                    ) : null}
                                    {c.invoiceNo ? <Badge>{t("invoice.badge")}</Badge> : null}
                                    {unconfirmed.has(c.id) && props.queue.waiting > 0 ? (
                                        <Badge>{t("offline.pendingBadge")}</Badge>
                                    ) : null}
                                    <span className="shrink-0 font-semibold tabular-nums">
                                        {props.money(c.total)}
                                    </span>
                                </div>
                                <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                                    <Button
                                        className={TOUCH}
                                        variant="outline"
                                        disabled={c.status !== "paid" || left === 0}
                                        onClick={() => setRefunding(c)}
                                    >
                                        <Undo2 aria-hidden /> {t("refund.title")}
                                    </Button>
                                    <Button
                                        className={TOUCH}
                                        variant="outline"
                                        disabled={
                                            c.status !== "paid" ||
                                            Boolean(c.reopenedTo) ||
                                            reopenedHere.has(c.id)
                                        }
                                        onClick={() => {
                                            setWrongTable(false);
                                            setReopening(c);
                                        }}
                                    >
                                        <RotateCcw aria-hidden /> {t("refund.reopen")}
                                    </Button>
                                    {/* The usual mistake at the till: this table restored as it was, then the right one charged. */}
                                    {c.place ? (
                                        <Button
                                            className={TOUCH}
                                            variant="outline"
                                            disabled={
                                                c.status !== "paid" ||
                                                Boolean(c.reopenedTo) ||
                                                reopenedHere.has(c.id)
                                            }
                                            onClick={() => {
                                                setWrongTable(true);
                                                setReopening(c);
                                            }}
                                        >
                                            <ArrowRightLeft aria-hidden />{" "}
                                            {t("correction.wrongTable")}
                                        </Button>
                                    ) : null}
                                    <Button
                                        className={TOUCH}
                                        variant="outline"
                                        size="icon"
                                        disabled={c.status !== "paid"}
                                        aria-label={t("print.order.receiptAgain", {
                                            ticket: c.ticketNo ?? ""
                                        })}
                                        title={t("print.order.receiptAgain", {
                                            ticket: c.ticketNo ?? ""
                                        })}
                                        onClick={() =>
                                            unwrap(
                                                () => printReceiptAction({ orderId: c.id }),
                                                t("print.slip.failed")
                                            )
                                                .then((answer) =>
                                                    toast.show({
                                                        title:
                                                            answer.printed === "printed"
                                                                ? t("print.order.receiptPrinted")
                                                                : t(`print.slip.${answer.printed}`)
                                                    })
                                                )
                                                .catch((caught: Error) =>
                                                    toast.show({
                                                        title: t("print.slip.failed"),
                                                        body: caught.message
                                                    })
                                                )
                                        }
                                    >
                                        <Printer aria-hidden />
                                    </Button>
                                    <ReceiptQrButton
                                        orderId={c.id}
                                        ticketNo={c.ticketNo}
                                        disabled={c.status !== "paid"}
                                    />
                                    {/* A check with money given back is invoiced on the check it was charged on again; one already invoiced always shows its invoice. */}
                                    <InvoiceButton
                                        orderId={c.id}
                                        ticketNo={c.ticketNo}
                                        disabled={
                                            c.status !== "paid" ||
                                            (!c.invoiceNo &&
                                                (c.refunded > 0 || Boolean(c.reopenedTo)))
                                        }
                                    />
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}
            {refunding ? (
                <RefundDialog
                    check={refunding}
                    money={props.money}
                    manager={props.manager}
                    onClose={() => setRefunding(null)}
                    onOptimistic={(way, amount, lineIds, tip) => {
                        const before = checks;
                        setChecks((all) =>
                            all?.map((c) =>
                                c.id === refunding.id
                                    ? optimisticRefund(c, way, amount, lineIds, tip)
                                    : c
                            )
                        );
                        return () => setChecks(before);
                    }}
                    onDone={changed}
                    queue={props.queue}
                    tenders={props.tenders ?? []}
                    onQueued={() => awaiting(refunding.id)}
                />
            ) : null}
            {reopening ? (
                <ApprovalDialog
                    title={
                        wrongTable
                            ? t("correction.wrongTableTitle", {
                                  place: reopening.place,
                                  ticket: reopening.ticketNo ?? ""
                              })
                            : t("refund.reopenTitle", { ticket: reopening.ticketNo ?? "" })
                    }
                    body={
                        <div className="flex flex-col gap-1 text-sm text-muted-foreground">
                            <p>
                                {wrongTable
                                    ? t("correction.wrongTableHint", { place: reopening.place })
                                    : t("refund.reopenHint")}
                            </p>
                            {closedBefore(reopening, checks) ? (
                                <p>{t("correction.afterClose")}</p>
                            ) : null}
                        </div>
                    }
                    confirmLabel={t("refund.reopen")}
                    manager={props.manager}
                    reasons={correctionReasons}
                    defaultReason={wrongTable ? t("reasons.correction.wrongTable") : undefined}
                    withNote
                    onClose={() => setReopening(null)}
                    run={(reason, pin, note) => {
                        const check = reopening;
                        setReopenedHere((all) => new Set(all).add(check.id));
                        const undo = () =>
                            setReopenedHere((all) => {
                                const next = new Set(all);
                                next.delete(check.id);
                                return next;
                            });
                        return sendOrQueue(
                            props.queue,
                            {
                                id: check.id,
                                kind: "reopen",
                                payload: {
                                    orderId: check.id,
                                    newOrderId: crypto.randomUUID(),
                                    reason,
                                    note
                                }
                            },
                            pin,
                            reopenOrderAction
                        )
                            .then((how) => {
                                if (how === "queued") return awaiting(check.id);
                                toast.show({
                                    title: wrongTable
                                        ? t("correction.wrongTableDone", { place: check.place })
                                        : t("refund.reopened")
                                });
                                changed();
                            })
                            .catch((caught: Error) => {
                                undo();
                                throw caught;
                            });
                    }}
                />
            ) : null}
        </div>
    );
}

/** A check found by its ticket number that is not in this shift's list: paid before the last Z. */
function closedBefore(check: PaidCheck, shift: readonly PaidCheck[] | undefined): boolean {
    return shift !== undefined && !shift.some((c) => c.id === check.id);
}

function Badge({ children }: { children: string }) {
    return (
        <span
            className="max-w-32 shrink-0 truncate rounded-full bg-muted px-2 py-0.5 text-xs"
            title={children}
        >
            {children}
        </span>
    );
}

/** The check as it will be once `amount` (and `tip`) is given back: drawn before the server answers. */
export function optimisticRefund(
    check: PaidCheck,
    way: { method: string; accountId: string | null },
    amount: number,
    lineIds: readonly string[],
    tip = 0
): PaidCheck {
    return {
        ...check,
        refunded: check.refunded + amount + tip,
        lines: check.lines.map((l) => (lineIds.includes(l.id) ? { ...l, refunded: true } : l)),
        refundable: check.refundable
            .map((r) =>
                r.method === way.method && r.accountId === way.accountId
                    ? { ...r, amount: r.amount - amount, tip: (r.tip ?? 0) - tip }
                    : r
            )
            .filter((r) => r.amount > 0 || (r.tip ?? 0) > 0)
    };
}

function RefundDialog(props: {
    check: PaidCheck;
    money: (c: number) => string;
    manager: boolean;
    onClose: () => void;
    onOptimistic: (
        way: { method: string; accountId: string | null },
        amount: number,
        lineIds: string[],
        tip: number
    ) => () => void;
    onDone: () => void;
    queue: OfflineQueue;
    tenders: readonly Tender[];
    /** No network: applied here, queued, pending a manager's confirmation. */
    onQueued: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const ways = props.check.refundable;
    const reasons = useReasons(null, "correction");
    const [way, setWay] = useState(0);
    const [byItem, setByItem] = useState(false);
    const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
    const left = ways[way]?.amount ?? 0;
    const format = useHospitalityFormat();
    const [typed, setTyped] = useState(() => format.typed(left));
    const items = props.check.lines.filter((l) => !l.refunded && l.total > 0);
    const itemsWorth = items.filter((l) => chosen.has(l.id)).reduce((s, l) => s + l.total, 0);
    const tipLeft = Math.max(0, ways[way]?.tip ?? 0);
    // Nothing of the sale left: what is left to give back is the tip.
    const [tipBack, setTipBack] = useState(() => left === 0 && tipLeft > 0);
    const tip = tipBack ? tipLeft : 0;
    const amount = byItem ? Math.min(itemsWorth, left) : parsePrice(typed);
    // Only the tip may go back (an amount of 0), never nothing at all.
    const ready =
        amount !== null &&
        amount >= 0 &&
        amount + tip > 0 &&
        amount <= left &&
        (!byItem || chosen.size > 0);
    const method = ways[way]?.method;
    const label = (m: string) => methodLabel(m, props.tenders, t);
    const sum = (amount ?? 0) + tip;
    return (
        <ApprovalDialog
            title={t("refund.title")}
            confirmLabel={
                ready && sum ? `${t("refund.confirm")} ${props.money(sum)}` : t("refund.confirm")
            }
            manager={props.manager}
            ready={ready}
            reasons={reasons}
            withNote
            onClose={props.onClose}
            body={
                <div className="flex min-w-0 flex-col gap-3">
                    <p className="text-sm text-muted-foreground">{t("refund.hint")}</p>
                    {ways.length > 1 ? (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("refund.method")}</span>
                            <Select
                                value={String(way)}
                                onValueChange={(v) => {
                                    setWay(Number(v));
                                    setTyped(format.typed(ways[Number(v)]?.amount ?? 0));
                                }}
                                options={ways.map((w, i) => ({
                                    value: String(i),
                                    label: `${label(w.method)} - ${props.money(w.amount)}`
                                }))}
                            />
                        </label>
                    ) : (
                        <p className="truncate text-sm">
                            {method
                                ? `${label(method)} - ${left === 0 && tipLeft > 0 ? t("refund.tipOnly") : t("refund.left", { amount: props.money(left) })}`
                                : t("refund.nothingLeft")}
                        </p>
                    )}
                    {tipLeft > 0 ? (
                        <label
                            className={`flex min-h-8 min-w-0 items-center justify-between gap-3 text-sm ${TOUCH_ROW}`}
                        >
                            <span className="min-w-0 truncate">
                                {t("refund.tipBack", { amount: props.money(tipLeft) })}
                            </span>
                            <Switch
                                checked={tipBack}
                                onChange={setTipBack}
                                aria-label={t("refund.tipBack", { amount: props.money(tipLeft) })}
                            />
                        </label>
                    ) : null}
                    <div className="grid grid-cols-2 gap-2" role="group">
                        <Button
                            type="button"
                            className={TOUCH}
                            variant={byItem ? "outline" : "primary"}
                            aria-pressed={!byItem}
                            onClick={() => setByItem(false)}
                        >
                            {t("refund.whole")}
                        </Button>
                        <Button
                            type="button"
                            className={TOUCH}
                            variant={byItem ? "primary" : "outline"}
                            aria-pressed={byItem}
                            disabled={items.length === 0}
                            onClick={() => setByItem(true)}
                        >
                            {t("refund.byItem")}
                        </Button>
                    </div>
                    {byItem ? (
                        <ul className="flex max-h-60 min-w-0 flex-col gap-1 overflow-y-auto">
                            {items.map((l) => (
                                <li key={l.id}>
                                    <button
                                        type="button"
                                        aria-pressed={chosen.has(l.id)}
                                        data-hosp-tap
                                        onClick={() =>
                                            setChosen((all) => {
                                                const next = new Set(all);
                                                if (next.has(l.id)) next.delete(l.id);
                                                else next.add(l.id);
                                                return next;
                                            })
                                        }
                                        className={cn(
                                            "flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md border px-3 py-1.5 text-start",
                                            TOUCH_ROW,
                                            chosen.has(l.id) && "border-primary bg-primary/10"
                                        )}
                                    >
                                        <span className="shrink-0 tabular-nums">{l.quantity}x</span>
                                        <span className="min-w-0 flex-1 truncate" title={l.name}>
                                            {l.name}
                                        </span>
                                        <span className="shrink-0 tabular-nums">
                                            {props.money(l.total)}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("refund.amount")} *</span>
                            <Input
                                inputMode="decimal"
                                value={typed}
                                onChange={(e) => setTyped(e.target.value)}
                                placeholder="0,00"
                                aria-invalid={typed.trim() !== "" && !ready}
                            />
                        </label>
                    )}
                </div>
            }
            run={(reason, pin, note) => {
                const w = ways[way];
                if (!w || amount === null) return Promise.reject(new Error(t("refund.tooMuch")));
                const lineIds = byItem ? [...chosen] : [];
                const rollback = props.onOptimistic(w, amount, lineIds, tip);
                const id = crypto.randomUUID();
                const payload = {
                    id,
                    orderId: props.check.id,
                    method: w.method,
                    accountId: w.accountId,
                    amount,
                    tip,
                    lineIds,
                    reason,
                    note
                };
                const slip: { printed: PrintOutcome | null } = { printed: null };
                const send = (p: Record<string, unknown>) =>
                    refundAction(p).then(
                        (answer) => ((slip.printed = answer.ok ? answer.printed : null), answer)
                    );
                return sendOrQueue(props.queue, { id, kind: "refund", payload }, pin, send)
                    .then((how) => {
                        // Kept as applied: the server confirms the manager when the network is back.
                        if (how === "queued") return props.onQueued();
                        const { printed } = slip;
                        const again = async () => {
                            const answer = await printRefundAction({ refundId: id }).catch(
                                () => null
                            );
                            if (!answer) return t("print.slip.failed");
                            if (!answer.ok) return answer.error;
                            return answer.printed === "printed" || answer.printed === "backup"
                                ? null
                                : t(`print.slip.${answer.printed}`);
                        };
                        toast.show({
                            title: t("refund.done", { amount: props.money(amount + tip) }),
                            body:
                                printed === "noPrinter" ||
                                printed === "busy" ||
                                printed === "backup"
                                    ? t(`print.slip.${printed}`)
                                    : printed === "printed"
                                      ? t("print.slip.printed")
                                      : undefined,
                            actions:
                                printed === "noPrinter"
                                    ? []
                                    : [
                                          {
                                              label: t("print.slip.again"),
                                              icon: <Printer aria-hidden />,
                                              run: again
                                          }
                                      ]
                        });
                        props.onDone();
                    })
                    .catch((caught: Error) => {
                        rollback();
                        throw caught;
                    });
            }}
        />
    );
}
