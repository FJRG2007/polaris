"use client";

/**
 * The three-dots menu of a Wi-Fi row. What it offers comes from `wifiRowMenu`, so the
 * rules for each state live in one tested place; an item that cannot be used now is
 * shown disabled with the reason beside it. Reordering is by dragging, so no item
 * moves a row.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import {
    Clock,
    Copy,
    DoorOpen,
    Download,
    ExternalLink,
    Eye,
    KeyRound,
    MoreHorizontal,
    Pause,
    Pencil,
    Play,
    Share2,
    Trash2,
    Unplug,
    Users
} from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { networkHref } from "../networks/network-links";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { WifiNetwork } from "@/lib/router/equipment/wifi-rows";
import { wifiRowMenu, type RowContext, type RowItemId } from "@/lib/router/equipment/wifi-row";

const ICONS: Readonly<Record<RowItemId, ReactNode>> = {
    share: <Share2 className="size-3.5" aria-hidden />,
    password: <Eye className="size-3.5" aria-hidden />,
    edit: <Pencil className="size-3.5" aria-hidden />,
    open: <ExternalLink className="size-3.5" aria-hidden />,
    guests: <DoorOpen className="size-3.5" aria-hidden />,
    pause: <Pause className="size-3.5" aria-hidden />,
    resume: <Play className="size-3.5" aria-hidden />,
    schedule: <Clock className="size-3.5" aria-hidden />,
    duplicate: <Copy className="size-3.5" aria-hidden />,
    export: <Download className="size-3.5" aria-hidden />,
    devices: <Users className="size-3.5" aria-hidden />,
    disconnect: <Unplug className="size-3.5" aria-hidden />,
    changePassword: <KeyRound className="size-3.5" aria-hidden />,
    delete: <Trash2 className="size-3.5" aria-hidden />
};

export function WifiRowMenu({
    network,
    routerId,
    context,
    onAction
}: {
    network: WifiNetwork;
    routerId: string;
    context: RowContext;
    onAction: (id: RowItemId) => void;
}) {
    const t = useTranslations("router");
    const items = wifiRowMenu(network, context);
    const ssid = network.wifi.ssid;
    const link = (id: RowItemId) =>
        id === "open"
            ? networkHref(routerId, network.id, { back: "/router/wifi" })
            : id === "devices"
              ? `/router/clients?${new URLSearchParams({ router: routerId, network: network.id })}`
              : null;

    return (
        <ui.DropdownMenu>
            <ui.DropdownMenuTrigger asChild>
                <ui.Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={t("wifiPage.menu.for", { name: ssid })}
                    title={t("wifiPage.menu.more")}
                    onClick={(event) => event.stopPropagation()}
                >
                    <MoreHorizontal className="size-4" aria-hidden />
                </ui.Button>
            </ui.DropdownMenuTrigger>
            <ui.DropdownMenuContent align="end" className="w-60">
                {items.map((item, index) => {
                    const href = link(item.id);
                    const disabled = item.state === "disabled";
                    const label = t(`wifiPage.menu.items.${item.id}`);
                    const body = (
                        <>
                            {ICONS[item.id]}
                            <span className="flex min-w-0 flex-col">
                                <span className="truncate" title={label}>
                                    {label}
                                </span>
                                {item.reason ? (
                                    <span className="truncate text-xs text-muted-foreground">
                                        {t(`wifiPage.menu.reasons.${item.reason}`)}
                                    </span>
                                ) : null}
                            </span>
                        </>
                    );
                    const separated = item.id === "delete" && index > 0;
                    return (
                        <Fragment key={item.id}>
                            {separated ? <ui.DropdownMenuSeparator /> : null}
                            {href && !disabled ? (
                                <ui.DropdownMenuItem asChild>
                                    <Link href={href} className="no-underline">
                                        {body}
                                    </Link>
                                </ui.DropdownMenuItem>
                            ) : (
                                <ui.DropdownMenuItem
                                    disabled={disabled}
                                    variant={item.id === "delete" ? "danger" : undefined}
                                    onSelect={() => onAction(item.id)}
                                >
                                    {body}
                                </ui.DropdownMenuItem>
                            )}
                        </Fragment>
                    );
                })}
            </ui.DropdownMenuContent>
        </ui.DropdownMenu>
    );
}
