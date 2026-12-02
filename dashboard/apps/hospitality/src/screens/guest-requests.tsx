"use client";

/**
 * What guests are waiting for, on the service screen: rounds sent from a
 * table's QR or the kiosk that need a waiter's OK (Accept sends them to the
 * kitchen as a waiter's Send does; Reject asks for the reason the guest
 * reads), and tables calling for a waiter or the bill (Done once seen to).
 * Read again on every change of the venue's orders, with a chime when
 * something new arrives; draws nothing when nobody is waiting.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { BellRing, Check, Receipt, ShoppingBag, X } from "lucide-react";
import { Button, Input, cn, useToast } from "@polaris/ui";
import type { GuestQueue } from "../lib/self-order";
import { acceptGuestRoundAction, closeGuestCallAction, readGuestQueueAction, rejectGuestRoundAction } from "../actions/self-order";
import { chime, useSoundOn } from "./chime";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { useHospitalityLive } from "./live-client";
import { TOUCH } from "./touch";
import { useKitchenPrintNotice } from "./print-notice";

/** Asked again this often too, for a screen whose live channel is down. */
const QUEUE_POLL_MS = 30_000;

/** The table ids with something waiting, for the floor plan's mark. */
export function waitingTables(queue: GuestQueue | null): Set<string> {
    if (!queue) return new Set();
    return new Set([...queue.rounds.flatMap((r) => (r.tableId ? [r.tableId] : [])), ...queue.calls.map((c) => c.tableId)]);
}

export function GuestRequests(props: { venueId: string; currency: string; onQueue?: (queue: GuestQueue) => void; onChanged: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const kitchenNotice = useKitchenPrintNotice();
    const format = useHospitalityFormat();
    const [sound] = useSoundOn("service");
    const [queue, setQueue] = useState<GuestQueue | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [rejecting, setRejecting] = useState<string | null>(null);
    const [reason, setReason] = useState("");
    const seen = useRef<Set<string> | null>(null);
    const latest = useRef({ onQueue: props.onQueue, sound });
    latest.current = { onQueue: props.onQueue, sound };

    const load = useCallback(() => {
        unwrap(() => readGuestQueueAction({ venueId: props.venueId }), t("errors.loadFailed"))
            .then((answer) => {
                const ids = [...answer.queue.rounds.map((r) => r.id), ...answer.queue.calls.map((c) => c.id)];
                const before = seen.current;
                const fresh = before ? ids.filter((id) => !before.has(id)) : [];
                seen.current = new Set(ids);
                if (fresh.length > 0) {
                    if (latest.current.sound) chime([660, 990, 1320]);
                    const round = answer.queue.rounds.some((r) => fresh.includes(r.id));
                    toast.show({ title: round ? t("selfOrder.newRound") : t("selfOrder.newCall") });
                }
                setQueue(answer.queue);
                latest.current.onQueue?.(answer.queue);
            })
            .catch(() => undefined);
    }, [props.venueId, t, toast]);

    useEffect(() => {
        seen.current = null;
        load();
        const timer = setInterval(load, QUEUE_POLL_MS);
        return () => clearInterval(timer);
    }, [load]);
    useHospitalityLive(props.venueId, load, ["orders"]);

    const done = () => {
        setBusy(null);
        load();
        props.onChanged();
    };
    const fail = (caught: Error) => {
        setBusy(null);
        toast.show({ title: t("errors.saveFailed"), body: caught.message });
        load();
    };

    const accept = (roundId: string) => {
        setBusy(roundId);
        unwrap(() => acceptGuestRoundAction({ roundId }), t("errors.saveFailed"))
            .then((answer) => {
                toast.show({ title: t("selfOrder.accepted") });
                // A station's paper that did not come out is said, as on a waiter's own Send.
                if (answer.lineIds) kitchenNotice(answer.orderId, answer.lineIds, answer.printed ?? {});
                done();
            })
            .catch(fail);
    };
    const reject = (roundId: string) => {
        if (!reason.trim()) return;
        setBusy(roundId);
        unwrap(() => rejectGuestRoundAction({ roundId, reason }), t("errors.saveFailed"))
            .then(() => {
                toast.show({ title: t("selfOrder.rejected") });
                setRejecting(null);
                setReason("");
                done();
            })
            .catch(fail);
    };
    const close = (callId: string) => {
        setBusy(callId);
        unwrap(() => closeGuestCallAction({ callId }), t("errors.saveFailed")).then(done).catch(fail);
    };

    if (!queue || (queue.rounds.length === 0 && queue.calls.length === 0)) return null;
    const money = (cents: number) => format.money(cents, props.currency);

    return (
        <section className="flex min-w-0 shrink-0 flex-col gap-2 rounded-lg border border-amber-500/50 bg-amber-50 p-2 dark:bg-amber-500/10" aria-label={t("selfOrder.queueTitle")} data-guest-requests>
            <h2 className="px-1 text-sm font-semibold">{t("selfOrder.queueTitle")}</h2>
            <ul className="flex max-h-72 min-w-0 flex-col gap-2 overflow-y-auto">
                {queue.calls.map((call) => {
                    const what = t(call.kind === "bill" ? "selfOrder.callBill" : "selfOrder.callWaiter", { table: call.tableName });
                    const Icon = call.kind === "bill" ? Receipt : BellRing;
                    return (
                        <li key={call.id} data-guest-call={call.kind} className="flex min-w-0 items-center gap-2 rounded-md bg-background p-2 text-sm">
                            <Icon aria-hidden className="size-4 shrink-0 text-amber-700 dark:text-amber-400" />
                            <span className="min-w-0 flex-1 truncate" title={what}>{what}</span>
                            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{format.time(call.createdAt)}</span>
                            <Button className={TOUCH} variant="outline" disabled={busy === call.id} aria-label={t("selfOrder.doneFor", { what })} onClick={() => close(call.id)}>
                                <Check aria-hidden /> {t("selfOrder.done")}
                            </Button>
                        </li>
                    );
                })}
                {queue.rounds.map((round) => {
                    const place = round.tableId ? t("selfOrder.roundAt", { table: round.tableName }) : t("selfOrder.kioskRound", { no: round.pickupNo ?? 0 });
                    return (
                        <li key={round.id} data-guest-round={round.id} className="flex min-w-0 flex-col gap-2 rounded-md bg-background p-2 text-sm">
                            <div className="flex min-w-0 items-center gap-2">
                                {round.tableId ? null : <ShoppingBag aria-hidden className="size-4 shrink-0" />}
                                <span className="min-w-0 truncate font-medium" title={place}>{place}</span>
                                {round.name ? <span className="min-w-0 truncate text-muted-foreground" title={round.name}>{round.name}</span> : null}
                                <span className="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">{format.time(round.createdAt)}</span>
                                <span className="shrink-0 font-semibold tabular-nums">{money(round.total)}</span>
                            </div>
                            <ul className="flex min-w-0 flex-col gap-0.5">
                                {round.lines.map((line, i) => (
                                    <li key={i} className="min-w-0 break-words">
                                        <span className="tabular-nums">{line.quantity} ×</span> {line.name}
                                        {line.modifiers.length ? <span className="text-muted-foreground"> · {line.modifiers.join(", ")}</span> : null}
                                        {line.note ? <span className="block text-xs text-muted-foreground italic">{line.note}</span> : null}
                                    </li>
                                ))}
                            </ul>
                            {rejecting === round.id ? (
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <Input
                                        className="min-w-0 flex-1"
                                        autoFocus
                                        aria-label={t("selfOrder.rejectReason")}
                                        placeholder={t("selfOrder.rejectPlaceholder")}
                                        value={reason}
                                        maxLength={200}
                                        onChange={(e) => setReason(e.target.value)}
                                        onKeyDown={(e) => e.key === "Enter" && reject(round.id)}
                                    />
                                    <Button className={TOUCH} variant="danger" disabled={!reason.trim() || busy === round.id} onClick={() => reject(round.id)}>
                                        {t("selfOrder.reject")}
                                    </Button>
                                    <Button className={TOUCH} variant="ghost" onClick={() => setRejecting(null)}>
                                        {t("actions.cancel")}
                                    </Button>
                                </div>
                            ) : (
                                <div className="flex min-w-0 flex-wrap gap-2">
                                    <Button className={cn(TOUCH, "flex-1")} disabled={busy === round.id} aria-label={t("selfOrder.acceptFor", { place })} onClick={() => accept(round.id)} data-accept>
                                        <Check aria-hidden /> {t("selfOrder.accept")}
                                    </Button>
                                    <Button className={TOUCH} variant="outline" disabled={busy === round.id} aria-label={t("selfOrder.rejectFor", { place })} onClick={() => { setRejecting(round.id); setReason(""); }} data-reject>
                                        <X aria-hidden /> {t("selfOrder.reject")}
                                    </Button>
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
