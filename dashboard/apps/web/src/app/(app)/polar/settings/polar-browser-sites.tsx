"use client";

/**
 * The sites Polar may always use in the person's browser, as the extension
 * reports them, each withdrawn with Forget. Polar asks before any other site,
 * so there is nothing to switch on. A forget drops the row at once and puts it
 * back if the browser did not take it.
 */

import Link from "next/link";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge, Button, Card, CardBody, cn, settingType, Skeleton } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";

interface SitesView {
    connected: boolean;
    sites: string[];
    /** Sites Polar may sign in to with the vault without asking. */
    signIns?: string[];
    /** Sites that browser was told never to use. */
    never?: string[];
    /** Sites the company rules block, which nobody here can withdraw. */
    organization?: string[];
}

export function PolarBrowserSites() {
    const t = useTranslations("polar");
    const [view, setView] = useState<SitesView | null>(null);
    const [failed, setFailed] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        fetch("/api/polar/browser-sites")
            .then((response) => (response.ok ? (response.json() as Promise<SitesView>) : null))
            .then((found) => {
                if (live) setView(found ?? { connected: false, sites: [] });
            })
            .catch(() => live && setView({ connected: false, sites: [] }));
        return () => {
            live = false;
        };
    }, []);

    async function forget(site: string) {
        if (!view) return;
        setFailed(null);
        const before = view;
        // One Forget withdraws both of a site's permissions, as the extension does.
        setView({
            ...view,
            sites: view.sites.filter((entry) => entry !== site),
            signIns: view.signIns?.filter((entry) => entry !== site),
            never: view.never?.filter((entry) => entry !== site)
        });
        const response = await fetch("/api/polar/browser-sites", {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ site })
        }).catch(() => null);
        if (response?.ok) return;
        setView(before);
        setFailed(
            response?.status === 409
                ? t("settings.browserSites.notConnected")
                : t("settings.browserSites.forgetFailed")
        );
    }

    const signIns = view?.signIns ?? [];
    const never = view?.never ?? [];
    const organization = view?.organization ?? [];
    const listed = view ? [...new Set([...view.sites, ...signIns, ...never])] : [];

    return (
        <Card>
            <CardBody className="flex flex-col gap-2">
                {failed ? (
                    <p role="alert" className={settingType.error}>
                        {failed}
                    </p>
                ) : null}
                {!view ? (
                    <Skeleton className="h-10 w-full" />
                ) : !view.connected ? (
                    <div className={cn(settingType.body, "flex flex-wrap items-center gap-2 text-muted-foreground")}>
                        <span className="min-w-0">{t("settings.browserSites.notConnected")}</span>
                        <Button size="sm" variant="outline" asChild>
                            <Link href="/account/downloads">{t("web.browserConnect")}</Link>
                        </Button>
                    </div>
                ) : listed.length === 0 ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("settings.browserSites.empty")}
                    </p>
                ) : (
                    <ul className="flex flex-col divide-y divide-border">
                        {listed.map((site) => (
                            <li key={site} className="flex items-center gap-3 py-2">
                                <p
                                    className={cn(settingType.body, "min-w-0 flex-1 truncate font-medium")}
                                    title={site}
                                >
                                    {site}
                                </p>
                                {never.includes(site) ? (
                                    <Badge variant="neutral">{t("settings.browserSites.never")}</Badge>
                                ) : null}
                                {signIns.includes(site) ? (
                                    <Badge variant="neutral">
                                        {t("settings.browserSites.signsIn")}
                                    </Badge>
                                ) : null}
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    aria-label={t("settings.browserSites.forgetLabel", { site })}
                                    onClick={() => void forget(site)}
                                >
                                    <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                    {t("settings.browserSites.forget")}
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
                {organization.length > 0 ? (
                    <p className={cn(settingType.body, "break-words text-muted-foreground")}>
                        {t("settings.browserSites.organization", {
                            sites: organization.join(", ")
                        })}
                    </p>
                ) : null}
            </CardBody>
        </Card>
    );
}
