"use client";

/**
 * The groups of lights at a place, above the device list: each one a row with
 * its own switch, its lit count and a button to the dimmer, warmth and color
 * controls every light of it shares. The lights stay in the list below, each
 * still pressable on its own.
 *
 * The state of a group is read from the devices the screen already holds, so it
 * follows the live stream like any row; a press moves it at once and puts it
 * back if the server refuses.
 */

import * as actions from "../actions";
import * as automationActions from "../automations/actions";
import { DEVICE_LOOKUP_MAX } from "../../lib/automation-device-filters";
import { useEffect, useMemo, useState } from "react";
import { Lightbulb, Pencil, Plus, SlidersHorizontal } from "lucide-react";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Switch
} from "@polaris/ui";
import { usePlacesT } from "../use-places-t";
import { LightControls } from "./light-controls";
import { hostUi } from "@polaris/app-host/client";
import { LightGroupDialog, lightGroupDepartures } from "./light-group-dialog";
import {
    isLight,
    readGroup,
    type GroupAction,
    type LightGroupView
} from "../../lib/light-group-kinds";
import type { DeviceCommand, DeviceView } from "../../lib/device-kinds";

const { runAction } = hostUi.runAction;

export function LightGroups({
    placeId,
    devices: held,
    hasLights,
    canControl,
    canManage,
    onDevices,
    setError
}: {
    placeId: string;
    /** The devices the screen holds; members it does not are read by id. */
    devices: readonly DeviceView[];
    /** Whether the place has any light to group. */
    hasLights: boolean;
    canControl: boolean;
    canManage: boolean;
    /** Apply a change to every copy of a device the screen holds. */
    onDevices: (change: (entry: DeviceView) => DeviceView) => void;
    setError: (message: string) => void;
}) {
    const t = usePlacesT();
    const [groups, setGroups] = useState<LightGroupView[] | null>(null);
    const [editing, setEditing] = useState<LightGroupView | "new" | null>(null);
    const [opened, setOpened] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [fetched, setFetched] = useState<readonly DeviceView[]>([]);
    const byId = useMemo(
        () => new Map([...fetched, ...held].map((device) => [device.id, device])),
        [fetched, held]
    );
    const unread = (groups ?? [])
        .flatMap((group) => group.memberIds)
        .filter((id) => !byId.has(id))
        .slice(0, DEVICE_LOOKUP_MAX)
        .join(",");
    useEffect(() => {
        if (!unread) return;
        let current = true;
        void automationActions.devicesByIdsAction(placeId, unread.split(",")).then(
            (result) => {
                if (current && result.devices)
                    setFetched((before) => [...before, ...result.devices!]);
            },
            () => undefined
        );
        return () => {
            current = false;
        };
    }, [placeId, unread]);

    /** A change to every copy of a member, the ones read here among them. */
    const apply = (change: (entry: DeviceView) => DeviceView) => {
        onDevices(change);
        setFetched((before) => before.map(change));
    };

    const read = async () => {
        const result = await actions.listLightGroupsAction(placeId);
        if (result.groups) setGroups(result.groups);
    };

    useEffect(() => {
        let current = true;
        setGroups(null);
        void actions.listLightGroupsAction(placeId).then(
            (result) => {
                if (current) setGroups(result.groups ?? []);
            },
            () => {
                if (current) setGroups([]);
            }
        );
        return () => {
            current = false;
        };
    }, [placeId]);

    const openMembers = (groups ?? [])
        .find((group) => group.id === opened)
        ?.memberIds.join(",");
    useEffect(() => {
        if (!openMembers) return;
        let current = true;
        void automationActions
            .devicesByIdsAction(placeId, openMembers.split(",").slice(0, DEVICE_LOOKUP_MAX))
            .then(
                (result) => {
                    if (current && result.devices) setFetched(result.devices);
                },
                () => undefined
            );
        return () => {
            current = false;
        };
    }, [placeId, openMembers]);

    const run = async (group: LightGroupView, action: GroupAction, command?: DeviceCommand) => {
        setBusy(group.id);
        setError("");
        const members = group.memberIds.flatMap((id) => byId.get(id) ?? []);
        const before = new Map(members.map((member) => [member.id, member]));
        // The lights that take it move now, and go back if none of them did.
        const power = action === "turn-on" || action === "turn-off";
        if (power) {
            const state = action === "turn-on" ? "on" : "off";
            apply((entry) =>
                before.has(entry.id) && entry.online && entry.controllable
                    ? { ...entry, state }
                    : entry
            );
        }
        const result = await runAction(
            () => actions.controlLightGroupAction(group.id, action, command),
            setError
        );
        setBusy(null);
        const revert = (entry: DeviceView) => (power ? (before.get(entry.id) ?? entry) : entry);
        if (!result || result.error || !result.devices) {
            apply(revert);
            if (result?.error) setError(result.error);
            return;
        }
        const done = new Map(result.devices.map((device) => [device.id, device]));
        apply((entry) => done.get(entry.id) ?? revert(entry));
        if (result.notDone && result.notDone.length > 0)
            setError(t("lightGroups.notDone", { names: result.notDone.join(", ") }));
    };

    const leaving = lightGroupDepartures.useLeaving();
    if (groups === null) return null;
    const shownGroups = groups.filter((group) => !leaving.has(group.id));
    if (shownGroups.length === 0 && !(canManage && hasLights)) return null;
    const open = groups.find((group) => group.id === opened) ?? null;
    return (
        <section aria-label={t("lightGroups.title")} className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                <h2 className="min-w-0 flex-[1_1_8rem] truncate text-sm font-medium">
                    {t("lightGroups.title")}
                </h2>
                {canManage && hasLights && (
                    <Button size="sm" variant="outline" onClick={() => setEditing("new")}>
                        <Plus className="size-4 shrink-0" />
                        {t("lightGroups.new")}
                    </Button>
                )}
            </div>
            {shownGroups.length > 0 && (
                <ul className="grid min-w-0 grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
                    {shownGroups.map((group) => {
                        const members = group.memberIds.flatMap((id) => byId.get(id) ?? []);
                        const reading = readGroup(members);
                        const reachable = reading.reachable > 0;
                        const lit = members.filter((member) => member.state === "on").length;
                        const why = !canControl
                            ? t("devicePanel.noControl")
                            : !reachable
                              ? t("lightGroups.unreachable")
                              : "";
                        return (
                            <li
                                key={group.id}
                                className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-background px-3 py-2"
                            >
                                <Lightbulb
                                    className="size-4 shrink-0 text-muted-foreground"
                                    aria-hidden="true"
                                />
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="flex min-w-0 items-center gap-2">
                                        <span className="min-w-0 truncate text-sm" title={group.name}>
                                            {group.name}
                                        </span>
                                        {group.keepInSync && (
                                            <Badge variant="primary">{t("lightGroups.synced")}</Badge>
                                        )}
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {t("lightGroups.count", { count: members.length })}
                                        {" - "}
                                        {t("lightGroups.lit", { lit, total: members.length })}
                                    </span>
                                </span>
                                {canManage && (
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={t("lightGroups.edit")}
                                        title={t("lightGroups.edit")}
                                        onClick={() => setEditing(group)}
                                    >
                                        <Pencil className="size-4" />
                                    </Button>
                                )}
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("lightGroups.controls")}
                                    title={t("lightGroups.controls")}
                                    disabled={why !== "" || reading.light === null}
                                    onClick={() => setOpened(group.id)}
                                >
                                    <SlidersHorizontal className="size-4" />
                                </Button>
                                <span title={why || undefined} className="inline-flex">
                                    <Switch
                                        checked={reading.state !== "off"}
                                        disabled={why !== "" || busy === group.id}
                                        onChange={(next) =>
                                            void run(group, next ? "turn-on" : "turn-off")
                                        }
                                        aria-label={t("lightGroups.switchName", {
                                            name: group.name
                                        })}
                                    />
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}

            <Dialog open={open !== null} onOpenChange={(next) => (next ? undefined : setOpened(null))}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle className="truncate">{open?.name}</DialogTitle>
                        <DialogDescription>
                            {open ? t("lightGroups.count", { count: open.memberIds.length }) : ""}
                        </DialogDescription>
                    </DialogHeader>
                    {open && (
                        <GroupControls
                            group={open}
                            members={open.memberIds.flatMap((id) => byId.get(id) ?? [])}
                            canControl={canControl}
                            onAct={(action, command) => void run(open, action, command)}
                        />
                    )}
                </DialogContent>
            </Dialog>

            <LightGroupDialog
                target={editing}
                placeId={placeId}
                onClose={() => setEditing(null)}
                onChanged={() => {
                    setEditing(null);
                    void read();
                }}
            />
        </section>
    );
}

/** The shared controls of a group, drawn by the same component a light uses: a
 *  stand-in light that has only what every member has. */
function GroupControls({
    group,
    members,
    canControl,
    onAct
}: {
    group: LightGroupView;
    members: readonly DeviceView[];
    canControl: boolean;
    onAct: (action: GroupAction, command?: DeviceCommand) => void;
}) {
    const reading = readGroup(members);
    const first = members[0];
    if (!first || !reading.light) return null;
    const stand: DeviceView = {
        ...first,
        id: group.id,
        name: group.name,
        state: reading.state === "off" ? "off" : "on",
        online: reading.reachable > 0,
        controllable: true,
        light: reading.light
    };
    return (
        <LightControls
            device={stand}
            canControl={canControl}
            onAct={(action, command) => onAct(action as GroupAction, command)}
        />
    );
}
