"use client";

/**
 * The server-read pickers of the automation screens. A screen holds only the
 * devices it names; the rest are searched and read a page at a time.
 */

import * as actions from "./actions";
import { hostUi } from "@polaris/app-host/client";
import type { DeviceView } from "../../lib/device-kinds";
import * as filters from "../../lib/automation-device-filters";
import { AsyncSelect, type AsyncFixedOption } from "@polaris/ui";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { DeviceFilter } from "../../lib/automation-device-filters";

const { runAction } = hostUi.runAction;

export interface KnownDevices {
    readonly placeId: string;
    /** The devices the screen holds: those it names and those picked since. */
    readonly byId: ReadonlyMap<string, DeviceView>;
    /** Named ids the lookup answered without: no longer at this place. */
    readonly gone: ReadonlySet<string>;
    readonly has: actions.DeviceAvailability;
    readonly remember: (devices: readonly DeviceView[]) => void;
}

const NONE: KnownDevices = {
    placeId: "",
    byId: new Map(),
    gone: new Set(),
    has: { watchable: false, sensor: false, operable: false, mirrorable: false },
    remember: () => undefined
};

const DevicesContext = createContext<KnownDevices>(NONE);

export const DevicesProvider = DevicesContext.Provider;

export function useDevices(): KnownDevices {
    return useContext(DevicesContext);
}

/** Looks up the devices a screen names, and keeps those picked on it. `ready`
 *  is false until the first lookup has answered. */
export function useKnownDevices(
    placeId: string,
    ids: readonly string[],
    has: actions.DeviceAvailability | undefined,
    onError: (message: string) => void
): KnownDevices & { ready: boolean } {
    const [held, setHeld] = useState<{ byId: Map<string, DeviceView>; gone: Set<string> }>({
        byId: new Map(),
        gone: new Set()
    });
    const [answered, setAnswered] = useState(false);
    const wanted = ids
        .filter((id) => !held.byId.has(id) && !held.gone.has(id))
        .slice(0, filters.DEVICE_LOOKUP_MAX)
        .join(",");
    useEffect(() => {
        if (!placeId) return;
        if (!wanted) {
            setAnswered(true);
            return;
        }
        let live = true;
        void (async () => {
            const asked = wanted.split(",");
            const result = await runAction(
                () => actions.devicesByIdsAction(placeId, asked),
                onError
            );
            if (!live || !result) return;
            const found = result.devices;
            if (!found) {
                if (result.error) onError(result.error);
                return;
            }
            setHeld((before) => {
                const byId = new Map(before.byId);
                const gone = new Set(before.gone);
                for (const device of found) byId.set(device.id, device);
                for (const id of asked) if (!byId.has(id)) gone.add(id);
                return { byId, gone };
            });
            setAnswered(true);
        })();
        return () => {
            live = false;
        };
        // onError is a setter.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [placeId, wanted]);
    const remember = useMemo(
        () => (devices: readonly DeviceView[]) =>
            setHeld((before) => {
                const byId = new Map(before.byId);
                for (const device of devices) byId.set(device.id, device);
                return { ...before, byId };
            }),
        []
    );
    return {
        placeId,
        byId: held.byId,
        gone: held.gone,
        has: has ?? NONE.has,
        remember,
        ready: answered
    };
}

export function deviceLabel(device: DeviceView): string {
    return device.zone ? `${device.name} - ${device.zone}` : device.name;
}

/** One page of devices; a failure is thrown, which the picker offers to retry. */
export async function loadDevices(
    ask: Record<string, unknown>
): Promise<{ items: DeviceView[]; next: string | null }> {
    const result = await actions.searchAutomationDevicesAction(ask);
    if (result.error || !result.items) throw new Error(result.error);
    return { items: result.items, next: result.next ?? null };
}

/**
 * One device out of the place's. The ones the screen already holds are listed
 * at once; the server adds the rest.
 */
export function DeviceSelect({
    filter,
    kind,
    value,
    exclude = [],
    onPick,
    missingLabel,
    ...props
}: {
    filter: DeviceFilter;
    kind?: string;
    value: string;
    /** Devices not to offer: the others of the same set. */
    exclude?: readonly string[];
    onPick: (device: DeviceView) => void;
    /** What a chosen device that cannot be offered any more is called. */
    missingLabel: string;
    id?: string;
    disabled?: boolean;
    className?: string;
    placeholder?: string;
    "aria-label"?: string;
}) {
    const known = useDevices();
    const chosen = known.byId.get(value);
    const offered = [...known.byId.values()].filter(
        (device) =>
            filters.matchesFilter(device, filter, kind) &&
            !exclude.includes(device.id) &&
            (!device.placeId || device.placeId === known.placeId)
    );
    const fixed: AsyncFixedOption[] = offered.map((device) => ({
        value: device.id,
        label: deviceLabel(device)
    }));
    const left = [...new Set([...exclude, ...offered.map((device) => device.id)])]
        .filter(Boolean)
        .slice(0, filters.DEVICE_LOOKUP_MAX);
    const gone = known.gone.has(value) || (chosen && !filters.matchesFilter(chosen, filter, kind));
    return (
        <AsyncSelect<DeviceView>
            {...props}
            value={value || null}
            selectedLabel={gone ? missingLabel : chosen ? deviceLabel(chosen) : undefined}
            fixed={fixed}
            cacheKey={`places-devices:${known.placeId}:${filter}:${kind ?? ""}:${left.join(",")}`}
            load={({ query, cursor }) =>
                loadDevices({
                    placeId: known.placeId,
                    query,
                    cursor,
                    filter,
                    kind,
                    exclude: left
                })
            }
            itemValue={(device) => device.id}
            itemLabel={deviceLabel}
            onValueChange={(next, item) => {
                const device = item ?? known.byId.get(next);
                if (!device) return;
                known.remember([device]);
                onPick(device);
            }}
        />
    );
}

/** One page of the rooms, cameras, automations or privacy targets. */
export async function loadOptions(
    placeId: string,
    list: "room" | "label" | "camera" | "automation" | "privacy",
    query: string,
    cursor: string | null
): Promise<{ items: actions.AutomationOption[]; next: string | null }> {
    const result = await actions.searchAutomationOptionsAction({ placeId, list, query, cursor });
    if (result.error || !result.items) throw new Error(result.error);
    return { items: result.items, next: result.next ?? null };
}
