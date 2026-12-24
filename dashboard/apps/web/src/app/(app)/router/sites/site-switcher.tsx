"use client";

/** Which site the Router screens show: one, or all of them, and the way to the sites list. */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { MapPin } from "lucide-react";
import { ALL_SITES, type RouterSites } from "./use-router-site";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function SiteSwitcher({ sites }: { sites: RouterSites }) {
    const t = useTranslations("router");
    const list = sites.view?.sites ?? null;
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="flex items-center gap-1 text-sm font-medium">
                <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                {t("sites.site")}
            </span>
            {list === null ? (
                <ui.Skeleton className="h-8 w-48 max-w-full" />
            ) : (
                <ui.Select
                    className="w-48 max-w-full"
                    aria-label={t("sites.site")}
                    value={sites.selected}
                    onValueChange={sites.choose}
                    options={[
                        { value: ALL_SITES, label: t("sites.all") },
                        ...list.map((site) => ({ value: site.id, label: site.name }))
                    ]}
                />
            )}
            <ui.Button asChild size="sm" variant="ghost">
                <Link href="/router/sites">{t("sites.manage")}</Link>
            </ui.Button>
        </div>
    );
}
