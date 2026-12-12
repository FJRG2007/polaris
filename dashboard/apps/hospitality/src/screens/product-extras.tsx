"use client";

/**
 * The parts of the product dialog for menus and extras: the shared option
 * groups it uses, prices by day and time (weekday and weekend menu), "Make it
 * a meal" (the combo the till offers instead), a buffet's prices, time and
 * rounds, and a set menu's kind and minimum of people.
 *
 * One hook keeps their state, so the dialog only adds the fields, what they
 * send and whether they can be saved.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { useHospitalityT } from "./i18n";
import { SetDialog } from "./extras-panel";
import { TOUCH, TOUCH_ROW } from "./touch";
import { Plus, Trash2 } from "lucide-react";
import { parsePrice } from "../model/catalog-csv";
import { useMemo, useState, type ReactNode } from "react";
import { SET_KINDS, type SetKind } from "../model/set-menus";
import { MAX_BUFFET_TIERS, type Buffet } from "../model/buffet";
import { Button, Checkbox, Input, Select, cn } from "@polaris/ui";
import { WEEKDAYS, WEEKEND, type DayPrice } from "../model/menu-days";
import type { CategoryView, ModifierSetView, ProductView } from "../lib/catalog";

const DAYS = [1, 2, 3, 4, 5, 6, 0] as const;
const NONE = "none";

interface DayDraft {
    readonly key: string;
    readonly days: readonly number[];
    /** "13:00", or empty for the whole day. */
    readonly from: string;
    readonly to: string;
    readonly price: string;
}

interface TierDraft {
    readonly id: string;
    readonly name: string;
    readonly price: string;
}

/** "13:30" in minutes after midnight; empty is null; undefined when it cannot be read. */
export function parseClock(text: string): number | null | undefined {
    const value = text.trim();
    if (value === "") return null;
    const match = /^(\d{1,2})(?::(\d{2}))?$/.exec(value);
    if (!match) return undefined;
    const minutes = Number(match[1]) * 60 + Number(match[2] ?? 0);
    return Number(match[1]) <= 24 && Number(match[2] ?? 0) < 60 && minutes <= 1440
        ? minutes
        : undefined;
}

function clockText(minutes: number | null): string {
    return minutes === null
        ? ""
        : `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** A day picker: one chip per day, Monday first. */
export function DayChips(props: {
    value: readonly number[];
    onChange: (next: number[]) => void;
    label: string;
}) {
    const t = useHospitalityT();
    return (
        <div className="flex min-w-0 flex-wrap gap-1" role="group" aria-label={props.label}>
            {DAYS.map((day) => {
                const on = props.value.includes(day);
                return (
                    <Button
                        key={day}
                        type="button"
                        size="sm"
                        variant={on ? "primary" : "outline"}
                        aria-pressed={on}
                        className={TOUCH}
                        onClick={() =>
                            props.onChange(
                                on
                                    ? props.value.filter((d) => d !== day)
                                    : [...props.value, day].sort()
                            )
                        }
                    >
                        {t(`days.d${day}` as "days.d0")}
                    </Button>
                );
            })}
        </div>
    );
}

export interface ProductExtras {
    readonly fields: ReactNode;
    /** What the product save sends for them. */
    readonly payload: {
        readonly modifierSets: string[];
        readonly dayPrices: DayPrice[];
        readonly upsellId: string | null;
        readonly buffet: Buffet | null;
    };
    /** A set menu's kind and minimum, merged into its courses on save. */
    readonly setExtras: { readonly kind?: SetKind; readonly minQuantity?: number };
    /** Whether this product is sold as a buffet: its sizes and extras still apply, its set menu does not. */
    readonly isBuffet: boolean;
    readonly ok: boolean;
    /** Changes, for the dialog's dirty check. */
    readonly snapshot: string;
}

export function useProductExtras(props: {
    product: ProductView | null;
    asSet: boolean;
    products: readonly ProductView[];
    categories: readonly CategoryView[];
    sets: readonly ModifierSetView[];
    typed: (cents: number) => string;
    /** Where a new shared group's options can be routed (kitchen, bar, own stations). */
    routes?: Array<{ value: string; label: string }>;
}): ProductExtras {
    const t = useHospitalityT();
    const p = props.product;
    const [sets, setSets] = useState<string[]>(() => p?.modifierSets ?? []);
    // Sets made from this dialog: attached at once, and offered until the menu reloads with them.
    const [created, setCreated] = useState<Array<{ id: string; name: string }>>([]);
    const [making, setMaking] = useState(false);
    const offered = useMemo(
        () => [...props.sets, ...created.filter((c) => !props.sets.some((s) => s.id === c.id))],
        [props.sets, created]
    );
    const [rules, setRules] = useState<DayDraft[]>(() =>
        (p?.dayPrices ?? []).map((r) => ({
            key: randomUuid(),
            days: r.days,
            from: clockText(r.from),
            to: clockText(r.to),
            price: props.typed(r.price)
        }))
    );
    const [upsellId, setUpsellId] = useState<string | null>(p?.upsellId ?? null);
    const [kind, setKind] = useState<SetKind>(p?.setMenu?.kind ?? "daily");
    const [minQuantity, setMinQuantity] = useState(p?.setMenu?.minQuantity ?? 1);
    const b = p?.buffet ?? null;
    const [isBuffet, setIsBuffet] = useState(b !== null);
    const [baseName, setBaseName] = useState(b?.baseName ?? t("buffet.defaultBase"));
    const [tiers, setTiers] = useState<TierDraft[]>(() =>
        (b?.tiers ?? []).map((x) => ({ id: x.id, name: x.name, price: props.typed(x.price) }))
    );
    const [minutes, setMinutes] = useState(String(b?.minutes ?? 0));
    const [drinks, setDrinks] = useState(b?.drinksIncluded ?? false);
    const [categoryIds, setCategoryIds] = useState<string[]>(() => b?.categoryIds ?? []);
    const [perRound, setPerRound] = useState(String(b?.perRound ?? 0));
    const [maxRounds, setMaxRounds] = useState(String(b?.maxRounds ?? 0));
    const [roundGap, setRoundGap] = useState(String(b?.roundGap ?? 0));
    const [waste, setWaste] = useState(b && b.wasteCharge > 0 ? props.typed(b.wasteCharge) : "");

    // The combos that offer this product: "Make it a meal" opens one of them.
    const combos = useMemo(
        () =>
            p
                ? props.products.filter((x) =>
                      x.setMenu?.courses.some((c) => c.options.some((o) => o.productId === p.id))
                  )
                : [],
        [props.products, p]
    );

    const parsedRules = rules.map((r) => ({
        days: r.days,
        from: parseClock(r.from),
        to: parseClock(r.to),
        price: parsePrice(r.price)
    }));
    const rulesOk = parsedRules.every(
        (r) => r.days.length > 0 && r.from !== undefined && r.to !== undefined && r.price !== null
    );
    const int = (text: string, max: number) => {
        const n = Number(text.trim() || "0");
        return Number.isInteger(n) && n >= 0 && n <= max ? n : null;
    };
    const numbers = {
        minutes: int(minutes, 600),
        perRound: int(perRound, 50),
        maxRounds: int(maxRounds, 50),
        roundGap: int(roundGap, 60)
    };
    const wasteCents = waste.trim() === "" ? 0 : parsePrice(waste);
    const tiersOk = tiers.every((x) => x.name.trim() !== "" && parsePrice(x.price) !== null);
    const buffetOk =
        !isBuffet ||
        (baseName.trim() !== "" &&
            tiersOk &&
            Object.values(numbers).every((n) => n !== null) &&
            wasteCents !== null &&
            wasteCents <= 10_000);
    const buffet: Buffet | null =
        isBuffet && buffetOk
            ? {
                  baseName: baseName.trim(),
                  tiers: tiers.map((x) => ({
                      id: x.id,
                      name: x.name.trim(),
                      price: parsePrice(x.price) ?? 0
                  })),
                  minutes: numbers.minutes ?? 0,
                  drinksIncluded: drinks,
                  categoryIds,
                  productIds: b?.productIds ?? [],
                  perRound: numbers.perRound ?? 0,
                  maxRounds: numbers.maxRounds ?? 0,
                  roundGap: numbers.roundGap ?? 0,
                  wasteCharge: wasteCents ?? 0
              }
            : null;
    const dayPrices: DayPrice[] = rulesOk
        ? parsedRules.map((r) => ({
              days: [...r.days],
              from: r.from ?? null,
              to: r.to ?? null,
              price: r.price ?? 0
          }))
        : [];
    const ok = rulesOk && buffetOk;
    const snapshot = JSON.stringify([
        sets,
        rules.map(({ key: _key, ...r }) => r),
        upsellId,
        kind,
        minQuantity,
        isBuffet,
        baseName,
        tiers,
        minutes,
        drinks,
        categoryIds,
        perRound,
        maxRounds,
        roundGap,
        waste
    ]);

    const setRule = (index: number, next: DayDraft) =>
        setRules(rules.map((r, i) => (i === index ? next : r)));
    const number = (label: string, value: string, set: (v: string) => void, hint?: string) => (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium">{label}</span>
            <Input
                value={value}
                inputMode="numeric"
                onChange={(e) => set(e.target.value.replace(/[^\d]/g, ""))}
                aria-invalid={int(value, 600) === null || undefined}
            />
            {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
        </label>
    );

    const fields = (
        <>
            {props.asSet ? (
                <div className="grid grid-cols-2 gap-3">
                    <label className="flex min-w-0 flex-col gap-1 text-sm">
                        <span className="font-medium">{t("menuKinds.title")}</span>
                        <Select
                            value={kind}
                            onValueChange={(v) => setKind(v as SetKind)}
                            options={SET_KINDS.map((k) => ({
                                value: k,
                                label: t(`menuKinds.${k}`)
                            }))}
                        />
                    </label>
                    <label className="flex min-w-0 flex-col gap-1 text-sm">
                        <span className="font-medium">{t("menuKinds.minQuantity")}</span>
                        <Input
                            value={String(minQuantity)}
                            inputMode="numeric"
                            onChange={(e) =>
                                setMinQuantity(
                                    Math.min(
                                        500,
                                        Math.max(
                                            1,
                                            Number(e.target.value.replace(/[^\d]/g, "")) || 1
                                        )
                                    )
                                )
                            }
                        />
                        <span className="text-xs text-muted-foreground">
                            {t("menuKinds.minQuantityHint")}
                        </span>
                    </label>
                </div>
            ) : null}
            {props.asSet ? (
                <p className="text-xs text-muted-foreground">{t("menuKinds.pairingHint")}</p>
            ) : null}
            <fieldset className="flex min-w-0 flex-col gap-2">
                <legend className="mb-1 text-sm font-medium">{t("dayPrices.title")}</legend>
                <p className="text-xs text-muted-foreground">{t("dayPrices.hint")}</p>
                {rules.map((rule, index) => {
                    const parsed = parsedRules[index]!;
                    return (
                        <div
                            key={rule.key}
                            className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-3"
                        >
                            <DayChips
                                value={rule.days}
                                label={t("menuKinds.dishDays")}
                                onChange={(days) => setRule(index, { ...rule, days })}
                            />
                            <div className="flex min-w-0 flex-wrap gap-1">
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className={TOUCH}
                                    onClick={() => setRule(index, { ...rule, days: [...WEEKDAYS] })}
                                >
                                    {t("dayPrices.weekdays")}
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className={TOUCH}
                                    onClick={() => setRule(index, { ...rule, days: [...WEEKEND] })}
                                >
                                    {t("dayPrices.weekend")}
                                </Button>
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                                <Input
                                    value={rule.from}
                                    placeholder="13:00"
                                    aria-label={t("dayPrices.from")}
                                    inputMode="numeric"
                                    aria-invalid={parsed.from === undefined || undefined}
                                    onChange={(e) =>
                                        setRule(index, { ...rule, from: e.target.value })
                                    }
                                />
                                <Input
                                    value={rule.to}
                                    placeholder="16:00"
                                    aria-label={t("dayPrices.to")}
                                    inputMode="numeric"
                                    aria-invalid={parsed.to === undefined || undefined}
                                    onChange={(e) =>
                                        setRule(index, { ...rule, to: e.target.value })
                                    }
                                />
                                <Input
                                    value={rule.price}
                                    placeholder="0,00"
                                    aria-label={t("dayPrices.price")}
                                    inputMode="decimal"
                                    aria-invalid={
                                        (rule.price !== "" && parsed.price === null) || undefined
                                    }
                                    onChange={(e) =>
                                        setRule(index, { ...rule, price: e.target.value })
                                    }
                                />
                            </div>
                            {rule.days.length === 0 ? (
                                <p className="text-sm text-danger-ink">
                                    {t("dayPrices.problems.days")}
                                </p>
                            ) : null}
                            {parsed.from === undefined || parsed.to === undefined ? (
                                <p className="text-sm text-danger-ink">
                                    {t("dayPrices.problems.time")}
                                </p>
                            ) : null}
                            {rule.price !== "" && parsed.price === null ? (
                                <p className="text-sm text-danger-ink">
                                    {t("dayPrices.problems.price")}
                                </p>
                            ) : null}
                            <Button
                                type="button"
                                variant="ghost"
                                className={cn("self-start", TOUCH)}
                                onClick={() => setRules(rules.filter((_, i) => i !== index))}
                            >
                                <Trash2 aria-hidden /> {t("dayPrices.remove")}
                            </Button>
                        </div>
                    );
                })}
                <Button
                    type="button"
                    variant="outline"
                    className={cn("self-start", TOUCH)}
                    disabled={rules.length >= 8}
                    onClick={() =>
                        setRules([
                            ...rules,
                            { key: randomUuid(), days: [...WEEKEND], from: "", to: "", price: "" }
                        ])
                    }
                >
                    <Plus aria-hidden /> {t("dayPrices.add")}
                </Button>
            </fieldset>
            {!props.asSet && combos.length > 0 ? (
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                    <span className="font-medium">{t("menuKinds.upsell")}</span>
                    <Select
                        value={upsellId && combos.some((c) => c.id === upsellId) ? upsellId : NONE}
                        onValueChange={(v) => setUpsellId(v === NONE ? null : v)}
                        options={[
                            { value: NONE, label: t("menuKinds.upsellNone") },
                            ...combos.map((c) => ({ value: c.id, label: c.name }))
                        ]}
                    />
                    <span className="text-xs text-muted-foreground">
                        {t("menuKinds.upsellHint")}
                    </span>
                </label>
            ) : null}
            <fieldset className="flex min-w-0 flex-col gap-2">
                <legend className="mb-1 text-sm font-medium">{t("extras.shared")}</legend>
                <p className="text-xs text-muted-foreground">
                    {offered.length > 0 ? t("extras.sharedHint") : t("extras.setsEmpty")}
                </p>
                <div className="flex min-w-0 flex-wrap gap-1.5">
                    {offered.map((set) => {
                        const on = sets.includes(set.id);
                        return (
                            <Button
                                key={set.id}
                                type="button"
                                size="sm"
                                variant={on ? "primary" : "outline"}
                                aria-pressed={on}
                                className={cn("min-w-0 max-w-full", TOUCH)}
                                onClick={() =>
                                    setSets(
                                        on
                                            ? sets.filter((s) => s !== set.id)
                                            : [...sets, set.id].slice(0, 10)
                                    )
                                }
                            >
                                <span className="truncate" title={set.name}>
                                    {set.name}
                                </span>
                            </Button>
                        );
                    })}
                    <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className={cn("min-w-0 max-w-full", TOUCH)}
                        onClick={() => setMaking(true)}
                    >
                        <Plus className="size-4 shrink-0" aria-hidden />
                        <span className="truncate">{t("extras.setCreate")}</span>
                    </Button>
                </div>
                {making ? (
                    // The set's own form is portalled, but its submit still bubbles through React to the product's form.
                    <div className="contents" onSubmit={(event) => event.stopPropagation()}>
                        <SetDialog
                            set={null}
                            routes={props.routes ?? []}
                            onClose={() => setMaking(false)}
                            onSaved={(saved) => {
                                setCreated((list) => [...list, saved]);
                                setSets((list) =>
                                    list.includes(saved.id)
                                        ? list
                                        : [...list, saved.id].slice(0, 10)
                                );
                            }}
                        />
                    </div>
                ) : null}
            </fieldset>
            {props.asSet ? null : (
                <fieldset className="flex min-w-0 flex-col gap-3">
                    <legend className="mb-1 text-sm font-medium">{t("buffet.title")}</legend>
                    <label className={`flex min-h-8 items-start gap-2 text-sm ${TOUCH_ROW}`}>
                        <Checkbox
                            checked={isBuffet}
                            onChange={(e) => setIsBuffet(e.target.checked)}
                        />
                        <span className="flex min-w-0 flex-col">
                            <span>{t("buffet.enable")}</span>
                            <span className="text-xs text-muted-foreground">
                                {t("buffet.hint")}
                            </span>
                        </span>
                    </label>
                    {isBuffet ? (
                        <div className="flex min-w-0 flex-col gap-3">
                            <label className="flex min-w-0 flex-col gap-1 text-sm">
                                <span className="font-medium">{`${t("buffet.baseName")} *`}</span>
                                <Input
                                    value={baseName}
                                    maxLength={40}
                                    aria-invalid={baseName.trim() === "" || undefined}
                                    onChange={(e) => setBaseName(e.target.value)}
                                />
                            </label>
                            <span className="text-sm font-medium">{t("buffet.tiers")}</span>
                            {tiers.map((tier, index) => (
                                <div key={tier.id} className="flex min-w-0 items-center gap-2">
                                    <Input
                                        className="min-w-0 flex-1"
                                        value={tier.name}
                                        maxLength={40}
                                        aria-label={t("buffet.tierName")}
                                        aria-invalid={tier.name.trim() === "" || undefined}
                                        onChange={(e) =>
                                            setTiers(
                                                tiers.map((x, i) =>
                                                    i === index ? { ...x, name: e.target.value } : x
                                                )
                                            )
                                        }
                                    />
                                    <Input
                                        className="w-24 shrink-0 text-end tabular-nums"
                                        value={tier.price}
                                        inputMode="decimal"
                                        placeholder="0,00"
                                        aria-label={t("buffet.tierPrice")}
                                        aria-invalid={parsePrice(tier.price) === null || undefined}
                                        onChange={(e) =>
                                            setTiers(
                                                tiers.map((x, i) =>
                                                    i === index
                                                        ? { ...x, price: e.target.value }
                                                        : x
                                                )
                                            )
                                        }
                                    />
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className={cn("shrink-0", TOUCH)}
                                        aria-label={t("modifiers.removeOption", {
                                            name: tier.name || t("buffet.tierName")
                                        })}
                                        onClick={() =>
                                            setTiers(tiers.filter((_, i) => i !== index))
                                        }
                                    >
                                        <Trash2 aria-hidden />
                                    </Button>
                                </div>
                            ))}
                            {!tiersOk ? (
                                <p className="text-sm text-danger-ink">
                                    {t("buffet.problems.tier")}
                                </p>
                            ) : null}
                            <Button
                                type="button"
                                variant="ghost"
                                className={cn("self-start", TOUCH)}
                                disabled={tiers.length >= MAX_BUFFET_TIERS}
                                onClick={() =>
                                    setTiers([
                                        ...tiers,
                                        {
                                            id: randomUuid().slice(0, 36),
                                            name:
                                                tiers.length === 0
                                                    ? t("buffet.kids")
                                                    : tiers.length === 1
                                                      ? t("buffet.senior")
                                                      : "",
                                            price: ""
                                        }
                                    ])
                                }
                            >
                                <Plus aria-hidden /> {t("buffet.addTier")}
                            </Button>
                            <div className="grid grid-cols-2 gap-3">
                                {number(
                                    t("buffet.minutes"),
                                    minutes,
                                    setMinutes,
                                    t("buffet.minutesHint")
                                )}
                                <label
                                    className={`flex min-h-8 items-center gap-2 self-end text-sm ${TOUCH_ROW}`}
                                >
                                    <Checkbox
                                        checked={drinks}
                                        onChange={(e) => setDrinks(e.target.checked)}
                                    />
                                    {t("buffet.drinksIncluded")}
                                </label>
                            </div>
                            <span className="text-sm font-medium">{t("buffet.rounds")}</span>
                            <div
                                className="flex min-w-0 flex-wrap gap-1.5"
                                role="group"
                                aria-label={t("buffet.categories")}
                            >
                                {props.categories.map((c) => {
                                    const on = categoryIds.includes(c.id);
                                    return (
                                        <Button
                                            key={c.id}
                                            type="button"
                                            size="sm"
                                            variant={on ? "primary" : "outline"}
                                            aria-pressed={on}
                                            className={cn("min-w-0 max-w-full", TOUCH)}
                                            onClick={() =>
                                                setCategoryIds(
                                                    on
                                                        ? categoryIds.filter((x) => x !== c.id)
                                                        : [...categoryIds, c.id]
                                                )
                                            }
                                        >
                                            <span className="truncate" title={c.name}>
                                                {c.name}
                                            </span>
                                        </Button>
                                    );
                                })}
                            </div>
                            <div className="grid grid-cols-3 gap-3">
                                {number(t("buffet.perRound"), perRound, setPerRound)}
                                {number(t("buffet.maxRounds"), maxRounds, setMaxRounds)}
                                {number(t("buffet.roundGap"), roundGap, setRoundGap)}
                            </div>
                            <span className="text-xs text-muted-foreground">
                                {t("buffet.zeroNoLimit")}
                            </span>
                            <label className="flex min-w-0 flex-col gap-1 text-sm">
                                <span className="font-medium">{t("buffet.wasteCharge")}</span>
                                <Input
                                    value={waste}
                                    inputMode="decimal"
                                    placeholder="0,00"
                                    aria-invalid={wasteCents === null || undefined}
                                    onChange={(e) => setWaste(e.target.value)}
                                />
                            </label>
                        </div>
                    ) : null}
                </fieldset>
            )}
        </>
    );

    return {
        fields,
        payload: {
            modifierSets: sets.filter((id) => offered.some((s) => s.id === id)),
            dayPrices,
            upsellId: upsellId && combos.some((c) => c.id === upsellId) ? upsellId : null,
            buffet
        },
        setExtras: { kind, ...(minQuantity > 1 ? { minQuantity } : {}) },
        isBuffet,
        ok,
        snapshot
    };
}
