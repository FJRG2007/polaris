"use client";

/**
 * How the venue serves: the steps it uses (how the stations prepare - on the
 * kitchen screen, printing the ticket only, or no kitchen - the pass, cleaning
 * a table after it pays, firing a course by prep time) and its stations - each kitchen and bar, the rooms it
 * serves, how it prepares if not as the venue does, and the venue's own (a
 * pizza oven). Each change saves on its own, shown at once and put back if the
 * server refuses it.
 */

import { Pencil, Plus, Loader2 } from "lucide-react";
import { FieldsSkeleton, ListSkeleton } from "./skeleton-shapes";
import { unwrap, useHospitalityT } from "./i18n";
import { FormDialog, Field } from "./menu-screen";
import type { StationsView } from "../lib/stations";
import { useCallback, useEffect, useState } from "react";
import { HINT, TOUCH, TOUCH_ROW, TOUCH_TALL } from "./touch";
import { Button, Checkbox, Input, Select, Switch, cn, useToast, useUiStrings } from "@polaris/ui";
import {
    PREP_MODES,
    STATION_KINDS,
    type PrepMode,
    type ServiceSteps,
    type Station,
    type StationKind,
    type StationPrepMode
} from "../model/stations";
import { fireByPrepAt, type StationFire } from "../model/fire-by-prep";
import {
    readStationsAction,
    removeStationAction,
    saveStationAction,
    setPrepModeAction,
    setStepAction
} from "../actions/stations";

/** The steps that are a plain on/off; preparation is a choice of three. */
const STEPS = ["pass", "cleaning", "fire"] as const;
/** The key of each step in the venue's steps. */
const STEP_KEY = { pass: "pass", cleaning: "cleaning", fire: "fireByPrep" } as const;
/** A station's choice as the select holds it: "venue" is the stored empty value. */
const STATION_CHOICES = ["venue", "screen", "print"] as const;

export function ServicePanel({ venueId }: { venueId: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [view, setView] = useState<StationsView | null>(null);
    const [editing, setEditing] = useState<Station | "new" | null>(null);
    const load = useCallback(() => {
        unwrap(() => readStationsAction({ venueId }), t("errors.loadFailed"))
            .then(setView)
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [venueId, t, toast]);
    useEffect(load, [load]);

    const switchStep = (step: (typeof STEPS)[number], on: boolean) => {
        if (!view) return;
        const before = view.steps;
        setView({ ...view, steps: { ...before, [STEP_KEY[step]]: on } });
        unwrap(() => setStepAction({ venueId, step, on }), t("errors.saveFailed"))
            .then((answer) => setView((v) => v && { ...v, steps: answer.steps }))
            .catch((caught: Error) => {
                setView((v) => v && { ...v, steps: before });
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const choosePrep = (mode: PrepMode) => {
        if (!view || view.steps.prepMode === mode) return;
        const before = view.steps;
        setView({ ...view, steps: { ...before, prepMode: mode, prep: mode !== "none" } });
        unwrap(() => setPrepModeAction({ venueId, mode }), t("errors.saveFailed"))
            .then((answer) => setView((v) => v && { ...v, steps: answer.steps }))
            .catch((caught: Error) => {
                setView((v) => v && { ...v, steps: before });
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const name = (s: Station) => s.name || (s.kind === "other" ? s.key : t(`stations.${s.kind}`));
    // Said only when a station prepares differently from the venue.
    const ownMode = (s: Station) =>
        view && view.steps.prepMode !== "none" && s.prepMode && s.prepMode !== view.steps.prepMode
            ? ` - ${t(`stations.prepModes.${s.prepMode}`)}`
            : "";
    const roomsOf = (s: Station) =>
        s.roomIds.length === 0
            ? t("stations.allRooms")
            : view?.rooms
                  .filter((r) => s.roomIds.includes(r.id))
                  .map((r) => r.name)
                  .join(", ") || t("stations.allRooms");

    return (
        <>
            <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
                <legend className="mb-1 text-sm font-semibold">{t("steps.title")}</legend>
                <p className={HINT}>{t("steps.hint")}</p>
                {view === null ? (
                    <FieldsSkeleton count={2} />
                ) : (
                    <>
                        <Field label={t("steps.prep.title")}>
                            <Select
                                value={view.steps.prepMode}
                                onValueChange={(value) => choosePrep(value as PrepMode)}
                                options={PREP_MODES.map((mode) => ({
                                    value: mode,
                                    label: t(`steps.prep.modes.${mode}`)
                                }))}
                                aria-label={t("steps.prep.title")}
                            />
                            <span className={HINT}>
                                {t(`steps.prep.hints.${view.steps.prepMode}`)}
                            </span>
                        </Field>
                        {STEPS.map((step) => (
                            <StepSwitch
                                key={step}
                                step={step}
                                steps={view.steps}
                                idle={step === "fire" && !screened(view)}
                                onChange={switchStep}
                            />
                        ))}
                    </>
                )}
            </fieldset>
            <fieldset className="flex min-w-0 flex-col gap-3 border-t border-border pt-4">
                <legend className="mb-1 text-sm font-semibold">{t("stations.title")}</legend>
                <p className={HINT}>{t("stations.hint")}</p>
                {view && !view.steps.prep ? (
                    <p className="text-sm text-muted-foreground">{t("steps.prepOffHint")}</p>
                ) : null}
                {view === null ? <ListSkeleton count={3} /> : null}
                {view?.stations.map((s) => (
                    <div
                        key={s.id}
                        className={cn(
                            "flex min-w-0 items-center gap-3 rounded-md border border-border px-3 py-1.5",
                            TOUCH_ROW
                        )}
                    >
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-sm font-medium" title={name(s)}>
                                {name(s)}
                            </span>
                            <span
                                className="truncate text-xs text-muted-foreground"
                                title={roomsOf(s)}
                            >
                                {t(`stations.kinds.${s.kind}`)} - {roomsOf(s)}
                                {ownMode(s)}
                            </span>
                        </span>
                        <Button
                            className={cn("shrink-0", TOUCH)}
                            variant="ghost"
                            size="icon"
                            aria-label={t("stations.edit", { name: name(s) })}
                            onClick={() => setEditing(s)}
                        >
                            <Pencil aria-hidden />
                        </Button>
                    </div>
                ))}
                {view ? (
                    <Button
                        type="button"
                        className={cn("self-start", TOUCH)}
                        variant="outline"
                        onClick={() => setEditing("new")}
                    >
                        <Plus aria-hidden /> {t("stations.add")}
                    </Button>
                ) : null}
            </fieldset>
            {editing && view ? (
                <StationDialog
                    venueId={venueId}
                    station={editing === "new" ? null : editing}
                    rooms={view.rooms}
                    venueMode={view.steps.prepMode}
                    venueFire={view.steps.fireByPrep}
                    canRemove={view.stations.length > 1}
                    onClose={() => setEditing(null)}
                    onSaved={() => {
                        setEditing(null);
                        load();
                    }}
                />
            ) : null}
        </>
    );
}

/** Whether any station prepares on a screen, the only place a line can be held back by prep time. */
function screened(view: StationsView): boolean {
    return (
        view.steps.prepMode !== "none" &&
        (view.steps.prepMode === "screen" || view.stations.some((s) => s.prepMode === "screen"))
    );
}

function StepSwitch(props: {
    step: (typeof STEPS)[number];
    steps: ServiceSteps;
    idle?: boolean;
    onChange: (step: (typeof STEPS)[number], on: boolean) => void;
}) {
    const t = useHospitalityT();
    const on = props.steps[STEP_KEY[props.step]];
    return (
        <label className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}>
            <span className="min-w-0">
                <span className="block font-medium">{t(`steps.${props.step}.title`)}</span>
                <span className="block text-muted-foreground">
                    {props.idle
                        ? t("steps.fire.noScreen")
                        : t(on ? `steps.${props.step}.on` : `steps.${props.step}.off`)}
                </span>
            </span>
            <Switch
                checked={on}
                disabled={props.idle}
                onChange={(next) => props.onChange(props.step, next)}
                aria-label={t(`steps.${props.step}.title`)}
            />
        </label>
    );
}

function StationDialog(props: {
    venueId: string;
    station: Station | null;
    rooms: ReadonlyArray<{ id: string; name: string }>;
    venueMode: PrepMode;
    venueFire: boolean;
    canRemove: boolean;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const s = props.station;
    const [id] = useState(() => s?.id ?? crypto.randomUUID());
    const [name, setName] = useState(s?.name ?? "");
    const [kind, setKind] = useState<StationKind>(s?.kind ?? "kitchen");
    const [roomIds, setRoomIds] = useState<string[]>(() => [...(s?.roomIds ?? [])]);
    const [prepMode, setPrepMode] = useState<StationPrepMode>(s?.prepMode ?? "");
    const [fire, setFire] = useState<StationFire>(s?.fireByPrep ?? "");
    const [removing, setRemoving] = useState(false);
    const words = useUiStrings();
    // A kitchen or a bar may stay unnamed (it reads "Kitchen"); a station of the venue's own needs one.
    const ready = kind !== "other" || name.trim() !== "";
    const toggleRoom = (roomId: string, on: boolean) =>
        setRoomIds((all) => (on ? [...all, roomId] : all.filter((x) => x !== roomId)));
    const remove = () => {
        if (!s || removing) return;
        setRemoving(true);
        unwrap(
            () => removeStationAction({ venueId: props.venueId, id: s.id }),
            t("errors.saveFailed")
        )
            .then(props.onSaved)
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setRemoving(false));
    };
    return (
        <FormDialog
            title={s ? t("stations.editTitle") : t("stations.newTitle")}
            ready={ready}
            onClose={props.onClose}
            aside={
                s && props.canRemove ? (
                    <Button
                        type="button"
                        className={TOUCH}
                        variant="ghost"
                        disabled={removing}
                        onClick={remove}
                    >
                        {removing && <Loader2 aria-hidden className="size-4 animate-spin" />}
                        {removing ? words.deleting : t("stations.remove")}
                    </Button>
                ) : undefined
            }
            submit={() =>
                unwrap(
                    () =>
                        saveStationAction({
                            venueId: props.venueId,
                            id,
                            name: name.trim(),
                            kind,
                            roomIds,
                            prepMode,
                            fireByPrep: fire
                        }),
                    t("errors.saveFailed")
                ).then(props.onSaved)
            }
        >
            <Field label={kind === "other" ? `${t("stations.name")} *` : t("stations.name")}>
                <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={40}
                    placeholder={
                        kind === "other" ? t("stations.namePlaceholder") : t(`stations.${kind}`)
                    }
                    autoFocus
                />
            </Field>
            <Field label={t("stations.kind")}>
                <Select
                    value={kind}
                    onValueChange={(value) => setKind(value as StationKind)}
                    options={STATION_KINDS.map((k) => ({
                        value: k,
                        label: t(`stations.kinds.${k}`)
                    }))}
                />
                <span className={HINT}>{t(`stations.kindHints.${kind}`)}</span>
            </Field>
            {props.venueMode !== "none" ? (
                <Field label={t("stations.prepMode")}>
                    <Select
                        value={prepMode || "venue"}
                        aria-label={t("stations.prepMode")}
                        onValueChange={(value) =>
                            setPrepMode(value === "venue" ? "" : (value as StationPrepMode))
                        }
                        options={STATION_CHOICES.map((c) => ({
                            value: c,
                            label:
                                c === "venue"
                                    ? t("stations.prepModes.venue", {
                                          mode: t(`steps.prep.modes.${props.venueMode}`)
                                      })
                                    : t(`stations.prepModes.${c}`)
                        }))}
                    />
                    <span className={HINT}>{t("stations.prepModeHint")}</span>
                </Field>
            ) : null}
            {props.venueMode !== "none" && (prepMode || props.venueMode) === "screen" ? (
                <Field label={t("stations.fire")}>
                    <Select
                        value={fire || "venue"}
                        aria-label={t("stations.fire")}
                        onValueChange={(value) =>
                            setFire(value === "venue" ? "" : (value as StationFire))
                        }
                        options={[
                            {
                                value: "venue",
                                label: t(
                                    fireByPrepAt(undefined, props.venueFire)
                                        ? "stations.fireChoices.venueOn"
                                        : "stations.fireChoices.venueOff"
                                )
                            },
                            { value: "on", label: t("stations.fireChoices.on") },
                            { value: "off", label: t("stations.fireChoices.off") }
                        ]}
                    />
                    <span className={HINT}>{t("stations.fireHint")}</span>
                </Field>
            ) : null}
            {props.rooms.length > 1 ? (
                <fieldset className="flex min-w-0 flex-col gap-2">
                    <legend className="mb-1 text-sm font-medium">{t("stations.rooms")}</legend>
                    <p className={HINT}>{t("stations.roomsHint")}</p>
                    {props.rooms.map((room) => (
                        <label
                            key={room.id}
                            className={cn("flex min-w-0 items-center gap-2 text-sm", TOUCH_TALL)}
                        >
                            <Checkbox
                                checked={roomIds.includes(room.id)}
                                onChange={(e) => toggleRoom(room.id, e.target.checked)}
                            />
                            <span className="min-w-0 truncate" title={room.name}>
                                {room.name}
                            </span>
                        </label>
                    ))}
                </fieldset>
            ) : null}
        </FormDialog>
    );
}
