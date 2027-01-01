"use client";

/**
 * Why Polar could not answer, and what to do about it.
 *
 * The provider is named and the cause is put in plain words; the person who can
 * fix it gets a link to the key, and everybody else is told who to ask. When
 * another model can serve, one click retries the turn on it. A failure kept in
 * the conversation's history shows the same sentence; only the newest one
 * offers to try again.
 */

import { LimitsLeft } from "@/components/polar/access/limits-left";
import { Button } from "@polaris/ui";
import Link from "next/link";
import { sendAction } from "@/lib/poll-fetch";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { hasFreeMarker } from "@/lib/polar/credit";
import type { ModelSelectorProvider } from "./elements/model-selector";
import {
    refusedForContent,
    type PolarFailure,
    type StoredFailure,
    type RouteRefusal,
    type RunningRefusal
} from "@/lib/polar/provider-failure";

type ModelEntry = ModelSelectorProvider["models"][number];

/** What to do about it, in the card's own line; taller under a finger. */
const ACTION =
    "inline-flex items-center font-medium underline [@media(pointer:coarse)]:min-h-9";

/**
 * A model that can stand in for the one that failed. A refused key, an empty
 * balance, a rate limit or an outage is the provider's, so the stand-in comes
 * from another one; a model the provider no longer serves can be replaced by
 * any other, its own provider's first. A model busy upstream is the model's,
 * not the provider's: another of the same provider can answer, a free one
 * first when the busy one was free. Pure.
 */
export function standIn(
    failure: PolarFailure,
    failedModel: string | null,
    providers: readonly ModelSelectorProvider[]
): ModelEntry | null {
    const models = providers.flatMap((entry) => entry.models);
    if (failure.kind === "model") {
        const others = models.filter((model) => model.model !== failedModel);
        return others.find((model) => model.provider === failure.slug) ?? others[0] ?? null;
    }
    if (failure.kind === "busy") {
        const others = models.filter((model) => model.model !== failedModel);
        const mine = others.filter((model) => model.provider === failure.slug);
        const free =
            failedModel && hasFreeMarker(failure.slug, failedModel)
                ? mine.find((model) => hasFreeMarker(failure.slug, model.model))
                : undefined;
        return free ?? mine[0] ?? others[0] ?? null;
    }
    if (failure.kind === "other") return null;
    return models.find((model) => model.provider !== failure.slug) ?? null;
}

/** A route: a chat stays open across updates, and an action would not. */
async function sendAnyway(ask: string): Promise<boolean> {
    return sendAction<{ ok: boolean }>("/api/polar/rules/grant", { ask }).then(
        (answer) => answer.ok,
        () => false
    );
}

/** The provider a failure names, with the model it refused when that is
 *  known: "Groq (Orpheus Arabic)", never only the provider of the model
 *  picked. Pure. */
export function failedName(failure: Pick<PolarFailure, "provider" | "model">): string {
    return failure.model ? `${failure.provider} (${failure.model})` : failure.provider;
}

export function PolarFailureNotice({
    failure: stored,
    isAdmin,
    providers,
    failedModel,
    onRetry,
    onTryWith
}: {
    /** Why the turn has no answer; null when nothing says why. */
    failure: StoredFailure | RunningRefusal | RouteRefusal | null;
    isAdmin: boolean;
    providers: readonly ModelSelectorProvider[];
    failedModel: string | null;
    /** Absent on an older failure in the history: it only says what happened. */
    onRetry?: () => void;
    onTryWith?: (model: ModelEntry) => void;
}) {
    const t = useTranslations("polar");
    // A refusal for the conversation's content reads as one, also when it was stored as a key problem before `content` existed.
    const failure: PolarFailure | null =
        stored?.code === "provider"
            ? refusedForContent(stored)
                ? { ...stored, kind: "content" }
                : stored
            : null;
    const alternative = failure && onTryWith ? standIn(failure, failedModel, providers) : null;
    // Only a key problem is somebody's to fix: a limit or an outage passes.
    const fixable = (kind: string | undefined): kind is "key" | "credit" | "paid" =>
        kind === "key" || kind === "credit" || kind === "paid";
    const keyProblem =
        fixable(failure?.kind) || !!failure?.tried?.some((entry) => fixable(entry.kind));
    const keysHref =
        failure?.payer === "own"
            ? "/polar/settings/providers"
            : "/admin/apps/polar/settings/providers";
    const mayFix = !!failure && (failure.payer === "own" || isAdmin);
    const sentence =
        stored?.code === "usage_limit"
            ? t("errors.usageLimit", {
                  used: stored.used,
                  amount: stored.amount,
                  period: t(`usage.periods.${stored.period}`)
              })
            : stored?.code === "no_answer"
              ? t(`errors.noAnswer.${stored.reason}`)
              : stored?.code === "file_unreadable"
                ? stored.reason === "missing"
                    ? t("errors.fileMissing", { name: stored.name })
                    : stored.reason === "budget"
                      ? t("errors.fileOverTurn", { name: stored.name })
                      : t("errors.fileUnreadable", { name: stored.name })
                : stored?.code === "too_many_runs"
                  ? t("errors.tooManyRuns", { max: stored.max })
                  : stored?.code === "rule"
                    ? stored.reason === "unavailable"
                        ? stored.rule
                            ? t("rules.notice.checkDown", { name: stored.rule })
                            : t("rules.notice.unavailable")
                        : [
                              t(`rules.notice.${stored.reason}`, { name: stored.rule }),
                              stored.message
                          ]
                              .filter(Boolean)
                              .join(". ")
                    : stored?.code === "hook_blocked"
                      ? stored.reason
                          ? t("errors.hookBlocked", { reason: stored.reason })
                          : t("errors.hookBlockedPlain")
                      : stored?.code === "running"
                        ? t("errors.running")
                        : stored?.code === "route"
                          ? t(`gatewayRouting.refusals.${stored.reason}`)
                          : stored?.code === "subscription"
                            ? stored.reason === "offline"
                                ? t("claudeSubscription.needsComputer")
                                : t(`claudeSubscription.errors.${stored.reason}`)
                            : stored?.code === "local"
                              ? t(`localModels.errors.${stored.reason}`, { server: stored.server })
                              : failure?.tried && failure.tried.length > 1
                                ? t("errors.provider.allTried", { count: failure.tried.length })
                                : failure?.detail
                                  ? t(`errors.provider.details.${failure.detail}`, {
                                        provider: failedName(failure)
                                    })
                                  : failure?.kind === "content" && failure.said
                                    ? t("errors.provider.contentSaid", {
                                          provider: failedName(failure),
                                          said: failure.said
                                      })
                                    : failure
                                      ? t(`errors.provider.${failure.kind}`, {
                                            provider: failedName(failure)
                                        })
                                      : t("errors.failed");
    // A limit or a file is not fixed by asking again; storage that was away may
    // be back.
    const retry =
        (stored?.code === "rule" && stored.reason !== "unavailable") ||
        stored?.code === "usage_limit" ||
        stored?.code === "route" ||
        (stored?.code === "file_unreadable" && stored.reason !== "missing")
            ? undefined
            : onRetry;

    return (
        <div
            role="alert"
            className="flex flex-col gap-2 rounded-md border border-danger-edge bg-danger-soft p-2 text-sm text-danger-ink"
        >
            <p className="min-w-0 break-words">{sentence}</p>
            {stored?.code === "route" && stored.reason === "spend_limit" ? (
                <LimitsLeft className="border-t-0 px-0" />
            ) : null}
            {stored?.code === "rule" && stored.ask && onRetry ? (
                <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() => void sendAnyway(stored.ask!).then((ok) => ok && onRetry())}
                >
                    {t("rules.notice.send")}
                </Button>
            ) : null}
            {failure?.said && failure.kind !== "content" ? (
                <p className="min-w-0 break-words">
                    {t("errors.provider.said", { provider: failure.provider, said: failure.said })}
                </p>
            ) : null}
            {failure?.tried && failure.tried.length > 1 ? (
                <details className="min-w-0" open>
                    <summary className="cursor-pointer font-medium">
                        {t("errors.provider.triedList")}
                    </summary>
                    <ul className="mt-1 flex flex-col gap-0.5">
                        {failure.tried.map((entry, index) => (
                            <li key={index} className="min-w-0 break-words">
                                {entry.key
                                    ? t("errors.provider.triedEntryKey", {
                                          provider: entry.provider,
                                          model: entry.model,
                                          key: entry.key,
                                          reason: t(`errors.provider.reasons.${entry.kind}`)
                                      })
                                    : t("errors.provider.triedEntry", {
                                          provider: entry.provider,
                                          model: entry.model,
                                          reason: t(`errors.provider.reasons.${entry.kind}`)
                                      })}
                                {mayFix && fixable(entry.kind) ? (
                                    <>
                                        {" "}
                                        <Link href={keysHref} className={ACTION}>
                                            {t(`errors.provider.fixes.${entry.kind}`)}
                                        </Link>
                                    </>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                </details>
            ) : null}
            {failure?.keptToPick ? (
                <p className="min-w-0 break-words">
                    {t("errors.provider.keptToPick", { model: failure.model ?? failure.provider })}
                </p>
            ) : null}
            {failure && keyProblem && failure.payer === "instance" && !isAdmin ? (
                <p>{t("errors.provider.askAdmin", { provider: failure.provider })}</p>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {failure && keyProblem && mayFix ? (
                    <Link href={keysHref} className={ACTION}>
                        {failure.payer === "own"
                            ? t("errors.provider.ownKey")
                            : t("errors.provider.openKey")}
                    </Link>
                ) : null}
                {alternative && onTryWith ? (
                    <button
                        type="button"
                        className={ACTION}
                        onClick={() => onTryWith(alternative)}
                    >
                        {t("errors.provider.tryWith", { model: alternative.name })}
                    </button>
                ) : null}
                {failure?.keptToPick ? (
                    <Link href="/polar/settings/routing" className={ACTION}>
                        {t("errors.provider.keptToPickChange")}
                    </Link>
                ) : null}
                {stored?.code === "subscription" &&
                (stored.reason === "offline" || stored.reason === "relink") ? (
                    <Link href="/polar/settings/providers" className={ACTION}>
                        {stored.reason === "relink"
                            ? t("claudeSubscription.signInAgain")
                            : t("claudeSubscription.signIn")}
                    </Link>
                ) : null}
                {retry ? (
                    <button type="button" className={ACTION} onClick={retry}>
                        {t("errors.provider.retry")}
                    </button>
                ) : null}
            </div>
        </div>
    );
}
