"use client";

/** What an app did in the last days. */

import { cn, settingType } from "@polaris/ui";
import { RelativeTime } from "@/components/relative-time";
import { useDisplayFormat } from "@/components/display-format";
import type { AppUsageView } from "@/lib/polar/gateway/app-page";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AppConnectionChoice } from "@/lib/polar/gateway/app-rules";

const ERROR_KINDS = [
    "rate_limit_error",
    "permission_error",
    "invalid_request_error",
    "not_found_error",
    "api_error",
    "overloaded_error",
    "authentication_error",
    "request_too_large",
    "model_not_allowed",
    "model_not_found",
    "app_no_connections",
    "no_capable_model",
    "connection_limit",
    "insufficient_quota"
] as const;
type ErrorKind = (typeof ERROR_KINDS)[number];
const known = (kind: string): kind is ErrorKind => (ERROR_KINDS as readonly string[]).includes(kind);

export function AppUsageSection({
    usage,
    choices
}: {
    usage: AppUsageView;
    choices: AppConnectionChoice[] | null;
}) {
    const t = useTranslations("account");
    const format = useDisplayFormat();
    const connectionName = (provider: string, keyId: string | null) =>
        choices?.find((choice) => choice.keyId === keyId && choice.provider === provider)?.label ??
        choices?.find((choice) => choice.provider === provider)?.label ??
        provider;
    const milliseconds = (value: number | null) =>
        value === null
            ? t("apiKeys.polar.appPage.none")
            : t("apiKeys.polar.appPage.ms", { ms: value });
    const figures = [
        ["requests", format.number(usage.requests)],
        ["tokens", format.number(usage.inputTokens + usage.outputTokens)],
        ["money", format.currency(usage.costUsd)],
        ["errors", format.number(usage.errors)],
        ["answerTime", milliseconds(usage.answerMs)],
        ["firstToken", milliseconds(usage.firstTokenMs)]
    ] as const;
    if (usage.requests === 0 && usage.errors === 0 && usage.recent.length === 0) {
        return (
            <p className={cn(settingType.body, "text-muted-foreground")}>
                {t("apiKeys.polar.appPage.noUsage")}
            </p>
        );
    }
    const list = "flex min-w-0 flex-col divide-y divide-border rounded-md border border-border";
    const row = "flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2";
    const heading = cn(settingType.body, "font-medium");
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <p className={settingType.hint}>{t("apiKeys.polar.appPage.window")}</p>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {figures.map(([id, value]) => (
                    <div key={id} className="min-w-0 rounded-md border border-border px-3 py-2">
                        <dt className={cn(settingType.small, "text-muted-foreground")}>
                            {t(`apiKeys.polar.appPage.figures.${id}`)}
                        </dt>
                        <dd className={cn(settingType.body, "truncate font-medium")} title={value}>
                            {value}
                        </dd>
                    </div>
                ))}
            </dl>
            {usage.connections.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-1">
                    <h3 className={heading}>{t("apiKeys.polar.appPage.share")}</h3>
                    <ul className={list}>
                        {usage.connections.map((entry) => (
                            <li key={`${entry.provider}:${entry.keyId}`} className={row}>
                                <span className={cn(settingType.body, "min-w-0 flex-1 basis-40 truncate")}>
                                    {connectionName(entry.provider, entry.keyId)}
                                </span>
                                <span className={cn(settingType.small, "text-muted-foreground")}>
                                    {t("apiKeys.polar.appPage.shareOf", {
                                        percent: Math.round((entry.requests / Math.max(1, usage.requests)) * 100),
                                        count: entry.requests,
                                        amount: format.currency(entry.costUsd)
                                    })}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
            {usage.errorKinds.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-1">
                    <h3 className={heading}>{t("apiKeys.polar.appPage.figures.errors")}</h3>
                    <ul className={list}>
                        {usage.errorKinds.map((entry) => (
                            <li key={entry.kind} className={row}>
                                <span className={settingType.body}>
                                    {known(entry.kind)
                                        ? t(`apiKeys.polar.appPage.errorKinds.${entry.kind}`)
                                        : t("apiKeys.polar.appPage.errorKinds.other")}
                                </span>
                                <span className={cn(settingType.small, "text-muted-foreground")}>
                                    {format.number(entry.count)}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
            {usage.tags.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-1">
                    <h3 className={heading}>{t("apiKeys.polar.appPage.tags")}</h3>
                    <ul className={list}>
                        {usage.tags.map((entry) => (
                            <li key={entry.tag} className={row}>
                                <code className={cn(settingType.small, "min-w-0 break-all font-mono")}>
                                    {entry.tag}
                                </code>
                                <span className={cn(settingType.small, "text-muted-foreground")}>
                                    {t("apiKeys.polar.appPage.tagSpend", {
                                        count: entry.requests,
                                        amount: format.currency(entry.costUsd)
                                    })}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
            {usage.recent.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-1">
                    <h3 className={heading}>{t("apiKeys.polar.appPage.recent")}</h3>
                    <ul className={list}>
                        {usage.recent.map((call) => (
                            <li key={call.id} className={row}>
                                <span
                                    className={cn(settingType.body, "min-w-0 flex-1 basis-40 truncate")}
                                    title={`${call.provider}/${call.model}`}
                                >
                                    {`${call.provider}/${call.model}`}
                                </span>
                                <span className={cn(settingType.small, "text-muted-foreground")}>
                                    <RelativeTime iso={call.at} />
                                    {" · "}
                                    {t("apiKeys.polar.appPage.spentTokens", { tokens: call.tokens })}
                                    {call.answerMs !== null ? ` · ${milliseconds(call.answerMs)}` : null}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </div>
    );
}
