"use client";

/**
 * One piece of equipment on the Router landing: its name and where it opens,
 * then what it is doing now. The header paints from the list at once; the body
 * shows its own skeleton until the device answers, then is read again while the
 * tab is open.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import { DoorOpen, Router, Wifi } from "lucide-react";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { providerOf } from "@/lib/router/equipment/providers";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { EquipmentSummary } from "@/lib/router/equipment/schema";
import type {
    ControllerCard,
    EquipmentCard,
    OverviewAlert,
    RouterCard
} from "@/lib/router/overview";
import { ReadFailure } from "./read-failure";
import { readCardAction } from "./overview-actions";
import { networkHref } from "./networks/network-links";
import { PortalDialog } from "./equipment/portal-dialog";

/** How often a card is read again while the page is in view. */
const REFRESH_MS = 30_000;

type Translate = ReturnType<typeof useTranslations>;

export function alertText(t: Translate, alert: OverviewAlert): string {
    return "name" in alert
        ? t(`overview.alerts.${alert.code}`, { name: alert.name })
        : t(`overview.alerts.${alert.code}`);
}

export function OverviewCard({ item }: { item: EquipmentSummary }) {
    const t = useTranslations("router");
    const read = useVpnRead<{ card: EquipmentCard }>(
        `router:overview:${item.id}`,
        () => readCardAction({ id: item.id }),
        t("errors.generic")
    );
    const { poll } = read;
    useEffect(() => ui.pollWhileVisible(poll, REFRESH_MS), [poll]);
    const card = read.data?.card ?? null;
    const provider = providerOf(item.kind);
    const Icon = provider.role === "router" ? Router : Wifi;
    return (
        <ui.Card>
            <ui.CardHeader className="flex min-w-0 flex-row flex-wrap items-center gap-2">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <ui.CardTitle className="min-w-0 truncate" title={item.name}>
                    <Link
                        href={`/router/equipment?item=${encodeURIComponent(item.id)}`}
                        className="hover:underline"
                    >
                        {item.name}
                    </Link>
                </ui.CardTitle>
                <span
                    className="min-w-0 truncate font-mono text-xs text-muted-foreground"
                    title={`${item.host}:${item.port}`}
                >
                    {item.host}
                </span>
                <ui.Badge>{`${provider.brand} ${provider.product}`}</ui.Badge>
                {card ? <Health card={card} t={t} /> : null}
                <ui.Button asChild variant="ghost" size="sm" className="ms-auto shrink-0">
                    <Link href={`/router/equipment?item=${encodeURIComponent(item.id)}`}>
                        {t("overview.open")}
                    </Link>
                </ui.Button>
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-3">
                <ReadFailure error={card ? null : read.error} onRetry={read.reload} />
                {card === null ? (
                    read.error ? null : (
                        <ui.Skeleton className="h-24 w-full" />
                    )
                ) : card.kind === "router" ? (
                    <RouterBody routerId={item.id} card={card} t={t} />
                ) : (
                    <ControllerBody itemId={item.id} card={card} t={t} />
                )}
            </ui.CardBody>
        </ui.Card>
    );
}

function Health({ card, t }: { card: EquipmentCard; t: Translate }) {
    return card.alerts.length > 0 ? (
        <ui.Badge variant="warning">{t("overview.needsLook", { count: card.alerts.length })}</ui.Badge>
    ) : (
        <ui.Badge variant="success">{t("overview.healthy")}</ui.Badge>
    );
}

function Alerts({ alerts, t }: { alerts: readonly OverviewAlert[]; t: Translate }) {
    if (alerts.length === 0) return null;
    return (
        <ul className="flex min-w-0 flex-col gap-1" role="status">
            {alerts.map((alert, at) => (
                <li key={at} className="min-w-0 text-sm text-warning">
                    {alertText(t, alert)}
                </li>
            ))}
        </ul>
    );
}

function Region({
    title,
    action,
    children
}: {
    title: string;
    action?: React.ReactNode;
    children: React.ReactNode;
}) {
    return (
        <section className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-medium uppercase text-muted-foreground">{title}</h3>
                {action}
            </div>
            {children}
        </section>
    );
}

const LINE_VARIANT = { active: "success", standby: "neutral", down: "danger" } as const;

function RouterBody({ routerId, card, t }: { routerId: string; card: RouterCard; t: Translate }) {
    const [portal, setPortal] = useState<{ id: string; name: string; mode: "register" | "voucher" | "both" } | null>(null);
    const here = "/router";
    return (
        <>
            <Alerts alerts={card.alerts} t={t} />
            <p className="min-w-0 truncate text-xs text-muted-foreground">
                {[card.board, card.version, card.uptime].filter(Boolean).join(" - ")}
                {card.clients !== null ? ` - ${t("overview.devices", { count: card.clients })}` : ""}
            </p>
            <Region
                title={t("overview.lines")}
                action={
                    card.mode ? (
                        <ui.Badge variant="neutral">{t(`overview.mode.${card.mode}`)}</ui.Badge>
                    ) : null
                }
            >
                {card.lines.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("overview.noLines")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col gap-1">
                        {card.lines.map((line) => (
                            <li
                                key={line.interface}
                                className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
                            >
                                <span className="min-w-0 truncate font-medium" title={line.name}>
                                    {line.name}
                                </span>
                                <span className="font-mono text-xs text-muted-foreground">
                                    {line.interface}
                                </span>
                                {line.address ? (
                                    <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                                        {line.address}
                                    </span>
                                ) : null}
                                <ui.Badge variant={LINE_VARIANT[line.state]} className="ms-auto">
                                    {t(`overview.line.${line.state}`)}
                                </ui.Badge>
                            </li>
                        ))}
                    </ul>
                )}
                <More shown={card.lines.length} total={card.linesTotal} href="/router/equipment" t={t} />
            </Region>
            <Region
                title={t("overview.networks")}
                action={
                    <ui.Button asChild variant="ghost" size="sm">
                        <Link href="/router/clients">{t("overview.clients")}</Link>
                    </ui.Button>
                }
            >
                {card.networks.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("overview.noNetworks")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col gap-1">
                        {card.networks.map((network) => (
                            <li
                                key={network.id}
                                className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
                            >
                                <Link
                                    href={networkHref(routerId, network.id, { back: here })}
                                    className="min-w-0 truncate font-medium hover:underline"
                                    title={network.name}
                                >
                                    {network.name}
                                </Link>
                                <span className="text-xs text-muted-foreground">
                                    {`VLAN ${network.vlan}`}
                                </span>
                                {network.ssid ? (
                                    <span
                                        className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
                                        title={network.ssid}
                                    >
                                        <Wifi className="size-3.5 shrink-0" aria-hidden />
                                        <span className="truncate">{network.ssid}</span>
                                    </span>
                                ) : null}
                                {network.portal ? (
                                    <ui.Badge variant="primary">{t("portal.badge")}</ui.Badge>
                                ) : null}
                                <span className="ms-auto flex shrink-0 items-center gap-2">
                                    {network.clients !== null ? (
                                        <span className="text-xs text-muted-foreground">
                                            {t("overview.devices", { count: network.clients })}
                                        </span>
                                    ) : null}
                                    {network.portal ? (
                                        <ui.Button
                                            variant="ghost"
                                            size="sm"
                                            onClick={() =>
                                                setPortal({
                                                    id: network.id,
                                                    name: network.name,
                                                    mode: network.portal!
                                                })
                                            }
                                        >
                                            <DoorOpen aria-hidden />
                                            {t("portal.manage")}
                                        </ui.Button>
                                    ) : null}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                <More
                    shown={card.networks.length}
                    total={card.networksTotal}
                    href="/router/equipment"
                    t={t}
                />
            </Region>
            {portal ? (
                <PortalDialog
                    routerId={routerId}
                    networkId={portal.id}
                    networkName={portal.name}
                    mode={portal.mode}
                    onClose={() => setPortal(null)}
                />
            ) : null}
        </>
    );
}

const AP_VARIANT = {
    connected: "success",
    offline: "danger",
    pending: "warning",
    other: "neutral"
} as const;

function ControllerBody({
    itemId,
    card,
    t
}: {
    itemId: string;
    card: ControllerCard;
    t: Translate;
}) {
    return (
        <>
            <Alerts alerts={card.alerts} t={t} />
            <p className="min-w-0 truncate text-xs text-muted-foreground">
                {t("overview.apSummary", {
                    online: card.online,
                    total: card.accessPointsTotal,
                    clients: card.clients
                })}
            </p>
            <Region
                title={t("overview.accessPoints")}
                action={
                    <ui.Button asChild variant="ghost" size="sm">
                        <Link href="/router/wifi">{t("overview.wifi")}</Link>
                    </ui.Button>
                }
            >
                {card.accessPoints.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("overview.noAccessPoints")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col gap-1">
                        {card.accessPoints.map((ap) => (
                            <li
                                key={ap.mac}
                                className="flex min-w-0 flex-wrap items-center gap-2 text-sm"
                            >
                                <span className="min-w-0 truncate font-medium" title={ap.name}>
                                    {ap.name}
                                </span>
                                <span className="min-w-0 truncate text-xs text-muted-foreground">
                                    {ap.model}
                                </span>
                                <span className="ms-auto flex shrink-0 items-center gap-2">
                                    {ap.clients !== null ? (
                                        <span className="text-xs text-muted-foreground">
                                            {t("overview.devices", { count: ap.clients })}
                                        </span>
                                    ) : null}
                                    <ui.Badge variant={AP_VARIANT[ap.state]}>
                                        {t(`equipment.apStates.${ap.state}`)}
                                    </ui.Badge>
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                <More
                    shown={card.accessPoints.length}
                    total={card.accessPointsTotal}
                    href={`/router/equipment?item=${encodeURIComponent(itemId)}`}
                    t={t}
                />
            </Region>
        </>
    );
}

function More({
    shown,
    total,
    href,
    t
}: {
    shown: number;
    total: number;
    href: string;
    t: Translate;
}) {
    if (total <= shown) return null;
    return (
        <Link href={href} className="text-xs text-muted-foreground hover:underline">
            {t("overview.more", { count: total - shown })}
        </Link>
    );
}
