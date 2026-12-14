"use client";

/**
 * Every route a saved camera has and how each one is doing right now, under
 * the route picked in its settings. The picked one is the preferred route; the
 * others are what Polaris falls back to, measured live while this is open.
 */

import { usePlacesT } from "../use-places-t";
import { Badge, Skeleton } from "@polaris/ui";
import type { PlacesTranslator } from "../../lib/i18n";
import { routeLabel, useCameraRoutes } from "../use-camera-routes";
import type { RouteState, RouteView } from "../../lib/camera-routes";

const TONE: Record<RouteState, "success" | "neutral" | "danger" | "warning"> = {
    active: "success",
    standby: "neutral",
    untested: "neutral",
    down: "danger",
    unavailable: "warning"
};

/** The measurements worth a glance, joined into one line. */
function metrics(t: PlacesTranslator, route: RouteView): string {
    const { latencyMs, bitrateKbps, droppedRatio, height } = route.quality;
    return [
        latencyMs !== null ? t("cameraRoutes.latency", { ms: Math.round(latencyMs) }) : null,
        bitrateKbps ? t("cameraRoutes.bitrate", { kbps: bitrateKbps }) : null,
        height ? t("cameraRoutes.resolution", { height }) : null,
        droppedRatio ? t("cameraRoutes.dropped", { percent: Math.round(droppedRatio * 100) }) : null
    ]
        .filter(Boolean)
        .join(" - ");
}

export function CameraRoutes({ cameraId }: { cameraId: string }) {
    const t = usePlacesT();
    const { status, failed } = useCameraRoutes(cameraId, { enabled: true });

    return (
        <div className="flex flex-col gap-2">
            <p className="text-[0.75rem] font-medium text-foreground">{t("cameraRoutes.title")}</p>
            <p className="text-[0.75rem] leading-relaxed text-muted-foreground">
                {t("cameraRoutes.hint")}
            </p>
            {status ? (
                <ul className="flex flex-col gap-1.5">
                    {status.routes.map((route) => {
                        const line = metrics(t, route);
                        const label = routeLabel(t, route);
                        return (
                            <li
                                key={route.id}
                                className="flex flex-col gap-1 rounded-md border border-border px-3 py-2"
                            >
                                <div className="flex flex-wrap items-center gap-2">
                                    <span
                                        className="min-w-0 flex-1 truncate text-[0.8125rem] text-foreground"
                                        title={label}
                                    >
                                        {label}
                                    </span>
                                    {route.preferred ? (
                                        <Badge variant="neutral">
                                            {t("cameraRoutes.preferred")}
                                        </Badge>
                                    ) : null}
                                    <Badge variant={TONE[route.state]}>
                                        {t(`cameraRoutes.states.${route.state}`)}
                                    </Badge>
                                </div>
                                {route.unavailable ? (
                                    <p className="text-[0.75rem] leading-relaxed text-muted-foreground">
                                        {t(`cameraRoutes.unavailable.${route.unavailable}`)}
                                    </p>
                                ) : line ? (
                                    <p className="text-[0.75rem] text-muted-foreground">{line}</p>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            ) : failed ? (
                <p className="text-[0.75rem] text-muted-foreground">{t("cameraRoutes.failed")}</p>
            ) : (
                <div
                    className="flex flex-col gap-1.5"
                    aria-busy="true"
                    aria-label={t("cameraRoutes.loading")}
                >
                    <Skeleton className="h-12 w-full" />
                    <Skeleton className="h-12 w-full" />
                </div>
            )}
        </div>
    );
}
