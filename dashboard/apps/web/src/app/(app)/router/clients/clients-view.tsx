"use client";

/**
 * Every device on a MikroTik router's networks: who it is, where it is plugged in
 * or which Wi-Fi it is on, and when it was last here. The page paints its frame
 * at once; the rows fill in from the last answer for the same filters while the
 * router is asked again. Search and filters run on the server, a page at a time.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { ClientSheet } from "./client-sheet";
import { ReadFailure } from "../read-failure";
import * as equipment from "../equipment/actions";
import { useEffect, useMemo, useState } from "react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Client } from "@/lib/router/equipment/clients/merge";
import { NO_FILTERS, useClientPages, type ClientFilters } from "./use-client-pages";
import { Cable, Loader2, MonitorSmartphone, RefreshCw, Search, Wifi } from "lucide-react";

/** How long typing pauses before the search is sent. */
const TYPING_MS = 250;
const ALL = "all";

/** A band's own name, the same in every language. */
const BAND_NAMES = { "2.4": "2.4 GHz", "5": "5 GHz", "6": "6 GHz" } as const; // i18n-ignore

const ROW =
    "grid w-full min-w-0 grid-cols-1 gap-x-4 gap-y-1 px-3 py-2.5 text-start md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)_7rem] md:items-center";

export function ClientsSection() {
    const t = useTranslations("router");
    const list = useVpnRead("router:equipment", equipment.listEquipmentAction, t("errors.generic"));
    const routers = useMemo(
        () => (list.data?.items ?? []).filter((one) => one.kind === "routeros"),
        [list.data]
    );
    const [chosen, setChosen] = useState("");
    const routerId = routers.find((one) => one.id === chosen)?.id ?? routers[0]?.id ?? null;

    if (list.data === null && list.error === null)
        return (
            <div className="flex flex-col gap-3">
                <ui.Skeleton className="h-9 w-full" />
                <ui.Skeleton className="h-64 w-full" />
            </div>
        );
    if (list.error !== null && list.data === null)
        return <ReadFailure error={list.error} onRetry={list.reload} />;
    if (routerId === null)
        return (
            <ui.EmptyState
                icon={<MonitorSmartphone className="size-5" aria-hidden />}
                title={t("devices.noRouter")}
                description={t("devices.noRouterBody")}
                action={
                    <ui.Button size="sm" asChild>
                        <Link href="/router/equipment">{t("devices.goEquipment")}</Link>
                    </ui.Button>
                }
            />
        );
    return (
        <Devices
            key={routerId}
            routerId={routerId}
            routers={routers.map((one) => ({ value: one.id, label: one.name }))}
            onRouter={setChosen}
        />
    );
}

function Devices({
    routerId,
    routers,
    onRouter
}: {
    routerId: string;
    routers: readonly { value: string; label: string }[];
    onRouter: (id: string) => void;
}) {
    const t = useTranslations("router");
    const [text, setText] = useState("");
    const [filters, setFilters] = useState<ClientFilters>(NO_FILTERS);
    const [opened, setOpened] = useState<string | null>(null);
    const read = useClientPages(routerId, filters);
    const state = read.state;

    useEffect(() => {
        const timer = setTimeout(() => {
            const q = text.trim();
            setFilters((current) => (current.q === q ? current : { ...current, q }));
        }, TYPING_MS);
        return () => clearTimeout(timer);
    }, [text]);

    const open = state?.items.find((one) => one.mac === opened) ?? null;
    const filtered =
        filters.q !== "" || filters.network !== "" || filters.online !== "all" || filters.via !== "all";
    const networks = state?.meta.networks ?? [];

    function clear() {
        setText("");
        setFilters(NO_FILTERS);
    }

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <p className="min-w-0 text-sm text-muted-foreground">{t("devices.intro")}</p>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                {routers.length > 1 ? (
                    <ui.Select
                        aria-label={t("devices.router")}
                        value={routerId}
                        onValueChange={onRouter}
                        options={[...routers]}
                        className="w-44"
                    />
                ) : null}
                <div className="relative min-w-48 flex-1">
                    <Search
                        className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                    />
                    <ui.Input
                        type="search"
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        placeholder={t("devices.search")}
                        aria-label={t("devices.search")}
                        maxLength={64}
                        className="ps-8"
                    />
                </div>
                <ui.Select
                    aria-label={t("devices.detail.network")}
                    value={filters.network === "" ? ALL : filters.network}
                    onValueChange={(value) =>
                        setFilters({ ...filters, network: value === ALL ? "" : value })
                    }
                    options={[
                        { value: ALL, label: t("devices.networkAll") },
                        ...networks.map((one) => ({ value: one.id, label: one.name }))
                    ]}
                    className="w-44"
                />
                <ui.Button
                    size="sm"
                    variant="outline"
                    onClick={read.reload}
                    disabled={read.refreshing}
                >
                    {read.refreshing ? (
                        <Loader2 className="size-4 animate-spin" aria-hidden />
                    ) : (
                        <RefreshCw className="size-4" aria-hidden />
                    )}
                    {read.refreshing ? t("devices.refreshing") : t("devices.refresh")}
                </ui.Button>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ui.SegmentedControl
                    size="sm"
                    aria-label={t("devices.online")}
                    value={filters.online}
                    onValueChange={(online) => setFilters({ ...filters, online })}
                    options={[
                        { value: "all", label: t("devices.status.all") },
                        { value: "online", label: t("devices.status.online") },
                        { value: "offline", label: t("devices.status.offline") }
                    ]}
                />
                <ui.SegmentedControl
                    size="sm"
                    aria-label={t("devices.detail.connection")}
                    value={filters.via}
                    onValueChange={(via) => setFilters({ ...filters, via })}
                    options={[
                        { value: "all", label: t("devices.via.all") },
                        { value: "wired", label: t("devices.via.wired") },
                        { value: "wifi", label: t("devices.via.wifi") }
                    ]}
                />
                {state ? (
                    <p className="min-w-0 text-xs text-muted-foreground">
                        {t("devices.counts", {
                            matching: state.meta.matching,
                            total: state.meta.total,
                            online: state.meta.online
                        })}
                    </p>
                ) : null}
            </div>
            {state?.meta.limited ? (
                <p className="min-w-0 text-xs text-muted-foreground">{t("devices.limited")}</p>
            ) : null}
            {read.error !== null ? (
                <ReadFailure error={read.error || t("devices.errors.read")} onRetry={read.reload} />
            ) : null}
            <div className="min-w-0 rounded-lg border border-border bg-background">
                {state === null ? (
                    read.error === null ? (
                        <div className="flex flex-col gap-2 p-3">
                            {Array.from({ length: 6 }, (_, index) => (
                                <ui.Skeleton key={index} className="h-10 w-full" />
                            ))}
                        </div>
                    ) : null
                ) : state.items.length === 0 ? (
                    <ui.EmptyState
                        bare
                        icon={<MonitorSmartphone className="size-5" aria-hidden />}
                        title={filtered ? t("devices.noMatch") : t("devices.empty")}
                        description={filtered ? t("devices.noMatchBody") : t("devices.emptyBody")}
                        action={
                            filtered ? (
                                <ui.Button size="sm" variant="outline" onClick={clear}>
                                    {t("devices.clear")}
                                </ui.Button>
                            ) : undefined
                        }
                    />
                ) : (
                    <ul className="divide-y divide-border">
                        {state.items.map((client) => (
                            <li key={client.mac} className="min-w-0">
                                <DeviceRow client={client} onOpen={() => setOpened(client.mac)} />
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            {state?.next ? (
                <div className="flex justify-center">
                    <ui.Button
                        size="sm"
                        variant="outline"
                        onClick={() => void read.showMore()}
                        disabled={read.more}
                    >
                        {read.more ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                        {t("devices.showMore")}
                    </ui.Button>
                </div>
            ) : null}
            <ClientSheet
                routerId={routerId}
                client={open}
                onClose={() => setOpened(null)}
                onChanged={read.reload}
            />
        </div>
    );
}

function DeviceRow({ client, onOpen }: { client: Client; onOpen: () => void }) {
    const t = useTranslations("router");
    const format = useDisplayFormat();
    const path = client.path;
    const maker =
        client.vendor ?? (client.privateMac ? t("devices.privateMac") : t("devices.unknownMaker"));
    return (
        <button type="button" onClick={onOpen} className={`${ROW} transition-colors hover:bg-muted/50`}>
            <span className="flex min-w-0 flex-col">
                <span className="flex min-w-0 items-center gap-2">
                    <span
                        className={`size-2 shrink-0 rounded-full ${client.online ? "bg-success" : "bg-muted-foreground/40"}`}
                        aria-hidden
                    />
                    <span className="min-w-0 truncate text-sm font-medium">
                        {client.name || t("devices.unnamed")}
                    </span>
                    {client.blocked ? (
                        <ui.Badge variant="danger">{t("devices.blockedBadge")}</ui.Badge>
                    ) : null}
                    {client.limit ? (
                        <ui.Badge variant="warning">{t("devices.limitedBadge")}</ui.Badge>
                    ) : null}
                </span>
                <span className="min-w-0 truncate text-xs text-muted-foreground" title={maker}>{maker}</span>
            </span>
            <span className="min-w-0 truncate font-mono text-xs">
                {client.ip ?? <span className="font-sans text-muted-foreground">{t("devices.noAddress")}</span>}
                <span className="block truncate text-muted-foreground" title={client.mac}>{client.mac}</span>
            </span>
            <span className="min-w-0 truncate text-xs text-muted-foreground">
                {client.network?.name ?? "-"}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 text-xs">
                {path?.kind === "wifi" ? (
                    <>
                        <Wifi className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 truncate">
                            {t("devices.wifiOn", { ssid: path.ssid || "-", ap: path.ap || path.apMac })}
                            {path.band ? ` - ${BAND_NAMES[path.band]}` : ""}
                            {path.signal !== null ? ` - ${t("devices.signal", { dbm: path.signal })}` : ""}
                        </span>
                    </>
                ) : path?.kind === "wired" ? (
                    <>
                        <Cable className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 truncate">{t("devices.wiredOn", { port: path.port || "-" })}</span>
                    </>
                ) : (
                    <span className="min-w-0 truncate text-muted-foreground">{t("devices.notConnected")}</span>
                )}
            </span>
            <span className="min-w-0 text-xs md:text-end">
                {client.online ? (
                    <ui.Badge variant="success">{t("devices.online")}</ui.Badge>
                ) : (
                    <span className="block truncate text-muted-foreground">
                        {client.lastSeen
                            ? t("devices.lastSeen", { when: format.dateTime(client.lastSeen) })
                            : t("devices.neverSeen")}
                    </span>
                )}
            </span>
        </button>
    );
}
