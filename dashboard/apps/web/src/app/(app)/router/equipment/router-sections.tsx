"use client";

/**
 * What each page of a router shows (one export per route under
 * /router/equipment/<id>). The router's state comes from the shell, so a page that
 * needs the front panel waits on a skeleton of it while the ones that read
 * their own settings (DNS, System, Connections) paint at once.
 */

import { RecommendationsList } from "../recommendations/recommendations-list";
import * as ui from "@polaris/ui";
import { useRouterDevice } from "./router-device";
import { useRouterLines } from "./use-router-lines";
import { RouterStatusView } from "./router-status";
import { PortGrid } from "./port-grid";
import { WanPanel } from "./wan-panel";
import { QueuesPanel } from "./queues-panel";
import { WireguardPanel } from "./wireguard-panel";
import { NetworksPanel } from "./networks-panel";
import { InternetPanel } from "./internet-panel";
import { DnsPanel } from "./dns-panel";
import { SystemPanel } from "./system-panel";
import { ConnectionsPanel } from "./connections-panel";
import { CutNote } from "../port-filter";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** Stands where the front panel will be until the router has answered. */
function PanelSkeleton() {
    return <ui.Skeleton className="h-40 w-full" />;
}

export function OverviewSection() {
    const t = useTranslations("router");
    const { routerId, status } = useRouterDevice();
    const { uses } = useRouterLines(routerId, status);
    if (!status) return <PanelSkeleton />;
    const { up: connected, total } = status.portTotals;
    return (
        <>
            <RouterStatusView status={status} t={t} />
            <RecommendationsList routerId={routerId} />
            <section className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <h3 className="text-sm font-medium">{t("ports")}</h3>
                    <span className="text-xs text-muted-foreground">
                        {t("equipment.portsConnected", { connected, total })}
                    </span>
                    <CutNote shown={status.ports.length} total={total} />
                </div>
                <PortGrid
                    ports={status.ports}
                    roles={uses.roles}
                    vlans={uses.vlans}
                    label={t("ports")}
                    board={status.board}
                />
            </section>
        </>
    );
}

export function InternetSection() {
    const { routerId, status } = useRouterDevice();
    const { wan, lines, uses } = useRouterLines(routerId, status);
    return (
        <>
            {status ? (
                <WanPanel
                    routerId={routerId}
                    status={status}
                    uses={uses}
                    onApplied={(applied) =>
                        wan.set((current) => ({
                            pppoeKept: current?.pppoeKept ?? [],
                            wan: applied,
                            outages: current?.outages ?? [],
                            starlink: current?.starlink ?? []
                        }))
                    }
                />
            ) : (
                <PanelSkeleton />
            )}
            <InternetPanel routerId={routerId} />
            <QueuesPanel routerId={routerId} lines={lines} />
            <WireguardPanel routerId={routerId} />
        </>
    );
}

export function NetworksSection() {
    const { routerId, status } = useRouterDevice();
    const { networks, lines } = useRouterLines(routerId, status);
    if (!status) return <PanelSkeleton />;
    return (
        <NetworksPanel
            routerId={routerId}
            ports={status.ports}
            board={status.board}
            lines={lines}
            onApplied={(plan) =>
                networks.set((now) => ({ passwordsKept: now?.passwordsKept ?? [], plan }))
            }
        />
    );
}

export function DnsSection() {
    return <DnsPanel routerId={useRouterDevice().routerId} />;
}

export function SystemSection() {
    return <SystemPanel routerId={useRouterDevice().routerId} />;
}

export function ConnectionsSection() {
    return <ConnectionsPanel routerId={useRouterDevice().routerId} />;
}
