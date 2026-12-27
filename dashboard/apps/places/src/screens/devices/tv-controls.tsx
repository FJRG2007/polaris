"use client";

/**
 * A television in a list and in its panel: power, the remote (`tv-remote`), the
 * way to the full-screen one, this screen or a file shown on it through Polaris
 * TV, and what it says it is doing.
 *
 * Every button is a key press (`tv-kinds`) sent the way an automation's would be,
 * so what works here works from a rule or a deck button.
 */

import { Smartphone } from "lucide-react";
import { TvRemote, type RemoteAct } from "./tv-remote";
import { NowPlayingCard } from "./now-playing-card";
import { usePlacesT } from "../use-places-t";
import * as kinds from "../../lib/device-kinds";
import { buttonVariants, cn } from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import { DeviceSwitch, controlReason } from "./device-switch";
import type { DeviceAction, DeviceView } from "../../lib/device-kinds";

const { PlaceTvShow, PlaceTvOpen } = hostUi.tvShow;

export function TvControls({
    device,
    canControl,
    busy,
    onAct,
    detailed = false,
    className
}: {
    device: DeviceView;
    canControl: boolean;
    busy: DeviceAction | null;
    onAct: RemoteAct;
    detailed?: boolean;
    className?: string;
}) {
    const t = usePlacesT();
    const power = (
        <DeviceSwitch device={device} canControl={canControl} busy={busy !== null} onAct={onAct} />
    );
    if (!detailed) return <div className={className}>{power}</div>;

    const hidden: readonly string[] = [kinds.TV_PROPERTY.muted, kinds.TV_PROPERTY.keys];
    const readings = (device.profile?.properties ?? []).filter(
        (entry) => entry.readable && !entry.writable && !hidden.includes(entry.id)
    );

    return (
        // The remote's own power key switches it here: a second switch above it
        // would be two buttons for the same thing.
        <div className={cn("flex min-w-0 flex-col gap-4", className)}>
            {canControl && <NowPlayingCard deviceId={device.id} />}
            <a
                href={`/wall/remote/${encodeURIComponent(device.id)}`}
                className={cn(buttonVariants({ variant: "primary" }), "w-fit gap-2 self-center")}
            >
                <Smartphone className="size-4" />
                {t("devicePanel.tv.openRemote")}
            </a>
            <TvRemote
                device={device}
                canControl={canControl}
                onAct={onAct}
                polaris={
                    <PlaceTvOpen
                        deviceId={device.id}
                        disabled={controlReason(device, canControl, t) !== ""}
                        onOpen={() => void onAct("launch", { action: "launch", app: "Polaris TV" })}
                    />
                }
            />
            {/* This screen or a file, on the Polaris TV this television runs. */}
            <div className="flex justify-center">
                <PlaceTvShow deviceId={device.id} />
            </div>
            {readings.length > 0 && (
                <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
                    {readings.map((property) => {
                        const label = kinds.propertyLabel(property, t);
                        const value = kinds.profileValueText(property, property.value, t);
                        return (
                            <div key={property.id} className="contents">
                                <dt
                                    className="min-w-0 truncate text-muted-foreground"
                                    title={label}
                                >
                                    {label}
                                </dt>
                                <dd
                                    className="min-w-0 truncate text-end tabular-nums"
                                    title={value}
                                >
                                    {value}
                                </dd>
                            </div>
                        );
                    })}
                </dl>
            )}
        </div>
    );
}
