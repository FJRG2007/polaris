"use client";

/** What matched, newest first, a page at a time. */

import { useDisplayFormat } from "@/components/display-format";
import { useCallback, useEffect, useRef, useState } from "react";
import { ACTIONS, type Rule } from "@/lib/polar/rules/schema";
import type { MatchView } from "@/lib/polar/rules/matches";
import type { ScopeInput } from "@/lib/polar/rules/access";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Badge, Button, Input, Select, Skeleton } from "@polaris/ui";
import {
    ruleMatchesAction,
    setRulesRetentionAction
} from "@/app/(app)/polar/settings/rules-actions";

/** Where a request came from, as the catalog names it. */
const SURFACES = new Set([
    "api",
    "browser",
    "chat",
    "code",
    "embeddings",
    "helper",
    "image",
    "phone-app",
    "session",
    "terminal",
    "translate",
    "voice",
    "widget"
]);

export function RuleLog({
    scope,
    rules,
    retentionDays
}: {
    scope: ScopeInput;
    rules: Rule[];
    retentionDays: number;
}) {
    const display = useDisplayFormat();
    const t = useTranslations("polar");
    const [ruleId, setRuleId] = useState("");
    const [action, setAction] = useState("");
    const [rows, setRows] = useState<MatchView[] | null>(null);
    const [next, setNext] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const [days, setDays] = useState(String(retentionDays));
    const [saved, setSaved] = useState(false);

    const asked = useRef(0);
    const load = useCallback(
        async (cursor?: string) => {
            const turn = ++asked.current;
            const answer = await ruleMatchesAction(scope, {
                ...(ruleId ? { ruleId } : {}),
                ...(action ? { action } : {}),
                ...(cursor ? { cursor } : {})
            }).catch(() => null);
            // The filter moved while this page was read.
            if (turn !== asked.current) return;
            setFailed(!answer?.ok);
            if (!answer?.ok) return;
            setRows((current) =>
                cursor ? [...(current ?? []), ...answer.value.rows] : answer.value.rows
            );
            setNext(answer.value.next);
        },
        [scope, ruleId, action]
    );
    useEffect(() => {
        setRows(null);
        void load();
    }, [load]);

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <Select
                    className="w-52 max-w-full"
                    value={ruleId}
                    aria-label={t("rules.log.rule")}
                    onValueChange={setRuleId}
                    options={[
                        { value: "", label: t("rules.log.allRules") },
                        ...rules.map((rule) => ({ value: rule.id, label: rule.name }))
                    ]}
                />
                <Select
                    className="w-48 max-w-full"
                    value={action}
                    aria-label={t("rules.log.action")}
                    onValueChange={setAction}
                    options={[
                        { value: "", label: t("rules.log.allActions") },
                        ...ACTIONS.map((value) => ({ value, label: t(`rules.actions.${value}`) }))
                    ]}
                />
            </div>
            {failed ? (
                <p className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-danger">
                    {t("rules.loadFailed")}
                    <Button variant="outline" size="sm" onClick={() => void load()}>
                        {t("rules.retry")}
                    </Button>
                </p>
            ) : null}
            {rows === null && !failed ? <Skeleton className="h-32 w-full" /> : null}
            {rows?.length === 0 ? (
                <p className="text-[0.8125rem] text-muted-foreground">{t("rules.log.empty")}</p>
            ) : null}
            {rows?.length ? (
                <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                    {rows.map((row) => (
                        <li
                            key={row.id}
                            className="flex min-w-0 flex-col gap-1 p-2.5 text-[0.8125rem]"
                        >
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <span className="min-w-0 truncate font-medium" title={row.ruleName}>
                                    {row.ruleName}
                                </span>
                                <Badge>{t(`rules.actions.${row.action}` as never)}</Badge>
                                {row.watching ? (
                                    <Badge variant="warning">{t("rules.log.watched")}</Badge>
                                ) : null}
                                {row.sample ? (
                                    <code className="min-w-0 break-all text-muted-foreground">
                                        {row.sample}
                                    </code>
                                ) : null}
                            </div>
                            <p className="min-w-0 break-words text-[0.6875rem] text-foreground-subtle">
                                {[
                                    display.dateTime(row.at),
                                    row.person,
                                    t(`rules.phases.${row.phase}` as never),
                                    [row.provider, row.model].filter(Boolean).join("/"),
                                    SURFACES.has(row.surface)
                                        ? t(`rules.surfaces.${row.surface}` as never)
                                        : row.surface
                                ]
                                    .filter(Boolean)
                                    .join(" · ")}
                            </p>
                        </li>
                    ))}
                </ul>
            ) : null}
            {next ? (
                <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onClick={() => void load(next)}
                >
                    {t("rules.log.more")}
                </Button>
            ) : null}
            {scope.level === "instance" ? (
                <form
                    className="flex flex-wrap items-center gap-2 text-[0.8125rem]"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void setRulesRetentionAction(Number(days)).then((answer) =>
                            setSaved(answer.ok)
                        );
                    }}
                >
                    <label htmlFor="rules-retention">{t("rules.log.retention")}</label>
                    <Input
                        id="rules-retention"
                        type="number"
                        min={1}
                        max={3650}
                        className="w-24"
                        value={days}
                        onChange={(event) => {
                            setDays(event.target.value);
                            setSaved(false);
                        }}
                    />
                    <Button type="submit" variant="outline" size="sm">
                        {saved ? t("rules.log.saved") : t("rules.log.save")}
                    </Button>
                </form>
            ) : null}
        </div>
    );
}
