"use client";

/**
 * The router a page of /router/equipment/<id> is about: its list entry, which
 * is cached and so paints at once, and its live reading, read again every half
 * minute while the tab is in view. Every section reads it from here, so moving
 * between them neither asks the router twice nor blanks what is already shown.
 */

import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { EquipmentSummary } from "@/lib/router/equipment/schema";
import type { RosStatus } from "@/lib/router/equipment/routeros";
import type { EquipmentReading } from "@/lib/router/equipment/service";
import * as actions from "./actions";

/** How often the router is read again while the page is in view. */
const REFRESH_MS = 30_000;

interface Device {
    readonly routerId: string;
    /** Null until the list answers, and when this id is not in it. */
    readonly item: EquipmentSummary | null;
    /** The list answered and this id is not in it. */
    readonly missing: boolean;
    /** The router's state; null until it answers, or when it does not. */
    readonly status: RosStatus | null;
    /** Why the router could not be read, in words. */
    readonly message: string | null;
    readonly loading: boolean;
    readonly reload: () => void;
}

const DeviceContext = createContext<Device | null>(null);

export function useRouterDevice(): Device {
    const device = useContext(DeviceContext);
    if (!device) throw new Error("useRouterDevice needs a RouterDeviceProvider");
    return device;
}

type ReadingAnswer = { error: string } | { error?: undefined; reading: EquipmentReading; message: string | null };

export function RouterDeviceProvider({
    routerId,
    children
}: {
    routerId: string;
    children: ReactNode;
}) {
    const t = useTranslations("router");
    const list = useVpnRead("router:equipment", actions.listEquipmentAction, t("errors.generic"));
    const read = useVpnRead<{ reading: EquipmentReading; message: string | null }>(
        `router:equipment:reading:${routerId}`,
        async () => {
            const response = await fetch(`/api/router/equipment/${encodeURIComponent(routerId)}`, {
                cache: "no-store"
            });
            return (await response.json()) as ReadingAnswer;
        },
        t("errors.generic")
    );
    const poll = read.poll;
    useEffect(() => {
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") poll();
        }, REFRESH_MS);
        return () => clearInterval(timer);
    }, [poll]);
    const reading = read.data?.reading ?? null;
    const status = reading?.ok && reading.reading.kind === "routeros" ? reading.reading.status : null;
    const items = list.data?.items ?? null;
    const item = items?.find((one) => one.id === routerId) ?? null;
    const reload = read.reload;
    const value = useMemo<Device>(
        () => ({
            routerId,
            item,
            missing: items !== null && list.confirmed && item === null,
            status,
            message: read.error ?? read.data?.message ?? null,
            loading: !read.confirmed,
            reload
        }),
        [routerId, item, items, list.confirmed, status, read.error, read.data, read.confirmed, reload]
    );
    return <DeviceContext.Provider value={value}>{children}</DeviceContext.Provider>;
}
