"use client";

/**
 * One model of the marketplace. Speed and price show only what a source
 * published; a model with no figure says so instead of being graded on a guess.
 */

import Link from "next/link";
import { gradeSpeed } from "@/lib/marketplace/speed";
import type { MarketItem } from "@/lib/marketplace/picks";
import { aiProvidersHref } from "@/lib/connections/hub-href";
import { marketLogoCandidates } from "@/lib/marketplace/logo";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { hasIntegrationLogo, IntegrationLogo } from "@/components/logos";
import { Badge, Button, Card, CardBody, cn, CopyButton, settingType } from "@polaris/ui";

type MarketKey = Parameters<ReturnType<typeof useTranslations<"modelMarket">>>[0];

function list(wrapped: string): string[] {
    return wrapped.split(",").filter(Boolean);
}

function price(value: number | null, unknown: string): string {
    if (value === null) return unknown;
    return value === 0 ? "$0" : `$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
}

/** The maker's own mark when the registry has one, its monogram when not. */
function MakerLogo({ model }: { model: MarketItem }) {
    const candidates = marketLogoCandidates(model);
    const slug = candidates.find(candidate => hasIntegrationLogo(candidate)) ?? candidates[0] ?? "model";
    return <IntegrationLogo slug={slug} name={model.maker || model.name} className="size-8 shrink-0" />;
}

/** Chat models Hugging Face serves through its router; the id a chat uses is `huggingface/<model>`. */
function HuggingFaceUse({ model, connected, onConnect }: { model: MarketItem; connected: boolean | null; onConnect: () => void }) {
    const t = useTranslations("modelMarket");
    if (connected === null) return null;
    return connected ? (
        <div className="flex min-w-0 items-center gap-2">
            <p className={cn(settingType.hint, "min-w-0 flex-1 truncate")} title={`huggingface/${model.modelId}`}>{t("hf.ready", { id: `huggingface/${model.modelId}` })}</p>
            <CopyButton value={`huggingface/${model.modelId}`} label={model.name} className="shrink-0" />
        </div>
    ) : (
        <div>
            <Button size="sm" variant="secondary" onClick={onConnect}>{t("hf.use")}</Button>
        </div>
    );
}

export function ModelCard({ model, onToggle, onUse, busy, hfConnected, onConnectHf }: {
    model: MarketItem;
    onToggle: (model: MarketItem) => void;
    onUse: (model: MarketItem) => void;
    busy: boolean;
    /** Null when this screen cannot connect Hugging Face (not an administrator) or has not asked yet. */
    hfConnected: boolean | null;
    onConnectHf: () => void;
}) {
    const t = useTranslations("modelMarket");
    const grade = gradeSpeed(model.tokensPerSec);
    const modalities = [...new Set([...list(model.inputs), ...list(model.outputs)])];
    const unknown = t("card.unknown");
    return (
        <Card className="h-full">
            <CardBody className="space-y-2">
                <div className="flex items-start gap-3">
                    <MakerLogo model={model} />
                    <div className="min-w-0 flex-1">
                        <p className={cn(settingType.body, "truncate font-medium")} title={model.name}>{model.name}</p>
                        <p className={cn(settingType.hint, "truncate")} title={model.maker}>{model.maker || model.source}</p>
                    </div>
                    <Badge>{t(`speed.${grade}`)}</Badge>
                </div>
                {model.description ? <p className={cn(settingType.hint, "line-clamp-2")} title={model.description}>{model.description}</p> : null}
                <dl className={cn(settingType.hint, "grid grid-cols-3 gap-2")}>
                    <div className="min-w-0">
                        <dt>{t("card.context")}</dt>
                        <dd className="truncate" title={model.contextTokens === null ? unknown : model.contextTokens.toLocaleString()}>{model.contextTokens === null ? unknown : model.contextTokens.toLocaleString()}</dd>
                    </div>
                    <div className="min-w-0">
                        <dt>{t("card.priceIn")}</dt>
                        <dd className="truncate" title={price(model.priceIn, unknown)}>{price(model.priceIn, unknown)}</dd>
                    </div>
                    <div className="min-w-0">
                        <dt>{t("card.priceOut")}</dt>
                        <dd className="truncate" title={price(model.priceOut, unknown)}>{price(model.priceOut, unknown)}</dd>
                    </div>
                </dl>
                {model.tokensPerSec ? (
                    <p className={settingType.hint}>
                        {t("card.tokensPerSec", { count: String(model.tokensPerSec) })}
                        {model.speedSource ? ` - ${t("card.speedFrom", { source: model.speedSource })}` : ""}
                    </p>
                ) : null}
                <div className="flex flex-wrap gap-1">
                    <Badge>{t(`kind.${model.kind}` as MarketKey)}</Badge>
                    {modalities.map(item => <Badge key={item}>{item}</Badge>)}
                    {model.openWeights ? <Badge>{t("card.openWeights")}</Badge> : null}
                    {model.uncensored ? <Badge>{t("card.uncensored")}</Badge> : null}
                    {list(model.hosts).map(host => <Badge key={host}>{t(`host.${host}` as MarketKey)}</Badge>)}
                    {model.license ? <Badge>{model.license}</Badge> : null}
                    {list(model.tags).slice(0, 4).map(tag => <Badge key={tag}>{tag}</Badge>)}
                </div>
                {model.releasedAt ? <p className={settingType.hint}>{t("card.released", { date: new Date(model.releasedAt).toLocaleDateString() })}</p> : null}
                {model.use ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant={model.added ? "secondary" : "primary"} aria-pressed={model.added} disabled={busy} onClick={() => onToggle(model)}>
                            {model.added ? t("card.remove") : t("card.add")}
                        </Button>
                        {model.use.hasKey ? (
                            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onUse(model)}>{t("card.use")}</Button>
                        ) : (
                            <p className={cn(settingType.hint, "min-w-0 flex-[1_1_10rem]")}>
                                {t("card.needsKey", { provider: model.use.providerName })}{" "}
                                <Link href={aiProvidersHref(true)} className="text-foreground underline underline-offset-2">{t("card.addConnection")}</Link>
                            </p>
                        )}
                    </div>
                ) : (
                    <p className={settingType.hint}>{t("card.noChat")}</p>
                )}
                {model.source === "huggingface" && model.kind === "text" && list(model.hosts).includes("hfrouter") ? (
                    <HuggingFaceUse model={model} connected={hfConnected} onConnect={onConnectHf} />
                ) : null}
            </CardBody>
        </Card>
    );
}

/** A card's shape while its data is on the way. */
export function ModelCardSkeleton() {
    return (
        <Card className="h-full" aria-hidden>
            <CardBody className="space-y-2">
                <div className="flex items-start gap-3">
                    <div className="size-8 shrink-0 animate-pulse rounded-md bg-muted" />
                    <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="h-4 w-2/3 animate-pulse rounded bg-muted" />
                        <div className="h-3 w-1/3 animate-pulse rounded bg-muted" />
                    </div>
                </div>
                <div className="h-3 w-full animate-pulse rounded bg-muted" />
                <div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
                <div className="h-8 w-24 animate-pulse rounded bg-muted" />
            </CardBody>
        </Card>
    );
}
