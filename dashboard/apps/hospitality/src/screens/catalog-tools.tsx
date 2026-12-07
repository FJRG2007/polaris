"use client";

/**
 * Two menu tools opened from the menu's "...":
 *
 * - Duplicates: the products that are the same beyond doubt
 *   (model/duplicates duplicateGroups - same code, or same name, category and
 *   price), each group with the product to keep and Merge, or Keep both.
 *   Nothing is merged on its own; "Keep both" is remembered on this browser.
 * - Copy to another venue: one venue's own prices and sold-out marks copied to
 *   another, previewed product by product, applied together, with Undo.
 */

import { TOUCH } from "./touch";
import { Field } from "./menu-screen";
import type { MenuView } from "../lib/catalog";
import { ArrowRight, Undo2 } from "lucide-react";
import { unwrap, useHospitalityT } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import type { VenueCopyRow } from "../lib/catalog-tools";
import { duplicateGroups, groupKey, type DuplicateGroup } from "../model/duplicates";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Select, cn, useToast } from "@polaris/ui";
import { applyVenueCopyAction, mergeProductsAction, previewVenueCopyAction, undoVenueCopyAction } from "../actions/catalog";

type Money = (cents: number) => string;

const KEPT_KEY = "hospitality:duplicates-kept";

function readKept(): Set<string> {
    try {
        const raw = window.localStorage.getItem(KEPT_KEY);
        return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
        return new Set();
    }
}

/** The groups the menu holds that nobody chose to keep apart. */
export function useDuplicateGroups(menu: MenuView | null) {
    const [kept, setKept] = useState<Set<string>>(() => new Set());
    useEffect(() => setKept(readKept()), []);
    const groups = useMemo(
        () => (menu ? duplicateGroups(menu.products.map((p) => ({ ...p, price: p.menuPrice }))).filter((g) => !kept.has(groupKey(g))) : []),
        [menu, kept]
    );
    const keepBoth = (group: DuplicateGroup) => {
        const next = new Set(kept).add(groupKey(group));
        setKept(next);
        try {
            window.localStorage.setItem(KEPT_KEY, JSON.stringify([...next].slice(-500)));
        } catch {
            // Not remembered: the group is offered again next time.
        }
    };
    return { groups, keepBoth };
}

export function DuplicatesDialog(props: { menu: MenuView; money: Money; onClose: () => void; onSaved: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const { groups, keepBoth } = useDuplicateGroups(props.menu);
    const [keep, setKeep] = useState<Record<string, string>>({});
    const [pending, setPending] = useState<string | null>(null);
    const categoryName = new Map(props.menu.categories.map((c) => [c.id, c.name]));

    const merge = async (group: DuplicateGroup) => {
        const key = groupKey(group);
        const keepId = keep[key] ?? group.products[0]!.id;
        setPending(key);
        try {
            for (const p of group.products) {
                if (p.id !== keepId) await unwrap(() => mergeProductsAction({ keepId, dropId: p.id }), t("errors.saveFailed"));
            }
            toast.show({ title: t("duplicates.merged", { name: group.products[0]!.name }) });
            props.onSaved();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
            props.onSaved();
        } finally {
            setPending(null);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("duplicates.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
                    <p className="text-sm text-muted-foreground">{t("duplicates.hint")}</p>
                    {groups.length === 0 ? (
                        <p className="rounded-md border border-dashed p-3 text-sm text-foreground">{t("duplicates.none")}</p>
                    ) : (
                        groups.map((group) => {
                            const key = groupKey(group);
                            const chosen = keep[key] ?? group.products[0]!.id;
                            return (
                                <section key={key} className="flex min-w-0 flex-col gap-2 rounded-md border p-3" data-duplicate-group={key}>
                                    <h3 className="text-sm font-medium text-foreground">{t(`duplicates.reason.${group.reason}`)}</h3>
                                    <div className="flex flex-col gap-1.5" role="radiogroup" aria-label={t("duplicates.keep")}>
                                        {group.products.map((p) => (
                                            <button
                                                key={p.id}
                                                type="button"
                                                role="radio"
                                                aria-checked={chosen === p.id}
                                                onClick={() => setKeep({ ...keep, [key]: p.id })}
                                                className={cn(
                                                    "flex min-w-0 items-center gap-3 rounded-md border px-3 py-2 text-start text-sm text-foreground",
                                                    TOUCH,
                                                    chosen === p.id ? "border-primary bg-primary/10" : "bg-background"
                                                )}
                                            >
                                                <span className="min-w-0 flex-1 truncate font-medium" title={p.name}>{p.name}</span>
                                                <span className="shrink-0 truncate text-xs text-muted-foreground">{categoryName.get(p.categoryId) ?? ""}</span>
                                                {p.sku ? <span className="shrink-0 text-xs text-muted-foreground">{p.sku}</span> : null}
                                                <span className="shrink-0 tabular-nums">{props.money(p.price)}</span>
                                                {chosen === p.id ? <span className="shrink-0 text-xs font-semibold">{t("duplicates.kept")}</span> : null}
                                            </button>
                                        ))}
                                    </div>
                                    <div className="flex flex-wrap justify-end gap-2">
                                        <Button variant="ghost" className={TOUCH} onClick={() => keepBoth(group)}>{t("duplicates.keepBoth")}</Button>
                                        <Button className={TOUCH} aria-disabled={pending !== null} onClick={() => pending === null && void merge(group)}>
                                            {t("duplicates.merge", { count: group.products.length - 1 })}
                                        </Button>
                                    </div>
                                </section>
                            );
                        })
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}

export function VenueCopyDialog(props: { menu: MenuView; money: Money; onClose: () => void; onSaved: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const venues = props.menu.venues;
    const [sourceId, setSourceId] = useState(props.menu.venueId ?? "");
    const [targetId, setTargetId] = useState("");
    const [rows, setRows] = useState<VenueCopyRow[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [pending, setPending] = useState(false);

    useEffect(() => {
        setRows(null);
        setFailed(null);
        if (!sourceId || !targetId || sourceId === targetId) return;
        let live = true;
        unwrap(() => previewVenueCopyAction({ sourceId, targetId }), t("errors.loadFailed"))
            .then((answer) => live && setRows(answer.rows))
            .catch((caught: Error) => live && setFailed(caught.message));
        return () => {
            live = false;
        };
    }, [sourceId, targetId, t]);

    const price = (cents: number | null) => (cents === null ? t("venueCopy.menuPrice") : props.money(cents));
    const ready = !pending && rows !== null && rows.length > 0;
    const apply = () => {
        if (!ready || !rows) return;
        setPending(true);
        unwrap(() => applyVenueCopyAction({ sourceId, targetId, seen: rows }), t("errors.saveFailed"))
            .then((answer) => {
                props.onSaved();
                props.onClose();
                const changeId = answer.changeId;
                toast.show({
                    title: t("venueCopy.done", { count: answer.changed }),
                    life: 15_000,
                    actions: changeId
                        ? [
                              {
                                  label: t("bulkEdit.undo"),
                                  icon: <Undo2 aria-hidden />,
                                  run: () =>
                                      unwrap(() => undoVenueCopyAction({ changeId }), t("errors.saveFailed")).then(
                                          (undone) => (props.onSaved(), toast.show({ title: t("bulkEdit.undone", { count: undone.reverted }) }), null),
                                          (caught: Error) => caught.message
                                      )
                              }
                          ]
                        : undefined
                });
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setPending(false));
    };

    const options = venues.map((v) => ({ value: v.id, label: v.name }));
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("venueCopy.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
                    <p className="text-sm text-muted-foreground">{t("venueCopy.hint")}</p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field label={`${t("venueCopy.from")} *`}>
                            <Select value={sourceId} onValueChange={setSourceId} options={options} placeholder={t("venueCopy.from")} />
                        </Field>
                        <Field label={`${t("venueCopy.to")} *`}>
                            <Select value={targetId} onValueChange={setTargetId} options={options.filter((o) => o.value !== sourceId)} placeholder={t("venueCopy.to")} />
                        </Field>
                    </div>
                    {failed ? <p className="text-sm text-danger-ink">{failed}</p> : null}
                    {rows === null ? null : rows.length === 0 ? (
                        <p className="rounded-md border border-dashed p-3 text-sm text-foreground">{t("venueCopy.same")}</p>
                    ) : (
                        <ul className="flex flex-col divide-y rounded-md border" aria-label={t("prices.preview")}>
                            {rows.map((r) => (
                                <li key={r.productId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm text-foreground">
                                    <span className="min-w-0 flex-1 truncate" title={r.name}>{r.name}</span>
                                    {r.fromPrice !== r.toPrice ? (
                                        <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                                            <span className="line-through decoration-1">{price(r.fromPrice)}</span>
                                            <ArrowRight aria-label={t("prices.becomes")} className="size-3.5" />
                                            <span className="font-semibold">{price(r.toPrice)}</span>
                                        </span>
                                    ) : null}
                                    {r.fromAvailable !== r.toAvailable ? (
                                        <span className="shrink-0 text-xs font-semibold">{r.toAvailable ? t("menu.backOn") : t("menu.soldOut")}</span>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                <DialogFooter className="flex-wrap items-center gap-2">
                    <Button variant="ghost" className={TOUCH} onClick={props.onClose}>{t("actions.cancel")}</Button>
                    <Button aria-disabled={!ready} className={cn(TOUCH, ready ? undefined : "opacity-60")} onClick={apply} data-primary-action>
                        {t("venueCopy.apply", { count: rows?.length ?? 0 })}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
