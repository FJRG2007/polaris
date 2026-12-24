"use client";

/**
 * Installing models on one computer, or one of the deployment's servers,
 * from here: what it has (memory, GPU, disk), the Ollama runtime Polaris
 * keeps there (on a server, the model server container), and every catalog model
 * with the size that suits it, whether it runs well, and Install / Pause /
 * Resume / Cancel / Remove. The runner does the work and answers through its
 * capabilities, which the list around this reads again (faster while
 * something is under way), so a press shows "starting" until that answer
 * arrives and goes back if the press was refused.
 *
 * `show` splits the one list in two for the screens that split the work:
 * Local models manages what a machine already has (`installed`), and the Model
 * marketplace is where the rest is found and installed (`available`). Every
 * row is in exactly one of the two, so nothing either screen did is lost.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { LocalInstallView } from "@/lib/computers/computer-service";
import { Badge, Button, cn, ProgressBar, settingType } from "@polaris/ui";
import {
    Cpu,
    Download,
    HardDrive,
    MemoryStick,
    Pause,
    Play,
    RotateCcw,
    Trash2,
    X
} from "lucide-react";
import {
    installRows,
    runtimeJob,
    shownByDefault,
    jobPercent,
    type InstallRow
} from "@/lib/polar/local-models/install-rows";

type Say = ReturnType<typeof useTranslations>;

/** Where the models go: a person's computer (its runner does the work) or one
 *  of the deployment's servers (the dashboard runs Ollama there). */
export type InstallPlace = "computer" | "server";

/** The texts that name the machine, which a server words as a server. */
const PLACE_WORDED = new Set([
    "measuring",
    "tooLarge",
    "runtime.none",
    "runtime.remove",
    "runtime.removeHint",
    "failures.offline",
    "failures.disk",
    "failures.unsupported",
    "failures.blocked",
    "failures.install"
]);

/** `t` for the install texts, with the ones that name the machine worded for `place`. */
function placeWords(t: Say, place: InstallPlace): Say {
    if (place === "computer") return t;
    return ((key: string, values?: Record<string, unknown>) => {
        const rest = key.startsWith("computers.install.")
            ? key.slice("computers.install.".length)
            : null;
        const worded =
            rest !== null && PLACE_WORDED.has(rest) ? `computers.install.server.${rest}` : key;
        return (t as unknown as (key: string, values?: Record<string, unknown>) => string)(
            worded,
            values
        );
    }) as unknown as Say;
}

/** Which rows a screen lists: all of them, what the machine has or is getting, only what is
 *  getting (pulling, paused or failed), or what it could get. */
export type InstallShow = "all" | "installed" | "pending" | "available";

/** Whether a row belongs to `show`. Pure. */
export function inShow(row: Pick<InstallRow, "state">, show: InstallShow): boolean {
    if (show === "all") return true;
    if (show === "available") return row.state.kind === "available";
    if (show === "pending") return row.state.kind !== "available" && row.state.kind !== "installed";
    return row.state.kind !== "available";
}

/** A press the runner has not answered yet, by tag (`runtime` for the runtime). */
type Pending = Record<string, "pull" | "stop" | "remove" | "runtime" | "uninstall">;

/** How long a press waits for the runner's answer before it is shown as not sent. */
const PENDING_MS = 30_000;

export function LocalModelsInstall({
    id,
    place,
    install,
    onAction,
    loadCatalogue,
    onChanged,
    show = "all",
    empty
}: {
    /** The computer's or the server's id, for the heading's own id. */
    id: string;
    place: InstallPlace;
    install: LocalInstallView;
    /** Send one step; an `error` is shown as it is. */
    onAction: (action: core.LocalInstallAction) => Promise<{ error?: string }>;
    /** The newest model catalog; the bundled one is shown until it answers. */
    loadCatalogue: () => Promise<core.ModelCatalogue>;
    /** Read the machine again now; the caller polls faster while `busy` holds. */
    onChanged: () => void;
    /** Which rows to list (`InstallShow`); every row by default. */
    show?: InstallShow;
    /** Drawn in place of the list when `show` leaves no row: where to find more. */
    empty?: ReactNode;
}) {
    const t = placeWords(useTranslations("polar"), place);
    const [catalogue, setCatalogue] = useState<core.ModelCatalogue>(core.BUNDLED_MODEL_CATALOGUE);
    const [pending, setPending] = useState<Pending>({});
    const [error, setError] = useState<string | null>(null);
    const [showAll, setShowAll] = useState(false);
    const [removing, setRemoving] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        void loadCatalogue()
            .then((fetched) => live && setCatalogue(fetched))
            .catch(() => undefined);
        return () => {
            live = false;
        };
        // The loader is the caller's server action, the same on every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // A press is answered once the runner's jobs or list move; drop it then, or after PENDING_MS.
    const signature = JSON.stringify([install.jobs, install.installed, install.runtime]);
    useEffect(() => setPending({}), [signature]);
    useEffect(() => {
        if (Object.keys(pending).length === 0) return;
        const timer = setTimeout(() => setPending({}), PENDING_MS);
        return () => clearTimeout(timer);
    }, [pending]);

    const rows = useMemo(
        () => installRows(catalogue, install).filter((row) => inShow(row, show)),
        [catalogue, install, show]
    );
    const visible = showAll ? rows : rows.filter(shownByDefault);
    const hidden = rows.length - rows.filter(shownByDefault).length;

    const send = async (key: string, mark: Pending[string], action: core.LocalInstallAction) => {
        setError(null);
        setPending((current) => ({ ...current, [key]: mark }));
        const result = await onAction(action).catch(() => ({
            error: t("computers.local.offline")
        }));
        if (result.error) {
            setPending((current) => {
                const { [key]: _dropped, ...rest } = current;
                return rest;
            });
            setError(result.error);
            return;
        }
        onChanged();
    };

    return (
        <section className="flex min-w-0 flex-col gap-3" aria-labelledby={`install-${id}`}>
            <div className="flex min-w-0 flex-col gap-1">
                <h3 id={`install-${id}`} className="font-medium">
                    {t("computers.install.title")}
                </h3>
                <HardwareLine t={t} hardware={install.hardware} />
            </div>
            <RuntimeLine
                t={t}
                place={place}
                install={install}
                pending={pending.runtime}
                confirming={removing === "runtime"}
                onInstall={() => void send("runtime", "runtime", { kind: "runtime" })}
                onRemove={() => setRemoving("runtime")}
                onCancelRemove={() => setRemoving(null)}
                onConfirmRemove={() => {
                    setRemoving(null);
                    void send("runtime", "uninstall", { kind: "uninstall", models: true });
                }}
            />
            {error ? (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            ) : null}
            {visible.length === 0 && empty ? empty : null}
            <ul
                className={cn(
                    "flex min-w-0 flex-col divide-y divide-border rounded-md border border-border",
                    visible.length === 0 && "hidden"
                )}
            >
                {visible.map((row) => (
                    <ModelRow
                        key={row.model.id}
                        t={t}
                        row={row}
                        pending={pending[row.variant.tag]}
                        confirming={removing === row.variant.tag}
                        onPull={() =>
                            void send(row.variant.tag, "pull", {
                                kind: "pull",
                                tag: row.variant.tag,
                                sizeBytes: row.variant.sizeBytes
                            })
                        }
                        onStop={(keep) =>
                            void send(row.variant.tag, "stop", {
                                kind: "stop",
                                tag: row.variant.tag,
                                keep
                            })
                        }
                        onRemove={() => setRemoving(row.variant.tag)}
                        onCancelRemove={() => setRemoving(null)}
                        onConfirmRemove={() => {
                            setRemoving(null);
                            void send(row.variant.tag, "remove", {
                                kind: "remove",
                                tag: row.variant.tag
                            });
                        }}
                    />
                ))}
            </ul>
            {hidden > 0 ? (
                <div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setShowAll(!showAll)}
                    >
                        {showAll
                            ? t("computers.install.showFitting")
                            : t("computers.install.showAll", { count: rows.length })}
                    </Button>
                </div>
            ) : null}
        </section>
    );
}

function HardwareLine({ t, hardware }: { t: Say; hardware: core.LocalHardware | null }) {
    if (!hardware) return <p className={settingType.hint}>{t("computers.install.measuring")}</p>;
    const gpus = hardware.gpus.filter((gpu) => gpu.vendor !== "other" && gpu.vendor !== "intel");
    return (
        <div className={cn(settingType.hint, "flex min-w-0 flex-wrap gap-x-3 gap-y-0.5")}>
            <span className="inline-flex min-w-0 items-center gap-1">
                <MemoryStick className="size-3.5 shrink-0" aria-hidden />
                {t("computers.install.memory", { size: core.formatBytes(hardware.ramBytes) })}
            </span>
            {gpus.length > 0 ? (
                gpus.map((gpu, index) => (
                    <span
                        key={index}
                        className="inline-flex min-w-0 items-center gap-1"
                        title={gpu.name}
                    >
                        <Cpu className="size-3.5 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate">
                            {gpu.unified
                                ? gpu.name
                                : t("computers.install.gpu", {
                                      name: gpu.name,
                                      size: core.formatBytes(gpu.vramBytes)
                                  })}
                        </span>
                    </span>
                ))
            ) : (
                <span className="inline-flex items-center gap-1">
                    <Cpu className="size-3.5 shrink-0" aria-hidden />
                    {t("computers.install.noGpu")}
                </span>
            )}
            {hardware.freeDiskBytes !== undefined ? (
                <span className="inline-flex items-center gap-1">
                    <HardDrive className="size-3.5 shrink-0" aria-hidden />
                    {t("computers.install.disk", {
                        size: core.formatBytes(hardware.freeDiskBytes)
                    })}
                </span>
            ) : null}
        </div>
    );
}

function failure(t: Say, code: core.LocalJob["code"]): string {
    return t(`computers.install.failures.${code ?? "install"}`);
}

function RuntimeLine({
    t,
    place,
    install,
    pending,
    confirming,
    onInstall,
    onRemove,
    onCancelRemove,
    onConfirmRemove
}: {
    t: Say;
    place: InstallPlace;
    install: LocalInstallView;
    pending: Pending[string] | undefined;
    confirming: boolean;
    onInstall: () => void;
    onRemove: () => void;
    onCancelRemove: () => void;
    onConfirmRemove: () => void;
}) {
    const job = runtimeJob(install.jobs);
    const running = job && job.step !== "failed";
    let text: string;
    if (pending === "uninstall") text = t("computers.install.runtime.removing");
    else if (running || pending === "runtime")
        text = t(
            `computers.install.steps.${running ? job.step : "download"}` as "computers.install.steps.download"
        );
    else if (install.runtime)
        text = t(
            install.runtime.running
                ? "computers.install.runtime.ready"
                : "computers.install.runtime.stopped",
            { version: install.runtime.version }
        );
    else if (install.installed.length > 0) text = t("computers.install.runtime.own");
    else text = t("computers.install.runtime.none");
    // A server's model server is turned on by hand; a computer's runtime comes with its first model.
    const offerOn = place === "server" && !install.runtime && !job && !pending;
    const percent = running ? jobPercent(job) : null;
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex min-w-0 items-center justify-between gap-2">
                <span className={cn(settingType.body, "min-w-0 truncate")}>
                    {text}
                    {percent !== null ? ` ${percent}%` : ""}
                </span>
                {confirming ? (
                    <span className="flex shrink-0 gap-1">
                        <Button type="button" variant="ghost" size="sm" onClick={onCancelRemove}>
                            {t("computers.install.keep")}
                        </Button>
                        <Button type="button" variant="danger" size="sm" onClick={onConfirmRemove}>
                            {t("computers.install.delete")}
                        </Button>
                    </span>
                ) : install.runtime && !running && !pending ? (
                    <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
                        <Trash2 className="size-4" aria-hidden />
                        {t("computers.install.runtime.remove")}
                    </Button>
                ) : offerOn ? (
                    <Button type="button" variant="primary" size="sm" onClick={onInstall}>
                        <Play className="size-4" aria-hidden />
                        {t("computers.install.server.turnOn")}
                    </Button>
                ) : job?.step === "failed" && !pending ? (
                    <Button type="button" variant="outline" size="sm" onClick={onInstall}>
                        <RotateCcw className="size-4" aria-hidden />
                        {t("computers.install.retry")}
                    </Button>
                ) : null}
            </div>
            {running || pending === "runtime" ? <ProgressBar value={percent} /> : null}
            {confirming ? (
                <p className={settingType.hint}>{t("computers.install.runtime.removeHint")}</p>
            ) : null}
            {job?.step === "failed" && !pending ? (
                <p className={settingType.error}>{failure(t, job.code)}</p>
            ) : null}
        </div>
    );
}

function ModelRow({
    t,
    row,
    pending,
    confirming,
    onPull,
    onStop,
    onRemove,
    onCancelRemove,
    onConfirmRemove
}: {
    t: Say;
    row: InstallRow;
    pending: Pending[string] | undefined;
    confirming: boolean;
    onPull: () => void;
    onStop: (keep: boolean) => void;
    onRemove: () => void;
    onCancelRemove: () => void;
    onConfirmRemove: () => void;
}) {
    const { model, variant, estimate, state } = row;
    const noDisk = estimate !== null && !estimate.disk;
    const tooLarge = estimate?.fit === "no";
    const blocked = state.kind === "available" && (noDisk || tooLarge);
    const detail = [
        model.publisher,
        t("computers.install.params", { count: model.params }),
        variant.quant,
        t("computers.install.download", { size: core.formatBytes(variant.sizeBytes) })
    ].join(" - ");

    let actions: ReactNode;
    if (pending) {
        actions = (
            <span className={cn(settingType.hint, "shrink-0")}>
                {t("computers.install.starting")}
            </span>
        );
    } else if (confirming) {
        actions = (
            <>
                <Button type="button" variant="ghost" size="sm" onClick={onCancelRemove}>
                    {t("computers.install.keep")}
                </Button>
                <Button type="button" variant="danger" size="sm" onClick={onConfirmRemove}>
                    {t("computers.install.delete")}
                </Button>
            </>
        );
    } else if (state.kind === "pulling") {
        actions = (
            <>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("computers.install.pause", { name: model.name })}
                    title={t("computers.install.pause", { name: model.name })}
                    onClick={() => onStop(true)}
                >
                    <Pause className="size-4" aria-hidden />
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("computers.install.cancel", { name: model.name })}
                    title={t("computers.install.cancel", { name: model.name })}
                    onClick={() => onStop(false)}
                >
                    <X className="size-4" aria-hidden />
                </Button>
            </>
        );
    } else if (state.kind === "paused") {
        actions = (
            <>
                <Button type="button" variant="outline" size="sm" onClick={onPull}>
                    <Play className="size-4" aria-hidden />
                    {t("computers.install.resume")}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("computers.install.cancel", { name: model.name })}
                    title={t("computers.install.cancel", { name: model.name })}
                    onClick={() => onStop(false)}
                >
                    <X className="size-4" aria-hidden />
                </Button>
            </>
        );
    } else if (state.kind === "installed") {
        actions = (
            <>
                <Button type="button" variant="outline" size="sm" asChild>
                    <Link href="/polar" prefetch={false}>
                        {t("computers.install.use")}
                    </Link>
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("computers.install.remove", { name: model.name })}
                    title={t("computers.install.remove", { name: model.name })}
                    onClick={onRemove}
                >
                    <Trash2 className="size-4" aria-hidden />
                </Button>
            </>
        );
    } else {
        actions = (
            <Button
                type="button"
                variant={state.kind === "failed" ? "outline" : "primary"}
                size="sm"
                aria-disabled={blocked}
                title={
                    blocked
                        ? t(
                              noDisk
                                  ? "computers.install.failures.disk"
                                  : "computers.install.tooLarge"
                          )
                        : undefined
                }
                onClick={() => !blocked && onPull()}
            >
                {state.kind === "failed" ? (
                    <RotateCcw className="size-4" aria-hidden />
                ) : (
                    <Download className="size-4" aria-hidden />
                )}
                {state.kind === "failed"
                    ? t("computers.install.retry")
                    : t("computers.install.install")}
            </Button>
        );
    }

    return (
        <li className="flex min-w-0 flex-col gap-1.5 px-3 py-2.5">
            <div className="flex min-w-0 items-start gap-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="min-w-0 truncate font-medium" title={model.name}>
                            {model.name}
                        </span>
                        {state.kind === "installed" ? (
                            <Badge variant="success">{t("computers.install.installed")}</Badge>
                        ) : null}
                        {state.kind === "paused" ? (
                            <Badge>{t("computers.install.paused")}</Badge>
                        ) : null}
                        {estimate && state.kind !== "installed" ? (
                            <Badge
                                variant={
                                    estimate.fit === "fits"
                                        ? "success"
                                        : estimate.fit === "slow"
                                          ? "warning"
                                          : "neutral"
                                }
                            >
                                {t(`computers.install.fit.${estimate.fit}`)}
                            </Badge>
                        ) : null}
                    </div>
                    <span className={cn(settingType.hint, "min-w-0 truncate")} title={detail}>
                        {detail}
                    </span>
                    <div
                        className={cn(settingType.hint, "flex min-w-0 flex-wrap gap-x-3 gap-y-0.5")}
                    >
                        {estimate && estimate.fit !== "no" ? (
                            <span>
                                {t(`computers.install.placement.${estimate.placement}`)} -{" "}
                                {t("computers.install.speed", {
                                    rate: Math.round(estimate.tokensPerSecond)
                                })}
                            </span>
                        ) : null}
                        {model.uses.map((use) => (
                            <span key={use}>{t(`computers.install.uses.${use}`)}</span>
                        ))}
                        {model.tools ? <span>{t("computers.install.tools")}</span> : null}
                    </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">{actions}</div>
            </div>
            {state.kind === "pulling" ? (
                <div className="flex min-w-0 items-center gap-2">
                    <ProgressBar value={state.percent} className="min-w-0 flex-1" />
                    <span className={cn(settingType.hint, "shrink-0 tabular-nums")}>
                        {state.percent !== null ? `${state.percent}%` : ""}
                    </span>
                </div>
            ) : null}
            {state.kind === "failed" && !pending ? (
                <p className={settingType.error}>{failure(t, state.code)}</p>
            ) : null}
            {blocked && !pending ? (
                <p className={settingType.hint}>
                    {t(noDisk ? "computers.install.failures.disk" : "computers.install.tooLarge")}
                </p>
            ) : null}
        </li>
    );
}
