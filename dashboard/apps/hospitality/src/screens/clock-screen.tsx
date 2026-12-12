"use client";

/**
 * The time clock, on any linked handheld, till or kitchen screen and on the
 * dashboard. Who is on shift now sits on top; under it everyone at the venue,
 * one tile each. A person taps their name, types their PIN when they have one,
 * and taps what they are clocking - in, a break, back, out. Only what makes
 * sense from where they stand is offered. On an Android phone or tablet with
 * NFC, "Use tag" clocks whoever's tag is held to it, and a person links their
 * own tag from their name; anywhere else neither is shown.
 *
 * A clocking with no answer from the server is kept on the device (with the
 * time it was pressed) and sent when the connection is back, once. After the
 * PIN a person can also read their own hours, month by month.
 *
 * A manager on the dashboard also gets the month's report (`clock-report`).
 *
 * enigma:allow-no-breach-check - a 4-8 digit staff PIN, not an account
 * password; the server throttles wrong guesses (lib/staff.ts).
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH } from "./touch";
import { ListSkeleton, TableSkeleton } from "./skeleton-shapes";
import { SWATCH } from "./swatch";
import { LoadFailed } from "./states";
import { PinPad, pinReady } from "./pin-pad";
import { useHospitalityFormat } from "./format";
import { useHospitalityLive } from "./live-client";
import { nfcAvailable, readTagSerial } from "./nfc";
import { ClockReportPanel } from "./clock-report";
import { sendOrQueue, useOfflineQueue } from "./offline";
import { MonthNav, MonthTotals, WorkerDays, currentMonth } from "./clock-parts";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Clock3, Coffee, LogIn, LogOut, Nfc, Search, UserRound } from "lucide-react";
import { Button, EmptyState, Input, cn, useToast } from "@polaris/ui";
import {
    bindTagAction,
    clockAction,
    clockTagAction,
    readClockBoardAction,
    readMyClockAction
} from "../actions/clock";
import { allowedKinds, nextState, type ClockKind, type WorkerMonth } from "../model/clock";
import type { ClockBoard, ClockPerson } from "../lib/clock";

const CACHE = "clock-board";
/** Above this many people the tiles get a name filter. */
const FILTER_FROM = 12;

/**
 * The punch buttons: the design system's large button on a desk, 64 px and
 * large type in touch mode and the basic view. Written out in full so Tailwind
 * finds every class.
 */
const PUNCH = [
    "[html[data-hosp-touch=on]_&]:h-16 [html[data-hosp-touch=on]_&]:text-lg",
    "[@media(any-pointer:coarse)]:[html:not([data-hosp-touch])_&]:h-16 [@media(any-pointer:coarse)]:[html:not([data-hosp-touch])_&]:text-lg",
    "[html[data-hosp-view=basic]_body_&]:h-16 [html[data-hosp-view=basic]_body_&]:text-lg"
].join(" ");

const KIND_ICON: Readonly<Record<ClockKind, typeof LogIn>> = {
    in: LogIn,
    breakStart: Coffee,
    breakEnd: Clock3,
    out: LogOut
};

/** The dashboard's Clock tab: a manager switches between the clock and the month's report. */
export function ClockScreen({ manager }: { manager: boolean }) {
    const t = useHospitalityT();
    const [view, setView] = useState<"clock" | "report">("clock");
    if (!manager) return <ClockTerminal />;
    return (
        <div className="flex min-w-0 flex-col">
            <div
                role="group"
                aria-label={t("clock.title")}
                className="flex min-w-0 gap-1 px-4 pt-3"
            >
                {(["clock", "report"] as const).map((v) => (
                    <Button
                        key={v}
                        type="button"
                        className={TOUCH}
                        variant={view === v ? "secondary" : "ghost"}
                        aria-pressed={view === v}
                        onClick={() => setView(v)}
                    >
                        {t(`clock.views.${v}`)}
                    </Button>
                ))}
            </div>
            {view === "clock" ? <ClockTerminal /> : <ClockReportPanel />}
        </div>
    );
}

function stateDot(person: Pick<ClockPerson, "state" | "forgot">): string {
    if (person.forgot) return "bg-amber-500";
    return person.state === "working"
        ? "bg-emerald-500"
        : person.state === "onBreak"
          ? "bg-sky-500"
          : "bg-muted-foreground/40";
}

export function ClockTerminal() {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [board, setBoard] = useState<ClockBoard | null>(() => readCache<ClockBoard>(CACHE));
    const [failed, setFailed] = useState<string | null>(null);
    const [picked, setPicked] = useState<string | null>(null);
    const [filter, setFilter] = useState("");
    const [scanning, setScanning] = useState<AbortController | null>(null);
    const [nfc, setNfc] = useState(false);
    const [, setTick] = useState(0);
    const shown = useRef(board);
    shown.current = board;

    const load = useCallback(() => {
        unwrap(() => readClockBoardAction({ venueId: chosenVenue() }), t("errors.loadFailed"))
            .then((answer) => {
                setFailed(null);
                setBoard(answer.board);
                writeCache(CACHE, answer.board);
            })
            .catch((caught: Error) =>
                shown.current === null ? setFailed(caught.message) : undefined
            );
    }, [t]);
    useEffect(load, [load]);
    useHospitalityLive(board?.venueId ?? null, load, ["clock"]);
    const queue = useOfflineQueue(load, (error) =>
        toast.show({ title: t("errors.saveFailed"), body: error })
    );
    // Web NFC is read once the page is in the browser, so the server's drawing and the first paint agree.
    useEffect(() => setNfc(nfcAvailable()), []);
    // "Since 09:02" and who forgot move on their own.
    useEffect(() => {
        const timer = setInterval(() => setTick((n) => n + 1), 60_000);
        return () => clearInterval(timer);
    }, []);
    useEffect(() => () => scanning?.abort(), [scanning]);

    /** What the device shows at once, before (or without) the server's answer. */
    const applyLocal = useCallback((staffId: string, kind: ClockKind, at: number) => {
        const iso = new Date(at).toISOString();
        setBoard(
            (b) =>
                b && {
                    ...b,
                    people: b.people.map((p) =>
                        p.id !== staffId
                            ? p
                            : {
                                  ...p,
                                  state: nextState(p.forgot ? "off" : p.state, kind) ?? p.state,
                                  since: kind === "out" ? null : iso,
                                  spanStart:
                                      kind === "in" ? iso : kind === "out" ? null : p.spanStart,
                                  forgot: kind === "in" ? false : p.forgot
                              }
                    )
                }
        );
    }, []);

    const clockPerson = async (person: ClockPerson, kind: ClockKind, pin: string | undefined) => {
        const id = randomUuid();
        const at = Date.now();
        const result = await sendOrQueue(
            queue,
            {
                id,
                kind: "clock",
                payload: {
                    id,
                    venueId: board?.venueId ?? null,
                    staffId: person.id,
                    kind,
                    deviceAt: at
                }
            },
            pin,
            (payload) => clockAction(payload)
        );
        applyLocal(person.id, kind, at);
        toast.show({
            title: t(`clock.done.${kind}`, { name: person.name, time: format.time(at) }),
            body: result === "queued" ? t("clock.queued") : undefined
        });
        setPicked(null);
    };

    const scanTag = () => {
        const controller = new AbortController();
        setScanning(controller);
        readTagSerial(controller.signal)
            .then(async (serial) => {
                const id = randomUuid();
                const at = Date.now();
                const payload = { id, venueId: board?.venueId ?? null, serial, deviceAt: at };
                let answer: Awaited<ReturnType<typeof clockTagAction>>;
                try {
                    answer = await clockTagAction(payload);
                } catch {
                    await queue.submit([
                        { id, kind: "clockTag", payload: { ...payload, offlineAt: at } }
                    ]);
                    toast.show({ title: t("clock.queued") });
                    return;
                }
                if (!answer.ok)
                    return toast.show({ title: t("errors.saveFailed"), body: answer.error });
                applyLocal(answer.done.staffId, answer.done.kind, Date.parse(answer.done.at));
                toast.show({
                    title: t(`clock.done.${answer.done.kind}`, {
                        name: answer.done.name,
                        time: format.time(answer.done.at)
                    })
                });
            })
            .catch((caught: unknown) => {
                if (!(caught instanceof DOMException && caught.name === "AbortError"))
                    toast.show({ title: t("clock.tag.unreadable") });
            })
            .finally(() => setScanning(null));
    };

    const people = useMemo(() => board?.people ?? [], [board]);
    const person = picked ? (people.find((p) => p.id === picked) ?? null) : null;
    if (failed && board === null) return <LoadFailed message={failed} onRetry={load} />;
    if (board === null)
        return (
            <div className="p-4">
                <ListSkeleton count={5} framed />
            </div>
        );
    if (board.venueId === null) return <EmptyState title={t("clock.noVenue")} />;
    if (person) {
        return (
            <PersonPanel
                person={person}
                venueId={board.venueId}
                nfc={nfc}
                onBack={() => setPicked(null)}
                onClock={clockPerson}
            />
        );
    }
    const onShift = people.filter((p) => p.state !== "off");
    const needle = filter.trim().toLocaleLowerCase();
    const listed = needle
        ? people.filter((p) => p.name.toLocaleLowerCase().includes(needle))
        : people;
    return (
        <div className="flex min-w-0 flex-col gap-4 p-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h2 className="min-w-0 flex-[1_1_16rem] truncate text-lg font-semibold">
                    {t("clock.title")}
                </h2>
                {queue.waiting > 0 ? (
                    <span className="text-xs text-muted-foreground">
                        {t("clock.waiting", { count: queue.waiting })}
                    </span>
                ) : null}
                {nfc ? (
                    scanning ? (
                        <Button
                            type="button"
                            variant="outline"
                            className={TOUCH}
                            onClick={() => scanning.abort()}
                        >
                            {t("actions.cancel")}
                        </Button>
                    ) : (
                        <Button type="button" className={TOUCH} onClick={scanTag}>
                            <Nfc aria-hidden /> {t("clock.tag.scan")}
                        </Button>
                    )
                ) : null}
            </div>
            {scanning ? (
                <p
                    role="status"
                    className="rounded-md border border-primary bg-primary/10 p-3 text-center font-medium"
                >
                    {t("clock.tag.scanning")}
                </p>
            ) : null}
            <section aria-labelledby="clock-now" className="flex min-w-0 flex-col gap-2">
                <h3 id="clock-now" className="text-sm font-semibold text-muted-foreground">
                    {t("clock.now")}
                </h3>
                {onShift.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("clock.nobodyOn")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-wrap gap-2">
                        {onShift.map((p) => (
                            <li
                                key={p.id}
                                className="flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border px-3 py-1 text-sm"
                            >
                                <span
                                    className={cn("size-2.5 shrink-0 rounded-full", stateDot(p))}
                                    aria-hidden
                                />
                                <span className="min-w-0 truncate font-medium" title={p.name}>
                                    {p.name}
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    {t(`clock.states.${p.state}`)}
                                </span>
                                {p.since ? (
                                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                                        {t("clock.since", { time: format.time(p.since) })}
                                    </span>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            <section aria-labelledby="clock-everyone" className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <h3
                        id="clock-everyone"
                        className="min-w-0 flex-1 truncate text-sm font-semibold text-muted-foreground"
                    >
                        {t("clock.everyone")}
                    </h3>
                    {people.length > FILTER_FROM ? (
                        <label className="flex w-48 min-w-0 items-center gap-1">
                            <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                            <Input
                                value={filter}
                                onChange={(e) => setFilter(e.target.value)}
                                aria-label={t("clock.filter")}
                                placeholder={t("clock.filter")}
                            />
                        </label>
                    ) : null}
                </div>
                {people.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 p-6 text-center">
                        <UserRound className="size-8 text-muted-foreground" aria-hidden />
                        <p className="font-medium">{t("clock.none")}</p>
                        <p className="text-sm text-muted-foreground">{t("clock.noneHint")}</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                        {listed.map((p) => (
                            <button
                                key={p.id}
                                type="button"
                                onClick={() => setPicked(p.id)}
                                className="flex min-h-20 min-w-0 flex-col items-start justify-center gap-1 rounded-lg border border-border bg-surface p-3 text-start shadow-sm active:scale-[0.98]"
                            >
                                <span className="flex w-full min-w-0 items-center gap-2">
                                    <span
                                        className={cn(
                                            "size-3 shrink-0 rounded-full",
                                            SWATCH[p.color] ?? SWATCH.slate
                                        )}
                                        aria-hidden
                                    />
                                    <span
                                        className="min-w-0 flex-1 truncate text-lg font-semibold"
                                        title={p.name}
                                    >
                                        {p.name}
                                    </span>
                                </span>
                                <span className="flex w-full min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                                    <span
                                        className={cn("size-2 shrink-0 rounded-full", stateDot(p))}
                                        aria-hidden
                                    />
                                    <span className="truncate">
                                        {p.forgot
                                            ? t("clock.forgot")
                                            : t(`clock.states.${p.state}`)}
                                    </span>
                                </span>
                            </button>
                        ))}
                    </div>
                )}
            </section>
        </div>
    );
}

/** One person: their PIN (when they have one), then what they may clock now, their hours, and their tag. */
function PersonPanel(props: {
    person: ClockPerson;
    venueId: string;
    nfc: boolean;
    onBack: () => void;
    onClock: (person: ClockPerson, kind: ClockKind, pin: string | undefined) => Promise<void>;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const p = props.person;
    const [pin, setPin] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    const [hours, setHours] = useState(false);
    const [linking, setLinking] = useState<AbortController | null>(null);
    useEffect(() => () => linking?.abort(), [linking]);
    const ready = (!p.hasPin || pinReady(pin)) && !pending;
    const kinds = allowedKinds(p.forgot ? "off" : p.state);

    if (hours && p.hasPin && pinReady(pin))
        return (
            <MyHours person={p} pin={pin} venueId={props.venueId} onBack={() => setHours(false)} />
        );

    const act = (kind: ClockKind) => {
        if (!ready) return;
        setPending(true);
        setError(null);
        props
            .onClock(p, kind, p.hasPin ? pin : undefined)
            .catch((caught: Error) => {
                setError(caught.message);
                setPin("");
            })
            .finally(() => setPending(false));
    };
    const link = () => {
        const controller = new AbortController();
        setLinking(controller);
        setError(null);
        readTagSerial(controller.signal)
            .then((serial) =>
                unwrap(
                    () =>
                        bindTagAction({
                            venueId: props.venueId,
                            staffId: p.id,
                            serial,
                            ...(p.hasPin ? { pin } : {})
                        }),
                    t("errors.saveFailed")
                )
            )
            .then((answer) => toast.show({ title: t("clock.tag.linked", { name: answer.name }) }))
            .catch((caught: unknown) => {
                if (caught instanceof DOMException && caught.name === "AbortError") return;
                setError(
                    caught instanceof Error && caught.message !== "nfc"
                        ? caught.message
                        : t("clock.tag.unreadable")
                );
            })
            .finally(() => setLinking(null));
    };

    return (
        <section
            className="flex min-w-0 flex-col items-center gap-4 p-4"
            aria-labelledby="clock-person"
        >
            <div className="flex w-full max-w-md min-w-0 items-center gap-2">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn("shrink-0", TOUCH)}
                    aria-label={t("staff.back")}
                    onClick={props.onBack}
                >
                    <ArrowLeft aria-hidden />
                </Button>
                <div className="flex min-w-0 flex-1 flex-col">
                    <h2 id="clock-person" className="truncate text-lg font-semibold" title={p.name}>
                        {p.name}
                    </h2>
                    <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                        <span
                            className={cn("size-2.5 shrink-0 rounded-full", stateDot(p))}
                            aria-hidden
                        />
                        <span className="truncate">
                            {p.forgot ? t("clock.forgot") : t(`clock.states.${p.state}`)}
                        </span>
                        {p.since && !p.forgot ? (
                            <span className="shrink-0 tabular-nums">
                                {t("clock.since", { time: format.time(p.since) })}
                            </span>
                        ) : null}
                    </span>
                </div>
            </div>
            {p.forgot ? (
                <p className="w-full max-w-md text-sm text-amber-700 dark:text-amber-400">
                    {t("clock.forgotHint")}
                </p>
            ) : null}
            <p className="w-full max-w-md text-sm text-muted-foreground">
                {p.hasPin ? t("clock.pinHint") : t("clock.tapHint")}
            </p>
            {p.hasPin ? (
                <PinPad
                    pin={pin}
                    onPin={setPin}
                    error={error}
                    errorId="clock-pin-error"
                    autoFocus
                    onSubmit={() => kinds[0] && act(kinds[0])}
                />
            ) : error ? (
                <p role="alert" className="w-full max-w-md text-sm text-danger-ink">
                    {error}
                </p>
            ) : null}
            <div className="grid w-full max-w-md grid-cols-1 gap-2 sm:grid-cols-2">
                {kinds.map((kind, i) => {
                    const Icon = KIND_ICON[kind];
                    return (
                        <Button
                            key={kind}
                            type="button"
                            size="lg"
                            variant={i === 0 ? "primary" : "outline"}
                            className={PUNCH}
                            disabled={!ready}
                            aria-disabled={!ready}
                            data-primary-action={i === 0 || undefined}
                            onClick={() => act(kind)}
                        >
                            <Icon aria-hidden /> {t(`clock.kinds.${kind}`)}
                        </Button>
                    );
                })}
            </div>
            <div className="flex w-full max-w-md min-w-0 flex-wrap gap-2">
                {p.hasPin ? (
                    <Button
                        type="button"
                        variant="ghost"
                        className={TOUCH}
                        disabled={!pinReady(pin)}
                        aria-disabled={!pinReady(pin)}
                        onClick={() => setHours(true)}
                    >
                        {t("clock.myHours")}
                    </Button>
                ) : (
                    <p className="text-xs text-muted-foreground">{t("clock.myHoursNeedPin")}</p>
                )}
                {props.nfc ? (
                    linking ? (
                        <Button
                            type="button"
                            variant="outline"
                            className={TOUCH}
                            onClick={() => linking.abort()}
                        >
                            {t("actions.cancel")}
                        </Button>
                    ) : (
                        <Button
                            type="button"
                            variant="ghost"
                            className={TOUCH}
                            disabled={p.hasPin && !pinReady(pin)}
                            onClick={link}
                        >
                            <Nfc aria-hidden /> {t("clock.tag.link")}
                        </Button>
                    )
                ) : null}
            </div>
            {linking ? (
                <p
                    role="status"
                    className="w-full max-w-md rounded-md border border-primary bg-primary/10 p-3 text-center font-medium"
                >
                    {t("clock.tag.scanning")}
                </p>
            ) : null}
        </section>
    );
}

/** A person's own month, read with their PIN. */
function MyHours(props: { person: ClockPerson; pin: string; venueId: string; onBack: () => void }) {
    const t = useHospitalityT();
    const [month, setMonth] = useState(currentMonth);
    const [data, setData] = useState<WorkerMonth | null>(null);
    const [error, setError] = useState<string | null>(null);
    const { person, pin, venueId } = props;
    useEffect(() => {
        let live = true;
        setData(null);
        setError(null);
        unwrap(
            () => readMyClockAction({ venueId, staffId: person.id, pin, month }),
            t("errors.loadFailed")
        )
            .then((answer) => live && setData(answer.month))
            .catch((caught: Error) => live && setError(caught.message));
        return () => {
            live = false;
        };
    }, [venueId, person.id, pin, month, t]);
    return (
        <section className="flex min-w-0 flex-col gap-3 p-4" aria-labelledby="clock-my-hours">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn("shrink-0", TOUCH)}
                    aria-label={t("staff.back")}
                    onClick={props.onBack}
                >
                    <ArrowLeft aria-hidden />
                </Button>
                <h2
                    id="clock-my-hours"
                    className="min-w-0 flex-[1_1_16rem] truncate text-lg font-semibold"
                    title={person.name}
                >
                    {t("clock.hoursOf", { name: person.name })}
                </h2>
                <MonthNav month={month} onMonth={setMonth} />
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger-ink">
                    {error}
                </p>
            ) : null}
            {data ? (
                <>
                    <MonthTotals worker={data} />
                    <WorkerDays worker={data} />
                </>
            ) : error ? null : (
                <TableSkeleton rows={5} columns={4} />
            )}
        </section>
    );
}
