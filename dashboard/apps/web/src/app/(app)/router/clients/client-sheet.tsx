"use client";

/**
 * One device, everything the router and the access points know of it, and the
 * history Polaris keeps: first and last seen. Opened from its row; read from the
 * row already in hand, so it opens with nothing to wait for.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { formatBytes } from "@polaris/core";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ClientActions } from "./client-actions";
import { DeviceIcon, deviceKindText } from "./device-icon";
import { labelOf } from "@/lib/router/equipment/clients/label";
import { isAway } from "@/lib/router/equipment/clients/away";
import { networkLabel } from "@/lib/router/equipment/clients/network-label";
import type { Client } from "@/lib/router/equipment/clients/merge";

/** A band's own name, the same in every language. */
const BAND_NAMES = { "2.4": "2.4 GHz", "5": "5 GHz", "6": "6 GHz" } as const; // i18n-ignore

/** A short span for a lease: `2d 3h`, `45m`. */
function durationText(seconds: number): string {
    const days = Math.floor(seconds / 86_400);
    const hours = Math.floor((seconds % 86_400) / 3_600);
    const minutes = Math.floor((seconds % 3_600) / 60);
    if (days > 0) return `${days}d ${hours}h`; // i18n-ignore
    if (hours > 0) return `${hours}h ${minutes}m`; // i18n-ignore
    return `${Math.max(minutes, 1)}m`; // i18n-ignore
}

function Row({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
            <dt className="shrink-0 text-xs text-muted-foreground sm:w-40">{label}</dt>
            <dd className="min-w-0 break-words text-sm">{children}</dd>
        </div>
    );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {title}
            </h3>
            <dl className="flex min-w-0 flex-col gap-2">{children}</dl>
        </section>
    );
}

export function ClientSheet({
    routerId,
    client,
    onClose,
    onChanged,
    onManagePolicies,
    focus = null
}: {
    routerId: string;
    client: Client | null;
    focus?: "name" | "access" | null;
    onClose: () => void;
    onChanged: () => void;
    onManagePolicies: () => void;
}) {
    return (
        <ui.Dialog open={client !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
            <ui.SheetContent className="sm:w-[32rem]" aria-describedby={undefined}>
                {client ? (
                    <Body
                        key={client.mac}
                        routerId={routerId}
                        client={client}
                        onChanged={onChanged}
                        onManagePolicies={onManagePolicies}
                        focus={focus}
                    />
                ) : null}
            </ui.SheetContent>
        </ui.Dialog>
    );
}

function Body({
    routerId,
    client,
    onChanged,
    onManagePolicies,
    focus
}: {
    routerId: string;
    client: Client;
    onChanged: () => void;
    onManagePolicies: () => void;
    focus: "name" | "access" | null;
}) {
    const t = useTranslations("router");
    const format = useDisplayFormat();
    const path = client.path;
    const label = client.name || t("devices.unnamed");
    const kindText = deviceKindText(t, client);
    const when = (iso: string | null) => (iso ? format.dateTime(iso) : t("devices.detail.never"));
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <header className="flex min-w-0 flex-col gap-1 border-b border-border px-4 py-3 pe-12">
                <div className="flex min-w-0 items-center gap-3">
                    <DeviceIcon
                        guess={client.device}
                        listed={client.listed?.type}
                        title={kindText}
                    />
                    <ui.DialogTitle className="min-w-0 break-words">{label}</ui.DialogTitle>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {client.self ? (
                        <ui.Badge variant="primary">{t("devices.thisDevice")}</ui.Badge>
                    ) : null}
                    {client.restriction ? (
                        <ui.Badge variant="warning">{t("devices.restrictedBadge")}</ui.Badge>
                    ) : null}
                    {client.policy ? (
                        <ui.Badge variant="neutral">{client.policy.name}</ui.Badge>
                    ) : null}
                    <ui.Badge variant={client.online ? "success" : "neutral"}>
                        {client.online ? t("devices.online") : t("devices.offline")}
                    </ui.Badge>
                    {client.blocked ? (
                        <ui.Badge variant="danger">{t("devices.blockedBadge")}</ui.Badge>
                    ) : isAway(client) ? (
                        <ui.Badge variant="danger">
                            {t("devices.timeout.until", {
                                when: format.dateTime(client.timeoutUntil!)
                            })}
                        </ui.Badge>
                    ) : null}
                    {client.limit ? (
                        <ui.Badge variant="warning">{t("devices.limitedBadge")}</ui.Badge>
                    ) : null}
                    <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {client.vendor ??
                            (client.privateMac
                                ? t("devices.privateMac")
                                : t("devices.unknownMaker"))}
                    </span>
                </div>
            </header>
            <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 py-4">
                {client.listed ? (
                    <ui.Button size="sm" variant="outline" className="self-start" asChild>
                        <Link href={client.listed.href}>
                            <ExternalLink className="size-4" aria-hidden />
                            {t("devices.menu.openIn", { app: client.listed.app })}
                        </Link>
                    </ui.Button>
                ) : null}
                <ClientActions
                    routerId={routerId}
                    client={client}
                    onChanged={onChanged}
                    onManagePolicies={onManagePolicies}
                    focus={focus}
                />
                <Section title={t("devices.detail.identity")}>
                    <Row label={t("devices.detail.name")}>
                        {client.customName || client.hostName || labelOf(client)}
                    </Row>
                    {client.customName && client.hostName ? (
                        <Row label={t("devices.detail.hostName")}>{client.hostName}</Row>
                    ) : null}
                    <Row label={t("devices.detail.mac")}>
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                            <span className="font-mono">{client.mac}</span>
                            <ui.CopyButton value={client.mac} label={t("devices.detail.mac")} />
                        </span>
                    </Row>
                    <Row label={t("devices.detail.maker")}>
                        {client.vendor ?? (
                            <span className="text-muted-foreground">
                                {client.privateMac
                                    ? t("devices.privateMacHint")
                                    : t("devices.unknownMaker")}
                            </span>
                        )}
                    </Row>
                    <Row label={t("devices.detail.type")}>
                        <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2">
                            {client.listed?.type
                                ? kindText
                                : t(`devices.kind.${client.device.kind}`)}
                            {client.device.model ? (
                                <span className="text-muted-foreground">{client.device.model}</span>
                            ) : null}
                            {client.device.os ? (
                                <span className="text-muted-foreground">{client.device.os}</span>
                            ) : null}
                        </span>
                        {client.device.basis ? (
                            <span className="block text-xs text-muted-foreground">
                                {client.device.basis === "app"
                                    ? t("devices.detail.basis.app", {
                                          app: client.listed?.app ?? ""
                                      })
                                    : t(`devices.detail.basis.${client.device.basis}`)}
                            </span>
                        ) : null}
                    </Row>
                    {client.classId ? (
                        <Row label={t("devices.detail.dhcpClass")}>
                            <span className="font-mono text-xs">{client.classId}</span>
                        </Row>
                    ) : null}
                </Section>
                <Section title={t("devices.detail.networkTitle")}>
                    <Row label={t("devices.detail.address")}>
                        {client.ip ? (
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                                <span className="font-mono">{client.ip}</span>
                                <ui.CopyButton
                                    value={client.ip}
                                    label={t("devices.detail.address")}
                                />
                            </span>
                        ) : (
                            <span className="text-muted-foreground">{t("devices.noAddress")}</span>
                        )}
                    </Row>
                    <Row label={t("devices.detail.networkName")}>
                        {client.network ? (
                            <>
                                {networkLabel(client.network, t("devices.ownNetwork"))}
                                {client.network.vlan !== null ? (
                                    <span className="text-muted-foreground">
                                        {" - "}
                                        {t("devices.detail.vlan", { id: client.network.vlan })}
                                    </span>
                                ) : null}
                            </>
                        ) : (
                            "-"
                        )}
                    </Row>
                    {client.ips.length > 1 ? (
                        <Row label={t("devices.detail.addresses")}>
                            <span className="font-mono text-xs">{client.ips.join(", ")}</span>
                        </Row>
                    ) : null}
                    {client.interface ? (
                        <Row label={t("devices.detail.interface")}>{client.interface}</Row>
                    ) : null}
                    {client.lease ? (
                        <>
                            {client.lease.server ? (
                                <Row label={t("devices.detail.dhcpServer")}>
                                    {client.lease.server}
                                </Row>
                            ) : null}
                            <Row label={t("devices.detail.leaseEnds")}>
                                {client.lease.expiresIn === null
                                    ? t("devices.detail.leaseNever")
                                    : t("devices.detail.leaseIn", {
                                          when: durationText(client.lease.expiresIn)
                                      })}
                            </Row>
                            {client.lease.comment ? (
                                <Row label={t("devices.detail.note")}>{client.lease.comment}</Row>
                            ) : null}
                        </>
                    ) : null}
                    <Row label={t("devices.detail.fixed")}>
                        {client.fixed ? t("devices.detail.fixedYes") : t("devices.detail.fixedNo")}
                    </Row>
                </Section>
                <Section title={t("devices.detail.connection")}>
                    {path?.kind === "wifi" ? (
                        <>
                            <Row label={t("devices.detail.wifiName")}>{path.ssid || "-"}</Row>
                            <Row label={t("devices.detail.accessPoint")}>
                                {path.ap || path.apMac}
                            </Row>
                            {path.band ? (
                                <Row label={t("devices.detail.band")}>{BAND_NAMES[path.band]}</Row>
                            ) : null}
                            {path.signal !== null ? (
                                <Row label={t("devices.detail.signalLabel")}>
                                    {t("devices.signal", { dbm: path.signal })}
                                </Row>
                            ) : null}
                        </>
                    ) : path?.kind === "wired" ? (
                        <Row label={t("devices.detail.port")}>
                            {path.port || "-"}
                            {path.vlan !== null ? (
                                <span className="text-muted-foreground">
                                    {" - "}
                                    {t("devices.detail.vlan", { id: path.vlan })}
                                </span>
                            ) : null}
                        </Row>
                    ) : path?.kind === "seen" ? (
                        <Row label={t("devices.detail.port")}>
                            <span className="text-muted-foreground" title={path.interface}>
                                {t("devices.detail.portUnknown", {
                                    network: client.network
                                        ? networkLabel(client.network, t("devices.ownNetwork"))
                                        : path.interface
                                })}
                            </span>
                        </Row>
                    ) : (
                        <Row label={t("devices.detail.port")}>
                            <span className="text-muted-foreground">
                                {t("devices.notConnected")}
                            </span>
                        </Row>
                    )}
                    <Row label={t("devices.detail.traffic")}>
                        {client.bytes !== null ? (
                            formatBytes(client.bytes)
                        ) : (
                            <span className="text-muted-foreground">
                                {t("devices.detail.trafficNone")}
                            </span>
                        )}
                    </Row>
                </Section>
                <Section title={t("devices.detail.history")}>
                    <Row label={t("devices.detail.firstSeen")}>{when(client.firstSeen)}</Row>
                    <Row label={t("devices.detail.lastSeenLabel")}>
                        {client.online ? t("devices.detail.now") : when(client.lastSeen)}
                    </Row>
                </Section>
            </div>
        </div>
    );
}
