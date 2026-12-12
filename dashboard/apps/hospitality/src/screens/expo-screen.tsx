"use client";

/**
 * The pass (expo): one card per check with anything at the stations, holding
 * every station's lines - what is ready waiting at the pass, what is still
 * cooking and where. A check whose every line is ready turns green and moves
 * to the front: it is the one to take out now. "Served" takes its ready lines
 * to the table; the last one can be undone for a few seconds instead of
 * asking first. A check turning complete chimes, unless the sound is off here.
 *
 * Toast's expediter screen and Numier's "control del pase" work the same way:
 * the stations bump, the pass sends the table's food out together.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH } from "./touch";
import { TicketsSkeleton } from "./skeleton-shapes";
import { LoadFailed, StepNote } from "./states";
import { useOfflineQueue } from "./offline";
import { pickupLabel } from "../model/pickup";
import { AllergyBanner } from "./allergy-banner";
import type { PassTicket } from "../lib/kitchen-pass";
import { chime, useSoundOn, useWakeLock } from "./chime";
import { readPassScreenAction } from "../actions/kitchen";
import type { PrepMode, StationChoice } from "../model/stations";
import type { StationMessage } from "../lib/kitchen-messages";
import { useCallback, useEffect, useRef, useState } from "react";
import { MessageButton, MessageStrip } from "./station-messages";
import { useHospitalityLive, useHospitalityMode } from "./live-client";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { Button, EmptyState, cn, settingType, useToast } from "@polaris/ui";
import { Bell, BellOff, Check, ChefHat, Clock, HandPlatter, Undo2 } from "lucide-react";

function minutesSince(iso: string, now: number): number {
    return Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
}

const complete = (ticket: PassTicket) =>
    ticket.lines.length > 0 && ticket.lines.every((l) => l.status === "ready");

/** `manager` offers the link to change the steps where the screen says why nothing comes. */
export function ExpoScreen({ manager = false }: { manager?: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [mode] = useHospitalityMode();
    const [venueId, setVenueId] = useState<string | null>(null);
    const [tickets, setTickets] = useState<PassTicket[] | null>(() =>
        readCache<PassTicket[]>("pass")
    );
    const [messages, setMessages] = useState<StationMessage[]>([]);
    const [stations, setStations] = useState<StationChoice[]>(
        () => readCache<StationChoice[]>("stations") ?? []
    );
    // Off in the venue's service steps: the stations' bumps are served, nothing waits here.
    const [passOn, setPassOn] = useState(true);
    // Orders that only print (or no kitchen at all) never reach the pass.
    const [prepMode, setPrepMode] = useState<PrepMode>("screen");
    const note =
        prepMode === "none"
            ? t("steps.prepOffHint")
            : prepMode === "print"
              ? t("steps.printOnlyHint")
              : passOn
                ? null
                : t("steps.passOffHint");
    const [undo, setUndo] = useState<string[] | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [failed, setFailed] = useState<string | null>(null);
    const [sound, setSound] = useSoundOn("pass");
    const shown = useRef(tickets);
    shown.current = tickets;
    const soundRef = useRef(sound);
    soundRef.current = sound;
    /** Checks already complete on this screen, so only one that just turned complete chimes. */
    const done = useRef<Set<string> | null>(null);
    useWakeLock();

    const load = useCallback(() => {
        unwrap(() => readPassScreenAction({ venueId: chosenVenue() }), t("errors.loadFailed"))
            .then((answer) => {
                setVenueId(answer.venueId);
                setFailed(null);
                const ready = new Set(answer.tickets.filter(complete).map((x) => x.orderId));
                if (
                    done.current &&
                    soundRef.current &&
                    [...ready].some((id) => !done.current!.has(id))
                )
                    chime();
                done.current = ready;
                setTickets(answer.tickets);
                setMessages(answer.messages);
                writeCache("pass", answer.tickets);
                if (answer.stations) {
                    setStations(answer.stations);
                    writeCache("stations", answer.stations);
                }
                setPassOn(answer.passStep !== false);
                setPrepMode(answer.prepMode ?? "screen");
            })
            .catch((caught: Error) =>
                shown.current === null
                    ? setFailed(caught.message)
                    : toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [t, toast]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load);
    const queue = useOfflineQueue(load, () => undefined);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(timer);
    }, []);

    const serve = (lineIds: string[], served: boolean) => {
        // Off the card at once; back if the server refuses.
        const before = tickets;
        if (served)
            setTickets(
                (all) =>
                    all &&
                    all
                        .map((x) => ({
                            ...x,
                            lines: x.lines.filter((l) => !lineIds.includes(l.id))
                        }))
                        .filter((x) => x.lines.length)
            );
        setUndo(served ? lineIds : null);
        // Through the device's queue, like the kitchen's bumps: with the server away it waits here.
        queue
            .submit([
                {
                    id: `serve:${served ? "out" : "back"}:${randomUuid()}`,
                    kind: "serve",
                    payload: { lineIds, served }
                }
            ])
            .then((result) => {
                if (result.refused.length > 0) {
                    setTickets(before);
                    toast.show({ title: t("errors.saveFailed"), body: result.refused[0] });
                } else if (result.left === 0 && !served) load();
            })
            .catch((caught: Error) => {
                setTickets(before);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const ready = tickets?.filter(complete).length ?? 0;

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-3 px-4 pb-3 pt-4 sm:px-6 sm:pt-6">
                <h1 className="min-w-0 flex-[1_1_16rem] truncate text-lg font-semibold 2xl:text-2xl">
                    {t("tabs.pass")}
                    {tickets && tickets.length > 0 ? (
                        <span
                            className={cn(
                                settingType.small,
                                "ms-2 font-normal text-muted-foreground tabular-nums 2xl:text-lg"
                            )}
                        >
                            {t("pass.count", { count: tickets.length, ready })}
                        </span>
                    ) : null}
                </h1>
                <Button
                    className={TOUCH}
                    variant="ghost"
                    aria-pressed={sound}
                    aria-label={sound ? t("kitchen.soundOn") : t("kitchen.soundOff")}
                    title={sound ? t("kitchen.soundOn") : t("kitchen.soundOff")}
                    onClick={() => setSound(!sound)}
                >
                    {sound ? <Bell aria-hidden /> : <BellOff aria-hidden />}
                </Button>
                <MessageButton venueId={venueId} at="floor" messages={messages} onSent={load} />
                {undo ? (
                    <Button
                        className={TOUCH}
                        variant="outline"
                        onClick={() => {
                            serve(undo, false);
                            setUndo(null);
                        }}
                    >
                        <Undo2 aria-hidden /> {t("pass.undo")}
                    </Button>
                ) : null}
            </div>
            <MessageStrip
                at="floor"
                messages={messages}
                onChange={load}
                sound={sound}
                className="px-4 pb-3 sm:px-6"
            />
            {note ? (
                <div className="px-4 pb-3 sm:px-6">
                    <StepNote text={note} manager={manager} />
                </div>
            ) : null}
            <div
                data-pass-tickets
                className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 sm:px-6 sm:pb-6"
            >
                {failed && tickets === null ? (
                    <LoadFailed message={failed} onRetry={load} />
                ) : tickets === null ? (
                    <TicketsSkeleton />
                ) : tickets.length === 0 ? (
                    <EmptyState
                        title={t("pass.empty")}
                        description={note ? undefined : t("pass.emptyHint")}
                    />
                ) : (
                    <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                        {tickets.map((ticket, index) => {
                            const waited = minutesSince(
                                ticket.lines[0]?.sentAt ?? new Date(now).toISOString(),
                                now
                            );
                            const atPass = ticket.lines.filter((l) => l.status === "ready");
                            const whole = atPass.length === ticket.lines.length;
                            const title =
                                ticket.pickupNo !== null
                                    ? `${pickupLabel(ticket.pickupNo)} ${ticket.table}`.trim()
                                    : ticket.table;
                            return (
                                <article
                                    key={ticket.orderId}
                                    data-complete={whole || undefined}
                                    className={cn(
                                        "flex max-h-[80dvh] min-w-0 flex-col overflow-hidden rounded-lg border bg-background shadow-sm",
                                        whole
                                            ? "border-green-600 ring-2 ring-green-600/40"
                                            : "border-border"
                                    )}
                                    aria-label={title}
                                >
                                    <header
                                        className={cn(
                                            "flex min-w-0 shrink-0 items-center gap-3 border-b px-3 py-2",
                                            whole
                                                ? "bg-green-600 text-white"
                                                : "bg-muted text-foreground"
                                        )}
                                    >
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span
                                                className={cn(
                                                    "truncate font-bold",
                                                    mode === "basic"
                                                        ? "text-2xl"
                                                        : "text-lg 2xl:text-3xl"
                                                )}
                                                title={title}
                                            >
                                                {title}
                                            </span>
                                            {ticket.waiterName ? (
                                                <span
                                                    className="truncate text-xs opacity-80 2xl:text-base"
                                                    title={ticket.waiterName}
                                                >
                                                    {ticket.waiterName}
                                                </span>
                                            ) : null}
                                        </span>
                                        <span className="flex shrink-0 flex-col items-end">
                                            <span className="flex items-center gap-1 font-semibold tabular-nums 2xl:text-2xl">
                                                <Clock className="size-4 2xl:size-6" aria-hidden />{" "}
                                                {t("kitchen.minutes", { count: waited })}
                                            </span>
                                            <span className="text-xs tabular-nums 2xl:text-base">
                                                {whole
                                                    ? t("pass.allReady")
                                                    : t("pass.readyOf", {
                                                          ready: atPass.length,
                                                          count: ticket.lines.length
                                                      })}
                                            </span>
                                        </span>
                                    </header>
                                    <AllergyBanner
                                        allergies={ticket.allergies}
                                        className={
                                            mode === "basic"
                                                ? "text-lg 2xl:text-2xl"
                                                : "2xl:text-xl"
                                        }
                                    />
                                    <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
                                        {ticket.lines.map((line) => (
                                            <li
                                                key={line.id}
                                                data-line-status={line.status}
                                                className={cn(
                                                    "flex min-w-0 items-start gap-3 border-b border-border/60 px-3",
                                                    mode === "basic"
                                                        ? "min-h-14 py-3 text-lg 2xl:text-2xl"
                                                        : "min-h-11 py-2 2xl:min-h-14 2xl:text-2xl",
                                                    line.status === "sent" &&
                                                        "text-muted-foreground"
                                                )}
                                            >
                                                {line.status === "ready" ? (
                                                    <Check
                                                        className="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400"
                                                        aria-label={t("pass.lineReady")}
                                                    />
                                                ) : (
                                                    <ChefHat
                                                        className="mt-0.5 size-5 shrink-0"
                                                        aria-label={t("pass.lineCooking")}
                                                    />
                                                )}
                                                <span className="w-7 shrink-0 text-end font-bold tabular-nums 2xl:w-10">
                                                    {line.quantity}
                                                </span>
                                                <span className="flex min-w-0 flex-1 flex-col">
                                                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                                        <span
                                                            className={cn(
                                                                "min-w-0 break-words",
                                                                line.status === "ready" &&
                                                                    "font-medium text-foreground"
                                                            )}
                                                        >
                                                            {line.name}
                                                        </span>
                                                        {line.seat > 0 ? (
                                                            <span className="shrink-0 rounded border px-1 text-xs tabular-nums 2xl:text-base">
                                                                {t("seats.short", {
                                                                    seat: line.seat
                                                                })}
                                                            </span>
                                                        ) : null}
                                                    </span>
                                                    {line.modifiers.length ? (
                                                        <span className="text-sm 2xl:text-xl">
                                                            {line.modifiers.join(", ")}
                                                        </span>
                                                    ) : null}
                                                    {line.note ? (
                                                        <span className="text-sm font-medium text-amber-700 dark:text-amber-400 2xl:text-xl">
                                                            {line.note}
                                                        </span>
                                                    ) : null}
                                                </span>
                                                <span className="shrink-0 rounded border px-1 text-xs 2xl:text-base">
                                                    {stations.find((s) => s.key === line.station)
                                                        ?.label ??
                                                        (line.station === "bar"
                                                            ? t("stations.bar")
                                                            : line.station === "kitchen"
                                                              ? t("stations.kitchen")
                                                              : line.station)}
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                    <Button
                                        className={cn("m-3 shrink-0 2xl:h-14 2xl:text-2xl", TOUCH)}
                                        variant={whole && index === 0 ? "primary" : "outline"}
                                        data-primary-action={index === 0 || undefined}
                                        size={mode === "basic" ? "lg" : "md"}
                                        disabled={atPass.length === 0}
                                        onClick={() =>
                                            serve(
                                                atPass.map((l) => l.id),
                                                true
                                            )
                                        }
                                    >
                                        <HandPlatter aria-hidden />{" "}
                                        {atPass.length === 0
                                            ? t("pass.nothingReady")
                                            : whole
                                              ? t("pass.serveAll")
                                              : t("pass.serveReady", { count: atPass.length })}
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
