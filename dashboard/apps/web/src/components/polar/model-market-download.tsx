"use client";

/**
 * Downloading an open-weight model from the marketplace: pick where it runs
 * (one of the person's computers through Polaris Desktop, or one of the
 * deployment's model servers), pick the quantization - the one that suits
 * that machine is chosen already - and see, before anything downloads,
 * whether it fits, how fast it should answer, the memory and disk it takes and
 * the longest context the machine holds. Every figure is recomputed when the
 * place, the quantization or the context changes. Then the download itself:
 * progress, pause, resume, cancel, and "Use in chat" once it is checked.
 */

import { useDisplayFormat } from "@/components/display-format";
import Link from "next/link";
import * as core from "@polaris/core";
import { Download, Pause, Play, X } from "lucide-react";
import type { HfRepo } from "@/lib/polar/local-models/hf";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { QuantEstimate, Verdict } from "@/lib/polar/local-models/estimate";
import type { TargetDownload, TargetKind, TargetReason } from "@/lib/polar/local-models/targets";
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
    pollWhileVisible,
    ProgressBar,
    Select,
    settingType,
    Skeleton
} from "@polaris/ui";

const ENDPOINT = "/api/polar/marketplace/local";
const CONTEXTS = [4096, 8192, 16_384, 32_768, 65_536, 131_072] as const;
const BUSY_MS = 2_000;
/** After a press, how long progress is read fast while the machine has not answered yet. */
const WAITING_MS = 30_000;

export interface PlanTarget {
    kind: TargetKind;
    id: string;
    name: string | null;
    reason: TargetReason | null;
    measured: boolean;
    estimates: QuantEstimate[];
    recommended: string | null;
    downloads: TargetDownload[];
}

export interface Plan {
    repo: HfRepo;
    context: number;
    targets: PlanTarget[];
}

const keyOf = (target: Pick<PlanTarget, "kind" | "id">) => `${target.kind}:${target.id}`;
const ACTIVE = new Set(["queued", "downloading", "verifying"]);

const VERDICT_TONE: Record<Verdict, "success" | "warning" | "danger"> = {
    fits: "success",
    tight: "warning",
    no: "danger"
};

/** The place offered first: a ready one where the recommended file fits, else any ready one, else the first. Pure. */
export function firstTarget(targets: readonly PlanTarget[]): PlanTarget | null {
    const ready = targets.filter((target) => !target.reason);
    const fitting = ready.find(
        (target) =>
            target.estimates.find((entry) => entry.quant === target.recommended)?.verdict === "fits"
    );
    return fitting ?? ready[0] ?? targets[0] ?? null;
}

/** Refusals the dialog names; any other reads as "unavailable". */
export const DOWNLOAD_REFUSALS = [
    "forbidden",
    "offline",
    "update-desktop",
    "engine-off",
    "blocked",
    "disk",
    "not-found",
    "rate-limited",
    "busy",
    "absent",
    "unreachable"
];

/** One step on a target; null when it was taken, else the refusal code. */
export async function send(
    target: Pick<PlanTarget, "kind" | "id">,
    action: Record<string, unknown>
): Promise<string | null> {
    const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ target: { kind: target.kind, id: target.id }, action })
    }).catch(() => null);
    if (!response) return "unavailable";
    if (response.ok) return null;
    const data = (await response.json().catch(() => ({}))) as { error?: unknown };
    return typeof data.error === "string" ? data.error : "unavailable";
}

export function DownloadDialog({
    repoId,
    name,
    onClose,
    onSearchBuilds,
    initialTarget = null,
    onTargetChange
}: {
    repoId: string;
    name: string;
    /** `kind:id` of the place picked on the marketplace, offered first. */
    initialTarget?: string | null;
    /** The place picked here, so the marketplace's estimates follow it. */
    onTargetChange?: (key: string) => void;
    onClose: () => void;
    /** The repository has no GGUF files: look for builds of it that do. */
    onSearchBuilds: (name: string) => void;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("modelMarket");
    const [context, setContext] = useState(8192);
    const [plan, setPlan] = useState<Plan | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [targetKey, setTargetKey] = useState<string | null>(initialTarget);
    const [quant, setQuant] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [waitingUntil, setWaitingUntil] = useState(0);
    const [attempt, setAttempt] = useState(0);
    const asked = useRef(0);

    const refusal = useCallback(
        (code: string) => {
            return t(
                `download.refusal.${DOWNLOAD_REFUSALS.includes(code) ? code : "unavailable"}` as never
            );
        },
        [t]
    );

    // The plan for this context; the place and file chosen stay when they still exist.
    useEffect(() => {
        const mine = ++asked.current;
        setFailed(null);
        const params = new URLSearchParams({ repo: repoId, context: String(context) });
        fetch(`${ENDPOINT}?${params.toString()}`, { cache: "no-store" })
            .then(async (response) => {
                const data = (await response.json().catch(() => ({}))) as Plan & { error?: string };
                if (mine !== asked.current) return;
                if (!response.ok) return setFailed(refusal(data.error ?? "unavailable"));
                setPlan(data);
            })
            .catch(() => mine === asked.current && setFailed(refusal("unavailable")));
    }, [repoId, context, refusal, attempt]);

    const target = useMemo(() => {
        if (!plan) return null;
        return (
            plan.targets.find((entry) => keyOf(entry) === targetKey) ?? firstTarget(plan.targets)
        );
    }, [plan, targetKey]);

    // A new place picks its own recommended file.
    const targetShown = target ? keyOf(target) : null;
    useEffect(() => setQuant(null), [targetShown]);

    const chosen =
        quant ??
        target?.recommended ??
        plan?.repo.quants.find((entry) => !entry.blocked)?.quant ??
        null;
    const estimate = target?.estimates.find((entry) => entry.quant === chosen) ?? null;
    const downloads = target?.downloads ?? [];
    const moving =
        waitingUntil > Date.now() ||
        (plan?.targets.some((entry) =>
            entry.downloads.some((download) => ACTIVE.has(download.phase))
        ) ??
            false);

    const readProgress = useCallback(() => {
        const params = new URLSearchParams({ repo: repoId, progress: "1" });
        fetch(`${ENDPOINT}?${params.toString()}`, { cache: "no-store" })
            .then(async (response) =>
                response.ok
                    ? ((await response.json()) as {
                          targets: { kind: TargetKind; id: string; downloads: TargetDownload[] }[];
                      })
                    : null
            )
            .then((data) => {
                if (!data) return;
                setPlan((held) =>
                    held
                        ? {
                              ...held,
                              targets: held.targets.map((entry) => ({
                                  ...entry,
                                  downloads:
                                      data.targets.find((one) => keyOf(one) === keyOf(entry))
                                          ?.downloads ?? entry.downloads
                              }))
                          }
                        : held
                );
            })
            .catch(() => undefined);
    }, [repoId]);

    useEffect(
        () => (moving ? pollWhileVisible(readProgress, BUSY_MS) : undefined),
        [moving, readProgress]
    );

    const act = async (action: Record<string, unknown>) => {
        if (!target) return;
        setBusy(true);
        setError(null);
        const code = await send(target, action);
        setBusy(false);
        if (code) return setError(refusal(code));
        setWaitingUntil(Date.now() + WAITING_MS);
        readProgress();
    };

    const placeName = (entry: Pick<PlanTarget, "kind" | "name">) =>
        entry.name ?? t("download.thisServer");
    const running = chosen
        ? downloads.find(
              (entry) =>
                  entry.quant.toLowerCase() === chosen.toLowerCase() && entry.phase !== "failed"
          )
        : undefined;
    const chosenQuant = plan?.repo.quants.find((entry) => entry.quant === chosen) ?? null;
    const canDownload = Boolean(
        target &&
        !target.reason &&
        chosenQuant &&
        !chosenQuant.blocked &&
        estimate?.diskOk !== false &&
        !running
    );

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="min-w-0 truncate" title={name}>
                        {t("download.title", { name })}
                    </DialogTitle>
                    <DialogDescription>{t("download.hint")}</DialogDescription>
                </DialogHeader>
                {failed ? (
                    <div className="flex flex-wrap items-center gap-2" role="alert">
                        <p className={cn(settingType.hint, "min-w-0 text-danger")}>{failed}</p>
                        <Button
                            size="xs"
                            variant="secondary"
                            onClick={() => setAttempt((value) => value + 1)}
                        >
                            {t("retry")}
                        </Button>
                    </div>
                ) : !plan ? (
                    <div className="flex flex-col gap-2" aria-busy>
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-24 w-full" />
                    </div>
                ) : plan.repo.quants.length === 0 ? (
                    <div className="flex flex-col items-start gap-2">
                        <p className={settingType.hint}>{t("download.noFiles")}</p>
                        <Button size="sm" variant="secondary" onClick={() => onSearchBuilds(name)}>
                            {t("download.findBuilds")}
                        </Button>
                    </div>
                ) : plan.targets.length === 0 ? (
                    <div className="flex flex-col items-start gap-2">
                        <p className={settingType.hint}>{t("download.nowhere")}</p>
                        <Link
                            href="/polar/settings/local-models"
                            className={cn(
                                settingType.hint,
                                "text-foreground underline underline-offset-2"
                            )}
                        >
                            {t("download.setUp")}
                        </Link>
                    </div>
                ) : (
                    <div className="flex min-w-0 flex-col gap-3">
                        <div className="flex min-w-0 flex-wrap items-end gap-2">
                            <label className="flex min-w-0 flex-[1_1_14rem] flex-col gap-1">
                                <span className={settingType.hint}>{t("download.target")}</span>
                                <Select
                                    aria-label={t("download.target")}
                                    value={target ? keyOf(target) : ""}
                                    onValueChange={(value) => {
                                        setTargetKey(value);
                                        onTargetChange?.(value);
                                    }}
                                    options={plan.targets.map((entry) => ({
                                        value: keyOf(entry),
                                        label: entry.reason
                                            ? `${placeName(entry)} - ${t(`download.reason.${entry.reason}`)}`
                                            : `${placeName(entry)} - ${t(`download.kind.${entry.kind}`)}`
                                    }))}
                                />
                            </label>
                            <label className="flex w-40 flex-col gap-1">
                                <span className={settingType.hint}>{t("download.context")}</span>
                                <Select
                                    aria-label={t("download.context")}
                                    value={String(context)}
                                    onValueChange={(value) => setContext(Number(value))}
                                    options={CONTEXTS.map((tokens) => ({
                                        value: String(tokens),
                                        label: t("download.contextOption", {
                                            tokens: display.number(tokens)
                                        })
                                    }))}
                                />
                            </label>
                        </div>
                        {target?.reason ? (
                            <p className={cn(settingType.hint, "text-warning")}>
                                {t(`download.reasonHint.${target.reason}`)}
                            </p>
                        ) : null}
                        {target && !target.measured ? (
                            <p className={settingType.hint}>{t("download.unmeasured")}</p>
                        ) : null}

                        <div
                            role="radiogroup"
                            aria-label={t("download.quant")}
                            className="flex max-h-64 min-w-0 flex-col divide-y divide-border overflow-y-auto overscroll-contain rounded-lg border border-border"
                        >
                            {plan.repo.quants.map((entry) => {
                                const rated =
                                    target?.estimates.find((one) => one.quant === entry.quant) ??
                                    null;
                                const on = entry.quant === chosen;
                                return (
                                    <button
                                        key={entry.quant}
                                        type="button"
                                        role="radio"
                                        aria-checked={on}
                                        disabled={Boolean(entry.blocked)}
                                        onClick={() => setQuant(entry.quant)}
                                        className={cn(
                                            "flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-start disabled:opacity-60",
                                            on && "bg-muted"
                                        )}
                                    >
                                        <Badge variant={on ? "primary" : "neutral"}>
                                            {entry.quant}
                                        </Badge>
                                        <span
                                            className={cn(
                                                settingType.small,
                                                "text-muted-foreground"
                                            )}
                                        >
                                            {core.formatBytes(entry.sizeBytes)}
                                        </span>
                                        {rated ? (
                                            <Badge variant={VERDICT_TONE[rated.verdict]}>
                                                {t(`download.verdict.${rated.verdict}`)}
                                            </Badge>
                                        ) : null}
                                        {rated && rated.tokensPerSecond > 0 ? (
                                            <span
                                                className={cn(
                                                    settingType.small,
                                                    "text-muted-foreground"
                                                )}
                                            >
                                                {t("download.speed", {
                                                    count: String(rated.tokensPerSecond)
                                                })}
                                            </span>
                                        ) : null}
                                        {entry.quant === target?.recommended ? (
                                            <Badge variant="success">
                                                {t("download.recommended")}
                                            </Badge>
                                        ) : null}
                                        {entry.files[0]?.sha256 ? (
                                            <span
                                                className={cn(
                                                    settingType.small,
                                                    "text-muted-foreground"
                                                )}
                                            >
                                                {t("download.checksum")}
                                            </span>
                                        ) : null}
                                        {entry.blocked ? (
                                            <span
                                                className={cn(
                                                    settingType.small,
                                                    "ms-auto text-muted-foreground"
                                                )}
                                            >
                                                {t(`download.blocked.${entry.blocked}`)}
                                            </span>
                                        ) : null}
                                    </button>
                                );
                            })}
                        </div>

                        {estimate ? <EstimatePanel estimate={estimate} /> : null}

                        {downloads.length > 0 ? (
                            <ul
                                className="flex min-w-0 flex-col gap-2"
                                aria-label={t("download.progress")}
                            >
                                {downloads.map((entry) => (
                                    <DownloadRow
                                        key={entry.ref}
                                        entry={entry}
                                        busy={busy}
                                        onAct={(kind) => void act({ kind, ref: entry.ref })}
                                    />
                                ))}
                            </ul>
                        ) : null}
                        {error ? (
                            <p className={cn(settingType.hint, "text-danger")} role="alert">
                                {error}
                            </p>
                        ) : null}
                    </div>
                )}
                <DialogFooter>
                    <Button variant="secondary" onClick={onClose}>
                        {t("download.close")}
                    </Button>
                    {plan && plan.targets.length > 0 && plan.repo.quants.length > 0 ? (
                        <Button
                            disabled={!canDownload || busy}
                            onClick={() =>
                                chosen &&
                                void act({ kind: "download", repo: plan.repo.id, quant: chosen })
                            }
                        >
                            <Download className="size-4" aria-hidden />
                            {target
                                ? t("download.start", { place: placeName(target) })
                                : t("download.startPlain")}
                        </Button>
                    ) : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** What the chosen file would be on the chosen machine, labeled as an estimate. */
function EstimatePanel({ estimate }: { estimate: QuantEstimate }) {
    const display = useDisplayFormat();
    const t = useTranslations("modelMarket");
    const rows: { label: string; value: string; tone?: string }[] = [
        {
            label: t("download.estimate.verdict"),
            value: t(`download.verdict.${estimate.verdict}`),
            tone:
                estimate.verdict === "fits"
                    ? "text-success"
                    : estimate.verdict === "tight"
                      ? "text-warning"
                      : "text-danger"
        },
        {
            label: t("download.estimate.speed"),
            value:
                estimate.tokensPerSecond > 0
                    ? t("download.speed", { count: String(estimate.tokensPerSecond) })
                    : t("download.estimate.none")
        },
        { label: t("download.estimate.vram"), value: core.formatBytes(estimate.vramBytes) },
        { label: t("download.estimate.ram"), value: core.formatBytes(estimate.ramBytes) },
        {
            label: t("download.estimate.disk"),
            value:
                estimate.diskFreeBytes === null
                    ? core.formatBytes(estimate.diskNeededBytes)
                    : t("download.estimate.diskOf", {
                          needed: core.formatBytes(estimate.diskNeededBytes),
                          free: core.formatBytes(estimate.diskFreeBytes)
                      }),
            tone: estimate.diskOk ? undefined : "text-danger"
        },
        {
            label: t("download.estimate.context"),
            value:
                estimate.maxContext > 0
                    ? t("download.contextOption", { tokens: display.number(estimate.maxContext) })
                    : t("download.estimate.none")
        }
    ];
    return (
        <section
            className="flex min-w-0 flex-col gap-1 rounded-md bg-muted/40 p-3"
            aria-label={t("download.estimate.title")}
        >
            <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                {rows.map((row) => (
                    <div key={row.label} className="min-w-0">
                        <dt className={settingType.hint}>{row.label}</dt>
                        <dd
                            className={cn(settingType.small, "truncate font-medium", row.tone)}
                            title={row.value}
                        >
                            {row.value}
                        </dd>
                    </div>
                ))}
            </dl>
            <p className={settingType.hint}>
                {estimate.diskOk ? t("download.estimate.note") : t("download.estimate.diskShort")}
            </p>
        </section>
    );
}

function DownloadRow({
    entry,
    busy,
    onAct
}: {
    entry: TargetDownload;
    busy: boolean;
    onAct: (kind: "pause" | "resume" | "cancel") => void;
}) {
    const t = useTranslations("modelMarket");
    const percent =
        entry.sizeBytes > 0
            ? Math.min(100, Math.floor((entry.receivedBytes / entry.sizeBytes) * 100))
            : null;
    const active = ACTIVE.has(entry.phase);
    return (
        <li className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Badge>{entry.quant}</Badge>
                <Badge
                    variant={
                        entry.phase === "done"
                            ? "success"
                            : entry.phase === "failed"
                              ? "danger"
                              : active
                                ? "primary"
                                : "neutral"
                    }
                >
                    {t(`download.phase.${entry.phase}`)}
                </Badge>
                {entry.phase === "done" && entry.checked ? (
                    <span className={cn(settingType.small, "text-muted-foreground")}>
                        {t("download.checked")}
                    </span>
                ) : null}
                {entry.code ? (
                    <span className={cn(settingType.small, "min-w-0 text-danger")}>
                        {t(
                            `download.failure.${["offline", "checksum", "disk", "not-found", "registry", "size", "install"].includes(entry.code) ? entry.code : "offline"}` as never
                        )}
                    </span>
                ) : null}
                <span className="ms-auto" />
                {active ? (
                    <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => onAct("pause")}
                    >
                        <Pause className="size-3.5" aria-hidden />
                        {t("download.pause")}
                    </Button>
                ) : null}
                {entry.phase === "paused" || entry.phase === "failed" ? (
                    <Button
                        size="xs"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => onAct("resume")}
                    >
                        <Play className="size-3.5" aria-hidden />
                        {t("download.resume")}
                    </Button>
                ) : null}
                {entry.phase !== "done" ? (
                    <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => onAct("cancel")}
                    >
                        <X className="size-3.5" aria-hidden />
                        {t("download.cancel")}
                    </Button>
                ) : entry.chatHref ? (
                    <Button size="xs" variant="secondary" asChild>
                        <Link href={entry.chatHref}>{t("card.use")}</Link>
                    </Button>
                ) : null}
            </div>
            {entry.phase !== "done" ? (
                <ProgressBar
                    value={percent}
                    animated={active}
                    tone={entry.phase === "failed" ? "danger" : "primary"}
                />
            ) : null}
            {entry.phase !== "done" && entry.sizeBytes > 0 ? (
                <span className={cn(settingType.small, "text-muted-foreground")}>
                    {t("download.received", {
                        done: core.formatBytes(entry.receivedBytes),
                        total: core.formatBytes(entry.sizeBytes)
                    })}
                </span>
            ) : null}
        </li>
    );
}
