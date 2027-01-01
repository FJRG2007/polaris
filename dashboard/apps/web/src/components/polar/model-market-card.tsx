"use client";

/**
 * One model of the marketplace. Speed and price show only what a source
 * published; a model with no figure says so instead of being graded on a guess.
 */

import { useDisplayFormat } from "@/components/display-format";
import Link from "next/link";
import { gradeSpeed } from "@/lib/marketplace/speed";
import type { MarketItem } from "@/lib/marketplace/picks";
import { aiProvidersHref } from "@/lib/connections/hub-href";
import { marketLogoCandidates } from "@/lib/marketplace/logo";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { hasIntegrationLogo, IntegrationLogo } from "@/components/logos";
import * as core from "@polaris/core";
import { Download } from "lucide-react";
import type { ModelFacts, TargetFit } from "@/lib/polar/local-models/facts";
import { Badge, Button, Card, CardBody, cn, CopyButton, settingType, Skeleton } from "@polaris/ui";

type MarketKey = Parameters<ReturnType<typeof useTranslations<"modelMarket">>>[0];

/** The items of a comma-wrapped list (",text,image,"). Pure. */
export function list(wrapped: string): string[] {
    return wrapped.split(",").filter(Boolean);
}

/** A price per million tokens as a card and the table show it. Pure. */
export function price(value: number | null, unknown: string): string {
    if (value === null) return unknown;
    return value === 0 ? "$0" : `$${value < 0.01 ? value.toFixed(4) : value.toFixed(2)}`;
}

/** The first of a catalog entry's logo candidates the registry has a mark for, else the best guess. */
export function marketLogoSlug(
    entry: { id: string; source: string; maker: string },
    fallback: string
): string {
    const candidates = marketLogoCandidates(entry);
    return (
        candidates.find((candidate) => hasIntegrationLogo(candidate)) ?? candidates[0] ?? fallback
    );
}

/** The maker's own mark when the registry has one, its monogram when not. */
export function MakerLogo({
    model,
    className = "size-8"
}: {
    model: Pick<MarketItem, "id" | "source" | "maker" | "name">;
    className?: string;
}) {
    return (
        <IntegrationLogo
            slug={marketLogoSlug(model, "model")}
            name={model.maker || model.name}
            className={cn(className, "shrink-0")}
        />
    );
}

/** Chat models Hugging Face serves through its router; the id a chat uses is `huggingface/<model>`. */
function HuggingFaceUse({
    model,
    connected,
    onConnect
}: {
    model: MarketItem;
    connected: boolean | null;
    onConnect: () => void;
}) {
    const t = useTranslations("modelMarket");
    if (connected === null) return null;
    const routerId = `huggingface/${model.modelId}`;
    const ready = t("hf.ready", { id: routerId });
    return connected ? (
        <div className="flex min-w-0 items-center gap-2">
            <p className={cn(settingType.hint, "min-w-0 flex-1 truncate")} title={ready}>
                {ready}
            </p>
            <CopyButton value={routerId} label={model.name} className="shrink-0" />
        </div>
    ) : (
        <div>
            <Button size="sm" variant="secondary" onClick={onConnect}>
                {t("hf.use")}
            </Button>
        </div>
    );
}

/** Kinds Polaris's local runtime runs once downloaded: text generation (chat, code, vision). */
const LOCAL_KINDS = new Set(["text"]);

type RepoFields = Pick<MarketItem, "source" | "modelId" | "openWeights"> & {
    weightsRepo?: string | null;
};

/**
 * The Hub repository holding a card's open weights: a Hub card's own, or the
 * one a provider's card is linked to (`weightsRepo`); null when none is known. Pure.
 */
export function localRepoOf(model: RepoFields): string | null {
    if (!model.openWeights) return null;
    if (model.weightsRepo) return model.weightsRepo;
    return model.source === "huggingface" ? model.modelId : null;
}

/** Whether a card can be downloaded to a computer or a server: open weights on the Hub. Pure. */
export function downloadable(model: RepoFields): boolean {
    return localRepoOf(model) !== null;
}

/** The repository a card's weights are in, lower-cased, to match what is installed. Pure. */
export function repoKey(model: RepoFields): string {
    return (localRepoOf(model) ?? model.modelId).toLowerCase();
}

/** What the marketplace knows of an open-weight model for the place picked to run it. */
export interface CardFacts {
    /** Null while asked, and when the Hub could not say (`refusal`). */
    readonly facts: ModelFacts | null;
    readonly refusal: string | null;
    /** On the picked place; null when there is none, it is not measured, or nothing sizes the model. */
    readonly fit: TargetFit | null;
    /** The picked place, or null when this person has nowhere to download to. */
    readonly target: {
        readonly name: string;
        readonly measured: boolean;
        readonly kind?: "server" | "computer";
        readonly id?: string;
        /** Why it cannot take a download now, or null. */
        readonly reason?: string | null;
    } | null;
    /** Tokens a second the picked place measured of this model's answers, or null. */
    readonly measured?: { readonly tokensPerSecond: number; readonly answers: number } | null;
}

const VERDICT_TONE = { fits: "success", tight: "warning", no: "danger" } as const;

/** "2.4 GB" or "0.4 GB - 8.5 GB". Pure. */
function sizeRange(sizes: readonly number[]): string {
    const known = sizes.filter((size) => size > 0);
    if (known.length === 0) return "";
    const low = Math.min(...known);
    const high = Math.max(...known);
    return low === high
        ? core.formatBytes(low)
        : `${core.formatBytes(low)} - ${core.formatBytes(high)}`;
}

/** "8B", "0.5B", "270M". Pure. */
export function paramsLabel(paramsB: number): string {
    if (paramsB < 1) return `${Math.round(paramsB * 1000)}M`;
    return `${paramsB >= 10 ? Math.round(paramsB) : Math.round(paramsB * 10) / 10}B`;
}

/** The speed badge of a model that runs locally: an estimate on the picked place, or why there is none. */
export function LocalSpeed({ model, local }: { model: MarketItem; local: CardFacts | undefined }) {
    const t = useTranslations("modelMarket");
    if (model.kind !== "text") return null;
    if (!local || (!local.facts && !local.refusal)) return <Skeleton className="h-5 w-20" />;
    const fit = local.fit;
    if (fit && local.target) {
        const where = t("card.local.on", { place: local.target.name });
        return (
            <Badge variant={VERDICT_TONE[fit.verdict]} title={where}>
                {fit.verdict === "no"
                    ? t("download.verdict.no")
                    : t("card.local.speed", { count: String(Math.round(fit.tokensPerSecond)) })}
            </Badge>
        );
    }
    const why =
        !local.facts && local.refusal
            ? t("card.local.why.unread")
            : !local.target
              ? t("card.local.why.nowhere")
              : !local.target.measured
                ? t("card.local.why.unmeasured")
                : t("card.local.why.unsized");
    return <Badge title={why}>{t("speed.unmeasured")}</Badge>;
}

/** Parameters, files and sizes, and the fit on the picked place, for a model that runs locally. */
function LocalFacts({ model, local }: { model: MarketItem; local: CardFacts | undefined }) {
    const display = useDisplayFormat();
    const t = useTranslations("modelMarket");
    const say = useTranslations("polar");
    const unknown = t("card.unknown");
    const facts = local?.facts ?? null;
    const pending = !local || (!local.facts && !local.refusal);
    const text = model.kind === "text";
    const context = facts?.contextLength ?? model.contextTokens;
    const params = facts?.paramsB ?? model.paramsB ?? null;
    const missing = (reason: "gated" | "unpublished" | null | undefined) =>
        reason === "gated"
            ? t("card.local.missing.gated")
            : local?.refusal
              ? t("card.local.why.unread")
              : t("card.local.missing.unpublished");
    const cell = (label: string, value: string | null, why: string) => (
        <div className="min-w-0">
            <dt>{label}</dt>
            {value === null && pending ? (
                <dd>
                    <Skeleton className="mt-0.5 h-4 w-14" />
                </dd>
            ) : (
                <dd className="truncate" title={value ?? why}>
                    {value ?? unknown}
                </dd>
            )}
        </div>
    );
    const quants = facts?.quants ?? [];
    const files =
        quants.length > 0
            ? t("card.local.files", {
                  count: String(quants.length),
                  range:
                      quants.length > 1
                          ? `${quants[0]!.quant} - ${quants[quants.length - 1]!.quant}`
                          : quants[0]!.quant,
                  sizes: sizeRange(quants.map((entry) => entry.sizeBytes))
              })
            : facts?.format === "weights"
              ? t("card.local.weights", { size: core.formatBytes(facts.weightsBytes) })
              : null;
    const fit = local?.fit ?? null;
    return (
        <>
            <dl className={cn(settingType.hint, "grid grid-cols-3 gap-2")}>
                {text
                    ? cell(
                          t("card.context"),
                          context ? display.number(context) : null,
                          missing(facts?.missing.context)
                      )
                    : null}
                {cell(
                    t("card.local.params"),
                    params ? paramsLabel(params) : null,
                    missing(facts?.missing.params)
                )}
                <div className="min-w-0">
                    <dt>{t("card.local.price")}</dt>
                    <dd className="truncate" title={t("card.local.freeHint")}>
                        {t("card.local.free")}
                    </dd>
                </div>
            </dl>
            {files ? (
                <p className={cn(settingType.hint, "truncate")} title={files}>
                    {files}
                </p>
            ) : null}
            {fit && local?.target && text ? (
                <p className={cn(settingType.hint, "min-w-0")}>
                    {t(fit.build ? "card.local.fitBuild" : "card.local.fit", {
                        place: local.target.name,
                        quant: fit.quant,
                        memory: core.formatBytes(fit.memoryBytes),
                        disk: core.formatBytes(fit.diskNeededBytes)
                    })}
                    {` ${t("card.local.engine", { engine: say(`localModels.studio.llama.engines.${fit.engine}`) })}`}
                    {fit.diskOk ? null : ` ${t("download.estimate.diskShort")}`}
                </p>
            ) : null}
        </>
    );
}

/** Download, what it already is, or in one line why it cannot run here. */
function LocalUse({
    model,
    installed,
    onDownload
}: {
    model: MarketItem;
    installed: boolean;
    onDownload: (model: MarketItem) => void;
}) {
    const t = useTranslations("modelMarket");
    if (!LOCAL_KINDS.has(model.kind))
        return (
            <p className={settingType.hint}>
                {t(`card.noRuntime.${model.kind === "embedding" ? "embedding" : "media"}`)}
            </p>
        );
    return (
        <div className="flex flex-wrap items-center gap-2">
            <Button
                size="sm"
                variant={installed ? "secondary" : "primary"}
                onClick={() => onDownload(model)}
            >
                <Download className="size-3.5" aria-hidden />
                {installed ? t("card.downloaded") : t("card.download")}
            </Button>
            {installed ? null : (
                <p className={cn(settingType.hint, "min-w-0 flex-[1_1_10rem]")}>
                    {t("card.downloadHint")}
                </p>
            )}
        </div>
    );
}

export function ModelCard({
    model,
    onToggle,
    onUse,
    busy,
    hfConnected,
    onConnectHf,
    installed = false,
    onDownload,
    local
}: {
    model: MarketItem;
    /** For a model that downloads: its published facts and its fit on the picked place. */
    local?: CardFacts;
    onToggle: (model: MarketItem) => void;
    onUse: (model: MarketItem) => void;
    busy: boolean;
    /** Already downloaded somewhere this person may use. */
    installed?: boolean;
    /** Opens the download for an open-weight model; absent where downloads are not offered. */
    onDownload?: (model: MarketItem) => void;
    /** Null when this screen cannot connect Hugging Face (not an administrator) or has not asked yet. */
    hfConnected: boolean | null;
    onConnectHf: () => void;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("modelMarket");
    const grade = gradeSpeed(model.tokensPerSec);
    const modalities = [...new Set([...list(model.inputs), ...list(model.outputs)])];
    const unknown = t("card.unknown");
    const runsLocally = Boolean(onDownload) && downloadable(model);
    return (
        <Card className="h-full">
            <CardBody className="flex h-full flex-col gap-2">
                <div className="flex items-start gap-3">
                    <MakerLogo model={model} />
                    <div className="min-w-0 flex-1">
                        <p
                            className={cn(settingType.body, "truncate font-medium")}
                            title={model.name}
                        >
                            {model.name}
                        </p>
                        <p className={cn(settingType.hint, "truncate")} title={model.maker}>
                            {model.maker || model.source}
                        </p>
                    </div>
                    {runsLocally ? (
                        <LocalSpeed model={model} local={local} />
                    ) : (
                        <Badge>{t(`speed.${grade}`)}</Badge>
                    )}
                </div>
                {model.description ? (
                    <p className={cn(settingType.hint, "line-clamp-2")} title={model.description}>
                        {model.description}
                    </p>
                ) : null}
                {runsLocally ? (
                    <LocalFacts model={model} local={local} />
                ) : (
                    <dl className={cn(settingType.hint, "grid grid-cols-3 gap-2")}>
                        <div className="min-w-0">
                            <dt>{t("card.context")}</dt>
                            <dd
                                className="truncate"
                                title={
                                    model.contextTokens === null
                                        ? unknown
                                        : display.number(model.contextTokens)
                                }
                            >
                                {model.contextTokens === null
                                    ? unknown
                                    : display.number(model.contextTokens)}
                            </dd>
                        </div>
                        <div className="min-w-0">
                            <dt>{t("card.priceIn")}</dt>
                            <dd className="truncate" title={price(model.priceIn, unknown)}>
                                {price(model.priceIn, unknown)}
                            </dd>
                        </div>
                        <div className="min-w-0">
                            <dt>{t("card.priceOut")}</dt>
                            <dd className="truncate" title={price(model.priceOut, unknown)}>
                                {price(model.priceOut, unknown)}
                            </dd>
                        </div>
                    </dl>
                )}
                {model.tokensPerSec && !runsLocally ? (
                    <p className={settingType.hint}>
                        {t("card.tokensPerSec", { count: String(model.tokensPerSec) })}
                        {model.speedSource
                            ? ` - ${t("card.speedFrom", { source: model.speedSource })}`
                            : ""}
                    </p>
                ) : null}
                <div className="flex flex-wrap gap-1">
                    <Badge>{t(`kind.${model.kind}` as MarketKey)}</Badge>
                    {modalities.map((item) => (
                        <Badge key={item}>{item}</Badge>
                    ))}
                    {model.openWeights ? <Badge>{t("card.openWeights")}</Badge> : null}
                    {model.uncensored ? <Badge>{t("card.uncensored")}</Badge> : null}
                    {list(model.hosts).map((host) => (
                        <Badge key={host}>{t(`host.${host}` as MarketKey)}</Badge>
                    ))}
                    {model.license ? <Badge>{model.license}</Badge> : null}
                    {list(model.tags)
                        .slice(0, 4)
                        .map((tag) => (
                            <Badge key={tag}>{tag}</Badge>
                        ))}
                </div>
                {model.releasedAt ? (
                    <p className={settingType.hint}>
                        {t("card.released", {
                            date: display.date(model.releasedAt)
                        })}
                    </p>
                ) : null}
                {/* The actions sit at the foot of the card, level with the cards beside it. */}
                <div className="mt-auto flex flex-col gap-2 pt-1">
                    {model.use ? (
                        <div className="flex flex-wrap items-center gap-2">
                            <Button
                                size="sm"
                                variant={model.added ? "secondary" : "primary"}
                                aria-pressed={model.added}
                                disabled={busy}
                                onClick={() => onToggle(model)}
                            >
                                {model.added ? t("card.remove") : t("card.add")}
                            </Button>
                            {model.use.hasKey ? (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={busy}
                                    onClick={() => onUse(model)}
                                >
                                    {t("card.use")}
                                </Button>
                            ) : (
                                <p className={cn(settingType.hint, "min-w-0 flex-[1_1_10rem]")}>
                                    {t("card.needsKey", { provider: model.use.providerName })}{" "}
                                    <Link
                                        href={aiProvidersHref(true)}
                                        className="text-foreground underline underline-offset-2"
                                    >
                                        {t("card.addConnection")}
                                    </Link>
                                </p>
                            )}
                        </div>
                    ) : onDownload && downloadable(model) ? null : (
                        <p className={settingType.hint}>{t("card.noChat")}</p>
                    )}
                    {onDownload && downloadable(model) ? (
                        <LocalUse model={model} installed={installed} onDownload={onDownload} />
                    ) : null}
                    {model.source === "huggingface" &&
                    model.kind === "text" &&
                    list(model.hosts).includes("hfrouter") ? (
                        <HuggingFaceUse
                            model={model}
                            connected={hfConnected}
                            onConnect={onConnectHf}
                        />
                    ) : null}
                </div>
            </CardBody>
        </Card>
    );
}

/** A card's shape while its data is on the way. */
