"use client";

/**
 * One TV's remote and nothing else: no sidebar, no header, the whole screen of a
 * phone or a tablet. Its address is stable, so it can be bookmarked or put on a
 * home screen.
 */

import { ArrowLeft } from "lucide-react";
import { TvRemote } from "./tv-remote";
import { hostUi } from "@polaris/app-host/client";
import { controlReason } from "./device-switch";
import { useLentActions } from "./lent-actions";
import { operateRemote, readRemote } from "./remote-requests";
import { useDeviceAct } from "./use-device-act";
import { usePlacesT } from "../use-places-t";
import { useCallback, useEffect, useState } from "react";
import {
    buttonVariants,
    clearWindowControls,
    cn,
    pollWhileVisible,
    windowControlsBand
} from "@polaris/ui";
import type { DeviceAction, DeviceCommand, DeviceView } from "../../lib/device-kinds";

/** How often the TV's state is read again while the remote is on screen. */
const REFRESH_MS = 15_000;

export function TvRemoteScreen({
    initial,
    canControl: resident
}: {
    initial: DeviceView;
    canControl: boolean;
}) {
    const t = usePlacesT();
    const canControl = useLentActions(initial.id).includes("operate") || resident;
    const [device, setDevice] = useState(initial);
    const [error, setError] = useState("");
    const update = useCallback(
        (change: (entry: DeviceView) => DeviceView) => setDevice(change),
        []
    );
    const resync = useCallback(() => {
        void readRemote(initial.id)
            .then(setDevice)
            .catch(() => undefined);
    }, [initial.id]);
    const { act } = useDeviceAct({ update, setError, resync, operate: operateRemote });
    useEffect(() => pollWhileVisible(resync, REFRESH_MS), [resync]);

    // Put on a home screen from here, it opens here rather than at the dashboard.
    useEffect(() => {
        const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
        if (!link) return;
        const before = link.getAttribute("href");
        const credentials = link.getAttribute("crossorigin");
        link.setAttribute("crossorigin", "use-credentials");
        link.setAttribute(
            "href",
            `/api/home/devices/${encodeURIComponent(initial.id)}/remote-manifest`
        );
        return () => {
            if (before) link.setAttribute("href", before);
            if (credentials === null) link.removeAttribute("crossorigin");
            else link.setAttribute("crossorigin", credentials);
        };
    }, [initial.id]);

    const onAct = (action: DeviceAction, command?: DeviceCommand) => act(device, action, command);

    return (
        <div
            className={clearWindowControls(
                "fixed inset-0 z-40 overflow-y-auto overscroll-contain bg-background pb-[max(1rem,env(safe-area-inset-bottom))] px-[max(1rem,env(safe-area-inset-left),env(safe-area-inset-right))] pt-[max(0.5rem,env(safe-area-inset-top))] select-none"
            )}
        >
            <div aria-hidden className={windowControlsBand("bg-background")} />
            <div className="mx-auto flex min-h-full w-full max-w-md flex-col gap-3 landscape:max-lg:max-w-3xl">
                <header className="flex min-w-0 items-center gap-2">
                    <a
                        href={`/places/devices?device=${encodeURIComponent(device.id)}`}
                        aria-label={t("devicePanel.tv.back")}
                        title={t("devicePanel.tv.back")}
                        className={cn(
                            buttonVariants({ variant: "ghost", size: "icon" }),
                            "shrink-0"
                        )}
                    >
                        <ArrowLeft className="size-5 rtl:rotate-180" />
                    </a>
                    <h1
                        className="min-w-0 flex-1 truncate text-base font-medium"
                        title={device.name}
                    >
                        {device.name}
                    </h1>
                </header>
                {error && (
                    <p role="alert" className="text-center text-sm text-danger">
                        {error}
                    </p>
                )}
                <TvRemote
                    device={device}
                    canControl={canControl}
                    onAct={onAct}
                    large
                    escapeBack
                    className="my-auto"
                    polaris={
                        <hostUi.tvShow.PlaceTvOpen
                            deviceId={device.id}
                            large
                            disabled={controlReason(device, canControl, t) !== ""}
                            onOpen={() =>
                                void onAct("launch", { action: "launch", app: "Polaris TV" })
                            }
                        />
                    }
                />
                {/* This screen or a file, on the Polaris TV this television runs. */}
                <div className="flex justify-center">
                    <hostUi.tvShow.PlaceTvShow deviceId={device.id} />
                </div>
                <p className="hidden text-center text-xs text-muted-foreground lg:block">
                    {t("devicePanel.tv.shortcuts")}
                </p>
            </div>
        </div>
    );
}
