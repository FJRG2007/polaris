"use client";

/**
 * The fields inside the editor's node cards: which device, which of its states,
 * which days, how long. Each is the design system's own control, never a native
 * select, and each takes the complaint for its own value so the error sits under
 * the field it is about.
 */

import { weekdayNames } from "@polaris/core";
import { usePlacesT } from "../use-places-t";
import * as kinds from "../../lib/device-kinds";
import * as reported from "../../lib/reported-states";
import * as auto from "../../lib/automation-kinds";
import * as words from "../../lib/automation-words";
import type { DeviceView } from "../../lib/device-kinds";
import { Field, useIssue } from "@polaris/ui/automation";
import * as actions from "./actions";
import { operable, watchable } from "../../lib/automation-device-filters";
import { DeviceSelect, loadDevices, loadOptions, useDevices } from "./device-select";
import { AsyncSelect, Badge, Button, Input, Select, cn, type SelectOption, DateInput } from "@polaris/ui";
import { Plus, X } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import type { LabelView, RoomView } from "../../lib/room-kinds";

/** Which of the filter's devices a picker offers. */
export type PickerFilter = "watchable" | "sensor" | "operable";

/** Which device. A device that is no longer at this place stays named as gone
 *  rather than the picker going blank, so the reader sees what to replace. */
export function DevicePicker({
    filter,
    value,
    onChange,
    path,
    label,
    disabled,
    empty
}: {
    filter: PickerFilter;
    value: string;
    onChange: (device: DeviceView) => void;
    path: readonly (string | number)[];
    label: string;
    disabled?: boolean;
    /** What to say when there is nothing to choose from. */
    empty: string;
}) {
    const t = usePlacesT();
    const { has } = useDevices();
    return (
        <Field label={label} path={[...path, "deviceId"]} required={!value}>
            {(id, invalid) =>
                !has[filter] && !value ? (
                    <p id={id} className="text-xs text-muted-foreground">
                        {empty}
                    </p>
                ) : (
                    <DeviceSelect
                        id={id}
                        filter={filter}
                        value={value}
                        disabled={disabled}
                        placeholder={t("automations.fields.chooseDevice")}
                        missingLabel={t("automations.missingDevice")}
                        className={invalid ? "border-danger-edge" : undefined}
                        onPick={onChange}
                    />
                )
            }
        </Field>
    );
}

/** The devices a set can add to `first`: the same kind of device, so every one
 *  of them answers what the block asks. */
export function setCandidates(
    devices: readonly DeviceView[],
    first: DeviceView | undefined
): DeviceView[] {
    if (!first) return [];
    const kind = kinds.deviceKind(first.kind);
    return devices.filter((device) => kinds.deviceKind(device.kind) === kind);
}

/** The device "Add device" would add: the first of the kind not yet in the set,
 *  or null when there is none. */
function useNextDevice(
    filter: PickerFilter,
    kind: string | undefined,
    ids: readonly string[]
): DeviceView | null {
    const { placeId } = useDevices();
    const [next, setNext] = useState<DeviceView | null>(null);
    const chosen = ids.filter(Boolean).join(",");
    useEffect(() => {
        setNext(null);
        if (!kind || !placeId) return;
        let live = true;
        loadDevices({
            placeId,
            query: "",
            cursor: null,
            filter,
            kind,
            exclude: chosen ? chosen.split(",") : []
        })
            .then((page) => {
                if (live) setNext(page.items[0] ?? null);
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [placeId, filter, kind, chosen]);
    return next;
}

/**
 * The rest of a block's devices, after its first: one picker each with a button
 * to take it off, a button to add another of the same kind, and - once there
 * are two or more - how the set counts: each, the first or all of them for a
 * trigger, any or all of them for a condition.
 */
export function TargetSetField({
    ids,
    filter,
    first,
    role,
    count,
    onChange,
    path,
    disabled
}: {
    /** Every device of the block, its first included. */
    ids: readonly string[];
    filter: PickerFilter;
    first: DeviceView | undefined;
    /** A step's set has no way to count: every device of it is told. */
    role: "trigger" | "condition" | "step";
    /** How the set counts, as stored; absent is each, or any. */
    count: auto.Behaviour | auto.Quantifier | undefined;
    onChange: (ids: string[], count: auto.Behaviour | auto.Quantifier | undefined) => void;
    path: readonly (string | number)[];
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const { remember } = useDevices();
    const free = useNextDevice(filter, first?.kind, ids);
    if (!first || (!free && ids.length < 2)) return null;
    const rest = ids.slice(1);
    return (
        <>
            {rest.map((id, index) => (
                <Field
                    key={id}
                    label={t("automations.fields.alsoDevice")}
                    path={[...path, "targets", index + 1, "id"]}
                >
                    {(fieldId, invalid) => (
                        <div className="flex min-w-0 items-center gap-1">
                            <DeviceSelect
                                id={fieldId}
                                filter={filter}
                                kind={first.kind}
                                value={id}
                                exclude={ids.filter((entry) => entry !== id)}
                                disabled={disabled}
                                missingLabel={t("automations.missingDevice")}
                                className={cn("min-w-0 flex-1", invalid && "border-danger-edge")}
                                onPick={(next) =>
                                    onChange(
                                        ids.map((entry) => (entry === id ? next.id : entry)),
                                        count
                                    )
                                }
                            />
                            <Button
                                size="sm"
                                variant="ghost"
                                className="size-8 shrink-0 p-0"
                                aria-label={t("automations.fields.removeDevice")}
                                title={t("automations.fields.removeDevice")}
                                disabled={disabled}
                                onClick={() => {
                                    const next = ids.filter((entry) => entry !== id);
                                    onChange(next, next.length > 1 ? count : undefined);
                                }}
                            >
                                <X className="size-4" />
                            </Button>
                        </div>
                    )}
                </Field>
            ))}
            {ids.length > 1 && role !== "step" && (
                <SetCountField
                    role={role}
                    count={count}
                    path={path}
                    disabled={disabled}
                    onChange={(next) => onChange([...ids], next)}
                />
            )}
            {free && ids.length < auto.LIMITS.targets && (
                <div className="flex items-end sm:col-span-2">
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => {
                            remember([free]);
                            onChange([...ids, free.id], count);
                        }}
                    >
                        <Plus className="size-4" />
                        {t("automations.fields.addDevice")}
                    </Button>
                </div>
            )}
        </>
    );
}
/** How a set counts: each, the first or all of its devices for a trigger, any
 *  or all of them for a condition. */
export function SetCountField({
    role,
    count,
    onChange,
    path,
    disabled
}: {
    role: "trigger" | "condition";
    count: auto.Behaviour | auto.Quantifier | undefined;
    onChange: (count: auto.Behaviour | auto.Quantifier) => void;
    path: readonly (string | number)[];
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const counts: SelectOption[] =
        role === "trigger"
            ? (["each", "first", "all"] as const).map((value) => ({
                  value,
                  label: t(`automations.fields.behaviours.${value}`)
              }))
            : (["any", "all"] as const).map((value) => ({
                  value,
                  label: t(`automations.fields.quantifiers.${value}`)
              }));
    return (
        <Field
            label={t(
                role === "trigger"
                    ? "automations.fields.behaviour"
                    : "automations.fields.quantifier"
            )}
            path={[...path, role === "trigger" ? "behaviour" : "quantifier"]}
        >
            {(fieldId) => (
                <Select
                    id={fieldId}
                    value={count ?? (role === "trigger" ? "each" : "any")}
                    disabled={disabled}
                    options={counts}
                    onValueChange={(next) => onChange(next as auto.Behaviour | auto.Quantifier)}
                />
            )}
        </Field>
    );
}

const RoomsContext = createContext<readonly RoomView[]>([]);

/** The place's rooms, for every picker that can name one. */
export const RoomsProvider = RoomsContext.Provider;

export function useRooms(): readonly RoomView[] {
    return useContext(RoomsContext);
}

/** A room's name as a picker shows it: on its floor, where it has one. */
export function roomLabel(room: RoomView, t: ReturnType<typeof usePlacesT>): string {
    return room.floor
        ? t("automations.add.roomOnFloor", { floor: room.floor, room: room.name })
        : room.name;
}

/** The floors the rooms are on, each once, by name. */
export function floorsOf(rooms: readonly RoomView[]): { id: string; name: string }[] {
    const found = new Map<string, string>();
    for (const room of rooms) if (room.floorId && room.floor) found.set(room.floorId, room.floor);
    return [...found.entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** What a block's areas are named from in the editor: the place's labels,
 *  beside the rooms above. Devices come from the devices context. */
export interface TargetPlace {
    readonly labels: readonly LabelView[];
}

const TargetPlaceContext = createContext<TargetPlace>({ labels: [] });

export const TargetPlaceProvider = TargetPlaceContext.Provider;

export function useTargetPlace(): TargetPlace {
    return useContext(TargetPlaceContext);
}

type AreaBlock = {
    readonly kind: string;
    readonly deviceId: string;
    readonly targets?: readonly { readonly kind: string; readonly id: string }[];
    readonly only?: readonly string[];
    readonly exclude?: readonly { readonly kind: string; readonly id: string }[];
    readonly behaviour?: auto.Behaviour;
    readonly quantifier?: auto.Quantifier;
};

/** The picker value of a block's first area: "room:<id>", "floor:<id>",
 *  "label:<id>", "place:all", or empty for the devices it names. */
export function placeValue(block: {
    readonly targets?: readonly { readonly kind: string; readonly id: string }[];
}): string {
    const [first] = auto.placeTargets(block);
    return first ? `${first.kind}:${first.id}` : "";
}

function refOf(value: string): { kind: string; id: string } {
    const at = value.indexOf(":");
    return { kind: value.slice(0, at), id: value.slice(at + 1) };
}

/** Every area a block can name, as picker options. */
function areaOptions(
    rooms: readonly RoomView[],
    labels: readonly LabelView[],
    t: ReturnType<typeof usePlacesT>
): SelectOption[] {
    return [
        { value: `place:${auto.PLACE_TARGET}`, label: t("automations.fields.wholePlace") },
        ...floorsOf(rooms).map((floor) => ({
            value: `floor:${floor.id}`,
            label: t("automations.fields.wholeFloor", { floor: floor.name })
        })),
        ...rooms.map((room) => ({
            value: `room:${room.id}`,
            label: t("automations.fields.wholeRoom", { room: roomLabel(room, t) })
        })),
        ...labels.map((label) => ({
            value: `label:${label.id}`,
            label: t("automations.fields.withLabel", { label: label.name })
        }))
    ];
}

/** A picker shortcut, not a target: the place, kept to its lights. */
const EVERY_LIGHT = "every:light";

/** How many devices a block's areas come to right now, and how many it leaves
 *  out - the same reading the engine makes on each run. */
export function targetCount(
    block: AreaBlock,
    place: { readonly devices: readonly DeviceView[] },
    rooms: readonly RoomView[]
): { count: number; excluded: number } {
    const scope: auto.TargetScope = {
        devices: place.devices,
        rooms: rooms.map((room) => ({ id: room.id, floorId: room.floorId ?? "" }))
    };
    const split = auto.targetBreakdown(block, scope);
    return { count: split.ids.length, excluded: split.excluded.length };
}

/** The count under an area, read by the server as a run reads it. Null until
 *  it answers; the last answer stays while a change is read again. */
function useTargetCount(
    placeId: string,
    block: AreaBlock | null
): { count: number; excluded: number } | null {
    const [found, setFound] = useState<{ count: number; excluded: number } | null>(null);
    const asked = block ? JSON.stringify(block) : "";
    useEffect(() => {
        if (!asked || !placeId) return;
        let live = true;
        actions
            .countAutomationTargetsAction(placeId, JSON.parse(asked))
            .then(({ count, excluded }) => {
                if (live && count !== undefined) setFound({ count, excluded: excluded ?? 0 });
            })
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [placeId, asked]);
    return asked ? found : null;
}

/** A removable chip for one picked area, kind or left-out thing. */
function Chip({
    label,
    onRemove,
    disabled,
    remove
}: {
    label: string;
    onRemove: () => void;
    disabled?: boolean;
    remove: string;
}) {
    return (
        <Badge className="min-w-0 max-w-full shrink py-0 pe-0">
            <span className="min-w-0 truncate" title={label}>
                {label}
            </span>
            <Button
                size="sm"
                variant="ghost"
                className="size-5 shrink-0 p-0"
                aria-label={`${remove}: ${label}`}
                title={`${remove}: ${label}`}
                disabled={disabled}
                onClick={onRemove}
            >
                <X className="size-3.5" />
            </Button>
        </Badge>
    );
}

/**
 * Which devices a block is about: the ones picked, or every device in any mix of
 * rooms, floors, labels and the whole place that answers it - only of the kinds
 * kept, less what is left out, read again each time so a lamp added to the
 * kitchen counts for the kitchen from then on. The count under it is that
 * reading now. Picking an area keeps the device as the one its choices are
 * drawn from, and how the set counts.
 */
export function PlaceTargetField<T extends AreaBlock>({
    block,
    role,
    onChange,
    path,
    disabled
}: {
    block: T;
    /** Absent for a step, which has no way to count. */
    role?: "trigger" | "condition";
    onChange: (block: T) => void;
    path: readonly (string | number)[];
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const rooms = useRooms();
    const place = useTargetPlace();
    const known = useDevices();
    const areas = auto.placeTargets(block);
    const devicesNamed = (block.targets ?? []).filter((ref) => ref.kind === "device");
    const value = placeValue(block);
    const every = areaOptions(rooms, place.labels, t);
    const nameOf = (ref: { kind: string; id: string }): string => {
        const found = every.find((option) => option.value === `${ref.kind}:${ref.id}`);
        if (found) return String(found.label);
        if (ref.kind === "device")
            return (
                known.byId.get(ref.id)?.name ??
                (known.gone.has(ref.id) ? t("automations.missingDevice") : "")
            );
        return t("automations.fields.placeGone");
    };
    // Rooms and labels are searched on the server; the place and floors are
    // listed above them.
    const areaFixed = every
        .filter((option) => !/^(room|label):/.test(option.value))
        .map((option) => ({ value: option.value, label: String(option.label) }));
    const notIn = (taken: readonly { kind: string; id: string }[]) =>
        areaFixed.filter(
            (option) => !taken.some((ref) => `${ref.kind}:${ref.id}` === option.value)
        );
    const options = [
        { value: "", label: t("automations.fields.whereChosen") },
        ...(value ? [] : [{ value: EVERY_LIGHT, label: t("automations.fields.everyLight") }]),
        ...notIn(areas.slice(1))
    ];
    // Rooms first, then labels: the cursor says which it is on.
    const roomOptions = async (
        query: string,
        cursor: string | null,
        taken: readonly { kind: string; id: string }[]
    ) => {
        const list = cursor?.startsWith("l:") ? "label" : "room";
        const from = list === "label" ? cursor!.slice(2) || null : cursor;
        const page = await loadOptions(known.placeId, list, query, from);
        return {
            next:
                list === "label"
                    ? page.next && `l:${page.next}`
                    : (page.next ?? "l:"),
            items: page.items
                .filter((row) => !taken.some((ref) => ref.kind === list && ref.id === row.value))
                .map((row) => ({
                    value: `${list}:${row.value}`,
                    label:
                        list === "label"
                            ? t("automations.fields.withLabel", { label: row.label })
                            : t("automations.fields.wholeRoom", {
                                  room: row.floor
                                      ? t("automations.add.roomOnFloor", {
                                            floor: row.floor,
                                            room: row.label
                                        })
                                      : row.label
                              })
                }))
        };
    };
    const field = role === "trigger" ? "behaviour" : "quantifier";
    const counted = role === "trigger" ? block.behaviour : block.quantifier;
    const write = (
        nextAreas: readonly { kind: string; id: string }[],
        only: readonly string[] | undefined,
        exclude: readonly { kind: string; id: string }[] | undefined
    ) => {
        const {
            targets: _was,
            behaviour: _b,
            quantifier: _q,
            only: _only,
            exclude: _exclude,
            ...rest
        } = block;
        const distinct = nextAreas.filter(
            (ref, index) =>
                nextAreas.findIndex((other) => other.kind === ref.kind && other.id === ref.id) ===
                index
        );
        if (distinct.length === 0) {
            onChange(rest as unknown as T);
            return;
        }
        onChange({
            ...rest,
            targets: [...distinct, ...devicesNamed],
            ...(only && only.length > 0 ? { only } : {}),
            ...(exclude && exclude.length > 0 ? { exclude } : {}),
            ...(counted && role ? { [field]: counted } : {})
        } as unknown as T);
    };
    const pickFirst = (next: string) => {
        if (!next) return write([], undefined, undefined);
        // The whole place kept to lights, in one press.
        if (next === EVERY_LIGHT)
            return write(
                [{ kind: "place", id: auto.PLACE_TARGET }],
                ["light"],
                block.exclude
            );
        write([refOf(next), ...areas.slice(1)], block.only, block.exclude);
    };
    const room = auto.LIMITS.targets - areas.length - devicesNamed.length;
    const only = block.only ?? [];
    const exclude = block.exclude ?? [];
    const kindsLeft = kinds.DEVICE_KINDS.filter((kind) => !only.includes(kind));
    const excludedDevices = exclude.filter((ref) => ref.kind === "device").map((ref) => ref.id);
    const exceptFixed = notIn(exclude).filter((option) => !option.value.startsWith("place:"));
    // Rooms first, then devices, in one list: the cursor says which it is on.
    const loadExcept = async ({ query, cursor }: { query: string; cursor: string | null }) => {
        if (!cursor?.startsWith("d:")) {
            const page = await roomOptions(query, cursor, exclude);
            return {
                items: page.items as { value: string; label: string; device?: DeviceView }[],
                next: page.next || "d:"
            };
        }
        const page = await loadDevices({
            placeId: known.placeId,
            query,
            cursor: cursor.slice(2) || null,
            filter: "any",
            exclude: excludedDevices
        });
        return {
            next: page.next ? `d:${page.next}` : null,
            items: page.items.map((device) => ({
                value: `device:${device.id}`,
                label: device.name,
                device
            }))
        };
    };
    const reading = useTargetCount(known.placeId, value ? block : null);
    return (
        <>
            <Field label={t("automations.fields.where")} path={[...path, "targets", 0, "id"]}>
                {(fieldId, invalid) => (
                    <AsyncSelect<{ value: string; label: string }>
                        id={fieldId}
                        value={value}
                        selectedLabel={
                            value ? nameOf(refOf(value)) : t("automations.fields.whereChosen")
                        }
                        placeholder={t("automations.fields.whereChosen")}
                        disabled={disabled}
                        fixed={options}
                        cacheKey={`places-areas:${known.placeId}:${areas.length}`}
                        load={({ query, cursor }) => roomOptions(query, cursor, areas.slice(1))}
                        itemValue={(item) => item.value}
                        itemLabel={(item) => item.label}
                        className={invalid ? "border-danger-edge" : undefined}
                        onValueChange={pickFirst}
                    />
                )}
            </Field>
            {value && role && (
                <SetCountField
                    role={role}
                    count={counted}
                    path={path}
                    disabled={disabled}
                    onChange={(next) => onChange({ ...block, [field]: next } as T)}
                />
            )}
            {value && (
                <div className="grid grid-cols-1 min-w-0 gap-3 sm:col-span-2 sm:grid-cols-2">
                    <Field label={t("automations.fields.alsoArea")} path={[...path, "targets"]}>
                        {(fieldId) => (
                            <div className="grid min-w-0 gap-1.5">
                                {areas.length > 1 && (
                                    <div className="flex min-w-0 flex-wrap gap-1">
                                        {areas.slice(1).map((ref) => (
                                            <Chip
                                                key={`${ref.kind}:${ref.id}`}
                                                label={nameOf(ref)}
                                                remove={t("automations.fields.removeArea")}
                                                disabled={disabled}
                                                onRemove={() =>
                                                    write(
                                                        areas.filter((each) => each !== ref),
                                                        block.only,
                                                        block.exclude
                                                    )
                                                }
                                            />
                                        ))}
                                    </div>
                                )}
                                <AsyncSelect<{ value: string; label: string }>
                                    id={fieldId}
                                    value=""
                                    disabled={disabled || room < 1}
                                    placeholder={t("automations.fields.addArea")}
                                    fixed={notIn(areas)}
                                    cacheKey={`places-areas-more:${known.placeId}:${areas.length}`}
                                    load={({ query, cursor }) => roomOptions(query, cursor, areas)}
                                    itemValue={(item) => item.value}
                                    itemLabel={(item) => item.label}
                                    onValueChange={(next) =>
                                        next &&
                                        write([...areas, refOf(next)], block.only, block.exclude)
                                    }
                                />
                            </div>
                        )}
                    </Field>
                    <Field label={t("automations.fields.onlyKinds")} path={[...path, "only"]}>
                        {(fieldId) => (
                            <div className="grid min-w-0 gap-1.5">
                                {only.length > 0 && (
                                    <div className="flex min-w-0 flex-wrap gap-1">
                                        {only.map((kind) => (
                                            <Chip
                                                key={kind}
                                                label={t(
                                                    `devices.kinds.${kind as kinds.DeviceKind}`
                                                )}
                                                remove={t("automations.fields.removeKind")}
                                                disabled={disabled}
                                                onRemove={() =>
                                                    write(
                                                        areas,
                                                        only.filter((each) => each !== kind),
                                                        block.exclude
                                                    )
                                                }
                                            />
                                        ))}
                                    </div>
                                )}
                                <Select
                                    id={fieldId}
                                    value=""
                                    disabled={disabled || kindsLeft.length === 0}
                                    placeholder={
                                        only.length > 0
                                            ? t("automations.fields.addKind")
                                            : t("automations.fields.anyKind")
                                    }
                                    options={kindsLeft.map((kind) => ({
                                        value: kind,
                                        label: t(`devices.kinds.${kind}`)
                                    }))}
                                    onValueChange={(next) =>
                                        next && write(areas, [...only, next], block.exclude)
                                    }
                                />
                            </div>
                        )}
                    </Field>
                    <Field label={t("automations.fields.except")} path={[...path, "exclude"]}>
                        {(fieldId, invalid) => (
                            <div className="grid min-w-0 gap-1.5">
                                {exclude.length > 0 && (
                                    <div className="flex min-w-0 flex-wrap gap-1">
                                        {exclude.map((ref) => (
                                            <Chip
                                                key={`${ref.kind}:${ref.id}`}
                                                label={nameOf(ref)}
                                                remove={t("automations.fields.removeExcept")}
                                                disabled={disabled}
                                                onRemove={() =>
                                                    write(
                                                        areas,
                                                        block.only,
                                                        exclude.filter((each) => each !== ref)
                                                    )
                                                }
                                            />
                                        ))}
                                    </div>
                                )}
                                <AsyncSelect<{
                                    value: string;
                                    label: string;
                                    device?: DeviceView;
                                }>
                                    id={fieldId}
                                    value=""
                                    disabled={disabled || exclude.length >= auto.LIMITS.targets}
                                    placeholder={t("automations.fields.addExcept")}
                                    fixed={exceptFixed}
                                    cacheKey={`places-except:${known.placeId}:${exclude
                                        .map((ref) => ref.id)
                                        .join(",")}`}
                                    load={loadExcept}
                                    itemValue={(item) => item.value}
                                    itemLabel={(item) => item.label}
                                    className={invalid ? "border-danger-edge" : undefined}
                                    onValueChange={(next, item) => {
                                        if (!next) return;
                                        if (item?.device) known.remember([item.device]);
                                        write(areas, block.only, [
                                            ...exclude,
                                            refOf(next) as { kind: auto.ExcludeKind; id: string }
                                        ]);
                                    }}
                                />
                            </div>
                        )}
                    </Field>
                    {reading && (
                    <p
                        className={cn(
                            "self-end text-xs",
                            reading.count === 0 ? "text-danger" : "text-muted-foreground"
                        )}
                        aria-live="polite"
                    >
                        {reading.count === 0
                            ? t("automations.fields.targetNone")
                            : only.length === 1
                              ? t(`automations.fields.kindCount.${only[0] as kinds.DeviceKind}`, {
                                    count: reading.count
                                })
                              : t("automations.fields.targetCount", { count: reading.count })}
                        {reading.excluded > 0 &&
                            `, ${t("automations.fields.targetExcluded", { count: reading.excluded })}`}
                    </p>
                    )}
                </div>
            )}
        </>
    );
}

/** Which part of a device - its own state, its door, its reading - when it has
 *  more than one. Nothing is drawn for a device with one. */
export function AttributePicker({
    kind,
    device,
    value,
    onChange,
    path,
    disabled
}: {
    kind: string;
    /** Whether it has a battery, so the battery is offered only where it does. */
    device?: auto.BatteryReport;
    value: auto.AutomationAttribute;
    onChange: (attribute: auto.AutomationAttribute) => void;
    path: readonly (string | number)[];
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const offered = withSaved(auto.attributesFor(kind, device), value);
    if (offered.length < 2) return null;
    return (
        <Field label={t("automations.fields.watch")} path={[...path, "attribute"]}>
            {(id) => (
                <Select
                    id={id}
                    value={value}
                    disabled={disabled}
                    options={offered.map((attribute) => ({
                        value: attribute,
                        label: words.attributeText(attribute, t)
                    }))}
                    onValueChange={(next) => onChange(next as auto.AutomationAttribute)}
                />
            )}
        </Field>
    );
}

/** What a block looks at on a device: one of its attributes, compared as a
 *  word, or one of its figures, compared as a number. */
export type WatchChoice =
    | { readonly attribute: auto.AutomationAttribute }
    | { readonly figure: auto.ReadingMeasure | undefined };

/** A figure travels through the picker as this and the measure, or nothing for
 *  the device's one reading. */
const FIGURE = "figure:";

/**
 * The Watch picker for every block that reads a device: its attributes and its
 * figures in one list, so the temperature is beside the mode rather than behind
 * another kind of block. A figure is compared as a number and an attribute as a
 * word, so the editor turns a block into the other kind when the choice crosses
 * over; this only reports which was picked.
 */
export function WatchPicker({
    device,
    value,
    onChange,
    path,
    disabled
}: {
    device: DeviceView;
    value: WatchChoice;
    onChange: (choice: WatchChoice) => void;
    path: readonly (string | number)[];
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const attributes = withSaved(
        auto.attributesFor(device.kind, device),
        "attribute" in value ? value.attribute : undefined
    );
    const figures = [...auto.figuresFor(device.kind, device.reading?.value)];
    // A block saved on a figure the device no longer offers (a sensor now
    // reading a word) keeps it in the list rather than showing a blank.
    if ("figure" in value && !figures.includes(value.figure)) figures.push(value.figure);
    const options: SelectOption[] = [
        ...attributes.map((attribute) => ({
            value: attribute,
            label: words.attributeText(attribute, t)
        })),
        ...figures.map((measure) => ({
            value: `${FIGURE}${measure ?? ""}`,
            label: words.figureOptionText(device.kind, measure, t)
        }))
    ];
    if (options.length < 2) return null;
    const figure = "figure" in value;
    return (
        <Field
            label={t("automations.fields.watch")}
            path={[...path, figure ? "measure" : "attribute"]}
        >
            {(id, invalid) => (
                <Select
                    id={id}
                    value={figure ? `${FIGURE}${value.figure ?? ""}` : value.attribute}
                    disabled={disabled}
                    className={invalid ? "border-danger-edge" : undefined}
                    options={options}
                    onValueChange={(next) => {
                        if (next.startsWith(FIGURE)) {
                            const name = next.slice(FIGURE.length);
                            const index = figures.findIndex((entry) => (entry ?? "") === name);
                            if (index >= 0) onChange({ figure: figures[index] });
                            return;
                        }
                        const attribute = attributes.find((entry) => entry === next);
                        if (attribute) onChange({ attribute });
                    }}
                />
            )}
        </Field>
    );
}

/** The attributes offered, with one a block was saved on kept in the list - a
 *  battery the device stopped reporting - rather than showing a blank. */
function withSaved(
    offered: readonly auto.AutomationAttribute[],
    saved: auto.AutomationAttribute | undefined
): readonly auto.AutomationAttribute[] {
    return saved && !offered.includes(saved) ? [...offered, saved] : offered;
}

/** What a device's attribute is right now, where the editor can tell: a state,
 *  a door, a mode or a reading's word. Empty where it cannot. */
export function currentValue(device: DeviceView, attribute: auto.AutomationAttribute): string {
    if (attribute === "online") return device.online ? "online" : "offline";
    if (attribute === "battery") return auto.batteryWord(device);
    if (attribute === "state") return device.state;
    if (attribute === "door") return device.doorState;
    if (attribute === "mode") return device.climate?.mode ?? device.air?.mode ?? "";
    if (attribute === "reading") return device.reading?.value ?? "";
    return reported.reportedStates(device)[attribute] ?? "";
}

/** The words to offer for a state the device reports. */
function reportedWords(
    device: DeviceView | undefined,
    attribute: auto.AutomationAttribute
): string[] {
    if (reported.isFlag(attribute)) return [...reported.FLAG_WORDS];
    if (attribute === "status") return [...reported.statusWords(device?.kind ?? "")];
    const property = reported
        .stateProperties(device?.profile)
        .find((entry) => `${reported.PROPERTY_PREFIX}${entry.id}` === attribute);
    return property ? reported.propertyWords(property) : [];
}

/** The words one of an air conditioner's other settings can be. */
function climateWords(
    device: DeviceView | undefined,
    attribute: reported.ClimateAttribute
): string[] {
    if (attribute === "climate:fan") return [...(device?.climate?.fans ?? kinds.CLIMATE_FANS)];
    if (attribute === "climate:swingVertical") return [...kinds.CLIMATE_VERTICAL];
    if (attribute === "climate:swingHorizontal") return [...kinds.CLIMATE_HORIZONTAL];
    return [...reported.FLAG_WORDS];
}

/** What a figure is counted in, for the field beside it. */
export function measureSuffix(
    measure: auto.ReadingMeasure | undefined,
    fallback: string | undefined
): string | undefined {
    if (!measure) return fallback || undefined;
    if (measure === "filter") return "%";
    if (measure === "quality") return undefined;
    return kinds.MEASURE_UNITS[measure] || undefined;
}

/** Radix will not take an empty value, so "any" travels as this and is stored
 *  as the empty string the schema reads as "any". */
const ANY = "__any";

/**
 * A value of one attribute of one device: a state from the ones that kind has,
 * a door word, or a sensor's reading - offered as the words it sends where it is
 * one of the known pairs, and typed where it is a number or a word of its own.
 */
export function ValuePicker({
    device,
    attribute,
    value,
    onChange,
    path,
    field,
    label,
    allowAny,
    except,
    disabled
}: {
    device: DeviceView | undefined;
    attribute: auto.AutomationAttribute;
    value: string;
    onChange: (value: string) => void;
    path: readonly (string | number)[];
    field: string;
    label: string;
    allowAny?: boolean;
    /** A word this field must not offer: the other end of a change, since a
     *  change from a state to the same state never happens. */
    except?: string;
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const kind = device?.kind ?? "";
    const reading = device?.reading?.value ?? "";
    const offered: string[] =
        attribute === "state"
            ? [...auto.watchedStates(kind)]
            : attribute === "door"
              ? [...auto.DOOR_WORDS]
              : attribute === "mode"
                ? kinds.isAirKind(kind)
                    ? [...(device?.air?.modes ?? kinds.AIR_MODES)]
                    : [...(device?.climate?.modes ?? kinds.CLIMATE_MODES)]
                : attribute === "filter"
                  ? [...kinds.FILTER_STATES]
                  : attribute === "online"
                    ? [...auto.AVAILABILITY_WORDS]
                    : attribute === "battery"
                      ? [...auto.BATTERY_WORDS]
                      : attribute === "reading"
                        ? [...auto.readingWordsFor(reading)]
                        : reported.isClimate(attribute)
                          ? climateWords(device, attribute)
                          : reportedWords(device, attribute);
    const open = attribute === "reading" || reported.isProperty(attribute);
    if (value && !offered.includes(value) && open && offered.length > 0)
        offered.push(value);
    if (except) {
        const left = offered.filter((word) => word.toLowerCase() !== except.toLowerCase());
        offered.splice(0, offered.length, ...left);
    }

    if (open && offered.length === 0) {
        return (
            <Field label={label} path={[...path, field]} required={!allowAny}>
                {(id, invalid) => (
                    <Input
                        id={id}
                        value={value}
                        disabled={disabled}
                        maxLength={auto.LIMITS.word}
                        placeholder={
                            allowAny
                                ? t("automations.anyValue")
                                : reading || t("automations.fields.typeValue")
                        }
                        aria-invalid={invalid || undefined}
                        onChange={(event) => onChange(event.target.value)}
                    />
                )}
            </Field>
        );
    }

    const options: SelectOption[] = offered.map((word) => ({
        value: word,
        label:
            attribute === "battery"
                ? words.batteryValueText(word, device, t)
                : words.valueText(attribute, kind, word, t)
    }));
    if (allowAny) options.unshift({ value: ANY, label: t("automations.anyValue") });
    return (
        <Field label={label} path={[...path, field]} required={!allowAny}>
            {(id, invalid) => (
                <Select
                    id={id}
                    value={value || (allowAny ? ANY : "")}
                    disabled={disabled || !device}
                    placeholder={t("automations.fields.chooseValue")}
                    options={options}
                    className={invalid ? "border-danger-edge" : undefined}
                    onValueChange={(next) => onChange(next === ANY ? "" : next)}
                />
            )}
        </Field>
    );
}

/** The days a thing applies on, Monday first, as a row of toggles. */
export function DaysPicker({
    days,
    onChange,
    path,
    disabled
}: {
    days: readonly number[];
    onChange: (days: number[]) => void;
    path: readonly (string | number)[];
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const names = weekdayNames(t.locale, "short");
    const long = weekdayNames(t.locale, "long");
    const order = [1, 2, 3, 4, 5, 6, 0];
    const issue = useIssue([...path, "days"]);
    return (
        <div className="flex min-w-0 flex-col gap-1 sm:col-span-2">
            <span className="text-[0.6875rem] font-medium text-muted-foreground">
                {t("automations.fields.days")}
                <span aria-hidden="true"> *</span>
            </span>
            <div
                className="flex flex-wrap gap-1"
                role="group"
                aria-label={t("automations.fields.days")}
            >
                {order.map((day) => {
                    const on = days.includes(day);
                    return (
                        <button
                            key={day}
                            type="button"
                            aria-pressed={on}
                            aria-label={long[day]}
                            title={long[day]}
                            disabled={disabled}
                            onClick={() =>
                                onChange(
                                    on ? days.filter((entry) => entry !== day) : [...days, day]
                                )
                            }
                            className={cn(
                                "h-7 min-w-9 rounded-md border px-2 text-xs transition-colors duration-fast disabled:opacity-50",
                                on
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-border bg-field text-muted-foreground hover:border-border-strong"
                            )}
                        >
                            {names[day]}
                        </button>
                    );
                })}
            </div>
            {issue && <p className="text-[0.6875rem] text-danger">{issue}</p>}
        </div>
    );
}

/** A typed number never narrows below about five digits: the row it sits in
 *  wraps its unit or suffix onto the next line before it squeezes the value. */
const NUMBER_INPUT = "min-w-[5rem] flex-[1_1_5rem]";

/** A number typed into a field, where an empty field is a missing number rather
 *  than zero. */
export function NumberField({
    label,
    path,
    field,
    value,
    onChange,
    suffix,
    min,
    step,
    disabled
}: {
    label: string;
    path: readonly (string | number)[];
    field: string;
    value: number;
    onChange: (value: number) => void;
    suffix?: string;
    min?: number;
    step?: number | "any";
    disabled?: boolean;
}) {
    return (
        <Field label={label} path={[...path, field]} required={!Number.isFinite(value)}>
            {(id, invalid) => (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    <Input
                        id={id}
                        type="number"
                        inputMode="decimal"
                        className={NUMBER_INPUT}
                        min={min}
                        step={step}
                        disabled={disabled}
                        value={Number.isFinite(value) ? String(value) : ""}
                        aria-invalid={invalid || undefined}
                        onChange={(event) =>
                            onChange(
                                event.target.value === "" ? Number.NaN : Number(event.target.value)
                            )
                        }
                    />
                    {suffix && (
                        <span className="shrink-0 text-xs text-muted-foreground">{suffix}</span>
                    )}
                </div>
            )}
        </Field>
    );
}

/**
 * The value a figure is compared with: a number, or - for air quality - one of
 * its levels, kept as the rank the engine compares.
 */
export function FigureField({
    measure,
    label,
    path,
    field = "value",
    value,
    onChange,
    suffix,
    disabled
}: {
    measure: auto.ReadingMeasure | undefined;
    label: string;
    path: readonly (string | number)[];
    /** The block's own field this figure is, for its error and its label. */
    field?: string;
    value: number;
    onChange: (value: number) => void;
    suffix?: string;
    disabled?: boolean;
}) {
    const t = usePlacesT();
    if (measure !== "quality") {
        return (
            <NumberField
                label={label}
                path={path}
                field={field}
                value={value}
                step="any"
                suffix={suffix}
                disabled={disabled}
                onChange={onChange}
            />
        );
    }
    const level = kinds.airQualityAt(value);
    return (
        <Field label={label} path={[...path, field]} required={!Number.isFinite(value)}>
            {(id, invalid) => (
                <Select
                    id={id}
                    value={level ? String(value) : ""}
                    disabled={disabled}
                    placeholder={t("automations.fields.chooseValue")}
                    className={invalid ? "border-danger-edge" : undefined}
                    options={kinds.AIR_QUALITY_LEVELS.map((entry) => ({
                        value: String(kinds.airQualityRank(entry)),
                        label: kinds.airQualityText(entry, t)
                    }))}
                    onValueChange={(next) => onChange(Number(next))}
                />
            )}
        </Field>
    );
}

export function ClockField({
    label,
    path,
    field,
    value,
    onChange,
    disabled
}: {
    label: string;
    path: readonly (string | number)[];
    field: string;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
}) {
    return (
        <Field label={label} path={[...path, field]} required>
            {(id, invalid) => (
                <DateInput
                    id={id}
                    mode="time"
                    step={60}
                    disabled={disabled}
                    value={value}
                    aria-invalid={invalid || undefined}
                    onChange={(event) => onChange(event.target.value)}
                />
            )}
        </Field>
    );
}

type Unit = "seconds" | "minutes" | "hours" | "days";
const UNIT_SECONDS: Readonly<Record<Unit, number>> = {
    seconds: 1,
    minutes: 60,
    hours: 3600,
    days: 86400
};

/** The units a span is offered in, by what it is stored as: a span kept in
 *  whole minutes has no seconds to offer. */
const UNITS: Readonly<Record<"seconds" | "minutes", readonly Unit[]>> = {
    seconds: ["seconds", "minutes", "hours"],
    minutes: ["minutes", "hours", "days"]
};

function unitOf(seconds: number, offered: readonly Unit[]): Unit {
    const fits = [...offered]
        .reverse()
        .find(
            (unit) => Number.isFinite(seconds) && seconds > 0 && seconds % UNIT_SECONDS[unit] === 0
        );
    return fits ?? offered[0]!;
}

/**
 * A span of time as an amount and a unit - every "for", "every", "wait" and
 * "give up after" in the editor is this one field. `stored` is what the block
 * keeps it as (seconds for a delay, whole minutes for the rest), and `value` and
 * `onChange` speak that unit. The unit picked is the field's own: switching it
 * keeps the amount and changes what it means, which is what somebody switching
 * "5 minutes" to "hours" wants. An optional span emptied is no span (NaN out),
 * never zero.
 */
export function DurationField({
    label,
    path,
    field,
    value,
    onChange,
    stored = "seconds",
    required = true,
    disabled
}: {
    label: string;
    path: readonly (string | number)[];
    field: string;
    value: number;
    onChange: (value: number) => void;
    stored?: "seconds" | "minutes";
    required?: boolean;
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const offered = UNITS[stored];
    const scale = UNIT_SECONDS[stored];
    const seconds = value * scale;
    const [unit, setUnit] = useState<Unit>(() => unitOf(seconds, offered));
    const amount = Number.isFinite(seconds) ? seconds / UNIT_SECONDS[unit] : Number.NaN;
    const emit = (next: number, chosen: Unit) =>
        onChange(
            Number.isFinite(next) ? Math.round((next * UNIT_SECONDS[chosen]) / scale) : Number.NaN
        );
    return (
        <Field label={label} path={[...path, field]} required={required}>
            {(id, invalid) => (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                    <Input
                        id={id}
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="any"
                        disabled={disabled}
                        className={NUMBER_INPUT}
                        value={Number.isFinite(amount) ? String(amount) : ""}
                        aria-invalid={invalid || undefined}
                        onChange={(event) =>
                            emit(
                                event.target.value === "" ? Number.NaN : Number(event.target.value),
                                unit
                            )
                        }
                    />
                    <Select
                        value={unit}
                        disabled={disabled}
                        className="min-w-[7rem] flex-1 basis-28"
                        aria-label={t("automations.fields.unit")}
                        options={offered.map((entry) => ({
                            value: entry,
                            label: t(`automations.fields.units.${entry}`)
                        }))}
                        onValueChange={(next) => {
                            const chosen = next as Unit;
                            setUnit(chosen);
                            if (Number.isFinite(amount)) emit(amount, chosen);
                        }}
                    />
                </div>
            )}
        </Field>
    );
}

/**
 * What a step that sets something sets it to, offered from what the unit has:
 * its own modes and fan speeds, a temperature in its own range and step, the
 * extras it was built with. A unit that has not said yet is offered everything,
 * and the save checks it once it has.
 */
export function SettingFields({
    device,
    setting,
    onChange,
    path,
    disabled
}: {
    device: DeviceView | undefined;
    setting: auto.StepSetting;
    onChange: (setting: auto.StepSetting) => void;
    path: readonly (string | number)[];
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const climate = device?.climate ?? null;
    const at = [...path, "setting"];
    if (setting.action === "press") {
        const has = kinds.tvRemoteOf(device?.profile).keys;
        return (
            <Field label={t("automations.fields.key")} path={[...at, "key"]} required>
                {(id, invalid) => (
                    <Select
                        id={id}
                        value={setting.key}
                        disabled={disabled}
                        className={invalid ? "border-danger-edge" : undefined}
                        // The saved key stays listed, or the field would read as empty.
                        options={kinds.TV_KEYS.filter(
                            (key) => has.has(key) || key === setting.key
                        ).map((key) => ({
                            value: key,
                            label: words.tvKeyText(key, t)
                        }))}
                        onValueChange={(next) => {
                            const key = kinds.TV_KEYS.find((entry) => entry === next);
                            if (key) onChange({ action: "press", key });
                        }}
                    />
                )}
            </Field>
        );
    }
    if (setting.action === "launch") {
        const apps = device?.profile?.properties.find(
            (entry) => entry.id === kinds.TV_PROPERTY.app
        );
        return (
            <Field label={t("automations.fields.app")} path={[...at, "app"]} required>
                {(id, invalid) => (
                    <Select
                        id={id}
                        value={setting.app}
                        disabled={disabled}
                        placeholder={t("automations.fields.chooseValue")}
                        className={invalid ? "border-danger-edge" : undefined}
                        options={(apps?.choices ?? []).map((choice) => ({
                            value: String(choice),
                            label: kinds.profileWord(String(choice), t)
                        }))}
                        onValueChange={(app) => onChange({ action: "launch", app })}
                    />
                )}
            </Field>
        );
    }
    if (device && kinds.isAirKind(device.kind)) {
        return (
            <AirSettingFields
                device={device}
                setting={setting}
                onChange={onChange}
                at={at}
                disabled={disabled}
            />
        );
    }
    if ("speed" in setting || setting.action === "set-humidity") return null;
    switch (setting.action) {
        case "set-mode":
            return (
                <Field label={t("automations.fields.mode")} path={[...at, "mode"]} required>
                    {(id, invalid) => (
                        <Select
                            id={id}
                            value={setting.mode}
                            disabled={disabled}
                            className={invalid ? "border-danger-edge" : undefined}
                            options={(climate?.modes ?? kinds.CLIMATE_MODES).map((mode) => ({
                                value: mode,
                                label: kinds.climateModeText(mode, t)
                            }))}
                            onValueChange={(next) => {
                                const mode = kinds.CLIMATE_MODES.find((entry) => entry === next);
                                if (mode) onChange({ ...setting, mode });
                            }}
                        />
                    )}
                </Field>
            );
        case "set-temperature":
            return (
                <NumberField
                    label={t("automations.fields.target")}
                    path={at}
                    field="target"
                    value={setting.target}
                    min={climate?.min}
                    step={climate?.step ?? "any"}
                    suffix={climate ? `\u00b0${climate.unit}` : "\u00b0"}
                    disabled={disabled}
                    onChange={(target) => onChange({ ...setting, target })}
                />
            );
        case "set-fan":
            return (
                <Field label={t("automations.fields.fan")} path={[...at, "fan"]} required>
                    {(id, invalid) => (
                        <Select
                            id={id}
                            value={"fan" in setting ? setting.fan : ""}
                            disabled={disabled}
                            className={invalid ? "border-danger-edge" : undefined}
                            options={(climate?.fans ?? kinds.CLIMATE_FANS).map((fan) => ({
                                value: fan,
                                label: kinds.climateFanText(fan, t)
                            }))}
                            onValueChange={(next) => {
                                const fan = kinds.CLIMATE_FANS.find((entry) => entry === next);
                                if (fan) onChange({ ...setting, fan });
                            }}
                        />
                    )}
                </Field>
            );
        case "set-swing": {
            const axes = climate
                ? kinds.CLIMATE_AXES.filter((axis) => climate.swings?.[axis] !== undefined)
                : kinds.CLIMATE_AXES;
            return (
                <>
                    <Field label={t("automations.fields.option")} path={[...at, "axis"]} required>
                        {(id, invalid) => (
                            <Select
                                id={id}
                                value={setting.axis}
                                disabled={disabled}
                                className={invalid ? "border-danger-edge" : undefined}
                                options={axes.map((axis) => ({
                                    value: axis,
                                    label: t(`devicePanel.climate.${axis}`)
                                }))}
                                onValueChange={(next) => {
                                    const axis = kinds.CLIMATE_AXES.find((entry) => entry === next);
                                    if (axis)
                                        onChange({ action: "set-swing", axis, position: "swing" });
                                }}
                            />
                        )}
                    </Field>
                    <Field
                        label={t("automations.fields.optionTo")}
                        path={[...at, "position"]}
                        required
                    >
                        {(id, invalid) => (
                            <Select
                                id={id}
                                value={setting.position}
                                disabled={disabled}
                                className={invalid ? "border-danger-edge" : undefined}
                                options={kinds.climatePositions(setting.axis).map((position) => ({
                                    value: position,
                                    label: kinds.climatePositionText(position, t)
                                }))}
                                onValueChange={(next) => {
                                    const position = kinds.CLIMATE_POSITIONS.find(
                                        (entry) => entry === next
                                    );
                                    if (position) onChange({ ...setting, position });
                                }}
                            />
                        )}
                    </Field>
                </>
            );
        }
        case "set-option": {
            const offered = climate
                ? kinds.CLIMATE_OPTIONS.filter((option) => climate.options[option] !== undefined)
                : kinds.CLIMATE_OPTIONS;
            return (
                <>
                    <Field label={t("automations.fields.option")} path={[...at, "option"]} required>
                        {(id, invalid) => (
                            <Select
                                id={id}
                                value={setting.option}
                                disabled={disabled}
                                className={invalid ? "border-danger-edge" : undefined}
                                options={offered.map((option) => ({
                                    value: option,
                                    label: kinds.climateOptionText(option, t)
                                }))}
                                onValueChange={(next) => {
                                    const option = kinds.CLIMATE_OPTIONS.find(
                                        (entry) => entry === next
                                    );
                                    if (option)
                                        onChange({ action: "set-option", option, on: setting.on });
                                }}
                            />
                        )}
                    </Field>
                    <Field label={t("automations.fields.optionTo")} path={[...at, "on"]}>
                        {(id) => (
                            <Select
                                id={id}
                                value={setting.on ? "on" : "off"}
                                disabled={disabled}
                                options={[
                                    { value: "on", label: kinds.stateLabel("switch", "on", t) },
                                    { value: "off", label: kinds.stateLabel("switch", "off", t) }
                                ]}
                                onValueChange={(next) =>
                                    onChange({ ...setting, on: next === "on" })
                                }
                            />
                        )}
                    </Field>
                </>
            );
        }
    }
}

/** What a step sets a purifier to, offered from what it has: its presets and
 *  speeds, a humidity in its own range and step, the switches it was built
 *  with. */
function AirSettingFields({
    device,
    setting,
    onChange,
    at,
    disabled
}: {
    device: DeviceView;
    setting: auto.StepSetting;
    onChange: (setting: auto.StepSetting) => void;
    at: readonly (string | number)[];
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const air = device.air ?? null;
    if (setting.action === "set-mode") {
        return (
            <Field label={t("automations.fields.mode")} path={[...at, "mode"]} required>
                {(id, invalid) => (
                    <Select
                        id={id}
                        value={setting.mode}
                        disabled={disabled}
                        className={invalid ? "border-danger-edge" : undefined}
                        options={(air?.modes ?? kinds.AIR_MODES).map((mode) => ({
                            value: mode,
                            label: kinds.airModeText(mode, t)
                        }))}
                        onValueChange={(next) => {
                            const mode = kinds.AIR_MODES.find((entry) => entry === next);
                            if (mode) onChange({ action: "set-mode", mode });
                        }}
                    />
                )}
            </Field>
        );
    }
    if (setting.action === "set-fan") {
        return (
            <Field label={t("automations.fields.speed")} path={[...at, "speed"]} required>
                {(id, invalid) => (
                    <Select
                        id={id}
                        value={"speed" in setting ? setting.speed : ""}
                        disabled={disabled}
                        className={invalid ? "border-danger-edge" : undefined}
                        options={(air?.speeds ?? kinds.AIR_SPEEDS).map((speed) => ({
                            value: speed,
                            label: kinds.airSpeedText(speed, t)
                        }))}
                        onValueChange={(next) => {
                            const speed = kinds.AIR_SPEEDS.find((entry) => entry === next);
                            if (speed) onChange({ action: "set-fan", speed });
                        }}
                    />
                )}
            </Field>
        );
    }
    if (setting.action === "set-humidity") {
        return (
            <NumberField
                label={t("automations.fields.humidity")}
                path={at}
                field="target"
                value={setting.target}
                min={air?.humidity?.min}
                step={air?.humidity?.step ?? "any"}
                suffix="%"
                disabled={disabled}
                onChange={(target) => onChange({ action: "set-humidity", target })}
            />
        );
    }
    if (setting.action !== "set-option") return null;
    const offered = air
        ? kinds.AIR_OPTIONS.filter((option) => air.options[option] !== undefined)
        : kinds.AIR_OPTIONS;
    const current = kinds.AIR_OPTIONS.find((entry) => entry === setting.option) ?? "";
    return (
        <>
            <Field label={t("automations.fields.option")} path={[...at, "option"]} required>
                {(id, invalid) => (
                    <Select
                        id={id}
                        value={current}
                        disabled={disabled}
                        placeholder={t("automations.fields.chooseValue")}
                        className={invalid ? "border-danger-edge" : undefined}
                        options={offered.map((option) => ({
                            value: option,
                            label: kinds.airOptionText(option, t)
                        }))}
                        onValueChange={(next) => {
                            const option = kinds.AIR_OPTIONS.find((entry) => entry === next);
                            if (option) onChange({ action: "set-option", option, on: setting.on });
                        }}
                    />
                )}
            </Field>
            <Field label={t("automations.fields.optionTo")} path={[...at, "on"]}>
                {(id) => (
                    <Select
                        id={id}
                        value={setting.on ? "on" : "off"}
                        disabled={disabled}
                        options={[
                            { value: "on", label: kinds.stateLabel("switch", "on", t) },
                            { value: "off", label: kinds.stateLabel("switch", "off", t) }
                        ]}
                        onValueChange={(next) => onChange({ ...setting, on: next === "on" })}
                    />
                )}
            </Field>
        </>
    );
}

export { operable, watchable };
