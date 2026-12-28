"use client";

/**
 * Categories and the rules that file movements under them. A rule names who,
 * a concept, a word in the description or only an amount, narrowed to a range
 * and to money in or out; rules learned from a category picked by hand are
 * listed with the typed ones and edited the same way. "File again" puts every
 * movement not filed by hand under the rules as they are now.
 */

import { Plus, RefreshCw, Tags } from "lucide-react";
import { useCallback, useState } from "react";
import { hostUi } from "@polaris/app-host/client";
import type { CategoryView, RuleView } from "../model/views";
import { unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { parseCents } from "../model/money";
import { RULE_DIRECTIONS } from "../model/rules";
import { Badge, Button, EmptyState, Input, Select, useToast, cn, removingRow } from "@polaris/ui";
import { CATEGORY_KINDS, RULE_MATCHES, categoryInput, ruleInput } from "../model/schemas";
import { listCategoriesAction, refileAction, removeCategoryAction, removeRuleAction, saveCategoryAction, saveRuleAction } from "../actions/books";

type Data = { categories: CategoryView[]; rules: RuleView[] };

export function CategoriesScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [leaving, setLeaving] = useState<string | null>(null);
    const read = useCallback(async () => {
        const answer = await unwrap(() => listCategoriesAction(), t("errors.readFailed"));
        return { categories: answer.categories, rules: answer.rules };
    }, [t]);
    const data = useFinanceRead<Data>("categories+rules", read);
    const [editing, setEditing] = useState<CategoryView | "new" | null>(null);
    const [editingRule, setEditingRule] = useState<RuleView | "new" | null>(null);
    const [refiling, setRefiling] = useState(false);
    const locale = hostUi.i18nProvider.useLocale();

    /** "12.00 - 50.00, money out": what narrows a rule beyond its text. */
    const ruleLimits = (rule: RuleView) => {
        const number = (cents: number) => new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
        const range =
            rule.minCents !== null && rule.maxCents !== null
                ? `${number(rule.minCents)} - ${number(rule.maxCents)}`
                : rule.minCents !== null
                  ? t("rules.atLeast", { amount: number(rule.minCents) })
                  : rule.maxCents !== null
                    ? t("rules.upTo", { amount: number(rule.maxCents) })
                    : "";
        return [range, rule.direction === "any" ? "" : t(`rules.direction.${rule.direction}`)].filter(Boolean).join(", ");
    };

    const refile = async () => {
        if (refiling) return;
        setRefiling(true);
        try {
            const answer = await unwrap(() => refileAction(), t("errors.saveFailed"));
            toast.show({ title: t("rules.refiled", { count: answer.refiled }) });
            data.refresh();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setRefiling(false);
        }
    };

    // Money: the row stays, dimmed, until the server has dropped it.
    const removeWaiting = async (id: string, next: Data, call: () => Promise<{ ok: boolean }>) => {
        setLeaving(id);
        try {
            await unwrap(call, t("errors.saveFailed"));
            data.replace(next);
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        } finally {
            setLeaving(null);
        }
    };

    const removeCategory = async (category: CategoryView) => {
        await confirm({ title: t("categories.removeTitle", { name: category.name }), description: t("categories.removeBody", { count: category.movements }), confirmLabel: t("actions.remove"), danger: true, run: async () => {
            if (!data.data) return;
            await removeWaiting(
                category.id,
                { categories: data.data.categories.filter((one) => one.id !== category.id), rules: data.data.rules.filter((rule) => rule.categoryId !== category.id) },
                () => removeCategoryAction({ id: category.id })
            );
        } });
    };

    if (!data.data) return data.error ? <ReadFailed message={data.error} retry={data.refresh} /> : <RowsSkeleton />;
    const { categories, rules } = data.data;
    return (
        <div className="flex flex-col gap-6">
            {confirmNode}
            <section className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold">{t("categories.title")}</h2>
                    {manager ? (
                        <Button size="sm" onClick={() => setEditing("new")}>
                            <Plus className="size-4 shrink-0" aria-hidden />
                            {t("categories.new")}
                        </Button>
                    ) : null}
                </div>
                {categories.length === 0 ? (
                    <EmptyState icon={<Tags className="size-6" />} title={t("categories.emptyTitle")} description={t("categories.emptyBody")} />
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {categories.map((category) => (
                            <li key={category.id} inert={leaving === category.id || undefined} className={cn("flex min-w-0 items-center gap-3 px-3 py-2.5", leaving === category.id && removingRow)}>
                                <span className="size-3 shrink-0 rounded-full border" style={category.color ? { backgroundColor: category.color } : undefined} aria-hidden />
                                <span className="min-w-0 flex-1 truncate font-medium" title={category.name}>{category.name}</span>
                                <span className="hidden text-xs text-muted-foreground sm:inline">{t(`categories.kind.${category.kind as (typeof CATEGORY_KINDS)[number]}`)}</span>
                                <span className="text-xs text-muted-foreground">{t("accounts.movements", { count: category.movements })}</span>
                                {manager ? (
                                    <div className="flex shrink-0 gap-1">
                                        <Button variant="ghost" size="sm" onClick={() => setEditing(category)}>{t("actions.edit")}</Button>
                                        <Button variant="ghost" size="sm" onClick={() => void removeCategory(category)}>{t("actions.remove")}</Button>
                                    </div>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            <section className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-2">
                    <h2 className="min-w-0 flex-[1_1_16rem] text-sm font-semibold">{t("rules.title")}</h2>
                    {manager && rules.length ? (
                        <Button className="ms-auto" size="sm" variant="ghost" onClick={() => void refile()} aria-disabled={refiling}>
                            <RefreshCw className={`size-4 shrink-0 ${refiling ? "animate-spin" : ""}`} aria-hidden />
                            {t("rules.refile")}
                        </Button>
                    ) : null}
                    {manager && categories.length ? <Button size="sm" variant="outline" onClick={() => setEditingRule("new")}>{t("rules.new")}</Button> : null}
                </div>
                <p className="text-sm text-muted-foreground">{t("rules.intro")}</p>
                {rules.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("rules.empty")}</p>
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {rules.map((rule) => (
                            <li key={rule.id} inert={leaving === rule.id || undefined} className={cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm", leaving === rule.id && removingRow)}>
                                <span className="w-24 shrink-0 text-xs text-muted-foreground">{t(`rules.match.${rule.matchType}`)}</span>
                                <span className="flex min-w-0 flex-[1_1_16rem] flex-col">
                                    <span className="flex min-w-0 items-center gap-2">
                                        <span className="min-w-0 truncate font-mono" title={rule.matchValue || ruleLimits(rule)}>{rule.matchValue || ruleLimits(rule)}</span>
                                        {rule.origin === "learned" ? <Badge variant="neutral">{t("rules.learned")}</Badge> : null}
                                    </span>
                                    {rule.matchValue && ruleLimits(rule) ? <span className="truncate text-xs text-muted-foreground">{ruleLimits(rule)}</span> : null}
                                </span>
                                <span className="min-w-0 max-w-[12rem] truncate" title={rule.categoryName}>{rule.categoryName}</span>
                                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{t("rules.hits", { count: rule.hits })}</span>
                                {manager ? (
                                    <div className="ms-auto flex shrink-0 gap-1">
                                        <Button variant="ghost" size="sm" onClick={() => setEditingRule(rule)} aria-label={t("actions.editNamed", { name: rule.matchValue || t(`rules.match.${rule.matchType}`) })}>
                                            {t("actions.edit")}
                                        </Button>
                                        <Button variant="ghost" size="sm" onClick={() => void removeWaiting(rule.id, { categories, rules: rules.filter((one) => one.id !== rule.id) }, () => removeRuleAction({ id: rule.id }))}>
                                            {t("actions.remove")}
                                        </Button>
                                    </div>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            {editing ? <CategoryDialog category={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={data.refresh} /> : null}
            {editingRule ? <RuleDialog rule={editingRule === "new" ? null : editingRule} categories={categories} onClose={() => setEditingRule(null)} onSaved={data.refresh} /> : null}
        </div>
    );
}

function CategoryDialog(props: { category: CategoryView | null; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const [name, setName] = useState(props.category?.name ?? "");
    const [kind, setKind] = useState<string>(props.category?.kind ?? "expense");
    const parsed = categoryInput.safeParse({ id: props.category?.id, name, kind, color: props.category?.color ?? "" });
    const unchanged = props.category !== null && name.trim() === props.category.name && kind === props.category.kind;
    return (
        <FormDialog
            title={props.category ? t("categories.edit") : t("categories.new")}
            ready={parsed.success && !unchanged}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => saveCategoryAction(parsed.data), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <Field label={t("categories.name")} required>
                <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} autoFocus />
            </Field>
            <Field label={t("categories.kindLabel")}>
                <Select value={kind} onValueChange={setKind} options={CATEGORY_KINDS.map((value) => ({ value, label: t(`categories.kind.${value}`) }))} />
            </Field>
        </FormDialog>
    );
}

const amountText = (cents: number | null) => (cents === null ? "" : (cents / 100).toFixed(2));

function RuleDialog(props: { rule: RuleView | null; categories: readonly CategoryView[]; onClose: () => void; onSaved: () => void; }) {
    const t = useFinanceT();
    const toast = useToast();
    const start = props.rule;
    const [matchType, setMatchType] = useState<RuleView["matchType"]>(start?.matchType ?? "description");
    const [matchValue, setMatchValue] = useState(start?.matchValue ?? "");
    const [min, setMin] = useState(amountText(start?.minCents ?? null));
    const [max, setMax] = useState(amountText(start?.maxCents ?? null));
    const [direction, setDirection] = useState<RuleView["direction"]>(start?.direction ?? "any");
    const [categoryId, setCategoryId] = useState(start?.categoryId ?? props.categories[0]?.id ?? "");
    const bound = (raw: string) => (raw.trim() ? parseCents(raw) : null);
    const minCents = bound(min);
    const maxCents = bound(max);
    const badMin = min.trim() !== "" && (minCents === null || minCents < 0);
    const badMax = max.trim() !== "" && (maxCents === null || maxCents < 0);
    const parsed = ruleInput.safeParse({ id: start?.id, matchType, matchValue, minCents, maxCents, direction, categoryId });
    const issue = (path: string) => (parsed.success ? null : parsed.error.issues.find((one) => one.path[0] === path)?.message ?? null);
    const rangeError = issue("maxCents") === "rules.invalid.range" ? t("rules.invalid.range") : null;
    const unchanged =
        start !== null &&
        matchType === start.matchType &&
        matchValue.trim() === start.matchValue &&
        minCents === start.minCents &&
        maxCents === start.maxCents &&
        direction === start.direction &&
        categoryId === start.categoryId &&
        start.origin === "typed";
    return (
        <FormDialog
            title={start ? t("rules.edit") : t("rules.new")}
            ready={parsed.success && !badMin && !badMax && !unchanged}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                const answer = await unwrap(() => saveRuleAction(parsed.data), t("errors.saveFailed"));
                if (answer.refiled > 0) toast.show({ title: t("rules.refiled", { count: answer.refiled }) });
                props.onSaved();
            }}
        >
            {start?.origin === "learned" ? <p className="text-sm text-muted-foreground">{t("rules.learnedHint")}</p> : null}
            <Field label={t("rules.matchLabel")}>
                <Select value={matchType} onValueChange={(value) => setMatchType(value as RuleView["matchType"])} options={RULE_MATCHES.map((value) => ({ value, label: t(`rules.match.${value}`) }))} />
            </Field>
            {matchType !== "amount" ? (
                <Field label={t("rules.value")} required>
                    <Input value={matchValue} onChange={(event) => setMatchValue(event.target.value)} maxLength={120} autoFocus placeholder={t(`rules.placeholder.${matchType}`)} />
                </Field>
            ) : null}
            <div className="flex min-w-0 flex-wrap gap-2">
                <div className="min-w-0 flex-1">
                    <Field label={t("rules.min")} required={matchType === "amount" && !max.trim()} error={badMin ? t("errors.amount") : null}>
                        <Input value={min} onChange={(event) => setMin(event.target.value)} inputMode="decimal" />
                    </Field>
                </div>
                <div className="min-w-0 flex-1">
                    <Field label={t("rules.max")} required={matchType === "amount" && !min.trim()} error={badMax ? t("errors.amount") : rangeError}>
                        <Input value={max} onChange={(event) => setMax(event.target.value)} inputMode="decimal" />
                    </Field>
                </div>
            </div>
            <Field label={t("rules.directionLabel")}>
                <Select value={direction} onValueChange={(value) => setDirection(value as RuleView["direction"])} options={RULE_DIRECTIONS.map((value) => ({ value, label: t(`rules.direction.${value}`) }))} />
            </Field>
            <Field label={t("movements.category")} required>
                <Select value={categoryId} onValueChange={setCategoryId} options={props.categories.map((one) => ({ value: one.id, label: one.name }))} />
            </Field>
        </FormDialog>
    );
}
