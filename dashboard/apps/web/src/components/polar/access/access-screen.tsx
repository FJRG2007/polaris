"use client";

/**
 * Polar settings > Access: what each group may use, what it may spend, and the
 * people asking for more.
 */

import { useDisplayFormat } from "@/components/display-format";
import { LimitDialog } from "./limit-dialog";
import { PolicyDialog } from "./policy-dialog";
import { useCallback, useEffect, useState } from "react";
import type { ScopeChoice } from "@/lib/polar/rules/access";
import { Button, Input, Select, Skeleton } from "@polaris/ui";
import * as actions from "@/app/(app)/polar/settings/access-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AccessPage, AccessScope, GroupView, LimitView, RequestView } from "@/lib/polar/company/shared";

export type AccessActions = Pick<
    typeof actions,
    "accessPageAction" | "savePolicyAction" | "saveLimitAction" | "removeLimitAction" | "decideRequestAction"
>;

const keyOf = (choice: ScopeChoice) => (choice.level === "org" ? choice.ownerId : "instance");
const scopeOf = (choice: ScopeChoice): AccessScope =>
    choice.level === "org" ? { level: "org", ownerId: choice.ownerId } : { level: "instance" };

export function AccessScreen({ choices, api = actions }: { choices: ScopeChoice[]; api?: AccessActions }) {
    const t = useTranslations("polar");
    const [selected, setSelected] = useState(() => keyOf(choices[0]!));
    const [page, setPage] = useState<AccessPage | null>(null);
    const [error, setError] = useState<"refused" | "invalid" | "failed" | null>(null);
    const [group, setGroup] = useState<GroupView | null>(null);
    const [adding, setAdding] = useState(false);
    const choice = choices.find((entry) => keyOf(entry) === selected) ?? choices[0]!;

    const load = useCallback(async () => {
        const answer = await api.accessPageAction(scopeOf(choice)).catch(() => null);
        if (answer?.ok) setPage(answer.value);
        setError(answer?.ok ? null : (answer?.error ?? "failed"));
    }, [api, choice]);
    useEffect(() => {
        setPage(null);
        void load();
    }, [load]);

    /** A change made: its refusal said, and the screen read again either way. */
    const after = async (run: Promise<{ ok: boolean; error?: "refused" | "invalid" | "failed" }>) => {
        const answer = await run.catch(() => null);
        await load();
        if (!answer?.ok) setError(answer?.error ?? "failed");
        return Boolean(answer?.ok);
    };

    const groupName = (entry: { scopeType: string; name: string }) =>
        entry.scopeType === "everyone" ? t("access.everyone") : entry.name;

    return (
        <div className="flex min-w-0 flex-col gap-6">
            <div className="flex min-w-0 flex-col gap-2">
                <h2 className="text-sm font-medium text-foreground">{t("access.title")}</h2>
                <p className="text-xs text-muted-foreground">{t("access.howItCombines")}</p>
                {choices.length > 1 ? (
                    <Select
                        value={selected}
                        onValueChange={setSelected}
                        aria-label={t("access.scope")}
                        className="w-full sm:w-72"
                        options={choices.map((entry) => ({
                            value: keyOf(entry),
                            label: entry.level === "org" ? entry.name : t("access.wholePolaris")
                        }))}
                    />
                ) : null}
            </div>

            {error ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-ink">
                    <span className="min-w-0 break-words">{t(`access.errors.${error}`)}</span>
                    <Button variant="outline" size="sm" onClick={() => void load()}>
                        {t("access.retry")}
                    </Button>
                </div>
            ) : null}

            {!page ? (
                error ? null : (
                    <div className="flex flex-col gap-2" aria-busy>
                        {[0, 1, 2].map((row) => (
                            <Skeleton key={row} className="h-12 w-full" />
                        ))}
                    </div>
                )
            ) : (
                <>
                    {page.requests.length > 0 ? (
                        <section className="flex flex-col gap-2">
                            <h3 className="text-sm font-medium text-foreground">{t("access.requests")}</h3>
                            <ul className="divide-y divide-border rounded-lg border border-border">
                                {page.requests.map((request) => (
                                    <Request key={request.id} request={request} api={api} after={after} />
                                ))}
                            </ul>
                        </section>
                    ) : null}

                    <section className="flex flex-col gap-2">
                        <h3 className="text-sm font-medium text-foreground">{t("access.groups")}</h3>
                        <ul className="divide-y divide-border rounded-lg border border-border">
                            {page.groups.map((entry) => (
                                <li key={`${entry.scopeType}:${entry.scopeId}`} className="flex items-center gap-2 px-3 py-2">
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-sm" title={groupName(entry)}>
                                            {groupName(entry)}
                                        </p>
                                        <p className="truncate text-xs text-muted-foreground" title={summary(entry, t)}>
                                            {t(`access.kinds.${entry.scopeType}`)} - {summary(entry, t)}
                                        </p>
                                    </div>
                                    <Button variant="outline" size="sm" className="shrink-0" onClick={() => setGroup(entry)}>
                                        {t("access.edit")}
                                    </Button>
                                </li>
                            ))}
                        </ul>
                        {choice.level === "org" && page.groups.length === 1 ? (
                            <p className="text-xs text-muted-foreground">{t("access.noGroups")}</p>
                        ) : null}
                        <p className="text-xs text-muted-foreground">{t("access.adminsFree")}</p>
                    </section>

                    <section className="flex flex-col gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-sm font-medium text-foreground">{t("access.limits")}</h3>
                            <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                                {t("access.addLimit")}
                            </Button>
                        </div>
                        {page.limits.length === 0 ? (
                            <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">
                                {t("access.noLimits")}
                            </p>
                        ) : (
                            <ul className="divide-y divide-border rounded-lg border border-border">
                                {page.limits.map((limit) => (
                                    <LimitRow
                                        key={limit.id}
                                        limit={limit}
                                        name={groupName(limit)}
                                        provider={
                                            page.providers.find((entry) => entry.slug === limit.provider)?.name ??
                                            limit.provider
                                        }
                                        onRemove={() => void after(api.removeLimitAction(scopeOf(choice), limit.id))}
                                    />
                                ))}
                            </ul>
                        )}
                        <p className="text-xs text-muted-foreground">{t("access.limitNotes")}</p>
                    </section>
                </>
            )}

            {page && group ? (
                <PolicyDialog
                    group={group}
                    name={groupName(group)}
                    page={page}
                    onClose={() => setGroup(null)}
                    onSave={async (policy) => {
                        const ok = await after(
                            api.savePolicyAction(scopeOf(choice), {
                                scopeType: group.scopeType,
                                scopeId: group.scopeId,
                                policy
                            })
                        );
                        if (ok) setGroup(null);
                        return ok;
                    }}
                />
            ) : null}
            {page && adding ? (
                <LimitDialog
                    page={page}
                    onClose={() => setAdding(false)}
                    onSave={async (input) => {
                        const ok = await after(api.saveLimitAction(scopeOf(choice), input));
                        if (ok) setAdding(false);
                        return ok;
                    }}
                />
            ) : null}
        </div>
    );
}

type Words = ReturnType<typeof useTranslations<"polar">>;

function summary(group: GroupView, t: Words): string {
    const policy = group.policy;
    if (!policy) return t("access.noRule");
    const parts = [
        policy.providers ? t("access.summary.providers", { count: policy.providers.length }) : null,
        policy.features ? t("access.summary.features", { count: policy.features.length }) : null,
        policy.agents ? t("access.summary.agents", { count: policy.agents.length }) : null,
        policy.maxEffort ? t("access.summary.effort", { level: t(`access.effort.${policy.maxEffort}`) }) : null
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(", ") : t("access.everything");
}

export function useAmount() {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    return (metric: "usd" | "tokens", value: number) =>
        metric === "usd"
            ? new Intl.NumberFormat(display.numberLocale, { style: "currency", currency: "USD" }).format(value)
            : t("company.tokens", { count: display.number(Math.round(value)) });
}

function LimitRow({
    limit,
    name,
    provider,
    onRemove
}: {
    limit: LimitView;
    name: string;
    provider: string;
    onRemove: () => void;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const amount = useAmount();
    const what = limit.model || provider || t("company.allModels");
    const line = [
        t(`access.per.${limit.period}`, { amount: amount(limit.metric, limit.amount) }),
        what,
        limit.used === null ? t("access.eachPerson") : t("access.used", { amount: amount(limit.metric, limit.used) })
    ].join(" - ");
    return (
        <li className="flex items-center gap-2 px-3 py-2">
            <div className="min-w-0 flex-1">
                <p className="truncate text-sm" title={name}>
                    {name}
                </p>
                <p className="break-words text-xs text-muted-foreground">{line}</p>
                {limit.metric === "usd" && limit.unpriced > 0 ? (
                    <p className="text-xs text-warning-ink">{t("company.unpriced", { count: display.number(limit.unpriced) })}</p>
                ) : null}
            </div>
            <Button variant="ghost" size="sm" className="shrink-0" onClick={onRemove}>
                {t("access.remove")}
            </Button>
        </li>
    );
}

function Request({
    request,
    api,
    after
}: {
    request: RequestView;
    api: AccessActions;
    after: (run: ReturnType<AccessActions["decideRequestAction"]>) => Promise<boolean>;
}) {
    const t = useTranslations("polar");
    const amount = useAmount();
    const [more, setMore] = useState(String(request.amount));
    const [busy, setBusy] = useState(false);
    const value = Number(more);
    const decide = async (approve: boolean) => {
        setBusy(true);
        await after(api.decideRequestAction({ id: request.id, approve, ...(approve ? { amount: value } : {}) }));
        setBusy(false);
    };
    return (
        <li className="flex flex-wrap items-center gap-2 px-3 py-2">
            <p className="min-w-0 flex-1 basis-40 break-words text-sm">
                {t(`access.asks.${request.period}`, {
                    who: request.who,
                    amount: amount(request.metric, request.amount)
                })}
            </p>
            <Input
                value={more}
                inputMode="decimal"
                aria-label={t("access.extra")}
                className="w-28"
                onChange={(event) => setMore(event.target.value.replace(/[^0-9.]/g, ""))}
            />
            <Button size="sm" disabled={busy || !(value > 0)} onClick={() => void decide(true)}>
                {t("access.approve")}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide(false)}>
                {t("access.decline")}
            </Button>
        </li>
    );
}
