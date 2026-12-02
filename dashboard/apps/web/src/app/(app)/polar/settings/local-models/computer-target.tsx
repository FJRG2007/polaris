"use client";

/**
 * The local models screen for one of the reader's own computers (a PC paired
 * through the Polaris desktop app): its installed models and the model
 * servers its app found there, what runs well on it and installing it, its
 * downloads, and its model runtime. Every step goes to the computer's app,
 * which answers through what it reports, read again by the screen.
 */

import { useState } from "react";
import * as core from "@polaris/core";
import { CanIRun } from "./can-i-run";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Cpu, Laptop, Pause, Play, Trash2, X } from "lucide-react";
import { jobPercent } from "@/lib/polar/local-models/install-rows";
import type { ScreenComputer } from "@/lib/polar/local-models/screen";
import { modelCatalogueAction } from "@/app/(app)/account/computers/actions";
import { LocalModelsInstall } from "@/app/(app)/account/computers/local-models-install";
import { Button, Card, CardBody, ConfirmDeleteDialog, EmptyState, ProgressBar, Select, cn, settingType } from "@polaris/ui";

type Say = ReturnType<typeof useTranslations<"polar">>;
export type ComputerTab = "models" | "discover" | "downloads" | "server";
type Step = (step: core.LocalInstallAction, done?: string) => Promise<boolean>;
type LoadFailure = "memory" | "not-found" | "port" | "install";
const LOAD_FAILURES: readonly LoadFailure[] = ["memory", "not-found", "port", "install"];

export function ComputerTarget({ t, computer, serverId, tab, step, onChanged }: { t: Say; computer: ScreenComputer; serverId: string; tab: ComputerTab; step: Step; onChanged: () => void }) {
    if (!computer.online) {
        return <EmptyState icon={<Laptop className="size-5" />} title={t("localModels.studio.computer.offlineTitle", { name: computer.name })} description={t("localModels.studio.computer.offlineHint")} />;
    }
    const install = computer.local.install;
    if (!install) return <p className={settingType.hint}>{t("localModels.studio.computer.outdated")}</p>;
    if (tab === "models") return <ComputerModels t={t} computer={computer} step={step} />;
    if (tab === "discover") {
        return (
            <div className="flex min-w-0 flex-col gap-6">
                <CanIRun t={t} serverId={serverId} onInstall={(tag, sizeBytes) => step({ kind: "pull", tag, sizeBytes })} />
                <LocalModelsInstall
                    id={computer.id}
                    place="computer"
                    install={install}
                    onAction={async (action) => ((await step(action)) ? {} : { error: t("localModels.studio.errors.offline") })}
                    loadCatalogue={modelCatalogueAction}
                    onChanged={onChanged}
                />
            </div>
        );
    }
    if (tab === "downloads") return <ComputerJobs t={t} jobs={install.tasks} step={step} />;
    return <ComputerRuntime t={t} computer={computer} step={step} />;
}

function ComputerModels({ t, computer, step }: { t: Say; computer: ScreenComputer; step: Step }) {
    const [removing, setRemoving] = useState<string | null>(null);
    const install = computer.local.install;
    const installed = install?.installed ?? [];
    const others = computer.local.servers.filter((server) => !(server.server === "ollama" && server.host === "loopback"));
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <section className="flex min-w-0 flex-col gap-2">
                <h3 className={cn(settingType.body, "font-medium")}>{t("localModels.studio.computer.installed")}</h3>
                {installed.length === 0 ? (
                    <p className={settingType.hint}>{t("localModels.studio.computer.noneInstalled")}</p>
                ) : (
                    <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                        {installed.map((tag) => (
                            <li key={tag} className="flex min-w-0 flex-col gap-1 px-3 py-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <span className="min-w-0 flex-1 truncate font-medium" title={tag}>
                                        {tag}
                                    </span>
                                    {install?.runtimeFeature ? <ModelControls t={t} tag={tag} install={install} step={step} /> : null}
                                    <Button type="button" size="sm" variant="ghost" aria-label={t("localModels.studio.computer.remove")} title={t("localModels.studio.computer.remove")} onClick={() => setRemoving(tag)}>
                                        <Trash2 className="size-4" aria-hidden />
                                    </Button>
                                </div>
                                {install?.runtimeFeature ? <LoadState t={t} tag={tag} install={install} /> : null}
                            </li>
                        ))}
                    </ul>
                )}
                {install && !install.runtimeFeature && installed.length > 0 ? <p className={settingType.hint}>{t("localModels.studio.computer.runtimeUpdate")}</p> : null}
            </section>
            {others.length ? (
                <section className="flex min-w-0 flex-col gap-2">
                    <h3 className={cn(settingType.body, "font-medium")}>{t("localModels.studio.computer.found")}</h3>
                    <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
                        {others.map((server) => (
                            <li key={`${server.server}-${server.host}`} className="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
                                <span className="font-medium">{t(`localModels.studio.canirun.runtime.names.${server.server as "ollama" | "lmstudio" | "vllm" | "llamacpp"}`)}</span>
                                <span className={cn(settingType.small, "min-w-0 truncate text-muted-foreground")} title={server.host}>{server.host}</span>
                                <span className={cn(settingType.small, "ms-auto text-muted-foreground")}>{t("localModels.studio.computer.foundModels", { count: server.models })}</span>
                            </li>
                        ))}
                    </ul>
                </section>
            ) : null}
            <p className={settingType.hint}>{t("localModels.studio.computer.lanHint")}</p>
            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => !open && setRemoving(null)}
                name={removing ?? ""}
                requireTyping={false}
                kind={t("localModels.studio.modelKind")}
                description={t("localModels.studio.removeHint")}
                onConfirm={() => {
                    if (removing) void step({ kind: "remove", tag: removing }, t("localModels.studio.removed"));
                    setRemoving(null);
                }}
            />
        </div>
    );
}

type Install = NonNullable<ScreenComputer["local"]["install"]>;

/** Which runtime runs a model and whether it is in memory, for an app with
 *  `local-runtime`. The choice is kept by the computer's app. */
function ModelControls({ t, tag, install, step }: { t: Say; tag: string; install: Install; step: Step }) {
    const settings = install.settings.find((entry) => entry.tag === tag)?.settings ?? {};
    const engine: core.LocalEngine = settings.engine ?? "ollama";
    const loaded = install.loaded.some((entry) => entry.tag === tag);
    const loading = install.tasks.some((task) => task.kind === "load" && task.tag === tag && task.step === "load");
    return (
        <>
            <Select
                aria-label={t("localModels.studio.computer.runsOn")}
                className="w-36"
                value={engine}
                onValueChange={(value) => {
                    const next = value === "llamacpp" ? "llamacpp" : "ollama";
                    if (next !== engine) void step({ kind: "settings", tag, settings: { ...settings, engine: next } }, t("localModels.studio.computer.sent"));
                }}
                options={core.LOCAL_ENGINES.map((value) => ({ value, label: t(`localModels.studio.canirun.runtime.names.${value}`) }))}
            />
            <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void step(loaded ? { kind: "unload", tag } : { kind: "load", tag }, t("localModels.studio.computer.sent"))}>
                {loaded ? t("localModels.studio.computer.unload") : t("localModels.studio.computer.load")}
            </Button>
        </>
    );
}

function LoadState({ t, tag, install }: { t: Say; tag: string; install: Install }) {
    const held = install.loaded.find((entry) => entry.tag === tag);
    const task = install.tasks.find((entry) => entry.kind === "load" && entry.tag === tag);
    if (task?.step === "load") return <ProgressBar value={null} />;
    if (task?.step === "failed") {
        const code = LOAD_FAILURES.find((entry) => entry === task.code) ?? "install";
        return <p className={settingType.error}>{t(`localModels.studio.computer.loadFailed.${code}`)}</p>;
    }
    if (!held) return null;
    return <span className={cn(settingType.small, "text-muted-foreground")}>{t("localModels.studio.computer.loaded", { engine: t(`localModels.studio.canirun.runtime.names.${held.engine}`) })}</span>;
}

function ComputerJobs({ t, jobs, step }: { t: Say; jobs: readonly core.LocalTask[]; step: Step }) {
    const pulls = jobs.filter((job) => job.kind === "pull" && job.tag && job.step !== "done");
    if (pulls.length === 0) return <p className={settingType.hint}>{t("localModels.studio.computer.noJobs")}</p>;
    return (
        <ul className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border" aria-label={t("localModels.studio.computer.jobs")}>
            {pulls.map((job) => {
                const tag = job.tag!;
                const percent = jobPercent(job);
                return (
                    <li key={tag} className="flex min-w-0 flex-col gap-2 px-3 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                            <span className="min-w-0 flex-1 truncate font-medium" title={tag}>
                                {tag}
                            </span>
                            {job.step === "paused" || job.step === "failed" ? (
                                <Button type="button" size="sm" variant="ghost" aria-label={t("localModels.studio.computer.resume")} title={t("localModels.studio.computer.resume")} onClick={() => void step({ kind: "pull", tag, sizeBytes: Math.max(1, job.total ?? 1) })}>
                                    <Play className="size-4" aria-hidden />
                                </Button>
                            ) : (
                                <Button type="button" size="sm" variant="ghost" aria-label={t("localModels.studio.computer.pause")} title={t("localModels.studio.computer.pause")} onClick={() => void step({ kind: "stop", tag, keep: true })}>
                                    <Pause className="size-4" aria-hidden />
                                </Button>
                            )}
                            <Button type="button" size="sm" variant="ghost" aria-label={t("localModels.studio.computer.cancel")} title={t("localModels.studio.computer.cancel")} onClick={() => void step({ kind: "stop", tag, keep: false })}>
                                <X className="size-4" aria-hidden />
                            </Button>
                        </div>
                        {job.step === "failed" ? (
                            <p className={settingType.error}>{t("localModels.studio.errors.unreachable")}</p>
                        ) : (
                            <ProgressBar value={percent} />
                        )}
                        {job.total ? (
                            <span className={cn(settingType.small, "text-muted-foreground")}>
                                {core.formatBytes(job.received ?? 0)} / {core.formatBytes(job.total)}
                            </span>
                        ) : null}
                    </li>
                );
            })}
        </ul>
    );
}

function ComputerRuntime({ t, computer, step }: { t: Say; computer: ScreenComputer; step: Step }) {
    const install = computer.local.install!;
    const runtime = install.runtime;
    const own = !runtime && computer.local.servers.length > 0;
    const job = install.jobs.find((entry) => entry.kind === "runtime") ?? null;
    const llama = install.runtimeFeature ? <LlamaRuntime t={t} install={install} step={step} /> : null;
    const working = job !== null && job.step !== "done" && job.step !== "failed" && job.step !== "paused";
    const text = runtime
        ? runtime.running
            ? t("localModels.studio.computer.runtimeRunning", { version: runtime.version })
            : t("localModels.studio.computer.runtimeStopped", { version: runtime.version })
        : own
          ? t("localModels.studio.computer.runtimeOwn")
          : t("localModels.studio.computer.runtimeNone");
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <Card>
                <CardBody className="flex min-w-0 flex-col gap-3">
                    <div className="flex min-w-0 items-center gap-2">
                        <Cpu className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <h3 className={cn(settingType.body, "font-medium")}>{t("localModels.studio.computer.runtimeTitle")}</h3>
                    </div>
                    <p className={settingType.body}>{text}</p>
                    {working && job ? <ProgressBar value={jobPercent(job)} /> : null}
                    <div className="flex flex-wrap gap-2">
                        {!runtime?.running && !own ? (
                            <Button type="button" size="sm" disabled={working} onClick={() => void step({ kind: "runtime" }, t("localModels.studio.computer.sent"))}>
                                {runtime ? t("localModels.studio.computer.start") : t("localModels.studio.computer.install")}
                            </Button>
                        ) : null}
                        {runtime ? (
                            <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => void step({ kind: "uninstall", models: false }, t("localModels.studio.computer.sent"))}>
                                {t("localModels.studio.computer.removeRuntime")}
                            </Button>
                        ) : null}
                    </div>
                </CardBody>
            </Card>
            {llama}
        </div>
    );
}

/** llama.cpp's own server, installed and removed here; it starts when a model
 *  set to run on it is loaded. */
function LlamaRuntime({ t, install, step }: { t: Say; install: Install; step: Step }) {
    const runtime = install.runtimes.find((entry) => entry.engine === "llamacpp") ?? null;
    const job = install.tasks.find((entry) => entry.kind === "runtime" && entry.engine === "llamacpp") ?? null;
    const working = job !== null && job.step !== "done" && job.step !== "failed" && job.step !== "paused";
    const model = install.loaded.find((entry) => entry.engine === "llamacpp")?.tag ?? null;
    const text = runtime
        ? runtime.running && model
            ? t("localModels.studio.computer.llamaRunning", { version: runtime.version, model })
            : t("localModels.studio.computer.llamaInstalled", { version: runtime.version })
        : t("localModels.studio.computer.llamaNone");
    return (
        <Card>
            <CardBody className="flex min-w-0 flex-col gap-3">
                <div className="flex min-w-0 items-center gap-2">
                    <Cpu className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    <h3 className={cn(settingType.body, "font-medium")}>{t("localModels.studio.computer.llamaTitle")}</h3>
                </div>
                <p className={cn(settingType.body, "min-w-0 break-words")}>{text}</p>
                {working && job ? <ProgressBar value={jobPercent(job)} /> : null}
                <div className="flex flex-wrap gap-2">
                    {runtime ? (
                        <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => void step({ kind: "uninstall", models: false, engine: "llamacpp" }, t("localModels.studio.computer.sent"))}>
                            {t("localModels.studio.computer.removeRuntime")}
                        </Button>
                    ) : (
                        <Button type="button" size="sm" disabled={working} onClick={() => void step({ kind: "runtime", engine: "llamacpp" }, t("localModels.studio.computer.sent"))}>
                            {t("localModels.studio.computer.install")}
                        </Button>
                    )}
                </div>
            </CardBody>
        </Card>
    );
}
