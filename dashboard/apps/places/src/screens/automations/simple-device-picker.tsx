"use client";

/**
 * Picking devices for the simple builder: by room, each with its own icon. The
 * list is searched on the server a page at a time, so a building with
 * thousands of devices opens as fast as a flat with ten.
 */

import { Check, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { usePlacesT } from "../use-places-t";
import { DeviceIcon } from "../devices/device-panel";
import type { RoomView } from "../../lib/room-kinds";
import type { DeviceView } from "../../lib/device-kinds";
import { deviceLabel, loadDevices, useDevices } from "./device-select";
import type { DeviceFilter } from "../../lib/automation-device-filters";
import {
    cn,
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Skeleton
} from "@polaris/ui";

export function SimpleDevicePicker({
    ids,
    onChange,
    filter,
    rooms,
    single,
    max,
    disabled
}: {
    ids: readonly string[];
    onChange: (ids: string[], devices: DeviceView[]) => void;
    filter: DeviceFilter;
    rooms: readonly RoomView[];
    /** One device only: picking it closes the list. */
    single?: boolean;
    max: number;
    disabled?: boolean;
}) {
    const t = usePlacesT();
    const known = useDevices();
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [items, setItems] = useState<DeviceView[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const [picked, setPicked] = useState<string[]>([]);

    const load = async (cursor: string | null, alive: () => boolean) => {
        setFailed(false);
        try {
            const page = await loadDevices({
                placeId: known.placeId,
                query: query.trim(),
                cursor,
                filter
            });
            if (!alive()) return;
            known.remember(page.items);
            setItems((before) => (cursor && before ? [...before, ...page.items] : page.items));
            setNext(page.next);
        } catch {
            if (alive()) setFailed(true);
        }
    };

    useEffect(() => {
        if (!open) return;
        let live = true;
        const timer = setTimeout(() => void load(null, () => live), query ? 200 : 0);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [open, query, filter]);

    const start = () => {
        setPicked([...ids]);
        setQuery("");
        setItems(null);
        setOpen(true);
    };
    const finish = (chosen: string[]) => {
        setOpen(false);
        onChange(
            chosen,
            chosen.flatMap((id) => known.byId.get(id) ?? [])
        );
    };
    const toggle = (id: string) => {
        if (single) return finish([id]);
        setPicked((before) =>
            before.includes(id)
                ? before.filter((entry) => entry !== id)
                : before.length < max
                  ? [...before, id]
                  : before
        );
    };

    const roomName = new Map(rooms.map((room) => [room.id, room.name]));
    const groups = new Map<string, DeviceView[]>();
    for (const device of items ?? []) {
        const name = roomName.get(device.roomId ?? "") ?? t("automations.simple.noRoom");
        groups.set(name, [...(groups.get(name) ?? []), device]);
    }

    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            {ids.map((id) => {
                const device = known.byId.get(id);
                const name = device
                    ? deviceLabel(device)
                    : known.gone.has(id)
                      ? t("automations.simple.goneDevice")
                      : "";
                return (
                    <span
                        key={id}
                        className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border px-2 py-1 text-sm"
                        title={name}
                    >
                        <DeviceIcon kind={device?.kind ?? ""} className="size-4 shrink-0" />
                        <span className="truncate">{name}</span>
                    </span>
                );
            })}
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={start}>
                <Plus aria-hidden="true" />
                {ids.length
                    ? t("automations.simple.changeDevices")
                    : single
                      ? t("automations.simple.chooseDevice")
                      : t("automations.simple.chooseDevices")}
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-w-md">
                    <div className="flex min-w-0 flex-col gap-3">
                        <DialogHeader>
                            <DialogTitle>
                                {single
                                    ? t("automations.simple.chooseDevice")
                                    : t("automations.simple.chooseDevices")}
                            </DialogTitle>
                        </DialogHeader>
                        <Input
                            type="search"
                            value={query}
                            aria-label={t("automations.simple.searchDevices")}
                            placeholder={t("automations.simple.searchDevices")}
                            onChange={(event) => setQuery(event.target.value)}
                        />
                        <div className="flex max-h-[50dvh] min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain">
                            {failed ? (
                                <div role="alert" className="flex items-center gap-2 text-sm">
                                    <span>{t("automations.simple.loadFailed")}</span>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        onClick={() => void load(null, () => true)}
                                    >
                                        {t("automations.simple.retry")}
                                    </Button>
                                </div>
                            ) : items === null ? (
                                <Skeleton className="h-24 w-full" />
                            ) : items.length === 0 ? (
                                <p className="py-3 text-center text-sm text-muted-foreground">
                                    {t("automations.simple.noDevices")}
                                </p>
                            ) : (
                                [...groups].map(([room, devices]) => (
                                    <section key={room} className="flex flex-col gap-1">
                                        <h3 className="text-xs font-semibold uppercase text-muted-foreground">
                                            {room}
                                        </h3>
                                        {devices.map((device) => {
                                            const on = (single ? ids : picked).includes(device.id);
                                            return (
                                                <button
                                                    key={device.id}
                                                    type="button"
                                                    aria-pressed={on}
                                                    onClick={() => toggle(device.id)}
                                                    className={cn(
                                                        "flex min-w-0 items-center gap-3 rounded-md border px-3 py-2 text-start text-sm",
                                                        on
                                                            ? "border-primary bg-muted"
                                                            : "border-border hover:bg-muted"
                                                    )}
                                                >
                                                    <DeviceIcon
                                                        kind={device.kind}
                                                        className="size-5 shrink-0"
                                                    />
                                                    <span className="min-w-0 flex-1 truncate">
                                                        {deviceLabel(device)}
                                                    </span>
                                                    {on ? (
                                                        <Check
                                                            className="size-4 shrink-0"
                                                            aria-hidden="true"
                                                        />
                                                    ) : null}
                                                </button>
                                            );
                                        })}
                                    </section>
                                ))
                            )}
                            {next ? (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void load(next, () => true)}
                                >
                                    {t("automations.simple.more")}
                                </Button>
                            ) : null}
                        </div>
                        {single ? null : (
                            <DialogFooter>
                                <Button type="button" onClick={() => finish(picked)}>
                                    {t("automations.simple.done")}
                                </Button>
                            </DialogFooter>
                        )}
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
