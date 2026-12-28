"use client";

/**
 * Ceilings on how much agent work something may do.
 *
 * Every rule that applies to a run has to be satisfied, so the most restrictive
 * one wins and there is no precedence to explain or get wrong. A rule on a role
 * or a group applies to each member rather than to a pot they share, which the
 * copy says out loud - the alternative reading is one somebody would otherwise
 * discover the first time a colleague's Monday stopped their Tuesday.
 */

import { Plus, Trash2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { useState, useTransition } from "react";
import { Button, Card, CardBody, cn, Input, Select, settingType, useOptimisticRemove, removingRow } from "@polaris/ui";
import { deleteUsageLimitAction, saveUsageLimitAction } from "./agent-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { UsageLimitView } from "@/lib/agents/agent-usage-limits";
import {
    LIMIT_METRICS,
    LIMIT_PERIODS,
    LIMIT_SUBJECTS,
    type LimitMetric,
    type LimitPeriod,
    type LimitSubject
} from "@polaris/core";

/** Which kinds of subject say more about how the limit is counted. What each is
 *  called, what its id looks like and that note are `agents.limits.subjects.*`,
 *  so the field can say what to type instead of leaving somebody to guess. */
const NOTED: ReadonlySet<LimitSubject> = new Set(["everyone", "role", "group", "org"]);

export function UsageLimitsCard({ limits }: { limits: UsageLimitView[] }) {
    const t = useTranslations("admin");
    const [rows, setRows] = useState(limits);
    const [adding, setAdding] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    // A limit is what keeps spending in check: the row dims until it is gone.
    const removal = useOptimisticRemove(rows, (row) => row.id);
    const remove = (id: string) => {
        setError(null);
        void removal.remove(id, () => deleteUsageLimitAction({ id }), {
            keep: true,
            onRefused: setError,
            onRemoved: () => setRows((was) => was.filter((row) => row.id !== id))
        });
    };

    return (
        <Card>
            <CardBody className="space-y-3">
                <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                        <p className={cn(settingType.body, "font-medium")}>{t("agents.limits.title")}</p>
                        <p className={settingType.hint}>{t("agents.limits.intro")}</p>
                    </div>
                    <Button variant="secondary" size="sm" onClick={() => setAdding(true)} disabled={adding}>
                        <Plus className="size-4 shrink-0" />
                        {t("agents.limits.add")}
                    </Button>
                </div>

                {rows.map((row) => (
                    <div
                        key={row.id}
                        inert={removal.isRemoving(row.id) || undefined}
                        className={cn(
                            settingType.body,
                            "border-border/60 flex items-center gap-2 rounded-md border px-2 py-1.5",
                            removal.isRemoving(row.id) && removingRow
                        )}
                    >
                        <span className="min-w-0 flex-1 truncate">
                            {t(`agents.limits.subjects.${row.subjectType}.label`)}
                            {row.subjectId ? ` - ${row.subjectId}` : ""}
                        </span>
                        <span className={cn(settingType.hint, "min-w-0 max-w-full shrink-0 truncate")} title={t("agents.limits.rule", {
                                amount: String(row.amount),
                                metric: row.metric,
                                period: row.period
                            })}>
                            {t("agents.limits.rule", {
                                amount: String(row.amount),
                                metric: row.metric,
                                period: row.period
                            })}
                        </span>
                        <Button
                            variant="ghost"
                            size="icon"
                            disabled={pending}
                            onClick={() => remove(row.id)}
                            aria-label={t("agents.limits.removeLabel")}
                            title={t("agents.limits.remove")}
                        >
                            <Trash2 className="size-4 shrink-0" />
                        </Button>
                    </div>
                ))}

                {adding ? (
                    <AddLimit
                        onCancel={() => setAdding(false)}
                        onSaved={(row) => {
                            setAdding(false);
                            // The same subject, metric and period is one rule, so a
                            // repeat replaces rather than piles up - which is what
                            // the store does too.
                            setRows((was) => [
                                ...was.filter(
                                    (entry) =>
                                        !(
                                            entry.subjectType === row.subjectType &&
                                            entry.subjectId === row.subjectId &&
                                            entry.metric === row.metric &&
                                            entry.period === row.period
                                        )
                                ),
                                row
                            ]);
                        }}
                        onError={setError}
                    />
                ) : null}

                {error ? <p className={settingType.error}>{error}</p> : null}
            </CardBody>
        </Card>
    );
}

function AddLimit({
    onCancel,
    onSaved,
    onError
}: {
    onCancel: () => void;
    onSaved: (row: UsageLimitView) => void;
    onError: (message: string | null) => void;
}) {
    const t = useTranslations("admin");
    const tc = useTranslations("common");
    const [subjectType, setSubjectType] = useState<LimitSubject>("everyone");
    const [subjectId, setSubjectId] = useState("");
    const [metric, setMetric] = useState<LimitMetric>("runs");
    const [period, setPeriod] = useState<LimitPeriod>("day");
    const [amount, setAmount] = useState("50");
    const [pending, startTransition] = useTransition();

    const save = () => {
        onError(null);
        const row = {
            subjectType,
            subjectId: subjectType === "everyone" ? "" : subjectId.trim(),
            metric,
            period,
            amount: Number(amount)
        };
        startTransition(() => {
            void (async () => {
                const result = await runAction(() => saveUsageLimitAction(row), onError);
                // The id is the store's; nothing on screen reads it until the page
                // is next loaded, so a placeholder that cannot collide will do.
                if (result && !result.error) onSaved({ ...row, id: `${Date.now()}` });
            })();
        });
    };

    return (
        <div className="border-border/60 space-y-2 rounded-md border p-2">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Select
                    value={subjectType}
                    onValueChange={(next) => setSubjectType(next as LimitSubject)}
                    options={LIMIT_SUBJECTS.map((slug) => ({
                        value: slug,
                        label: t(`agents.limits.subjects.${slug}.label`)
                    }))}
                />
                {subjectType === "everyone" ? null : (
                    <Input
                        value={subjectId}
                        placeholder={t(`agents.limits.subjects.${subjectType}.placeholder`)}
                        onChange={(event) => setSubjectId(event.target.value)}
                    />
                )}
                <Input value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="50" />
                <Select
                    value={metric}
                    onValueChange={(next) => setMetric(next as LimitMetric)}
                    options={LIMIT_METRICS.map((slug) => ({ value: slug, label: t(`agents.limits.metrics.${slug}`) }))}
                />
                <Select
                    value={period}
                    onValueChange={(next) => setPeriod(next as LimitPeriod)}
                    options={LIMIT_PERIODS.map((slug) => ({ value: slug, label: t(`agents.limits.per.${slug}`) }))}
                />
            </div>

            {NOTED.has(subjectType) ? (
                <p className={settingType.hint}>
                    {t(`agents.limits.subjects.${subjectType as "everyone" | "role" | "group" | "org"}.note`)}
                </p>
            ) : null}

            <div className="flex items-center gap-2">
                <Button size="sm" onClick={save} disabled={pending}>
                    {tc("actions.save")}
                </Button>
                <Button size="sm" variant="ghost" onClick={onCancel} disabled={pending}>
                    {tc("actions.cancel")}
                </Button>
            </div>
        </div>
    );
}
