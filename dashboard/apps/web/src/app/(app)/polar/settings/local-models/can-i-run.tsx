"use client";

/**
 * "What runs here": every model in the CanIRun.ai list graded for the chosen
 * machine, the way their site grades it - the grade letter in their colour,
 * the memory a size needs against what the machine has, the share of it, and
 * the tokens per second it should reach - with the runtime that runs it there
 * and the fastest one for that hardware. Install pulls a model that has an
 * Ollama build onto the machine.
 */

import * as core from "@polaris/core";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { Grade } from "@/lib/polar/local-models/canirun/evaluate";
import { ChevronDown, ChevronRight, Download, Search } from "lucide-react";
import { Badge, Button, Input, SegmentedControl, Skeleton, cn, settingType, useToast } from "@polaris/ui";
import type { MachineVerdicts, ModelVerdict, QuantVerdict } from "@/lib/polar/local-models/canirun/verdicts";

type Say = ReturnType<typeof useTranslations<"polar">>;

/** Their grade colours (`GRADES` in CanIRun.ai). Kept here so the client does not load the model list. */
const GRADE_COLORS: Record<Grade, string> = { S: "#22c55e", A: "#4ade80", B: "#a3e635", C: "#f59e0b", D: "#f97316", F: "#ef4444", "?": "#56565f" };
const USES = ["chat", "code", "reasoning", "vision", "image", "video"] as const;
const SHOWN = 12;
const GIB = 1024 ** 3;

export function GradeBadge({ t, grade }: { t: Say; grade: Grade }) {
    return (
        <span
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-semibold text-black"
            style={{ backgroundColor: GRADE_COLORS[grade] }}
            title={t(`localModels.studio.canirun.grades.${grade === "?" ? "?" : grade}`)}
        >
            {grade}
            <span className="font-medium">{t(`localModels.studio.canirun.grades.${grade === "?" ? "?" : grade}`)}</span>
        </span>
    );
}

/** The numbers their site shows beside a grade. */
export function VerdictNumbers({ t, verdict }: { t: Say; verdict: Pick<QuantVerdict, "vramGB" | "memPct" | "toksPerSec" | "status"> & { diskGB?: number } }) {
    return (
        <span className={cn(settingType.small, "flex min-w-0 flex-wrap gap-x-3 text-muted-foreground")}>
            <span>{t("localModels.studio.canirun.needs", { needed: verdict.vramGB })}</span>
            {verdict.memPct !== null ? <span>{t("localModels.studio.canirun.memPct", { percent: verdict.memPct })}</span> : null}
            {verdict.toksPerSec !== null ? <span>{t("localModels.studio.canirun.speed", { speed: verdict.toksPerSec })}</span> : null}
            {verdict.diskGB !== undefined ? <span>{t("localModels.studio.canirun.disk", { size: verdict.diskGB })}</span> : null}
            <span>{t(`localModels.studio.canirun.status.${verdict.status}`)}</span>
        </span>
    );
}

/** The graded list for one machine; reread when the machine changes. */
export function useVerdicts(serverId: string | null): MachineVerdicts | null | "failed" {
    const [verdicts, setVerdicts] = useState<MachineVerdicts | null | "failed">(null);
    useEffect(() => {
        if (!serverId) return;
        let live = true;
        setVerdicts(null);
        fetch(`/api/polar/local-models/canirun?server=${encodeURIComponent(serverId)}`, { cache: "no-store" })
            .then(async (response) => {
                if (!response.ok) throw new Error(String(response.status));
                return (await response.json()) as MachineVerdicts;
            })
            .then((next) => live && setVerdicts(next))
            .catch(() => live && setVerdicts("failed"));
        return () => {
            live = false;
        };
    }, [serverId]);
    return verdicts;
}

/** The Ollama tag Install pulls, when their name for it is one Ollama takes. */
export function installTag(model: Pick<ModelVerdict, "ollamaId">): string | null {
    if (!model.ollamaId) return null;
    const tag = model.ollamaId.includes(":") ? model.ollamaId : `${model.ollamaId}:latest`;
    return core.ollamaTagSchema.safeParse(tag).success ? tag : null;
}

/** What Install downloads: Ollama's default build is the Q4_K_M one. */
function installBytes(model: ModelVerdict): number {
    const quant = model.quants.find((entry) => entry.name === "Q4_K_M") ?? model.quants[0]!;
    return Math.max(1, Math.round(quant.diskGB * GIB));
}

export function CanIRun({
    t,
    serverId,
    onInstall
}: {
    t: Say;
    serverId: string;
    /** Null where the reader may not install here. */
    onInstall: ((tag: string, sizeBytes: number) => Promise<boolean>) | null;
}) {
    const verdicts = useVerdicts(serverId);
    const toast = useToast();
    const [query, setQuery] = useState("");
    const [use, setUse] = useState<"all" | (typeof USES)[number]>("all");
    const [all, setAll] = useState(false);
    const [open, setOpen] = useState<string | null>(null);
    const [sent, setSent] = useState<Record<string, true>>({});

    const matching = useMemo(() => {
        if (!verdicts || verdicts === "failed") return [];
        const words = query.trim().toLowerCase();
        return verdicts.models.filter(
            (model) => (use === "all" || model.useCase.includes(use)) && (!words || `${model.name} ${model.provider}`.toLowerCase().includes(words))
        );
    }, [verdicts, query, use]);

    if (verdicts === "failed") return <p className={settingType.hint}>{t("localModels.studio.unread")}</p>;
    if (!verdicts) return <Skeleton className="h-32 w-full" />;
    const shown = all ? matching : matching.slice(0, SHOWN);
    const hw = verdicts.hardware;
    const kind = hw?.isAppleSilicon || hw?.isUnifiedMemory ? "unified" : hw?.estimatedVRAM ? "vram" : "ram";
    const memory = hw ? Math.round(((hw.estimatedVRAM ? hw.estimatedVRAM * hw.gpuCount : hw.totalUsableRAM) ?? 0) * 10) / 10 : 0;

    const install = async (model: ModelVerdict, tag: string) => {
        if (!onInstall) return;
        setSent((current) => ({ ...current, [model.id]: true }));
        const ok = await onInstall(tag, installBytes(model));
        if (ok) toast.show({ title: t("localModels.studio.canirun.installStarted") });
        else
            setSent((current) => {
                const { [model.id]: _dropped, ...rest } = current;
                return rest;
            });
    };

    return (
        <section className="flex min-w-0 flex-col gap-3" aria-labelledby="can-i-run-title">
            <div className="flex min-w-0 flex-col gap-1">
                <h3 id="can-i-run-title" className={cn(settingType.body, "font-medium")}>
                    {t("localModels.studio.canirun.title")}
                </h3>
                <p className={settingType.hint}>
                    {hw
                        ? t("localModels.studio.canirun.machine", {
                              name: hw.deviceName ?? t("localModels.studio.canirun.kinds.ram"),
                              memory,
                              kind: t(`localModels.studio.canirun.kinds.${kind}`),
                              bandwidth: hw.memoryBandwidth ? Math.round(hw.memoryBandwidth * hw.gpuCount) : "-"
                          })
                        : t("localModels.studio.canirun.machineUnknown")}
                </p>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="relative min-w-0 flex-[1_1_14rem]">
                    <Search className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                    <Input className="ps-8" value={query} maxLength={80} onChange={(event) => setQuery(event.target.value)} placeholder={t("localModels.studio.canirun.search")} aria-label={t("localModels.studio.canirun.search")} />
                </div>
                <SegmentedControl
                    aria-label={t("localModels.studio.canirun.title")}
                    value={use}
                    onValueChange={setUse}
                    options={[{ value: "all" as const, label: t("localModels.studio.canirun.all") }, ...USES.map((value) => ({ value, label: t(`localModels.studio.canirun.uses.${value}`) }))]}
                />
            </div>
            {shown.length === 0 ? (
                <p className={settingType.hint}>{t("localModels.studio.canirun.noMatch")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                    {shown.map((model) => {
                        const tag = installTag(model);
                        const expanded = open === model.id;
                        return (
                            <li key={model.id} className="flex min-w-0 flex-col gap-2 px-3 py-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <button
                                        type="button"
                                        className="flex min-w-0 flex-[1_1_12rem] items-center gap-2 text-start"
                                        aria-expanded={expanded}
                                        onClick={() => setOpen(expanded ? null : model.id)}
                                    >
                                        {expanded ? <ChevronDown className="size-4 shrink-0" aria-hidden /> : <ChevronRight className="size-4 shrink-0" aria-hidden />}
                                        <span className="min-w-0 truncate font-medium" title={model.name}>
                                            {model.name}
                                        </span>
                                        <span className={cn(settingType.small, "shrink-0 text-muted-foreground")}>{model.activeParams ?? model.params}</span>
                                    </button>
                                    <GradeBadge t={t} grade={model.best.grade} />
                                    <Badge>{model.best.name}</Badge>
                                    {onInstall && tag ? (
                                        <Button type="button" size="sm" variant="secondary" disabled={Boolean(sent[model.id])} title={t("localModels.studio.canirun.installHint")} onClick={() => void install(model, tag)}>
                                            <Download className="size-3.5" aria-hidden />
                                            {t("localModels.studio.canirun.install")}
                                        </Button>
                                    ) : null}
                                </div>
                                <VerdictNumbers t={t} verdict={model.best} />
                                <RuntimeLine t={t} model={model} />
                                {expanded ? (
                                    <div className="flex min-w-0 flex-col gap-1 rounded-md bg-muted/40 p-2">
                                        <span className={cn(settingType.small, "font-medium")}>{t("localModels.studio.canirun.sizes")}</span>
                                        <ul className="flex min-w-0 flex-col gap-1">
                                            {model.quants.map((quant) => (
                                                <li key={quant.name} className="flex min-w-0 flex-wrap items-center gap-2">
                                                    <Badge>{quant.name}</Badge>
                                                    <GradeBadge t={t} grade={quant.grade} />
                                                    <VerdictNumbers t={t} verdict={quant} />
                                                </li>
                                            ))}
                                        </ul>
                                        {model.url ? (
                                            <a className={cn(settingType.small, "truncate text-primary underline")} href={model.url} target="_blank" rel="noreferrer noopener">
                                                {model.url}
                                            </a>
                                        ) : null}
                                    </div>
                                ) : null}
                            </li>
                        );
                    })}
                </ul>
            )}
            {matching.length > SHOWN ? (
                <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => setAll(!all)}>
                    {all ? t("localModels.studio.canirun.showLess") : t("localModels.studio.canirun.showAll", { count: matching.length })}
                </Button>
            ) : null}
            <p className={settingType.small}>
                <a className="text-muted-foreground underline" href="https://canirun.ai" target="_blank" rel="noreferrer noopener">
                    {t("localModels.studio.canirun.credit", { date: verdicts.fetchedAt })}
                </a>
            </p>
        </section>
    );
}

function RuntimeLine({ t, model }: { t: Say; model: ModelVerdict }) {
    const { runtime } = model;
    const name = (id: string) => t(`localModels.studio.canirun.runtime.names.${id as "ollama"}`);
    const here = runtime.here ? t("localModels.studio.canirun.runtime.here", { runtime: name(runtime.here) }) : t("localModels.studio.canirun.runtime.none");
    const better = runtime.here !== runtime.best ? t("localModels.studio.canirun.runtime.best", { runtime: name(runtime.best) }) : null;
    const reason = t(`localModels.studio.canirun.runtime.reasons.${runtime.here === runtime.best || !runtime.hereReason ? runtime.bestReason : runtime.hereReason}`);
    return (
        <span className={cn(settingType.small, "flex min-w-0 flex-wrap gap-x-3 text-muted-foreground")} title={reason}>
            <span>{here}</span>
            {better ? <span>{better}</span> : null}
            <span className="min-w-0">{t(`localModels.studio.canirun.runtime.reasons.${runtime.bestReason}`)}</span>
        </span>
    );
}
