"use client";

/**
 * Router > Tools (/router/tools): what WinBox keeps under Tools, run from a
 * MikroTik router - ping, traceroute, live interface traffic, torch and Wake on
 * LAN. The frame paints at once; only a panel waiting on the router shows
 * progress. Nothing runs until the reader asks, except traffic, which reads
 * while its panel is open and stops when the tab is hidden.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { Wrench } from "lucide-react";
import { PingPanel } from "./ping-panel";
import { WakePanel } from "./wake-panel";
import { TorchPanel } from "./torch-panel";
import { TracePanel } from "./trace-panel";
import { ReadFailure } from "../read-failure";
import { TrafficPanel } from "./traffic-panel";
import * as equipment from "../equipment/actions";
import { useEffect, useMemo, useState } from "react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useTranslations } from "@/components/i18n/i18n-provider";

const LAST_ROUTER = "polaris.router.tools.router";

type Panel = "ping" | "traceroute" | "traffic" | "torch" | "wake";

function remembered(): string {
    try {
        return window.localStorage.getItem(LAST_ROUTER) ?? "";
    } catch {
        return "";
    }
}

export function ToolsSection() {
    const t = useTranslations("router");
    const list = useVpnRead("router:equipment", equipment.listEquipmentAction, t("errors.generic"));
    const routers = useMemo(
        () => (list.data?.items ?? []).filter((one) => one.kind === "routeros"),
        [list.data]
    );
    const [chosen, setChosen] = useState("");
    const [last, setLast] = useState("");
    useEffect(() => setLast(remembered()), []);
    const known = list.data !== null;
    const routerId = known
        ? (routers.find((one) => one.id === chosen)?.id ??
          routers.find((one) => one.id === last)?.id ??
          routers[0]?.id ??
          null)
        : null;
    useEffect(() => {
        if (!routerId) return;
        try {
            window.localStorage.setItem(LAST_ROUTER, routerId);
        } catch {
            // A browser that keeps nothing asks for the first router every time.
        }
    }, [routerId]);

    if (list.error !== null && list.data === null)
        return <ReadFailure error={list.error} onRetry={list.reload} />;
    if (known && routerId === null)
        return (
            <ui.EmptyState
                icon={<Wrench className="size-5" aria-hidden />}
                title={t("tools.noRouter")}
                description={t("tools.noRouterBody")}
                action={
                    <ui.Button size="sm" asChild>
                        <Link href="/router/equipment">{t("tools.goEquipment")}</Link>
                    </ui.Button>
                }
            />
        );
    return (
        <Tools
            key={routerId ?? "pending"}
            routerId={routerId}
            routers={routers.map((one) => ({ value: one.id, label: one.name }))}
            onRouter={setChosen}
        />
    );
}

function Tools({
    routerId,
    routers,
    onRouter
}: {
    /** Null until the list of routers is known; the frame draws regardless. */
    routerId: string | null;
    routers: readonly { value: string; label: string }[];
    onRouter: (id: string) => void;
}) {
    const t = useTranslations("router");
    const [panel, setPanel] = useState<Panel>("ping");
    const sources = useVpnRead(
        `router:tools:sources:${routerId ?? ""}`,
        () => (routerId ? actions.readSourcesAction(routerId) : Promise.resolve({ error: "" })),
        t("errors.generic")
    );
    const interfaces = sources.data?.interfaces ?? [];
    const addresses = sources.data?.addresses ?? [];

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <p className="min-w-0 text-sm text-muted-foreground">{t("tools.intro")}</p>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                {routers.length > 1 && routerId ? (
                    <ui.Select
                        aria-label={t("tools.router")}
                        value={routerId}
                        onValueChange={onRouter}
                        options={[...routers]}
                        className="w-44"
                    />
                ) : null}
                <ui.SegmentedControl<Panel>
                    size="sm"
                    aria-label={t("tools.panels.label")}
                    value={panel}
                    onValueChange={setPanel}
                    options={[
                        { value: "ping", label: t("tools.panels.ping") },
                        { value: "traceroute", label: t("tools.panels.traceroute") },
                        { value: "traffic", label: t("tools.panels.traffic") },
                        { value: "torch", label: t("tools.panels.torch") },
                        { value: "wake", label: t("tools.panels.wake") }
                    ]}
                />
            </div>
            {sources.error !== null && sources.data === null ? (
                <ReadFailure error={sources.error} onRetry={sources.reload} />
            ) : null}
            {routerId === null ? (
                <ui.Skeleton className="h-40 w-full" />
            ) : panel === "ping" ? (
                <PingPanel routerId={routerId} interfaces={interfaces} addresses={addresses} />
            ) : panel === "traceroute" ? (
                <TracePanel routerId={routerId} interfaces={interfaces} addresses={addresses} />
            ) : panel === "traffic" ? (
                <TrafficPanel routerId={routerId} interfaces={interfaces} />
            ) : panel === "torch" ? (
                <TorchPanel routerId={routerId} interfaces={interfaces} />
            ) : (
                <WakePanel routerId={routerId} />
            )}
        </div>
    );
}
