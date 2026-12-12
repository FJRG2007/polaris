"use client";

/**
 * Taking a set menu at the table: one course at a time - primeros, segundos,
 * postre - with big dish buttons a thumb can hit on a handheld, each dish's
 * supplement on it, a sold-out dish shown and not choosable, and a dish the
 * guests cannot eat marked. A course that takes one dish moves on by itself
 * once it is chosen; a dish with its own options ("al punto") shows them under
 * the dishes. Add stays off until every course has its choice, exactly as the
 * server will check it.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH } from "./touch";
import { useState } from "react";
import { useHospitalityT } from "./i18n";
import { ClashMark } from "./allergy-banner";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { allergenClash, type Allergen } from "../model/allergens";
import { toggleModifier } from "../model/modifiers";
import type { ProductView } from "../lib/catalog";
import {
    chooseSet,
    courseDone,
    offeredOn,
    openCourse,
    pickedIn,
    togglePick,
    type SetDish,
    type SetMenu,
    type SetPick
} from "../model/set-menus";
import { unitWithModifiers } from "../model/pricing";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input, cn } from "@polaris/ui";

/** A dish of the menu as the picker and the server's check read it. */
export function dishFrom(product: ProductView | undefined): SetDish | undefined {
    if (!product) return undefined;
    return {
        id: product.id,
        name: product.name,
        available: product.available,
        station: product.station ?? "",
        modifiers: product.modifiers
    };
}

export function SetMenuDialog(props: {
    product: ProductView & { readonly setMenu: SetMenu };
    /** The whole menu: the dishes are found in it by id. */
    products: readonly ProductView[];
    picks: readonly SetPick[];
    note: string;
    /** The set menu's price where the check is (the area's own, else the venue's). */
    price: number;
    /** What the guests said they cannot eat. */
    allergies: readonly Allergen[];
    money: (cents: number) => string;
    onClose: () => void;
    onConfirm: (picks: SetPick[], note: string) => void;
}) {
    const t = useHospitalityT();
    const menu = props.product.setMenu;
    const byId = new Map(props.products.map((p) => [p.id, p]));
    const [picks, setPicks] = useState<SetPick[]>([...props.picks]);
    const [note, setNote] = useState(props.note);
    const [step, setStep] = useState(() => openCourse(menu, props.picks) ?? 0);
    const course = menu.courses[Math.min(step, menu.courses.length - 1)]!;
    const choice = chooseSet(menu, picks, (id) => dishFrom(byId.get(id)));
    const last = step >= menu.courses.length - 1;
    // Dishes deleted from the menu since the set menu was made are not offered.
    // Nor a dish of another day, on a menu that changes dishes by day.
    const today = new Date().getDay();
    const offered = course.options.flatMap((o) => {
        const dish = byId.get(o.productId);
        return dish && offeredOn(o.days, today) ? [{ dish, supplement: o.supplement }] : [];
    });
    const chosenHere = picks.filter((p) => p.courseId === course.id);
    const tap = (productId: string) => {
        const next = togglePick(menu, picks, course.id, productId, () => randomUuid());
        setPicks(next);
        // One dish to choose and nothing more to ask about it: on to the next course.
        const dish = byId.get(productId);
        const added = next.some((p) => p.courseId === course.id && p.productId === productId);
        if (
            added &&
            course.picks === 1 &&
            !last &&
            (dish?.modifiers.length ?? 0) === 0 &&
            courseDone(course, next)
        )
            setStep(step + 1);
    };
    const total = unitWithModifiers({
        unitPrice: props.price,
        modifiers: choice.ok ? choice.supplements : []
    });
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[95dvh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="truncate" title={props.product.name}>
                        {props.product.name}
                    </DialogTitle>
                </DialogHeader>
                {/* The courses as steps: done ones ticked, any of them a tap away. */}
                <ol
                    className="flex min-w-0 shrink-0 gap-1 overflow-x-auto pb-1"
                    aria-label={t("setMenu.courses")}
                >
                    {menu.courses.map((c, index) => {
                        const done =
                            courseDone(c, picks) && (pickedIn(picks, c.id) > 0 || !c.required);
                        return (
                            <li key={c.id} className="shrink-0">
                                <Button
                                    type="button"
                                    variant={index === step ? "primary" : "outline"}
                                    aria-current={index === step ? "step" : undefined}
                                    className={cn("max-w-44", TOUCH)}
                                    onClick={() => setStep(index)}
                                >
                                    {done ? <Check aria-hidden /> : null}
                                    <span className="truncate" title={c.name}>
                                        {c.name}
                                    </span>
                                </Button>
                            </li>
                        );
                    })}
                </ol>
                <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-1 pb-1">
                    <fieldset className="flex min-w-0 flex-col gap-2">
                        <legend className="flex w-full min-w-0 items-baseline gap-2">
                            <span className="min-w-0 truncate font-medium" title={course.name}>
                                {course.name}
                            </span>
                            <span
                                className={cn(
                                    "shrink-0 text-xs",
                                    !courseDone(course, picks)
                                        ? "text-amber-700 dark:text-amber-400"
                                        : "text-muted-foreground"
                                )}
                            >
                                {course.required
                                    ? t("setMenu.choose", { count: course.picks })
                                    : t("setMenu.chooseUpTo", { count: course.picks })}
                            </span>
                        </legend>
                        {offered.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("setMenu.noDishes")}</p>
                        ) : null}
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" data-touch-grid>
                            {offered.map(({ dish, supplement }) => {
                                const on = chosenHere.some((p) => p.productId === dish.id);
                                return (
                                    <Button
                                        key={dish.id}
                                        type="button"
                                        variant={on ? "primary" : "outline"}
                                        aria-pressed={on}
                                        disabled={!dish.available && !on}
                                        className={cn(
                                            "h-auto min-h-16 min-w-0 flex-col items-start gap-0.5 py-2",
                                            TOUCH,
                                            !dish.available && "opacity-60"
                                        )}
                                        onClick={() => tap(dish.id)}
                                    >
                                        <span
                                            className="line-clamp-2 w-full whitespace-normal break-words text-start"
                                            title={dish.name}
                                        >
                                            {dish.name}
                                        </span>
                                        {!dish.available ? (
                                            <span className="text-xs font-semibold">
                                                {t("menu.soldOut")}
                                            </span>
                                        ) : supplement > 0 ? (
                                            <span className="text-xs tabular-nums">
                                                +{props.money(supplement)}
                                            </span>
                                        ) : null}
                                        <ClashMark
                                            clash={allergenClash(dish.allergens, props.allergies)}
                                        />
                                    </Button>
                                );
                            })}
                        </div>
                    </fieldset>
                    {chosenHere.map((pick) => {
                        const dish = byId.get(pick.productId);
                        if (!dish || dish.modifiers.length === 0) return null;
                        return dish.modifiers.map((group) => {
                            const count = pick.modifierIds.filter((id) =>
                                group.options.some((o) => o.id === id)
                            ).length;
                            return (
                                <fieldset
                                    key={`${pick.id}:${group.id}`}
                                    className="flex min-w-0 flex-col gap-2"
                                >
                                    <legend className="flex w-full min-w-0 items-baseline gap-2">
                                        <span
                                            className="min-w-0 truncate font-medium"
                                            title={`${dish.name} · ${group.name}`}
                                        >
                                            {dish.name} · {group.name}
                                        </span>
                                        <span
                                            className={cn(
                                                "shrink-0 text-xs",
                                                count < group.min
                                                    ? "text-amber-700 dark:text-amber-400"
                                                    : "text-muted-foreground"
                                            )}
                                        >
                                            {group.min > 0
                                                ? t("order.pick", { count: group.min })
                                                : t("order.upTo", { count: group.max })}
                                        </span>
                                    </legend>
                                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                        {group.options.map((option) => {
                                            const on = pick.modifierIds.includes(option.id);
                                            return (
                                                <Button
                                                    key={option.id}
                                                    type="button"
                                                    variant={on ? "primary" : "outline"}
                                                    aria-pressed={on}
                                                    className={cn("min-w-0", TOUCH)}
                                                    onClick={() =>
                                                        setPicks((all) =>
                                                            all.map((p) =>
                                                                p.id === pick.id
                                                                    ? {
                                                                          ...p,
                                                                          modifierIds:
                                                                              toggleModifier(
                                                                                  dish.modifiers,
                                                                                  p.modifierIds,
                                                                                  option.id
                                                                              )
                                                                      }
                                                                    : p
                                                            )
                                                        )
                                                    }
                                                >
                                                    <span className="truncate" title={option.name}>
                                                        {option.name}
                                                    </span>
                                                </Button>
                                            );
                                        })}
                                    </div>
                                </fieldset>
                            );
                        });
                    })}
                    {last ? (
                        <Input
                            value={note}
                            maxLength={200}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder={t("order.note")}
                            aria-label={t("order.note")}
                        />
                    ) : null}
                </div>
                <div className="mt-4 grid shrink-0 grid-cols-2 gap-2">
                    <Button
                        type="button"
                        className={TOUCH}
                        variant="outline"
                        disabled={step === 0}
                        onClick={() => setStep(step - 1)}
                    >
                        <ChevronLeft aria-hidden /> {t("setMenu.previous")}
                    </Button>
                    {last || choice.ok ? (
                        <Button
                            type="button"
                            className={TOUCH}
                            data-primary-action
                            disabled={!choice.ok}
                            onClick={() => choice.ok && props.onConfirm(picks, note.trim())}
                        >
                            <Check aria-hidden /> <span className="truncate">{t("order.add")}</span>
                            <span className="tabular-nums">{props.money(total)}</span>
                        </Button>
                    ) : (
                        <Button
                            type="button"
                            className={TOUCH}
                            data-primary-action
                            onClick={() => setStep(step + 1)}
                        >
                            {t("setMenu.next")} <ChevronRight aria-hidden />
                        </Button>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}
