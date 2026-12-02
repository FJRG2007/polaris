"use client";

/**
 * Polar settings > Local models: the models on the deployment's own servers
 * and on the reader's own computers (paired through the desktop app; opened
 * inside the app, its own computer is picked first), to LM Studio's standard. Everybody who may use them sees what is there,
 * what is loaded, how much memory it holds and how fast it answers, and picks
 * a preset of their own for each model. An administrator also discovers
 * models on Hugging Face with a fit estimate for each quantization on the
 * chosen server, downloads them with pause, resume and cancel, loads and
 * unloads them, sets each model's load settings and defaults, and the model
 * server's own settings.
 *
 * Read through a route every few seconds while something moves and slowly
 * otherwise, only while the tab is on screen.
 */

import * as core from "@polaris/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    Badge,
    Button,
    Card,
    CardBody,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    ProgressBar,
    SegmentedControl,
    Select,
    Skeleton,
    Switch,
    Textarea,
    cn,
    pollWhileVisible,
    settingType,
    useToast
} from "@polaris/ui";
import { Cpu, Download, HardDrive, Pause, Play, Search, Settings2, Square, Trash2, X, Zap } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { LocalModelsScreen } from "@/lib/polar/local-models/screen";
import type { ModelRow, RunnerView, ServerRuntimeView as ModelsView } from "@/lib/polar/local-models/runtime";
import type { DownloadView } from "@/lib/polar/local-models/downloads";
import type { PresetView } from "@/lib/polar/local-models/presets";
import type { HfRepo, HfSearchHit } from "@/lib/polar/local-models/hf";
import {
    ENGINES,
    FLASH_ATTENTION,
    KV_CACHE_TYPES,
    inferenceParamsSchema,
    type Engine,
    type EngineSettings,
    type InferenceParams,
    type LoadParams,
    type ModelSettingInput
} from "@/lib/polar/local-models/params";
import { SERVER_MODELS_PROVIDER, serverModelId } from "@/lib/polar/server-models/rows";
import { ServerModels } from "@/app/(app)/apps/servers/server-models";
import { InferenceFields, LoadFields } from "./local-model-fields";
import { desktopBridge, type DesktopComputer } from "@/lib/desktop-bridge";
import { computerTargetId } from "@/lib/polar/local-models/targets";
import { openPairingAction } from "@/app/(app)/account/computers/actions";
import { CanIRun, GradeBadge, VerdictNumbers } from "./can-i-run";
import { ComputerTarget, type ComputerTab } from "./computer-target";
import type { QuantVerdict } from "@/lib/polar/local-models/canirun/verdicts";

type Say = ReturnType<typeof useTranslations<"polar">>;
type Tab = "models" | "discover" | "downloads" | "server" | "presets";

const BUSY_MS = 3_000;
const IDLE_MS = 20_000;
const CONTEXTS = [4096, 8192, 16_384, 32_768, 65_536, 131_072] as const;

async function postJson(url: string, body: unknown): Promise<{ ok: boolean; data: Record<string, unknown> }> {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: response.ok, data };
}

/** The words of a refusal code from any of the screen's routes. */
function refusalText(t: Say, code: unknown): string {
    const llama = (["not-gguf", "unverified", "draft", "ports"] as const).find((entry) => entry === code);
    if (llama) return t(`localModels.studio.llama.errors.${llama}`);
    const served = (["not-downloaded", "no-nvidia", "cards-unusable", "compute", "driver", "gated", "gpu"] as const).find((entry) => entry === code);
    if (served) return t(`localModels.studio.serving.errors.${served}`);
    const known = [
        "absent", "unreachable", "unknown-model", "too-large", "invalid", "not-found", "blocked", "disk", "busy",
        "rate-limited", "unavailable", "exists", "missing", "limit", "forbidden", "gone", "public", "unknown", "swarm", "view-as", "too-large-body", "offline", "outdated"
    ] as const;
    const hit = known.find((entry) => entry === code);
    return hit ? t(`localModels.studio.errors.${hit}`) : t("localModels.studio.errors.unreachable");
}

function busy(screen: LocalModelsScreen | null): boolean {
    if (!screen) return false;
    const engine = screen.servers.find((server) => server.serverId === screen.serverId)?.engine;
    return (
        engine === "installing" ||
        screen.downloads.some((entry) => entry.phase === "queued" || entry.phase === "downloading" || entry.phase === "verifying") ||
        Boolean(screen.view?.models.some((model) => model.loading))
    );
}

export function PolarLocalModels() {
    const t = useTranslations("polar");
    const toast = useToast();
    const [server, setServer] = useState<string | null>(null);
    const [screen, setScreen] = useState<LocalModelsScreen | null>(null);
    const [failed, setFailed] = useState(false);
    const [tab, setTab] = useState<Tab>("models");
    const reading = useRef(0);
    const desktop = useDesktopComputer();

    // Opened inside the desktop app: its own computer is the one picked first.
    useEffect(() => {
        if (server || !desktop?.runnerId || !screen) return;
        const own = computerTargetId(desktop.runnerId);
        if (screen.servers.some((entry) => entry.serverId === own)) setServer(own);
    }, [desktop?.runnerId, screen, server]);

    const read = useCallback(() => {
        const ticket = ++reading.current;
        const query = server ? `?server=${encodeURIComponent(server)}` : "";
        fetch(`/api/polar/local-models${query}`, { cache: "no-store" })
            .then(async (response) => {
                if (!response.ok) throw new Error(String(response.status));
                return (await response.json()) as LocalModelsScreen;
            })
            .then((next) => {
                if (ticket !== reading.current) return;
                setScreen(next);
                setFailed(false);
            })
            .catch(() => ticket === reading.current && setFailed(true));
    }, [server]);

    useEffect(() => read(), [read]);
    const moving = busy(screen);
    useEffect(() => pollWhileVisible(read, moving ? BUSY_MS : IDLE_MS), [read, moving]);

    const act = useCallback(
        async (action: Record<string, unknown>, done?: string): Promise<Record<string, unknown> | null> => {
            if (!screen?.serverId) return null;
            const result = await postJson("/api/polar/local-models/action", { server: screen.serverId, action }).catch(() => ({ ok: false, data: {} as Record<string, unknown> }));
            if (!result.ok) {
                toast.show({ title: refusalText(t, result.data.error) });
                return null;
            }
            if (done) toast.show({ title: done });
            read();
            return result.data;
        },
        [screen?.serverId, read, t, toast]
    );

    /** One step on a computer's models, sent to its app. */
    const step = useCallback(
        async (action: core.LocalInstallAction, done?: string): Promise<boolean> => Boolean(await act({ kind: "local", step: action }, done)),
        [act]
    );

    if (!screen) {
        return failed ? <p className={settingType.hint}>{t("localModels.studio.unread")}</p> : <Skeleton className="h-40 w-full" />;
    }

    const current = screen.servers.find((entry) => entry.serverId === screen.serverId) ?? null;
    const onComputer = current?.kind === "computer" && screen.computer !== null;
    const ownId = desktop?.runnerId ? computerTargetId(desktop.runnerId) : null;
    const label = (entry: LocalModelsScreen["servers"][number]): string => {
        const name = entry.serverId === ownId ? t("localModels.studio.thisComputer") : (entry.name ?? t("localModels.studio.thisServer"));
        return entry.online === false ? t("localModels.studio.computerOffline", { name }) : name;
    };
    const tabs: { value: Tab; label: string }[] = [
        { value: "models", label: t("localModels.studio.tabs.models") },
        ...(screen.admin || onComputer
            ? ([
                  { value: "discover", label: t("localModels.studio.tabs.discover") },
                  { value: "downloads", label: t("localModels.studio.tabs.downloads") },
                  { value: "server", label: t("localModels.studio.tabs.server") }
              ] as const)
            : []),
        { value: "presets", label: t("localModels.studio.tabs.presets") }
    ];
    const shownTab = tabs.some((entry) => entry.value === tab) ? tab : "models";

    return (
        <section className="flex min-w-0 flex-col gap-4" aria-labelledby="local-models-title">
            <div className="flex min-w-0 flex-col gap-1">
                <h2 id="local-models-title" className={cn(settingType.body, "font-medium text-foreground")}>
                    {t("localModels.studio.title")}
                </h2>
                <p className={settingType.hint}>{screen.admin ? t("localModels.studio.introAdmin") : t("localModels.studio.intro")}</p>
            </div>
            {/* Inside the desktop app on a computer not paired yet: pair it here. */}
            {desktop && !ownId ? (
                <UseThisComputer t={t} bridge={desktop.bridge} onPaired={(runnerId) => (runnerId ? setServer(computerTargetId(runnerId)) : read())} />
            ) : null}
            {screen.servers.length === 0 ? (
                <EmptyState icon={<Cpu className="size-5" />} title={t("localModels.studio.noServers")} description={t("localModels.studio.noServersHint")} />
            ) : (
                <>
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Select
                            aria-label={t("localModels.studio.server")}
                            className="w-full sm:w-64"
                            value={screen.serverId ?? ""}
                            onValueChange={(value) => {
                                setServer(value);
                                setScreen((held) => (held ? { ...held, serverId: value, view: null, downloads: [] } : held));
                            }}
                            options={screen.servers.map((entry) => ({ value: entry.serverId, label: label(entry) }))}
                        />
                        {current && current.engine !== "running" ? <EngineBadge t={t} engine={current.engine} /> : null}
                    </div>
                    {onComputer && screen.computer && screen.serverId ? (
                        <>
                            <SegmentedControl aria-label={t("localModels.studio.title")} value={shownTab} onValueChange={setTab} options={tabs} />
                            {shownTab === "presets" ? (
                                <PresetsTab t={t} screen={screen} onChanged={read} />
                            ) : (
                                <ComputerTarget t={t} computer={screen.computer} serverId={screen.serverId} tab={shownTab as ComputerTab} step={step} onChanged={read} />
                            )}
                        </>
                    ) : current && current.engine !== "running" && screen.admin ? (
                        <EngineOff t={t} engine={current.engine} onTurnOn={() => void act({ kind: "turn-on" }, t("localModels.studio.turningOn"))} />
                    ) : (
                        <>
                            <SegmentedControl aria-label={t("localModels.studio.title")} value={shownTab} onValueChange={setTab} options={tabs} />
                            {shownTab === "models" ? <ModelsTab t={t} screen={screen} act={act} onChanged={read} /> : null}
                            {shownTab === "discover" && screen.serverId ? <DiscoverTab t={t} serverId={screen.serverId} act={act} step={step} /> : null}
                            {shownTab === "downloads" ? <DownloadsTab t={t} downloads={screen.downloads} act={act} /> : null}
                            {shownTab === "server" && screen.view ? <ServerTab t={t} settings={screen.view.engine} act={act} /> : null}
                            {shownTab === "presets" ? <PresetsTab t={t} screen={screen} onChanged={read} /> : null}
                        </>
                    )}
                </>
            )}
        </section>
    );
}

function EngineBadge({ t, engine }: { t: Say; engine: string }) {
    const variant = engine === "failed" ? "danger" : engine === "installing" ? "primary" : "neutral";
    const key = engine === "failed" ? "failed" : engine === "installing" ? "installing" : engine === "stopped" ? "stopped" : "none";
    return <Badge variant={variant}>{t(`localModels.studio.engine.${key}`)}</Badge>;
}

function EngineOff({ t, engine, onTurnOn }: { t: Say; engine: string; onTurnOn: () => void }) {
    if (engine === "installing") {
        return (
            <Card>
                <CardBody className="flex flex-col gap-2">
                    <p className={settingType.body}>{t("localModels.studio.engine.installingHint")}</p>
                    <ProgressBar value={null} />
                </CardBody>
            </Card>
        );
    }
    return (
        <EmptyState
            icon={<Cpu className="size-5" />}
            title={engine === "failed" ? t("localModels.studio.engine.failedTitle") : t("localModels.studio.engine.noneTitle")}
            description={t("localModels.studio.engine.noneHint")}
            action={
                <Button type="button" onClick={onTurnOn}>
                    {engine === "failed" ? t("localModels.studio.engine.retry") : t("localModels.studio.engine.turnOn")}
                </Button>
            }
        />
    );
}

// ---- models -------------------------------------------------------------------

function fitVariant(fit: core.FitEstimate | null): "success" | "warning" | "danger" | "neutral" {
    if (!fit) return "neutral";
    return fit.fit === "fits" ? "success" : fit.fit === "slow" ? "warning" : "danger";
}

function FitBadge({ t, estimate }: { t: Say; estimate: core.FitEstimate | null }) {
    if (!estimate) return null;
    const key = estimate.fit === "no" && estimate.tokensPerSecond === 0 ? "tooLarge" : estimate.placement;
    return (
        <Badge variant={fitVariant(estimate)} title={t("localModels.studio.fit.estimated", { speed: estimate.tokensPerSecond, size: core.formatBytes(estimate.memoryBytes) })}>
            {t(`localModels.studio.fit.${key}`)}
        </Badge>
    );
}

function ModelsTab({
    t,
    screen,
    act,
    onChanged
}: {
    t: Say;
    screen: LocalModelsScreen;
    act: (action: Record<string, unknown>, done?: string) => Promise<Record<string, unknown> | null>;
    onChanged: () => void;
}) {
    const [editing, setEditing] = useState<ModelRow | null>(null);
    const [removing, setRemoving] = useState<ModelRow | null>(null);
    const view = screen.view;
    if (!view) return <Skeleton className="h-24 w-full" />;
    if (!view.running) {
        // An administrator can start it again from here instead of waiting for it.
        if (!screen.admin) return <p className={settingType.hint}>{t("localModels.studio.notAnswering")}</p>;
        return (
            <EmptyState
                icon={<Cpu className="size-5" />}
                title={t("localModels.studio.notAnsweringTitle")}
                description={t("localModels.studio.notAnsweringHint")}
                action={
                    <Button type="button" onClick={() => void act({ kind: "restart" }, t("localModels.studio.restarting"))}>
                        {t("localModels.studio.restart")}
                    </Button>
                }
            />
        );
    }
    const loaded = view.models.filter((model) => model.loaded);
    const loadedBytes = loaded.reduce((sum, model) => sum + (model.loaded?.sizeBytes ?? 0), 0);
    const vramBytes = loaded.reduce((sum, model) => sum + (model.loaded?.vramBytes ?? 0), 0);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className={cn("flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground", settingType.small)}>
                <span className="inline-flex items-center gap-1">
                    <HardDrive className="size-3.5" aria-hidden />
                    {t("localModels.studio.disk", { used: core.formatBytes(view.modelsBytes), free: view.hardware?.freeDiskBytes !== undefined ? core.formatBytes(view.hardware.freeDiskBytes) : "-" })}
                </span>
                <span className="inline-flex items-center gap-1">
                    <Zap className="size-3.5" aria-hidden />
                    {t("localModels.studio.memory", { count: loaded.length, size: core.formatBytes(loadedBytes), gpu: core.formatBytes(vramBytes) })}
                </span>
            </div>
            {screen.admin && view.llamaCardUnused ? (
                <p className={settingType.hint}>
                    {view.llamaCardReason ? t(`localModels.studio.llama.cardUnusedWhy.${view.llamaCardReason}`) : t("localModels.studio.llama.cardUnused")}
                </p>
            ) : null}
            {screen.admin && view.servingRefusal && view.models.some((model) => model.snapshot) ? (
                <p className={settingType.hint}>{t(`localModels.studio.serving.refusal.${view.servingRefusal}`)}</p>
            ) : null}
            {screen.admin && !view.servingRefusal && !view.servingSharedMemory && (view.hardware?.gpus.filter((gpu) => gpu.vendor === "nvidia").length ?? 0) > 1 && view.models.some((model) => model.snapshot) ? (
                <p className={settingType.hint}>{t("localModels.studio.serving.oneCard")}</p>
            ) : null}
            {view.models.length === 0 ? (
                <EmptyState
                    icon={<Download className="size-5" />}
                    title={t("localModels.studio.empty")}
                    description={screen.admin ? t("localModels.studio.emptyAdmin") : t("localModels.studio.emptyHint")}
                />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                    {view.models.map((model) => (
                        <ModelLine
                            key={model.tag}
                            t={t}
                            model={model}
                            admin={screen.admin}
                            presets={screen.presets}
                            modelKey={`${SERVER_MODELS_PROVIDER}/${serverModelId({ engineId: view.engineId, tag: model.tag })}`}
                            onLoad={() => void act({ kind: "load", tag: model.tag }, t("localModels.studio.loadingNow"))}
                            onUnload={() => void act({ kind: "unload", tag: model.tag })}
                            onEdit={() => setEditing(model)}
                            onRemove={() => setRemoving(model)}
                            onPicked={onChanged}
                        />
                    ))}
                </ul>
            )}
            {editing ? (
                <ModelSettingsDialog
                    t={t}
                    model={editing}
                    servingRefusal={view.servingRefusal}
                    onClose={() => setEditing(null)}
                    onSave={async (setting) => {
                        const saved = await act({ kind: "settings", tag: editing.tag, setting }, t("localModels.studio.saved"));
                        return saved;
                    }}
                />
            ) : null}
            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => !open && setRemoving(null)}
                name={removing?.tag ?? ""}
                requireTyping={false}
                kind={t("localModels.studio.modelKind")}
                description={t("localModels.studio.removeHint")}
                onConfirm={() => {
                    if (removing) void act({ kind: "remove", tag: removing.tag }, t("localModels.studio.removed"));
                    setRemoving(null);
                }}
            />
        </div>
    );
}

function untilText(t: Say, expiresAt: number | null): string {
    if (expiresAt === null) return t("localModels.studio.keptLoaded");
    const minutes = Math.max(0, Math.round((expiresAt - Date.now()) / 60_000));
    return t("localModels.studio.unloadsIn", { minutes });
}

function ModelLine({
    t,
    model,
    admin,
    presets,
    modelKey,
    onLoad,
    onUnload,
    onEdit,
    onRemove,
    onPicked
}: {
    t: Say;
    model: ModelRow;
    admin: boolean;
    presets: readonly PresetView[];
    modelKey: string;
    onLoad: () => void;
    onUnload: () => void;
    onEdit: () => void;
    onRemove: () => void;
    onPicked: () => void;
}) {
    const toast = useToast();
    const chosen = presets.find((preset) => preset.models.includes(modelKey))?.id ?? "";
    const capabilities = model.capabilities.filter((entry) => entry === "vision" || entry === "tools" || entry === "thinking" || entry === "embedding");
    return (
        <li className="flex min-w-0 flex-col gap-2 p-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className={cn(settingType.body, "min-w-0 truncate font-medium text-foreground")} title={model.tag}>
                    {model.tag}
                </span>
                {model.quant ? <Badge>{model.quant}</Badge> : null}
                <Badge>{core.formatBytes(model.sizeBytes)}</Badge>
                {capabilities.map((entry) => (
                    <Badge key={entry} variant="primary">
                        {t(`localModels.studio.capability.${entry as "vision" | "tools" | "thinking" | "embedding"}`)}
                    </Badge>
                ))}
                {model.engine !== "ollama" ? <Badge>{t(`localModels.studio.llama.engines.${model.engine}`)}</Badge> : null}
                {model.runner ? (
                    <Badge variant={model.runner.state === "failed" ? "danger" : model.runner.state === "ready" ? "success" : "primary"}>
                        {t(`localModels.studio.llama.status.${model.runner.state}`)}
                    </Badge>
                ) : (
                    <>
                        {model.loading ? <Badge variant="primary">{t("localModels.studio.loading")}</Badge> : null}
                        {model.loaded ? <Badge variant="success">{t("localModels.studio.loaded")}</Badge> : null}
                    </>
                )}
                {admin && model.setting && !model.setting.offered ? <Badge variant="warning">{t("localModels.studio.hidden")}</Badge> : null}
                {!model.loaded ? <FitBadge t={t} estimate={model.estimate} /> : null}
            </div>
            <div className={cn("flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground", settingType.small)}>
                {model.runner ? <RunnerLine t={t} runner={model.runner} /> : null}
                {model.loaded && !model.runner ? (
                    <>
                        <span>
                            {t("localModels.studio.inMemory", {
                                size: core.formatBytes(model.loaded.sizeBytes),
                                gpu: model.loaded.sizeBytes > 0 ? Math.round((model.loaded.vramBytes / model.loaded.sizeBytes) * 100) : 0
                            })}
                        </span>
                        {model.loaded.contextLength ? <span>{t("localModels.studio.context", { tokens: model.loaded.contextLength })}</span> : null}
                        <span>{untilText(t, model.loaded.expiresAt)}</span>
                    </>
                ) : null}
                {model.stats.answers > 0 ? (
                    <span>
                        {t("localModels.studio.speed", {
                            speed: model.stats.tokensPerSecond ?? 0,
                            ttft: model.stats.ttftMs ?? 0,
                            answers: model.stats.answers
                        })}
                    </span>
                ) : null}
                {model.ignored.length ? <span>{t("localModels.studio.someIgnored", { count: model.ignored.length })}</span> : null}
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                {!model.capabilities.includes("embedding") && presets.length > 0 ? (
                    <Select
                        aria-label={t("localModels.studio.presetFor", { model: model.tag })}
                        className="w-full sm:w-56"
                        value={chosen}
                        onValueChange={async (value) => {
                            const result = await postJson("/api/polar/local-models/presets", { kind: "pick", model: modelKey, presetId: value || null }).catch(() => ({ ok: false, data: {} as Record<string, unknown> }));
                            if (!result.ok) toast.show({ title: refusalText(t, result.data.error) });
                            onPicked();
                        }}
                        options={[{ value: "", label: t("localModels.studio.modelDefaults") }, ...presets.map((preset) => ({ value: preset.id, label: preset.name }))]}
                    />
                ) : null}
                {admin ? (
                    <>
                        {model.loaded || (model.runner && model.runner.state !== "failed") ? (
                            <Button type="button" size="sm" variant="secondary" onClick={onUnload}>
                                <Square className="size-3.5" aria-hidden />
                                {t("localModels.studio.unload")}
                            </Button>
                        ) : (
                            <Button type="button" size="sm" variant="secondary" disabled={model.loading || model.capabilities.includes("embedding")} onClick={onLoad}>
                                <Play className="size-3.5" aria-hidden />
                                {t("localModels.studio.load")}
                            </Button>
                        )}
                        <Button type="button" size="sm" variant="ghost" onClick={onEdit}>
                            <Settings2 className="size-3.5" aria-hidden />
                            {t("localModels.studio.settings")}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" aria-label={t("localModels.studio.remove")} title={t("localModels.studio.remove")} onClick={onRemove}>
                            <Trash2 className="size-3.5" aria-hidden />
                        </Button>
                    </>
                ) : null}
            </div>
        </li>
    );
}

/** What a model's llama-server is doing, in words: why it stopped, where it runs, how fast, how well its draft guesses. */
function RunnerLine({ t, runner }: { t: Say; runner: RunnerView }) {
    if (runner.state === "failed") {
        return <span className="text-danger-ink">{t(`localModels.studio.llama.failure.${runner.code ?? "exited"}`)}</span>;
    }
    return (
        <>
            <span>
                {runner.serving
                    ? t("localModels.studio.serving.onCards", { engine: t(`localModels.studio.llama.engines.${runner.serving}`) })
                    : runner.variant === "cpu"
                      ? t("localModels.studio.llama.onCpu")
                      : t(`localModels.studio.llama.onBackend.${runner.variant}`)}
            </span>
            {runner.predictedPerSecond !== null ? (
                <span>{t("localModels.studio.llama.measured", { speed: runner.predictedPerSecond, prompt: runner.promptPerSecond ?? 0 })}</span>
            ) : null}
            {runner.draftTag ? (
                <span className="min-w-0 truncate" title={runner.draftTag}>
                    {t("localModels.studio.llama.draftWith", { model: runner.draftTag })}
                </span>
            ) : null}
            {runner.acceptance !== null ? <span>{t("localModels.studio.llama.acceptance", { percent: Math.round(runner.acceptance * 100) })}</span> : null}
            {runner.args.length ? (
                <details className="w-full min-w-0">
                    <summary className="cursor-pointer">{t("localModels.studio.llama.flags")}</summary>
                    <code className={cn(settingType.small, "block break-all font-mono")}>{runner.args.join(" ")}</code>
                </details>
            ) : null}
        </>
    );
}

function ModelSettingsDialog({
    t,
    model,
    servingRefusal,
    onClose,
    onSave
}: {
    t: Say;
    model: ModelRow;
    /** Why the server cannot run vLLM or SGLang, or null when it can. */
    servingRefusal: ModelsView["servingRefusal"];
    onClose: () => void;
    onSave: (setting: ModelSettingInput) => Promise<Record<string, unknown> | null>;
}) {
    const toast = useToast();
    const start = model.setting;
    const [offered, setOffered] = useState(start?.offered ?? true);
    const [onDemand, setOnDemand] = useState(start?.loadOnDemand ?? true);
    const [idle, setIdle] = useState(String(start?.idleMinutes ?? 0));
    const [load, setLoad] = useState<LoadParams>(start?.load ?? {});
    const [inference, setInference] = useState<InferenceParams>(() => {
        const { jsonSchema: _dropped, ...rest } = start?.inference ?? {};
        return rest;
    });
    const [system, setSystem] = useState(start?.systemPrompt ?? "");
    const [engine, setEngine] = useState<Engine>(start?.engine ?? model.engine);
    const [saving, setSaving] = useState(false);
    const save = async () => {
        setSaving(true);
        const minutes = Math.max(0, Math.min(1440, Math.trunc(Number(idle) || 0)));
        // A draft model means nothing to Ollama: it is not kept for a model Ollama runs.
        const kept: LoadParams = engine === "ollama" ? { ...load, draftModel: undefined, draftMax: undefined, draftMin: undefined } : load;
        const result = await onSave({ offered, loadOnDemand: onDemand, idleMinutes: minutes, engine, load: kept, inference, systemPrompt: system });
        setSaving(false);
        if (!result) return;
        const notes = Array.isArray(result.notes) ? (result.notes as string[]) : [];
        if (notes.length) toast.show({ title: t("localModels.studio.clamped"), body: notes.map((note) => t(`localModels.studio.clamp.${note as "context-trained"}`)).join(" ") });
        onClose();
    };
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("localModels.studio.settingsTitle", { model: model.tag })}</DialogTitle>
                    <DialogDescription>{t("localModels.studio.settingsHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex max-h-[60dvh] min-w-0 flex-col gap-5 overflow-y-auto overscroll-contain pe-1">
                    <div className="flex flex-col gap-3">
                        <ToggleRow label={t("localModels.studio.offered")} hint={t("localModels.studio.offeredHint")} checked={offered} onChange={setOffered} />
                        <ToggleRow label={t("localModels.studio.onDemand")} hint={t("localModels.studio.onDemandHint")} checked={onDemand} onChange={setOnDemand} />
                        <div className="flex flex-col gap-1">
                            <label className={settingType.small} htmlFor="local-model-idle">
                                {t("localModels.studio.idle")}
                            </label>
                            <Input id="local-model-idle" type="number" min={0} max={1440} value={idle} onChange={(event) => setIdle(event.target.value)} className="w-32" />
                            <p className={settingType.hint}>{t("localModels.studio.idleHint")}</p>
                        </div>
                    </div>
                    <div className="flex flex-col gap-2">
                        <span className={settingType.title}>{t("localModels.studio.llama.engine")}</span>
                        <SegmentedControl
                            aria-label={t("localModels.studio.llama.engine")}
                            value={engine}
                            onValueChange={(next) => setEngine(next)}
                            options={ENGINES.map((entry) => {
                                const serving = entry === "vllm" || entry === "sglang";
                                // A snapshot runs on vLLM or SGLang only; a GGUF file never does.
                                const disabled = model.snapshot ? !serving || servingRefusal !== null : serving || (entry === "llamacpp" && !model.llamaReady);
                                return { value: entry, label: t(`localModels.studio.llama.engines.${entry}`), disabled };
                            })}
                        />
                        <p className={settingType.hint}>
                            {model.snapshot
                                ? servingRefusal
                                    ? t(`localModels.studio.serving.refusal.${servingRefusal}`)
                                    : t(`localModels.studio.serving.engineHint.${engine === "sglang" ? "sglang" : "vllm"}`)
                                : !model.llamaReady
                                  ? t("localModels.studio.llama.notGguf")
                                  : engine === "llamacpp"
                                    ? t("localModels.studio.llama.engineHint")
                                    : t("localModels.studio.serving.notSnapshot")}
                        </p>
                    </div>
                    <div className="flex flex-col gap-2">
                        <h3 className={cn(settingType.body, "font-medium")}>{t("localModels.studio.loadHeading")}</h3>
                        <LoadFields value={load} onChange={setLoad} trainedContext={model.trainedContext} engine={engine} drafts={model.drafts} />
                    </div>
                    <div className="flex flex-col gap-2">
                        <h3 className={cn(settingType.body, "font-medium")}>{t("localModels.studio.defaultsHeading")}</h3>
                        <InferenceFields value={inference} onChange={setInference} perRequest={false} engine={engine} />
                    </div>
                    <div className="flex flex-col gap-1">
                        <label className={settingType.small} htmlFor="local-model-system">
                            {t("localModels.studio.systemPrompt")}
                        </label>
                        <Textarea id="local-model-system" rows={4} maxLength={8000} value={system} onChange={(event) => setSystem(event.target.value)} />
                        <p className={settingType.hint}>{t("localModels.studio.systemPromptHint")}</p>
                    </div>
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t("localModels.studio.cancel")}
                    </Button>
                    <Button type="button" disabled={saving} onClick={() => void save()}>
                        {t("localModels.studio.apply")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (value: boolean) => void }) {
    return (
        <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-col">
                <span className={settingType.title}>{label}</span>
                <span className={settingType.hint}>{hint}</span>
            </div>
            <Switch checked={checked} onChange={onChange} aria-label={label} />
        </div>
    );
}

// ---- discover -----------------------------------------------------------------

interface RepoAnswer {
    repo: HfRepo;
    fits: { quant: string; estimate: core.FitEstimate | null; maxContext: number | null }[];
    /** CanIRun.ai's grade of each quantization on the server; absent from an older answer. */
    grades?: QuantVerdict[];
    context: number;
}

function DiscoverTab({
    t,
    serverId,
    act,
    step
}: {
    t: Say;
    serverId: string;
    act: (action: Record<string, unknown>, done?: string) => Promise<Record<string, unknown> | null>;
    step: (action: core.LocalInstallAction, done?: string) => Promise<boolean>;
}) {
    const [query, setQuery] = useState("");
    const [format, setFormat] = useState<"gguf" | "mlx" | "safetensors">("gguf");
    const [sort, setSort] = useState("downloads");
    const [hits, setHits] = useState<HfSearchHit[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const ticket = useRef(0);

    useEffect(() => {
        const mine = ++ticket.current;
        const trimmed = query.trim();
        if (!trimmed) {
            setHits(null);
            setError(null);
            return;
        }
        // Typed words settle before the Hub is asked; each answer is cached on the server too.
        const timer = setTimeout(() => {
            const params = new URLSearchParams({ q: trimmed, format, sort });
            fetch(`/api/polar/local-models/hf?${params.toString()}`, { cache: "no-store" })
                .then(async (response) => {
                    const data = (await response.json().catch(() => ({}))) as { hits?: HfSearchHit[]; error?: string };
                    if (mine !== ticket.current) return;
                    if (!response.ok) {
                        setError(refusalText(t, data.error));
                        return;
                    }
                    setError(null);
                    setHits(data.hits ?? []);
                })
                .catch(() => mine === ticket.current && setError(refusalText(t, "unavailable")));
        }, 400);
        return () => clearTimeout(timer);
    }, [query, format, sort, t]);

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="relative min-w-0 flex-[1_1_16rem]">
                    <Search className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                    <Input
                        className="ps-8"
                        value={query}
                        maxLength={80}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("localModels.studio.searchPlaceholder")}
                        aria-label={t("localModels.studio.search")}
                    />
                </div>
                <SegmentedControl
                    aria-label={t("localModels.studio.format")}
                    value={format}
                    onValueChange={setFormat}
                    options={[
                        // File formats' own names, the same in every language.
                        { value: "gguf", label: "GGUF" }, // i18n-ignore
                        { value: "mlx", label: "MLX" }, // i18n-ignore
                        { value: "safetensors", label: "Safetensors" } // i18n-ignore
                    ]}
                />
                <Select
                    aria-label={t("localModels.studio.sort")}
                    className="w-40"
                    value={sort}
                    onValueChange={setSort}
                    options={(["downloads", "likes", "trending", "updated"] as const).map((value) => ({ value, label: t(`localModels.studio.sorts.${value}`) }))}
                />
            </div>
            {format === "mlx" ? <p className={settingType.hint}>{t("localModels.studio.mlxHint")}</p> : null}
            {format === "safetensors" ? <p className={settingType.hint}>{t("localModels.studio.serving.searchHint")}</p> : null}
            {error ? <p className={settingType.error}>{error}</p> : null}
            {hits === null ? (
                <div className="flex flex-col gap-6">
                    <CanIRun t={t} serverId={serverId} onInstall={(tag, sizeBytes) => step({ kind: "pull", tag, sizeBytes })} />
                    <div className="flex flex-col gap-2">
                        <h3 className={cn(settingType.body, "font-medium")}>{t("localModels.studio.staffPicks")}</h3>
                        <ServerModels serverId={serverId} />
                    </div>
                </div>
            ) : hits.length === 0 ? (
                <p className={settingType.hint}>{t("localModels.studio.noHits")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                    {hits.map((hit) => (
                        <li key={hit.id} className="flex min-w-0 flex-col gap-2 p-3">
                            <button type="button" className="flex min-w-0 flex-wrap items-center gap-2 text-start" onClick={() => setOpen(open === hit.id ? null : hit.id)} aria-expanded={open === hit.id}>
                                <span className={cn(settingType.body, "min-w-0 truncate font-medium text-foreground")} title={hit.id}>
                                    {hit.id}
                                </span>
                                {hit.uses.map((use) => (
                                    <Badge key={use} variant="primary">
                                        {t(`localModels.studio.uses.${use}`)}
                                    </Badge>
                                ))}
                                {hit.gated ? <Badge variant="warning">{t("localModels.studio.gated")}</Badge> : null}
                                <span className={cn(settingType.small, "text-muted-foreground")}>
                                    {t("localModels.studio.hitStats", { downloads: hit.downloads, likes: hit.likes })}
                                </span>
                            </button>
                            {open === hit.id ? (
                                hit.format === "safetensors" ? (
                                    <SnapshotPanel t={t} serverId={serverId} id={hit.id} act={act} />
                                ) : (
                                    <RepoPanel t={t} serverId={serverId} id={hit.id} format={hit.format} act={act} />
                                )
                            ) : null}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

function RepoPanel({
    t,
    serverId,
    id,
    format,
    act
}: {
    t: Say;
    serverId: string;
    id: string;
    format: "gguf" | "mlx" | "safetensors";
    act: (action: Record<string, unknown>, done?: string) => Promise<Record<string, unknown> | null>;
}) {
    const [context, setContext] = useState<number>(8192);
    const [served, setServed] = useState(false);
    const [answer, setAnswer] = useState<RepoAnswer | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        const params = new URLSearchParams({ id, format, server: serverId, context: String(context) });
        fetch(`/api/polar/local-models/hf/repo?${params.toString()}`, { cache: "no-store" })
            .then(async (response) => {
                const data = (await response.json().catch(() => ({}))) as RepoAnswer & { error?: string };
                if (!live) return;
                if (!response.ok) setError(refusalText(t, data.error));
                else setAnswer(data);
            })
            .catch(() => live && setError(refusalText(t, "unavailable")));
        return () => {
            live = false;
        };
    }, [id, format, serverId, context, t]);
    if (error) return <p className={settingType.error}>{error}</p>;
    if (!answer) return <Skeleton className="h-16 w-full" />;
    const { repo, fits, grades } = answer;
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-md bg-muted/40 p-2">
            <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground", settingType.small)}>
                {repo.paramsB ? <span>{t("localModels.studio.params", { count: repo.paramsB })}</span> : null}
                {repo.architecture ? <span>{repo.architecture}</span> : null}
                {repo.contextLength ? <span>{t("localModels.studio.trainedContext", { tokens: repo.contextLength })}</span> : null}
                {repo.license ? <span>{repo.license}</span> : null}
                {repo.projector ? <span>{t("localModels.studio.projector", { size: core.formatBytes(repo.projector.sizeBytes) })}</span> : null}
                <Select
                    aria-label={t("localModels.studio.plannedContext")}
                    className="w-36"
                    value={String(context)}
                    onValueChange={(value) => setContext(Number(value))}
                    options={CONTEXTS.map((tokens) => ({ value: String(tokens), label: t("localModels.studio.contextOption", { tokens }) }))}
                />
            </div>
            {repo.format === "mlx" ? <p className={settingType.hint}>{t("localModels.studio.mlxHint")}</p> : null}
            {repo.quants.length === 0 ? (
                <p className={settingType.hint}>{t("localModels.studio.noQuants")}</p>
            ) : (
                <ul className="flex min-w-0 flex-col gap-1">
                    {repo.quants.map((quant) => {
                        const rated = fits.find((entry) => entry.quant === quant.quant);
                        return (
                            <li key={quant.quant} className="flex min-w-0 flex-wrap items-center gap-2">
                                <Badge>{quant.quant}</Badge>
                                <span className={cn(settingType.small, "text-muted-foreground")}>{core.formatBytes(quant.sizeBytes)}</span>
                                <FitBadge t={t} estimate={rated?.estimate ?? null} />
                                {graded(grades, quant.quant) ? <GradeBadge t={t} grade={graded(grades, quant.quant)!.grade} /> : null}
                                {graded(grades, quant.quant) ? <VerdictNumbers t={t} verdict={graded(grades, quant.quant)!} /> : null}
                                {rated?.estimate && rated.estimate.tokensPerSecond > 0 ? (
                                    <span className={cn(settingType.small, "text-muted-foreground")}>{t("localModels.studio.estimatedSpeed", { speed: rated.estimate.tokensPerSecond })}</span>
                                ) : null}
                                {rated?.maxContext ? <span className={cn(settingType.small, "text-muted-foreground")}>{t("localModels.studio.maxContext", { tokens: rated.maxContext })}</span> : null}
                                {quant.files[0]?.sha256 ? <Badge variant="success">{t("localModels.studio.checked")}</Badge> : null}
                                <span className="ms-auto" />
                                {quant.blocked ? (
                                    <span className={cn(settingType.small, "text-muted-foreground")}>{t(`localModels.studio.blocked.${quant.blocked}`)}</span>
                                ) : (
                                    <Button type="button" size="sm" variant="secondary" onClick={() => void act({ kind: "download", repo: repo.id, quant: quant.quant }, t("localModels.studio.downloadStarted"))}>
                                        <Download className="size-3.5" aria-hidden />
                                        {t("localModels.studio.download")}
                                    </Button>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}
            {repo.format === "gguf" ? (
                <details className="min-w-0" onToggle={(event) => setServed(event.currentTarget.open)}>
                    <summary className={cn(settingType.small, "cursor-pointer text-muted-foreground")}>{t("localModels.studio.serving.alsoAs")}</summary>
                    {/* Read from the Hub only once opened: each version is a read of its own. */}
                    {served ? <SnapshotPanel t={t} serverId={serverId} id={repo.id} act={act} /> : null}
                </details>
            ) : null}
        </div>
    );
}

/** What `/hf/snapshot` answers: a model's safetensors versions rated for one server. */
interface SnapshotAnswer {
    readonly base: string;
    readonly refusal: "no-nvidia" | "cards-unusable" | "swarm" | "compute" | "driver" | null;
    readonly engine: "vllm" | "sglang";
    readonly chosen: string | null;
    readonly variants: readonly {
        readonly id: string;
        readonly format: string;
        readonly bits: number;
        readonly gated: boolean;
        readonly totalBytes: number;
        readonly files: number;
        readonly blocked: "no-safetensors" | "no-config" | "format" | "unverifiable" | "too-many-files" | null;
        readonly estimate: core.FitEstimate | null;
        readonly refusal: "blocked" | "too-large" | "compute" | null;
    }[];
}

/**
 * One model's safetensors versions for vLLM and SGLang: the repository, the
 * model it was made from, and its AWQ, GPTQ and FP8 versions, each rated on
 * the server's cards, the one that fits best marked, and why the server
 * cannot run them when it cannot.
 */
function SnapshotPanel({
    t,
    serverId,
    id,
    act
}: {
    t: Say;
    serverId: string;
    id: string;
    act: (action: Record<string, unknown>, done?: string) => Promise<Record<string, unknown> | null>;
}) {
    const [context, setContext] = useState<number>(8192);
    const [answer, setAnswer] = useState<SnapshotAnswer | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        let live = true;
        const params = new URLSearchParams({ id, server: serverId, context: String(context) });
        fetch(`/api/polar/local-models/hf/snapshot?${params.toString()}`, { cache: "no-store" })
            .then(async (response) => {
                const data = (await response.json().catch(() => ({}))) as SnapshotAnswer & { error?: string; };
                if (!live) return;
                if (!response.ok) setError(refusalText(t, data.error));
                else {
                    setError(null);
                    setAnswer(data);
                }
            })
            .catch(() => live && setError(refusalText(t, "unavailable")));
        return () => {
            live = false;
        };
    }, [id, serverId, context, t]);
    if (error) return <p className={settingType.error}>{error}</p>;
    if (!answer) return <Skeleton className="h-16 w-full" />;
    const engineName = t(`localModels.studio.llama.engines.${answer.engine}`);
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-md bg-muted/40 p-2">
            <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground", settingType.small)}>
                {answer.refusal ? null : <span>{t("localModels.studio.serving.fastest", { engine: engineName })}</span>}
                <Select
                    aria-label={t("localModels.studio.plannedContext")}
                    className="w-36"
                    value={String(context)}
                    onValueChange={(value) => setContext(Number(value))}
                    options={CONTEXTS.map((tokens) => ({ value: String(tokens), label: t("localModels.studio.contextOption", { tokens }) }))}
                />
            </div>
            {answer.refusal ? <p className={settingType.hint}>{t(`localModels.studio.serving.refusal.${answer.refusal}`)}</p> : null}
            {!answer.refusal && answer.chosen === null ? <p className={settingType.hint}>{t("localModels.studio.serving.noneFits")}</p> : null}
            <ul className="flex min-w-0 flex-col gap-1">
                {answer.variants.map((variant) => (
                    <li key={variant.id} className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className={cn(settingType.small, "min-w-0 truncate text-foreground")} title={variant.id}>
                            {variant.id}
                        </span>
                        <Badge>{variant.format.toUpperCase()}</Badge>
                        <span className={cn(settingType.small, "text-muted-foreground")}>{core.formatBytes(variant.totalBytes)}</span>
                        {variant.id === answer.chosen ? <Badge variant="success">{t("localModels.studio.serving.bestFit")}</Badge> : null}
                        {variant.gated ? <Badge variant="warning">{t("localModels.studio.gated")}</Badge> : null}
                        {variant.estimate ? <FitBadge t={t} estimate={variant.estimate} /> : null}
                        {variant.estimate && variant.estimate.tokensPerSecond > 0 ? (
                            <span className={cn(settingType.small, "text-muted-foreground")}>{t("localModels.studio.estimatedSpeed", { speed: variant.estimate.tokensPerSecond })}</span>
                        ) : null}
                        <span className="ms-auto" />
                        {variant.blocked ? (
                            <span className={cn(settingType.small, "text-muted-foreground")}>{t(`localModels.studio.serving.blocked.${variant.blocked}`)}</span>
                        ) : variant.refusal === "too-large" || variant.refusal === "compute" ? (
                            <span className={cn(settingType.small, "text-muted-foreground")}>{t(`localModels.studio.serving.variant.${variant.refusal}`)}</span>
                        ) : (
                            <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                disabled={answer.refusal !== null}
                                title={answer.refusal ? t(`localModels.studio.serving.refusal.${answer.refusal}`) : undefined}
                                onClick={() => void act({ kind: "snapshot", repo: variant.id }, t("localModels.studio.downloadStarted"))}
                            >
                                <Download className="size-3.5" aria-hidden />
                                {t("localModels.studio.download")}
                            </Button>
                        )}
                    </li>
                ))}
            </ul>
        </div>
    );
}

// ---- downloads ----------------------------------------------------------------

function DownloadsTab({
    t,
    downloads,
    act
}: {
    t: Say;
    downloads: readonly DownloadView[];
    act: (action: Record<string, unknown>, done?: string) => Promise<Record<string, unknown> | null>;
}) {
    if (downloads.length === 0) return <EmptyState icon={<Download className="size-5" />} title={t("localModels.studio.noDownloads")} description={t("localModels.studio.noDownloadsHint")} />;
    return (
        <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
            {downloads.map((entry) => {
                const percent = entry.sizeBytes > 0 ? Math.min(100, Math.floor((entry.receivedBytes / entry.sizeBytes) * 100)) : null;
                const active = entry.phase === "queued" || entry.phase === "downloading" || entry.phase === "verifying";
                return (
                    <li key={entry.ref} className="flex min-w-0 flex-col gap-2 p-3">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className={cn(settingType.body, "min-w-0 truncate font-medium text-foreground")} title={entry.ref}>
                                {entry.repo}
                            </span>
                            <Badge>{entry.quant}</Badge>
                            <Badge variant={entry.phase === "done" ? "success" : entry.phase === "failed" ? "danger" : active ? "primary" : "neutral"}>
                                {t(`localModels.studio.phase.${entry.phase}`)}
                            </Badge>
                            {entry.phase === "done" && entry.checked ? <Badge variant="success">{t("localModels.studio.checked")}</Badge> : null}
                        </div>
                        {entry.phase !== "done" ? <ProgressBar value={percent} animated={active} tone={entry.phase === "failed" ? "danger" : "primary"} /> : null}
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className={cn(settingType.small, "text-muted-foreground")}>
                                {t("localModels.studio.received", { done: core.formatBytes(entry.receivedBytes), total: core.formatBytes(entry.sizeBytes) })}
                            </span>
                            {entry.code ? <span className={settingType.error}>{t(`localModels.studio.failure.${entry.code}`)}</span> : null}
                            <span className="ms-auto" />
                            {active ? (
                                <Button type="button" size="sm" variant="ghost" onClick={() => void act({ kind: "pause", ref: entry.ref })}>
                                    <Pause className="size-3.5" aria-hidden />
                                    {t("localModels.studio.pause")}
                                </Button>
                            ) : null}
                            {entry.phase === "paused" || entry.phase === "failed" ? (
                                <Button type="button" size="sm" variant="secondary" onClick={() => void act({ kind: "resume", ref: entry.ref })}>
                                    <Play className="size-3.5" aria-hidden />
                                    {t("localModels.studio.resume")}
                                </Button>
                            ) : null}
                            {entry.phase !== "done" ? (
                                <Button type="button" size="sm" variant="ghost" onClick={() => void act({ kind: "cancel", ref: entry.ref })}>
                                    <X className="size-3.5" aria-hidden />
                                    {t("localModels.studio.cancelDownload")}
                                </Button>
                            ) : (
                                <Button type="button" size="sm" variant="ghost" onClick={() => void act({ kind: "clear", ref: entry.ref })}>
                                    {t("localModels.studio.clear")}
                                </Button>
                            )}
                        </div>
                    </li>
                );
            })}
        </ul>
    );
}

// ---- the server's settings -------------------------------------------------------

function ServerTab({
    t,
    settings,
    act
}: {
    t: Say;
    settings: EngineSettings;
    act: (action: Record<string, unknown>, done?: string) => Promise<Record<string, unknown> | null>;
}) {
    const [draft, setDraft] = useState<EngineSettings>(settings);
    const [confirming, setConfirming] = useState(false);
    useEffect(() => setDraft(settings), [settings]);
    const changed = JSON.stringify(draft) !== JSON.stringify(settings);
    const numberRow = (key: "maxLoaded" | "keepAliveMinutes" | "parallel", min: number, max: number) => (
        <div className="flex flex-col gap-1">
            <label className={settingType.small} htmlFor={`engine-${key}`}>
                {t(`localModels.studio.engineSettings.${key}`)}
            </label>
            <Input
                id={`engine-${key}`}
                type="number"
                className="w-32"
                min={min}
                max={max}
                value={String(draft[key])}
                onChange={(event) => setDraft({ ...draft, [key]: Math.max(min, Math.min(max, Math.trunc(Number(event.target.value) || 0))) })}
            />
            <p className={settingType.hint}>{t(`localModels.studio.engineSettings.${key}Hint`)}</p>
        </div>
    );
    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <p className={settingType.hint}>{t("localModels.studio.engineSettings.intro")}</p>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="flex flex-col gap-1">
                        <span className={settingType.small}>{t("localModels.studio.engineSettings.flashAttention")}</span>
                        <Select
                            aria-label={t("localModels.studio.engineSettings.flashAttention")}
                            value={draft.flashAttention}
                            onValueChange={(value) => setDraft({ ...draft, flashAttention: value as EngineSettings["flashAttention"] })}
                            options={FLASH_ATTENTION.map((value) => ({ value, label: t(`localModels.studio.engineSettings.flash.${value}`) }))}
                        />
                    </div>
                    <div className="flex flex-col gap-1">
                        <span className={settingType.small}>{t("localModels.studio.engineSettings.kvCacheType")}</span>
                        <Select
                            aria-label={t("localModels.studio.engineSettings.kvCacheType")}
                            value={draft.kvCacheType}
                            disabled={draft.flashAttention === "off"}
                            onValueChange={(value) => setDraft({ ...draft, kvCacheType: value as EngineSettings["kvCacheType"] })}
                            options={KV_CACHE_TYPES.map((value) => ({ value, label: value }))}
                        />
                        <p className={settingType.hint}>{t("localModels.studio.engineSettings.kvCacheHint")}</p>
                    </div>
                    {numberRow("maxLoaded", 0, 16)}
                    {numberRow("keepAliveMinutes", 0, 1440)}
                    {numberRow("parallel", 1, 16)}
                </div>
                <div className="flex justify-end gap-2">
                    <Button type="button" variant="ghost" disabled={!changed} onClick={() => setDraft(settings)}>
                        {t("localModels.studio.cancel")}
                    </Button>
                    <Button type="button" disabled={!changed} onClick={() => setConfirming(true)}>
                        {t("localModels.studio.apply")}
                    </Button>
                </div>
                <ConfirmDeleteDialog
                    open={confirming}
                    onOpenChange={setConfirming}
                    name={t("localModels.studio.engineSettings.restartName")}
                    requireTyping={false}
                    kind={t("localModels.studio.engineSettings.restartName")}
                    title={t("localModels.studio.engineSettings.restartTitle")}
                    question={t("localModels.studio.engineSettings.restartQuestion")}
                    confirmLabel={t("localModels.studio.engineSettings.restart")}
                    onConfirm={() => {
                        setConfirming(false);
                        void act({ kind: "engine", settings: draft }, t("localModels.studio.engineSettings.restarting"));
                    }}
                />
            </CardBody>
        </Card>
    );
}

// ---- presets ---------------------------------------------------------------------

function PresetsTab({ t, screen, onChanged }: { t: Say; screen: LocalModelsScreen; onChanged: () => void }) {
    const toast = useToast();
    const [editing, setEditing] = useState<PresetView | "new" | null>(null);
    const [deleting, setDeleting] = useState<PresetView | null>(null);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
                <p className={settingType.hint}>{t("localModels.studio.presetsHint")}</p>
                <Button type="button" size="sm" onClick={() => setEditing("new")}>
                    {t("localModels.studio.newPreset")}
                </Button>
            </div>
            {screen.presets.length === 0 ? (
                <EmptyState title={t("localModels.studio.noPresets")} description={t("localModels.studio.noPresetsHint")} />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                    {screen.presets.map((preset) => (
                        <li key={preset.id} className="flex min-w-0 flex-wrap items-center gap-2 p-3">
                            <span className={cn(settingType.body, "min-w-0 truncate font-medium text-foreground")}>{preset.name}</span>
                            <span className={cn(settingType.small, "text-muted-foreground")}>{t("localModels.studio.usedBy", { count: preset.models.length })}</span>
                            {preset.inference.jsonSchema ? <Badge variant="primary">{t("localModels.studio.structured")}</Badge> : null}
                            <span className="ms-auto" />
                            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(preset)}>
                                {t("localModels.studio.edit")}
                            </Button>
                            <Button type="button" size="sm" variant="ghost" aria-label={t("localModels.studio.deletePreset")} title={t("localModels.studio.deletePreset")} onClick={() => setDeleting(preset)}>
                                <Trash2 className="size-3.5" aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {editing ? <PresetDialog t={t} preset={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={onChanged} /> : null}
            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting?.name ?? ""}
                requireTyping={false}
                kind={t("localModels.studio.presetKind")}
                onConfirm={async () => {
                    if (!deleting) return;
                    const result = await postJson("/api/polar/local-models/presets", { kind: "delete", id: deleting.id }).catch(() => ({ ok: false, data: {} as Record<string, unknown> }));
                    if (!result.ok) toast.show({ title: refusalText(t, result.data.error) });
                    setDeleting(null);
                    onChanged();
                }}
            />
        </div>
    );
}

/** A schema typed as text, read as the preset carries it: empty is none. Pure. */
export function readSchemaText(text: string): { ok: true; value: Record<string, unknown> | undefined } | { ok: false } {
    if (!text.trim()) return { ok: true, value: undefined };
    try {
        const parsed = JSON.parse(text) as unknown;
        const checked = inferenceParamsSchema.shape.jsonSchema.safeParse(parsed);
        return checked.success && checked.data ? { ok: true, value: checked.data } : { ok: false };
    } catch {
        return { ok: false };
    }
}

function PresetDialog({ t, preset, onClose, onSaved }: { t: Say; preset: PresetView | null; onClose: () => void; onSaved: () => void }) {
    const toast = useToast();
    const [name, setName] = useState(preset?.name ?? "");
    const [inference, setInference] = useState<InferenceParams>(() => {
        const { jsonSchema: _schema, ...rest } = preset?.inference ?? {};
        return rest;
    });
    const [schemaText, setSchemaText] = useState(preset?.inference.jsonSchema ? JSON.stringify(preset.inference.jsonSchema, null, 2) : "");
    const [system, setSystem] = useState(preset?.systemPrompt ?? "");
    const [saving, setSaving] = useState(false);
    const schema = useMemo(() => readSchemaText(schemaText), [schemaText]);
    const save = async () => {
        if (!schema.ok || !name.trim()) return;
        setSaving(true);
        const body = { name: name.trim(), inference: { ...inference, ...(schema.value ? { jsonSchema: schema.value } : {}) }, systemPrompt: system };
        const result = await postJson("/api/polar/local-models/presets", preset ? { kind: "update", id: preset.id, preset: body } : { kind: "create", preset: body }).catch(() => ({
            ok: false,
            data: {} as Record<string, unknown>
        }));
        setSaving(false);
        if (!result.ok) {
            toast.show({ title: refusalText(t, result.data.error) });
            return;
        }
        onSaved();
        onClose();
    };
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{preset ? t("localModels.studio.editPreset") : t("localModels.studio.newPreset")}</DialogTitle>
                    <DialogDescription>{t("localModels.studio.presetDialogHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex max-h-[60dvh] min-w-0 flex-col gap-4 overflow-y-auto overscroll-contain pe-1">
                    <div className="flex flex-col gap-1">
                        <label className={settingType.small} htmlFor="preset-name">
                            {t("localModels.studio.presetName")}
                        </label>
                        <Input id="preset-name" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
                    </div>
                    <InferenceFields
                        value={inference}
                        onChange={setInference}
                        perRequest
                        schemaText={schemaText}
                        onSchemaText={setSchemaText}
                        schemaError={schema.ok ? null : t("localModels.studio.inference.jsonSchemaInvalid")}
                    />
                    <div className="flex flex-col gap-1">
                        <label className={settingType.small} htmlFor="preset-system">
                            {t("localModels.studio.systemPrompt")}
                        </label>
                        <Textarea id="preset-system" rows={4} maxLength={8000} value={system} onChange={(event) => setSystem(event.target.value)} />
                    </div>
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t("localModels.studio.cancel")}
                    </Button>
                    <Button type="button" disabled={saving || !schema.ok || !name.trim()} onClick={() => void save()}>
                        {t("localModels.studio.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** One quantization's CanIRun.ai grade, from the repository's answer. */
function graded(grades: RepoAnswer["grades"], quant: string): QuantVerdict | null {
    return grades?.find((entry) => entry.name === quant) ?? null;
}

/** The desktop app's computer, when the page is open inside it: its runner id once paired. */
function useDesktopComputer(): { bridge: DesktopComputer; runnerId: string | null } | null {
    const [state, setState] = useState<{ bridge: DesktopComputer; runnerId: string | null } | null>(null);
    useEffect(() => {
        const bridge = desktopBridge()?.computer ?? null;
        if (!bridge) return;
        const take = (next: { paired: boolean; runnerId?: string } | null) => setState({ bridge, runnerId: next?.paired ? (next.runnerId ?? null) : null });
        void bridge.state().then(take).catch(() => take(null));
        return bridge.onState(take);
    }, []);
    return state;
}

/**
 * Inside the desktop app, on a computer not paired yet (or paired to another
 * Polaris): pair it in one press, the way Account > Computers does, and pick it.
 */
function UseThisComputer({ t, bridge, onPaired }: { t: Say; bridge: DesktopComputer; onPaired: (runnerId: string | null) => void }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const pair = () => {
        setBusy(true);
        setError(null);
        void openPairingAction()
            .then(async (code) => {
                if ("error" in code) return setError(code.error);
                const answer = await bridge.pair(code.code);
                if (!answer.ok) return setError(refusalText(t, "offline"));
                const state = await bridge.state().catch(() => null);
                onPaired(state?.runnerId ?? null);
            })
            .catch(() => setError(refusalText(t, "offline")))
            .finally(() => setBusy(false));
    };
    return (
        <Card>
            <CardBody className="flex min-w-0 flex-wrap items-center gap-3">
                <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1">
                    <span className="font-medium">{t("localModels.studio.thisComputer")}</span>
                    <span className={settingType.hint}>{busy ? t("localModels.studio.pairingThisComputer") : t("localModels.studio.useThisComputerHint")}</span>
                    {error ? (
                        <span role="alert" className={settingType.error}>
                            {error}
                        </span>
                    ) : null}
                </div>
                <Button type="button" disabled={busy} onClick={pair}>
                    {t("localModels.studio.useThisComputer")}
                </Button>
            </CardBody>
        </Card>
    );
}
