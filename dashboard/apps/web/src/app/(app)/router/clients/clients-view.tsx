"use client";

/**
 * Every device on a MikroTik router's networks: what it is, who made it, where it is
 * plugged in or which Wi-Fi it is on, and when it was last here.
 *
 * Nothing on this screen waits for the router. The frame - title, search, filters -
 * paints at once; the router the reader used last is asked for its devices in the
 * same breath as the list of routers (it is remembered in the browser), and the rows
 * come from the last answer for the same filters while the router is asked again.
 * Only the list itself is a skeleton while there is nothing to show. Search and
 * filters run on the server a page at a time, and the list draws only the rows in
 * view, so a router with thousands of devices costs what one with twenty does.
 */

import type { EquipmentList } from "../first-list";
import * as reads from "../reads";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as ui from "@polaris/ui";
import { BulkBar } from "./bulk-bar";
import { ClientSheet } from "./client-sheet";
import { PickFace } from "@/components/pick-face";
import { isTouch, useLongPress } from "@/components/use-long-press";
import { useBulkClients, type Overlay } from "./use-bulk-clients";
import { ReadFailure } from "../read-failure";
import { NetworkSelect } from "../network-select";
import { PoliciesDialog } from "./policy-dialog";
import { useVirtualizer } from "@tanstack/react-virtual";
import { RelativeTime } from "@/components/relative-time";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { usePhone } from "@/components/use-phone";
import { DeviceIcon, deviceKindText } from "./device-icon";
import { useClientRun } from "./use-client-run";
import { RowActionsMenu, type RowAction } from "@/components/row-menu";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isAway } from "@/lib/router/equipment/clients/away";
import { networkLabel } from "@/lib/router/equipment/clients/network-label";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Client } from "@/lib/router/equipment/clients/merge";
import { NO_FILTERS, useClientPages, type ClientFilters } from "./use-client-pages";
import {
    Ban,
    Cable,
    Clock,
    Copy,
    ExternalLink,
    Gauge,
    Loader2,
    MonitorSmartphone,
    PanelRight,
    Pencil,
    Pin,
    RefreshCw,
    Search,
    ShieldCheck,
    Undo2,
    Unplug,
    Users, SlidersHorizontal,
    Wifi
} from "lucide-react";

/** How long typing pauses before the search is sent. */
const TYPING_MS = 250;
const ALL = "all";
/** The router the reader used last: an id, so it is safe to keep. */
const LAST_ROUTER = "polaris.router.clients.router";
/** A row's height before it is measured, and how close to the end the next page is asked for. */
const ROW_GUESS = 64;
const END_SLACK = 12;

/** A band's own name, the same in every language. */
const BAND_NAMES = { "2.4": "2.4 GHz", "5": "5 GHz", "6": "6 GHz" } as const; // i18n-ignore

const ROW =
    "grid w-full min-w-0 grid-cols-1 gap-x-4 gap-y-1 max-sm:gap-y-0.5 px-3 py-2.5 text-start md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)_7rem] md:items-center";

function remembered(): string {
    try {
        return window.localStorage.getItem(LAST_ROUTER) ?? "";
    } catch {
        return "";
    }
}

function remember(id: string): void {
    try {
        window.localStorage.setItem(LAST_ROUTER, id);
    } catch {
        // A browser that keeps nothing asks the list of routers every time: slower, not broken.
    }
}

export function ClientsSection({ initial }: { initial?: EquipmentList }) {
    const t = useTranslations("router");
    const list = useVpnRead(
        "router:equipment",
        reads.listEquipmentAction,
        t("errors.generic"),
        initial
    );
    const routers = useMemo(
        () => (list.data?.items ?? []).filter((one) => one.kind === "routeros"),
        [list.data]
    );
    // A link from the Wi-Fi table names the router and the network it wants the devices of.
    const params = useSearchParams();
    const [chosen, setChosen] = useState(params.get("router") ?? "");
    // The last router is asked for at once; the list of routers only confirms it still exists.
    const [last, setLast] = useState<string | null>(null);
    useEffect(() => setLast(remembered()), []);
    const known = list.data !== null;
    const routerId = known && last !== null
        ? (routers.find((one) => one.id === chosen)?.id ??
          routers.find((one) => one.id === last)?.id ??
          routers[0]?.id ??
          null)
        : last || null;

    useEffect(() => {
        if (known && routerId) remember(routerId);
    }, [known, routerId]);

    if (list.error !== null && list.data === null)
        return <ReadFailure error={list.error} onRetry={list.reload} />;
    if (known && last !== null && routerId === null)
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
            key={routerId ?? "pending"}
            routerId={routerId}
            routers={routers.map((one) => ({ value: one.id, label: one.name }))}
            onRouter={setChosen}
            network={params.get("network") ?? ""}
            client={params.get("client") ?? ""}
        />
    );
}

function Devices({
    routerId,
    routers,
    onRouter,
    network = "",
    client = ""
}: {
    /** A device a link named: searched for and opened. */
    client?: string;
    /** The network the list opens narrowed to; none shows every device. */
    network?: string;
    /** Null until the first router is known; the frame draws regardless. */
    routerId: string | null;
    routers: readonly { value: string; label: string }[];
    onRouter: (id: string) => void;
}) {
    const t = useTranslations("router");
    const [text, setText] = useState(client);
    const [filters, setFilters] = useState<ClientFilters>({
        ...NO_FILTERS,
        network,
        q: client
    });
    const [opened, setOpened] = useState<string | null>(client || null);
    const [focus, setFocus] = useState<"name" | "access" | null>(null);
    const [policiesOpen, setPoliciesOpen] = useState(false);
    const [sheetOpen, setSheetOpen] = useState(false);
    const phone = usePhone();
    const read = useClientPages(routerId, filters);
    const state = read.state;
    // One set of answers for every row's menu: a confirm survives its row scrolling away.
    const rowRun = useClientRun(routerId ?? "", read.reload);
    const toast = ui.useToast();
    const { copy } = ui.useCopied();
    const setRowLocal = rowRun.setLocal;

    // The list read the router again: its answer is the truth, whatever a row's menu asked.
    useEffect(() => setRowLocal({}), [state, setRowLocal]);

    useEffect(() => {
        const timer = setTimeout(() => {
            const q = text.trim();
            setFilters((current) => (current.q === q ? current : { ...current, q }));
        }, TYPING_MS);
        return () => clearTimeout(timer);
    }, [text]);

    const bulk = useBulkClients({
        routerId: routerId ?? "",
        filters,
        items: state?.items ?? [],
        state,
        reload: read.reload,
        confirm: rowRun.confirm
    });

    const open = state?.items.find((one) => one.mac === opened) ?? null;
    const filtered =
        filters.q !== "" ||
        filters.network !== "" ||
        filters.online !== "all" ||
        filters.via !== "all" ||
        filters.internet;
    const networks = state?.meta.networks;
    const networkOptions = useMemo(
        () =>
            (networks ?? []).map((one) => ({
                value: one.id,
                label: networkLabel(one, t("devices.ownNetwork")),
                detail: [one.vlan !== null ? t("vlanChip", { vlan: one.vlan }) : "", one.cidr ?? ""]
                    .filter(Boolean)
                    .join(" - ")
            })),
        [networks, t]
    );

    function openSheet(mac: string, where: "name" | "access" | null = null) {
        setFocus(where);
        setOpened(mac);
    }

    function copyValue(value: string, label: string) {
        void copy(value).then((done) => {
            if (done) toast.show({ title: t("devices.menu.copied", { what: label }) });
        });
    }

    function clear() {
        setText("");
        setFilters(NO_FILTERS);
    }

    // One set of filter controls: in the bar on a desktop, in a sheet on a phone,
    // where the bar would take the screen the list is for.
    const routerControl =
        routers.length > 1 && routerId ? (
            <ui.Select
                aria-label={t("devices.router")}
                value={routerId}
                onValueChange={onRouter}
                options={[...routers]}
                className="w-full sm:w-44"
            />
        ) : null;
    const searchControl = (
        <div className="relative min-w-0 flex-1 sm:min-w-48">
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
    );
    const networkControl = (
        <NetworkSelect
            aria-label={t("devices.detail.network")}
            value={filters.network === "" ? ALL : filters.network}
            onValueChange={(value) =>
                setFilters({ ...filters, network: value === ALL ? "" : value })
            }
            fixed={[{ value: ALL, label: t("devices.networkAll") }]}
            networks={networkOptions}
            className="w-full sm:w-44"
        />
    );
    const policiesControl = (
        <ui.Button
            size="sm"
            variant="outline"
            onClick={() => setPoliciesOpen(true)}
            disabled={routerId === null}
        >
            <Users className="size-4" aria-hidden />
            {t("devices.policies.open")}
        </ui.Button>
    );
    const toggleControls = (
        <>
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
            <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                <ui.Switch
                    checked={filters.internet}
                    onChange={(internet) => setFilters({ ...filters, internet })}
                    aria-label={t("devices.internetSide.show")}
                />
                <span className="min-w-0 truncate" title={t("devices.internetSide.hint")}>
                    {t("devices.internetSide.show")}
                </span>
            </label>
        </>
    );
    const refreshWords = read.refreshing ? t("devices.refreshing") : t("devices.refresh");
    const refreshControl = (
        <ui.Button
            size="sm"
            variant="outline"
            aria-label={refreshWords}
            title={refreshWords}
            onClick={read.reload}
            disabled={read.refreshing || routerId === null}
        >
            {read.refreshing ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : (
                <RefreshCw className="size-4" aria-hidden />
            )}
            <span className="hidden sm:inline">{refreshWords}</span>
        </ui.Button>
    );
    const countsLine = state ? (
        <p className="min-w-0 text-xs text-muted-foreground">
            {t("devices.counts", {
                matching: state.meta.matching,
                total: state.meta.total,
                online: state.meta.online
            })}
            {" - "}
            {t("devices.updated")} <RelativeTime iso={state.meta.readAt} />
        </p>
    ) : null;

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <p className="min-w-0 text-sm text-muted-foreground">{t("devices.intro")}</p>
            {phone ? (
                <>
                    <div className="flex min-w-0 items-center gap-2">
                        {searchControl}
                        <ui.Button
                            size="sm"
                            variant={filtered ? "secondary" : "outline"}
                            aria-label={t("devices.filters")}
                            title={t("devices.filters")}
                            onClick={() => setSheetOpen(true)}
                        >
                            <SlidersHorizontal className="size-4" aria-hidden />
                        </ui.Button>
                        {refreshControl}
                    </div>
                    {countsLine}
                    <ui.Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
                        <ui.DialogContent className="max-w-sm">
                            <ui.DialogHeader>
                                <ui.DialogTitle>{t("devices.filters")}</ui.DialogTitle>
                            </ui.DialogHeader>
                            <div className="flex min-w-0 flex-col items-start gap-3">
                                {routerControl}
                                {networkControl}
                                {toggleControls}
                                {policiesControl}
                            </div>
                        </ui.DialogContent>
                    </ui.Dialog>
                </>
            ) : (
                <>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {routerControl}
                        {searchControl}
                        {networkControl}
                        {policiesControl}
                        {refreshControl}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {toggleControls}
                        {countsLine}
                    </div>
                </>
            )}
            {state?.meta.limited ? (
                <p className="min-w-0 text-xs text-muted-foreground">{t("devices.limited")}</p>
            ) : null}
            {read.error !== null ? (
                <ReadFailure error={read.error || t("devices.errors.read")} onRetry={read.reload} />
            ) : null}
            <div className="min-w-0 rounded-lg border border-border bg-background">
                {state === null ? (
                    read.error === null ? (
                        <div className="flex flex-col gap-2 p-3" aria-busy="true">
                            {Array.from({ length: 7 }, (_, index) => (
                                <div key={index} className="flex items-center gap-3">
                                    <ui.Skeleton className="size-9 shrink-0 rounded-lg" />
                                    <ui.Skeleton className="h-9 min-w-0 flex-1" />
                                </div>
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
                    <>
                        <BulkBar
                            bulk={bulk}
                            routerId={routerId ?? ""}
                            matching={state.meta.matching}
                            confirm={rowRun.confirm}
                        />
                        <DeviceList
                            items={
                                bulk.overlay?.gone
                                    ? state.items.filter((one) => !bulk.overlay!.macs.has(one.mac))
                                    : state.items
                            }
                            selected={bulk.selected}
                            overlay={bulk.overlay}
                            onPick={bulk.pick}
                            hasMore={state.next !== null}
                            loadingMore={read.more}
                            failed={read.error !== null}
                            onMore={read.showMore}
                            onOpen={openSheet}
                            run={rowRun}
                            onCopy={copyValue}
                        />
                    </>
                )}
            </div>
            {routerId ? (
                <>
                    {rowRun.confirmElement}
                    <ClientSheet
                        routerId={routerId}
                        client={open}
                        focus={focus}
                        onClose={() => setOpened(null)}
                        onChanged={read.reload}
                        onManagePolicies={() => {
                            setOpened(null);
                            setPoliciesOpen(true);
                        }}
                    />
                    <PoliciesDialog
                        routerId={routerId}
                        open={policiesOpen}
                        onClose={() => setPoliciesOpen(false)}
                        onChanged={read.reload}
                    />
                </>
            ) : null}
        </div>
    );
}

/** The rows in view, and the next page asked for as the end comes near. */
function DeviceList({
    items,
    hasMore,
    loadingMore,
    failed,
    onMore,
    onOpen,
    run,
    onCopy,
    selected,
    overlay,
    onPick
}: {
    selected: ReadonlyMap<string, string>;
    overlay: Overlay | null;
    onPick: (mac: string, wanted: boolean, run: boolean) => void;
    items: readonly Client[];
    hasMore: boolean;
    loadingMore: boolean;
    /** The last read failed: the next page waits for one that works, or for "Try again". */
    failed: boolean;
    onMore: () => void;
    onOpen: (mac: string, where?: "name" | "access") => void;
    run: ReturnType<typeof useClientRun>;
    onCopy: (value: string, label: string) => void;
}) {
    const scroller = useRef<HTMLDivElement>(null);
    // On a phone the list is as tall as its rows and the page scrolls it: a box
    // scrolling inside a scrolling page traps the finger.
    const phone = usePhone();
    const [above, setAbove] = useState(0);
    useLayoutEffect(() => {
        const list = scroller.current;
        const page = list?.closest("[data-shell-scroll]");
        if (!phone || !list || !page) return setAbove(0);
        setAbove(
            list.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop
        );
    });
    const rows = useVirtualizer({
        count: items.length,
        getScrollElement: () =>
            phone
                ? (scroller.current?.closest<HTMLElement>("[data-shell-scroll]") ?? null)
                : scroller.current,
        scrollMargin: above,
        estimateSize: () => ROW_GUESS,
        // Until the box is measured: enough rows to fill it, so a first paint is never empty.
        initialRect: { width: 960, height: 640 },
        getItemKey: (index) => items[index]?.mac ?? index,
        overscan: 8
    });
    const lastDrawn = rows.getVirtualItems().at(-1)?.index ?? -1;
    useEffect(() => {
        if (hasMore && !loadingMore && !failed && lastDrawn >= items.length - END_SLACK) onMore();
    }, [hasMore, loadingMore, failed, lastDrawn, items.length, onMore]);

    return (
        <div
            ref={scroller}
            className={
                phone ? "min-w-0" : "max-h-[min(70vh,48rem)] min-w-0 overflow-y-auto overscroll-contain"
            }
        >
            <ul className="relative min-w-0" style={{ height: rows.getTotalSize() }}>
                {rows.getVirtualItems().map((row) => {
                    const client = items[row.index]!;
                    return (
                        <li
                            key={row.key}
                            data-index={row.index}
                            ref={rows.measureElement}
                            className="absolute inset-x-0 top-0 min-w-0 border-b border-border last:border-b-0"
                            style={{ transform: `translateY(${row.start - above}px)` }}
                        >
                            <DeviceRow
                                client={
                                    overlay?.macs.has(client.mac)
                                        ? { ...run.shown(client), ...overlay.patch }
                                        : run.shown(client)
                                }
                                picked={selected.has(client.mac)}
                                selecting={selected.size > 0}
                                onPick={onPick}
                                onOpen={onOpen}
                                run={run}
                                onCopy={onCopy}
                            />
                        </li>
                    );
                })}
            </ul>
            {loadingMore ? (
                <div className="flex flex-col gap-1 p-2" aria-hidden>
                    <ui.Skeleton className="h-14 w-full" />
                    <ui.Skeleton className="h-14 w-full" />
                </div>
            ) : null}
        </div>
    );
}

function DeviceRow({
    client,
    onOpen,
    run,
    onCopy,
    picked,
    selecting,
    onPick
}: {
    client: Client;
    onOpen: (mac: string, where?: "name" | "access") => void;
    run: ReturnType<typeof useClientRun>;
    onCopy: (value: string, label: string) => void;
    picked: boolean;
    selecting: boolean;
    onPick: (mac: string, wanted: boolean, run: boolean) => void;
}) {
    const t = useTranslations("router");
    // A finger held on a row picks it, as in Mail; while picking, a tap does too.
    const press = useLongPress(() => onPick(client.mac, true, false));
    const pressedWith = useRef("mouse");
    const format = useDisplayFormat();
    const path = client.path;
    const maker =
        client.vendor ?? (client.privateMac ? t("devices.privateMac") : t("devices.unknownMaker"));
    const kind = deviceKindText(t, client);
    return (
        <div className={`flex min-w-0 items-center ${picked ? "bg-primary/10" : ""}`}>
            <PickFace
                className="ms-3 rounded-lg"
                face={
                    <DeviceIcon guess={client.device} listed={client.listed?.type} title={kind} />
                }
                picked={picked}
                label={t("devices.bulk.select", { name: client.name || client.mac })}
                onToggle={(event) => onPick(client.mac, !picked, event.shiftKey)}
            />
            <button
                type="button"
                onPointerDown={(event) => {
                    pressedWith.current = event.pointerType;
                    press.start(event);
                }}
                onPointerMove={press.move}
                onPointerUp={press.end}
                onPointerCancel={press.end}
                onClick={() => {
                    if (press.consumed()) return;
                    if (selecting && isTouch(pressedWith.current))
                        onPick(client.mac, !picked, false);
                    else onOpen(client.mac);
                }}
                className={`${ROW} flex-1 transition-colors hover:bg-muted/50`}
            >
                <span className="flex min-w-0 items-center gap-3">
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
                            <span
                                className={`size-2 shrink-0 rounded-full ${client.online ? "bg-success" : "bg-muted-foreground/40"}`}
                                aria-hidden
                            />
                            {/* The mark is the row's checkbox: what it shows is said here. */}
                            <span className="sr-only" role="img" aria-label={kind} />
                            <span className="min-w-0 max-w-[calc(100%_-_1rem)] truncate text-sm font-medium">
                                {client.name || t("devices.unnamed")}
                            </span>
                            {client.self ? (
                                <ui.Badge variant="primary">{t("devices.thisDevice")}</ui.Badge>
                            ) : null}
                            {client.blocked ? (
                                <ui.Badge variant="danger">{t("devices.blockedBadge")}</ui.Badge>
                            ) : isAway(client) ? (
                                <span
                                    className="inline-flex shrink-0"
                                    title={t("devices.timeout.until", {
                                        when: format.dateTime(client.timeoutUntil!)
                                    })}
                                >
                                    <ui.Badge variant="danger">
                                        {t("devices.timeout.badge")}
                                    </ui.Badge>
                                </span>
                            ) : null}
                            {client.restriction ? (
                                <ui.Badge variant="warning">
                                    {t("devices.restrictedBadge")}
                                </ui.Badge>
                            ) : null}
                            {client.limit ? (
                                <ui.Badge variant="warning">{t("devices.limitedBadge")}</ui.Badge>
                            ) : null}
                            {client.line ? (
                                <ui.Badge variant="neutral">
                                    {t("devices.internetSide.badge")}
                                </ui.Badge>
                            ) : null}
                        </span>
                        <span
                            className="min-w-0 truncate text-xs text-muted-foreground"
                            title={maker}
                        >
                            {client.device.kind === "unknown" ? maker : `${kind} - ${maker}`}
                        </span>
                    </span>
                </span>
                <span className="min-w-0 truncate font-mono text-xs">
                    {client.ip ?? (
                        <span className="font-sans text-muted-foreground">
                            {t("devices.noAddress")}
                        </span>
                    )}
                    <span
                        className="block truncate text-muted-foreground max-sm:hidden"
                        title={client.mac}
                    >
                        {client.mac}
                    </span>
                </span>
                <span
                    className="min-w-0 truncate text-xs text-muted-foreground"
                    title={client.network?.native ? client.network.name : undefined}
                >
                    {client.network ? networkLabel(client.network, t("devices.ownNetwork")) : "-"}
                </span>
                <span className="flex min-w-0 items-center gap-1.5 text-xs">
                    {path?.kind === "wifi" ? (
                        <>
                            <Wifi className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                            <span className="min-w-0 truncate">
                                {t("devices.wifiOn", {
                                    ssid: path.ssid || "-",
                                    ap: path.ap || path.apMac
                                })}
                                {path.band ? ` - ${BAND_NAMES[path.band]}` : ""}
                                {path.signal !== null
                                    ? ` - ${t("devices.signal", { dbm: path.signal })}`
                                    : ""}
                            </span>
                        </>
                    ) : path?.kind === "wired" ? (
                        <>
                            <Cable
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                            />
                            <span className="min-w-0 truncate">
                                {t("devices.wiredOn", { port: path.port || "-" })}
                            </span>
                        </>
                    ) : path?.kind === "seen" ? (
                        <>
                            <MonitorSmartphone
                                className="size-3.5 shrink-0 text-muted-foreground"
                                aria-hidden
                            />
                            <span className="min-w-0 truncate" title={path.interface}>
                                {t("devices.seenOn", {
                                    network: client.network
                                        ? networkLabel(client.network, t("devices.ownNetwork"))
                                        : path.interface
                                })}
                            </span>
                        </>
                    ) : (
                        <span className="min-w-0 truncate text-muted-foreground">
                            {t("devices.notConnected")}
                        </span>
                    )}
                </span>
                <span
                    className={`min-w-0 text-xs md:text-end ${client.online ? "max-sm:hidden" : ""}`}
                >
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
            <RowMenu client={client} run={run} onOpen={onOpen} onCopy={onCopy} />
        </div>
    );
}

/** The three dots on a row; a right-click on the row opens the same menu. */
function RowMenu({
    client,
    run,
    onOpen,
    onCopy
}: {
    client: Client;
    run: ReturnType<typeof useClientRun>;
    onOpen: (mac: string, where?: "name" | "access") => void;
    onCopy: (value: string, label: string) => void;
}) {
    const t = useTranslations("router");
    const label = client.name || client.mac;
    const nav = useRouter();
    const working = run.busy !== null;
    const away = isAway(client);
    const icon = "size-3.5";
    const actions: RowAction[] = [
        {
            key: "details",
            label: t("devices.menu.details"),
            icon: <PanelRight className={icon} aria-hidden />,
            onSelect: () => onOpen(client.mac)
        },
        {
            key: "rename",
            label: t("devices.menu.rename"),
            icon: <Pencil className={icon} aria-hidden />,
            onSelect: () => onOpen(client.mac, "name")
        },
        ...(client.listed
            ? [
                  {
                      key: "open-listed",
                      label: t("devices.menu.openIn", { app: client.listed.app }),
                      icon: <ExternalLink className={icon} aria-hidden />,
                      onSelect: () => nav.push(client.listed!.href)
                  }
              ]
            : []),
        {
            key: "copy-ip",
            label: t("devices.menu.copyIp"),
            icon: <Copy className={icon} aria-hidden />,
            disabled: client.ip === null,
            onSelect: () => client.ip && onCopy(client.ip, t("devices.detail.address"))
        },
        {
            key: "copy-mac",
            label: t("devices.menu.copyMac"),
            icon: <Copy className={icon} aria-hidden />,
            onSelect: () => onCopy(client.mac, t("devices.detail.mac"))
        },
        {
            key: "access",
            label: t("devices.menu.access"),
            icon: <Gauge className={icon} aria-hidden />,
            manage: true,
            onSelect: () => onOpen(client.mac, "access")
        },
        {
            key: "fixed",
            label: client.fixed
                ? t("devices.actions.fixedRelease")
                : t("devices.actions.fixedMake"),
            icon: <Pin className={icon} aria-hidden />,
            manage: true,
            disabled: working,
            onSelect: () => void run.fix(client, !client.fixed)
        },
        ...(client.blocked
            ? []
            : away
              ? [
                    {
                        key: "timeout",
                        label: t("devices.timeout.end"),
                        icon: <Undo2 className={icon} aria-hidden />,
                        manage: true,
                        disabled: working,
                        onSelect: () => void run.letBack(client)
                    }
                ]
              : [
                    {
                        key: "kick",
                        label: t("devices.kick.action"),
                        icon: <Unplug className={icon} aria-hidden />,
                        manage: true,
                        danger: true,
                        disabled: working || !client.online,
                        onSelect: () => void run.kick(client)
                    },
                    {
                        key: "timeout",
                        label: t("devices.timeout.action"),
                        icon: <Clock className={icon} aria-hidden />,
                        manage: true,
                        danger: true,
                        disabled: working,
                        onSelect: () => run.timeOut(client)
                    }
                ]),
        client.blocked
            ? {
                  key: "block",
                  label: t("devices.actions.unblock"),
                  icon: <ShieldCheck className={icon} aria-hidden />,
                  manage: true,
                  disabled: working,
                  onSelect: () => void run.unblock(client)
              }
            : {
                  key: "block",
                  label: t("devices.actions.block"),
                  icon: <Ban className={icon} aria-hidden />,
                  manage: true,
                  danger: true,
                  disabled: working,
                  onSelect: () => void run.block(client)
              }
    ];
    return (
        <span className="me-2 shrink-0">
            <RowActionsMenu
                title={label}
                label={t("devices.menu.for", { name: label })}
                actions={actions}
            />
        </span>
    );
}
