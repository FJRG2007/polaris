"use client";

/**
 * A key's standing with Polar's router, and the allowance its owner sets on
 * it: the status badge in the keys table, and the dialog the limits are edited
 * in.
 */

import { useDisplayFormat } from "@/components/display-format";
import { useState } from "react";
import { formatTokens } from "@/lib/polar/usage-format";
import { RelativeTime } from "@/components/relative-time";
import type { ModelKeyView } from "@/lib/agents/model-keys";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { formatUsd } from "@/lib/polar/usage-format";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import {
    GATEWAY_LIMIT_FIELDS,
    KEY_LIMIT_FIELDS,
    keyLimitsSchema,
    type KeyProbeView,
    type KeyQuota,
    type KeyHealthView,
    type KeyLimits,
    type KeyState
} from "@/lib/agents/key-limits";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Input
} from "@polaris/ui";

const TONE: Record<KeyState, "success" | "warning" | "danger"> = {
    ready: "success",
    cooling: "warning",
    refused: "danger",
    no_credit: "warning",
    out_of_credits: "warning",
    limit_day: "warning",
    limit_month: "warning"
};

const REASONS = ["key", "credit", "paid", "rate", "busy", "down", "model", "signin", "spent"] as const;

/** The badge, and for a cool-down when it ends and why. */
export function KeyStanding({
    status,
    compact = false
}: {
    status: KeyHealthView;
    compact?: boolean;
}) {
    const t = useTranslations("components");
    const tp = useTranslations("polar");
    const reason =
        status.reason && (REASONS as readonly string[]).includes(status.reason)
            ? tp(`routing.reasons.${status.reason as (typeof REASONS)[number]}`)
            : null;
    const label = t(`modelKeys.status.${status.state}`);
    // The column gives before the table scrolls: a long standing truncates, and
    // the whole of it stays on hover.
    return (
        <span className="flex min-w-0 max-w-full flex-col items-start gap-0.5">
            <Badge variant={TONE[status.state]} className="min-w-0 max-w-full" title={label}>
                <span className="truncate">{label}</span>
            </Badge>
            {!compact && status.until && status.reason !== "signin" ? (
                <span
                    className="max-w-full truncate text-xs text-muted-foreground"
                    title={reason ?? undefined}
                >
                    {t("modelKeys.status.until")} <RelativeTime iso={status.until} tense="future" />
                    {reason ? ` - ${reason}` : null}
                </span>
            ) : null}
            {!compact && status.reason === "signin" && reason ? (
                <span className="max-w-full truncate text-xs text-muted-foreground" title={reason}>
                    {reason}
                </span>
            ) : null}
            {status.probe ? <ProbeLine probe={status.probe} compact={compact} /> : null}
        </span>
    );
}

const PROBE_DOT: Record<KeyProbeView["state"], string> = {
    ready: "bg-success",
    refused: "bg-danger",
    limited: "bg-warning",
    unknown: "bg-muted-foreground/50",
    unsupported: "bg-muted-foreground/50"
};

/** What a provider's quota answer says is left, in its own unit. Pure. */
export function quotaText(
    quota: KeyQuota,
    locale: string,
    t: NamespaceTranslator<"polar">
): string | null {
    const money = (value: number) =>
        quota.unit === "usd"
            ? formatUsd(value, locale)
            : quota.unit === "cny"
              ? new Intl.NumberFormat(locale, { style: "currency", currency: "CNY" }).format(value)
              : value.toLocaleString(locale);
    if (quota.remaining === null && quota.limit === null) return t("gatewayKeys.probe.noCap");
    if (quota.remaining === null) return null;
    return quota.limit === null
        ? t("gatewayKeys.probe.left", { left: money(quota.remaining) })
        : t("gatewayKeys.probe.leftOf", {
              left: money(quota.remaining),
              limit: money(quota.limit)
          });
}

/** The health probe's dot, when it last asked, and what the provider said is
 *  left on the key. A key never probed has no line at all. */
function ProbeLine({ probe, compact }: { probe: KeyProbeView; compact: boolean }) {
    const tp = useTranslations("polar");
    const locale = useLocale();
    const label = tp(`gatewayKeys.probe.${probe.state}`);
    const quota = probe.quota ? quotaText(probe.quota, locale, tp) : null;
    return (
        <span
            className="flex max-w-full min-w-0 items-center gap-1 text-xs text-muted-foreground"
            title={quota ? `${label} - ${quota}` : label}
        >
            <span
                className={`size-2 shrink-0 rounded-full ${PROBE_DOT[probe.state]}`}
                aria-hidden="true"
            />
            <span className="sr-only">{label}</span>
            {!compact && probe.state === "unsupported" ? (
                <span className="truncate" aria-hidden="true">
                    {label}
                </span>
            ) : null}
            {!compact && probe.state !== "unsupported" && probe.at ? (
                <span className="truncate">
                    {tp("gatewayKeys.probe.checked")} <RelativeTime iso={probe.at} />
                    {quota ? ` - ${quota}` : null}
                </span>
            ) : null}
        </span>
    );
}

type Draft = Record<(typeof KEY_LIMIT_FIELDS)[number], string>;

function draftOf(limits: KeyLimits): Draft {
    return Object.fromEntries(
        KEY_LIMIT_FIELDS.map((field) => [field, limits[field] == null ? "" : String(limits[field])])
    ) as Draft;
}

/** The draft as limits, or the first field that does not read as one. */
export function limitsOfDraft(
    draft: Draft
): { ok: true; limits: KeyLimits } | { ok: false; field: (typeof KEY_LIMIT_FIELDS)[number] } {
    const shaped: Record<string, number | null> = {};
    for (const field of KEY_LIMIT_FIELDS) {
        const text = draft[field].trim();
        if (text === "") {
            shaped[field] = null;
            continue;
        }
        if (!/^\d+$/.test(text)) return { ok: false, field };
        shaped[field] = Number(text);
    }
    const parsed = keyLimitsSchema.safeParse(shaped);
    if (parsed.success) return { ok: true, limits: parsed.data };
    const field = parsed.error.issues[0]?.path[0] as (typeof KEY_LIMIT_FIELDS)[number];
    return { ok: false, field };
}

export function KeyLimitsDialog({
    keyRow,
    status,
    onClose,
    onSave
}: {
    keyRow: ModelKeyView;
    status: KeyHealthView | null;
    onClose: () => void;
    /** Resolves to an error to show, or null once saved. */
    onSave: (limits: KeyLimits) => Promise<string | null>;
}) {
    const numberLocale = useDisplayFormat().numberLocale;
    const t = useTranslations("components");
    const tp = useTranslations("polar");
    const tcommon = useTranslations("common");
    const locale = useLocale();
    const [draft, setDraft] = useState<Draft>(() => draftOf(keyRow.limits));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const checked = limitsOfDraft(draft);
    const unchanged =
        checked.ok && JSON.stringify(checked.limits) === JSON.stringify(keyRow.limits);
    const spent: Partial<Record<(typeof KEY_LIMIT_FIELDS)[number], string>> = status
        ? {
              requestsPerDay: t("modelKeys.limits.usedToday", {
                  used: status.requestsToday.toLocaleString(numberLocale)
              }),
              tokensPerDay: t("modelKeys.limits.usedToday", {
                  used: formatTokens(status.tokensToday, locale, numberLocale)
              }),
              tokensPerMonth: t("modelKeys.limits.usedMonth", {
                  used: formatTokens(status.tokensThisMonth, locale, numberLocale)
              }),
              ...(status.requestsThisMonth !== undefined
                  ? {
                        requestsPerMonth: t("modelKeys.limits.usedMonth", {
                            used: status.requestsThisMonth.toLocaleString(numberLocale)
                        })
                    }
                  : {})
          }
        : {};

    const submit = async () => {
        if (!checked.ok || busy) return;
        setBusy(true);
        setError(null);
        const refused = await onSave(checked.limits);
        setBusy(false);
        if (refused) setError(refused);
    };

    return (
        <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
            <DialogContent className="max-h-[85vh] max-w-md overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>{t("modelKeys.limits.title", { name: keyRow.name })}</DialogTitle>
                    <DialogDescription>{t("modelKeys.limits.hint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    {KEY_LIMIT_FIELDS.map((field) => {
                        const invalid = !checked.ok && checked.field === field;
                        return (
                            <label key={field} className="flex flex-col gap-1 text-sm">
                                <span className="flex min-w-0 items-baseline justify-between gap-2">
                                    <span className="min-w-0 truncate">
                                        {GATEWAY_LIMIT_FIELDS.has(field)
                                            ? tp(
                                                  `gatewayKeys.limits.${field as "tokensPerMinute" | "requestsPerMonth"}`
                                              )
                                            : t(
                                                  `modelKeys.limits.${field as Exclude<typeof field, "tokensPerMinute" | "requestsPerMonth">}`
                                              )}
                                    </span>
                                    {spent[field] ? (
                                        <span className="shrink-0 text-xs text-muted-foreground">
                                            {spent[field]}
                                        </span>
                                    ) : null}
                                </span>
                                <Input
                                    inputMode="numeric"
                                    value={draft[field]}
                                    placeholder={t("modelKeys.limits.none")}
                                    aria-invalid={invalid || undefined}
                                    onChange={(event) =>
                                        setDraft({ ...draft, [field]: event.target.value })
                                    }
                                />
                                {invalid ? (
                                    <span className="text-xs text-danger">
                                        {t("modelKeys.limits.invalid")}
                                    </span>
                                ) : null}
                            </label>
                        );
                    })}
                    {error ? (
                        <p className="text-sm text-danger" role="alert">
                            {error}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button type="submit" disabled={busy || !checked.ok || unchanged}>
                            {t("modelKeys.save")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
