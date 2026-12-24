"use client";

/**
 * The devices that connect to the VPN's own servers from the Polaris app or
 * extension: the reader's own, or every one for an administrator, with whose it
 * is. A device appears the first time it connects, so adding one is getting the
 * apps; there is nothing to install from anybody else.
 *
 * A table read a page at a time, searched and cut by the database (see
 * `vpn-table.tsx`); only the rows wait on the server, the heading and the link
 * paint first.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { Trash2 } from "lucide-react";
import { useState, useTransition } from "react";
import * as actions from "../connect-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type * as service from "@/lib/vpn/wireguard-service";
import { DEVICE_FILTERS, ONLINE_MS, type DeviceFilter } from "@/lib/vpn/list-query";
import {
    ACTIONS_CELL,
    ACTIONS_ROW,
    CELL,
    useVpnTable,
    VpnTable,
    VpnTableToolbar
} from "../vpn-table";

type Device = service.DeviceRowView;

/** A row's height before it is measured: one line of text and a badge. */
const ROW_ESTIMATE = 45;

export function AppDevicesSection({ isAdmin }: { isAdmin: boolean }) {
    const t = useTranslations("vpn");
    const table = useVpnTable<Device, DeviceFilter>({
        cacheKey: "app-devices",
        load: actions.listVpnAppDevicesAction,
        filter: "all"
    });
    const [removing, setRemoving] = useState<Device | null>(null);
    const [pending, startTransition] = useTransition();
    const [error, setError] = useState<string | null>(null);

    function remove(device: Device): void {
        setError(null);
        startTransition(async () => {
            const result = await actions
                .removeVpnDeviceAction(device.id)
                .catch(() => ({ error: t("errors.generic") }));
            if (result.error !== undefined) {
                setError(result.error);
                return;
            }
            setRemoving(null);
            await table.list.refresh();
        });
    }

    const addDevice = (
        <ui.Button asChild size="sm">
            <Link href="/account/downloads">{t("appDevices.add")}</Link>
        </ui.Button>
    );
    const columns = [
        { label: t("table.devices.columns.device"), className: "w-full max-w-0" },
        { label: t("table.devices.columns.status") },
        { label: t("table.devices.columns.server"), className: "hidden sm:table-cell" },
        ...(isAdmin
            ? [{ label: t("table.devices.columns.owner"), className: "hidden md:table-cell" }]
            : []),
        { label: t("table.actions"), className: "sr-only" }
    ];

    return (
        <section className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 text-sm text-muted-foreground">
                    {isAdmin ? t("appDevices.adminIntro") : t("appDevices.intro")}
                </p>
                {addDevice}
            </div>
            <VpnTableToolbar
                state={table}
                searchLabel={t("table.devices.search")}
                filterLabel={t("table.filter")}
                filters={DEVICE_FILTERS.map((value) => ({
                    value,
                    label: t(`table.devices.filters.${value}`)
                }))}
            />
            <VpnTable
                state={table}
                columns={columns}
                estimate={ROW_ESTIMATE}
                getKey={(device) => device.id}
                noMatch={t("table.noMatch")}
                empty={
                    <ui.EmptyState
                        title={t("appDevices.emptyTitle")}
                        description={t("appDevices.emptyBody")}
                        action={addDevice}
                    />
                }
                renderRow={(device, row) => {
                    const seen = device.lastHandshake
                        ? new Date(device.lastHandshake).getTime()
                        : 0;
                    const online = Date.now() - seen < ONLINE_MS;
                    const owner = device.user.name || device.user.email;
                    return (
                        <tr key={device.id} {...row} className="border-t border-border">
                            <td className={ui.cn(CELL, "w-full max-w-0")}>
                                <span className="block truncate font-medium" title={device.name}>
                                    {device.name}
                                </span>
                            </td>
                            <td className={ui.cn(CELL, "whitespace-nowrap")}>
                                <ui.Badge variant={online ? "success" : "neutral"}>
                                    {online ? t("connect.online") : t("connect.offline")}
                                </ui.Badge>
                            </td>
                            <td className={ui.cn(CELL, "hidden max-w-48 sm:table-cell")}>
                                <span className="flex min-w-0 items-center gap-2">
                                    <span
                                        className="min-w-0 truncate text-muted-foreground"
                                        title={device.node.name}
                                    >
                                        {device.node.name}
                                    </span>
                                    {device.node.exit === "tor" ? (
                                        <ui.Badge variant="neutral">{t("connect.tor")}</ui.Badge>
                                    ) : null}
                                </span>
                            </td>
                            {isAdmin ? (
                                <td className={ui.cn(CELL, "hidden max-w-56 md:table-cell")}>
                                    <span
                                        className="block truncate text-xs text-muted-foreground"
                                        title={device.user.email}
                                    >
                                        {owner}
                                    </span>
                                </td>
                            ) : null}
                            <td className={ACTIONS_CELL}>
                                <div className={ACTIONS_ROW}>
                                    <ui.Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={t("connect.remove")}
                                        title={t("connect.remove")}
                                        disabled={pending}
                                        onClick={() => setRemoving(device)}
                                    >
                                        <Trash2 />
                                    </ui.Button>
                                </div>
                            </td>
                        </tr>
                    );
                }}
            />
            <ui.ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => !open && setRemoving(null)}
                kind={t("devices.kind")}
                name={removing?.name ?? ""}
                description={t("appDevices.removeBody")}
                confirmLabel={t("connect.remove")}
                pending={pending}
                error={error}
                onConfirm={() => removing && remove(removing)}
            />
        </section>
    );
}
