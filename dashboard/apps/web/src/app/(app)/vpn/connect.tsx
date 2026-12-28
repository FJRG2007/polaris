"use client";

/**
 * Connect: pick where to come out, on the map or the list, and connect from here
 * when this page is inside the Polaris app. A browser tab cannot start a VPN, so
 * it points at the app and the extension instead of asking anybody to set one up.
 *
 * The map is the whole screen; the list, the search and everything else float
 * over it in a panel at the start (at the bottom on a phone). Choosing on either
 * side chooses on the other, and a place chosen from the list is brought into
 * view on the map.
 */

import { removingRow, cn } from "@polaris/ui";
import Link from "next/link";
import * as ui from "@polaris/ui";
import { OwnVpns } from "./own-vpns";
import { useVpnRead } from "./use-vpn-read";
import { Power, Search, Trash2 } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ONLINE_MS } from "@/lib/vpn/list-query";
import * as actions from "./connect-actions";
import { nodeReach } from "@/lib/vpn/node-reach";
import { desktopBridge } from "@/lib/desktop-bridge";
import { openProfileAction } from "./profile-actions";
import { countryName } from "@/components/map/country-name";
import type { DesktopVpnStatus } from "@/lib/desktop-bridge";
import { onPhoneVpnChange, phoneVpn } from "@/lib/mobile-bridge";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { WorldMap, type MapFocus, type MapPlace } from "@/components/map/world-map";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

const GIB = 1024 ** 3;

type Node = actions.ConnectAnswer["nodes"][number];
type TunnelCode = "denied" | "failed" | "handedOff" | "noAnswer" | "unreachable";

const TUNNEL_CODES: ReadonlySet<string> = new Set<TunnelCode>([
    "denied",
    "failed",
    "handedOff",
    "noAnswer",
    "unreachable"
]);

function gib(bytes: string): string {
    return (Number(bytes) / GIB).toFixed(1);
}

export function ConnectSection({ isAdmin }: { isAdmin: boolean }) {
    const t = useTranslations("vpn");
    const locale = useLocale();
    const read = useVpnRead<actions.ConnectAnswer>(
        "connect",
        actions.connectAction,
        t("errors.generic")
    );
    const [picked, setPicked] = useState<string | null>(null);
    /** The last place chosen from the panel, for the map to bring into view. */
    const [focused, setFocused] = useState<MapFocus | null>(null);
    const [query, setQuery] = useState("");
    const [tunnel, setTunnel] = useState<DesktopVpnStatus | null>(null);
    const [pending, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);
    const data = read.data;
    // The computer's app or the phone's: both run the tunnel themselves, the same way.
    const desktop = useMemo(() => desktopBridge()?.vpn ?? phoneVpn(), []);
    const blocked = data && data.standing !== "active" ? data.standing : null;
    const nodes = data?.nodes ?? [];
    const profiles = data?.profiles ?? [];

    useEffect(() => {
        if (!desktop) return;
        const refresh = (): void => void desktop.status().then(setTunnel);
        refresh();
        // The phone's Quick Settings tile turns the tunnel on and off without this page.
        return onPhoneVpnChange(refresh);
    }, [desktop]);

    const where = (node: Node): string =>
        [node.city, node.country ? countryName(node.country, locale) : null]
            .filter(Boolean)
            .join(", ");
    // Narrowed on screen: a person picks among the servers they may use, which
    // the service caps (`MAX_NODES`), and the map has to draw all of them anyway.
    const needle = query.trim().toLocaleLowerCase(locale);
    const found = useMemo(
        () =>
            needle === ""
                ? nodes
                : nodes.filter((node) =>
                      [node.name, where(node)].some((text) =>
                          text.toLocaleLowerCase(locale).includes(needle)
                      )
                  ),
        // `where` reads only the locale, already listed.
        [nodes, needle, locale]
    );
    const places = useMemo<MapPlace[]>(
        () =>
            [...found.filter((node) => node.exit !== "tor"), ...profiles].map((place) => ({
                id: place.id,
                country: place.country,
                latitude: place.latitude,
                longitude: place.longitude,
                label: [place.name, place.city].filter(Boolean).join(", ")
            })),
        [found, profiles]
    );
    // A place whose server nothing reaches is said so up front, not after a try.
    const unreachable = (node: Node): boolean =>
        nodeReach(node.reachVerdict, node.reachCheckedAt, new Date()) === "blocked";
    const active = tunnel?.nodeId ?? null;
    const selected =
        picked ??
        active ??
        (nodes.find((node) => !unreachable(node)) ?? nodes[0])?.id ??
        profiles[0]?.id ??
        null;
    const chosen = nodes.find(({ id }) => id === selected) ?? null;
    const chosenProfile = profiles.find(({ id }) => id === selected) ?? null;

    function choose(id: string): void {
        setPicked(id);
        setFocused({ id, at: Date.now() });
    }

    function tunnelError(code: string): string {
        return t(`connect.tunnel.${TUNNEL_CODES.has(code) ? (code as TunnelCode) : "failed"}`);
    }

    /** A device holds a way in: its line dims until the server drops it. */
    const [removingId, setRemovingId] = useState<string | null>(null);

    function remove(id: string): void {
        setError(null);
        setRemovingId(id);
        startTransition(async () => {
            const result = await actions.removeVpnDeviceAction(id);
            if (result.error !== undefined) setError(result.error);
            read.reload();
        });
    }

    function connect(node: Node): void {
        if (!desktop) return;
        setError(null);
        startTransition(async () => {
            const publicKey = await desktop.key();
            if (!publicKey) return setError(t("connect.tunnel.denied"));
            const result = await actions.connectThisDeviceAction({
                nodeId: node.id,
                name: await desktop.deviceName(),
                publicKey
            });
            if (result.error !== undefined) return setError(result.error);
            const up = await desktop.up({ ...result.connection, nodeId: node.id });
            if (!up.ok) setError(tunnelError(up.error));
            if (!up.ok && up.error === "noAnswer") setError(await whyNoAnswer(node.id));
            setTunnel(await desktop.status());
            read.reload();
        });
    }

    /** Polaris knocks on the server's port itself, to say what is in the way. */
    async function whyNoAnswer(nodeId: string): Promise<string> {
        const answer = await actions.checkVpnNodeAnswerAction(nodeId).catch(() => null);
        if (!answer || answer.error !== undefined || answer.check.verdict === "unknown") {
            return t("connect.tunnel.noAnswer");
        }
        const { verdict, endpoint, port } = answer.check;
        return t(`connect.tunnel.${verdict === "blocked" ? "portBlocked" : "portOpen"}`, {
            address: endpoint,
            port: String(port)
        });
    }

    function connectProfile(id: string): void {
        if (!desktop) return;
        setError(null);
        startTransition(async () => {
            const opened = await openProfileAction(id);
            if (opened.error !== undefined) return setError(opened.error);
            const { profile } = opened;
            const [address = "", ...moreAddresses] = profile.addresses;
            const up = await desktop.up({
                nodeId: id,
                address,
                dns: profile.dns,
                nodePublicKey: profile.publicKey,
                endpoint: profile.endpoint,
                port: profile.port,
                own: {
                    privateKey: profile.privateKey,
                    presharedKey: profile.presharedKey,
                    moreAddresses,
                    allowedIps: profile.allowedIps,
                    mtu: profile.mtu
                }
            });
            if (!up.ok) setError(tunnelError(up.error));
            setTunnel(await desktop.status());
        });
    }

    function disconnect(): void {
        if (!desktop) return;
        setError(null);
        startTransition(async () => {
            const down = await desktop.down();
            if (!down.ok) setError(tunnelError(down.error));
            setTunnel(await desktop.status());
        });
    }

    return (
        <div className="relative h-full min-w-0 overflow-hidden bg-surface">
            <WorldMap
                fill
                label={t("connect.map")}
                places={places}
                selected={selected}
                active={active}
                focus={focused}
                onSelect={setPicked}
            />
            <aside
                aria-label={t("map.panel")}
                className="absolute inset-x-2 bottom-2 z-10 flex max-h-[55%] min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-elevated/95 shadow-lg backdrop-blur sm:inset-x-auto sm:bottom-3 sm:start-3 sm:top-3 sm:max-h-none sm:w-80"
            >
                <header className="flex min-w-0 flex-col gap-0.5 border-b border-border px-4 py-3">
                    <h1 className="truncate text-base font-semibold">{t("page.title")}</h1>
                    <p className="text-xs text-muted-foreground">{t("page.description")}</p>
                </header>
                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain p-3">
                    {read.error ? <p className="text-sm text-danger">{read.error}</p> : null}
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    {blocked ? (
                        <p className="text-sm text-warning">{t(`connect.standing.${blocked}`)}</p>
                    ) : null}
                    {data && data.dataLimitGb !== null ? (
                        <p className="text-sm text-muted-foreground">
                            {t("connect.usage", {
                                used: gib(data.usedBytes),
                                limit: data.dataLimitGb
                            })}
                        </p>
                    ) : null}

                    <section className="flex min-w-0 flex-col gap-2">
                        <h2 className="text-sm font-medium">{t("connect.locations")}</h2>
                        {data === null ? (
                            <ui.Skeleton className="h-24 w-full" />
                        ) : nodes.length === 0 ? (
                            <div className="flex flex-col gap-2 text-sm text-muted-foreground">
                                <p>{t("connect.noNodes")}</p>
                                {isAdmin ? (
                                    <Link
                                        href="/admin/apps/vpn/settings"
                                        className="w-fit text-primary hover:underline"
                                    >
                                        {t("connect.setUp")}
                                    </Link>
                                ) : null}
                            </div>
                        ) : (
                            <>
                                <div className="relative min-w-0">
                                    <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                                    <ui.Input
                                        type="search"
                                        className="ps-9"
                                        placeholder={t("map.search")}
                                        aria-label={t("map.search")}
                                        value={query}
                                        onChange={(event) => setQuery(event.target.value)}
                                    />
                                </div>
                                {found.length === 0 ? (
                                    <p className="text-sm text-muted-foreground">
                                        {t("map.noMatch")}
                                    </p>
                                ) : (
                                    <LocationList
                                        nodes={found}
                                        selected={selected}
                                        active={active}
                                        where={where}
                                        unreachable={unreachable}
                                        onSelect={choose}
                                    />
                                )}
                            </>
                        )}
                        {data ? (
                            <OwnVpns
                                profiles={profiles}
                                selected={selected}
                                active={active}
                                where={(profile) =>
                                    [
                                        profile.city,
                                        profile.country
                                            ? countryName(profile.country, locale)
                                            : null
                                    ]
                                        .filter(Boolean)
                                        .join(", ")
                                }
                                onSelect={choose}
                                onChanged={read.reload}
                                onError={setError}
                            />
                        ) : null}
                        {chosen && chosen.id !== active && unreachable(chosen) ? (
                            <p className="text-xs text-warning">
                                {t("connect.unreachableHint")}{" "}
                                {isAdmin ? (
                                    <Link
                                        href="/admin/apps/vpn/settings"
                                        className="text-primary hover:underline"
                                    >
                                        {t("connect.unreachableFix")}
                                    </Link>
                                ) : null}
                            </p>
                        ) : null}
                        {chosen?.exit === "tor" ? (
                            <p className="text-xs text-muted-foreground">{t("connect.torHint")}</p>
                        ) : null}
                    </section>

                    {desktop ? (
                        <div className="flex flex-wrap items-center gap-2">
                            {active ? (
                                <ui.Button
                                    variant="outline"
                                    disabled={pending}
                                    onClick={disconnect}
                                >
                                    <Power />
                                    {t("connect.disconnect")}
                                </ui.Button>
                            ) : null}
                            {chosenProfile && chosenProfile.id !== active ? (
                                <ui.Button
                                    className="min-w-0 max-w-full"
                                    disabled={pending}
                                    onClick={() => connectProfile(chosenProfile.id)}
                                >
                                    <Power />
                                    <span className="min-w-0 truncate">
                                        {t(active ? "connect.switchTo" : "connect.connectTo", {
                                            name: chosenProfile.name
                                        })}
                                    </span>
                                </ui.Button>
                            ) : null}
                            {chosen && chosen.id !== active ? (
                                <ui.Button
                                    className="min-w-0 max-w-full"
                                    disabled={pending || !!blocked || unreachable(chosen)}
                                    onClick={() => connect(chosen)}
                                >
                                    <Power />
                                    <span className="min-w-0 truncate">
                                        {t(active ? "connect.switchTo" : "connect.connectTo", {
                                            name: chosen.name
                                        })}
                                    </span>
                                </ui.Button>
                            ) : null}
                        </div>
                    ) : (
                        <div className="flex min-w-0 flex-col gap-1 text-sm">
                            <p className="text-muted-foreground">{t("connect.useApps")}</p>
                            <Link
                                href="/account/downloads"
                                className="w-fit text-primary hover:underline"
                            >
                                {t("connect.getApps")}
                            </Link>
                            <p className="text-xs text-muted-foreground">
                                {t("connect.noPhoneApp")}
                            </p>
                        </div>
                    )}
                    {isAdmin ? (
                        <Link
                            href="/admin/domains/remote-access"
                            className="w-fit text-sm text-primary hover:underline"
                        >
                            {t("connect.remoteAccess")}
                        </Link>
                    ) : null}

                    <section className="flex min-w-0 flex-col gap-2 border-t border-border pt-4">
                        <div className="flex min-w-0 flex-col gap-0.5">
                            <h2 className="text-sm font-medium">{t("connect.devices")}</h2>
                            <p className="text-xs text-muted-foreground">
                                {t("connect.devicesHint")}
                            </p>
                        </div>
                        {data === null ? (
                            <ui.Skeleton className="h-16 w-full" />
                        ) : data.devices.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("connect.empty")}</p>
                        ) : (
                            <ul className="flex flex-col gap-2">
                                {data.devices.map((device) => {
                                    const seen = device.lastHandshake
                                        ? new Date(device.lastHandshake).getTime()
                                        : 0;
                                    const online = Date.now() - seen < ONLINE_MS;
                                    return (
                                        <li
                                            key={device.id}
                                            inert={(pending && removingId === device.id) || undefined}
                                            className={cn(
                                                "flex min-w-0 flex-nowrap items-center gap-2 text-sm",
                                                (pending && removingId === device.id) && removingRow
                                            )}
                                        >
                                            <span className="flex min-w-0 flex-1 flex-col">
                                                <span
                                                    className="truncate font-medium"
                                                    title={device.name}
                                                >
                                                    {device.name}
                                                </span>
                                                <span
                                                    className="truncate text-xs text-muted-foreground"
                                                    title={device.node.name}
                                                >
                                                    {device.node.name}
                                                </span>
                                            </span>
                                            {device.node.exit === "tor" ? (
                                                <ui.Badge variant="neutral">
                                                    {t("connect.tor")}
                                                </ui.Badge>
                                            ) : null}
                                            <ui.Badge variant={online ? "success" : "neutral"}>
                                                {online
                                                    ? t("connect.online")
                                                    : t("connect.offline")}
                                            </ui.Badge>
                                            <ui.Button
                                                size="icon"
                                                variant="ghost"
                                                aria-label={t("connect.remove")}
                                                title={t("connect.remove")}
                                                disabled={pending}
                                                onClick={() => remove(device.id)}
                                            >
                                                <Trash2 />
                                            </ui.Button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                        {data?.moreDevices ? (
                            <Link
                                href="/vpn/devices"
                                className="w-fit text-sm text-primary hover:underline"
                            >
                                {t("connect.allDevices")}
                            </Link>
                        ) : null}
                    </section>
                </div>
            </aside>
        </div>
    );
}

/** A location's row height before it is measured: a name and a place. */
const LOCATION_ESTIMATE = 52;

/**
 * The locations, drawn only as they scroll into the panel's own list, so a long
 * list costs what a screenful does.
 */
function LocationList({
    nodes,
    selected,
    active,
    where,
    unreachable,
    onSelect
}: {
    nodes: readonly Node[];
    selected: string | null;
    active: string | null;
    where: (node: Node) => string;
    unreachable: (node: Node) => boolean;
    onSelect: (id: string) => void;
}) {
    const t = useTranslations("vpn");
    const scroller = useRef<HTMLDivElement>(null);
    const virtualizer = useVirtualizer({
        count: nodes.length,
        getScrollElement: () => scroller.current,
        estimateSize: () => LOCATION_ESTIMATE,
        overscan: 6,
        getItemKey: (index) => nodes[index]!.id
    });

    useEffect(() => {
        const index = nodes.findIndex(({ id }) => id === selected);
        if (index >= 0) virtualizer.scrollToIndex(index, { align: "auto" });
    }, [selected]);

    return (
        <div
            ref={scroller}
            role="radiogroup"
            aria-label={t("connect.locations")}
            className="max-h-72 min-h-0 min-w-0 overflow-y-auto overscroll-contain"
        >
            <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
                {virtualizer.getVirtualItems().map((item) => {
                    const node = nodes[item.index]!;
                    return (
                        <button
                            key={item.key}
                            ref={virtualizer.measureElement}
                            data-index={item.index}
                            type="button"
                            role="radio"
                            aria-checked={node.id === selected}
                            onClick={() => onSelect(node.id)}
                            className={ui.cn(
                                "absolute start-0 top-0 flex w-full min-w-0 items-center gap-2 rounded-md px-3 py-2 text-start text-sm",
                                node.id === selected ? "bg-muted" : "hover:bg-muted/60"
                            )}
                            style={{ transform: `translateY(${item.start}px)` }}
                        >
                            <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate font-medium" title={node.name}>
                                    {node.name}
                                </span>
                                {where(node) ? (
                                    <span className="truncate text-xs text-muted-foreground">
                                        {node.country ? (
                                            <ui.CountryFlag
                                                code={node.country}
                                                className="me-1.5 align-middle"
                                            />
                                        ) : null}
                                        {where(node)}
                                    </span>
                                ) : null}
                            </span>
                            {node.exit === "tor" ? (
                                <ui.Badge variant="neutral">{t("connect.tor")}</ui.Badge>
                            ) : null}
                            {node.id === active ? (
                                <ui.Badge variant="success">{t("connect.online")}</ui.Badge>
                            ) : unreachable(node) ? (
                                <ui.Badge variant="warning">{t("connect.unreachable")}</ui.Badge>
                            ) : null}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}
