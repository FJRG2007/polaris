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
 *
 * A dish made at several stations (the patty at the griddle, the fries at the
 * fryer) is ready only when every station has bumped its part: until then its
 * lines say which station is still to bump and are not offered to serve. A
 * dish held back to finish with its course (fire by prep time) is grayed with
 * when it fires, and "Fire now" lets it out early. A bump bar works the screen
 * (`./bump-bar`): select a check, serve the selected one, undo, scroll.
 */

import { useLatest } from "./latest";
import { TOUCH } from "./touch";
import { TicketsSkeleton } from "./skeleton-shapes";
import { LoadFailed, StepNote } from "./states";
import { useOfflineQueue } from "./offline";
import { pickupLabel } from "../model/pickup";
import { moveSelection, selectionAfter } from "../model/bump-bar";
import { firesInMinutes, released } from "../model/fire-by-prep";
import {
    KeysButton,
    SELECTED_RING,
    scrollPage,
    useBumpBar,
    useKeyMap,
    useScrollIntoView
} from "./bump-bar";
import { AllergyBanner } from "./allergy-banner";
import type { PassLine, PassTicket } from "../lib/kitchen-pass";
import { chime, useSoundOn, useWakeLock } from "./chime";
import { fireNowAction, readPassScreenAction } from "../actions/kitchen";
import type { PrepMode, StationChoice } from "../model/stations";
import type { StationMessage } from "../lib/kitchen-messages";
import { useCallback, useEffect, useRef, useState } from "react";
import { MessageButton, MessageStrip } from "./station-messages";
import { useHospitalityLive, useHospitalityMode } from "./live-client";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { Button, EmptyState, cn, settingType, useToast } from "@polaris/ui";
import {
    Bell,
    BellOff,
    Check,
    ChefHat,
    Clock,
    HandPlatter,
    Hourglass,
    Timer,
    Undo2
} from "lucide-react";

function minutesSince(iso: string, now: number): number {
    return Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
}

const complete = (ticket: PassTicket) =>
    ticket.lines.length > 0 && ticket.lines.every((l) => l.status === "ready");

/** A line that may be taken out: ready, and its dish (when it is made at several stations) whole. */
const servable = (line: PassLine) => line.status === "ready" && (line.dish?.ready ?? true);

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
    const [keys, setKeys] = useKeyMap();
    const [selected, setSelected] = useState<string | null>(null);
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

    const latest = useLatest();
    const load = useCallback(() => {
        latest(unwrap(() => readPassScreenAction({ venueId: chosenVenue() }), t("errors.loadFailed")))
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
    }, [t, toast, latest]);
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
                    id: `serve:${served ? "out" : "back"}:${crypto.randomUUID()}`,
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
    // A station as it is named here: the venue's own name, else the built-in one.
    const stationName = (key: string) =>
        stations.find((s) => s.key === key)?.label ??
        (key === "bar" ? t("stations.bar") : key === "kitchen" ? t("stations.kitchen") : key);

    // Lines held back for their prep time go out to their stations now.
    const fireNow = (lineIds: string[]) =>
        unwrap(() => fireNowAction({ lineIds }), t("errors.saveFailed"))
            .then(load)
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );

    const ids = (tickets ?? []).map((x) => x.orderId);
    useScrollIntoView(selected, "data-ticket");
    useBumpBar(keys, (press) => {
        if (press.type === "next" || press.type === "previous")
            setSelected(moveSelection(ids, selected, press.type === "next" ? 1 : -1));
        else if (press.type === "pick") setSelected(ids[press.index] ?? selected);
        else if (press.type === "scrollDown" || press.type === "scrollUp")
            scrollPage(
                document.querySelector("[data-pass-tickets]"),
                press.type === "scrollDown" ? 1 : -1
            );
        else if (press.type === "undo") {
            if (undo) {
                serve(undo, false);
                setUndo(null);
            }
        } else if (selected) {
            const out =
                tickets
                    ?.find((x) => x.orderId === selected)
                    ?.lines.filter(servable)
                    .map((l) => l.id) ?? [];
            if (out.length === 0) return;
            // The selection stays on a check with something left, and moves on once it is cleared.
            if (
                tickets?.find((x) => x.orderId === selected)?.lines.every((l) => out.includes(l.id))
            )
                setSelected(selectionAfter(ids, selected));
            serve(out, true);
        }
    });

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
                <KeysButton map={keys} onChange={setKeys} />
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
                            const atPass = ticket.lines.filter(servable);
                            const waiting = ticket.lines.filter(
                                (l) => l.releaseAt && !released(l.releaseAt, now)
                            );
                            const whole = atPass.length === ticket.lines.length;
                            const title =
                                ticket.pickupNo !== null
                                    ? `${pickupLabel(ticket.pickupNo)} ${ticket.table}`.trim()
                                    : ticket.table;
                            return (
                                <article
                                    key={ticket.orderId}
                                    data-ticket={ticket.orderId}
                                    data-complete={whole || undefined}
                                    aria-current={selected === ticket.orderId || undefined}
                                    className={cn(
                                        "flex max-h-[80dvh] min-w-0 flex-col overflow-hidden rounded-lg border bg-background shadow-sm",
                                        whole
                                            ? "border-green-600 ring-2 ring-green-600/40"
                                            : "border-border",
                                        selected === ticket.orderId && SELECTED_RING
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
                                                data-held={
                                                    (line.releaseAt &&
                                                        !released(line.releaseAt, now)) ||
                                                    undefined
                                                }
                                                className={cn(
                                                    "flex min-w-0 items-start gap-3 border-b border-border/60 px-3",
                                                    mode === "basic"
                                                        ? "min-h-14 py-3 text-lg 2xl:text-2xl"
                                                        : "min-h-11 py-2 2xl:min-h-14 2xl:text-2xl",
                                                    line.status === "sent" &&
                                                        "text-muted-foreground",
                                                    line.releaseAt &&
                                                        !released(line.releaseAt, now) &&
                                                        "opacity-60"
                                                )}
                                            >
                                                {servable(line) ? (
                                                    <Check
                                                        className="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400"
                                                        aria-label={t("pass.lineReady")}
                                                    />
                                                ) : line.status === "ready" ? (
                                                    <Hourglass
                                                        className="mt-0.5 size-5 shrink-0"
                                                        aria-label={t("pass.lineHeld")}
                                                    />
                                                ) : line.releaseAt &&
                                                  !released(line.releaseAt, now) ? (
                                                    <Timer
                                                        className="mt-0.5 size-5 shrink-0"
                                                        aria-label={t("pass.lineWaiting")}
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
                                                    {line.releaseAt &&
                                                    !released(line.releaseAt, now) ? (
                                                        <span className="text-sm font-medium text-foreground 2xl:text-xl">
                                                            {t("pass.firesIn", {
                                                                count: firesInMinutes(
                                                                    line.releaseAt,
                                                                    now
                                                                )
                                                            })}
                                                        </span>
                                                    ) : null}
                                                    {line.dish && line.dish.root !== line.id ? (
                                                        <span
                                                            className="truncate text-xs 2xl:text-lg"
                                                            title={line.dish.name}
                                                        >
                                                            {t("kitchen.partOf", {
                                                                name: line.dish.name
                                                            })}
                                                        </span>
                                                    ) : null}
                                                    {line.dish && !line.dish.ready ? (
                                                        <span className="text-sm font-medium text-foreground 2xl:text-xl">
                                                            {t("pass.dishWaiting", {
                                                                stations: line.dish.waiting
                                                                    .map(stationName)
                                                                    .join(", ")
                                                            })}
                                                        </span>
                                                    ) : null}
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
                                                    {stationName(line.station)}
                                                </span>
                                            </li>
                                        ))}
                                    </ul>
                                    {waiting.length > 0 ? (
                                        <Button
                                            className={cn("mx-3 mt-3 shrink-0", TOUCH)}
                                            variant="outline"
                                            onClick={() => fireNow(waiting.map((l) => l.id))}
                                        >
                                            <Timer aria-hidden />{" "}
                                            {t("pass.fireNow", { count: waiting.length })}
                                        </Button>
                                    ) : null}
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
