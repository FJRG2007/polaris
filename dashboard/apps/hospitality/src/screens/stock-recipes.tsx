"use client";

/**
 * Recipes (escandallos): what a dish uses of the stock, and what that costs
 * against its price. The overview lists every product with its cost and
 * margin, searched on the server; a row opens the recipe. The product dialog
 * shows the same cost and margin as the price is typed, and opens the same
 * editor. An option of the product (a size, an extra) can have its own recipe,
 * added on top of the dish's whenever it is chosen.
 */

import { ChefHat, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, EmptyState, Input, Select, Skeleton, cn, settingType, useToast } from "@polaris/ui";
import { TOUCH } from "./touch";
import { LoadFailed } from "./states";
import { Field } from "./menu-screen";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { ItemPicker, QuantityField, typedBase, useQuantity } from "./stock-shared";
import { readRecipeAction, readRecipeCostsAction, saveRecipeAction } from "../actions/stock";
import { marginBp, recipeCost } from "../model/stock";
import { fromBase, unitFactor, type StockUnit } from "../model/stock-units";
import type { RecipeCostRow, RecipeView, StockVenue } from "../lib/stock";

export function RecipesSection({ venueId }: { venueId: string | null }) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const [q, setQ] = useState("");
    const [view, setView] = useState<{ venue: StockVenue; rows: RecipeCostRow[]; more: boolean } | null | undefined>(undefined);
    const [failed, setFailed] = useState<string | null>(null);
    const [open, setOpen] = useState<string | null>(null);
    const asked = useRef(0);
    const load = useCallback(() => {
        const ticket = ++asked.current;
        unwrap(() => readRecipeCostsAction({ venueId, q, take: 200 }), t("errors.loadFailed"))
            .then((answer) => ticket === asked.current && (setFailed(null), setView(answer.view)))
            .catch((caught: Error) => ticket === asked.current && setFailed(caught.message));
    }, [venueId, q, t]);
    useEffect(() => {
        const timer = setTimeout(load, q ? 250 : 0);
        return () => clearTimeout(timer);
    }, [load, q]);
    if (failed && view === undefined) return <LoadFailed message={failed} onRetry={load} />;
    if (view === null) return <EmptyState title={t("stock.noVenue")} description={t("stock.noVenueHint")} />;
    const money = (cents: number) => format.money(cents, view?.venue.currency ?? "EUR");
    return (
        <section className="flex min-w-0 flex-col gap-4" aria-label={t("stock.section.recipes")}>
            <header className="min-w-0">
                <h2 className="truncate text-lg font-semibold">{t("stock.recipes.title")}</h2>
                <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.recipes.hint")}</p>
            </header>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("stock.recipes.search")} aria-label={t("stock.recipes.search")} />
            {view === undefined ? (
                <div className="flex flex-col gap-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
            ) : view.rows.length === 0 ? (
                <EmptyState title={t("stock.recipes.none")} />
            ) : (
                <div className="min-w-0 overflow-x-auto rounded-lg border">
                    <table className="w-full min-w-[28rem] text-sm">
                        <thead className="bg-muted/50 text-start text-muted-foreground">
                            <tr>
                                <th className="px-3 py-2 text-start font-medium">{t("stock.recipes.product")}</th>
                                <th className="px-3 py-2 text-end font-medium">{t("stock.recipes.price")}</th>
                                <th className="px-3 py-2 text-end font-medium">{t("stock.recipes.cost")}</th>
                                <th className="px-3 py-2 text-end font-medium">{t("stock.recipes.margin")}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y">
                            {view.rows.map((row) => (
                                <tr key={row.productId} className="cursor-pointer hover:bg-muted/40" onClick={() => setOpen(row.productId)}>
                                    <td className="max-w-0 px-3 py-2">
                                        <button type="button" className="block w-full truncate text-start font-medium" title={row.name} onClick={() => setOpen(row.productId)}>{row.name}</button>
                                        <span className={cn(settingType.small, "block truncate text-muted-foreground")}>{row.category}</span>
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-2 text-end tabular-nums">{money(row.price)}</td>
                                    <td className="whitespace-nowrap px-3 py-2 text-end tabular-nums">{row.cost === null ? <span className="text-muted-foreground">{t("stock.recipes.noRecipe")}</span> : money(row.cost)}</td>
                                    <td className={cn("whitespace-nowrap px-3 py-2 text-end tabular-nums", row.margin !== null && row.margin < 6000 && "text-amber-700 dark:text-amber-400")}>{row.margin === null ? "" : format.rate(row.margin)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {view?.more ? <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.more")}</p> : null}
            {open ? <RecipeDialog productId={open} venueId={view?.venue.id ?? venueId} onClose={() => setOpen(null)} onSaved={load} /> : null}
        </section>
    );
}

interface DraftRow {
    readonly key: string;
    readonly itemId: string;
    readonly name: string;
    readonly itemUnit: StockUnit;
    readonly cost: number;
    readonly unit: StockUnit;
    readonly amount: string;
}

function draftOf(recipe: RecipeView, optionId: string, format: ReturnType<typeof useHospitalityFormat>): DraftRow[] {
    return (recipe.rows[optionId] ?? []).map((r) => ({
        key: r.itemId,
        itemId: r.itemId,
        name: r.name,
        itemUnit: r.itemUnit,
        cost: r.cost,
        unit: r.unit,
        amount: format.number(fromBase(r.quantity, r.unit), { maximumFractionDigits: 3, useGrouping: false })
    }));
}

/** A recipe's rows priced as typed, in cents; null while a quantity is unreadable. */
function draftCost(rows: readonly DraftRow[]): number | null {
    const priced = rows.map((r) => ({ quantity: typedBase(r.amount, r.unit), unit: r.itemUnit, cost: r.cost }));
    if (priced.some((r) => r.quantity === null || r.quantity <= 0)) return null;
    return recipeCost(priced.map((r) => ({ quantity: r.quantity!, unit: r.unit, cost: r.cost })));
}

/** The recipe of one product: the dish's own rows, or one option's, with its cost and margin as typed. */
export function RecipeDialog(props: { productId: string; venueId: string | null; onClose: () => void; onSaved?: () => void; price?: number; taxRateBp?: number }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const qty = useQuantity();
    const [recipe, setRecipe] = useState<RecipeView | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [optionId, setOptionId] = useState("");
    const [rows, setRows] = useState<DraftRow[]>([]);
    const [saving, setSaving] = useState(false);
    const load = useCallback(() => {
        unwrap(() => readRecipeAction({ productId: props.productId, venueId: props.venueId }), t("errors.loadFailed"))
            .then((answer) => setRecipe(answer.recipe))
            .catch((caught: Error) => setFailed(caught.message));
    }, [props.productId, props.venueId, t]);
    useEffect(load, [load]);
    useEffect(() => {
        if (recipe) setRows(draftOf(recipe, optionId, format));
    }, [recipe, optionId, format]);
    const cost = draftCost(rows);
    const price = props.price ?? recipe?.product.price ?? 0;
    const taxRateBp = props.taxRateBp ?? recipe?.product.taxRateBp ?? 0;
    const dishCost = optionId === "" ? cost : recipe ? recipe.cost : null;
    const margin = dishCost === null || !recipe ? null : marginBp(price, taxRateBp, recipe.taxIncluded, dishCost);
    const save = () => {
        if (cost === null) return;
        setSaving(true);
        unwrap(
            () => saveRecipeAction({ productId: props.productId, optionId, rows: rows.map((r) => ({ itemId: r.itemId, quantity: typedBase(r.amount, r.unit) ?? 0, unit: r.unit })) }),
            t("errors.saveFailed")
        )
            .then(() => {
                load();
                props.onSaved?.();
                toast.show({ title: t("stock.recipes.saved") });
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setSaving(false));
    };
    const money = (cents: number) => format.money(cents, recipe?.currency ?? "EUR");
    return (
        <Dialog open onOpenChange={(o) => !o && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{recipe ? t("stock.recipes.titleOf", { name: recipe.product.name }) : t("stock.recipes.title")}</DialogTitle>
                </DialogHeader>
                <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-1 pb-1">
                    {failed ? <p role="alert" className="text-sm text-destructive">{failed}</p> : !recipe ? <Skeleton className="h-32 w-full" /> : (
                        <>
                            <div className="grid grid-cols-3 gap-2 text-sm">
                                <Figure label={t("stock.recipes.price")} value={money(price)} />
                                <Figure label={t("stock.recipes.cost")} value={dishCost === null ? "" : money(dishCost)} />
                                <Figure label={t("stock.recipes.margin")} value={margin === null ? "" : format.rate(margin)} />
                            </div>
                            {recipe.options.length > 0 ? (
                                <Field label={t("stock.recipes.for")}>
                                    <Select value={optionId} onValueChange={setOptionId} options={[{ value: "", label: t("stock.recipes.dish") }, ...recipe.options.map((o) => ({ value: o.id, label: t("stock.recipes.option", { name: o.name }) }))]} />
                                </Field>
                            ) : null}
                            {optionId === "" && rows.length === 0 && recipe.resale ? (
                                <p className="rounded-lg border p-3 text-sm">{t("stock.recipes.resale", { name: recipe.resale.name, amount: qty(unitFactor(recipe.resale.unit), recipe.resale.unit) })}</p>
                            ) : null}
                            {optionId !== "" ? <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.recipes.optionHint")}</p> : null}
                            <ul className="flex flex-col gap-2">
                                {rows.map((row, index) => (
                                    <li key={row.key} className="flex min-w-0 items-center gap-2">
                                        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={row.name}>{row.name}</span>
                                        <div className="w-40 shrink-0">
                                            <QuantityField
                                                value={row.amount}
                                                onChange={(amount) => setRows(rows.map((r, i) => (i === index ? { ...r, amount } : r)))}
                                                unit={row.unit}
                                                onUnit={(unit) => setRows(rows.map((r, i) => (i === index ? { ...r, unit } : r)))}
                                                itemUnit={row.itemUnit}
                                                label={t("stock.recipes.quantityOf", { name: row.name })}
                                            />
                                        </div>
                                        <Button type="button" variant="ghost" className={TOUCH} onClick={() => setRows(rows.filter((_, i) => i !== index))} aria-label={t("stock.recipes.remove", { name: row.name })} title={t("stock.recipes.remove", { name: row.name })}>
                                            <Trash2 aria-hidden />
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                            <ItemPicker
                                value=""
                                exclude={rows.map((r) => r.itemId)}
                                label={t("stock.recipes.add")}
                                onPick={(item) => setRows([...rows, { key: item.id, itemId: item.id, name: item.name, itemUnit: item.unit, cost: item.cost, unit: item.unit === "kg" ? "g" : item.unit === "l" ? "ml" : item.unit, amount: "" }])}
                            />
                            {cost === null && rows.length > 0 ? <p role="alert" className="text-sm text-destructive">{t("stock.recipes.badQuantity")}</p> : null}
                        </>
                    )}
                </div>
                <DialogFooter className="mt-4 shrink-0">
                    <Button type="button" variant="ghost" onClick={props.onClose}>{t("actions.close")}</Button>
                    <Button type="button" data-primary-action disabled={!recipe || cost === null || saving} onClick={save}>
                        {t("stock.recipes.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function Figure({ label, value }: { label: string; value: string }) {
    return (
        <div className="min-w-0 rounded-lg border p-2">
            <p className={cn(settingType.small, "truncate text-muted-foreground")}>{label}</p>
            <p className="truncate font-semibold tabular-nums">{value}</p>
        </div>
    );
}

/**
 * The recipe's cost and margin in the product dialog, against the price as it
 * is typed, and the way into the recipe. A product not saved yet says to save
 * it first.
 */
export function RecipeField(props: { productId: string | null; price: number | null; taxRateBp: number }) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const [recipe, setRecipe] = useState<RecipeView | null>(null);
    const [open, setOpen] = useState(false);
    const venueId = chosenVenue();
    const load = useCallback(() => {
        if (!props.productId) return;
        unwrap(() => readRecipeAction({ productId: props.productId, venueId }), t("errors.loadFailed"))
            .then((answer) => setRecipe(answer.recipe))
            .catch(() => setRecipe(null));
    }, [props.productId, venueId, t]);
    useEffect(load, [load]);
    const margin = useMemo(() => (recipe && props.price !== null && (recipe.rows[""]?.length || recipe.resale) ? marginBp(props.price, props.taxRateBp, recipe.taxIncluded, recipe.cost) : null), [recipe, props.price, props.taxRateBp]);
    const has = Boolean(recipe && ((recipe.rows[""]?.length ?? 0) > 0 || recipe.resale));
    return (
        <section className="flex min-w-0 flex-col gap-2 rounded-lg border p-3" aria-label={t("stock.recipes.field")}>
            <div className="flex min-w-0 items-center gap-2">
                <ChefHat aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{t("stock.recipes.field")}</span>
                {props.productId ? (
                    <Button type="button" variant="outline" className={TOUCH} onClick={() => setOpen(true)}>{has ? t("stock.recipes.edit") : t("stock.recipes.addRecipe")}</Button>
                ) : null}
            </div>
            {!props.productId ? (
                <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.recipes.saveFirst")}</p>
            ) : has && recipe ? (
                <p className="text-sm tabular-nums">{t("stock.recipes.summary", { cost: format.money(recipe.cost, recipe.currency), margin: margin === null ? "-" : format.rate(margin) })}</p>
            ) : (
                <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.recipes.noneYet")}</p>
            )}
            {open && props.productId ? <RecipeDialog productId={props.productId} venueId={venueId} price={props.price ?? undefined} taxRateBp={props.taxRateBp} onClose={() => setOpen(false)} onSaved={load} /> : null}
        </section>
    );
}
