"use client";

/**
 * The venue's rooms as places of their own: how each serves (a dining room
 * or a bar), whether it is open now or only in its season (a summer terrace),
 * and moving rooms to another venue - a new one with its own numbering, or one
 * that exists (every room: the venues merge) - with a review of what goes
 * along and Undo in the list of moves. Each switch saves on its own, shown at
 * once and put back if the server refuses it.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import * as acts from "../actions/venue-moves";
import { useHospitalityFormat } from "./format";
import { HINT, TOUCH, TOUCH_ROW } from "./touch";
import { hostUi } from "@polaris/app-host/client";
import { useHospitalityLive } from "./live-client";
import { PickList } from "./pick-list";
import type { MoveView } from "../lib/venue-moves";
import { Archive, ArchiveRestore, ArrowRightLeft, Undo2 } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { rememberVenue, venueHref } from "./venue-choice";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { RoomSettingsView, RoomsSettingsView } from "../lib/rooms";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import {
    isMonthDay,
    newVenueFields,
    type MovePreviewInput,
    type RoomService
} from "../model/venue-scenarios";
import {
    Badge,
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Skeleton,
    Switch,
    cn,
    useToast
} from "@polaris/ui";

type Loaded = {
    view: RoomsSettingsView;
    moves: MoveView[];
    archived?: Array<{ id: string; name: string; archivedAt: string | null }>;
};

export function RoomsPanel(props: { venueId: string; venueName: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const cacheKey = `rooms-settings:${props.venueId}`;
    const [data, setData] = useState<Loaded | null>(() => readCache<Loaded>(cacheKey));
    const [moving, setMoving] = useState<string[] | null>(null);
    const [undoing, setUndoing] = useState<string | null>(null);
    /** After a merge: the venue it went to, while this one is offered to be archived. */
    const [merged, setMerged] = useState<string | null>(null);
    const [archiving, setArchiving] = useState(false);
    const router = useRouter();
    const pathname = usePathname() ?? "";

    const archive = () => {
        if (!merged || archiving) return;
        setArchiving(true);
        unwrap(() => acts.archiveVenueAction({ venueId: props.venueId }), t("errors.saveFailed"))
            .then(() => {
                toast.show({ title: t("venues.archivedDone", { venue: props.venueName }) });
                const to = merged;
                setMerged(null);
                // This venue is gone from the pickers: the page moves to the one the rooms went to.
                rememberVenue(to);
                router.push(venueHref(pathname, window.location.search, to));
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setArchiving(false));
    };
    const restore = (venue: { id: string; name: string }) => {
        unwrap(() => acts.unarchiveVenueAction({ venueId: venue.id }), t("errors.saveFailed"))
            .then(() => {
                toast.show({ title: t("venues.restored", { venue: venue.name }) });
                load();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );
    };

    const load = useCallback(() => {
        unwrap(
            () => acts.readRoomsSettingsAction({ venueId: props.venueId }),
            t("errors.loadFailed")
        )
            .then((answer) => {
                const next = { view: answer.view, moves: answer.moves, archived: answer.archived };
                setData(next);
                writeCache(cacheKey, next);
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [props.venueId, cacheKey, t, toast]);
    useEffect(load, [load]);
    useHospitalityLive(props.venueId, load);

    const save = (
        room: RoomSettingsView,
        patch: Partial<Pick<RoomSettingsView, "service" | "closed" | "seasonFrom" | "seasonTo">>
    ) => {
        if (!data) return;
        const before = data;
        const next = { ...room, ...patch };
        setData({
            ...data,
            view: { ...data.view, rooms: data.view.rooms.map((r) => (r.id === room.id ? next : r)) }
        });
        // A season half picked waits for its other day before it is sent.
        if ((next.seasonFrom === null) !== (next.seasonTo === null)) return;
        unwrap(
            () =>
                acts.setRoomSettingsAction({
                    venueId: props.venueId,
                    roomId: room.id,
                    service: next.service,
                    closed: next.closed,
                    seasonFrom: next.seasonFrom,
                    seasonTo: next.seasonTo
                }),
            t("errors.saveFailed")
        )
            .then(load)
            .catch((caught: Error) => {
                setData(before);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const undo = (move: MoveView) => {
        setUndoing(move.id);
        unwrap(
            () => acts.undoMoveRoomsAction({ venueId: props.venueId, moveId: move.id }),
            t("errors.saveFailed")
        )
            .then(() => {
                toast.show({ title: t("moves.undone") });
                load();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setUndoing(null));
    };

    return (
        <>
            <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
                <legend className="mb-1 text-sm font-semibold">{t("roomsPage.title")}</legend>
                <p className={HINT}>{t("roomsPage.hint")}</p>
                {data === null ? (
                    <Skeleton className="h-32" />
                ) : data.view.rooms.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("roomsPage.empty")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border">
                        {data.view.rooms.map((room) => (
                            <RoomRow
                                key={room.id}
                                room={room}
                                onChange={(patch) => save(room, patch)}
                                onMove={() => setMoving([room.id])}
                            />
                        ))}
                    </ul>
                )}
            </fieldset>
            {data && data.moves.length > 0 ? (
                <fieldset className="flex min-w-0 flex-col gap-2 border-t border-border pt-4">
                    <legend className="mb-1 text-sm font-semibold">{t("moves.history")}</legend>
                    <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border">
                        {data.moves.map((m) => {
                            const line = t("moves.line", {
                                rooms: m.rooms.join(", "),
                                from: m.fromName,
                                to: m.toName
                            });
                            return (
                                <li
                                    key={m.id}
                                    className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
                                >
                                    <div className="flex min-w-0 flex-1 basis-56 flex-col">
                                        <span
                                            className="min-w-0 truncate text-sm font-medium"
                                            title={line}
                                        >
                                            {line}
                                        </span>
                                        <span className={HINT}>
                                            {t("moves.by", {
                                                when: format.dateTime(m.at),
                                                name: m.byName
                                            })}
                                        </span>
                                    </div>
                                    {m.undoneAt ? (
                                        <Badge variant="neutral">{t("moves.undoneTag")}</Badge>
                                    ) : m.undoable ? (
                                        <Button
                                            variant="outline"
                                            className={TOUCH}
                                            disabled={undoing !== null}
                                            aria-busy={undoing === m.id}
                                            onClick={() => undo(m)}
                                        >
                                            <Undo2 aria-hidden />
                                            {t("moves.undo")}
                                        </Button>
                                    ) : null}
                                </li>
                            );
                        })}
                    </ul>
                </fieldset>
            ) : null}
            {moving && data ? (
                <MoveDialog
                    venueId={props.venueId}
                    venueName={props.venueName}
                    view={data.view}
                    initial={moving}
                    onClose={() => setMoving(null)}
                    onMoved={(venue, toVenueId, merge) => {
                        setMoving(null);
                        toast.show({ title: t("moves.moved", { venue }) });
                        // Every room left: offer to archive this venue, now empty.
                        if (merge) setMerged(toVenueId);
                        load();
                    }}
                />
            ) : null}
            {data?.archived && data.archived.length > 0 ? (
                <fieldset className="flex min-w-0 flex-col gap-2 border-t border-border pt-4">
                    <legend className="mb-1 text-sm font-semibold">
                        {t("venues.archivedTitle")}
                    </legend>
                    <p className={HINT}>{t("venues.archivedHint")}</p>
                    <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border">
                        {data.archived.map((v) => (
                            <li key={v.id} className="flex min-w-0 items-center gap-3 px-3 py-2">
                                <span className="min-w-0 flex-1 truncate text-sm" title={v.name}>
                                    {v.name}
                                </span>
                                {v.archivedAt ? (
                                    <span className={cn(HINT, "shrink-0")}>
                                        {format.dateTime(v.archivedAt)}
                                    </span>
                                ) : null}
                                <Button
                                    variant="outline"
                                    className={TOUCH}
                                    onClick={() => restore(v)}
                                >
                                    <ArchiveRestore aria-hidden />
                                    {t("venues.restore")}
                                </Button>
                            </li>
                        ))}
                    </ul>
                </fieldset>
            ) : null}
            {merged ? (
                <Dialog open onOpenChange={(open) => !open && setMerged(null)}>
                    <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle className="truncate">
                                {t("venues.archiveOfferTitle", { venue: props.venueName })}
                            </DialogTitle>
                        </DialogHeader>
                        <div className="flex min-w-0 flex-col gap-4">
                            <p className="text-sm">
                                {t("venues.archiveOffer", { venue: props.venueName })}
                            </p>
                            <div className="flex justify-end gap-2">
                                <Button variant="outline" onClick={() => setMerged(null)}>
                                    {t("venues.keep")}
                                </Button>
                                <Button
                                    disabled={archiving}
                                    aria-busy={archiving}
                                    onClick={archive}
                                >
                                    <Archive aria-hidden />
                                    {t("venues.archive")}
                                </Button>
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>
            ) : null}
        </>
    );
}

function RoomRow(props: {
    room: RoomSettingsView;
    onChange: (patch: Partial<RoomSettingsView>) => void;
    onMove: () => void;
}) {
    const t = useHospitalityT();
    const r = props.room;
    const seasonal = r.seasonFrom !== null || r.seasonTo !== null;
    const state = r.closed
        ? t("roomsPage.closedNow")
        : r.openNow
          ? t("roomsPage.openNow")
          : t("roomsPage.outOfSeason");
    return (
        <li className="flex min-w-0 flex-col gap-3 px-3 py-3">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="min-w-0 truncate font-medium" title={r.name}>
                    {r.name}
                </span>
                <span className="shrink-0 text-sm text-muted-foreground">
                    {t("roomsPage.tables", { count: r.tables })}
                </span>
                {r.areaName ? (
                    <span
                        className="min-w-0 truncate text-sm text-muted-foreground"
                        title={r.areaName}
                    >
                        {t("roomsPage.area", { area: r.areaName })}
                    </span>
                ) : null}
                <Badge
                    variant={r.openNow && !r.closed ? "success" : "neutral"}
                    className="shrink-0"
                >
                    {state}
                </Badge>
                <Button variant="outline" className={cn(TOUCH, "ms-auto")} onClick={props.onMove}>
                    <ArrowRightLeft aria-hidden />
                    {t("roomsPage.move")}
                </Button>
            </div>
            <div className="flex min-w-0 flex-wrap items-start gap-3">
                <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
                    <span>{t("roomsPage.service")}</span>
                    <Select
                        value={r.service || "venue"}
                        onValueChange={(v) =>
                            props.onChange({ service: (v === "venue" ? "" : v) as RoomService })
                        }
                        options={(["venue", "table", "counter"] as const).map((s) => ({
                            value: s,
                            label: t(`roomsPage.services.${s}`)
                        }))}
                    />
                    {r.service ? (
                        <span className={HINT}>{t(`roomsPage.serviceHints.${r.service}`)}</span>
                    ) : null}
                </label>
                <label
                    className={cn(
                        "flex min-w-0 flex-1 basis-48 items-center justify-between gap-3 text-sm",
                        TOUCH_ROW
                    )}
                >
                    <span className="min-w-0">
                        <span className="block">{t("roomsPage.open")}</span>
                        <span className={cn(HINT, "block")}>{t("roomsPage.closedHint")}</span>
                    </span>
                    <Switch
                        checked={!r.closed}
                        onChange={(on: boolean) => props.onChange({ closed: !on })}
                        aria-label={t("roomsPage.open")}
                    />
                </label>
            </div>
            <div className="flex min-w-0 flex-col gap-2">
                <label
                    className={cn(
                        "flex min-w-0 items-center justify-between gap-3 text-sm",
                        TOUCH_ROW
                    )}
                >
                    <span>{t("roomsPage.season")}</span>
                    <Switch
                        checked={seasonal}
                        onChange={(on: boolean) =>
                            props.onChange(
                                on
                                    ? { seasonFrom: "06-01", seasonTo: "09-30" }
                                    : { seasonFrom: null, seasonTo: null }
                            )
                        }
                        aria-label={t("roomsPage.season")}
                    />
                </label>
                {seasonal ? (
                    <div className="flex min-w-0 flex-wrap gap-3">
                        <MonthDayField
                            label={t("roomsPage.from")}
                            value={r.seasonFrom}
                            onChange={(v) => props.onChange({ seasonFrom: v })}
                        />
                        <MonthDayField
                            label={t("roomsPage.to")}
                            value={r.seasonTo}
                            onChange={(v) => props.onChange({ seasonTo: v })}
                        />
                    </div>
                ) : null}
            </div>
        </li>
    );
}

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const pad = (n: number) => String(n).padStart(2, "0");

/** A day of every year: a month and a day, picked (no typing, no calendar of one year). */
function MonthDayField(props: {
    label: string;
    value: string | null;
    onChange: (value: string) => void;
}) {
    const locale = hostUi.i18nProvider.useLocale();
    const months = useMemo(() => {
        const name = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
        return DAYS.map((_, i) => ({
            value: pad(i + 1),
            label: name.format(Date.UTC(2024, i, 1))
        }));
    }, [locale]);
    const [month = "06", day = "01"] =
        props.value && isMonthDay(props.value) ? props.value.split("-") : [];
    const lastDay = (m: string) => DAYS[Number(m) - 1] ?? 31;
    const max = lastDay(month);
    const pick = (m: string, d: string) =>
        props.onChange(`${m}-${pad(Math.min(Number(d), lastDay(m)))}`);
    return (
        <fieldset className="flex min-w-0 flex-1 basis-56 flex-col gap-1 text-sm">
            <legend>{props.label}</legend>
            <div className="flex min-w-0 gap-2">
                <div className="min-w-0 flex-1">
                    <Select
                        value={month}
                        onValueChange={(m) => pick(m, day)}
                        options={months}
                        aria-label={props.label}
                    />
                </div>
                <div className="w-24 shrink-0">
                    <Select
                        value={day}
                        onValueChange={(d) => pick(month, d)}
                        options={Array.from({ length: max }, (_, i) => ({
                            value: pad(i + 1),
                            label: String(i + 1)
                        }))}
                        aria-label={props.label}
                    />
                </div>
            </div>
        </fieldset>
    );
}

type Draft = {
    name: string;
    businessName: string;
    taxId: string;
    address: string;
    ticketPrefix: string;
    invoicePrefix: string;
    copyPrices: boolean;
};

/**
 * The move, in two steps: which rooms and where to (a new venue's name and
 * numbering, or a venue that exists), then the review the server reads now -
 * what goes along, who goes, what stops it - and Move. Nothing changes before Move.
 */
function MoveDialog(props: {
    venueId: string;
    venueName: string;
    view: RoomsSettingsView;
    initial: string[];
    onClose: () => void;
    onMoved: (venue: string, toVenueId: string, merge: boolean) => void;
}) {
    const t = useHospitalityT();
    const [id] = useState(() => randomUuid());
    const [roomIds, setRoomIds] = useState<string[]>(props.initial);
    const [target, setTarget] = useState<string>("new");
    const [draft, setDraft] = useState<Draft>(() => ({
        name: "",
        businessName: "",
        taxId: "",
        address: "",
        ticketPrefix: "",
        invoicePrefix: "",
        copyPrices: true
    }));
    const [step, setStep] = useState<"where" | "review">("where");
    const [preview, setPreview] = useState<Awaited<
        ReturnType<typeof acts.previewMoveRoomsAction>
    > | null>(null);
    const [staffIds, setStaffIds] = useState<string[] | null>(null);
    const [deviceIds, setDeviceIds] = useState<string[] | null>(null);
    const [busy, setBusy] = useState(false);
    const venueFields = newVenueFields.safeParse(draft);
    const ready = roomIds.length > 0 && (target !== "new" || venueFields.success);
    const input = (): MovePreviewInput | null => {
        if (!ready) return null;
        const where =
            target === "new"
                ? venueFields.success
                    ? { kind: "new" as const, venue: venueFields.data }
                    : null
                : { kind: "existing" as const, venueId: target };
        return where
            ? { venueId: props.venueId, roomIds, target: where, staffIds, deviceIds }
            : null;
    };

    const review = (staff = staffIds, devices = deviceIds) => {
        const body = input();
        if (!body) return;
        setBusy(true);
        acts.previewMoveRoomsAction({ ...body, staffIds: staff, deviceIds: devices })
            .then((answer) => {
                setPreview(answer);
                if (answer.ok) {
                    setStep("review");
                    setStaffIds(answer.preview.plan.staff.map((p) => p.id));
                    setDeviceIds(answer.preview.plan.devices.map((d) => d.id));
                }
            })
            .catch(() => setPreview({ ok: false, error: t("errors.saveFailed") }))
            .finally(() => setBusy(false));
    };
    const toggle = (list: string[] | null, value: string, on: boolean) =>
        on ? [...(list ?? []), value] : (list ?? []).filter((x) => x !== value);

    const move = () => {
        const body = input();
        if (!body || busy) return;
        setBusy(true);
        unwrap(() => acts.moveRoomsAction({ ...body, id }), t("errors.saveFailed"))
            .then((answer) =>
                props.onMoved(
                    target === "new"
                        ? draft.name.trim()
                        : (props.view.venues.find((v) => v.id === target)?.name ?? ""),
                    answer.venueId,
                    p?.plan.merge === true
                )
            )
            .catch((caught: Error) => setPreview({ ok: false, error: caught.message }))
            .finally(() => setBusy(false));
    };

    const p = preview?.ok ? preview.preview : null;
    const blockers = p?.plan.blockers ?? [];
    const blockText = (b: (typeof blockers)[number]) =>
        b.kind === "liveCheck"
            ? t("moves.blockLiveCheck", { room: b.room, table: b.table })
            : b.kind === "openTill"
              ? t("moves.blockOpenTill", { area: b.area })
              : t("moves.blockOnClock", { name: b.name });
    const field = (
        key: keyof Omit<Draft, "copyPrices">,
        label: string,
        upper = false,
        max = 120
    ) => (
        <label className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
            <span>{label}</span>
            <Input
                value={draft[key]}
                maxLength={max}
                autoComplete="off"
                onChange={(e) =>
                    setDraft((d) => ({
                        ...d,
                        [key]: upper ? e.target.value.toUpperCase() : e.target.value
                    }))
                }
            />
        </label>
    );

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("moves.title")}</DialogTitle>
                </DialogHeader>
                {step === "where" ? (
                    <div className="flex min-w-0 flex-col gap-4">
                        <fieldset className="flex min-w-0 flex-col gap-1">
                            <legend className="mb-1 text-sm font-medium">
                                {t("moves.rooms")} *
                            </legend>
                            {props.view.rooms.map((r) => (
                                <label
                                    key={r.id}
                                    className={cn(
                                        "flex min-w-0 items-center gap-3 text-sm",
                                        TOUCH_ROW
                                    )}
                                >
                                    <Checkbox
                                        checked={roomIds.includes(r.id)}
                                        onChange={(e) =>
                                            setRoomIds((ids) => toggle(ids, r.id, e.target.checked))
                                        }
                                    />
                                    <span className="min-w-0 truncate" title={r.name}>
                                        {r.name}
                                    </span>
                                    <span className="shrink-0 text-muted-foreground">
                                        {t("roomsPage.tables", { count: r.tables })}
                                    </span>
                                </label>
                            ))}
                        </fieldset>
                        <label className="flex min-w-0 flex-col gap-1 text-sm">
                            <span>{t("moves.where")} *</span>
                            <Select
                                value={target}
                                onValueChange={setTarget}
                                options={[
                                    { value: "new", label: t("moves.newVenue") },
                                    ...props.view.venues.map((v) => ({
                                        value: v.id,
                                        label: v.name
                                    }))
                                ]}
                            />
                        </label>
                        {target === "new" ? (
                            <div className="flex min-w-0 flex-col gap-3">
                                <p className={HINT}>{t("moves.newVenueHint")}</p>
                                <div className="flex min-w-0 flex-wrap gap-3">
                                    {field("name", `${t("moves.name")} *`, false, 80)}
                                    {field("businessName", t("moves.businessName"))}
                                </div>
                                <div className="flex min-w-0 flex-wrap gap-3">
                                    {field("taxId", t("moves.taxId"), true, 20)}
                                    {field("address", t("moves.address"), false, 200)}
                                </div>
                                <div className="flex min-w-0 flex-wrap gap-3">
                                    {field("ticketPrefix", `${t("moves.ticketPrefix")} *`, true, 4)}
                                    {field(
                                        "invoicePrefix",
                                        `${t("moves.invoicePrefix")} *`,
                                        true,
                                        3
                                    )}
                                </div>
                                <p className={HINT}>{t("moves.seriesHint")}</p>
                                <label
                                    className={cn(
                                        "flex min-w-0 items-center justify-between gap-3 text-sm",
                                        TOUCH_ROW
                                    )}
                                >
                                    <span>{t("moves.copyPrices")}</span>
                                    <Switch
                                        checked={draft.copyPrices}
                                        onChange={(on: boolean) =>
                                            setDraft((d) => ({ ...d, copyPrices: on }))
                                        }
                                        aria-label={t("moves.copyPrices")}
                                    />
                                </label>
                            </div>
                        ) : null}
                        {preview && !preview.ok ? (
                            <p role="alert" className="text-sm text-danger">
                                {preview.error}
                            </p>
                        ) : null}
                        <div className="flex justify-end gap-2">
                            <Button variant="outline" onClick={props.onClose}>
                                {t("actions.cancel")}
                            </Button>
                            <Button
                                disabled={!ready || busy}
                                aria-disabled={!ready || busy}
                                onClick={() => review()}
                            >
                                {t("moves.review")}
                            </Button>
                        </div>
                    </div>
                ) : p ? (
                    <div className="flex min-w-0 flex-col gap-4">
                        <section className="flex min-w-0 flex-col gap-1 text-sm">
                            <h3 className="font-medium">{t("moves.whatMoves")}</h3>
                            <ul className="flex min-w-0 list-disc flex-col gap-0.5 ps-5">
                                {p.rooms.map((r) => (
                                    <li key={r.id} className="min-w-0 break-words">
                                        {r.name} - {t("moves.tables", { count: r.tables })}
                                    </li>
                                ))}
                                {p.areas.map((a) => (
                                    <li key={a.id} className="min-w-0 break-words">
                                        {t("moves.areaMoves", { name: a.name })}
                                    </li>
                                ))}
                                {p.stations.map((s) => (
                                    <li key={s.id} className="min-w-0 break-words">
                                        {t("moves.stationMoves", { name: s.name })}
                                    </li>
                                ))}
                                {p.plan.stationsStaying.map((s) => (
                                    <li
                                        key={s.id}
                                        className="min-w-0 break-words text-muted-foreground"
                                    >
                                        {t(
                                            s.reason === "shared"
                                                ? "moves.stationShared"
                                                : "moves.stationKeyTaken",
                                            { name: s.name }
                                        )}
                                    </li>
                                ))}
                                {p.bookings > 0 ? (
                                    <li>{t("moves.bookings", { count: p.bookings })}</li>
                                ) : null}
                                {p.priceChanges > 0 ? (
                                    <li>{t("moves.priceChanges", { count: p.priceChanges })}</li>
                                ) : null}
                            </ul>
                            {p.plan.merge ? (
                                <p className="font-medium">{t("moves.merge")}</p>
                            ) : null}
                            <p className={HINT}>
                                {t("moves.historyStays", { venue: props.venueName })}
                            </p>
                        </section>
                        <PickList
                            title={t("moves.staff")}
                            noneText={t("moves.noneToPick")}
                            items={p.staff}
                            chosen={staffIds ?? []}
                            onChange={(next) => {
                                setStaffIds(next);
                                review(next, deviceIds);
                            }}
                        />
                        <PickList
                            title={t("moves.devices")}
                            noneText={t("moves.noneToPick")}
                            items={p.devices}
                            chosen={deviceIds ?? []}
                            onChange={(next) => {
                                setDeviceIds(next);
                                review(staffIds, next);
                            }}
                        />
                        {p.seriesClash ? (
                            <p role="alert" className="text-sm text-danger">
                                {t("moves.seriesTaken", { prefix: p.seriesClash })}
                            </p>
                        ) : null}
                        {blockers.length > 0 ? (
                            <div
                                role="alert"
                                className="flex min-w-0 flex-col gap-1 rounded-md border border-danger/40 p-3 text-sm"
                            >
                                <span className="font-medium">{t("moves.blocked")}</span>
                                {blockers.map((b, i) => (
                                    <span key={i} className="min-w-0 break-words">
                                        {blockText(b)}
                                    </span>
                                ))}
                            </div>
                        ) : null}
                        {preview && !preview.ok ? (
                            <p role="alert" className="text-sm text-danger">
                                {preview.error}
                            </p>
                        ) : null}
                        <div className="flex justify-end gap-2">
                            <Button
                                variant="outline"
                                onClick={() => {
                                    setStep("where");
                                    setStaffIds(null);
                                    setDeviceIds(null);
                                }}
                            >
                                {t("moves.back")}
                            </Button>
                            <Button
                                disabled={busy || blockers.length > 0 || p.seriesClash !== null}
                                aria-disabled={
                                    busy || blockers.length > 0 || p.seriesClash !== null
                                }
                                onClick={move}
                            >
                                {t("moves.confirm")}
                            </Button>
                        </div>
                    </div>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
