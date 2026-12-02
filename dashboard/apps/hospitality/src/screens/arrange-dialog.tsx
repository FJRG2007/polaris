"use client";

/**
 * The menu put in an order of one's own: the categories, and the products of
 * each one, moved up and down with buttons big enough for a finger. The menu,
 * the order screen and the guest menu show them in that order; a category's
 * products on the order screen keep it unless "best sellers first" is on.
 *
 * Every list touched here is saved together, and only what changed is sent.
 */

import { useState } from "react";
import { TOUCH, TOUCH_ROW } from "./touch";
import type { MenuView } from "../lib/catalog";
import { unwrap, useHospitalityT } from "./i18n";
import { ArrowDown, ArrowUp } from "lucide-react";
import { moveItem, sameOrder } from "../model/arrange";
import { orderCategoriesAction, orderProductsAction } from "../actions/catalog";
import { Button, Checkbox, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Select, cn, settingType, useToast } from "@polaris/ui";

const CATEGORIES = "categories";

export function ArrangeDialog(props: {
    menu: MenuView;
    /** The category chosen on the menu: its products open first. */
    category: string | null;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const { categories, products } = props.menu;
    const startOf = (scope: string): readonly string[] =>
        scope === CATEGORIES ? categories.map((c) => c.id) : products.filter((p) => p.categoryId === scope).map((p) => p.id);
    const [scope, setScope] = useState(props.category && categories.some((c) => c.id === props.category) ? props.category : CATEGORIES);
    /** The lists moved so far, by scope; one not here is as the menu has it. */
    const [orders, setOrders] = useState<Record<string, readonly string[]>>({});
    /** "Best sellers first" changed, by category; one not here is as the menu has it. */
    const [bestFirst, setBestFirst] = useState<Record<string, boolean>>({});
    const [pending, setPending] = useState(false);
    const list = orders[scope] ?? startOf(scope);
    const nameOf = new Map<string, string>([...categories.map((c) => [c.id, c.name] as const), ...products.map((p) => [p.id, p.name] as const)]);
    const handOrderedNow = (id: string) => categories.find((c) => c.id === id)?.handOrdered === true;
    const bestFirstOf = (id: string) => bestFirst[id] ?? !handOrderedNow(id);
    const move = (index: number, delta: number) => {
        const next = moveItem(list, index, delta);
        if (next === list) return;
        setOrders((all) => ({ ...all, [scope]: next }));
        // Putting products in order by hand is asking the order screen to keep it.
        if (scope !== CATEGORIES) setBestFirst((all) => ({ ...all, [scope]: false }));
    };
    const changedCategories = orders[CATEGORIES] && !sameOrder(orders[CATEGORIES], startOf(CATEGORIES)) ? orders[CATEGORIES] : null;
    const changedProducts = categories
        .map((c) => c.id)
        .filter((id) => (orders[id] && !sameOrder(orders[id], startOf(id))) || bestFirstOf(id) === handOrderedNow(id));
    const changed = changedCategories !== null || changedProducts.length > 0;
    const save = async () => {
        if (!changed || pending) return;
        setPending(true);
        try {
            if (changedCategories) await unwrap(() => orderCategoriesAction({ ids: changedCategories }), t("errors.saveFailed"));
            for (const id of changedProducts) {
                await unwrap(() => orderProductsAction({ categoryId: id, ids: orders[id] ?? startOf(id), handOrdered: !bestFirstOf(id) }), t("errors.saveFailed"));
            }
            props.onSaved();
            props.onClose();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
            // Whatever did go through is on the menu now: read it back.
            props.onSaved();
        } finally {
            setPending(false);
        }
    };
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("arrange.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-h-0 flex-1 flex-col gap-3">
                    <Select
                        aria-label={t("arrange.which")}
                        value={scope}
                        onValueChange={setScope}
                        options={[
                            { value: CATEGORIES, label: t("arrange.categories") },
                            ...categories.map((c) => ({ value: c.id, label: t("arrange.productsOf", { name: c.name }) }))
                        ]}
                    />
                    {scope !== CATEGORIES ? (
                        <label className="flex min-w-0 items-start gap-2 text-sm">
                            <Checkbox checked={bestFirstOf(scope)} onChange={(e) => setBestFirst((all) => ({ ...all, [scope]: e.target.checked }))} />
                            <span className="flex min-w-0 flex-col">
                                <span>{t("arrange.bestFirst")}</span>
                                <span className={settingType.hint}>{t("arrange.bestFirstHint")}</span>
                            </span>
                        </label>
                    ) : null}
                    {list.length === 0 ? (
                        <p className="text-sm text-muted-foreground">{t("arrange.empty")}</p>
                    ) : (
                        <ol className="-mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain px-1 pb-1" aria-label={scope === CATEGORIES ? t("arrange.categories") : t("arrange.productsOf", { name: nameOf.get(scope) ?? "" })}>
                            {list.map((id, index) => {
                                const name = nameOf.get(id) ?? "";
                                return (
                                    <li key={id} className={cn("flex min-w-0 items-center gap-2 rounded-md border border-border px-2 py-1", TOUCH_ROW)}>
                                        <span className="w-6 shrink-0 text-end text-xs tabular-nums text-muted-foreground">{index + 1}</span>
                                        <span className="min-w-0 flex-1 truncate text-sm" title={name}>{name}</span>
                                        <Button type="button" variant="ghost" size="icon" className={TOUCH} aria-label={t("arrange.up", { name })} disabled={index === 0} onClick={() => move(index, -1)}>
                                            <ArrowUp aria-hidden />
                                        </Button>
                                        <Button type="button" variant="ghost" size="icon" className={TOUCH} aria-label={t("arrange.down", { name })} disabled={index === list.length - 1} onClick={() => move(index, 1)}>
                                            <ArrowDown aria-hidden />
                                        </Button>
                                    </li>
                                );
                            })}
                        </ol>
                    )}
                </div>
                <DialogFooter className="mt-4 shrink-0">
                    <Button type="button" variant="ghost" onClick={props.onClose}>{t("actions.cancel")}</Button>
                    <Button type="button" data-primary-action aria-disabled={!changed || pending} className={changed ? undefined : "opacity-60"} onClick={save}>
                        {t("actions.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
