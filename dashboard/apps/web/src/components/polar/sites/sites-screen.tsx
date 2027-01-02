"use client";

/** The person's sites, and starting a copy of one somebody shared. */

import { PAGE_COLUMN, PAGE_TITLE } from "@/lib/polar/page-column";
import { Globe } from "lucide-react";
import { SiteDialog } from "./site-dialog";
import { siteRefusalKey } from "./site-parts";
import { useCallback, useEffect, useState } from "react";
import { RelativeTime } from "@/components/relative-time";
import type { SiteSummary } from "@/lib/polar/sites/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, EmptyState, Input, Skeleton, useToast } from "@polaris/ui";

export function SitesScreen() {
    const t = useTranslations("polar");
    const toast = useToast();
    const [sites, setSites] = useState<SiteSummary[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [open, setOpen] = useState<string | null>(null);
    const [shared, setShared] = useState("");
    const [copying, setCopying] = useState(false);

    const load = useCallback(async () => {
        const response = await fetch("/api/polar/sites").catch(() => null);
        if (!response?.ok) return setFailed(true);
        setFailed(false);
        setSites(((await response.json()) as { sites: SiteSummary[] }).sites);
    }, []);
    useEffect(() => void load(), [load]);

    // A whole address or only its last part.
    const slug = /(?:^|\/sites\/)([a-z0-9-]{1,64})\/?(?:\?.*)?$/.exec(shared.trim())?.[1] ?? null;

    const remix = async () => {
        if (!slug) return;
        setCopying(true);
        const response = await fetch("/api/polar/sites", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ remix: slug })
        }).catch(() => null);
        const answer = (await response?.json().catch(() => null)) as {
            id?: string;
            error?: string;
        } | null;
        setCopying(false);
        if (!response?.ok || !answer?.id) {
            return toast.show({ title: t(siteRefusalKey(answer?.error)) });
        }
        setShared("");
        setOpen(answer.id);
        void load();
    };

    return (
        <div className={PAGE_COLUMN}>
            <h1 className={PAGE_TITLE}>{t("sites.title")}</h1>
            <div className="flex flex-wrap gap-2">
                <Input
                    value={shared}
                    onChange={(event) => setShared(event.target.value)}
                    aria-label={t("sites.remixLabel")}
                    placeholder={t("sites.remixLabel")}
                    className="min-w-0 flex-1"
                />
                <Button type="button" variant="outline" disabled={!slug || copying} onClick={() => void remix()}>
                    {t("sites.remix")}
                </Button>
            </div>
            {failed && !sites ? (
                <div className="flex flex-col items-start gap-2">
                    <p className="text-sm text-muted-foreground">{t("sites.errors.load")}</p>
                    <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
                        {t("sites.retry")}
                    </Button>
                </div>
            ) : !sites ? (
                <Skeleton className="h-40 w-full" />
            ) : sites.length === 0 ? (
                <EmptyState title={t("sites.empty")} description={t("sites.emptyHint")} />
            ) : (
                <ul className="divide-y divide-border rounded-md border border-border">
                    {sites.map((site) => (
                        <li key={site.id}>
                            <button
                                type="button"
                                className="flex w-full min-w-0 items-center gap-3 p-3 text-start hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                onClick={() => setOpen(site.id)}
                            >
                                <Globe className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-medium" title={site.title}>
                                        {site.title}
                                    </span>
                                    <span className="block truncate text-xs text-muted-foreground">
                                        {site.published ? t(`sites.audience.${site.audience}`) : t("sites.draftShort")}
                                        {" · "}
                                        {t("sites.visits", { count: site.visits })}
                                    </span>
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    <RelativeTime iso={site.updatedAt} />
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {open ? <SiteDialog id={open} onClose={() => setOpen(null)} onChanged={() => void load()} /> : null}
        </div>
    );
}
