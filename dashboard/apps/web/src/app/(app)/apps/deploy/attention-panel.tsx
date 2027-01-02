"use client";

/**
 * What needs a look, across every project on the shelf: the first thing on
 * Deploy's first screen while something does, and nothing at all while nothing
 * does. Each line opens the service or database it is about.
 */

import Link from "next/link";
import { cn } from "@polaris/ui";
import * as polls from "./deploy-polls";
import { useCallback, useState } from "react";
import { useLiveRead } from "@/components/use-live-resource";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AttentionItem } from "@/lib/deploy/attention-overview";
import { ChevronDown, ChevronRight, CircleAlert, Database, Rocket } from "lucide-react";

const EVERY_MS = 30_000;
/** Shown before the rest is asked for. */
const AT_FIRST = 4;

const load = (signal: AbortSignal) => polls.attentionOverview(signal);

/** The project, on the environment and with the panel it is about open. */
export function attentionHref(item: AttentionItem): string {
    const query = new URLSearchParams({
        ...(item.isDefault ? {} : { env: item.environmentId }),
        service: item.id
    });
    return `/apps/deploy/${item.projectId}?${query}`;
}

export function AttentionPanel() {
    const t = useTranslations("deploy");
    const reasons = useTranslations("deployService");
    const [all, setAll] = useState(false);
    const { data } = useLiveRead({
        load: useCallback(load, []),
        cacheKey: "deploy.attention",
        intervalMs: EVERY_MS
    });
    // A read that failed says nothing: every project still says it on its own.
    if (!data || data.items.length === 0) return null;
    const shown = all ? data.items : data.items.slice(0, AT_FIRST);
    const beyond = data.total - data.items.length;
    return (
        <section aria-labelledby="deploy-attention" className="min-w-0 rounded-xl border border-border bg-card">
            <h2
                id="deploy-attention"
                className="flex items-center gap-2 border-b border-border/60 px-4 py-2.5 text-sm font-medium"
            >
                <CircleAlert className="size-4 shrink-0 text-danger" aria-hidden />
                {t("attention.title", { count: data.total })}
            </h2>
            <ul className="divide-y divide-border/60">
                {shown.map((item) => {
                    const Icon = item.kind === "database" ? Database : Rocket;
                    const where = item.isDefault ? item.project : `${item.project} / ${item.environment}`;
                    const why = item.reasons.map((reason) => reasons(`attention.${reason}`)).join(" · ");
                    return (
                        <li key={item.id}>
                            <Link
                                href={attentionHref(item)}
                                className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/50 focus-visible:bg-muted/50"
                            >
                                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                                    <span className="flex min-w-0 flex-1 basis-40 items-baseline gap-2">
                                        <span className="truncate font-medium" title={item.name}>
                                            {item.name}
                                        </span>
                                        <span className="truncate text-xs text-muted-foreground" title={where}>
                                            {where}
                                        </span>
                                    </span>
                                    <span className="min-w-0 truncate text-xs text-danger" title={why}>
                                        {why}
                                    </span>
                                </span>
                                <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
                            </Link>
                        </li>
                    );
                })}
            </ul>
            {data.items.length > AT_FIRST && (
                <button
                    type="button"
                    aria-expanded={all}
                    onClick={() => setAll((before) => !before)}
                    className="flex w-full items-center justify-center gap-1.5 border-t border-border/60 px-4 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                    {all ? t("attention.less") : t("attention.more", { count: data.items.length - AT_FIRST })}
                    <ChevronDown className={cn("size-3.5 transition-transform", all && "rotate-180")} aria-hidden />
                </button>
            )}
            {all && beyond > 0 && (
                <p className="border-t border-border/60 px-4 py-2 text-center text-xs text-muted-foreground">
                    {t("attention.beyond", { count: beyond })}
                </p>
            )}
        </section>
    );
}
