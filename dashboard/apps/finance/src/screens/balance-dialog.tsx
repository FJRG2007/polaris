"use client";

/**
 * An account's balance over time: every movement with the balance after it,
 * and the balances the bank reported (a statement's last line, a sync, or
 * typed here) against what the books say for the same day. A difference can
 * be closed with an adjustment movement from its row.
 */

import { parseCents } from "../model/money";
import { useCallback, useState } from "react";
import { Amount, RowsSkeleton } from "./parts";
import { snapshotInput } from "../model/schemas";
import { hostUi } from "@polaris/app-host/client";
import type { AccountView, BalanceHistoryView } from "../model/views";
import { unwrap, useFinanceRead, useFinanceT, useMoney } from "./i18n";
import { addSnapshotAction, adjustToSnapshotAction, readBalanceHistoryAction } from "../actions/payments";
import { Badge, Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input, useToast } from "@polaris/ui";

const todayIso = () => new Date().toISOString().slice(0, 10);

export function BalanceDialog({ account, manager, onClose, onChanged }: { account: AccountView; manager: boolean; onClose: () => void; onChanged: () => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const toast = useToast();
    const format = hostUi.displayFormat.useDisplayFormat();
    const read = useCallback(async () => (await unwrap(() => readBalanceHistoryAction({ accountId: account.id }), t("errors.readFailed"))).history, [account.id, t]);
    const history = useFinanceRead<BalanceHistoryView>(`balance:${account.id}`, read);
    const [day, setDay] = useState(todayIso());
    const [amount, setAmount] = useState("");
    const [busy, setBusy] = useState(false);
    const cents = amount ? parseCents(amount) : null;
    const snapshot = snapshotInput.safeParse({ accountId: account.id, day, balanceCents: cents ?? Number.NaN });
    const date = (iso: string) => format.date(`${iso}T12:00:00Z`);

    const run = async (call: () => Promise<{ ok: boolean }>) => {
        if (busy) return;
        setBusy(true);
        try {
            await unwrap(call, t("errors.saveFailed"));
            history.refresh();
            onChanged();
            return true;
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
            return false;
        } finally {
            setBusy(false);
        }
    };

    const data = history.data;
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("balance.title", { name: account.name })}</DialogTitle>
                </DialogHeader>
                <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-1 pb-1">
                    <section className="flex flex-col gap-2">
                        <h3 className="text-sm font-semibold">{t("balance.reported")}</h3>
                        {manager ? (
                            <form
                                className="flex min-w-0 flex-wrap items-end gap-2"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    if (!snapshot.success) return;
                                    void run(() => addSnapshotAction(snapshot.data)).then((ok) => ok && setAmount(""));
                                }}
                            >
                                <label className="flex min-w-0 flex-col gap-1 text-sm">
                                    <span className="font-medium">{t("movements.date")}</span>
                                    <Input type="date" value={day} onChange={(event) => setDay(event.target.value)} className="w-40" />
                                </label>
                                <label className="flex min-w-0 flex-col gap-1 text-sm">
                                    <span className="font-medium">{t("balance.bankSays")}</span>
                                    <Input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" className="w-36" aria-invalid={Boolean(amount) && cents === null} />
                                </label>
                                <Button type="submit" variant="outline" aria-disabled={!snapshot.success || busy}>
                                    {t("balance.compare")}
                                </Button>
                            </form>
                        ) : null}
                        {data === null ? (
                            <RowsSkeleton rows={2} />
                        ) : data.snapshots.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("balance.noneReported")}</p>
                        ) : (
                            <ul className="flex flex-col divide-y rounded-lg border text-sm">
                                {data.snapshots.map((one) => (
                                    <li key={one.id} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
                                        <span className="w-24 shrink-0 text-xs tabular-nums text-muted-foreground">{date(one.day)}</span>
                                        <Badge variant="neutral">{t(`balance.source.${one.source}`)}</Badge>
                                        <span className="min-w-0 flex-[1_1_16rem] truncate text-xs text-muted-foreground">{t("balance.versus", { bank: money(one.bankCents, data.currency), books: money(one.bookCents, data.currency) })}</span>
                                        {one.differenceCents === 0 ? (
                                            <Badge variant="success">{t("balance.matches")}</Badge>
                                        ) : (
                                            <>
                                                <Badge variant="warning">{t("balance.off", { amount: money(one.differenceCents, data.currency) })}</Badge>
                                                {manager ? (
                                                    <Button className="ms-auto" size="sm" variant="outline" aria-disabled={busy} onClick={() => void run(() => adjustToSnapshotAction({ snapshotId: one.id }))}>
                                                        {t("balance.adjust")}
                                                    </Button>
                                                ) : null}
                                            </>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                    <section className="flex flex-col gap-2">
                        <h3 className="text-sm font-semibold">{t("balance.running")}</h3>
                        {data === null ? (
                            history.error ? <p className="text-sm text-destructive">{history.error}</p> : <RowsSkeleton rows={5} />
                        ) : data.rows.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("balance.noMovements")}</p>
                        ) : (
                            <ul className="flex flex-col divide-y rounded-lg border text-sm">
                                {data.rows.map((row) => (
                                    <li key={row.id} className="flex min-w-0 items-center gap-3 px-3 py-2">
                                        <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">{date(row.date)}</span>
                                        <span className="min-w-0 flex-1 truncate" title={row.concept}>{row.concept}</span>
                                        <Amount cents={row.signedCents} currency={data.currency} direction={row.signedCents < 0 ? "out" : row.signedCents > 0 ? "in" : "neutral"} className="text-xs" />
                                        <span className="w-28 shrink-0 text-end font-mono tabular-nums">{money(row.balanceCents, data.currency)}</span>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                </div>
            </DialogContent>
        </Dialog>
    );
}
