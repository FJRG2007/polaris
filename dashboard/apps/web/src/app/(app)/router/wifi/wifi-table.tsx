"use client";

/**
 * The Wi-Fi networks of a router's plan in the table every list here is: a
 * search and cuts by security, band, role and whether the name is hidden. The
 * plan is small (a router holds a handful of networks), so search and cuts run
 * over what was read rather than asking again; a new plan reads the rows again.
 */

import * as ui from "@polaris/ui";
import type { ShareMode } from "./share-dialog";
import { useCallback, useMemo } from "react";
import { KeyRound, Plus, RadioTower, Share2 } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { LoadPage } from "@/components/paged-list/use-paged-list";
import type { NetworkPlan, RouterNetwork } from "@/lib/router/equipment/networks";
import {
    CELL,
    PagedTable,
    PagedTableFilter,
    PagedTableToolbar,
    usePagedTable,
    type Narrowing
} from "@/components/paged-list/paged-table";
import {
    effectiveBands,
    NO_WIFI_FILTER,
    WIFI_FILTER_VALUES,
    wifiRows,
    type WifiFilter,
    type WifiNetwork
} from "@/lib/router/equipment/wifi-rows";

export interface RouterChoice {
    readonly value: string;
    readonly label: string;
}

export function WifiTable({
    plan,
    routers,
    routerId,
    onRouter,
    onOpen,
    onAdd,
    onShare,
    kept,
    full
}: {
    plan: NetworkPlan;
    routers: readonly RouterChoice[];
    routerId: string;
    onRouter: (id: string) => void;
    onOpen: (network: RouterNetwork) => void;
    onAdd: () => void;
    /** Show the password, or share the network; offered only where Polaris keeps the password. */
    onShare: (network: RouterNetwork, mode: ShareMode) => void;
    kept: readonly string[];
    full: boolean;
}) {
    const t = useTranslations("router");
    const everyone = useMemo(() => wifiRows(plan, "", NO_WIFI_FILTER), [plan]);
    // A new object is read as the plan having changed: the rows are read again from it.
    const first = useMemo(() => ({ items: everyone, next: null }), [everyone]);
    const load = useCallback<LoadPage<WifiNetwork, Narrowing<WifiFilter>>>(
        async (_cursor, { query, filter }) => ({
            items: wifiRows(plan, query, filter),
            next: null
        }),
        [plan]
    );
    const table = usePagedTable<WifiNetwork, WifiFilter>({
        cacheKey: `router-wifi:${routerId}`,
        load,
        filter: NO_WIFI_FILTER,
        first
    });
    const { filter } = table;
    const columns = [
        { label: t("wifiPage.columns.ssid") },
        { label: t("wifiPage.columns.network") },
        { label: t("wifiPage.columns.security") },
        { label: t("wifiPage.columns.bands") },
        { label: t("wifiPage.columns.hidden") },
        { label: t("wifiPage.columns.isolation") },
        { label: t("wifiShare.column"), className: "w-px" }
    ];
    const addButton = (
        <ui.Button
            size="sm"
            aria-disabled={full}
            title={full ? t("wifiPage.full") : undefined}
            onClick={onAdd}
        >
            <Plus className="size-4" aria-hidden />
            {t("wifiPage.add")}
        </ui.Button>
    );
    const cut = <V extends string>(
        key: keyof WifiFilter,
        label: string,
        all: string,
        values: readonly V[],
        name: (value: V) => string
    ) => (
        <PagedTableFilter<string>
            label={label}
            value={filter[key]}
            options={[
                { value: "all", label: all },
                ...values.map((value) => ({ value, label: name(value) }))
            ]}
            onChange={(next) => table.setFilter({ ...filter, [key]: next })}
        />
    );

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <PagedTableToolbar
                query={table.query}
                setQuery={table.setQuery}
                searchLabel={t("wifiPage.search")}
            >
                {routers.length > 1 ? (
                    <ui.Select
                        className="sm:w-44"
                        aria-label={t("wifiPage.router")}
                        value={routerId}
                        onValueChange={onRouter}
                        options={routers.map((one) => ({ value: one.value, label: one.label }))}
                    />
                ) : null}
                {cut(
                    "security",
                    t("wifiPage.filters.security"),
                    t("wifiPage.filters.securityAll"),
                    WIFI_FILTER_VALUES.security,
                    (value) => t(`equipment.securityNames.${value}`)
                )}
                {cut(
                    "band",
                    t("wifiPage.filters.band"),
                    t("wifiPage.filters.bandAll"),
                    WIFI_FILTER_VALUES.band,
                    (value) => t(`equipment.bandNames.${value}`)
                )}
                {cut(
                    "role",
                    t("wifiPage.filters.role"),
                    t("wifiPage.filters.roleAll"),
                    WIFI_FILTER_VALUES.role,
                    (value) => t(`equipment.roles.${value}`)
                )}
                {cut(
                    "visibility",
                    t("wifiPage.filters.visibility"),
                    t("wifiPage.filters.visibilityAll"),
                    ["hidden", "visible"] as const,
                    (value) => t(`wifiPage.filters.${value}`)
                )}
                <div className="sm:ms-auto">{addButton}</div>
            </PagedTableToolbar>
            <PagedTable<WifiNetwork>
                state={table}
                columns={columns}
                estimate={52}
                getKey={(network) => network.id}
                noMatch={t("wifiPage.noMatch")}
                empty={
                    <ui.EmptyState
                        icon={<RadioTower className="size-5" aria-hidden />}
                        title={t("wifiPage.emptyTitle")}
                        description={t("wifiPage.emptyBody")}
                        action={addButton}
                    />
                }
                renderRow={(network, row) => (
                    <tr
                        {...row}
                        className="cursor-pointer border-t border-border hover:bg-card-hover"
                        onClick={() => onOpen(network)}
                    >
                        <td className={ui.cn(CELL, "max-w-56")}>
                            <button
                                type="button"
                                className="block max-w-full truncate rounded-sm text-start font-medium hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                                title={network.wifi.ssid}
                                aria-label={t("wifiPage.open", { name: network.wifi.ssid })}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onOpen(network);
                                }}
                            >
                                {network.wifi.ssid}
                            </button>
                        </td>
                        <td className={ui.cn(CELL, "max-w-48")}>
                            <span className="flex min-w-0 items-center gap-2">
                                <span className="truncate" title={network.name}>
                                    {network.name}
                                </span>
                                <ui.Badge>
                                    {t("equipment.vlanBadge", { vlan: network.vlan })}
                                </ui.Badge>
                            </span>
                        </td>
                        <td className={CELL}>
                            {t(`equipment.securityNames.${network.wifi.security}`)}
                        </td>
                        <td className={ui.cn(CELL, "text-muted-foreground")}>
                            {effectiveBands(network.wifi.bands)
                                .map((band) => t(`equipment.bandNames.${band}`))
                                .join(", ")}
                        </td>
                        <td className={CELL}>
                            {network.wifi.hidden ? (
                                <ui.Badge variant="warning">{t("wifiPage.hiddenYes")}</ui.Badge>
                            ) : (
                                <span className="text-muted-foreground">
                                    {t("wifiPage.hiddenNo")}
                                </span>
                            )}
                        </td>
                        <td className={CELL}>
                            {network.wifi.isolation ? (
                                <ui.Badge>{t("wifiPage.isolatedYes")}</ui.Badge>
                            ) : (
                                <span className="text-muted-foreground">
                                    {t("wifiPage.isolatedNo")}
                                </span>
                            )}
                        </td>
                        <td className={ui.cn(CELL, "whitespace-nowrap")}>
                            <span className="flex items-center justify-end gap-1">
                                {kept.includes(network.id) ? (
                                    <>
                                        <ui.Button
                                            size="sm"
                                            variant="ghost"
                                            title={t("wifiShare.show")}
                                            aria-label={t("wifiShare.showNamed", {
                                                name: network.wifi.ssid
                                            })}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                onShare(network, "password");
                                            }}
                                        >
                                            <KeyRound className="size-4" aria-hidden />
                                        </ui.Button>
                                        <ui.Button
                                            size="sm"
                                            variant="ghost"
                                            title={t("wifiShare.share")}
                                            aria-label={t("wifiShare.shareNamed", {
                                                name: network.wifi.ssid
                                            })}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                onShare(network, "share");
                                            }}
                                        >
                                            <Share2 className="size-4" aria-hidden />
                                        </ui.Button>
                                    </>
                                ) : null}
                            </span>
                        </td>
                    </tr>
                )}
            />
        </div>
    );
}
