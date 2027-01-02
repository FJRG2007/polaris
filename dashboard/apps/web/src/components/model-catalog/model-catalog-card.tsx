"use client";

/** One model of the catalog as a card. A figure nobody published is marked unknown, never guessed. */

import type { ReactNode } from "react";
import type { MarketItem } from "@/lib/marketplace/picks";
import { Badge, Card, CardBody, cn, settingType } from "@polaris/ui";
import { MakerLogo, price } from "@/components/polar/model-market-card";
import { capabilitiesOf, isDeprecated } from "@/lib/marketplace/catalog";
import { compactTokens, DASH } from "@/components/polar/model-market-table";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

export function ModelCatalogCard({
    model,
    speed,
    speedFirst = false,
    actions,
    onOpen
}: {
    model: MarketItem;
    /** The local speed rating, for a model that runs here. */
    speed: ReactNode;
    /** The list is ordered by speed: the rating leads the card. */
    speedFirst?: boolean;
    actions: ReactNode;
    onOpen: (model: MarketItem) => void;
}) {
    const t = useTranslations("modelMarket");
    const locale = useLocale();
    const rating = speed ? <div className="flex min-w-0 justify-start">{speed}</div> : null;
    const released = model.releasedAt
        ? new Date(model.releasedAt).toLocaleDateString(locale, { dateStyle: "medium" })
        : null;
    const figure = (label: string, value: string) => (
        <div className="flex min-w-0 flex-col">
            <dt className={cn(settingType.small, "truncate text-muted-foreground")} title={label}>
                {label}
            </dt>
            <dd className={cn(settingType.body, "tabular-nums")}>{value}</dd>
        </div>
    );
    return (
        <Card className="min-w-0" data-model-card="">
            <CardBody className="flex h-full min-w-0 flex-col gap-3">
                <div className="flex min-w-0 items-center gap-2">
                    <MakerLogo model={model} />
                    <div className="min-w-0 flex-1">
                        <button
                            type="button"
                            className={cn(
                                settingType.body,
                                "block w-full truncate rounded text-start font-medium hover:underline pointer-coarse:py-1"
                            )}
                            title={`${model.name}\n${model.modelId}`}
                            aria-label={t("table.open", { name: model.name })}
                            onClick={() => onOpen(model)}
                        >
                            {model.name}
                        </button>
                        <p className={cn(settingType.hint, "truncate")} title={model.maker}>
                            {model.maker || DASH}
                        </p>
                    </div>
                    {model.added ? <Badge className="shrink-0">{t("table.added")}</Badge> : null}
                </div>
                {speedFirst ? rating : null}
                <div className="flex min-w-0 flex-wrap gap-1">
                    {capabilitiesOf(model).map((capability) => (
                        <Badge key={capability}>{t(`capability.${capability}`)}</Badge>
                    ))}
                </div>
                <dl className="grid grid-cols-3 gap-2">
                    {figure(t("card.priceIn"), price(model.priceIn, DASH))}
                    {figure(t("card.priceOut"), price(model.priceOut, DASH))}
                    {figure(t("card.context"), compactTokens(model.contextTokens, locale))}
                </dl>
                <p className={settingType.hint}>{t("card.perMillion")}</p>
                {speedFirst ? null : rating}
                <div className="mt-auto flex min-w-0 flex-col gap-2 border-t border-border pt-2">
                    <div className={cn(settingType.hint, "flex min-w-0 flex-wrap items-center gap-2")}>
                        {isDeprecated(model) ? (
                            <Badge variant="warning">{t("catalog.deprecated")}</Badge>
                        ) : null}
                        {released ? <span>{t("card.released", { date: released })}</span> : null}
                        {(model.providers ?? 0) > 1 ? (
                            <span>{t("catalog.providers", { count: String(model.providers) })}</span>
                        ) : null}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                        {actions}
                    </div>
                </div>
            </CardBody>
        </Card>
    );
}
