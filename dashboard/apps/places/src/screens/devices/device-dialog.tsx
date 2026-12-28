"use client";

/**
 * What Polaris is allowed to say about a door, as opposed to what the account
 * says.
 *
 * Four fields, and three of them exist because the account is not organized the
 * way a building is: one login can hold every lock a company owns, so the place
 * and the area are decided here, and the name typed here is kept rather than
 * overwritten on the next sync - "Warehouse side door" is worth more than "Smart
 * Lock 4" and would be lost every minute otherwise.
 *
 * The fourth is the one that matters. A door can be set to be watched rather than
 * operated, which is refused in the service and not merely hidden here: a lock on
 * a door that is not this team's to open should still show its state and its
 * history, and should have no button that opens it.
 */

import * as actions from "../actions";
import { useEffect, useState } from "react";
import { ReadingTracking } from "./device-readings";
import {
    batteryLineSchema,
    deviceEditSchema,
    normalizeRoomInput,
    roomInputSchema
} from "../../lib/schemas";
import {
    hasBattery as reportsBattery,
    defaultBatteryLine,
    makerFlagsBattery
} from "../../lib/automation-kinds";
import { floorNames } from "../../lib/room-kinds";
import type { PlaceView } from "../../lib/place-kinds";
import type { DeviceView } from "../../lib/device-kinds";
import {
    AsyncSelect,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    newOption,
    Select,
    Switch,
    isDirty
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { usePlacesT } from "../use-places-t";
import { usePlaceRooms } from "../use-place-rooms";
import { DeviceLabelsField, usePlaceLabels } from "./device-labels";
import { placesRefusalText } from "../../lib/refusal-text";

const { runAction } = hostUi.runAction;

/** The room picker's value for a room made here, named in the fields below it. */
const NEW_ROOM = "new";

export function DeviceDialog({
    device,
    places,
    onClose,
    onSaved,
    onReplaced,
    onTracked
}: {
    device: DeviceView | null;
    places: readonly PlaceView[];
    /** The device took the place of another, which is gone. */
    onReplaced?: (device: DeviceView) => void;
    onClose: () => void;
    onSaved: (device: DeviceView) => void;
    /** Which measures' history is kept changed; the dialog stays open. */
    onTracked?: (device: DeviceView) => void;
}) {
    const t = usePlacesT();
    const [name, setName] = useState("");
    const [zone, setZone] = useState("");
    const [placeId, setPlaceId] = useState("");
    const [controllable, setControllable] = useState(true);
    const [roomId, setRoomId] = useState("");
    // Where its battery reads as low, as typed; empty is its kind's line.
    const [batteryLine, setBatteryLine] = useState("");
    // The rooms of the place it is at, read again when another place is picked.
    const [rooms, setRooms] = usePlaceRooms(device ? placeId : "");
    const [roomName, setRoomName] = useState("");
    const [labelIds, setLabelIds] = useState<string[]>([]);
    const placeLabels = usePlaceLabels(device ? placeId : "");
    const [floor, setFloor] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [replacesId, setReplacesId] = useState("");

    useEffect(() => {
        if (!device) return;
        setName(device.name);
        setZone(device.zone);
        setPlaceId(device.placeId ?? "");
        setControllable(device.controllable);
        setRoomId(device.roomId ?? "");
        setLabelIds([...(device.labelIds ?? [])]);
        setBatteryLine(device.batteryLowPercent ? String(device.batteryLowPercent) : "");
        setRoomName("");
        setFloor("");
        setError("");
        setReplacesId("");
    }, [device]);

    const issue = name.trim()
        ? (deviceEditSchema.shape.name.safeParse(name).error?.issues[0]?.message ?? null)
        : null;
    const nameIssue = issue ? placesRefusalText(t, issue) : null;
    const making = roomId === NEW_ROOM;
    const roomIssueRaw = roomName.trim()
        ? (roomInputSchema.shape.name.safeParse(roomName).error?.issues[0]?.message ?? null)
        : null;
    const roomIssue = roomIssueRaw ? placesRefusalText(t, roomIssueRaw) : null;
    // Only a device that reports a battery is asked where it is low.
    const hasBattery = device !== null && reportsBattery(device);
    const lineTyped = batteryLine.trim();
    const lineValue = lineTyped ? Number(lineTyped) : null;
    const lineIssueRaw =
        lineValue === null
            ? null
            : (batteryLineSchema.safeParse(lineValue).error?.issues[0]?.message ?? null);
    const lineIssue = lineIssueRaw ? placesRefusalText(t, lineIssueRaw) : null;
    // A new room is always a change; otherwise the fields are held against the
    // device as it was opened.
    const changed =
        making ||
        (device !== null &&
            isDirty(
                {
                    name: device.name,
                    zone: device.zone,
                    placeId: device.placeId ?? "",
                    controllable: device.controllable,
                    roomId: device.roomId ?? "",
                    batteryLine: device.batteryLowPercent ? String(device.batteryLowPercent) : "",
                    labels: [...(device.labelIds ?? [])].sort().join(",")
                },
                {
                    name,
                    zone,
                    placeId,
                    controllable,
                    roomId,
                    batteryLine: lineTyped,
                    labels: [...labelIds].sort().join(",")
                }
            ));
    const canSubmit =
        name.trim().length > 0 &&
        !nameIssue &&
        !lineIssue &&
        !saving &&
        changed &&
        (!making || (roomName.trim().length > 0 && !roomIssue));
    // A room picked at the place before it was changed is not one of this one's.
    const roomOptions = [
        { value: "", label: t("deviceDialog.noRoom") },
        ...(rooms ?? []).map((room) => ({
            value: room.id,
            label: room.floor ? `${room.name} - ${room.floor}` : room.name
        })),
        newOption(NEW_ROOM, t("deviceDialog.newRoom"))
    ];
    const floors = floorNames(rooms ?? []);

    const submit = async () => {
        if (!device || !canSubmit) return;
        setSaving(true);
        setError("");
        let room: string | null =
            roomId && rooms?.some((each) => each.id === roomId) ? roomId : null;
        if (making && placeId) {
            const made = await runAction(
                () =>
                    actions.saveRoomAction(
                        null,
                        normalizeRoomInput({ placeId, name: roomName, floor })
                    ),
                setError
            );
            if (!made || made.error || !made.room) {
                setSaving(false);
                if (made?.error) setError(made.error);
                return;
            }
            room = made.room.id;
            setRooms((list) => [...(list ?? []), made.room!]);
            setRoomId(made.room.id);
        }
        const result = await runAction(
            () =>
                actions.saveDeviceAction(device.id, {
                    name,
                    zone,
                    placeId: placeId || null,
                    controllable,
                    roomId: placeId ? room : null,
                    // Labels are a place's: a device at none, or one whose place's
                    // labels could not be read, leaves them to the server.
                    ...(placeId && placeLabels.labels !== null && !placeLabels.failed
                        ? { labelIds }
                        : {}),
                    ...(hasBattery ? { batteryLowPercent: lineValue } : {})
                }),
            setError
        );
        setSaving(false);
        if (!result) return;
        if (result.error) {
            setError(result.error);
            return;
        }
        if (result.device) onSaved(result.device);
    };

    const replace = async () => {
        if (!device || !replacesId || saving) return;
        setSaving(true);
        setError("");
        const result = await runAction(
            () => actions.replaceDeviceAction(device.id, replacesId),
            setError
        );
        setSaving(false);
        if (!result) return;
        if (result.error) {
            setError(result.error);
            return;
        }
        if (result.device) onReplaced?.(result.device);
    };

    return (
        <Dialog open={device !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{device?.name ?? t("deviceDialog.door")}</DialogTitle>
                    <DialogDescription>
                        {device?.model || t("deviceDialog.connected")} {t("deviceDialog.readBack")}
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-4">
                    <label className="flex flex-col gap-1.5">
                        <span className="text-xs text-muted-foreground">
                            {t("placeDialog.name")} <span className="text-danger">*</span>
                        </span>
                        <Input
                            autoFocus
                            value={name}
                            maxLength={80}
                            aria-label={t("placeDialog.name")}
                            onChange={(event) => setName(event.target.value)}
                        />
                        {nameIssue && <span className="text-xs text-danger">{nameIssue}</span>}
                    </label>
                    {/* A device imported before its maker's name was kept cannot tell a
                        rename made here from one made in the app: it is offered, never
                        applied behind anyone's back. Taking it follows the app from then on. */}
                    {device?.sourceName && name !== device.sourceName ? (
                        <div className="-mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            <span className="min-w-0 break-words">
                                {t("deviceDialog.sourceName", { name: device.sourceName })}
                            </span>
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setName(device.sourceName ?? name)}
                            >
                                {t("deviceDialog.useSourceName")}
                            </Button>
                        </div>
                    ) : null}

                    <label className="flex flex-col gap-1.5">
                        <span className="text-xs text-muted-foreground">
                            {t("cameras.area")}{" "}
                            <span className="text-foreground-subtle">
                                {t("deviceDialog.optional")}
                            </span>
                        </span>
                        <Input
                            value={zone}
                            maxLength={60}
                            aria-label={t("cameras.area")}
                            placeholder={t("deviceDialog.areaPlaceholder")}
                            onChange={(event) => setZone(event.target.value)}
                        />
                        <span className="text-xs text-foreground-subtle">
                            {t("deviceDialog.areaHint")}
                        </span>
                    </label>

                    <label className="flex flex-col gap-1.5">
                        <span className="text-xs text-muted-foreground">
                            {t("deviceDialog.place")}
                        </span>
                        <Select
                            value={placeId}
                            onValueChange={(next) => {
                                setPlaceId(next);
                                setRoomId("");
                                setLabelIds([]);
                            }}
                            aria-label={t("deviceDialog.place")}
                            options={[
                                { value: "", label: t("deviceDialog.noPlace") },
                                ...places.map((place) => ({ value: place.id, label: place.name }))
                            ]}
                        />
                    </label>

                    {placeId && (
                        <div className="flex flex-col gap-1.5">
                            <span className="text-xs text-muted-foreground">
                                {t("deviceDialog.room")}{" "}
                                <span className="text-foreground-subtle">
                                    {t("deviceDialog.optional")}
                                </span>
                            </span>
                            <Select
                                value={rooms === null ? "" : roomId}
                                onValueChange={setRoomId}
                                disabled={rooms === null}
                                aria-label={t("deviceDialog.room")}
                                placeholder={
                                    rooms === null ? t("deviceDialog.loadingRooms") : undefined
                                }
                                options={roomOptions}
                            />
                            <span className="text-xs text-foreground-subtle">
                                {t("deviceDialog.roomHint")}
                            </span>
                        </div>
                    )}

                    {placeId && (
                        <DeviceLabelsField
                            placeId={placeId}
                            labels={placeLabels.labels}
                            setLabels={placeLabels.setLabels}
                            failed={placeLabels.failed}
                            value={labelIds}
                            onChange={setLabelIds}
                            disabled={saving}
                        />
                    )}

                    {placeId && making && (
                        <div className="grid grid-cols-1 min-w-0 gap-3 sm:grid-cols-2">
                            <label className="flex min-w-0 flex-col gap-1.5">
                                <span className="text-xs text-muted-foreground">
                                    {t("deviceDialog.roomName")}{" "}
                                    <span className="text-danger">*</span>
                                </span>
                                <Input
                                    value={roomName}
                                    maxLength={60}
                                    aria-label={t("deviceDialog.roomName")}
                                    placeholder={t("deviceDialog.roomNamePlaceholder")}
                                    onChange={(event) => setRoomName(event.target.value)}
                                />
                                {roomIssue && (
                                    <span className="text-xs text-danger">{roomIssue}</span>
                                )}
                            </label>
                            <label className="flex min-w-0 flex-col gap-1.5">
                                <span className="text-xs text-muted-foreground">
                                    {t("deviceDialog.floor")}{" "}
                                    <span className="text-foreground-subtle">
                                        {t("deviceDialog.optional")}
                                    </span>
                                </span>
                                <Input
                                    value={floor}
                                    maxLength={40}
                                    aria-label={t("deviceDialog.floor")}
                                    placeholder={t("deviceDialog.floorPlaceholder")}
                                    onChange={(event) => setFloor(event.target.value)}
                                />
                            </label>
                            {floors.length > 0 && (
                                <div className="flex min-w-0 flex-wrap gap-1 sm:col-span-2">
                                    {floors.map((name) => (
                                        <Button
                                            key={name}
                                            size="sm"
                                            variant="ghost"
                                            className="max-w-full truncate"
                                            title={name}
                                            aria-pressed={floor === name}
                                            onClick={() => setFloor(name)}
                                        >
                                            {name}
                                        </Button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {device && !device.gone && (
                        <div className="flex min-w-0 flex-col gap-1.5">
                            <span className="text-xs text-muted-foreground">
                                {t("deviceDialog.replaces")}{" "}
                                <span className="text-foreground-subtle">
                                    {t("deviceDialog.optional")}
                                </span>
                            </span>
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <div className="min-w-0 flex-[1_1_12rem]">
                                    <AsyncSelect<DeviceView>
                                        value={replacesId}
                                        onValueChange={setReplacesId}
                                        disabled={saving}
                                        aria-label={t("deviceDialog.replaces")}
                                        fixed={[
                                            { value: "", label: t("deviceDialog.replacesNone") }
                                        ]}
                                        cacheKey={`places-replaces:${device.id}`}
                                        load={async ({ query, cursor }) => {
                                            const result = await actions.searchReplaceableAction({
                                                deviceId: device.id,
                                                query,
                                                cursor
                                            });
                                            if (result.error || !result.items)
                                                throw new Error(result.error);
                                            return {
                                                items: result.items,
                                                next: result.next ?? null
                                            };
                                        }}
                                        itemValue={(old) => old.id}
                                        itemLabel={(old) => old.name}
                                    />
                                </div>
                                <Button
                                    variant="outline"
                                    disabled={!replacesId || saving}
                                    onClick={() => void replace()}
                                >
                                    {saving && replacesId
                                        ? t("deviceDialog.replacing")
                                        : t("deviceDialog.replaceConfirm")}
                                </Button>
                            </div>
                            <span className="text-xs text-foreground-subtle">
                                {t("deviceDialog.replacesHint")}
                            </span>
                        </div>
                    )}

                    <label className="flex items-center justify-between gap-3">
                        <span className="flex flex-col gap-0.5">
                            <span className="text-sm">{t("deviceDialog.operate")}</span>
                            <span className="text-xs text-foreground-subtle">
                                {t("deviceDialog.operateHint")}
                            </span>
                        </span>
                        <Switch
                            checked={controllable}
                            onChange={setControllable}
                            aria-label={t("deviceDialog.operate")}
                        />
                    </label>

                    {device && hasBattery && (
                        <label className="flex flex-col gap-1.5">
                            <span className="text-xs text-muted-foreground">
                                {t("deviceDialog.batteryLine")}{" "}
                                <span className="text-foreground-subtle">
                                    {t("deviceDialog.optional")}
                                </span>
                            </span>
                            <span className="flex items-center gap-2">
                                <Input
                                    value={batteryLine}
                                    inputMode="numeric"
                                    maxLength={2}
                                    className="w-20"
                                    aria-label={t("deviceDialog.batteryLine")}
                                    aria-invalid={lineIssue ? true : undefined}
                                    placeholder={String(defaultBatteryLine(device))}
                                    onChange={(event) =>
                                        setBatteryLine(event.target.value.replace(/[^0-9]/g, ""))
                                    }
                                />
                                <span className="text-sm text-muted-foreground">%</span>
                            </span>
                            {lineIssue && <span className="text-xs text-danger">{lineIssue}</span>}
                            <span className="text-xs text-foreground-subtle">
                                {t("deviceDialog.batteryLineHint", {
                                    percent: defaultBatteryLine(device)
                                })}
                                {makerFlagsBattery(device.vendor)
                                    ? ` ${t("deviceDialog.batteryLineFlag")}`
                                    : ""}
                            </span>
                        </label>
                    )}

                    {device && (
                        <ReadingTracking
                            device={device}
                            onChange={(readingsOff) => onTracked?.({ ...device, readingsOff })}
                        />
                    )}

                    {error && (
                        <p
                            role="alert"
                            className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                        >
                            {error}
                        </p>
                    )}
                </div>

                <DialogFooter>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t("common.cancel")}
                    </Button>
                    <Button onClick={() => void submit()} disabled={!canSubmit}>
                        {saving ? t("deviceDialog.saving") : t("common.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
