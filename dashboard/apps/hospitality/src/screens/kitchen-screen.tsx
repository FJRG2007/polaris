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
 * Drawn only with the design system's tokens, so every theme (dark, light,
 * system, midnight, graphite) gets the same contrast.
 *
 * Read from across a kitchen: on a TV-sized screen (2xl, 1536 px and up) the
 * type grows to what a cook reads at two or three meters, and dish names wrap
 * instead of being cut.
 *
 * Each ticket carries a band in its order type's color with its icon and
 * word (dine in, takeaway, delivery: model/order-type), so a cook sorts what
 * goes in a bag from what goes to a table without reading the name.
 *
 * Above the tickets: how many of each dish are on the go across all of them
 * (Numier's dishes in preparation), what the station took over the last hour,
 * and the messages sent to it. A ticket running well past what its dishes
 * usually take is marked "Behind" (`model/kitchen-stats`). A new ticket and a
 * new message chime unless the sound is off on this device, and the screen
 * stays awake while it is shown.
 *
 * A bump bar (or any keyboard) works the screen: select the next or previous
 * ticket, bump the selected one, recall the last bump, scroll (`./bump-bar`).
 * A display pinned to one station by a manager shows only it and no picker.
 * A dish held back to finish with its course (fire by prep time) is not here
 * until its release time; the screen reads again when the next one is due.
 * A part of a dish made at another station names the dish.
 */

import { useLatest } from "./latest";
import { TOUCH } from "./touch";
import { TicketsSkeleton } from "./skeleton-shapes";
import { Bell, BellOff, Check, Clock, StickyNote, Timer, Undo2 } from "lucide-react";
import type { KitchenTicket } from "../lib/till";
import type { StationMessage } from "../lib/kitchen-messages";
import {
    expectedMinutes,
    pendingTotals,
    runningLate,
    type KitchenPace
} from "../model/kitchen-stats";
import { chime, useSoundOn, useWakeLock } from "./chime";
import { MessageButton, MessageStrip } from "./station-messages";
import { SoldOutButton } from "./sold-out-panel";
import { RecentBumpsButton } from "./recent-bumps-drawer";
import { useCallback, useEffect, useRef, useState } from "react";
import { readKitchenScreenAction } from "../actions/till";
import { useOfflineQueue } from "./offline";
import { useHospitalityLive, useHospitalityMode } from "./live-client";
import { PrintJobs } from "./print-jobs";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { LoadFailed, StepNote } from "./states";
import { AllergyBanner, ClashMark } from "./allergy-banner";
import { DeliveryStrip } from "./delivery-parts";
import { OrderTypeBand } from "./order-type-band";
import { orderTypeOf } from "../model/order-type";
import type { StationChoice } from "../model/stations";
import { byCourse, courseKey } from "../model/courses";
import { moveSelection, selectionAfter } from "../model/bump-bar";
import {
    KeysButton,
    SELECTED_RING,
    scrollPage,
    useBumpBar,
    useKeyMap,
    useScrollIntoView
} from "./bump-bar";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Select,
    cn,
    settingType,
    useToast
} from "@polaris/ui";

function minutesSince(iso: string, now: number): number {
    return Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
}

/** `manager` offers the link to change the preparation mode where the screen says why nothing comes. */
export function KitchenScreen({ manager = false }: { manager?: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [mode] = useHospitalityMode();
    const [venueId, setVenueId] = useState<string | null>(null);
    // The station a manager pinned this display to ("" none): it shows only that one, and no picker.
    const [pinned, setPinned] = useState<string>(() => readCache<string>("pinned") ?? "");
    const [station, setStation] = useState<string>(
        () => readCache<string>("pinned") || readCache<string>("station") || "all"
    );
    const [keys, setKeys] = useKeyMap();
    const [selected, setSelected] = useState<string | null>(null);
    // When the next dish held back for its prep time is let out: the screen reads again then.
    const [nextRelease, setNextRelease] = useState<string | null>(null);
    // What the screen last showed, kept across a reload: the kitchen keeps cooking while the server is away.
    const [tickets, setTickets] = useState<KitchenTicket[] | null>(() =>
        readCache<KitchenTicket[]>(`kitchen:${station}`)
    );
    const [undo, setUndo] = useState<string[] | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [failed, setFailed] = useState<string | null>(null);
    const [pace, setPace] = useState<KitchenPace | null>(null);
    const [messages, setMessages] = useState<StationMessage[]>([]);
    const [timesOpen, setTimesOpen] = useState(false);
    const [sound, setSound] = useSoundOn("kitchen");
    const shown = useRef(tickets);
    shown.current = tickets;
    /** Tickets already on this screen, so only a new one chimes. */
    const known = useRef<Set<string> | null>(null);
    useWakeLock();
    const soundRef = useRef(sound);
    soundRef.current = sound;
    // The venue's own stations ("Barra terraza"); until the first read, the kitchen and the bar every venue had.
    const [stations, setStations] = useState<StationChoice[]>(
        () => readCache<StationChoice[]>("stations") ?? []
    );
    // Off in the venue's service steps: every line is served by whoever takes it, nothing comes here.
    const [prepOn, setPrepOn] = useState(true);
    // The stations whose orders only print: nothing new of theirs comes to this screen.
    const [printOnly, setPrintOnly] = useState<string[]>([]);
    const [venuePrints, setVenuePrints] = useState(false);
    const kind = stations.find((s) => s.key === station)?.kind ?? station;
    // Why nothing new comes here: no kitchen at all, every station only printing, or the one chosen only printing.
    // A venue never set up has no station rows: its own mode says it.
    const allPrint =
        stations.length > 0 ? stations.every((s) => printOnly.includes(s.key)) : venuePrints;
    const note = !prepOn
        ? t("steps.prepOffHint")
        : station === "all"
          ? allPrint
              ? t("steps.printOnlyHint")
              : null
          : printOnly.includes(station)
            ? t("steps.printOnlyStation")
            : null;
    const at = kind === "kitchen" || kind === "bar" ? kind : null;

    const latest = useLatest();
    const load = useCallback(() => {
        latest(unwrap(
            () =>
                readKitchenScreenAction({
                    venueId: chosenVenue(),
                    station: station === "all" ? null : station
                }),
            t("errors.loadFailed")
        ))
            .then((answer) => {
                setVenueId(answer.venueId);
                setFailed(null);
                const ids = new Set(answer.tickets.map((x) => x.orderId));
                if (
                    known.current &&
                    soundRef.current &&
                    [...ids].some((id) => !known.current!.has(id))
                )
                    chime();
                known.current = ids;
                setTickets(answer.tickets);
                setPace(answer.pace ?? null);
                setMessages(answer.messages ?? []);
                writeCache(`kitchen:${station}`, answer.tickets);
                setPrepOn(answer.prepStep !== false);
                setPrintOnly(answer.printOnly ?? []);
                setVenuePrints(answer.prepMode === "print");
                setNextRelease(answer.nextRelease ?? null);
                setPinned(answer.pinned ?? "");
                writeCache("pinned", answer.pinned ?? "");
                if (answer.pinned) setStation(answer.pinned);
                if (answer.stations) {
                    setStations(answer.stations);
                    writeCache("stations", answer.stations);
                }
            })
            // With nothing on screen yet the failure takes the screen; with tickets showing, they stay and a toast says it.
            .catch((caught: Error) =>
                shown.current === null
                    ? setFailed(caught.message)
                    : toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [station, t, toast, latest]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load);
    const queue = useOfflineQueue(load, () => undefined);
    useEffect(() => {
        if (!nextRelease) return;
        // A little after it is due, never sooner than a second and never past what a timer can hold.
        const wait = Math.min(
            Math.max(Date.parse(nextRelease) - Date.now() + 1_000, 1_000),
            2_147_000_000
        );
        const timer = setTimeout(load, wait);
        return () => clearTimeout(timer);
    }, [nextRelease, load]);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(timer);
    }, []);

    const bump = (lineIds: string[], ready: boolean) => {
        // Gone from the screen at once; back if the server refuses.
        const before = tickets;
        if (ready && tickets) {
            const left = tickets
                .map((x) => ({ ...x, lines: x.lines.filter((l) => !lineIds.includes(l.id)) }))
                .filter((x) => x.lines.length);
            setTickets(left);
            // Kept too, so a reload with the server away does not bring a cooked dish back.
            writeCache(`kitchen:${station}`, left);
        }
        setUndo(ready ? lineIds : null);
        // Through the device's queue: with the server away the mark waits here and goes out once it is back.
        queue
            .submit([
                {
                    id: `mark:${ready ? "ready" : "back"}:${crypto.randomUUID()}`,
                    kind: "mark",
                    payload: { lineIds, ready }
                }
            ])
            .then((result) => {
                if (result.refused.length > 0) {
                    setTickets(before);
                    toast.show({ title: t("errors.saveFailed"), body: result.refused[0] });
                    load();
                } else if (result.left === 0 && !ready) load();
            })
            .catch((caught: Error) => {
                setTickets(before);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const ids = (tickets ?? []).map((x) => x.orderId);
    useScrollIntoView(selected, "data-ticket");
    useBumpBar(keys, (press) => {
        if (press.type === "next" || press.type === "previous")
            setSelected(moveSelection(ids, selected, press.type === "next" ? 1 : -1));
        else if (press.type === "pick") setSelected(ids[press.index] ?? selected);
        else if (press.type === "scrollDown" || press.type === "scrollUp")
            scrollPage(
                document.querySelector("[data-kitchen-tickets]"),
                press.type === "scrollDown" ? 1 : -1
            );
        else if (press.type === "undo") {
            if (undo) {
                bump(undo, false);
                setUndo(null);
            }
        } else if (selected) {
            const ticket = tickets?.find((x) => x.orderId === selected);
            if (!ticket) return;
            setSelected(selectionAfter(ids, selected));
            bump(
                ticket.lines.map((l) => l.id),
                true
            );
        }
    });

    return (
        // The heading and station picker stay put; only the tickets scroll, so a cook never loses the station.
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <PrintJobs venueId={venueId} />
            <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-3 px-4 pb-3 pt-4 sm:px-6 sm:pt-6">
                <h1 className="min-w-0 flex-[1_1_16rem] truncate text-lg font-semibold 2xl:text-2xl">
                    {t("tabs.kitchen")}
                    {tickets && tickets.length > 0 ? (
                        <span
                            className={cn(
                                settingType.small,
                                "ms-2 font-normal text-muted-foreground tabular-nums 2xl:text-lg"
                            )}
                        >
                            {t("kitchen.count", { count: tickets.length })}
                        </span>
                    ) : null}
                </h1>
                {pinned ? (
                    <span
                        className="max-w-44 shrink-0 truncate rounded-md border px-3 py-2 text-sm font-medium"
                        title={t("kitchen.pinned", {
                            name: stations.find((s) => s.key === pinned)?.label ?? pinned
                        })}
                    >
                        {stations.find((s) => s.key === pinned)?.label ?? pinned}
                    </span>
                ) : (
                    <div className="w-44 shrink-0">
                        <Select
                            aria-label={t("kitchen.station")}
                            value={station}
                            onValueChange={(s) => {
                                // Another station's tickets are not new tickets: no chime for the switch.
                                known.current = null;
                                setStation(s);
                                writeCache("station", s);
                                // Never the other station's tickets under this one's name, with or without a server.
                                setTickets(readCache<KitchenTicket[]>(`kitchen:${s}`));
                            }}
                            options={[
                                { value: "all", label: t("kitchen.all") },
                                ...(stations.length > 0
                                    ? stations.map((s) => ({ value: s.key, label: s.label }))
                                    : [
                                          { value: "kitchen", label: t("stations.kitchen") },
                                          { value: "bar", label: t("stations.bar") }
                                      ]),
                                // A station picked here before it was removed stays readable until another is picked.
                                ...(station !== "all" &&
                                stations.length > 0 &&
                                !stations.some((s) => s.key === station)
                                    ? [{ value: station, label: station }]
                                    : [])
                            ]}
                        />
                    </div>
                )}
                {pace?.dishes.length ? (
                    <Button
                        className={TOUCH}
                        variant="ghost"
                        onClick={() => setTimesOpen(true)}
                        aria-label={t("kitchen.paceOpen")}
                    >
                        <Timer aria-hidden />
                        <span className="tabular-nums">
                            {pace.liveMinutes !== null
                                ? t("kitchen.paceLive", { count: pace.liveMinutes })
                                : t("kitchen.paceTimes")}
                        </span>
                    </Button>
                ) : null}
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
                <KeysButton map={keys} onChange={setKeys} />
                <MessageButton venueId={venueId} at={at} messages={messages} onSent={load} />
                <SoldOutButton venueId={venueId} />
                <RecentBumpsButton
                    venueId={venueId}
                    station={station}
                    onRecall={(lineIds) => bump(lineIds, false)}
                />
                {undo ? (
                    <Button
                        className={TOUCH}
                        variant="outline"
                        onClick={() => {
                            bump(undo, false);
                            setUndo(null);
                        }}
                    >
                        <Undo2 aria-hidden /> {t("kitchen.undo")}
                    </Button>
                ) : null}
            </div>
            <MessageStrip
                at={at}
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
            {tickets && tickets.length > 0 ? <PendingTotals tickets={tickets} /> : null}
            {timesOpen && pace ? (
                <PrepTimes pace={pace} onClose={() => setTimesOpen(false)} />
            ) : null}
            <div
                data-kitchen-tickets
                className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 sm:px-6 sm:pb-6"
            >
                {failed && tickets === null ? (
                    <LoadFailed message={failed} onRetry={load} />
                ) : tickets === null ? (
                    <TicketsSkeleton />
                ) : tickets.length === 0 ? (
                    <EmptyState
                        title={t("kitchen.empty")}
                        description={note ? undefined : t("kitchen.emptyHint")}
                    />
                ) : (
                    <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                        {tickets.map((ticket, index) => {
                            const waited = minutesSince(
                                ticket.lines[0]?.sentAt ?? new Date(now).toISOString(),
                                now
                            );
                            const expected = expectedMinutes(
                                ticket.lines.map((l) => l.name),
                                pace
                            );
                            const behind = runningLate(waited, expected);
                            return (
                                <article
                                    key={ticket.orderId}
                                    data-ticket={ticket.orderId}
                                    aria-current={selected === ticket.orderId || undefined}
                                    className={cn(
                                        "flex max-h-[80dvh] min-w-0 flex-col overflow-hidden rounded-lg border bg-background shadow-sm",
                                        selected === ticket.orderId && SELECTED_RING,
                                        waited >= 20
                                            ? "border-danger-solid"
                                            : waited >= 10
                                              ? "border-warning-solid"
                                              : "border-border"
                                    )}
                                    aria-label={ticket.table}
                                >
                                    <header
                                        className={cn(
                                            "flex min-w-0 shrink-0 items-center gap-3 border-b px-3 py-2",
                                            waited >= 20
                                                ? "bg-danger-solid text-danger-foreground"
                                                : waited >= 10
                                                  ? "bg-warning-solid text-warning-foreground"
                                                  : "bg-success-soft text-foreground"
                                        )}
                                    >
                                        <span
                                            className={cn(
                                                "min-w-0 flex-1 truncate font-bold",
                                                mode === "basic"
                                                    ? "text-2xl"
                                                    : "text-lg 2xl:text-3xl"
                                            )}
                                            title={ticket.table}
                                        >
                                            {ticket.table}
                                        </span>
                                        {behind ? (
                                            <span
                                                data-behind
                                                className="shrink-0 rounded bg-background px-1.5 text-xs font-bold uppercase text-foreground ring-1 ring-danger 2xl:text-base"
                                                title={t("kitchen.behindHint", {
                                                    count: expected ?? 0
                                                })}
                                            >
                                                {t("kitchen.behind")}
                                            </span>
                                        ) : null}
                                        <span className="flex shrink-0 items-center gap-1 font-semibold tabular-nums 2xl:text-2xl">
                                            <Clock className="size-4 2xl:size-6" aria-hidden />{" "}
                                            {t("kitchen.minutes", { count: waited })}
                                        </span>
                                    </header>
                                    {/* A copy cached before tickets carried their type shows none rather than a guess. */}
                                    {ticket.type || ticket.delivery ? (
                                        <OrderTypeBand
                                            type={orderTypeOf({
                                                type: ticket.type,
                                                channel: ticket.delivery ? "delivery" : null
                                            })}
                                            large={mode === "basic"}
                                        />
                                    ) : null}
                                    {ticket.delivery ? (
                                        <DeliveryStrip
                                            address={ticket.delivery.address}
                                            wantedAt={ticket.delivery.wantedAt}
                                            large
                                        />
                                    ) : null}
                                    <AllergyBanner
                                        allergies={ticket.allergies ?? []}
                                        className={
                                            mode === "basic"
                                                ? "text-lg 2xl:text-2xl"
                                                : "2xl:text-xl"
                                        }
                                    />
                                    {ticket.note ? (
                                        <p
                                            data-check-note
                                            className={cn(
                                                "flex min-w-0 items-start gap-2 border-b bg-muted px-3 py-1.5 font-semibold text-warning-ink",
                                                mode === "basic"
                                                    ? "text-lg 2xl:text-2xl"
                                                    : "2xl:text-xl"
                                            )}
                                        >
                                            <StickyNote
                                                className="mt-0.5 size-4 shrink-0 2xl:size-6"
                                                aria-label={t("checkNote.label")}
                                            />
                                            <span className="min-w-0 flex-[1_1_8rem] whitespace-pre-wrap break-words">
                                                {ticket.note}
                                            </span>
                                        </p>
                                    ) : null}
                                    <ul className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
                                        {byCourse(ticket.lines).flatMap((group, _i, groups) => [
                                            ...(groups.length > 1
                                                ? [
                                                      <li
                                                          key={`course-${group.course}`}
                                                          data-course-heading
                                                          className="border-b border-border/60 bg-muted px-3 py-1 text-xs font-bold uppercase tracking-wide text-foreground 2xl:text-lg"
                                                      >
                                                          {t(
                                                              `order.courses.${courseKey(group.course)}`
                                                          )}
                                                      </li>
                                                  ]
                                                : []),
                                            ...group.lines.map((line) => (
                                                <li key={line.id}>
                                                    <button
                                                        type="button"
                                                        onClick={(e) => {
                                                            // Focus must not stay on a button: Enter would bump on it instead of the bump bar.
                                                            e.currentTarget.blur();
                                                            bump([line.id], true);
                                                        }}
                                                        className={cn(
                                                            "flex w-full min-w-0 items-start gap-3 border-b border-border/60 px-3 text-start transition-colors hover:bg-muted/40",
                                                            mode === "basic"
                                                                ? "min-h-14 py-3 text-lg 2xl:text-2xl"
                                                                : "min-h-11 py-2 2xl:min-h-14 2xl:text-2xl"
                                                        )}
                                                    >
                                                        <span className="w-7 shrink-0 text-end font-bold tabular-nums 2xl:w-10">
                                                            {line.quantity}
                                                        </span>
                                                        <span className="flex min-w-0 flex-1 flex-col">
                                                            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                                                                <span className="min-w-0 break-words font-medium">
                                                                    {line.name}
                                                                </span>
                                                                {line.seat > 0 ? (
                                                                    <span className="shrink-0 rounded border px-1 text-xs tabular-nums 2xl:text-base">
                                                                        {t("seats.short", {
                                                                            seat: line.seat
                                                                        })}
                                                                    </span>
                                                                ) : null}
                                                                {line.remake ? (
                                                                    <span className="shrink-0 rounded bg-warning-soft px-1 text-xs font-bold text-warning-ink 2xl:text-base">
                                                                        {t("remake.badge")}
                                                                    </span>
                                                                ) : null}
                                                            </span>
                                                            {line.set ? (
                                                                <span
                                                                    className="truncate border-s-2 border-primary ps-1 text-xs font-medium text-foreground 2xl:text-lg"
                                                                    title={line.set}
                                                                >
                                                                    {t("setMenu.ticket", {
                                                                        name: line.set
                                                                    })}
                                                                </span>
                                                            ) : null}
                                                            {line.dish ? (
                                                                <span
                                                                    className="truncate border-s-2 border-primary ps-1 text-xs font-medium text-foreground 2xl:text-lg"
                                                                    title={line.dish}
                                                                >
                                                                    {t("kitchen.partOf", {
                                                                        name: line.dish
                                                                    })}
                                                                </span>
                                                            ) : null}
                                                            <ClashMark clash={line.clash ?? []} />
                                                            {line.modifiers.length ? (
                                                                <span className="text-sm text-muted-foreground 2xl:text-xl">
                                                                    {line.modifiers.join(", ")}
                                                                </span>
                                                            ) : null}
                                                            {line.note ? (
                                                                <span className="text-sm font-medium text-warning-ink 2xl:text-xl">
                                                                    {line.note}
                                                                </span>
                                                            ) : null}
                                                        </span>
                                                    </button>
                                                </li>
                                            ))
                                        ])}
                                    </ul>
                                    <Button
                                        className={cn("m-3 shrink-0 2xl:h-14 2xl:text-2xl", TOUCH)}
                                        data-primary-action={index === 0 || undefined}
                                        variant="outline"
                                        size={mode === "basic" ? "lg" : "md"}
                                        onClick={() =>
                                            bump(
                                                ticket.lines.map((l) => l.id),
                                                true
                                            )
                                        }
                                    >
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

/** How many of each dish are on the go across the tickets on screen, most first. */
function PendingTotals({ tickets }: { tickets: readonly KitchenTicket[] }) {
    const t = useHospitalityT();
    const totals = pendingTotals(tickets);
    const first = totals.slice(0, 12);
    return (
        <section
            aria-label={t("kitchen.totals")}
            data-kitchen-totals
            className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 px-4 pb-3 sm:px-6"
        >
            <span className="shrink-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground 2xl:text-base">
                {t("kitchen.totals")}
            </span>
            {first.map((d) => (
                <span
                    key={d.name}
                    className="flex min-w-0 max-w-full items-baseline gap-1 rounded-md border bg-background px-2 py-1 text-sm 2xl:text-xl"
                    title={t("kitchen.totalHint", { count: d.tickets })}
                >
                    <span className="shrink-0 font-bold tabular-nums">{d.quantity}</span>
                    <span className="min-w-0 truncate">{d.name}</span>
                </span>
            ))}
            {totals.length > first.length ? (
                <span className="text-xs text-muted-foreground">
                    {t("kitchen.totalsMore", { count: totals.length - first.length })}
                </span>
            ) : null}
        </section>
    );
}

/** What each dish usually takes from the order to the bump, over the last service. */
function PrepTimes({ pace, onClose }: { pace: KitchenPace; onClose: () => void }) {
    const t = useHospitalityT();
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("kitchen.paceTitle")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <p className="text-sm text-muted-foreground">
                        {pace.liveMinutes !== null
                            ? t("kitchen.paceSummary", {
                                  count: pace.liveMinutes,
                                  bumps: pace.liveCount
                              })
                            : t("kitchen.paceQuiet")}
                    </p>
                    <ul className="flex max-h-[50dvh] min-w-0 flex-col overflow-y-auto overscroll-contain">
                        {pace.dishes.map((d) => (
                            <li
                                key={d.name}
                                className="flex min-w-0 items-baseline gap-3 border-b border-border/60 py-2 text-sm"
                            >
                                <span className="min-w-0 flex-1 truncate" title={d.name}>
                                    {d.name}
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                    {t("kitchen.paceCount", { count: d.count })}
                                </span>
                                <span className="w-16 shrink-0 text-end font-semibold tabular-nums">
                                    {t("kitchen.minutes", { count: d.minutes })}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            </DialogContent>
        </Dialog>
    );
}
