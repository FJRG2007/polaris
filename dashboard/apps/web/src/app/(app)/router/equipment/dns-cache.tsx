"use client";

/** The router's DNS cache: opened on demand, searchable, and flushed from here. */

import { useEffect, useState } from "react";
import * as ui from "@polaris/ui";
import { Loader2 } from "lucide-react";
import { formatBytes } from "@polaris/core";
import { ttlText } from "./dns-fields";
import * as actions from "./ip-actions";
import { ReadFailure } from "../read-failure";
import { useVpnRead } from "@/app/(app)/vpn/use-vpn-read";
import type { CachePage } from "@/lib/router/equipment/ros-dns";
import { useTranslations } from "@/components/i18n/i18n-provider";

/** What the viewer holds while it is closed: it asks the router nothing then. */
const CLOSED: { cache: CachePage } = { cache: { rows: [], total: 0, matching: 0 } };

export function CacheSection({
    routerId,
    usedKiB,
    busy,
    onFlush
}: {
    routerId: string;
    usedKiB: number | null;
    busy: boolean;
    onFlush: () => Promise<boolean>;
}) {
    const t = useTranslations("router");
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState("");
    /** The search the router was last asked: typing waits a moment before asking. */
    const [asked, setAsked] = useState("");
    useEffect(() => {
        const timer = setTimeout(() => setAsked(search), 300);
        return () => clearTimeout(timer);
    }, [search]);
    const read = useVpnRead<{ cache: CachePage }>(
        `router:equipment:dns-cache:${routerId}:${open}:${asked}`,
        () =>
            open
                ? actions.readDnsCacheAction({ routerId, search: asked })
                : Promise.resolve(CLOSED),
        t("errors.generic")
    );
    const cache = open ? (read.data?.cache ?? null) : null;
    return (
        <ui.Card>
            <ui.CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 basis-56">
                    <ui.CardTitle>{t("ipServices.cache.title")}</ui.CardTitle>
                    <p className="text-xs text-muted-foreground">
                        {usedKiB === null
                            ? t("ipServices.cache.intro")
                            : `${t("ipServices.cache.intro")} ${t("ipServices.cache.used", { size: formatBytes(usedKiB * 1024) })}`}
                    </p>
                </div>
                <div className="flex min-w-0 flex-wrap gap-2">
                    <ui.Button size="sm" variant="outline" onClick={() => setOpen((now) => !now)}>
                        {open ? t("ipServices.cache.hide") : t("ipServices.cache.show")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="outline"
                        aria-disabled={busy}
                        onClick={async () => {
                            if (busy) return;
                            if ((await onFlush()) && open) read.reload();
                        }}
                    >
                        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
                        {t("ipServices.cache.flush")}
                    </ui.Button>
                </div>
            </ui.CardHeader>
            <ui.CardBody className="flex min-w-0 flex-col gap-2">
            {open ? (
                <>
                    <ui.Input
                        aria-label={t("ipServices.cache.search")}
                        placeholder={t("ipServices.cache.search")}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                    <ReadFailure error={read.error} onRetry={read.reload} />
                    {cache === null ? (
                        read.error ? null : (
                            <ui.Skeleton className="h-24 w-full" />
                        )
                    ) : cache.rows.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                            {t("ipServices.cache.empty")}
                        </p>
                    ) : (
                        <>
                            <ul className="flex max-h-72 min-w-0 flex-col divide-y divide-border overflow-y-auto overscroll-contain">
                                {cache.rows.map((row, index) => (
                                    <li
                                        key={`${row.name}:${row.type}:${row.data}:${index}`}
                                        className="flex min-w-0 flex-wrap items-baseline gap-x-3 py-1.5"
                                    >
                                        <span className="w-12 shrink-0 font-mono text-xs text-muted-foreground">
                                            {row.type}
                                        </span>
                                        <span
                                            className="min-w-0 flex-1 basis-48 truncate text-sm"
                                            title={row.name}
                                        >
                                            {row.name}
                                        </span>
                                        <span
                                            className="min-w-0 truncate font-mono text-xs text-muted-foreground"
                                            title={row.data}
                                        >
                                            {row.data}
                                        </span>
                                        {row.ttl !== null ? (
                                            <span className="shrink-0 text-xs text-muted-foreground">
                                                {ttlText(row.ttl, t)}
                                            </span>
                                        ) : null}
                                    </li>
                                ))}
                            </ul>
                            <p className="text-xs text-muted-foreground">
                                {t("ipServices.cache.shown", {
                                    shown: cache.rows.length,
                                    matching: cache.matching,
                                    total: cache.total
                                })}
                            </p>
                        </>
                    )}
                </>
            ) : null}
            </ui.CardBody>
        </ui.Card>
    );
}
