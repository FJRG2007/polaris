"use client";

/**
 * The models on one computer as they run: what is loaded and in how much
 * memory, load and unload, each model's load settings and engine, what it
 * measured, and how the computer takes new llama.cpp builds. A desktop without
 * `local-engine` is told to update, which it does by itself.
 */

import * as core from "@polaris/core";
import * as actions from "./computer-actions";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { LocalInstallView } from "@/lib/computers/computer-service";
import { Cpu, Gauge, Play, Power, Settings2, Square } from "lucide-react";
import type { ComputerChannelView } from "@/lib/polar/local-models/computer-offer";
import {
    Badge,
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    settingType
} from "@polaris/ui";

/** How long a press waits for the computer's answer before it is let go. */
const PENDING_MS = 30_000;
const KEEP_ALIVE = [5, 30, 120, 0] as const;
const POLICIES = ["auto", "ask", "pin"] as const;
const CONTEXT = { min: 512, max: 1_048_576 };
const LAYERS_MAX = 999;

export function ComputerEngine({
    id,
    install,
    onAction,
    onChanged
}: {
    id: string;
    install: LocalInstallView;
    onAction: (action: core.LocalInstallAction) => Promise<{ error?: string }>;
    onChanged: () => void;
}) {
    const t = useTranslations("polar");
    const engine = install.engine ?? null;
    const [pending, setPending] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState<string | null>(null);

    const signature = JSON.stringify([engine?.loaded, engine?.loading, engine?.stopped]);
    useEffect(() => setPending(null), [signature]);
    useEffect(() => {
        if (!pending) return;
        const timer = setTimeout(() => setPending(null), PENDING_MS);
        return () => clearTimeout(timer);
    }, [pending]);

    if (!engine)
        return <p className={settingType.hint}>{t("computers.engine.update")}</p>;
    if (install.installed.length === 0) return null;

    const send = async (key: string, action: core.LocalInstallAction) => {
        setError(null);
        setPending(key);
        const result = await onAction(action).catch(() => ({
            error: t("computers.local.offline")
        }));
        if (result.error) {
            setPending(null);
            setError(result.error);
            return;
        }
        onChanged();
    };
    const settingsOf = (tag: string): core.ComputerLoadSettings => {
        const found = engine.settings.find((entry) => entry.tag === tag);
        if (!found) return { engine: "auto" };
        const { tag: _tag, ...settings } = found;
        return settings;
    };

    return (
        <section className="flex min-w-0 flex-col gap-2" aria-label={t("computers.engine.title")}>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <h3 className="font-medium">{t("computers.engine.title")}</h3>
                {engine.loaded.length > 0 ? (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={pending !== null}
                        onClick={() => void send("stop", { kind: "stop-engine" })}
                    >
                        <Power className="size-4" aria-hidden />
                        {t("computers.engine.stop")}
                    </Button>
                ) : null}
            </div>
            {engine.stopped ? <p className={settingType.hint}>{t("computers.engine.stopped")}</p> : null}
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                {install.installed.map((tag) => {
                    const loaded = engine.loaded.find((entry) => entry.tag === tag);
                    const loading = engine.loading?.tag === tag ? engine.loading.step : null;
                    const busy = pending === tag || loading === "download" || loading === "load";
                    const speeds = engine.speeds.filter((entry) => entry.tag === tag);
                    return (
                        <li key={tag} className="flex min-w-0 flex-col gap-1.5 p-3">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <span
                                    className="min-w-0 flex-[1_1_12rem] truncate text-sm font-medium"
                                    title={tag}
                                >
                                    {tag}
                                </span>
                                {loaded ? (
                                    <Badge variant="success">
                                        {t(`computers.engine.names.${loaded.engine}`)}
                                    </Badge>
                                ) : null}
                                {loaded ? (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={() => void send(tag, { kind: "unload", tag })}
                                    >
                                        <Square className="size-3.5" aria-hidden />
                                        {t("computers.engine.unload")}
                                    </Button>
                                ) : (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={() =>
                                            void send(tag, {
                                                kind: "load",
                                                tag,
                                                settings: settingsOf(tag)
                                            })
                                        }
                                    >
                                        <Play className="size-3.5" aria-hidden />
                                        {t("computers.engine.load")}
                                    </Button>
                                )}
                                <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={t("computers.engine.settingsFor", { model: tag })}
                                    title={t("computers.engine.settingsFor", { model: tag })}
                                    onClick={() => setEditing(tag)}
                                >
                                    <Settings2 className="size-4" aria-hidden />
                                </Button>
                            </div>
                            <div className={cn(settingType.hint, "flex min-w-0 flex-wrap gap-x-3 gap-y-0.5")}>
                                {busy ? (
                                    <span role="status">
                                        {t(`computers.engine.steps.${loading === "download" ? "download" : "load"}`)}
                                    </span>
                                ) : null}
                                {loading === "failed" ? (
                                    <span className={settingType.error}>{t("computers.engine.failed")}</span>
                                ) : null}
                                {loaded?.memoryBytes ? (
                                    <span>
                                        {t("computers.engine.inMemory", {
                                            size: core.formatBytes(loaded.memoryBytes)
                                        })}
                                    </span>
                                ) : null}
                                {loaded?.contextLength ? (
                                    <span>{t("computers.engine.context", { tokens: loaded.contextLength })}</span>
                                ) : null}
                                {loaded ? <span>{t(`computers.engine.why.${loaded.reason}`)}</span> : null}
                                {speeds.map((speed) => (
                                    <span key={speed.engine} className="inline-flex items-center gap-1">
                                        <Gauge className="size-3.5 shrink-0" aria-hidden />
                                        {t("computers.engine.speed", {
                                            engine: t(`computers.engine.names.${speed.engine}`),
                                            speed: speed.tokensPerSecond
                                        })}
                                    </span>
                                ))}
                            </div>
                        </li>
                    );
                })}
            </ul>
            <Updates id={id} build={engine.llama.build ?? null} bad={engine.llama.bad.length} />
            {editing ? (
                <SettingsDialog
                    tag={editing}
                    value={settingsOf(editing)}
                    onClose={() => setEditing(null)}
                    onSave={(settings) => {
                        setEditing(null);
                        void send(editing, { kind: "load", tag: editing, settings });
                    }}
                />
            ) : null}
        </section>
    );
}

/** How this computer takes new llama.cpp builds: automatically, after asking, or never. */
function Updates({ id, build, bad }: { id: string; build: string | null; bad: number }) {
    const t = useTranslations("polar");
    const [view, setView] = useState<ComputerChannelView | null>(null);
    const [error, setError] = useState<string | null>(null);

    const read = useCallback(() => {
        void actions
            .computerChannelAction(id)
            .then(setView)
            .catch(() => undefined);
    }, [id]);
    useEffect(read, [read, build, bad]);
    if (!view) return null;

    const change = async (run: () => Promise<{ error?: string }>) => {
        setError(null);
        const result = await run().catch(() => ({ error: t("computers.local.offline") }));
        if (result.error) setError(result.error);
        read();
    };

    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Cpu className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className={cn(settingType.body, "min-w-0 flex-[1_1_12rem]")}>
                    {view.build
                        ? t("computers.engine.build", { build: view.build })
                        : t("computers.engine.noBuild")}
                </span>
                {view.offered ? (
                    <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        onClick={() => void change(() => actions.takeComputerUpdateAction(id))}
                    >
                        {t("computers.engine.takeUpdate", { build: view.offered })}
                    </Button>
                ) : null}
                <Select
                    aria-label={t("computers.engine.updates")}
                    className="w-full sm:w-48"
                    value={view.policy}
                    onValueChange={(value) =>
                        void change(() => actions.setComputerPolicyAction(id, value))
                    }
                    options={POLICIES.map((policy) => ({
                        value: policy,
                        label: t(`computers.engine.policy.${policy}`)
                    }))}
                />
            </div>
            {bad > 0 ? <p className={settingType.hint}>{t("computers.engine.undone")}</p> : null}
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
        </div>
    );
}

/** A whole number in range, undefined when left empty, null when it is neither. Pure. */
export function readCount(text: string, min: number, max: number): number | undefined | null {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    const value = Number(trimmed);
    return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function SettingsDialog({
    tag,
    value,
    onClose,
    onSave
}: {
    tag: string;
    value: core.ComputerLoadSettings;
    onClose: () => void;
    onSave: (settings: core.ComputerLoadSettings) => void;
}) {
    const t = useTranslations("polar");
    const [choice, setChoice] = useState<string>(value.engine);
    const [context, setContext] = useState(value.contextLength?.toString() ?? "");
    const [layers, setLayers] = useState(value.gpuLayers?.toString() ?? "");
    const [keep, setKeep] = useState(String(value.keepAliveMinutes ?? KEEP_ALIVE[0]));
    const contextLength = readCount(context, CONTEXT.min, CONTEXT.max);
    const gpuLayers = readCount(layers, 0, LAYERS_MAX);
    const valid = contextLength !== null && gpuLayers !== null;
    // A time set elsewhere stays one of the choices.
    const keeps = [...new Set<number>([...KEEP_ALIVE, Number(keep)])];

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("computers.engine.settings")}</DialogTitle>
                    <DialogDescription className="truncate" title={tag}>
                        {tag}
                    </DialogDescription>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!valid) return;
                        onSave({
                            engine: choice as core.EngineChoice,
                            keepAliveMinutes: Number(keep),
                            ...(contextLength !== undefined ? { contextLength } : {}),
                            ...(gpuLayers !== undefined ? { gpuLayers } : {})
                        });
                    }}
                >
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                        <span>{t("computers.engine.engine")}</span>
                        <Select
                            aria-label={t("computers.engine.engine")}
                            value={choice}
                            onValueChange={setChoice}
                            options={core.ENGINE_CHOICES.map((entry) => ({
                                value: entry,
                                label: t(`computers.engine.names.${entry}`)
                            }))}
                        />
                    </label>
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                        <span>{t("computers.engine.contextLength")}</span>
                        <Input
                            inputMode="numeric"
                            value={context}
                            placeholder={t("computers.engine.automatic")}
                            aria-invalid={contextLength === null || undefined}
                            onChange={(event) => setContext(event.target.value)}
                        />
                        {contextLength === null ? (
                            <span className={settingType.error}>
                                {t("computers.engine.range", CONTEXT)}
                            </span>
                        ) : null}
                    </label>
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                        <span>{t("computers.engine.gpuLayers")}</span>
                        <Input
                            inputMode="numeric"
                            value={layers}
                            placeholder={t("computers.engine.automatic")}
                            aria-invalid={gpuLayers === null || undefined}
                            onChange={(event) => setLayers(event.target.value)}
                        />
                        {gpuLayers === null ? (
                            <span className={settingType.error}>
                                {t("computers.engine.range", { min: 0, max: LAYERS_MAX })}
                            </span>
                        ) : null}
                    </label>
                    <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1")}>
                        <span>{t("computers.engine.keepAlive")}</span>
                        <Select
                            aria-label={t("computers.engine.keepAlive")}
                            value={keep}
                            onValueChange={setKeep}
                            options={keeps.map((minutes) => ({
                                value: String(minutes),
                                label:
                                    minutes === 0
                                        ? t("computers.engine.forever")
                                        : t("computers.engine.minutes", { count: minutes })
                            }))}
                        />
                    </label>
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose}>
                            {t("computers.engine.cancel")}
                        </Button>
                        <Button type="submit" variant="primary" disabled={!valid}>
                            {t("computers.engine.saveAndLoad")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
