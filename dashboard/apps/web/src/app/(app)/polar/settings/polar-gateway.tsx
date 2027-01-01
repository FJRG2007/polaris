"use client";

/**
 * Polar settings > API: Polar as a gateway other programs call. First what a
 * person does: pick how they connect, copy the address, make a key and run one
 * example. The other wire formats sit under "Other formats", and an
 * administrator also gets the deployment's response cache and Ollama options.
 * Keys are not made here: they live under Account > API keys.
 *
 * The snippets read the key from an environment variable, so a copied snippet
 * carries no secret.
 */

import * as actions from "./gateway-actions";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { AUTO_ALIAS } from "@/lib/polar/routing";
import { apiRoot } from "@/lib/api-addresses";
import { useAppUrl } from "@/components/app-url";
import { CodeView } from "@/components/json-view";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CACHE_LIMITS, OLLAMA_MODES, type GatewaySettings, type OllamaMode } from "@/lib/polar/gateway/settings-shape";
import { gatewayBases, gatewaySnippets, type GatewayBases, type SnippetId } from "@/lib/polar/gateway/snippets";
import { Button, Card, CardBody, CopyButton, Input, Select, Switch, cn, settingType, useToast } from "@polaris/ui";

const METHODS = ["node", "openai", "curl", "tool", "other"] as const;
type Method = (typeof METHODS)[number];
const TOOLS = ["claudeCode", "codex", "continue", "geminiCli"] as const;
type Tool = (typeof TOOLS)[number];

export function PolarGateway({
    models,
    options,
    apiHost,
    admin,
    readOnly
}: {
    /** The model ids the setups may name, at most a thousand. */
    models: string[];
    /** The deployment's options, for an administrator; null for anybody else. */
    options: GatewaySettings | null;
    /** The API's own hostname as a base URL, when it has a working one. */
    apiHost: string | null;
    admin: boolean;
    readOnly: boolean;
}) {
    const t = useTranslations("polar");
    const bases = gatewayBases(apiRoot(apiHost, useAppUrl()));
    const [model, setModel] = useState<string>(AUTO_ALIAS);
    const modelOptions = [
        { value: AUTO_ALIAS, label: t("picker.automatic") },
        ...models.filter((id) => id !== AUTO_ALIAS).map((id) => ({ value: id, label: id }))
    ];

    return (
        <section className="flex min-w-0 flex-col gap-8">
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">{t("gatewayApi.title")}</h2>
                <p className={settingType.hint}>{t("gatewayApi.intro")}</p>
                {admin && !apiHost ? (
                    <p className={settingType.hint}>
                        {t("gatewayApi.connect.noHost")}{" "}
                        <Link href="/admin/domains" className="text-foreground underline underline-offset-2">
                            {t("gatewayApi.connect.domains")}
                        </Link>
                    </p>
                ) : null}
            </div>

            <Connect
                bases={bases}
                model={model}
                picker={
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                        <span className="text-foreground">{t("gatewayApi.snippets.model")}</span>
                        <Select
                            value={model}
                            onValueChange={setModel}
                            options={modelOptions}
                            aria-label={t("gatewayApi.snippets.model")}
                            className="h-9 w-full max-w-sm min-w-0"
                        />
                    </label>
                }
            />

            <Formats bases={bases} model={model} ollama={options?.ollama.mode ?? null} />

            {options ? <AdminOptions initial={options} readOnly={readOnly} /> : null}
        </section>
    );
}

function Address({ label, url }: { label: string; url: string }) {
    return (
        <div className="flex min-w-0 items-center gap-2 rounded-md bg-field px-2 py-1">
            <code className={cn(settingType.small, "min-w-0 flex-1 break-all font-mono")}>{url}</code>
            <CopyButton value={url} label={label} />
        </div>
    );
}

function Example({ bases, model, id }: { bases: GatewayBases; model: string; id: SnippetId }) {
    const t = useTranslations("polar");
    const snippet = gatewaySnippets(bases, model).find((entry) => entry.id === id)!;
    return (
        <div className="flex min-w-0 flex-col gap-1">
            <p className={settingType.hint}>{t(`gatewayApi.snippets.hints.${id}`)}</p>
            <CodeView value={snippet.code} language={snippet.language} label={t("gatewayApi.snippets.copy")} className="max-h-80" />
        </div>
    );
}

function Connect({
    bases,
    model,
    picker
}: {
    bases: GatewayBases;
    model: string;
    /** The model the examples name, chosen above the one shown. */
    picker: ReactNode;
}) {
    const t = useTranslations("polar");
    const [method, setMethod] = useState<Method>("node");
    const [tool, setTool] = useState<Tool>("claudeCode");
    const id: SnippetId | null = method === "other" ? null : method === "tool" ? tool : method;
    const url = id === "claudeCode" ? bases.anthropic : id === "geminiCli" ? bases.gemini : bases.openai;
    return (
        <section className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 flex-col gap-2">
                <h3 className="text-sm font-medium text-foreground">{t("gatewayApi.connect.label")}</h3>
                <div role="group" aria-label={t("gatewayApi.connect.label")} className="flex flex-wrap gap-2">
                    {METHODS.map((entry) => (
                        <Button
                            key={entry}
                            type="button"
                            size="sm"
                            variant={entry === method ? "primary" : "outline"}
                            aria-pressed={entry === method}
                            className="pointer-coarse:h-11"
                            onClick={() => setMethod(entry)}
                        >
                            {t(`gatewayApi.connect.${entry}`)}
                        </Button>
                    ))}
                </div>
                {method === "tool" ? (
                    <Select
                        value={tool}
                        onValueChange={(value) => setTool(value as Tool)}
                        options={TOOLS.map((entry) => ({ value: entry, label: t(`gatewayApi.snippets.clients.${entry}`) }))}
                        aria-label={t("gatewayApi.connect.toolLabel")}
                        className="h-9 w-full max-w-sm min-w-0"
                    />
                ) : null}
            </div>
            <div className="flex min-w-0 flex-col gap-1">
                <p className={cn(settingType.body, "text-foreground")}>{t("gatewayApi.connect.address")}</p>
                <Address label={t("gatewayApi.connect.address")} url={url} />
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" asChild>
                    <Link href="/account/api-keys" className="no-underline">
                        {t("gatewayApi.connect.key")}
                    </Link>
                </Button>
                <span className={settingType.hint}>{t("gatewayApi.connect.keyHint")}</span>
            </div>
            {picker}
            {id ? (
                <Example bases={bases} model={model} id={id} />
            ) : (
                <p className={settingType.hint}>{t("gatewayApi.connect.otherHint")}</p>
            )}
        </section>
    );
}

/** The wires that are not the OpenAI one, folded away. */
function Formats({ bases, model, ollama }: { bases: GatewayBases; model: string; ollama: OllamaMode | null }) {
    const t = useTranslations("polar");
    const rows = [
        { id: "anthropic", url: bases.anthropic },
        { id: "gemini", url: bases.gemini },
        { id: "ollama", url: bases.ollama }
    ] as const;
    const example: Record<(typeof rows)[number]["id"], SnippetId> = {
        anthropic: "anthropic",
        gemini: "geminiCli",
        ollama: "ollama"
    };
    return (
        <details className="min-w-0">
            <summary className={cn(settingType.body, "cursor-pointer py-1 font-medium text-foreground pointer-coarse:py-3")}>
                {t("gatewayApi.connect.formats")}
            </summary>
            <ul className="mt-2 flex min-w-0 flex-col gap-4">
                {rows.map((row) => (
                    <li key={row.id} className="flex min-w-0 flex-col gap-1">
                        <p className={cn(settingType.body, "text-foreground")}>{t(`gatewayApi.formats.${row.id}.title`)}</p>
                        <p className={settingType.hint}>{t(`gatewayApi.formats.${row.id}.hint`)}</p>
                        {row.id === "ollama" && ollama ? (
                            <p className={settingType.hint}>{t(`gatewayApi.ollamaMode.${ollama}`)}</p>
                        ) : null}
                        <Address label={t(`gatewayApi.formats.${row.id}.title`)} url={row.url} />
                        <Example bases={bases} model={model} id={example[row.id]} />
                    </li>
                ))}
            </ul>
        </details>
    );
}

function AdminOptions({ initial, readOnly }: { initial: GatewaySettings; readOnly: boolean }) {
    const t = useTranslations("polar");
    const toast = useToast();
    const [cache, setCache] = useState(initial.cache);
    const [mode, setMode] = useState(initial.ollama.mode);
    const [pending, startTransition] = useTransition();
    const numberField = (key: "ttlSeconds" | "maxEntries" | "maxMegabytes" | "temperatureMax", step: number) => {
        const limits = CACHE_LIMITS[key];
        return (
            <label key={key} className={cn(settingType.body, "flex min-w-0 flex-1 basis-40 flex-col gap-1.5")}>
                <span className="truncate font-medium" title={t(`gatewayApi.admin.${key}`)}>
                    {t(`gatewayApi.admin.${key}`)}
                </span>
                <Input
                    type="number"
                    min={limits.min}
                    max={limits.max}
                    step={step}
                    value={String(cache[key])}
                    disabled={readOnly || !cache.enabled}
                    onChange={(event) => {
                        const value = Number(event.target.value);
                        if (Number.isFinite(value)) setCache((before) => ({ ...before, [key]: value }));
                    }}
                />
            </label>
        );
    };
    const save = () =>
        startTransition(async () => {
            const clamp = (key: keyof typeof CACHE_LIMITS, value: number, whole: boolean) => {
                const bounded = Math.min(CACHE_LIMITS[key].max, Math.max(CACHE_LIMITS[key].min, value));
                return whole ? Math.round(bounded) : bounded;
            };
            const result = await actions.saveGatewayOptions({
                cache: {
                    enabled: cache.enabled,
                    ttlSeconds: clamp("ttlSeconds", cache.ttlSeconds, true),
                    maxEntries: clamp("maxEntries", cache.maxEntries, true),
                    maxMegabytes: clamp("maxMegabytes", cache.maxMegabytes, true),
                    temperatureMax: clamp("temperatureMax", cache.temperatureMax, false)
                },
                ollama: { mode }
            });
            if (!result.ok) toast.show({ title: result.error });
            else {
                setCache(result.value.cache);
                setMode(result.value.ollama.mode);
                toast.show({ title: t("gatewayApi.admin.saved") });
            }
        });
    return (
        <section className="flex min-w-0 flex-col gap-3">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">{t("gatewayApi.admin.title")}</h3>
                <p className={settingType.hint}>{t("gatewayApi.admin.intro")}</p>
            </div>
            <Card>
                <CardBody className="flex min-w-0 flex-col gap-3">
                    <div className="flex min-w-0 items-start justify-between gap-3">
                        <div className="min-w-0">
                            <p className={settingType.title} id="gateway-cache-label">
                                {t("gatewayApi.admin.cache")}
                            </p>
                            <p className={settingType.hint} id="gateway-cache-hint">
                                {t("gatewayApi.admin.cacheHint")}
                            </p>
                        </div>
                        <Switch
                            checked={cache.enabled}
                            disabled={readOnly}
                            onChange={(enabled) => setCache((before) => ({ ...before, enabled }))}
                            aria-label={t("gatewayApi.admin.cache")}
                            aria-describedby="gateway-cache-hint"
                        />
                    </div>
                    <div className="flex min-w-0 flex-wrap gap-3">
                        {numberField("ttlSeconds", 1)}
                        {numberField("maxEntries", 1)}
                        {numberField("maxMegabytes", 1)}
                        {numberField("temperatureMax", 0.1)}
                    </div>
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                        <span className="font-medium">{t("gatewayApi.admin.ollama")}</span>
                        <Select
                            value={mode}
                            disabled={readOnly}
                            onValueChange={(value) => setMode(value as typeof mode)}
                            options={OLLAMA_MODES.map((entry) => ({ value: entry, label: t(`gatewayApi.admin.ollamaModes.${entry}`) }))}
                        />
                        <span className={settingType.hint}>{t("gatewayApi.admin.ollamaHint")}</span>
                    </label>
                    {!readOnly ? (
                        <div className="flex justify-end">
                            <Button type="button" size="sm" disabled={pending} onClick={save}>
                                {t("gatewayApi.save")}
                            </Button>
                        </div>
                    ) : null}
                </CardBody>
            </Card>
        </section>
    );
}
