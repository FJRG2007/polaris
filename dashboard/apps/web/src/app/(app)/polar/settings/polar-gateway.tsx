"use client";

/**
 * Polar settings > API: Polar as a gateway other programs call. The addresses
 * each kind of client is pointed at, ready setups for the common clients, and -
 * for an administrator - the deployment's response cache and Ollama options.
 * Keys, URL tokens and client profiles are not made here: they live under
 * Account > API keys, and this page links there.
 *
 * The snippets read the key from an environment variable, so a copied snippet
 * carries no secret.
 */

import * as actions from "./gateway-actions";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useAppUrl } from "@/components/app-url";
import { CodeView } from "@/components/json-view";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CACHE_LIMITS, OLLAMA_MODES, type GatewaySettings, type OllamaMode } from "@/lib/polar/gateway/settings-shape";
import { SNIPPET_IDS, gatewayBases, gatewaySnippets, type SnippetId } from "@/lib/polar/gateway/snippets";
import { Button, Card, CardBody, CopyButton, Input, Select, Switch, cn, settingType, useToast } from "@polaris/ui";

export function PolarGateway({
    models,
    options,
    readOnly
}: {
    /** The model ids the setups may name, at most a thousand. */
    models: string[];
    /** The deployment's options, for an administrator; null for anybody else. */
    options: GatewaySettings | null;
    readOnly: boolean;
}) {
    const t = useTranslations("polar");
    const origin = useAppUrl();
    const bases = gatewayBases(origin);

    return (
        <section className="flex min-w-0 flex-col gap-8">
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">{t("gatewayApi.title")}</h2>
                <p className={settingType.hint}>{t("gatewayApi.intro")}</p>
                <p className={settingType.hint}>
                    {t("gatewayApi.manage")}{" "}
                    <Link href="/account/api-keys" className="text-foreground underline underline-offset-2">
                        {t("gatewayApi.manageLink")}
                    </Link>
                </p>
            </div>

            <Addresses bases={bases} ollama={options?.ollama.mode ?? null} />

            <Snippets bases={bases} models={models} />

            {options ? <AdminOptions initial={options} readOnly={readOnly} /> : null}
        </section>
    );
}

/** The four addresses, each with what it is for. */
function Addresses({ bases, ollama }: { bases: ReturnType<typeof gatewayBases>; ollama: OllamaMode | null }) {
    const t = useTranslations("polar");
    const rows = [
        { id: "openai", title: t("gatewayApi.addresses.openai"), hint: t("gatewayApi.addresses.openaiHint"), url: bases.openai },
        { id: "anthropic", title: t("gatewayApi.addresses.anthropic"), hint: t("gatewayApi.addresses.anthropicHint"), url: bases.anthropic },
        { id: "gemini", title: t("gatewayApi.addresses.gemini"), hint: t("gatewayApi.addresses.geminiHint"), url: bases.gemini },
        { id: "ollama", title: t("gatewayApi.addresses.ollama"), hint: t("gatewayApi.addresses.ollamaHint"), url: bases.ollama }
    ];
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">{t("gatewayApi.addresses.title")}</h3>
                <p className={settingType.hint}>{t("gatewayApi.addresses.intro")}</p>
            </div>
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                {rows.map((row) => (
                    <li key={row.id} className="flex min-w-0 flex-col gap-1 px-3 py-2">
                        <p className={cn(settingType.body, "text-foreground")}>{row.title}</p>
                        <p className={settingType.hint}>{row.hint}</p>
                        {row.id === "ollama" && ollama ? (
                            <p className={settingType.hint}>{t(`gatewayApi.addresses.ollamaMode.${ollama}`)}</p>
                        ) : null}
                        <div className="flex min-w-0 items-center gap-2 rounded-md bg-field px-2 py-1">
                            <code className={cn(settingType.small, "min-w-0 flex-1 truncate font-mono")} title={row.url}>
                                {row.url}
                            </code>
                            <CopyButton value={row.url} label={row.title} />
                        </div>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function Snippets({ bases, models }: { bases: ReturnType<typeof gatewayBases>; models: string[] }) {
    const t = useTranslations("polar");
    const [client, setClient] = useState<SnippetId>("curl");
    const fallback = "claude-sonnet-5-5"; // i18n-ignore: a model id
    const [model, setModel] = useState(fallback);
    const snippet = gatewaySnippets(bases, model).find((entry) => entry.id === client)!;
    const modelOptions = [...new Set([fallback, ...models])].map((id) => ({ value: id, label: id }));
    return (
        <section className="flex min-w-0 flex-col gap-2">
            <div className="min-w-0">
                <h3 className="text-sm font-medium text-foreground">{t("gatewayApi.snippets.title")}</h3>
                <p className={settingType.hint}>{t("gatewayApi.snippets.intro")}</p>
            </div>
            <div className="flex min-w-0 flex-wrap gap-2">
                <Select
                    value={client}
                    onValueChange={(value) => setClient(value as SnippetId)}
                    options={SNIPPET_IDS.map((id) => ({ value: id, label: t(`gatewayApi.snippets.clients.${id}`) }))}
                    aria-label={t("gatewayApi.snippets.client")}
                    className="h-9 min-w-0 flex-1 basis-48"
                />
                <Select
                    value={model}
                    onValueChange={setModel}
                    options={modelOptions}
                    aria-label={t("gatewayApi.snippets.model")}
                    className="h-9 min-w-0 flex-1 basis-48"
                />
            </div>
            <p className={settingType.hint}>{t(`gatewayApi.snippets.hints.${client}`)}</p>
            <CodeView value={snippet.code} language={snippet.language} label={t("gatewayApi.snippets.copy")} className="max-h-80" />
        </section>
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
