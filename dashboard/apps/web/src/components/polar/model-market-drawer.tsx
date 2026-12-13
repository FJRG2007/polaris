"use client";

/**
 * A model opened from the table: its card (the maker's mark, every figure and
 * every action the model has), and the providers that serve it, each with its
 * own mark, the prices and limits it publishes and what Polar measured calling
 * it. The providers last read are
 * kept for the visit and drawn at once, then asked again in the background.
 */

import type { ReactNode } from "react";
import { runAction } from "@/lib/run-action";
import { useCallback, useEffect, useState } from "react";
import type { MarketItem } from "@/lib/marketplace/picks";
import { price } from "@/components/polar/model-market-card";
import { IntegrationLogo } from "@/components/logos";
import { marketLogoCandidates } from "@/lib/marketplace/logo";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { ModelProviderRow } from "@/lib/marketplace/providers";
import { compactTokens, DASH } from "@/components/polar/model-market-table";
import { marketProvidersAction } from "@/app/(app)/polar/settings/marketplace/actions";
import {
    Button,
    cn,
    Dialog,
    DialogDescription,
    DialogTitle,
    settingType,
    SheetContent,
    Skeleton
} from "@polaris/ui";

/** Providers read this visit, by entry id; bounded so a long browse does not grow it forever. */
const seen = new Map<string, ModelProviderRow[]>();
const SEEN_MOST = 100;

function remember(entryId: string, rows: ModelProviderRow[]): void {
    seen.delete(entryId);
    seen.set(entryId, rows);
    if (seen.size > SEEN_MOST) seen.delete(seen.keys().next().value!);
}

/** "98%" from 0.98. Pure. */
export function percent(rate: number): string {
    return `${Math.round(rate * 1000) / 10}%`;
}

function Fact({ label, value, title }: { label: string; value: string; title?: string }) {
    return (
        <div className="min-w-0">
            <dt>{label}</dt>
            <dd
                className={cn("truncate", value === DASH && "text-muted-foreground")}
                title={title ?? value}
            >
                {value}
            </dd>
        </div>
    );
}

export function ProviderRows({ entryId }: { entryId: string }) {
    const t = useTranslations("modelMarket");
    const locale = useLocale();
    const [rows, setRows] = useState<ModelProviderRow[] | null>(() => seen.get(entryId) ?? null);
    const [failed, setFailed] = useState(false);

    const read = useCallback(async () => {
        setFailed(false);
        const result = await runAction(
            () => marketProvidersAction({ entryId }),
            () => setFailed(true)
        );
        if (!result) return;
        remember(entryId, result);
        setRows(result);
    }, [entryId]);

    useEffect(() => {
        setRows(seen.get(entryId) ?? null);
        void read();
    }, [entryId, read]);

    const unknown = t("table.unknown");
    const tokens = (value: number | null) => (value === null ? DASH : compactTokens(value, locale));
    const cost = (value: number | null) => (value === null ? DASH : price(value, DASH));

    return (
        <section className="space-y-2" aria-labelledby="model-drawer-providers">
            <h3 id="model-drawer-providers" className={cn(settingType.body, "font-medium")}>
                {t("drawer.providers")}
            </h3>
            <p className={settingType.hint}>{t("drawer.providersHint")}</p>
            {failed && rows === null ? (
                <div className="flex flex-wrap items-center gap-2" role="alert">
                    <p className={cn(settingType.hint, "min-w-0 text-danger")}>
                        {t("drawer.providersFailed")}
                    </p>
                    <Button size="xs" variant="secondary" onClick={() => void read()}>
                        {t("retry")}
                    </Button>
                </div>
            ) : rows === null ? (
                <ul className="space-y-2" aria-hidden>
                    {Array.from({ length: 3 }, (_, at) => (
                        <li key={at} className="space-y-2 rounded-lg border border-border p-3">
                            <Skeleton className="h-4 w-32" />
                            <Skeleton className="h-8 w-full" />
                        </li>
                    ))}
                </ul>
            ) : rows.length === 0 ? (
                <p className={settingType.hint}>{t("drawer.providersEmpty")}</p>
            ) : (
                <ul className="space-y-2">
                    {rows.map((row) => (
                        <li key={row.id} className="space-y-2 rounded-lg border border-border p-3">
                            <p
                                className={cn(
                                    settingType.body,
                                    "flex min-w-0 items-center gap-2 font-medium"
                                )}
                                title={`${row.name} - ${row.modelId}`}
                            >
                                <IntegrationLogo
                                    slug={
                                        marketLogoCandidates({
                                            id: row.id,
                                            source: row.source,
                                            maker: row.name
                                        })[0] ?? row.name
                                    }
                                    name={row.name}
                                    className="size-4 shrink-0"
                                />
                                <span className="min-w-0 truncate">{row.name}</span>
                            </p>
                            <dl
                                className={cn(
                                    settingType.hint,
                                    "grid grid-cols-3 gap-2 sm:grid-cols-5"
                                )}
                            >
                                <Fact
                                    label={t("drawer.priceIn")}
                                    value={cost(row.priceIn)}
                                    title={row.priceIn === null ? unknown : undefined}
                                />
                                <Fact
                                    label={t("drawer.priceCachedIn")}
                                    value={cost(row.priceCachedIn)}
                                    title={row.priceCachedIn === null ? unknown : undefined}
                                />
                                <Fact
                                    label={t("drawer.priceOut")}
                                    value={cost(row.priceOut)}
                                    title={row.priceOut === null ? unknown : undefined}
                                />
                                <Fact
                                    label={t("drawer.context")}
                                    value={tokens(row.contextTokens)}
                                    title={
                                        row.contextTokens === null
                                            ? unknown
                                            : row.contextTokens.toLocaleString(locale)
                                    }
                                />
                                <Fact
                                    label={t("drawer.maxOutput")}
                                    value={tokens(row.maxOutputTokens)}
                                    title={
                                        row.maxOutputTokens === null
                                            ? unknown
                                            : row.maxOutputTokens.toLocaleString(locale)
                                    }
                                />
                            </dl>
                            <p className={settingType.hint}>
                                {row.measured
                                    ? [
                                          t("drawer.measured", {
                                              rate: percent(row.measured.successRate),
                                              calls: String(row.measured.calls)
                                          }),
                                          row.measured.latencyMs === null
                                              ? null
                                              : t("drawer.latency", {
                                                    seconds: (
                                                        row.measured.latencyMs / 1000
                                                    ).toFixed(1)
                                                })
                                      ]
                                          .filter(Boolean)
                                          .join(" - ")
                                    : t("drawer.unmeasured")}
                            </p>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}

export function ModelDrawer({
    model,
    onClose,
    card
}: {
    model: MarketItem;
    onClose: () => void;
    /** The model's card, as the cards view draws it, with its actions. */
    card: ReactNode;
}) {
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <SheetContent className="sm:w-[34rem]">
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4">
                    <div className="min-w-0 space-y-1 pe-8">
                        <DialogTitle className="truncate" title={model.name}>
                            {model.name}
                        </DialogTitle>
                        <DialogDescription className="truncate" title={model.modelId}>
                            {model.modelId}
                        </DialogDescription>
                    </div>
                    {card}
                    <ProviderRows entryId={model.id} />
                </div>
            </SheetContent>
        </Dialog>
    );
}
