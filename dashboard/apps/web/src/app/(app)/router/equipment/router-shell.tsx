"use client";

/**
 * The frame of one router's pages: where it is, what it is, and the sections as
 * links. The nav needs nothing but the id, so it paints at once; the name and
 * address fill in from the cached list, and a router that is not in it (removed
 * elsewhere, a wrong link) says so with the way back instead of an empty page.
 */

import type { EquipmentList } from "../first-list";
import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import * as ui from "@polaris/ui";
import { ArrowLeft, RefreshCw, Router } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { providerOf } from "@/lib/router/equipment/providers";
import { RouterDeviceProvider, useRouterDevice } from "./router-device";
import { ROUTER_SECTIONS, routerPath } from "./sections";

export function RouterShell({
    routerId,
    initial,
    children
}: {
    routerId: string;
    initial?: EquipmentList;
    children: ReactNode;
}) {
    return (
        <RouterDeviceProvider routerId={routerId} initial={initial}>
            <Frame>{children}</Frame>
        </RouterDeviceProvider>
    );
}

function Frame({ children }: { children: ReactNode }) {
    const t = useTranslations("router");
    const pathname = usePathname();
    const navigate = useRouter();
    const { routerId, item, missing, message, loading, reload } = useRouterDevice();
    const provider = item ? providerOf(item.kind) : null;
    // Only a router has sections; the controller and the rest live on the list.
    const foreign = provider !== null && provider.role !== "router";
    useEffect(() => {
        if (foreign) navigate.replace(`/router/equipment?item=${encodeURIComponent(routerId)}`);
    }, [foreign, navigate, routerId]);

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-col gap-2">
                <Link
                    href="/router/equipment"
                    className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                    <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
                    {t("equipment.backToList")}
                </Link>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Router className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                    {item ? (
                        <>
                            <h2 className="min-w-0 truncate text-lg font-semibold" title={item.name}>
                                {item.name}
                            </h2>
                            <span
                                className="min-w-0 truncate font-mono text-xs text-muted-foreground"
                                title={`${item.host}:${item.port}`}
                            >
                                {item.host}:{item.port}
                            </span>
                            {provider ? (
                                <ui.Badge>{`${provider.brand} ${provider.product}`}</ui.Badge>
                            ) : null}
                        </>
                    ) : missing ? null : (
                        <ui.Skeleton className="h-6 w-56" />
                    )}
                    <ui.Button
                        className="ms-auto"
                        variant="ghost"
                        size="icon"
                        aria-label={t("refresh")}
                        title={t("refresh")}
                        aria-disabled={loading}
                        onClick={() => !loading && reload()}
                    >
                        <RefreshCw className={ui.cn("size-4", loading && "animate-spin")} aria-hidden />
                    </ui.Button>
                </div>
            </div>
            <nav
                className="flex flex-wrap gap-1 border-b border-border pb-2"
                aria-label={t("equipment.sections.label")}
            >
                {ROUTER_SECTIONS.map((section) => {
                    const href = routerPath(routerId, section.id);
                    const current = pathname === href;
                    return (
                        <Link
                            key={section.id}
                            href={href}
                            aria-current={current ? "page" : undefined}
                            className={ui.cn(
                                ui.settingType.body,
                                "whitespace-nowrap rounded-md px-2.5 py-1",
                                current
                                    ? "bg-card font-medium text-foreground"
                                    : "text-muted-foreground hover:bg-card hover:text-foreground"
                            )}
                        >
                            {t(`equipment.sections.${section.id}`)}
                        </Link>
                    );
                })}
            </nav>
            {message && !loading ? (
                <p role="alert" className="min-w-0 text-sm text-danger">
                    {message}
                </p>
            ) : null}
            {missing ? (
                <ui.EmptyState
                    title={t("equipment.notFoundTitle")}
                    description={t("equipment.notFoundBody")}
                />
            ) : (
                children
            )}
        </div>
    );
}
