"use client";

/**
 * One device, everything the router and the access points know of it, and the
 * history Polaris keeps: first and last seen. Opened from its row; read from the
 * row already in hand, so it opens with nothing to wait for.
 */

import * as ui from "@polaris/ui";
import type { ReactNode } from "react";
import { formatBytes } from "@polaris/core";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ClientActions } from "./client-actions";
import { labelOf, type Client } from "@/lib/router/equipment/clients/merge";

/** A band's own name, the same in every language. */
const BAND_NAMES = { "2.4": "2.4 GHz", "5": "5 GHz", "6": "6 GHz" } as const; // i18n-ignore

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
    onChanged
}: {
    routerId: string;
    client: Client | null;
    onClose: () => void;
    onChanged: () => void;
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
                    />
                ) : null}
            </ui.SheetContent>
        </ui.Dialog>
    );
}

function Body({
    routerId,
    client,
    onChanged
}: {
    routerId: string;
    client: Client;
    onChanged: () => void;
}) {
    const t = useTranslations("router");
    const format = useDisplayFormat();
    const path = client.path;
    const label = client.name || t("devices.unnamed");
    const when = (iso: string | null) => (iso ? format.dateTime(iso) : t("devices.detail.never"));
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <header className="flex min-w-0 flex-col gap-1 border-b border-border px-4 py-3 pe-12">
                <ui.DialogTitle className="break-words">{label}</ui.DialogTitle>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <ui.Badge variant={client.online ? "success" : "neutral"}>
                        {client.online ? t("devices.online") : t("devices.offline")}
                    </ui.Badge>
                    {client.blocked ? (
                        <ui.Badge variant="danger">{t("devices.blockedBadge")}</ui.Badge>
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
                <ClientActions routerId={routerId} client={client} onChanged={onChanged} />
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
                                {client.network.name}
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
