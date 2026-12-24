"use client";

/**
 * The switch for Dymo API's spam check on new senders, with what it has cost
 * today and this month and, when it stopped, why.
 *
 * Without Dymo API set up in Integrations the check could never answer, so the
 * switch is drawn off limits with the place that fixes it.
 */

import Link from "next/link";
import { useId, useState } from "react";
import { runAction } from "@/lib/run-action";
import { IntegrationLogo } from "@/components/logos";
import { useDisplayFormat } from "@/components/display-format";
import type { DymoSpamOverview } from "@/lib/mailbox/dymo-spam";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { retryDymoSpamAction, setDymoSpamAction } from "./actions";
import { Button, cn, settingType, Switch, useOptimisticValue } from "@polaris/ui";

export function DymoSpamView({ initial }: { initial: DymoSpamOverview }) {
    const t = useTranslations("admin");
    const format = useDisplayFormat();
    const why = useId();
    const [overview, setOverview] = useState(initial);
    const [error, setError] = useState("");
    const [retrying, setRetrying] = useState(false);
    const [enabled, persist] = useOptimisticValue(
        initial.enabled,
        async (next: boolean) => {
            setError("");
            const answer = (await runAction(() => setDymoSpamAction({ enabled: next }), setError)) ?? {
                error: t("mailApp.errors.notSaved")
            };
            if (answer.overview) setOverview(answer.overview);
            return answer;
        },
        { onRefused: setError }
    );

    const retry = async () => {
        setRetrying(true);
        setError("");
        const answer = await runAction(() => retryDymoSpamAction(), setError);
        if (answer?.overview) setOverview(answer.overview);
        if (answer?.error) setError(answer.error);
        setRetrying(false);
    };

    const number = (value: number) => format.number(value);
    const capped = overview.today >= overview.cap;
    const offLimits = !overview.configured && !enabled;

    return (
        <div className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                    <p className={cn(settingType.body, "flex items-center gap-2 font-medium")}>
                        <IntegrationLogo slug="dymo" className="size-4 shrink-0" />
                        <span className="min-w-0">{t("mailApp.dymoSpam.label")}</span>
                    </p>
                    <p className={settingType.hint}>{t("mailApp.dymoSpam.hint")}</p>
                    <p className={settingType.hint}>{t("mailApp.dymoSpam.cost")}</p>
                </div>
                <Switch
                    checked={enabled}
                    disabled={offLimits}
                    onChange={(next) => persist(next)}
                    aria-label={t("mailApp.dymoSpam.label")}
                    aria-describedby={offLimits ? why : undefined}
                />
            </div>

            {!overview.configured && (
                <p
                    id={why}
                    className={cn(
                        settingType.small,
                        "rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-warning-ink"
                    )}
                >
                    {t("mailApp.dymoSpam.notSetUp")}{" "}
                    <Link href="/admin/integrations" className="font-medium underline underline-offset-2">
                        {t("mailApp.dymoSpam.openIntegrations")}
                    </Link>
                </p>
            )}

            {overview.stopped && (
                <div
                    role="status"
                    className={cn(
                        settingType.small,
                        "flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-warning-ink"
                    )}
                >
                    <span className="min-w-0">
                        {t(`mailApp.dymoSpam.stopped.${overview.stopped.cause}`)}{" "}
                        {t("mailApp.dymoSpam.stoppedUntil", { at: format.dateTime(overview.stopped.until) })}
                    </span>
                    <Button size="sm" variant="secondary" disabled={retrying} onClick={() => void retry()}>
                        {t("mailApp.dymoSpam.retry")}
                    </Button>
                </div>
            )}

            {enabled && capped && (
                <p role="status" className={cn(settingType.small, "text-warning-ink")}>
                    {t("mailApp.dymoSpam.capped", { cap: number(overview.cap) })}
                </p>
            )}

            <dl className={cn(settingType.small, "grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-muted-foreground")}>
                <dt>{t("mailApp.dymoSpam.today")}</dt>
                <dd className="tabular-nums text-foreground">
                    {t("mailApp.dymoSpam.ofCap", { used: number(overview.today), cap: number(overview.cap) })}
                </dd>
                <dt>{t("mailApp.dymoSpam.month")}</dt>
                <dd className="tabular-nums text-foreground">{number(overview.thisMonth)}</dd>
            </dl>

            {error && (
                <p role="alert" className={settingType.error}>
                    {error}
                </p>
            )}
        </div>
    );
}
