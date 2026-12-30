"use client";

/**
 * The Router landing: what this network actually runs on. One card per router or
 * controller added under Network equipment, each with its internet lines, networks
 * and access points and a way into its page, then the Linux machines acting as
 * routers. The page paints at once; each card waits on its own device and shows its
 * own skeleton. With nothing set up it offers the two ways in.
 */

import type { EquipmentList } from "./first-list";
import * as reads from "./reads";
import Link from "next/link";
import * as ui from "@polaris/ui";
import { ReadFailure } from "./read-failure";
import { Router, Server } from "lucide-react";
import { OverviewCard } from "./overview-card";
import { equipmentRef } from "@/lib/router/sites";
import { SiteSwitcher } from "./sites/site-switcher";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import { RecommendationsList } from "./recommendations/recommendations-list";
import { onSite, useRouterSites } from "./sites/use-router-site";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function OverviewSection({ initial }: { initial?: EquipmentList }) {
    const t = useTranslations("router");
    const list = useVpnRead(
        "router:equipment",
        reads.listEquipmentAction,
        t("errors.generic"),
        initial
    );
    const sites = useRouterSites();
    const items =
        list.data?.items.filter(
            (item) => item.managed || onSite(sites.view, sites.siteId, equipmentRef(item.id))
        ) ?? null;
    const machines =
        sites.view?.routers.filter(
            (router) =>
                router.kind === "host" &&
                router.targetId !== null &&
                (sites.siteId === null || router.siteId === sites.siteId)
        ) ?? [];
    const empty = items !== null && items.length === 0 && machines.length === 0;
    // The Linux machines come with the sites: nothing is not empty until they answer.
    const unsettled = empty && sites.view === null && sites.error === null;
    return (
        <div className="flex flex-col gap-4">
            <p className="min-w-0 text-sm text-muted-foreground">{t("overview.intro")}</p>
            <SiteSwitcher sites={sites} />
            <ReadFailure error={list.error} onRetry={list.reload} />
            {items === null || unsettled ? (
                list.error ? null : (
                    <ui.Skeleton className="h-40 w-full" />
                )
            ) : empty ? (
                <Start />
            ) : (
                <>
                    {items.length > 0 ? <RecommendationsList /> : null}
                    {items.map((item) => (
                        <OverviewCard key={item.id} item={item} />
                    ))}
                    {machines.length > 0 ? (
                        <section className="flex min-w-0 flex-col gap-2">
                            <h2 className="text-sm font-medium">{t("overview.linuxSection")}</h2>
                            {machines.map((machine) => (
                                <div
                                    key={machine.ref}
                                    className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border bg-card p-3 text-sm"
                                >
                                    <Server
                                        className="size-4 shrink-0 text-muted-foreground"
                                        aria-hidden
                                    />
                                    <span
                                        className="min-w-0 truncate font-medium"
                                        title={machine.name}
                                    >
                                        {machine.name}
                                    </span>
                                    <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                                        {machine.address}
                                    </span>
                                    <ui.Button
                                        asChild
                                        variant="ghost"
                                        size="sm"
                                        className="ms-auto"
                                    >
                                        <Link
                                            href={`/router/linux?host=${encodeURIComponent(machine.targetId ?? "")}`}
                                        >
                                            {t("overview.linuxOpen")}
                                        </Link>
                                    </ui.Button>
                                </div>
                            ))}
                        </section>
                    ) : null}
                    <div className="flex min-w-0 flex-wrap gap-2">
                        <ui.Button asChild variant="outline" size="sm">
                            <Link href="/router/equipment">{t("equipment.addEquipment")}</Link>
                        </ui.Button>
                        {machines.length === 0 ? (
                            <ui.Button asChild variant="ghost" size="sm">
                                <Link href="/router/linux">{t("overview.linuxTitle")}</Link>
                            </ui.Button>
                        ) : null}
                    </div>
                </>
            )}
        </div>
    );
}

/** Nothing set up: the two ways to have a router here. */
function Start() {
    const t = useTranslations("router");
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="min-w-0">
                <h2 className="text-sm font-medium">{t("overview.emptyTitle")}</h2>
                <p className="text-sm text-muted-foreground">{t("overview.emptyBody")}</p>
            </div>
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <StartChoice
                    href="/router/equipment"
                    icon={<Router className="size-5" aria-hidden />}
                    title={t("overview.connectTitle")}
                    body={t("overview.connectBody")}
                />
                <StartChoice
                    href="/router/linux"
                    icon={<Server className="size-5" aria-hidden />}
                    title={t("overview.linuxTitle")}
                    body={t("overview.linuxBody")}
                />
            </div>
        </div>
    );
}

function StartChoice({
    href,
    icon,
    title,
    body
}: {
    href: string;
    icon: React.ReactNode;
    title: string;
    body: string;
}) {
    return (
        <Link
            href={href}
            className="flex min-w-0 flex-col gap-1 rounded-md border border-border bg-card p-4 hover:bg-muted"
        >
            <span className="flex min-w-0 items-center gap-2 font-medium">
                <span className="shrink-0 text-muted-foreground">{icon}</span>
                <span className="min-w-0">{title}</span>
            </span>
            <span className="text-sm text-muted-foreground">{body}</span>
        </Link>
    );
}
