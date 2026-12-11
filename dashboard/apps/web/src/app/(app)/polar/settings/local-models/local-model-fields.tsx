"use client";

/**
 * The fields of a local model's settings, shared by a person's presets and an
 * administrator's model settings: the sampling settings, the load settings,
 * each marked when the engine that runs the model (Ollama or llama.cpp) does
 * not read it (`ENGINE_SUPPORT`), so nothing set here is silently dropped.
 */

import { Button, Input, Select, Switch, cn, settingType } from "@polaris/ui";
import * as core from "@polaris/core";
import { CodeEditor } from "@/components/json-view";
import { useId, useMemo, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { DraftChoice } from "@/lib/polar/local-models/runtime";
import { contextLabel, layerFit, type FitFacts } from "@/lib/polar/local-models/fit";
import {
    ENGINE_SUPPORT,
    FLASH_ATTENTION,
    KV_CACHE_TYPES,
    type Engine,
    type InferenceKey,
    type InferenceParams,
    type KvCacheType,
    type LoadKey,
    type LoadParams
} from "@/lib/polar/local-models/params";

type Say = ReturnType<typeof useTranslations<"polar">>;

/** A number typed into a field, or undefined for an empty one. Pure. */
export function numberOf(text: string, integer: boolean): number | undefined {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    const value = Number(trimmed.replace(",", "."));
    if (!Number.isFinite(value)) return undefined;
    return integer ? Math.trunc(value) : value;
}

function Field({
    label,
    hint,
    muted,
    children
}: {
    label: string;
    hint?: ReactNode;
    muted?: boolean;
    children: (id: string) => ReactNode;
}) {
    const id = useId();
    return (
        <div className={cn("flex min-w-0 flex-col gap-1", muted && "opacity-60")}>
            <label htmlFor={id} className={settingType.small}>
                {label}
            </label>
            {children(id)}
            {hint ? <p className={settingType.hint}>{hint}</p> : null}
        </div>
    );
}

function NumberField({
    label,
    value,
    onChange,
    integer = false,
    step,
    min,
    max,
    hint,
    muted,
    disabled
}: {
    label: string;
    value: number | undefined;
    onChange: (value: number | undefined) => void;
    integer?: boolean;
    step?: number;
    min?: number;
    max?: number;
    hint?: ReactNode;
    muted?: boolean;
    disabled?: boolean;
}) {
    return (
        <Field label={label} hint={hint} muted={muted}>
            {(id) => (
                <Input
                    id={id}
                    type="number"
                    inputMode={integer ? "numeric" : "decimal"}
                    step={step ?? (integer ? 1 : 0.01)}
                    min={min}
                    max={max}
                    disabled={disabled}
                    value={value === undefined ? "" : String(value)}
                    onChange={(event) => onChange(numberOf(event.target.value, integer))}
                />
            )}
        </Field>
    );
}

/** What the server does with a setting, when it is not read per request. A
 *  preset rides every answer whichever engine runs the model, so what only
 *  Ollama holds back is said of Ollama alone. */
function reachHint(t: Say, reach: string, perRequest: boolean): string | undefined {
    if (reach === "ignored") return t("localModels.studio.reach.ignored");
    if (reach === "server") return t("localModels.studio.reach.server");
    if (perRequest && reach === "model") return t("localModels.studio.llama.perAnswer");
    return undefined;
}

const INFERENCE_FIELDS: readonly { key: Exclude<InferenceKey, "stop" | "jsonSchema">; integer: boolean; step?: number; min: number; max: number }[] = [
    { key: "temperature", integer: false, step: 0.05, min: 0, max: 2 },
    { key: "topP", integer: false, step: 0.01, min: 0, max: 1 },
    { key: "topK", integer: true, min: 0, max: 1000 },
    { key: "minP", integer: false, step: 0.01, min: 0, max: 1 },
    { key: "repeatPenalty", integer: false, step: 0.01, min: 0.5, max: 2 },
    { key: "presencePenalty", integer: false, step: 0.1, min: -2, max: 2 },
    { key: "frequencyPenalty", integer: false, step: 0.1, min: -2, max: 2 },
    { key: "maxTokens", integer: true, min: 1, max: 262_144 },
    { key: "seed", integer: true, min: -1, max: 2_147_483_647 }
];

/**
 * The sampling settings. `perRequest` is a person's preset, laid over each
 * answer: what Ollama reads only as a model's default is marked so. An
 * administrator's model defaults go into the model's profile, where a JSON
 * schema cannot, so it is offered only per request.
 */
export function InferenceFields({
    value,
    onChange,
    perRequest,
    schemaText,
    onSchemaText,
    schemaError,
    engine = "ollama"
}: {
    value: InferenceParams;
    onChange: (value: InferenceParams) => void;
    perRequest: boolean;
    schemaText?: string;
    onSchemaText?: (text: string) => void;
    schemaError?: string | null;
    /** The engine whose reach is shown; a preset is laid over either, and names Ollama's limits. */
    engine?: Engine;
}) {
    const t = useTranslations("polar");
    const support = ENGINE_SUPPORT[perRequest ? "ollama" : engine].inference;
    const set = <K extends InferenceKey>(key: K, next: InferenceParams[K]) => {
        const copy: InferenceParams = { ...value };
        if (next === undefined) delete copy[key];
        else copy[key] = next;
        onChange(copy);
    };
    return (
        <div className="flex flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {INFERENCE_FIELDS.map((field) => (
                    <NumberField
                        key={field.key}
                        label={t(`localModels.studio.inference.${field.key}`)}
                        value={value[field.key]}
                        onChange={(next) => set(field.key, next)}
                        integer={field.integer}
                        step={field.step}
                        min={field.min}
                        max={field.max}
                        hint={reachHint(t, support[field.key], perRequest)}
                    />
                ))}
            </div>
            <Field label={t("localModels.studio.inference.stop")} hint={t("localModels.studio.inference.stopHint")}>
                {(id) => (
                    <Input
                        id={id}
                        value={(value.stop ?? []).join(", ")}
                        onChange={(event) => {
                            const parts = event.target.value
                                .split(",")
                                .map((part) => part.trim())
                                .filter(Boolean)
                                .slice(0, 8)
                                .map((part) => part.slice(0, 64));
                            set("stop", parts.length ? parts : undefined);
                        }}
                    />
                )}
            </Field>
            {perRequest && onSchemaText ? (
                <Field label={t("localModels.studio.inference.jsonSchema")} hint={schemaError ?? t("localModels.studio.inference.jsonSchemaHint")}>
                    {(id) => (
                        <CodeEditor
                            id={id}
                            language="json"
                            value={schemaText ?? ""}
                            onChange={onSchemaText}
                            invalid={Boolean(schemaError)}
                        />
                    )}
                </Field>
            ) : null}
        </div>
    );
}

type NumberKey = Exclude<LoadKey, "useMmap" | "useMlock" | "draftModel" | "flashAttention" | "kvCacheType">;

const LOAD_NUMBERS: readonly { key: Exclude<NumberKey, "draftMax" | "draftMin">; integer: boolean; min: number; max: number; step?: number }[] = [
    { key: "contextLength", integer: true, min: 512, max: 1_048_576, step: 256 },
    { key: "gpuLayers", integer: true, min: -1, max: 1024 },
    { key: "threads", integer: true, min: 1, max: 512 },
    { key: "batchSize", integer: true, min: 16, max: 16_384 },
    { key: "seed", integer: true, min: -1, max: 2_147_483_647 },
    { key: "ropeFreqBase", integer: false, min: 1, max: 100_000_000, step: 1 },
    { key: "ropeFreqScale", integer: false, min: 0.001, max: 100, step: 0.01 }
];

/** The load settings, with what the engine ignores held off and said. */
export function LoadFields({
    value,
    onChange,
    trainedContext,
    engine = "ollama",
    drafts = [],
    fit = null
}: {
    value: LoadParams;
    onChange: (value: LoadParams) => void;
    trainedContext: number | null;
    engine?: Engine;
    /** The other models on the server as drafts, with what the pairing rule says of each. */
    drafts?: readonly DraftChoice[];
    /** The model's size and the server's machine, for how many layers fit on its cards. */
    fit?: FitHintInput | null;
}) {
    const t = useTranslations("polar");
    const support = ENGINE_SUPPORT[engine].load;
    const set = <K extends LoadKey>(key: K, next: LoadParams[K]) => {
        const copy: LoadParams = { ...value };
        if (next === undefined) delete copy[key];
        else copy[key] = next;
        onChange(copy);
    };
    const toggle = (key: "useMmap" | "useMlock") => {
        const ignored = support[key] === "ignored";
        return (
            <div className={cn("flex items-center justify-between gap-3", ignored && "opacity-60")}>
                <div className="flex min-w-0 flex-col">
                    <span className={settingType.small}>{t(`localModels.studio.loadField.${key}`)}</span>
                    {ignored ? <span className={settingType.hint}>{t("localModels.studio.reach.ignored")}</span> : null}
                </div>
                <Switch
                    checked={value[key] ?? key === "useMmap"}
                    disabled={ignored}
                    onChange={(next) => set(key, next)}
                    aria-label={t(`localModels.studio.loadField.${key}`)}
                />
            </div>
        );
    };
    return (
        <div className="flex flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {LOAD_NUMBERS.map((field) => {
                    const ignored = support[field.key] === "ignored";
                    return (
                        <NumberField
                            key={field.key}
                            label={t(`localModels.studio.loadField.${field.key}`)}
                            value={value[field.key]}
                            onChange={(next) => set(field.key, next)}
                            integer={field.integer}
                            step={field.step}
                            min={field.min}
                            max={field.key === "contextLength" && trainedContext ? trainedContext : field.max}
                            disabled={ignored}
                            muted={ignored}
                            hint={
                                ignored
                                    ? t("localModels.studio.reach.ignored")
                                    : field.key === "contextLength" && trainedContext
                                      ? t("localModels.studio.loadField.trained", { tokens: trainedContext })
                                      : field.key === "gpuLayers"
                                        ? t("localModels.studio.loadField.gpuLayersHint")
                                        : undefined
                            }
                        />
                    );
                })}
            </div>
            {fit ? <FitHint t={t} fit={fit} value={value} trainedContext={trainedContext} engine={engine} set={set} /> : null}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {toggle("useMmap")}
                {toggle("useMlock")}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field
                    label={t("localModels.studio.engineSettings.flashAttention")}
                    hint={support.flashAttention === "server" ? t("localModels.studio.llama.serverOnly") : undefined}
                    muted={support.flashAttention !== "model"}
                >
                    {(id) => (
                        <Select
                            id={id}
                            disabled={support.flashAttention !== "model"}
                            value={value.flashAttention ?? ""}
                            onValueChange={(next) => set("flashAttention", next ? (next as LoadParams["flashAttention"]) : undefined)}
                            options={[
                                { value: "", label: t("localModels.studio.llama.serverDefault") },
                                ...FLASH_ATTENTION.map((entry) => ({ value: entry, label: t(`localModels.studio.engineSettings.flash.${entry}`) }))
                            ]}
                        />
                    )}
                </Field>
                <Field
                    label={t("localModels.studio.engineSettings.kvCacheType")}
                    hint={support.kvCacheType === "server" ? t("localModels.studio.llama.serverOnly") : t("localModels.studio.engineSettings.kvCacheHint")}
                    muted={support.kvCacheType !== "model"}
                >
                    {(id) => (
                        <Select
                            id={id}
                            disabled={support.kvCacheType !== "model"}
                            value={value.kvCacheType ?? ""}
                            onValueChange={(next) => set("kvCacheType", next ? (next as LoadParams["kvCacheType"]) : undefined)}
                            options={[{ value: "", label: t("localModels.studio.llama.serverDefault") }, ...KV_CACHE_TYPES.map((entry) => ({ value: entry, label: entry }))]}
                        />
                    )}
                </Field>
            </div>
            <DraftFields t={t} value={value} set={set} engine={engine} drafts={drafts} />
        </div>
    );
}

export interface FitHintInput {
    readonly facts: FitFacts;
    readonly hardware: core.LocalHardware;
    /** The server's cache type, for a model that leaves its own unset. */
    readonly serverKv: KvCacheType;
}

/**
 * How many of the model's layers fit on the server's cards at the context
 * typed, recomputed as the fields change, with one click to a context at
 * which they all fit or to the layer count that does. Nothing when the
 * machine has no card or the model's layers are unknown.
 */
function FitHint({
    t,
    fit,
    value,
    trainedContext,
    engine,
    set
}: {
    t: Say;
    fit: FitHintInput;
    value: LoadParams;
    trainedContext: number | null;
    engine: Engine;
    set: <K extends LoadKey>(key: K, next: LoadParams[K]) => void;
}) {
    // What the server starts it with when the context is left unset (`llama.ts`).
    const context = value.contextLength ?? Math.min(trainedContext ?? core.PLANNED_CONTEXT_TOKENS, core.PLANNED_CONTEXT_TOKENS);
    const kvCacheType = ENGINE_SUPPORT[engine].load.kvCacheType === "model" ? (value.kvCacheType ?? fit.serverKv) : fit.serverKv;
    const result = useMemo(
        () => layerFit(fit.facts, fit.hardware, engine, { context, kvCacheType, gpuLayers: value.gpuLayers, trainedContext }),
        [fit, engine, context, kvCacheType, value.gpuLayers, trainedContext]
    );
    if (!result) return null;
    const label = contextLabel(result.context);
    const line =
        result.fitting >= result.layers
            ? t("localModels.studio.fitHint.all", { context: label, layers: result.layers })
            : result.fitting === 0
              ? t("localModels.studio.fitHint.none", { context: label })
              : t("localModels.studio.fitHint.some", { context: label, fitting: result.fitting, layers: result.layers });
    const contextLocked = ENGINE_SUPPORT[engine].load.contextLength === "ignored";
    const layersLocked = ENGINE_SUPPORT[engine].load.gpuLayers === "ignored";
    const suggestedContext = contextLocked ? null : result.suggestedContext;
    const suggestedLayers = layersLocked ? null : result.suggestedLayers;
    return (
        <div className="flex min-w-0 flex-wrap items-center gap-2" aria-live="polite">
            <p className={cn(settingType.hint, "min-w-0 flex-1 basis-60")}>{line}</p>
            {suggestedContext !== null ? (
                <Button type="button" size="sm" variant="outline" onClick={() => set("contextLength", suggestedContext)}>
                    {t("localModels.studio.fitHint.useContext", { context: contextLabel(suggestedContext) })}
                </Button>
            ) : null}
            {suggestedLayers !== null ? (
                <Button type="button" size="sm" variant="outline" onClick={() => set("gpuLayers", suggestedLayers)}>
                    {t("localModels.studio.fitHint.useLayers", { count: suggestedLayers })}
                </Button>
            ) : null}
        </div>
    );
}

/**
 * Speculative decoding: a draft model and how many tokens it proposes. Shown,
 * and held off, where the engine has none, so its absence is said; where it
 * has one, only the models the pairing rule allows can be picked, and a pair
 * allowed with a doubt says the doubt.
 */
function DraftFields({
    t,
    value,
    set,
    engine,
    drafts
}: {
    t: Say;
    value: LoadParams;
    set: <K extends LoadKey>(key: K, next: LoadParams[K]) => void;
    engine: Engine;
    drafts: readonly DraftChoice[];
}) {
    const ignored = ENGINE_SUPPORT[engine].load.draftModel === "ignored";
    const chosen = drafts.find((entry) => entry.tag === value.draftModel);
    const warning = chosen?.verdict.ok ? chosen.verdict.warning : null;
    // A draft saved earlier that is no longer on the server stays listed, so it can be cleared.
    const listed = value.draftModel && !chosen ? [{ value: value.draftModel, label: value.draftModel }] : [];
    return (
        <div className="flex flex-col gap-3">
            <Field
                label={t("localModels.studio.loadField.draftModel")}
                hint={
                    ignored
                        ? t("localModels.studio.loadField.draftIgnored")
                        : warning
                          ? t(`localModels.studio.llama.draftWarn.${warning}`)
                          : t("localModels.studio.llama.draftHint")
                }
                muted={ignored}
            >
                {(id) => (
                    <Select
                        id={id}
                        disabled={ignored}
                        value={value.draftModel ?? ""}
                        onValueChange={(next) => set("draftModel", next || undefined)}
                        options={[
                            { value: "", label: t("localModels.studio.llama.draftNone") },
                            ...listed,
                            ...drafts.map((entry) => ({
                                value: entry.tag,
                                label: entry.verdict.ok ? entry.tag : `${entry.tag} - ${t(`localModels.studio.llama.draftNo.${entry.verdict.reason}`)}`,
                                disabled: !entry.verdict.ok
                            }))
                        ]}
                    />
                )}
            </Field>
            {!ignored && value.draftModel ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {(["draftMax", "draftMin"] as const).map((key) => (
                        <NumberField
                            key={key}
                            label={t(`localModels.studio.llama.${key}`)}
                            value={value[key]}
                            onChange={(next) => set(key, next)}
                            integer
                            min={key === "draftMax" ? 1 : 0}
                            max={64}
                        />
                    ))}
                </div>
            ) : null}
        </div>
    );
}
