"use client";

/**
 * The kitchen display's "Recent" drawer: the tickets this station bumped in the
 * last half hour, latest first, each with a Recall that puts it back on the
 * screen - for the Done pressed by mistake after the undo button is gone.
 */

import { TOUCH } from "./touch";
import { LoadFailed } from "./states";
import { useEffect, useState } from "react";
import { History, Undo2 } from "lucide-react";
import { ListSkeleton } from "./skeleton-shapes";
import { unwrap, useHospitalityT } from "./i18n";
import { readRecentBumpsAction } from "../actions/till";
import type { RecentTicket } from "../model/recent-bumps";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, EmptyState } from "@polaris/ui";

export function RecentBumpsButton(props: { venueId: string | null; station: string; onRecall: (lineIds: string[]) => void }) {
    const t = useHospitalityT();
    const [open, setOpen] = useState(false);
    return (
        <>
            <Button className={TOUCH} variant="ghost" disabled={props.venueId === null} onClick={() => setOpen(true)}>
                <History aria-hidden /> <span className="max-md:sr-only">{t("kitchen.recent")}</span>
            </Button>
            {open && props.venueId ? <RecentBumpsDrawer venueId={props.venueId} station={props.station} onRecall={props.onRecall} onClose={() => setOpen(false)} /> : null}
        </>
    );
}

function RecentBumpsDrawer(props: { venueId: string; station: string; onRecall: (lineIds: string[]) => void; onClose: () => void }) {
    const t = useHospitalityT();
    const [tickets, setTickets] = useState<RecentTicket[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    const now = Date.now();

    useEffect(() => {
        let live = true;
        setFailed(null);
        unwrap(() => readRecentBumpsAction({ venueId: props.venueId, station: props.station === "all" ? null : props.station }), t("errors.loadFailed"))
            .then((answer) => live && setTickets(answer.tickets))
            .catch((caught: Error) => live && setFailed(caught.message));
        return () => void (live = false);
    }, [props.venueId, props.station, attempt, t]);

    const recall = (ticket: RecentTicket) => {
        props.onRecall(ticket.lines.map((l) => l.id));
        setTickets((all) => all && all.filter((x) => x.orderId !== ticket.orderId));
    };

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("kitchen.recentTitle")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    {failed && tickets === null ? (
                        <LoadFailed message={failed} onRetry={() => setAttempt((n) => n + 1)} />
                    ) : tickets === null ? (
                        <ListSkeleton count={4} />
                    ) : tickets.length === 0 ? (
                        <EmptyState title={t("kitchen.recentEmpty")} description={t("kitchen.recentHint")} />
                    ) : (
                        <ul data-recent-tickets className="flex max-h-[60dvh] min-w-0 flex-col overflow-y-auto overscroll-contain">
                            {tickets.map((ticket) => (
                                <li key={ticket.orderId} className="flex min-w-0 flex-wrap items-center gap-3 border-b border-border/60 py-2">
                                    <div className="flex min-w-0 flex-[1_1_12rem] flex-col gap-0.5">
                                        <div className="flex min-w-0 items-baseline gap-2">
                                            <span className="min-w-0 truncate font-semibold" title={ticket.table}>{ticket.table}</span>
                                            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                                {t("kitchen.recentAgo", { count: Math.max(0, Math.floor((now - Date.parse(ticket.readyAt)) / 60_000)) })}
                                            </span>
                                        </div>
                                        <span className="min-w-0 truncate text-sm text-muted-foreground" title={ticket.lines.map((l) => `${l.quantity}x ${l.name}`).join(", ")}>
                                            {ticket.lines.map((l) => `${l.quantity}x ${l.name}`).join(", ")}
                                        </span>
                                    </div>
                                    <Button className={TOUCH} variant="outline" onClick={() => recall(ticket)}>
                                        <Undo2 aria-hidden /> {t("kitchen.recall")}
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
