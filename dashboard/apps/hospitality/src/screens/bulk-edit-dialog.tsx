"use client";

/**
 * One change to the products picked on the menu: move them to a category,
 * mark them sold out or back on at this venue, send them to another printer
 * or station, set their tax class, set their selling hours, or attach and
 * detach shared option sets (Square's modifier sets, Toast's shared modifier
 * groups: one set edited once, every product using it follows). The menu shows
 * the change at once and takes it back if the server refuses it. The products it touches are listed before anything is
 * written; applied, the toast offers Undo, which puts back only what nobody
 * edited since. Prices have their own dialog (catalog-dialogs BulkPriceDialog),
 * opened on the same pick.
 */

import { TOUCH } from "./touch";
import { useState } from "react";
import { Undo2 } from "lucide-react";
import { Field, routeOptions } from "./menu-screen";
import type { MenuView, ProductView } from "../lib/catalog";
import { unwrap, useHospitalityT } from "./i18n";
import { ScheduleField } from "./schedule-field";
import { nextSets } from "../model/modifiers";
import type { Schedule } from "../model/availability";
import { TAX_CLASSES, type TaxClass } from "../model/tax-presets";
import { bulkEditAction, undoBulkEditAction } from "../actions/catalog";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Select, cn, useToast } from "@polaris/ui";

export type BulkEditMode = "move" | "soldOut" | "backOn" | "station" | "tax" | "hours" | "sets";

/** What the menu shows for the picked products until the server answers. */
export type BulkPatch = Partial<Pick<ProductView, "categoryId" | "available" | "station" | "taxClass" | "schedule" | "modifierSets">>;

/** The station choice "each follows its category" (no station of its own): never a route key. */
const FOLLOW = "follow";

/** The tax-class choice "each keeps its own rate" (no class): never a class name. */
const OWN_RATE = "own";

export function BulkEditDialog(props: {
    mode: BulkEditMode;
    menu: MenuView;
    picked: ReadonlySet<string>;
    onClose: () => void;
    onSaved: () => void;
    /** Shows the change on the menu before the server answers; returns what takes it back. */
    onOptimistic?: (ids: readonly string[], patch: BulkPatch | ((product: ProductView) => BulkPatch)) => () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const venue = props.menu.venues.find((v) => v.id === props.menu.venueId) ?? null;
    const products = props.menu.products.filter((p) => props.picked.has(p.id));
    const [categoryId, setCategoryId] = useState("");
    const [taxClass, setTaxClass] = useState<string>(OWN_RATE);
    const [schedule, setSchedule] = useState<Schedule | null>(null);
    const [station, setStation] = useState<string>(FOLLOW);
    const [attach, setAttach] = useState<string[]>([]);
    const [detach, setDetach] = useState<string[]>([]);
    const [pending, setPending] = useState(false);
    const sets = props.menu.modifierSets ?? [];
    const ready =
        !pending && products.length > 0 && (props.mode !== "move" || categoryId !== "") && (props.mode !== "sets" || attach.length + detach.length > 0);
    /** Flips one set in `list`, and takes it off the other list: a set is attached or detached, never both. */
    const toggle = (id: string, list: string[], set: (v: string[]) => void, other: (f: (v: string[]) => string[]) => void) => {
        set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id].slice(0, 10));
        other((v) => v.filter((x) => x !== id));
    };

    const body = () => {
        const ids = products.map((p) => p.id);
        switch (props.mode) {
            case "move":
                return { ids, categoryId };
            case "soldOut":
            case "backOn":
                return { ids, available: props.mode === "backOn", venueId: props.menu.venueId };
            case "station":
                return { ids, station: station === FOLLOW ? null : station };
            case "tax":
                return { ids, taxClass: taxClass === OWN_RATE ? null : (taxClass as TaxClass) };
            case "hours":
                return { ids, schedule };
            case "sets":
                return { ids, attachSets: attach, detachSets: detach };
        }
    };

    const patch = (): BulkPatch | ((product: ProductView) => BulkPatch) => {
        switch (props.mode) {
            case "move":
                return { categoryId };
            case "soldOut":
            case "backOn":
                return { available: props.mode === "backOn" };
            case "station":
                return { station: station === FOLLOW ? null : station };
            case "tax":
                return { taxClass: taxClass === OWN_RATE ? null : (taxClass as TaxClass) };
            case "hours":
                return { schedule };
            case "sets":
                return (p) => ({ modifierSets: nextSets(p.modifierSets ?? [], attach, detach) });
        }
    };

    const undo = (changeId: string) =>
        unwrap(() => undoBulkEditAction({ changeId }), t("errors.saveFailed")).then((answer) => {
            props.onSaved();
            return t("bulkEdit.undone", { count: answer.reverted });
        });

    const apply = () => {
        if (!ready) return;
        setPending(true);
        const request = body();
        const rollback = props.onOptimistic?.(request.ids, patch()) ?? (() => {});
        props.onClose();
        unwrap(() => bulkEditAction(request), t("errors.saveFailed"))
            .then((answer) => {
                props.onSaved();
                toast.show({
                    title: t("bulkEdit.applied", { count: answer.changed }),
                    life: 15_000,
                    actions: [
                        {
                            label: t("bulkEdit.undo"),
                            icon: <Undo2 aria-hidden />,
                            run: () =>
                                undo(answer.changeId).then(
                                    (message) => (toast.show({ title: message }), null),
                                    (caught: Error) => caught.message
                                )
                        }
                    ]
                });
            })
            .catch((caught: Error) => {
                rollback();
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{t(`bulkEdit.title.${props.mode}`)}</DialogTitle>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
                    {props.mode === "move" ? (
                        <Field label={`${t("bulkEdit.category")} *`}>
                            <Select
                                value={categoryId}
                                onValueChange={setCategoryId}
                                placeholder={t("bulkEdit.category")}
                                options={props.menu.categories.map((c) => ({ value: c.id, label: c.name }))}
                            />
                        </Field>
                    ) : null}
                    {props.mode === "station" ? (
                        <Field label={t("bulkEdit.station")}>
                            <Select
                                value={station}
                                onValueChange={setStation}
                                options={[{ value: FOLLOW, label: t("bulkEdit.followCategory") }, ...routeOptions(t, props.menu.stations ?? [], null)]}
                            />
                        </Field>
                    ) : null}
                    {props.mode === "tax" ? (
                        <Field label={t("bulkEdit.taxClass")}>
                            <Select
                                value={taxClass}
                                onValueChange={setTaxClass}
                                options={[
                                    ...TAX_CLASSES.filter((c) => venue?.taxRates?.[c] !== undefined).map((c) => ({ value: c, label: t(`venue.classes.${c}`) })),
                                    { value: OWN_RATE, label: t("bulkEdit.ownRate") }
                                ]}
                            />
                        </Field>
                    ) : null}
                    {props.mode === "hours" ? <ScheduleField value={schedule} onChange={setSchedule} /> : null}
                    {props.mode === "sets" && sets.length === 0 ? <p className="text-sm text-muted-foreground">{t("extras.setsEmpty")}</p> : null}
                    {props.mode === "sets" && sets.length > 0
                        ? ([
                              ["attach", attach, setAttach, setDetach],
                              ["detach", detach, setDetach, setAttach]
                          ] as const).map(([key, list, set, other]) => (
                              <Field key={key} label={t(`bulkEdit.${key}`)}>
                                  <div className="flex flex-wrap gap-2">
                                      {sets.map((s) => {
                                          const on = list.includes(s.id);
                                          return (
                                              <Button
                                                  key={s.id}
                                                  type="button"
                                                  size="sm"
                                                  variant={on ? "primary" : "outline"}
                                                  aria-pressed={on}
                                                  className={cn("min-w-0 max-w-full", TOUCH)}
                                                  title={s.name}
                                                  onClick={() => toggle(s.id, list, set, other)}
                                              >
                                                  <span className="truncate">{s.name}</span>
                                              </Button>
                                          );
                                      })}
                                  </div>
                              </Field>
                          ))
                        : null}
                    {(props.mode === "soldOut" || props.mode === "backOn") && venue ? (
                        <p className="text-sm text-muted-foreground">{t("bulkEdit.venueOnly", { venue: venue.name })}</p>
                    ) : null}
                    <section className="flex min-w-0 flex-col gap-1.5" aria-labelledby="bulk-edit-affects">
                        <h3 id="bulk-edit-affects" className="text-sm font-medium text-foreground">{t("bulkEdit.affects")}</h3>
                        <ul className="flex max-h-64 flex-col divide-y overflow-y-auto rounded-md border">
                            {products.map((p) => (
                                <li key={p.id} className="truncate px-3 py-2 text-sm text-foreground" title={p.name}>
                                    {p.name}
                                </li>
                            ))}
                        </ul>
                    </section>
                </div>
                <DialogFooter className="flex-wrap items-center gap-2">
                    <Button variant="ghost" className={TOUCH} onClick={props.onClose}>
                        {t("actions.cancel")}
                    </Button>
                    <Button aria-disabled={!ready} className={cn(TOUCH, ready ? undefined : "opacity-60")} onClick={apply} data-primary-action>
                        {t("bulkEdit.apply", { count: products.length })}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
