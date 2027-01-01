"use client";

/**
 * One server, opened.
 *
 * A server carries as much as a container does - what it is running, what that is
 * costing it, how to reach it, what removing it would take with it - and a dialog
 * over the table was never the place for it: half of that could not fit, and none
 * of it had an address anybody could send.
 *
 * The page paints from what is already known (name, address, auth, location) and
 * everything that needs the machine arrives after: whether it answers, what is
 * eating it, and its load over time. So a server that is off still opens, and says
 * so, rather than hanging on a shell that will not connect.
 */

import { MAXIMIZED_DIALOG, useTerminalLayout } from "@/lib/use-terminal-layout";
import Link from "next/link";
import { LOCAL_SERVER_ID } from "@polaris/core";
import { useState } from "react";
import { EdgePanel } from "../edge-panel";
import { OverloadPanel } from "../overload-panel";
import { EmptyingPanel } from "../emptying-panel";
import { SharedHostPanel } from "../shared-host-panel";
import { ServerGpu } from "../server-gpu";
import { ServerUsage } from "../server-usage";
import { ServerStorage } from "../server-storage";
import { ServerWorkload } from "./server-workload";
import { environmentWords } from "../environment-meta";
import { usePolarContext } from "@/components/polar/polar-state";
import { PolarHere } from "@/components/polar/polar-here";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ServerMetrics } from "@/lib/server-probe";
import { ServerSshKeys } from "../server-ssh-keys";
import { ServerNotesPanel } from "../server-notes-panel";
import { ServerInsightsPanel } from "../insights/server-insights-panel";
import { ServerTemplatesPanel } from "./server-templates-panel";
import { useRouter, useSearchParams } from "next/navigation";
import { RemoveServerDialog } from "../remove-server-dialog";
import { useFindServer } from "../use-find-server";
import { useLiveResource } from "@/components/use-live-resource";
import { ServerTerminals } from "@/app/(app)/apps/servers/server-terminals";
import type { ServerRow, ServerStatus, ServerStatusPayload } from "../types";
import { EnvironmentDialog, type EnvironmentTarget } from "../environment-dialog";
import { CONSUMPTION_METRICS, MetricsHistory } from "@/components/metrics-history";
import { ArrowLeft, Boxes, FolderOpen, MapPin, SquareTerminal, Trash2 } from "lucide-react";
import { Connect, LocalNote, LocalPathPanel, Reachability, RenameForm } from "../server-panels";
import {
    Badge,
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    ScrollRow
} from "@polaris/ui";

/** The same cadence the table polls at - a server going down is worth noticing
 *  while its own page is open. */
const STATUS_POLL_MS = 30_000;

const TABS = [
    { id: "overview" },
    // What the Storage figure on the overview is actually made of. Only for the
    // machine Polaris runs on: it is the one it can reach through its own daemon
    // to say what is on the disk, let alone take anything off it.
    { id: "storage", needsLocal: true },
    { id: "connection" },
    // Who can sign in to it with a key. Read over Polaris's own connection, so
    // only a registered server has one to read it over.
    { id: "keys", needsHost: true },
    // Only a registered server has an id to hang a history on: the box Polaris
    // runs on has no Host row until it is enrolled.
    { id: "notes", needsHost: true },
    // Checked and fixed over the server's SSH login, so only where there is one.
    { id: "templates", needsHost: true }
] as const;

type TabId = (typeof TABS)[number]["id"];

/** The tab a link can point at, so "where did the room go" is an address rather
 *  than a click somebody has to be told to make. */
function tabFromQuery(value: string | null): TabId | null {
    return TABS.some((tab) => tab.id === value) ? (value as TabId) : null;
}

export function ServerDetail({
    server,
    connectionId,
    metricsId,
    machineName,
    initialUsage,
    protectedBy = []
}: {
    server: ServerRow;
    /** What the box calls itself, resolved on the server so the line under the
     *  name is complete on the first paint rather than growing a clause a
     *  moment later. The live payload replaces it if the engine disagrees. */
    machineName: string;
    /** How the Containers app reaches this machine's engine, so its containers can
     *  be listed and linked. */
    connectionId: string;
    /** How its load history is addressed. The machine Polaris runs on is measured
     *  directly rather than over SSH to itself, so it is `local` even when it also
     *  has a server row. */
    metricsId: string;
    /** The reading the server already had of this machine, for the first paint. */
    initialUsage?: { at: number; value: ServerMetrics };
    /** The UPSes that shut this machine down on a power cut; they live in Places. */
    protectedBy?: { id: string; name: string }[];
}) {
    const t = useTranslations("servers");
    const tc = useTranslations("components");
    const router = useRouter();
    const findServer = useFindServer();
    const terminalLayout = useTerminalLayout();
    const query = useSearchParams();
    const [tab, setTab] = useState<TabId>(() => tabFromQuery(query.get("tab")) ?? "overview");
    const [shellOpen, setShellOpen] = useState(false);
    const [asRoot, setAsRoot] = useState(false);
    const [location, setLocation] = useState<EnvironmentTarget | null>(null);
    const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
    usePolarContext({ record: { kind: "server", id: server.id, name: server.name } });

    const { data: live } = useLiveResource<ServerStatusPayload>({
        url: "/api/servers/status",
        cacheKey: "servers.status",
        intervalMs: STATUS_POLL_MS,
        select: (body) => body as ServerStatusPayload
    });
    const status: ServerStatus | null =
        live?.servers.find((entry) => entry.id === server.id) ?? null;
    // Only a machine that answered with a refusal or a timeout is treated as down;
    // one that has not been probed yet keeps its actions.
    const down = status?.state === "down";
    const meta = environmentWords(tc, server.environment);
    // How to reach it, said once: the paragraph under the name draws it, and the
    // same string is what the tooltip hands back when that paragraph clips.
    const reach =
        server.kind === "local"
            ? t("detail.localReach", { name: live?.machineName ?? machineName })
            : `${server.detail}@${server.address}${server.port ? `:${server.port}` : ""}`;

    return (
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <Link
                        data-swipe-back
                        href="/apps/servers"
                        className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                        <ArrowLeft className="size-3" /> {t("list.heading")}
                    </Link>
                    <h1
                        title={server.name}
                        className="mt-1 flex flex-wrap items-center gap-2 truncate text-[1.0625rem] font-semibold tracking-tight"
                    >
                        {server.name}
                        {server.kind === "local" ? (
                            <Badge variant="primary">{t("list.thisMachine")}</Badge>
                        ) : null}
                        {server.sudo ? <Badge variant="warning">{t("list.root")}</Badge> : null}
                    </h1>
                    <p
                        title={server.os ? `${reach} - ${server.os}` : reach}
                        className="truncate text-sm text-muted-foreground"
                    >
                        {reach}
                        {server.os ? (
                            <span className="ms-1.5 border-s border-border ps-1.5">
                                {server.os}
                            </span>
                        ) : null}
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-1">
                    <PolarHere about={{ kind: "server", id: server.id, name: server.name }} />
                    <Button asChild variant="ghost" size="sm">
                        <Link href={`/apps/containers?c=${encodeURIComponent(connectionId)}`}>
                            <Boxes className="size-4" /> {t("detail.containers")}
                        </Link>
                    </Button>
                    {server.hostId ? (
                        <>
                            <Button
                                variant="ghost"
                                size="sm"
                                disabled={down}
                                title={down ? t("list.notAnsweringSsh") : t("list.shell")}
                                onClick={() => setShellOpen(true)}
                            >
                                <SquareTerminal className="size-4" /> {t("detail.shell")}
                            </Button>
                            <Button asChild variant="ghost" size="sm" disabled={down}>
                                <Link href={`/drive?c=host:${server.hostId}`}>
                                    <FolderOpen className="size-4" /> {t("storage.files")}
                                </Link>
                            </Button>
                        </>
                    ) : null}
                </div>
            </div>

            <ScrollRow className="no-scrollbar flex gap-1 border-b border-border/60">
                {TABS.filter(
                    (entry) =>
                        (!("needsHost" in entry) || server.hostId) &&
                        (!("needsLocal" in entry) || server.kind === "local")
                ).map((entry) => (
                    <button
                        key={entry.id}
                        type="button"
                        onClick={() => setTab(entry.id)}
                        aria-current={tab === entry.id ? "page" : undefined}
                        className={cn(
                            "-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-1.5 text-sm transition-colors",
                            tab === entry.id
                                ? "border-primary font-medium text-foreground"
                                : "border-transparent text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {t(`detail.tabs.${entry.id}`)}
                    </button>
                ))}
            </ScrollRow>

            {tab === "notes" && server.hostId ? (
                <ServerNotesPanel hostId={server.hostId} />
            ) : tab === "keys" && server.hostId ? (
                <ServerSshKeys hostId={server.hostId} />
            ) : tab === "templates" && server.hostId ? (
                <ServerTemplatesPanel
                    hostId={server.hostId}
                    serverName={server.name}
                    root={server.sudo || server.detail === "root"}
                />
            ) : tab === "storage" && server.kind === "local" ? (
                <ServerStorage />
            ) : tab === "overview" ? (
                <div className="flex flex-col gap-5">
                    <Reachability server={server} status={status} />

                    {protectedBy.length > 0 ? (
                        <p className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
                            {t("ups.protectedBy")}
                            {protectedBy.map((ups) => (
                                <Link
                                    key={ups.id}
                                    href={`/places/ups/${ups.id}`}
                                    className="min-w-0 truncate text-foreground hover:underline"
                                >
                                    {ups.name}
                                </Link>
                            ))}
                        </p>
                    ) : null}

                    {/* Only where there is a machine to ask. The box Polaris runs
                        on is already as near as anything gets. */}
                    {server.kind === "local" ? null : <LocalPathPanel server={server} />}

                    {/* Whether a domain pointed at this machine is served by this
                        machine - which is the difference between an app that keeps
                        answering while Polaris is off and one that does not. Only
                        for a server that is not the box Polaris is running on:
                        that one's edge is the one this page is being served
                        through. */}
                    {server.kind !== "local" && server.hostId ? (
                        <EdgePanel hostId={server.hostId} />
                    ) : null}

                    {/* Whether one of its services can take it down. For every
                        server, this one included. */}
                    {server.kind === "local" || server.hostId ? (
                        <OverloadPanel
                            server={
                                server.kind === "local" ? LOCAL_SERVER_ID : (server.hostId ?? "")
                            }
                        />
                    ) : null}

                    {/* Moving everything off it, before repairing it or letting it go. */}
                    {server.kind === "local" || server.hostId ? (
                        <EmptyingPanel
                            server={
                                server.kind === "local" ? LOCAL_SERVER_ID : (server.hostId ?? "")
                            }
                            isLocal={server.kind === "local"}
                        />
                    ) : null}

                    {/* What a clean-up may remove there. Only for a server reached
                        over SSH: this machine's own clean-up never goes beyond
                        images and build cache. */}
                    {server.kind !== "local" && server.hostId ? (
                        <SharedHostPanel hostId={server.hostId} />
                    ) : null}

                    {/* The whole machine, including everything that is not a
                        container. It needs a login on the box, so it is offered
                        only where there is one. */}
                    {server.hostId ? (
                        <ServerUsage
                            key={server.hostId}
                            hostId={server.hostId}
                            initial={initialUsage}
                        />
                    ) : null}

                    <ServerWorkload connectionId={connectionId} />

                    {/* Its NVIDIA cards, read by the collector beside its load.
                        One line where it has none. */}
                    <ServerGpu metricsId={metricsId} />

                    {/* The local models Polar answers with are managed in Polar. */}
                    {server.kind === "local" || server.hostId ? (
                        <p className="text-xs text-muted-foreground">
                            {t("detail.modelsInPolar")}{" "}
                            <Link
                                href={`/polar/settings/local-models?server=${encodeURIComponent(
                                    server.kind === "local" ? LOCAL_SERVER_ID : server.hostId!
                                )}&tab=install`}
                                className="underline underline-offset-2"
                            >
                                {t("detail.modelsInPolarOpen")}
                            </Link>
                        </p>
                    ) : null}

                    <section className="flex flex-col gap-1">
                        <h2 className="text-sm font-medium">{t("detail.load")}</h2>
                        <MetricsHistory
                            endpoint={`/api/watch/hosts/${encodeURIComponent(metricsId)}/metrics/history`}
                            live={`/api/watch/hosts/${encodeURIComponent(metricsId)}/metrics/stream`}
                            metrics={CONSUMPTION_METRICS}
                        />
                        <p className="text-xs text-muted-foreground">
                            {t("detail.loadHint")}{" "}
                            {/* The Storage figure is the one people arrive at with a
                                question the chart cannot answer: 89 GB of what. */}
                            {server.kind === "local" ? (
                                <button
                                    type="button"
                                    onClick={() => setTab("storage")}
                                    className="text-primary hover:underline"
                                >
                                    {t("detail.seeDisk")}
                                </button>
                            ) : null}
                        </p>
                    </section>

                    {/* Read from the same hourly history as the chart above, so
                        it needs nothing of the machine and works while it is off. */}
                    <section className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-sm font-medium">{t("insights.heading")}</h2>
                            <Link
                                href={`/apps/servers/compare?ids=${encodeURIComponent(server.id)}`}
                                className="ms-auto text-xs text-primary hover:underline"
                            >
                                {t("compare.withOthers")}
                            </Link>
                        </div>
                        <ServerInsightsPanel servers={[{ id: server.id, name: server.name }]} />
                    </section>
                </div>
            ) : (
                <div className="flex flex-col gap-5">
                    <RenameForm server={server} onRenamed={() => router.refresh()} />

                    <section className="flex flex-col gap-2">
                        <h2 className="text-sm font-medium">{t("list.columns.location")}</h2>
                        <div className="flex items-center gap-2">
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() =>
                                    setLocation({
                                        hostId: server.kind === "host" ? server.id : null,
                                        name: server.name,
                                        current: server.environment,
                                        wildcardDomain: server.wildcardDomain,
                                        suggested: server.suggested,
                                        confirmed: server.confirmed
                                    })
                                }
                            >
                                <MapPin className="size-3.5" />
                                {server.environment === "unknown"
                                    ? t("list.setLocation")
                                    : meta.label}
                            </Button>
                            {server.environment !== "unknown" && !server.confirmed ? (
                                <span className="text-xs text-muted-foreground">
                                    {t("list.detected")}
                                </span>
                            ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">{t("detail.locationHint")}</p>
                    </section>

                    <section className="flex flex-col gap-2">
                        <h2 className="text-sm font-medium">{t("detail.reachYourself")}</h2>
                        {server.kind === "local" && !server.hostId ? (
                            <LocalNote />
                        ) : (
                            <Connect server={server} />
                        )}
                    </section>

                    {server.hostId ? (
                        <section className="flex flex-col gap-2">
                            <h2 className="text-sm font-medium">
                                {server.kind === "local"
                                    ? t("list.giveUpLogin")
                                    : t("detail.removeTitle")}
                            </h2>
                            <p className="text-xs text-muted-foreground">
                                {server.kind === "local"
                                    ? t("detail.giveUpHint")
                                    : t("detail.removeHint")}
                            </p>
                            <div>
                                <Button
                                    variant="secondary"
                                    size="sm"
                                    onClick={() =>
                                        setRemoving({ id: server.hostId!, name: server.name })
                                    }
                                >
                                    <Trash2 className="size-3.5" />
                                    {server.kind === "local"
                                        ? t("list.giveUpLogin")
                                        : t("list.remove")}
                                </Button>
                            </div>
                        </section>
                    ) : null}
                </div>
            )}

            <EnvironmentDialog target={location} onClose={() => setLocation(null)} />
            <RemoveServerDialog
                server={removing}
                onClose={() => setRemoving(null)}
                onRemoved={() => router.push("/apps/servers")}
            />

            {/* Mounted only while open, so closing it tears the SSH session down
                rather than leaving one attached in the background. */}
            <Dialog open={shellOpen} onOpenChange={setShellOpen}>
                <DialogContent
                    className={terminalLayout.layout.maximized ? MAXIMIZED_DIALOG : "max-w-3xl"}
                >
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            {server.name}
                            {asRoot ? <Badge variant="warning">root</Badge> : null}
                        </DialogTitle>
                    </DialogHeader>
                    {server.sudo ? (
                        <DialogFooter>
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setAsRoot((current) => !current)}
                            >
                                {asRoot
                                    ? t("shell.backTo", { login: server.detail })
                                    : t("shell.openAsRoot")}
                            </Button>
                        </DialogFooter>
                    ) : null}
                    {shellOpen ? (
                        <ServerTerminals
                            key={asRoot ? "root" : "login"}
                            hostId={server.hostId ?? server.id}
                            asRoot={asRoot}
                            login={server.detail}
                            address={server.address}
                            machine={server.name}
                            maximize={{
                                on: terminalLayout.layout.maximized,
                                set: (on) => terminalLayout.change({ maximized: on })
                            }}
                            findServer={() => findServer(server.hostId ?? server.id)}
                        />
                    ) : null}
                </DialogContent>
            </Dialog>
        </div>
    );
}
