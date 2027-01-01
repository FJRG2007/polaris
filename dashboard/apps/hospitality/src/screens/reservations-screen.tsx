"use client";

/**
 * The host stand: the waitlist with each party's clock against the wait they
 * were quoted, today's bookings by time, and what is coming up. A party is
 * seated from here (the free tables that fit come first), and a cancel or a
 * no-show is undone from the toast instead of asked about first. Every change
 * shows at once and is put back if the server refuses it.
 */

import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { ListSkeleton } from "./skeleton-shapes";
import { LoadFailed } from "./states";
import * as rules from "../model/reservations";
import { useHospitalityFormat } from "./format";
import * as stand from "../actions/reservations";
import { useHospitalityLive } from "./live-client";
import { localDay } from "../model/report-ranges";
import { wallTime, zonedInstant } from "../model/clock";
import type { ReservationsAnswer } from "../actions/reservations";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Hourglass, Phone, Plus, UserX, Users, X } from "lucide-react";
import {
    Badge,
    Button,
    DateInput,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    cn,
    settingType,
    useToast
} from "@polaris/ui";

type View = rules.ReservationView;

/** "2029-01-13T20:30" (what the date field holds) on the venue's clock from an instant, and back. */
function localOf(iso: string | null, zone: string): string {
    if (!iso) return "";
    const at = Date.parse(iso);
    return `${localDay(at, zone)}T${wallTime(at, zone)}`;
}
function isoOf(local: string, zone: string): string | null {
    const [day = "", time = ""] = local.split("T");
    const at = zonedInstant(day, time.slice(0, 5), zone);
    return at === null ? null : new Date(at).toISOString();
}

function sameDay(iso: string, now: number, zone: string): boolean {
    return localDay(Date.parse(iso), zone) === localDay(now, zone);
}

export function ReservationsScreen() {
    const t = useHospitalityT();
    const toast = useToast();
    const [data, setData] = useState<ReservationsAnswer | null>(() =>
        readCache<ReservationsAnswer>("reservations")
    );
    const [failed, setFailed] = useState<string | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [editing, setEditing] = useState<{
        kind: rules.ReservationKind;
        party: View | null;
    } | null>(null);
    const [seating, setSeating] = useState<View | null>(null);
    const shown = useRef(data);
    shown.current = data;
    // Until the venue's zone arrives (a copy cached before), the device's.
    const zone = data?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const format = useHospitalityFormat(data?.zone);

    const load = useCallback(() => {
        unwrap(
            () => stand.readReservationsAction({ venueId: chosenVenue() }),
            t("errors.loadFailed")
        )
            .then((answer) => {
                setFailed(null);
                setData(answer);
                writeCache("reservations", answer);
            })
            .catch((caught: Error) =>
                shown.current === null
                    ? setFailed(caught.message)
                    : toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [t, toast]);
    useEffect(load, [load]);
    useHospitalityLive(data?.venueId ?? null, load);
    // The waitlist clocks and "late" move on their own.
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(timer);
    }, []);

    const patch = (id: string, change: Partial<View> | null, add?: View) =>
        setData(
            (d) =>
                d && {
                    ...d,
                    list: add
                        ? [...d.list.filter((r) => r.id !== add.id), add]
                        : d.list.map((r) => (r.id === id && change ? { ...r, ...change } : r))
                }
        );

    const tableName = (id: string | null) => {
        const table = id ? data?.tables.find((x) => x.id === id) : null;
        return table ? `${t("floor.table")} ${table.name}` : null;
    };
    // A whole room booked: a private event.
    const roomName = (id: string | null) => {
        const room = id ? data?.rooms?.find((x) => x.id === id) : null;
        return room ? t("reservations.wholeRoom", { room: room.name }) : null;
    };

    const setStatus = (party: View, status: "cancelled" | "noshow") => {
        const before = data;
        patch(party.id, { status });
        unwrap(
            () => stand.setReservationStatusAction({ id: party.id, status }),
            t("errors.saveFailed")
        )
            .then(() =>
                toast.show({
                    key: `reservation:${party.id}`,
                    title: t(
                        status === "noshow"
                            ? "reservations.markedNoshow"
                            : "reservations.markedCancelled",
                        { name: party.name }
                    ),
                    life: 8_000,
                    actions: [
                        {
                            label: t("orders.undo"),
                            run: async () => {
                                const answer = await stand.setReservationStatusAction({
                                    id: party.id,
                                    status: rules.openStatusOf(party.kind)
                                });
                                load();
                                return answer.ok ? null : answer.error;
                            }
                        }
                    ]
                })
            )
            .catch((caught: Error) => {
                setData(before);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const groups = useMemo(() => {
        const list = rules.standOrder(data?.list ?? []);
        const open = (r: View) => rules.isOpenReservation(r.status);
        return {
            waiting: list.filter((r) => r.kind === "waitlist" && open(r)),
            today: list.filter(
                (r) =>
                    r.kind === "booking" &&
                    open(r) &&
                    r.at !== null &&
                    (sameDay(r.at, now, zone) || Date.parse(r.at) < now)
            ),
            later: list.filter(
                (r) =>
                    r.kind === "booking" &&
                    open(r) &&
                    r.at !== null &&
                    !sameDay(r.at, now, zone) &&
                    Date.parse(r.at) > now
            ),
            done: list.filter((r) => !open(r))
        };
    }, [data, now, zone]);

    if (failed && data === null) return <LoadFailed message={failed} onRetry={load} />;
    const row = (r: View) => {
        const clock = r.kind === "waitlist" ? rules.waitClock(r, now) : null;
        const late = rules.isLate(r, now);
        const table = tableName(r.tableId) ?? roomName(r.roomId ?? null);
        const open = rules.isOpenReservation(r.status);
        return (
            <li
                key={r.id}
                className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
            >
                <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate font-semibold" title={r.name}>
                            {r.name}
                        </span>
                        <span className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
                            <Users className="size-4" aria-hidden />
                            {t("reservations.guests", { count: r.partySize })}
                        </span>
                        {r.online ? (
                            <span className="shrink-0 rounded bg-sky-100 px-1.5 text-xs font-semibold text-sky-800 dark:bg-sky-950 dark:text-sky-200">
                                {t("reservations.online")}
                            </span>
                        ) : null}
                        {late ? (
                            <span className="shrink-0 rounded bg-red-100 px-1.5 text-xs font-semibold text-red-800 dark:bg-red-950 dark:text-red-200">
                                {t("reservations.late")}
                            </span>
                        ) : null}
                        {!open ? (
                            <Badge className="shrink-0">
                                {t(`reservations.status.${r.status}`)}
                            </Badge>
                        ) : null}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
                        {r.at ? (
                            <span className="tabular-nums">
                                {sameDay(r.at, now, zone) ? format.time(r.at) : format.dateTime(r.at)}
                            </span>
                        ) : null}
                        {clock ? (
                            <span
                                className={cn(
                                    "tabular-nums",
                                    clock.over && open
                                        ? "font-semibold text-red-700 dark:text-red-400"
                                        : ""
                                )}
                            >
                                {t("reservations.waited", { count: clock.waited })}
                                {clock.left !== null && open
                                    ? ` - ${clock.over ? t("reservations.over", { count: -clock.left }) : t("reservations.left", { count: clock.left })}`
                                    : ""}
                            </span>
                        ) : null}
                        {table ? (
                            <span className="truncate" title={table}>
                                {table}
                            </span>
                        ) : null}
                        {r.phone ? (
                            <a
                                data-hosp-tap
                                className={`flex min-h-8 items-center gap-1 underline-offset-2 hover:underline ${TOUCH_ROW}`}
                                href={`tel:${r.phone}`}
                            >
                                <Phone className="size-3.5" aria-hidden />
                                {r.phone}
                            </a>
                        ) : null}
                    </div>
                    {r.note ? <p className="min-w-0 break-words text-sm">{r.note}</p> : null}
                </div>
                {open ? (
                    <div className="flex min-w-0 max-w-full flex-wrap gap-2">
                        <Button className={TOUCH} onClick={() => setSeating(r)}>
                            {t("reservations.seat")}
                        </Button>
                        <Button
                            className={TOUCH}
                            variant="outline"
                            onClick={() => setEditing({ kind: r.kind, party: r })}
                        >
                            {t("reservations.edit")}
                        </Button>
                        {r.kind === "booking" ? (
                            <Button
                                className={TOUCH}
                                variant="outline"
                                size="icon"
                                aria-label={t("reservations.noshow", { name: r.name })}
                                title={t("reservations.noshow", { name: r.name })}
                                onClick={() => setStatus(r, "noshow")}
                            >
                                <UserX aria-hidden />
                            </Button>
                        ) : null}
                        <Button
                            className={TOUCH}
                            variant="outline"
                            size="icon"
                            aria-label={t("reservations.cancel", { name: r.name })}
                            title={t("reservations.cancel", { name: r.name })}
                            onClick={() => setStatus(r, "cancelled")}
                        >
                            <X aria-hidden />
                        </Button>
                    </div>
                ) : null}
            </li>
        );
    };
    const section = (id: string, title: string, list: View[], empty: string) => (
        <section className="flex min-w-0 flex-col gap-3" aria-labelledby={id}>
            <div className="flex min-w-0 items-baseline justify-between gap-3">
                <h2 id={id} className="min-w-0 truncate text-base font-semibold">
                    {title}
                </h2>
                {data ? (
                    <span className={cn(HINT, "shrink-0 tabular-nums")}>{list.length}</span>
                ) : null}
            </div>
            {data === null ? (
                <ListSkeleton count={3} framed />
            ) : list.length === 0 ? (
                <p
                    className={cn(
                        settingType.body,
                        "rounded-lg border border-dashed border-border px-4 py-6 text-center text-muted-foreground"
                    )}
                >
                    {empty}
                </p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
                    {list.map(row)}
                </ul>
            )}
        </section>
    );

    return (
        <div className="mx-auto flex w-full min-w-0 max-w-5xl flex-col gap-6 p-4 sm:p-6">
            {/* The two ways in stay on screen however long the list is. */}
            <div className="sticky top-0 z-10 -mx-4 -mt-4 flex min-w-0 flex-wrap items-center gap-3 bg-background px-4 py-3 sm:-mx-6 sm:-mt-6 sm:px-6 sm:py-4">
                <h1 className="min-w-0 flex-1 basis-48 truncate text-lg font-semibold">
                    {t("tabs.reservations")}
                </h1>
                <Button
                    className={TOUCH}
                    data-primary-action
                    disabled={!data?.venueId}
                    onClick={() => setEditing({ kind: "waitlist", party: null })}
                >
                    <Hourglass aria-hidden />
                    {t("reservations.addWaiting")}
                </Button>
                <Button
                    className={TOUCH}
                    variant="outline"
                    disabled={!data?.venueId}
                    onClick={() => setEditing({ kind: "booking", party: null })}
                >
                    <CalendarClock aria-hidden />
                    {t("reservations.newBooking")}
                </Button>
            </div>
            {section(
                "stand-waiting",
                t("reservations.waitlist"),
                groups.waiting,
                t("reservations.noneWaiting")
            )}
            {section(
                "stand-today",
                t("reservations.today"),
                groups.today,
                t("reservations.noneToday")
            )}
            {section(
                "stand-later",
                t("reservations.later"),
                groups.later,
                t("reservations.noneLater")
            )}
            {groups.done.length > 0
                ? section("stand-done", t("reservations.done"), groups.done, "")
                : null}
            {editing && data?.venueId ? (
                <PartyDialog
                    venueId={data.venueId}
                    zone={zone}
                    kind={editing.kind}
                    party={editing.party}
                    tables={data.tables}
                    rooms={data.rooms ?? []}
                    ahead={groups.waiting.length}
                    onClose={() => setEditing(null)}
                    onSave={(saved, send) => {
                        const before = data;
                        patch(saved.id, null, saved);
                        void send().catch((caught: Error) => {
                            setData(before);
                            toast.show({ title: t("errors.saveFailed"), body: caught.message });
                        });
                    }}
                />
            ) : null}
            {seating && data ? (
                <SeatDialog
                    party={seating}
                    data={data}
                    now={now}
                    onClose={() => setSeating(null)}
                    onSeat={(tableId) => {
                        const party = seating;
                        const before = data;
                        setSeating(null);
                        patch(party.id, {
                            status: "seated",
                            tableId,
                            seatedAt: new Date().toISOString()
                        });
                        setData((d) => d && { ...d, busy: [...d.busy, tableId] });
                        unwrap(
                            () =>
                                stand.seatReservationAction({
                                    id: party.id,
                                    tableId,
                                    orderId: crypto.randomUUID()
                                }),
                            t("errors.saveFailed")
                        )
                            .then(() =>
                                toast.show({
                                    title: t("reservations.seated", {
                                        name: party.name,
                                        table: tableName(tableId) ?? ""
                                    })
                                })
                            )
                            .catch((caught: Error) => {
                                setData(before);
                                toast.show({ title: t("errors.saveFailed"), body: caught.message });
                            })
                            .finally(load);
                    }}
                />
            ) : null}
        </div>
    );
}

/** Adds a booking or a waiting party, or edits one. Starts empty; the same schema as the server decides when it can be saved. */
function PartyDialog(props: {
    venueId: string;
    zone: string;
    kind: rules.ReservationKind;
    party: View | null;
    tables: ReservationsAnswer["tables"];
    rooms: ReadonlyArray<{ id: string; name: string }>;
    /** Parties already waiting: the suggested quote grows with them. */
    ahead: number;
    onClose: () => void;
    onSave: (optimistic: View, send: () => Promise<unknown>) => void;
}) {
    const t = useHospitalityT();
    const p = props.party;
    const [id] = useState(() => p?.id ?? crypto.randomUUID());
    const [name, setName] = useState(p?.name ?? "");
    const [phone, setPhone] = useState(p?.phone ?? "");
    const [size, setSize] = useState(p ? String(p.partySize) : "");
    const [at, setAt] = useState(localOf(p?.at ?? null, props.zone));
    // One table, a whole room ("room:<id>", a private event) or neither.
    const [tableId, setTableId] = useState(p?.tableId ?? (p?.roomId ? `room:${p.roomId}` : ""));
    const roomId = tableId.startsWith("room:") ? tableId.slice(5) : null;
    const [quote, setQuote] = useState<number | null>(
        p?.quotedMinutes ?? (props.kind === "waitlist" ? rules.suggestedQuote(props.ahead) : null)
    );
    const [note, setNote] = useState(p?.note ?? "");
    const draft = {
        id,
        venueId: props.venueId,
        kind: props.kind,
        name,
        phone,
        partySize: Number(size) || 0,
        note,
        at: props.kind === "booking" ? isoOf(at, props.zone) : null,
        tableId: tableId && !roomId ? tableId : null,
        roomId: props.kind === "booking" ? roomId : null,
        quotedMinutes: props.kind === "waitlist" ? quote : null
    };
    const parsed = rules.reservationInput.safeParse(draft);
    const phoneBad = !rules.PHONE.test(rules.normalizeGuest({ name: "", phone }).phone ?? "");
    const ready = parsed.success && !phoneBad;
    const original = p
        ? JSON.stringify([
              p.name,
              p.phone,
              p.partySize,
              p.note,
              p.at,
              p.tableId,
              p.roomId ?? null,
              p.quotedMinutes
          ])
        : null;
    const unchanged =
        parsed.success &&
        original ===
            JSON.stringify([
                parsed.data.name,
                parsed.data.phone,
                parsed.data.partySize,
                parsed.data.note,
                parsed.data.at,
                parsed.data.tableId,
                parsed.data.roomId,
                parsed.data.quotedMinutes
            ]);

    const save = () => {
        if (!parsed.success || !ready || unchanged) return;
        const value = parsed.data;
        props.onClose();
        props.onSave(
            {
                id,
                kind: value.kind,
                status: p?.status ?? rules.openStatusOf(value.kind),
                name: value.name,
                phone: value.phone,
                partySize: value.partySize,
                note: value.note,
                at: value.at,
                tableId: value.tableId,
                roomId: value.roomId,
                quotedMinutes: value.quotedMinutes,
                createdAt: p?.createdAt ?? new Date().toISOString(),
                seatedAt: null,
                orderId: null
            },
            () => unwrap(() => stand.saveReservationAction(value), t("errors.saveFailed"))
        );
    };

    const title = p
        ? t("reservations.editTitle")
        : props.kind === "booking"
          ? t("reservations.newBooking")
          : t("reservations.addWaiting");
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{title}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(e) => (e.preventDefault(), save())}
                >
                    <div className="flex min-w-0 flex-wrap gap-3">
                        <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
                            <span>{t("reservations.name")} *</span>
                            <Input
                                value={name}
                                maxLength={80}
                                autoComplete="off"
                                onChange={(e) => setName(e.target.value)}
                                aria-required
                            />
                        </label>
                        <label className="flex w-28 flex-col gap-1 text-sm">
                            <span>{t("reservations.party")} *</span>
                            <Input
                                type="number"
                                inputMode="numeric"
                                min={1}
                                max={200}
                                value={size}
                                onChange={(e) =>
                                    setSize(e.target.value.replace(/\D/g, "").slice(0, 3))
                                }
                                aria-required
                            />
                        </label>
                    </div>
                    <label className="flex min-w-0 flex-col gap-1 text-sm">
                        <span>{t("reservations.phone")}</span>
                        <Input
                            type="tel"
                            inputMode="tel"
                            maxLength={24}
                            autoComplete="off"
                            value={phone}
                            onChange={(e) => setPhone(e.target.value)}
                            aria-invalid={phoneBad}
                            aria-describedby={phoneBad ? "party-phone-error" : undefined}
                        />
                        {phoneBad ? (
                            <span id="party-phone-error" className="text-xs text-danger">
                                {t("reservations.phoneInvalid")}
                            </span>
                        ) : null}
                    </label>
                    {props.kind === "booking" ? (
                        <div className="flex min-w-0 flex-wrap gap-3">
                            <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
                                <span>{t("reservations.at")} *</span>
                                <DateInput
                                    mode="datetime"
                                    value={at}
                                    onValueChange={setAt}
                                    required
                                    aria-label={t("reservations.at")}
                                />
                            </label>
                            <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
                                <span>{t("reservations.table")}</span>
                                <Select
                                    value={tableId || "none"}
                                    onValueChange={(v) => setTableId(v === "none" ? "" : v)}
                                    options={[
                                        { value: "none", label: t("reservations.anyTable") },
                                        ...props.tables.map((x) => ({
                                            value: x.id,
                                            label: `${x.name} - ${x.room} (${x.seats})`
                                        })),
                                        ...props.rooms.map((r) => ({
                                            value: `room:${r.id}`,
                                            label: t("reservations.wholeRoom", { room: r.name })
                                        }))
                                    ]}
                                />
                            </label>
                        </div>
                    ) : (
                        <fieldset className="flex min-w-0 flex-col gap-1 text-sm">
                            <legend>{t("reservations.quote")} *</legend>
                            <div className="flex min-w-0 flex-wrap gap-2">
                                {rules.QUOTE_CHOICES.map((m) => (
                                    <Button
                                        key={m}
                                        type="button"
                                        className={TOUCH}
                                        variant={quote === m ? "secondary" : "outline"}
                                        aria-pressed={quote === m}
                                        onClick={() => setQuote(m)}
                                    >
                                        {t("floor.minutes", { count: m })}
                                    </Button>
                                ))}
                            </div>
                        </fieldset>
                    )}
                    <label className="flex min-w-0 flex-col gap-1 text-sm">
                        <span>{t("reservations.note")}</span>
                        <Input
                            value={note}
                            maxLength={300}
                            placeholder={t("reservations.notePlaceholder")}
                            onChange={(e) => setNote(e.target.value)}
                        />
                    </label>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" variant="outline" onClick={props.onClose}>
                            {t("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            disabled={!ready || unchanged}
                            aria-disabled={!ready || unchanged}
                        >
                            <Plus aria-hidden />
                            {t("actions.save")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** Where to seat a party: free tables not held for someone else, those big enough first. */
function SeatDialog(props: {
    party: View;
    data: ReservationsAnswer;
    now: number;
    onClose: () => void;
    onSeat: (tableId: string) => void;
}) {
    const t = useHospitalityT();
    const held = useMemo(
        () => rules.heldTables(props.data.list, props.now),
        [props.data.list, props.now]
    );
    const tables = rules.tablesFor(
        props.data.tables,
        props.party.partySize,
        new Set(props.data.busy),
        held,
        props.party.id
    );
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">
                        {t("reservations.seatTitle", {
                            name: props.party.name,
                            count: props.party.partySize
                        })}
                    </DialogTitle>
                </DialogHeader>
                {tables.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("reservations.noTables")}</p>
                ) : null}
                <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                    {tables.map((x) => (
                        <Button
                            key={x.id}
                            className={`${TOUCH} justify-between`}
                            variant={x.id === props.party.tableId ? "secondary" : "outline"}
                            onClick={() => props.onSeat(x.id)}
                        >
                            <span
                                className="min-w-0 truncate"
                                title={`${x.name} - ${x.room}`}
                            >{`${t("floor.table")} ${x.name}`}</span>
                            <span
                                className={cn(
                                    "shrink-0 tabular-nums",
                                    x.seats < props.party.partySize
                                        ? "text-red-700 dark:text-red-400"
                                        : "text-muted-foreground"
                                )}
                            >
                                {x.seats < props.party.partySize
                                    ? t("reservations.small", { count: x.seats })
                                    : t("floor.seats", { count: x.seats })}
                            </span>
                        </Button>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    );
}
