"use client";

/**
 * A marketplace row's speed judgment and its actions.
 *
 * The speed cell rates an open-weight model on the picked place: a colored
 * word (Fast, Usable, Slow, Won't run), the tokens a second, and where its
 * weights sit, with the estimate's assumptions on hover. A speed the place
 * measured of its own answers replaces the estimate and says so.
 *
 * The actions are one line (`rowActions`): Install, one click with the best
 * file for the place, its progress, then Open in chat; Use, through a
 * provider the person holds a key for, or Add key for the cheapest one
 * serving it. With neither, one disabled button carries the reason.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MarketItem } from "@/lib/marketplace/picks";
import { addKeyHref } from "@/lib/marketplace/add-key-link";
import { installStep, type InstallState, type RowActions } from "@/lib/marketplace/row-action";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { CardFacts } from "@/components/polar/model-market-card";
import { DOWNLOAD_REFUSALS, send } from "@/components/polar/model-market-download";
import type { TargetDownload, TargetKind } from "@/lib/polar/local-models/targets";
import { RATING_BANDS, RATING_TONE, rateFit } from "@/lib/polar/local-models/rating";
import { Badge, Button, cn, pollWhileVisible, settingType, Skeleton } from "@polaris/ui";

const ENDPOINT = "/api/polar/marketplace/local";
/** The context the facts endpoint estimates at (its `PLANNED_CONTEXT`). */
const PLANNED_CONTEXT_LABEL = "8K";
const POLL_MS = 2_000;

/** The speed cell of a text model that can run locally; null for any other, which keeps the published figure. */
export function SpeedCell({
    model,
    local,
    figureFirst = false
}: {
    model: MarketItem;
    local: CardFacts | undefined;
    /** Tokens a second before the word, when the list is ordered by them. */
    figureFirst?: boolean;
}) {
    const t = useTranslations("modelMarket");
    const locale = useLocale();
    if (model.kind !== "text") return null;
    if (!local || (!local.facts && !local.refusal))
        return <Skeleton className="h-9 w-28" aria-label={t("rating.checking")} />;
    const measured = local.measured?.tokensPerSecond ?? null;
    const rated = local.target ? rateFit(local.fit, measured) : null;
    if (!rated || !local.target) {
        const why =
            !local.facts && local.refusal
                ? t("card.local.why.unread")
                : !local.target
                  ? t("card.local.why.nowhere")
                  : !local.target.measured
                    ? t("card.local.why.unmeasured")
                    : t("card.local.why.unsized");
        return (
            <span className={cn(settingType.small, "text-muted-foreground")} title={why}>
                {t("rating.none")}
            </span>
        );
    }
    const place = local.target.name;
    const explain = [
        rated.measured
            ? t("rating.hint.measured", {
                  place,
                  count: String(local.measured?.answers ?? 0)
              })
            : rated.rating === "wont-run"
              ? t("rating.hint.wontRun", { place })
              : t(local.fit?.build ? "rating.hint.build" : "rating.hint.estimate", {
                    place,
                    quant: local.fit?.quant ?? "",
                    context: PLANNED_CONTEXT_LABEL
                }),
        t("rating.hint.bands", {
            fast: String(RATING_BANDS.fast),
            usable: String(RATING_BANDS.usable),
            slow: String(RATING_BANDS.slow)
        })
    ].join("\n");
    const figure =
        rated.tokensPerSecond === null
            ? null
            : t(rated.measured ? "rating.measured" : "rating.estimated", {
                  count: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
                      rated.tokensPerSecond
                  )
              });
    return (
        <span
            className="inline-flex min-w-0 flex-col items-end gap-0.5"
            title={explain}
            data-speed-rating={rated.rating}
        >
            <span className="inline-flex items-center gap-1.5">
                <Badge variant={RATING_TONE[rated.rating]}>
                    {t(`rating.word.${rated.rating}`)}
                </Badge>
                {figure ? (
                    <span className={cn("tabular-nums", figureFirst && "-order-1 font-medium")}>
                        {figure}
                    </span>
                ) : null}
            </span>
            {rated.place ? (
                <span className={cn(settingType.small, "text-muted-foreground")}>
                    {t(`rating.place.${rated.place}`)}
                </span>
            ) : null}
        </span>
    );
}

async function readDownloads(
    repo: string
): Promise<{ kind: TargetKind; id: string; downloads: TargetDownload[] }[] | null> {
    const params = new URLSearchParams({ repo, progress: "1" });
    const response = await fetch(`${ENDPOINT}?${params.toString()}`, { cache: "no-store" }).catch(
        () => null
    );
    if (!response?.ok) return null;
    const data = (await response.json().catch(() => null)) as {
        targets?: { kind: TargetKind; id: string; downloads: TargetDownload[] }[];
    } | null;
    return data?.targets ?? null;
}

/** One-click installs started from rows, their progress, and opening an installed model in chat. */
export function useRowInstalls(onInstalled: () => void, onError: (message: string) => void) {
    const t = useTranslations("modelMarket");
    const router = useRouter();
    const [installs, setInstalls] = useState<Record<string, InstallState>>({});
    const latest = useRef(installs);
    latest.current = installs;
    const finished = useRef(onInstalled);
    finished.current = onInstalled;

    const running = Object.entries(installs)
        .filter(([, state]) => state.phase === "running" || state.phase === "starting")
        .map(([repo]) => repo)
        .sort()
        .join(",");

    useEffect(() => {
        if (!running) return;
        const read = () => {
            for (const repo of running.split(",")) {
                void readDownloads(repo).then((targets) => {
                    if (!targets) return;
                    const held = latest.current[repo];
                    if (!held) return;
                    const next = installStep(held, targets, Date.now());
                    if (next.phase === held.phase && next.percent === held.percent) return;
                    setInstalls((previous) => ({ ...previous, [repo]: next }));
                    if (next.phase === "done") finished.current();
                    if (next.phase === "failed") onError(t("row.installFailed"));
                });
            }
        };
        return pollWhileVisible(read, POLL_MS);
    }, [running, onError, t]);

    const install = useCallback(
        async (repo: string, target: { kind: TargetKind; id: string }, quant: string) => {
            const startedAt = Date.now();
            setInstalls((previous) => ({
                ...previous,
                [repo]: {
                    phase: "starting",
                    percent: null,
                    chatHref: null,
                    target,
                    quant,
                    startedAt
                }
            }));
            const code = await send(target, { kind: "download", repo, quant });
            if (code) {
                setInstalls((previous) => {
                    const { [repo]: _dropped, ...rest } = previous;
                    return rest;
                });
                onError(
                    t(
                        `download.refusal.${DOWNLOAD_REFUSALS.includes(code) ? code : "unavailable"}` as never
                    )
                );
                return;
            }
            setInstalls((previous) => ({
                ...previous,
                [repo]: {
                    phase: "running",
                    percent: null,
                    chatHref: null,
                    target,
                    quant,
                    startedAt
                }
            }));
        },
        [onError, t]
    );

    /** Chat on an installed model: the link its download left, else the first finished one anywhere. */
    const openInstalled = useCallback(
        async (repo: string, fallback: () => void) => {
            const held = latest.current[repo]?.chatHref;
            if (held) return router.push(held);
            const targets = await readDownloads(repo);
            const href =
                targets
                    ?.flatMap((entry) => entry.downloads)
                    .find((entry) => entry.phase === "done" && entry.chatHref)?.chatHref ?? null;
            if (href) router.push(href);
            else fallback();
        },
        [router]
    );

    const stateOf = useCallback(
        (repo: string | null) => (repo ? (installs[repo] ?? null) : null),
        [installs]
    );

    return { install, openInstalled, stateOf };
}

/** The row's actions on one line. */
export function RowActionButtons({
    model,
    actions,
    busy,
    onInstall,
    onOpenInstalled,
    onUse
}: {
    model: Pick<MarketItem, "name">;
    actions: RowActions;
    busy: boolean;
    onInstall: () => void;
    onOpenInstalled: () => void;
    onUse: (entryId: string) => void;
}) {
    const t = useTranslations("modelMarket");
    const { local, online, reason } = actions;
    return (
        <>
            {local?.kind === "install" ? (
                <Button
                    size="xs"
                    variant="secondary"
                    onClick={onInstall}
                    title={t("row.installTitle", { name: model.name, quant: local.quant })}
                >
                    {t("row.install")}
                </Button>
            ) : local?.kind === "installing" ? (
                <Badge role="status" aria-busy>
                    {local.percent === null
                        ? t("row.installing")
                        : t("row.installingPercent", { percent: String(local.percent) })}
                </Badge>
            ) : local?.kind === "installed" ? (
                <Button
                    size="xs"
                    variant="secondary"
                    onClick={onOpenInstalled}
                    title={t("row.installedTitle", { name: model.name })}
                >
                    {t("row.openChat")}
                </Button>
            ) : null}
            {online?.kind === "use" ? (
                <Button
                    size="xs"
                    disabled={busy}
                    onClick={() => onUse(online.entryId)}
                    title={t("row.useTitle", { name: model.name, provider: online.providerName })}
                >
                    {t("row.use")}
                </Button>
            ) : online?.kind === "add-key" ? (
                <Button
                    size="xs"
                    variant="secondary"
                    asChild
                    title={t("row.addKeyTitle", {
                        name: model.name,
                        provider: online.providerName
                    })}
                >
                    <Link href={addKeyHref(online.provider)}>{t("row.addKey")}</Link>
                </Button>
            ) : null}
            {!local && !online && reason ? (
                <Badge role="status" title={t(`row.reason.${reason}`)}>
                    {t(`row.short.${reason}`)}
                </Badge>
            ) : null}
            {!local && online && reason && reason !== "not-local" ? (
                <span className="sr-only">{t(`row.reason.${reason}`)}</span>
            ) : null}
        </>
    );
}
