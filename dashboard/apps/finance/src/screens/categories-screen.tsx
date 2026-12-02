"use client";

/**
 * Categories and the rules that file movements under them. A rule names a
 * merchant or a word of the concept; saving the same text again moves it.
 */

import { Plus, Tags } from "lucide-react";
import { useCallback, useState } from "react";
import { hostUi } from "@polaris/app-host/client";
import type { CategoryView, RuleView } from "../model/views";
import { unwrap, useFinanceRead, useFinanceT } from "./i18n";
import { Field, FormDialog, ReadFailed, RowsSkeleton } from "./parts";
import { Button, EmptyState, Input, Select, useToast } from "@polaris/ui";
import { CATEGORY_KINDS, RULE_MATCHES, categoryInput, ruleInput } from "../model/schemas";
import { listCategoriesAction, removeCategoryAction, removeRuleAction, saveCategoryAction, saveRuleAction } from "../actions/books";

type Data = { categories: CategoryView[]; rules: RuleView[] };

export function CategoriesScreen({ manager }: { manager: boolean }) {
    const t = useFinanceT();
    const toast = useToast();
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const read = useCallback(async () => {
        const answer = await unwrap(() => listCategoriesAction(), t("errors.readFailed"));
        return { categories: answer.categories, rules: answer.rules };
    }, [t]);
    const data = useFinanceRead<Data>("categories+rules", read);
    const [editing, setEditing] = useState<CategoryView | "new" | null>(null);
    const [addingRule, setAddingRule] = useState(false);

    const removeOptimistic = async (next: Data, call: () => Promise<{ ok: boolean }>) => {
        if (!data.data) return;
        const before = data.data;
        data.replace(next);
        try {
            await unwrap(call, t("errors.saveFailed"));
        } catch (caught) {
            data.replace(before);
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
        }
    };

    const removeCategory = async (category: CategoryView) => {
        const ok = await confirm({ title: t("categories.removeTitle", { name: category.name }), description: t("categories.removeBody", { count: category.movements }), confirmLabel: t("actions.remove"), danger: true });
        if (!ok || !data.data) return;
        await removeOptimistic(
            { categories: data.data.categories.filter((one) => one.id !== category.id), rules: data.data.rules.filter((rule) => rule.categoryId !== category.id) },
            () => removeCategoryAction({ id: category.id })
        );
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
                            <li key={category.id} className="flex min-w-0 items-center gap-3 px-3 py-2.5">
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
                <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold">{t("rules.title")}</h2>
                    {manager && categories.length ? <Button size="sm" variant="outline" onClick={() => setAddingRule(true)}>{t("rules.new")}</Button> : null}
                </div>
                {rules.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("rules.empty")}</p>
                ) : (
                    <ul className="flex flex-col divide-y rounded-lg border">
                        {rules.map((rule) => (
                            <li key={rule.id} className="flex min-w-0 items-center gap-3 px-3 py-2.5 text-sm">
                                <span className="shrink-0 text-xs text-muted-foreground">{t(`rules.match.${rule.matchType}`)}</span>
                                <span className="min-w-0 flex-1 truncate font-mono" title={rule.matchValue}>{rule.matchValue}</span>
                                <span className="min-w-0 truncate" title={rule.categoryName}>{rule.categoryName}</span>
                                {manager ? (
                                    <Button variant="ghost" size="sm" onClick={() => void removeOptimistic({ categories, rules: rules.filter((one) => one.id !== rule.id) }, () => removeRuleAction({ id: rule.id }))}>
                                        {t("actions.remove")}
                                    </Button>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </section>
            {editing ? <CategoryDialog category={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={data.refresh} /> : null}
            {addingRule ? <RuleDialog categories={categories} onClose={() => setAddingRule(false)} onSaved={data.refresh} /> : null}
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

function RuleDialog(props: { categories: readonly CategoryView[]; onClose: () => void; onSaved: () => void }) {
    const t = useFinanceT();
    const [matchType, setMatchType] = useState<string>("concept");
    const [matchValue, setMatchValue] = useState("");
    const [categoryId, setCategoryId] = useState(props.categories[0]?.id ?? "");
    const parsed = ruleInput.safeParse({ matchType, matchValue, categoryId });
    return (
        <FormDialog
            title={t("rules.new")}
            ready={parsed.success}
            onClose={props.onClose}
            submit={async () => {
                if (!parsed.success) return;
                await unwrap(() => saveRuleAction(parsed.data), t("errors.saveFailed"));
                props.onSaved();
            }}
        >
            <Field label={t("rules.matchLabel")}>
                <Select value={matchType} onValueChange={setMatchType} options={RULE_MATCHES.map((value) => ({ value, label: t(`rules.match.${value}`) }))} />
            </Field>
            <Field label={t("rules.value")} required>
                <Input value={matchValue} onChange={(event) => setMatchValue(event.target.value)} maxLength={120} autoFocus />
            </Field>
            <Field label={t("movements.category")} required>
                <Select value={categoryId} onValueChange={setCategoryId} options={props.categories.map((one) => ({ value: one.id, label: one.name }))} />
            </Field>
        </FormDialog>
    );
}
