"use client";

/**
 * What Polaris found on this server's network, so a UniFi controller is picked
 * rather than typed: the controllers that answered (a UniFi OS console on 443,
 * the Network application on 8443), every UniFi device with whether it is
 * adopted, and the router this server goes out through. An access point that
 * is adopted by nothing, with no controller anywhere, is said plainly, with
 * what Polaris can do about it.
 */

import * as ui from "@polaris/ui";
import * as actions from "./actions";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { DiscoveryResult } from "@/lib/router/discovery/service";
import { Loader2, RefreshCw, Router, Server, Wifi } from "lucide-react";
import type { FoundController } from "@/lib/router/discovery/controllers";

export interface PickedController {
    readonly host: string;
    readonly port: number;
}

export function NetworkDiscovery({
    isListed,
    onPick,
    onManageNatively,
    onRunController
}: {
    /** Whether this address and port is already on the equipment list. */
    isListed: (host: string, port: number) => boolean;
    onPick: (picked: PickedController) => void;
    /** Adopt it here: with the address of the one access point found, when there is one. */
    onManageNatively: (address?: string) => void;
    /** Null when Polaris cannot run a controller here (no host daemon, or one runs). */
    onRunController: (() => void) | null;
}) {
    const t = useTranslations("router");
    const [result, setResult] = useState<DiscoveryResult | null>(null);
    const [searching, setSearching] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const asked = useRef(0);

    const search = useCallback(
        async (fresh: boolean) => {
            const ask = ++asked.current;
            setSearching(true);
            setError(null);
            const answer = await actions
                .discoverNetworkAction({ fresh })
                .catch(() => ({ error: t("errors.generic") }));
            if (ask !== asked.current) return;
            setSearching(false);
            if (answer.error !== undefined) setError(answer.error);
            else setResult(answer.result);
        },
        [t]
    );

    useEffect(() => {
        void search(false);
        return () => {
            asked.current += 1;
        };
    }, [search]);

    // Only a controller running the Network application can adopt an access
    // point: a UNAS or a UNVR answers as a console and still manages none.
    const noController = result !== null && !result.controllers.some((found) => found.network);
    // A device that did not say whether it is adopted is not assumed to be:
    // with no controller here, nothing on this network can be managing it.
    const unadopted =
        result?.devices.filter(
            (device) => !device.isController && device.factoryDefault !== false
        ) ?? [];

    return (
        <section
            aria-label={t("equipment.discovery.title")}
            className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3"
        >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-sm font-medium">
                    {t("equipment.discovery.title")}
                </p>
                <ui.Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-disabled={searching}
                    onClick={() => !searching && void search(true)}
                >
                    {searching ? (
                        <Loader2 className="size-4 animate-spin" aria-hidden />
                    ) : (
                        <RefreshCw className="size-4" aria-hidden />
                    )}
                    {searching
                        ? t("equipment.discovery.searching")
                        : t("equipment.discovery.again")}
                </ui.Button>
            </div>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            {result === null ? (
                error ? null : (
                    <div className="flex flex-col gap-2" aria-busy="true">
                        <ui.Skeleton className="h-9 w-full" />
                        <ui.Skeleton className="h-9 w-full" />
                    </div>
                )
            ) : (
                <>
                    {result.limited ? (
                        <p className="text-xs text-muted-foreground">
                            {t("equipment.discovery.limited")}
                        </p>
                    ) : null}
                    {result.controllers.length > 0 ? (
                        <ul
                            aria-label={t("equipment.discovery.controllers")}
                            className="flex min-w-0 flex-col gap-1"
                        >
                            {result.controllers.map((found) => (
                                <ControllerRow
                                    key={`${found.address}:${found.port}`}
                                    found={found}
                                    listed={isListed(found.address, found.port)}
                                    onPick={() => onPick({ host: found.address, port: found.port })}
                                />
                            ))}
                        </ul>
                    ) : null}
                    {result.devices.length > 0 ? (
                        <ul
                            aria-label={t("equipment.discovery.devices")}
                            className="flex min-w-0 flex-col divide-y divide-border"
                        >
                            {result.devices.map((device) => (
                                <li
                                    key={device.mac}
                                    className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-sm"
                                >
                                    <Wifi
                                        className="size-4 shrink-0 text-muted-foreground"
                                        aria-hidden
                                    />
                                    <span
                                        className="min-w-0 truncate font-medium"
                                        title={device.hostname ?? device.model ?? device.mac}
                                    >
                                        {device.model ?? t("equipment.discovery.unknownModel")}
                                    </span>
                                    <span className="font-mono text-xs text-muted-foreground">
                                        {device.address}
                                    </span>
                                    <span className="font-mono text-xs text-muted-foreground">
                                        {device.mac}
                                    </span>
                                    <ui.Badge
                                        className="ms-auto"
                                        variant={
                                            device.factoryDefault === true
                                                ? "warning"
                                                : device.factoryDefault === false
                                                  ? "success"
                                                  : "neutral"
                                        }
                                    >
                                        {device.factoryDefault === true
                                            ? t("equipment.discovery.notAdopted")
                                            : device.factoryDefault === false
                                              ? t("equipment.discovery.adopted")
                                              : t("equipment.discovery.adoptionUnknown")}
                                    </ui.Badge>
                                    {noController &&
                                    !device.isController &&
                                    device.factoryDefault !== false ? (
                                        <ui.Button
                                            type="button"
                                            size="sm"
                                            onClick={() => onManageNatively(device.address)}
                                        >
                                            {t("equipment.native.adopt")}
                                        </ui.Button>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    ) : null}
                    {unadopted.length > 0 && noController ? (
                        <div
                            role="status"
                            className="flex min-w-0 flex-col gap-2 rounded-md bg-warning-soft p-2 text-sm text-warning-ink"
                        >
                            <p>
                                {t("equipment.discovery.orphanBody", { count: unadopted.length })}
                            </p>
                            <div className="flex min-w-0 flex-wrap gap-2">
                                <ui.Button
                                    type="button"
                                    size="sm"
                                    onClick={() =>
                                        onManageNatively(
                                            unadopted.length === 1 ? unadopted[0]?.address : undefined
                                        )
                                    }
                                >
                                    {t("equipment.discovery.manageNatively")}
                                </ui.Button>
                                {onRunController ? (
                                    <ui.Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        onClick={onRunController}
                                    >
                                        <Server className="size-4" aria-hidden />
                                        {t("equipment.controller.run")}
                                    </ui.Button>
                                ) : null}
                            </div>
                        </div>
                    ) : null}
                    {unadopted.length === 0 && result.devices.length > 0 && noController ? (
                        <p className="text-xs text-muted-foreground">
                            {t("equipment.discovery.elsewhere")}
                        </p>
                    ) : null}
                    {result.devices.length === 0 && noController ? (
                        <p className="text-xs text-muted-foreground">
                            {t("equipment.discovery.nothing")}
                        </p>
                    ) : null}
                    {result.gateway ? (
                        <p className="flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground">
                            <Router className="size-3.5 shrink-0" aria-hidden />
                            {t("equipment.discovery.gateway")}
                            <span className="font-mono">{result.gateway}</span>
                        </p>
                    ) : null}
                </>
            )}
        </section>
    );
}

function ControllerRow({
    found,
    listed,
    onPick
}: {
    found: FoundController;
    listed: boolean;
    onPick: () => void;
}) {
    const t = useTranslations("router");
    const label = t(`equipment.discovery.kinds.${found.kind}`);
    return (
        <li className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-muted/50 px-2 py-1.5 text-sm">
            <Server className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 truncate font-medium" title={found.name ?? label}>
                {found.name ?? label}
            </span>
            <span className="font-mono text-xs text-muted-foreground">
                {found.address}:{found.port}
            </span>
            {found.name ? <span className="text-xs text-muted-foreground">{label}</span> : null}
            {found.version ? (
                <span className="text-xs text-muted-foreground">{found.version}</span>
            ) : null}
            {!found.network ? (
                <ui.Badge className="ms-auto" variant="neutral">
                    {t("equipment.discovery.noNetwork")}
                </ui.Badge>
            ) : listed ? (
                <ui.Badge className="ms-auto">{t("equipment.discovery.listed")}</ui.Badge>
            ) : (
                <ui.Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="ms-auto"
                    aria-label={t("equipment.discovery.useAddress", {
                        address: `${found.address}:${found.port}`
                    })}
                    onClick={onPick}
                >
                    {t("equipment.discovery.use")}
                </ui.Button>
            )}
        </li>
    );
}
