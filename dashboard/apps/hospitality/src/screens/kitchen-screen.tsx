"use client";

/**
 * The kitchen or bar display: every order sent to this station and not ready
 * yet, oldest first, with how long it has waited (green, then amber at 10
 * minutes, red at 20). Tapping a line bumps it; "All ready" bumps the order;
 * the last bump can be undone for a few seconds instead of asking first.
 *
 * A ticket that holds more than one course splits its lines under a heading
 * per course, so the cook sees what goes out first. Held courses never reach
 * here: they stay pending on the check until "Fire next" sends them.
 *
 * Read from across a kitchen: on a TV-sized screen (2xl, 1536 px and up) the
 * type grows to what a cook reads at two or three meters, and dish names wrap
 * instead of being cut.
 */

import { TOUCH } from "./touch";
import { Check, Clock, Undo2 } from "lucide-react";
import type { KitchenTicket } from "../lib/till";
import { useCallback, useEffect, useRef, useState } from "react";
import { readKitchenScreenAction } from "../actions/till";
import { useOfflineQueue } from "./offline";
import { useHospitalityLive, useHospitalityMode } from "./live-client";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { LoadFailed } from "./states";
import { AllergyBanner, ClashMark } from "./allergy-banner";
import { byCourse, courseKey } from "../model/courses";
import { Button, EmptyState, Select, Skeleton, cn, settingType, useToast } from "@polaris/ui";

function minutesSince(iso: string, now: number): number {
    return Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
}

export function KitchenScreen() {
    const t = useHospitalityT();
    const toast = useToast();
    const [mode] = useHospitalityMode();
    const [venueId, setVenueId] = useState<string | null>(null);
    const [station, setStation] = useState<string>(() => readCache<string>("station") ?? "all");
    // What the screen last showed, kept across a reload: the kitchen keeps cooking while the server is away.
    const [tickets, setTickets] = useState<KitchenTicket[] | null>(() => readCache<KitchenTicket[]>(`kitchen:${station}`));
    const [undo, setUndo] = useState<string[] | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [failed, setFailed] = useState<string | null>(null);
    const shown = useRef(tickets);
    shown.current = tickets;

    const load = useCallback(() => {
        unwrap(
            () => readKitchenScreenAction({ venueId: readCache<string>("venue"), station: station === "all" ? null : station }),
            t("errors.loadFailed")
        )
            .then((answer) => {
                setVenueId(answer.venueId);
                setFailed(null);
                setTickets(answer.tickets);
                writeCache(`kitchen:${station}`, answer.tickets);
            })
            // With nothing on screen yet the failure takes the screen; with tickets showing, they stay and a toast says it.
            .catch((caught: Error) => (shown.current === null ? setFailed(caught.message) : toast.show({ title: t("errors.loadFailed"), body: caught.message })));
    }, [station, t, toast]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load);
    const queue = useOfflineQueue(load, () => undefined);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(timer);
    }, []);

    const bump = (lineIds: string[], ready: boolean) => {
        // Gone from the screen at once; back if the server refuses.
        const before = tickets;
        if (ready) setTickets((all) => all && all.map((x) => ({ ...x, lines: x.lines.filter((l) => !lineIds.includes(l.id)) })).filter((x) => x.lines.length));
        setUndo(ready ? lineIds : null);
        // Through the device's queue: with the server away the mark waits here and goes out once it is back.
        queue
            .submit([{ id: `mark:${ready ? "ready" : "back"}:${crypto.randomUUID()}`, kind: "mark", payload: { lineIds, ready } }])
            .then((result) => {
                if (result.refused.length > 0) {
                    setTickets(before);
                    toast.show({ title: t("errors.saveFailed"), body: result.refused[0] });
                } else if (result.left === 0 && !ready) load();
            })
            .catch((caught: Error) => {
                setTickets(before);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    return (
        // The heading and station picker stay put; only the tickets scroll, so a cook never loses the station.
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-3 px-4 pb-3 pt-4 sm:px-6 sm:pt-6">
                <h1 className="min-w-0 flex-1 truncate text-lg font-semibold 2xl:text-2xl">
                    {t("tabs.kitchen")}
                    {tickets && tickets.length > 0 ? <span className={cn(settingType.small, "ms-2 font-normal text-muted-foreground tabular-nums 2xl:text-lg")}>{t("kitchen.count", { count: tickets.length })}</span> : null}
                </h1>
                <div className="w-44 shrink-0">
                <Select
                    className="h-11"
                    aria-label={t("kitchen.station")}
                    value={station}
                    onValueChange={(s) => {
                        setStation(s);
                        writeCache("station", s);
                    }}
                    options={[
                        { value: "all", label: t("kitchen.all") },
                        { value: "kitchen", label: t("stations.kitchen") },
                        { value: "bar", label: t("stations.bar") }
                    ]}
                />
                </div>
                {undo ? (
                    <Button className={TOUCH} variant="outline" onClick={() => { bump(undo, false); setUndo(null); }}>
                        <Undo2 aria-hidden /> {t("kitchen.undo")}
                    </Button>
                ) : null}
            </div>
            <div data-kitchen-tickets className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 sm:px-6 sm:pb-6">
            {failed && tickets === null ? (
                <LoadFailed message={failed} onRetry={load} />
            ) : tickets === null ? (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-busy>
                    {[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}
                </div>
            ) : tickets.length === 0 ? (
                <EmptyState title={t("kitchen.empty")} description={t("kitchen.emptyHint")} />
            ) : (
                <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {tickets.map((ticket, index) => {
                        const waited = minutesSince(ticket.lines[0]?.sentAt ?? new Date(now).toISOString(), now);
                        return (
                            <article
                                key={ticket.orderId}
                                className={cn(
                                    "flex max-h-[80dvh] min-w-0 flex-col overflow-hidden rounded-lg border bg-background shadow-sm",
                                    waited >= 20 ? "border-red-600" : waited >= 10 ? "border-amber-500" : "border-border"
                                )}
                                aria-label={ticket.table}
                            >
                                <header
                                    className={cn(
                                        "flex min-w-0 shrink-0 items-center gap-3 border-b px-3 py-2",
                                        waited >= 20 ? "bg-red-600 text-white" : waited >= 10 ? "bg-amber-400 text-amber-950" : "bg-green-600/10 text-foreground"
                                    )}
                                >
                                    <span className={cn("min-w-0 flex-1 truncate font-bold", mode === "basic" ? "text-2xl" : "text-lg 2xl:text-3xl")} title={ticket.table}>
                                        {ticket.table}
                                    </span>
                                    <span className="flex shrink-0 items-center gap-1 font-semibold tabular-nums 2xl:text-2xl"><Clock className="size-4 2xl:size-6" aria-hidden /> {t("kitchen.minutes", { count: waited })}</span>
                                </header>
                                <AllergyBanner allergies={ticket.allergies ?? []} className={mode === "basic" ? "text-lg 2xl:text-2xl" : "2xl:text-xl"} />
                                <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
                                    {byCourse(ticket.lines).flatMap((group, _i, groups) => [
                                        ...(groups.length > 1
                                            ? [
                                                  <li key={`course-${group.course}`} data-course-heading className="border-b border-border/60 bg-muted px-3 py-1 text-xs font-bold uppercase tracking-wide text-foreground 2xl:text-lg">
                                                      {t(`order.courses.${courseKey(group.course)}`)}
                                                  </li>
                                              ]
                                            : []),
                                        ...group.lines.map((line) => (
                                        <li key={line.id}>
                                            <button
                                                type="button"
                                                onClick={() => bump([line.id], true)}
                                                className={cn("flex w-full min-w-0 items-start gap-3 border-b border-border/60 px-3 text-start transition-colors hover:bg-muted/40", mode === "basic" ? "min-h-14 py-3 text-lg 2xl:text-2xl" : "min-h-11 py-2 2xl:min-h-14 2xl:text-2xl")}
                                            >
                                                <span className="w-7 shrink-0 text-end font-bold tabular-nums 2xl:w-10">{line.quantity}</span>
                                                <span className="flex min-w-0 flex-1 flex-col">
                                                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                                        <span className="min-w-0 break-words font-medium">{line.name}</span>
                                                        {line.seat > 0 ? <span className="shrink-0 rounded border px-1 text-xs tabular-nums 2xl:text-base">{t("seats.short", { seat: line.seat })}</span> : null}
                                                        {line.remake ? <span className="shrink-0 rounded bg-amber-100 px-1 text-xs font-bold text-amber-900 2xl:text-base dark:bg-amber-900/40 dark:text-amber-200">{t("remake.badge")}</span> : null}
                                                    </span>
                                                    <ClashMark clash={line.clash ?? []} />
                                                    {line.modifiers.length ? <span className="text-sm text-muted-foreground 2xl:text-xl">{line.modifiers.join(", ")}</span> : null}
                                                    {line.note ? <span className="text-sm font-medium text-amber-700 dark:text-amber-400 2xl:text-xl">{line.note}</span> : null}
                                                </span>
                                            </button>
                                        </li>
                                        ))
                                    ])}
                                </ul>
                                <Button className={cn("m-3 shrink-0 2xl:h-14 2xl:text-2xl", TOUCH)} data-primary-action={index === 0 || undefined} variant="outline" size={mode === "basic" ? "lg" : "md"} onClick={() => bump(ticket.lines.map((l) => l.id), true)}>
                                    <Check aria-hidden /> {t("kitchen.allReady")}
                                </Button>
                            </article>
                        );
                    })}
                </div>
            )}
            </div>
        </div>
    );
}
