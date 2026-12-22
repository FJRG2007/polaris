"use client";

/**
 * Telling a device to do something, from any screen that lists devices.
 *
 * Where the outcome is known before anything answers - a switch told to go on is
 * on or it failed - the device moves there at once and moves back if the answer
 * is a refusal, so a switch flips under the finger rather than a second later. A
 * lock is left alone until it reports: it is turning, and where it gets to is the
 * vendor's to say.
 *
 * Shared by the devices screen and the Overview so the two never disagree about
 * what a press does, and a fix to the rollback lands in both.
 */

import { useState } from "react";
import * as actions from "../actions";
import * as kinds from "../../lib/device-kinds";
import { hostUi } from "@polaris/app-host/client";
import type { DeviceAction, DeviceCommand, DeviceView } from "../../lib/device-kinds";
import { whereNow, type ReportedLocation } from "@polaris/core";

const { runAction } = hostUi.runAction;

/** Sends one press to the server. */
export type OperateDevice = typeof actions.operateDeviceAction;

export function useDeviceAct({
    update,
    setError,
    resync,
    operate
}: {
    /** Apply a change to every copy of a device the screen holds - the list and
     *  an open panel - so they never disagree about what a door is doing. */
    update: (change: (entry: DeviceView) => DeviceView) => void;
    setError: (message: string) => void;
    /** Read the list again, quietly; asked for once a few seconds after a press. */
    resync: () => void;
    /** How a press is sent, for a screen left open across updates; the server
     *  action when absent. */
    operate?: OperateDevice;
}) {
    const [busy, setBusy] = useState<{ id: string; action: DeviceAction } | null>(null);

    const act = async (device: DeviceView, action: DeviceAction, command?: DeviceCommand) => {
        setBusy({ id: device.id, action });
        setError("");
        const settle = (next: DeviceView) =>
            update((entry) => (entry.id === next.id ? next : entry));
        const settled = kinds.settledState(action);
        // A setting lands where it was told, like a switch: the row shows it now
        // and puts the old one back if the unit refuses. An air conditioner keeps
        // its room temperature beside its settings; a purifier's are whole.
        const applied = command
            ? kinds.applyCommand(
                  {
                      kind: device.kind,
                      climate: device.climate ?? null,
                      air: device.air ?? null,
                      light: device.light ?? null,
                      switchSettings: device.switchSettings ?? null,
                      profile: device.profile ?? null
                  },
                  command
              )
            : null;
        const climate =
            applied && "climate" in applied && device.climate
                ? { ...device.climate, ...applied.climate }
                : null;
        const air = applied && "air" in applied ? applied.air : null;
        const light = applied && "light" in applied ? applied.light : null;
        const switchSettings =
            applied && "switchSettings" in applied ? applied.switchSettings : null;
        const profile = applied && "profile" in applied ? applied.profile : null;
        if (climate) settle({ ...device, climate });
        else if (air) settle({ ...device, air });
        else if (light) settle({ ...device, light });
        else if (switchSettings) settle({ ...device, switchSettings });
        else if (profile) settle({ ...device, profile });
        else if (settled) settle({ ...device, state: settled });
        let failure = "";
        const send = (where?: ReportedLocation) =>
            runAction(
                () => (operate ?? actions.operateDeviceAction)(device.id, action, command, where),
                (message) => {
                    failure = message;
                    setError(message);
                }
            );
        let result = await send();
        // A grant fenced to the place answers first that it needs to know where
        // the browser is; asked then, and only then, and tried once more.
        if (result?.nearby === "unasked") {
            const where = await whereNow();
            if (where) result = await send(where);
        }
        setBusy(null);
        if (!result || result.error) {
            // Only what this press changed is put back, and only while it is
            // still what this press made it: a later press, or a sync, wins.
            if (climate || air || light || switchSettings || profile || settled) {
                update((entry) => {
                    if (entry.id !== device.id) return entry;
                    if (climate && entry.climate === climate)
                        return { ...entry, climate: device.climate };
                    if (air && entry.air === air) return { ...entry, air: device.air };
                    if (light && entry.light === light) return { ...entry, light: device.light };
                    if (switchSettings && entry.switchSettings === switchSettings)
                        return { ...entry, switchSettings: device.switchSettings };
                    if (profile && entry.profile === profile)
                        return { ...entry, profile: device.profile };
                    const onlyState = !climate && !air && !light && !switchSettings && !profile;
                    if (onlyState && settled && entry.state === settled)
                        return { ...entry, state: device.state };
                    return entry;
                });
            }
            if (!result) throw new Error(failure);
            setError(result.error ?? "");
            throw new Error(result.error);
        }
        if (result.device) settle(result.device);
        // The lock answers before the door has finished moving, so the state that
        // matters is the one after it. Asked for once, a few seconds later, rather
        // than left saying "moving" until the minute is up.
        // A remote key changes nothing a read would show.
        if (action !== "press") setTimeout(resync, 4000);
    };

    return { busy, act };
}
