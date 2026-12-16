"use client";

/**
 * The router, the access points and switches it manages natively, and the
 * UniFi controller when the operator still runs one - each with its live
 * state: the router's ports (SFP cages marked), its internet lines and which
 * one carries traffic now; the natively managed devices' adoption and clients;
 * the controller's devices with their state and clients, and its Wi-Fi
 * networks. The list paints from the last answer at once; each device's state
 * fills in on its own, and is read again while the tab is open.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { formatBytes } from "@polaris/core";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConfirm } from "@/components/confirm-dialog";
import { WanPanel } from "./wan-panel";
import { ReadFailure } from "../read-failure";
import { NetworksPanel } from "./networks-panel";
import { AddEquipmentDialog } from "./add-equipment-dialog";
import { AccessPointsPanel } from "./access-points-panel";
import { LISTED_ROW_FOCUS, listedRowId } from "@/components/already-listed";
import { ControllerPanel, controllerLink } from "./controller-panel";
import type { ControllerView } from "@/lib/router/equipment/controller-service";
import type { UnifiStatus } from "@/lib/router/equipment/unifi";
import type { RosStatus } from "@/lib/router/equipment/routeros";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    ExternalLink,
    KeyRound,
    Loader2,
    Plus,
    RefreshCw,
    Router,
    Server,
    Trash2,
    Wifi
} from "lucide-react";
import type { EquipmentReading } from "@/lib/router/equipment/service";
import { providerOf } from "@/lib/router/equipment/providers";
import { useSearchParams } from "next/navigation";
import { isIpv4 } from "@polaris/core";
import { equipmentRef } from "@/lib/router/sites";
import { SiteSwitcher } from "../sites/site-switcher";
import { onSite, useRouterSites } from "../sites/use-router-site";
import type { EquipmentSummary } from "@/lib/router/equipment/schema";

/** Where the access points Polaris manages itself are, for the add dialog to point at. */
const NATIVE_PANEL_ID = "router-native-access-points";

/** How often a device's state is read again while the page is in view. */
const REFRESH_MS = 30_000;

/** The Wi-Fi security standards' own names, never translated. */
const WIFI_SECURITY = {
    transition: "WPA2/WPA3", // i18n-ignore
    wpa3: "WPA3", // i18n-ignore
    wpa2: "WPA2" // i18n-ignore
} as const;

type Translate = ReturnType<typeof useTranslations>;

export function EquipmentSection() {
    const t = useTranslations("router");
    const list = useVpnRead("router:equipment", actions.listEquipmentAction, t("errors.generic"));
    const controller = useVpnRead(
        "router:controller",
        actions.controllerViewAction,
        t("errors.generic")
    );
    const [confirm, confirmElement] = useConfirm();
    const [starting, setStarting] = useState(false);
    const sites = useRouterSites();
    // A gateway offered from the sites list arrives as `?add=<address>`.
    const params = useSearchParams();
    const offered = params?.get("add") ?? "";
    // A device opened from the sites list arrives as `?item=<id>`.
    const opened = params?.get("item") ?? "";
    const [adding, setAdding] = useState(() => isIpv4(offered));
    /** An access point picked in the search, waiting for the adopt dialog to open on it. */
    const [adoptAddress, setAdoptAddress] = useState<string | null>(null);
    const allItems = list.data?.items ?? null;
    // The controller Polaris runs serves every site, so it shows on each.
    const items =
        allItems?.filter(
            (item) => item.managed || onSite(sites.view, sites.siteId, equipmentRef(item.id))
        ) ?? null;
    const view = controller.data?.view ?? null;
    const revealed = useRef("");
    const openedShown = items?.some((item) => item.id === opened) ?? false;
    useEffect(() => {
        if (!opened || !openedShown || revealed.current === opened) return;
        const row = document.getElementById(listedRowId("equipment", opened));
        if (!row) return;
        revealed.current = opened;
        row.scrollIntoView({ block: "nearest" });
        row.focus();
    }, [opened, openedShown]);
    const reloadList = list.reload;
    const setController = controller.set;
    const onView = useCallback(
        (next: ControllerView) => {
            // Ready is the moment it joined the list.
            if (next.phase === "ready" && view?.phase !== "ready") reloadList();
            setController({ view: next });
        },
        [reloadList, setController, view?.phase]
    );

    async function runController() {
        const yes = await confirm({
            title: t("equipment.controller.startTitle"),
            description: t("equipment.controller.startBody"),
            confirmLabel: t("equipment.controller.start")
        });
        if (!yes) return;
        setStarting(true);
        const answer = await actions
            .startControllerAction()
            .catch(() => ({ error: t("errors.generic") }));
        setStarting(false);
        if (answer.error !== undefined) await confirm({ title: answer.error, alert: true });
        else onView(answer.view);
    }

    return (
        <div className="flex flex-col gap-4">
            <p className="min-w-0 text-sm text-muted-foreground">{t("equipment.intro")}</p>
            <SiteSwitcher sites={sites} />
            <div className="flex min-w-0 flex-wrap gap-2">
                <ui.Button
                    size="sm"
                    variant={items && items.length > 0 ? "outline" : "primary"}
                    onClick={() => setAdding(true)}
                >
                    <Plus className="size-4" aria-hidden />
                    {t("equipment.addEquipment")}
                </ui.Button>
                {view?.phase === "off" ? (
                    <ui.Button
                        size="sm"
                        variant="outline"
                        aria-disabled={starting || !view.canRun}
                        title={view.canRun ? undefined : t("equipment.errors.noDaemon")}
                        onClick={() =>
                            view.canRun
                                ? !starting && void runController()
                                : void confirm({
                                      title: t("equipment.errors.noDaemon"),
                                      alert: true
                                  })
                        }
                    >
                        {starting ? (
                            <Loader2 className="size-4 animate-spin" aria-hidden />
                        ) : (
                            <Server className="size-4" aria-hidden />
                        )}
                        {t("equipment.controller.run")}
                    </ui.Button>
                ) : null}
            </div>
            <div id={NATIVE_PANEL_ID} className="flex min-w-0 flex-col">
                <AccessPointsPanel
                    controller={view}
                    adoptAddress={adoptAddress}
                    onAdoptAddressTaken={() => setAdoptAddress(null)}
                    onControllerStopped={() => {
                        controller.reload();
                        reloadList();
                    }}
                />
            </div>
            {view ? <ControllerPanel view={view} onView={onView} /> : null}
            <ReadFailure error={list.error} onRetry={list.reload} />
            {items === null ? (
                list.error ? null : (
                    <ui.Skeleton className="h-40 w-full" />
                )
            ) : items.length === 0 ? (
                <ui.EmptyState
                    title={t("equipment.emptyTitle")}
                    description={t("equipment.emptyBody")}
                />
            ) : (
                items.map((item) => (
                    <EquipmentCard
                        key={item.id}
                        item={item}
                        controller={item.managed ? view : null}
                        onRemoved={() => {
                            list.set({
                                items: (allItems ?? []).filter((one) => one.id !== item.id)
                            });
                            if (item.managed) controller.reload();
                        }}
                        onRestore={() => list.reload()}
                    />
                ))
            )}
            {adding ? (
                <AddEquipmentDialog
                    existing={allItems ?? []}
                    siteId={sites.siteId}
                    initialHost={isIpv4(offered) ? offered : ""}
                    onClose={() => setAdding(false)}
                    onAdded={(item) => {
                        setAdding(false);
                        list.set({ items: [...(allItems ?? []), item] });
                        sites.reload();
                    }}
                    onManageNatively={(address) => {
                        setAdding(false);
                        if (address) setAdoptAddress(address);
                        document
                            .getElementById(NATIVE_PANEL_ID)
                            ?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }}
                    onRunController={
                        view?.phase === "off" && view.canRun
                            ? () => {
                                  setAdding(false);
                                  void runController();
                              }
                            : null
                    }
                />
            ) : null}
            {confirmElement}
        </div>
    );
}

function EquipmentCard({
    item,
    controller,
    onRemoved,
    onRestore
}: {
    item: EquipmentSummary;
    /** The controller Polaris runs, when this is it. */
    controller: ControllerView | null;
    onRemoved: () => void;
    onRestore: () => void;
}) {
    const t = useTranslations("router");
    const [confirm, confirmElement] = useConfirm();
    const [reading, setReading] = useState<EquipmentReading | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [signIn, setSignIn] = useState<{ username: string; password: string } | null>(null);

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const response = await fetch(`/api/router/equipment/${encodeURIComponent(item.id)}`, {
                cache: "no-store"
            });
            const answer = (await response.json()) as
                | { error: string }
                | { error?: undefined; reading: EquipmentReading; message: string | null };
            if (answer.error !== undefined) {
                setMessage(answer.error);
                return;
            }
            setReading(answer.reading);
            setMessage(answer.message);
        } catch {
            setMessage(t("errors.generic"));
        } finally {
            setLoading(false);
        }
    }, [item.id, t]);

    useEffect(() => {
        void load();
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") void load();
        }, REFRESH_MS);
        return () => clearInterval(timer);
    }, [load]);

    async function remove() {
        const yes = await confirm({
            title: t("equipment.removeTitle", { name: item.name }),
            description: item.managed
                ? t("equipment.controller.removeBody")
                : t("equipment.removeBody"),
            confirmLabel: t("remove"),
            danger: true
        });
        if (!yes) return;
        onRemoved();
        const answer = await actions.removeEquipmentAction({ id: item.id }).catch(() => ({
            error: t("errors.generic")
        }));
        if (answer.error !== undefined) {
            onRestore();
            await confirm({ title: answer.error, alert: true });
        }
    }

    async function reveal() {
        if (signIn) {
            setSignIn(null);
            return;
        }
        const answer = await actions
            .revealControllerPasswordAction()
            .catch(() => ({ error: t("errors.generic") }));
        if (answer.error !== undefined) {
            setMessage(answer.error);
            return;
        }
        setSignIn({ username: answer.username, password: answer.password });
    }

    const provider = providerOf(item.kind);
    const Icon = provider.role === "router" ? Router : Wifi;
    return (
        <ui.Card id={listedRowId("equipment", item.id)} tabIndex={-1} className={LISTED_ROW_FOCUS}>
            <ui.CardHeader className="flex min-w-0 flex-row flex-wrap items-center gap-2">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <ui.CardTitle className="min-w-0 truncate" title={item.name}>
                    {item.name}
                </ui.CardTitle>
                <span
                    className="min-w-0 truncate font-mono text-xs text-muted-foreground"
                    title={`${item.host}:${item.port}`}
                >
                    {item.host}:{item.port}
                </span>
                <ui.Badge>{`${provider.brand} ${provider.product}`}</ui.Badge>
                {item.managed ? (
                    <ui.Badge variant="primary">{t("equipment.controller.managed")}</ui.Badge>
                ) : null}
                <div className="ms-auto flex shrink-0 gap-1">
                    {item.managed && controller ? (
                        <>
                            <ui.Button variant="ghost" size="icon" asChild>
                                <a
                                    href={controllerLink(controller)}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                    aria-label={t("equipment.controller.open")}
                                    title={t("equipment.controller.open")}
                                >
                                    <ExternalLink className="size-4" aria-hidden />
                                </a>
                            </ui.Button>
                            <ui.Button
                                variant="ghost"
                                size="icon"
                                aria-label={t("equipment.controller.signIn")}
                                title={t("equipment.controller.signIn")}
                                onClick={() => void reveal()}
                            >
                                <KeyRound className="size-4" aria-hidden />
                            </ui.Button>
                        </>
                    ) : null}
                    <ui.Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("refresh")}
                        title={t("refresh")}
                        aria-disabled={loading}
                        onClick={() => !loading && void load()}
                    >
                        <RefreshCw
                            className={ui.cn("size-4", loading && "animate-spin")}
                            aria-hidden
                        />
                    </ui.Button>
                    <ui.Button
                        variant="ghost"
                        size="icon"
                        aria-label={t("remove")}
                        title={t("remove")}
                        onClick={() => void remove()}
                    >
                        <Trash2 className="size-4" aria-hidden />
                    </ui.Button>
                </div>
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-3">
                {signIn ? (
                    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-md border border-border p-2 text-sm">
                        <dt className="text-xs text-muted-foreground">{t("equipment.username")}</dt>
                        <dd className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-mono">{signIn.username}</span>
                            <ui.CopyButton
                                value={signIn.username}
                                label={t("equipment.username")}
                            />
                        </dd>
                        <dt className="text-xs text-muted-foreground">{t("equipment.password")}</dt>
                        <dd className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-mono" title={signIn.password}>
                                {signIn.password}
                            </span>
                            <ui.CopyButton
                                value={signIn.password}
                                label={t("equipment.password")}
                            />
                        </dd>
                    </dl>
                ) : null}
                {message ? (
                    <p role="alert" className="text-sm text-danger">
                        {message}
                    </p>
                ) : null}
                {reading === null ? (
                    message ? null : (
                        <ui.Skeleton className="h-24 w-full" />
                    )
                ) : reading.ok ? (
                    reading.reading.kind === "routeros" ? (
                        <>
                            <RouterStatusView status={reading.reading.status} t={t} />
                            <WanPanel routerId={item.id} status={reading.reading.status} />
                            <NetworksPanel
                                routerId={item.id}
                                ports={reading.reading.status.ports
                                    .filter((port) => !port.disabled)
                                    .map((port) => port.name)}
                            />
                        </>
                    ) : (
                        <UnifiStatusView status={reading.reading.status} t={t} />
                    )
                ) : null}
            </ui.CardBody>
            {confirmElement}
        </ui.Card>
    );
}

function Fact({ label, value }: { label: string; value: string }) {
    return (
        <div className="flex min-w-0 flex-col">
            <span className="text-xs text-muted-foreground">{label}</span>
            <span className="truncate text-sm" title={value}>
                {value || "-"}
            </span>
        </div>
    );
}

function RouterStatusView({ status, t }: { status: RosStatus; t: Translate }) {
    const memory =
        status.memoryUsed !== null && status.memoryTotal
            ? `${formatBytes(status.memoryUsed)} / ${formatBytes(status.memoryTotal)}`
            : "";
    return (
        <>
            <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-5">
                <Fact label={t("equipment.model")} value={status.board} />
                <Fact label={t("equipment.version")} value={status.version} />
                <Fact label={t("equipment.uptime")} value={status.uptime} />
                <Fact
                    label={t("equipment.cpu")}
                    value={status.cpuLoad === null ? "" : `${status.cpuLoad}%`}
                />
                <Fact label={t("equipment.memory")} value={memory} />
            </div>
            <section className="flex min-w-0 flex-col gap-2">
                <h3 className="text-sm font-medium">{t("equipment.lines")}</h3>
                {status.wans.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("equipment.noLines")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col gap-1">
                        {status.wans.map((wan) => (
                            <li
                                key={`${wan.interface}-${wan.gateway}`}
                                className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
                            >
                                <span className="font-mono">{wan.interface || "-"}</span>
                                <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                                    {wan.address ?? ""} {wan.gateway ? `-> ${wan.gateway}` : ""}
                                </span>
                                <ui.Badge variant={wan.active ? "success" : "neutral"}>
                                    {wan.active
                                        ? t("equipment.lineActive")
                                        : wan.status || t("equipment.lineStandby")}
                                </ui.Badge>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            <section className="flex min-w-0 flex-col gap-2">
                <h3 className="text-sm font-medium">{t("ports")}</h3>
                <ul className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                    {status.ports.map((port) => (
                        <li
                            key={port.name}
                            className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border p-2"
                            title={port.comment || port.name}
                        >
                            <span className="flex min-w-0 items-center gap-1.5">
                                <span
                                    aria-hidden
                                    className={ui.cn(
                                        "size-2 shrink-0 rounded-full",
                                        port.disabled
                                            ? "bg-muted"
                                            : port.running
                                              ? "bg-success"
                                              : "bg-muted-foreground"
                                    )}
                                />
                                <span className="truncate font-mono text-xs" title={port.name}>
                                    {port.name}
                                </span>
                                {port.cage ? <ui.Badge>{port.cage}</ui.Badge> : null}
                            </span>
                            <span className="truncate text-xs text-muted-foreground">
                                {port.disabled
                                    ? t("equipment.portDisabled")
                                    : port.running
                                      ? port.addresses.join(", ") || t("connected")
                                      : t("noCable")}
                            </span>
                        </li>
                    ))}
                </ul>
            </section>
        </>
    );
}

function UnifiStatusView({ status, t }: { status: UnifiStatus; t: Translate }) {
    const networkName = (id: string | null) =>
        status.networks.find((one) => one.id === id)?.name ?? "";
    return (
        <>
            <section className="flex min-w-0 flex-col gap-2">
                <h3 className="text-sm font-medium">{t("equipment.accessPoints")}</h3>
                {status.devices.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("equipment.noAccessPoints")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col gap-1">
                        {status.devices.map((device) => (
                            <li
                                key={device.mac}
                                className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
                            >
                                <span
                                    className="min-w-0 truncate font-medium"
                                    title={device.name || device.mac}
                                >
                                    {device.name || device.mac}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {device.model}
                                </span>
                                <span className="font-mono text-xs text-muted-foreground">
                                    {device.ip ?? ""}
                                </span>
                                <ui.Badge
                                    variant={
                                        device.state === "connected"
                                            ? "success"
                                            : device.state === "offline"
                                              ? "danger"
                                              : "warning"
                                    }
                                >
                                    {t(`equipment.apStates.${device.state}`)}
                                </ui.Badge>
                                {device.clients !== null ? (
                                    <span className="text-xs text-muted-foreground">
                                        {t("equipment.clientCount", { count: device.clients })}
                                    </span>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            <section className="flex min-w-0 flex-col gap-2">
                <h3 className="text-sm font-medium">{t("equipment.wifiNetworks")}</h3>
                {status.wlans.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("equipment.noWifi")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col gap-1">
                        {status.wlans.map((wlan) => (
                            <li
                                key={wlan.id}
                                className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
                            >
                                <span className="min-w-0 truncate font-medium" title={wlan.name}>
                                    {wlan.name}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {wlan.wpa3
                                        ? wlan.wpa3Transition
                                            ? WIFI_SECURITY.transition
                                            : WIFI_SECURITY.wpa3
                                        : wlan.security === "open"
                                          ? t("equipment.openWifi")
                                          : WIFI_SECURITY.wpa2}
                                </span>
                                {networkName(wlan.networkId) ? (
                                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                                        {networkName(wlan.networkId)}
                                    </span>
                                ) : null}
                                {!wlan.enabled ? <ui.Badge>{t("stopped")}</ui.Badge> : null}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </>
    );
}
