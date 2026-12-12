"use client";

/**
 * Sizes and extras, edited inside the product dialog (and in a shared group
 * of Settings > Menus and extras). Each group is a card: its name, whether
 * the waiter must choose, how many it takes, whether one option can be
 * chosen more than once, how many picks are free, and the option it opens
 * after (the cooking point once "Beef" is chosen). Each option has what it
 * adds to the price and, under More, whether it is a removal ("No onion"),
 * the station that makes it, its allergens and its price in another place,
 * or whether the guest says what it is ("Other: ___", typed when ordering).
 *
 * One tap adds a ready group (sizes, cooking point, sides, "Without...") that
 * is edited like any other; "Custom group" starts an empty one.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH, TOUCH_ROW } from "./touch";
import { useHospitalityT } from "./i18n";
import { ChevronDown, ChevronUp, Minus, Plus, Trash2 } from "lucide-react";
import { AllergenPicker } from "./allergen-icons";
import type { Allergen } from "../model/allergens";
import { Button, Checkbox, Input, Select, cn } from "@polaris/ui";
import {
    MAX_GROUPS,
    MAX_OPTIONS,
    MAX_PICKS,
    type DraftCheck,
    type GroupDraft,
    type OptionDraft
} from "../model/modifier-draft";
import { useState } from "react";

const newId = () => randomUuid();

/** Where an option can be made, and the places it can have a price of its own. */
export interface EditorPlaces {
    /** The product's routes ("kitchen", "bar", the venue's own stations), labeled. */
    readonly routes?: ReadonlyArray<{ readonly value: string; readonly label: string }>;
    /** Venues and areas, by id, an option may cost something else in. */
    readonly places?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

export function ModifierEditor(
    props: {
        value: readonly GroupDraft[];
        check: DraftCheck;
        onChange: (next: GroupDraft[]) => void;
        legend?: string;
    } & EditorPlaces
) {
    const t = useHospitalityT();
    const groups = props.value;
    const set = (index: number, next: GroupDraft) =>
        props.onChange(groups.map((g, i) => (i === index ? next : g)));
    const add = (group: Omit<GroupDraft, "id">) =>
        props.onChange([...groups, { ...group, id: newId() }]);
    const full = groups.length >= MAX_GROUPS;
    return (
        <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">
                {props.legend ?? t("modifiers.title")}
            </legend>
            {groups.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("modifiers.empty")}</p>
            ) : null}
            {groups.map((group, index) => (
                <GroupCard
                    key={group.id}
                    group={group}
                    others={groups.filter((g) => g.id !== group.id)}
                    check={props.check.groups[index] ?? { group: null, options: [] }}
                    routes={props.routes}
                    places={props.places}
                    onChange={(next) => set(index, next)}
                    onRemove={() =>
                        props.onChange(
                            groups
                                .filter((_, i) => i !== index)
                                .map((g) =>
                                    g.when && group.options.some((o) => o.id === g.when)
                                        ? { ...g, when: null }
                                        : g
                                )
                        )
                    }
                />
            ))}
            <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    disabled={full}
                    onClick={() =>
                        add({
                            name: t("modifiers.sizes.name"),
                            required: true,
                            max: 1,
                            options: [
                                t("modifiers.sizes.small"),
                                t("modifiers.sizes.double"),
                                t("modifiers.sizes.pitcher")
                            ].map((name) => ({ id: newId(), name, price: "" }))
                        })
                    }
                >
                    <Plus aria-hidden /> {t("modifiers.addSizes")}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    disabled={full}
                    onClick={() =>
                        add({
                            name: t("menuKinds.portion.name"),
                            required: true,
                            max: 1,
                            options: [
                                t("menuKinds.portion.tapa"),
                                t("menuKinds.portion.half"),
                                t("menuKinds.portion.full")
                            ].map((name) => ({ id: newId(), name, price: "" }))
                        })
                    }
                >
                    <Plus aria-hidden /> {t("menuKinds.portions")}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    disabled={full}
                    onClick={() =>
                        add({
                            name: t("modifiers.extras.name"),
                            required: false,
                            max: 3,
                            options: [{ id: newId(), name: "", price: "" }]
                        })
                    }
                >
                    <Plus aria-hidden /> {t("modifiers.addExtras")}
                </Button>
                {/* The two a kitchen asks for most: how the meat is cooked (one, always) and the sauces (a few, free to skip). */}
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    disabled={full}
                    onClick={() =>
                        add({
                            name: t("modifiers.cooking.name"),
                            required: true,
                            max: 1,
                            options: (["rare", "mediumRare", "medium", "wellDone"] as const).map(
                                (key) => ({
                                    id: newId(),
                                    name: t(`modifiers.cooking.${key}`),
                                    price: ""
                                })
                            )
                        })
                    }
                >
                    <Plus aria-hidden /> {t("modifiers.addCooking")}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    disabled={full}
                    onClick={() =>
                        add({
                            name: t("modifiers.sauces.name"),
                            required: false,
                            max: 3,
                            options: (["ketchup", "mayo", "aioli", "bbq"] as const).map((key) => ({
                                id: newId(),
                                name: t(`modifiers.sauces.${key}`),
                                price: ""
                            }))
                        })
                    }
                >
                    <Plus aria-hidden /> {t("modifiers.addSauces")}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    disabled={full}
                    onClick={() =>
                        add({
                            name: t("modifiers.sides.name"),
                            required: true,
                            max: 1,
                            options: (["fries", "salad", "rice", "vegetables"] as const).map(
                                (key) => ({
                                    id: newId(),
                                    name: t(`modifiers.sides.${key}`),
                                    price: ""
                                })
                            )
                        })
                    }
                >
                    <Plus aria-hidden /> {t("modifiers.addSides")}
                </Button>
                {/* Removals cost nothing and print as "No onion"; none is required, several can go. */}
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    disabled={full}
                    onClick={() =>
                        add({
                            name: t("modifiers.without.name"),
                            required: false,
                            max: 4,
                            options: (["onion", "salt", "cheese", "gluten"] as const).map(
                                (key) => ({
                                    id: newId(),
                                    name: t(`modifiers.without.${key}`),
                                    price: "",
                                    remove: true
                                })
                            )
                        })
                    }
                >
                    <Plus aria-hidden /> {t("modifiers.addWithout")}
                </Button>
                <Button
                    type="button"
                    variant="outline"
                    className={TOUCH}
                    disabled={full}
                    onClick={() =>
                        add({
                            name: t("modifiers.custom"),
                            required: false,
                            max: 1,
                            options: [{ id: newId(), name: "", price: "" }]
                        })
                    }
                >
                    <Plus aria-hidden /> {t("modifiers.addCustom")}
                </Button>
            </div>
        </fieldset>
    );
}

function Stepper(props: {
    label: string;
    value: number;
    min: number;
    max: number;
    onChange: (next: number) => void;
    named?: boolean;
}) {
    const t = useHospitalityT();
    // A second stepper on the card names its buttons by what they count.
    const fewer = props.named ? `${props.label}: ${t("modifiers.fewer")}` : t("modifiers.fewer");
    const more = props.named ? `${props.label}: ${t("modifiers.more")}` : t("modifiers.more");
    return (
        <div className="flex items-center gap-2 text-sm" role="group" aria-label={props.label}>
            <span>{props.label}</span>
            <Button
                type="button"
                variant="outline"
                size="icon"
                className={TOUCH}
                aria-label={fewer}
                disabled={props.value <= props.min}
                onClick={() => props.onChange(props.value - 1)}
            >
                <Minus aria-hidden />
            </Button>
            <output className="min-w-6 text-center font-semibold tabular-nums" aria-live="polite">
                {props.value}
            </output>
            <Button
                type="button"
                variant="outline"
                size="icon"
                className={TOUCH}
                aria-label={more}
                disabled={props.value >= props.max}
                onClick={() => props.onChange(props.value + 1)}
            >
                <Plus aria-hidden />
            </Button>
        </div>
    );
}

const ALWAYS = "always";
const WITH_DISH = "with";

function GroupCard(
    props: {
        group: GroupDraft;
        /** The product's other groups, whose options this one can open after. */
        others: readonly GroupDraft[];
        check: DraftCheck["groups"][number];
        onChange: (next: GroupDraft) => void;
        onRemove: () => void;
    } & EditorPlaces
) {
    const t = useHospitalityT();
    const g = props.group;
    const setOption = (index: number, next: OptionDraft) =>
        props.onChange({ ...g, options: g.options.map((o, i) => (i === index ? next : o)) });
    // At most one per option, unless the same option can be chosen again; a required group takes at least one.
    const ceiling = Math.max(1, g.repeat ? MAX_PICKS : Math.min(g.options.length, MAX_PICKS));
    const max = Math.min(Math.max(g.max, 1), ceiling);
    const nameId = `group-${g.id}`;
    const openers = props.others.flatMap((o) =>
        o.options
            .filter((x) => x.name.trim() !== "")
            .map((x) => ({
                value: x.id,
                label: `${o.name || t("modifiers.groupName")}: ${x.name}`
            }))
    );
    return (
        <section
            className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-3"
            aria-labelledby={nameId}
        >
            <div className="flex min-w-0 items-end gap-2">
                <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                    <span
                        id={nameId}
                        className="font-medium"
                    >{`${t("modifiers.groupName")} *`}</span>
                    <Input
                        value={g.name}
                        maxLength={60}
                        aria-invalid={props.check.group === "name" || undefined}
                        onChange={(e) => props.onChange({ ...g, name: e.target.value })}
                    />
                </label>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn("shrink-0", TOUCH)}
                    aria-label={t("modifiers.removeGroup", {
                        name: g.name || t("modifiers.title")
                    })}
                    onClick={props.onRemove}
                >
                    <Trash2 aria-hidden />
                </Button>
            </div>
            {props.check.group === "name" ? (
                <p className="text-sm text-danger-ink">{t("modifiers.problems.groupName")}</p>
            ) : null}
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                <label className={`flex min-h-8 items-center gap-2 text-sm ${TOUCH_ROW}`}>
                    <Checkbox
                        checked={g.required}
                        onChange={(e) => props.onChange({ ...g, required: e.target.checked })}
                    />
                    {t("modifiers.required")}
                </label>
                <Stepper
                    label={t("modifiers.upTo")}
                    value={max}
                    min={1}
                    max={ceiling}
                    onChange={(next) => props.onChange({ ...g, max: next })}
                />
                <label className={`flex min-h-8 items-center gap-2 text-sm ${TOUCH_ROW}`}>
                    <Checkbox
                        checked={g.repeat === true}
                        onChange={(e) => props.onChange({ ...g, repeat: e.target.checked })}
                    />
                    {t("extras.repeat")}
                </label>
                <div className="flex min-w-0 flex-col">
                    <Stepper
                        named
                        label={t("extras.free")}
                        value={Math.min(g.free ?? 0, max)}
                        min={0}
                        max={max}
                        onChange={(next) => props.onChange({ ...g, free: next })}
                    />
                </div>
            </div>
            {(g.free ?? 0) > 0 ? (
                <p className="text-xs text-muted-foreground">{t("extras.freeHint")}</p>
            ) : null}
            {openers.length > 0 ? (
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                    <span className="font-medium">{t("extras.opensAfter")}</span>
                    <Select
                        value={g.when && openers.some((o) => o.value === g.when) ? g.when : ALWAYS}
                        onValueChange={(value) =>
                            props.onChange({ ...g, when: value === ALWAYS ? null : value })
                        }
                        options={[{ value: ALWAYS, label: t("extras.always") }, ...openers]}
                    />
                </label>
            ) : null}
            <ul className="flex min-w-0 flex-col gap-2">
                {g.options.map((o, index) => (
                    <OptionRow
                        key={o.id}
                        option={o}
                        problem={props.check.options[index] ?? null}
                        routes={props.routes}
                        places={props.places}
                        onChange={(next) => setOption(index, next)}
                        onRemove={() =>
                            props.onChange({
                                ...g,
                                options: g.options.filter((_, i) => i !== index)
                            })
                        }
                    />
                ))}
            </ul>
            {props.check.group === "options" ? (
                <p className="text-sm text-danger-ink">{t("modifiers.problems.options")}</p>
            ) : null}
            <p className="text-xs text-muted-foreground">{t("modifiers.priceHint")}</p>
            <Button
                type="button"
                variant="ghost"
                className={cn("self-start", TOUCH)}
                disabled={g.options.length >= MAX_OPTIONS}
                onClick={() =>
                    props.onChange({
                        ...g,
                        options: [...g.options, { id: newId(), name: "", price: "" }]
                    })
                }
            >
                <Plus aria-hidden /> {t("modifiers.addOption")}
            </Button>
        </section>
    );
}

function OptionRow(
    props: {
        option: OptionDraft;
        problem: string | null;
        onChange: (next: OptionDraft) => void;
        onRemove: () => void;
    } & EditorPlaces
) {
    const t = useHospitalityT();
    const o = props.option;
    const problem = props.problem;
    // Opened by itself when the option already has something set under More.
    const [open, setOpen] = useState(
        () =>
            o.remove === true ||
            o.other === true ||
            !!o.station ||
            (o.allergens?.length ?? 0) > 0 ||
            Object.keys(o.prices ?? {}).length > 0
    );
    const routes = props.routes ?? [];
    const places = props.places ?? [];
    return (
        <li className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 items-center gap-2">
                <Input
                    className="min-w-0 flex-1"
                    value={o.name}
                    maxLength={60}
                    placeholder={t("modifiers.optionName")}
                    aria-label={t("modifiers.optionName")}
                    aria-invalid={problem === "name" || problem === "repeated" || undefined}
                    onChange={(e) => props.onChange({ ...o, name: e.target.value })}
                />
                {o.remove ? (
                    <span
                        className="w-24 shrink-0 truncate text-end text-xs text-muted-foreground"
                        title={t("extras.without", { name: o.name })}
                    >
                        {t("extras.without", { name: o.name || "..." })}
                    </span>
                ) : (
                    <Input
                        className="w-24 shrink-0 text-end tabular-nums"
                        value={o.price}
                        inputMode="decimal"
                        placeholder="+0,00"
                        aria-label={t("modifiers.optionPrice")}
                        aria-invalid={problem === "price" || undefined}
                        onChange={(e) => props.onChange({ ...o, price: e.target.value })}
                    />
                )}
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn("shrink-0", TOUCH)}
                    aria-expanded={open}
                    aria-label={open ? t("extras.less") : t("extras.more")}
                    onClick={() => setOpen(!open)}
                >
                    {open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={cn("shrink-0", TOUCH)}
                    aria-label={t("modifiers.removeOption", {
                        name: o.name || t("modifiers.optionName")
                    })}
                    onClick={props.onRemove}
                >
                    <Trash2 aria-hidden />
                </Button>
            </div>
            {problem && problem !== "name" ? (
                <p className="text-sm text-danger-ink">
                    {t(
                        problem === "placePrice"
                            ? "modifiers.problems.price"
                            : `modifiers.problems.${problem as "price" | "repeated"}`
                    )}
                </p>
            ) : null}
            {open ? (
                <div className="ms-2 flex min-w-0 flex-col gap-3 border-s border-border ps-3">
                    <label className={`flex min-h-8 items-center gap-2 text-sm ${TOUCH_ROW}`}>
                        <Checkbox
                            checked={o.remove === true}
                            onChange={(e) => props.onChange({ ...o, remove: e.target.checked })}
                        />
                        {t("extras.remove")}
                    </label>
                    {o.remove ? null : (
                        <label className={`flex min-h-8 items-center gap-2 text-sm ${TOUCH_ROW}`}>
                            <Checkbox
                                checked={o.other === true}
                                onChange={(e) => props.onChange({ ...o, other: e.target.checked })}
                            />
                            {t("extras.other")}
                        </label>
                    )}
                    {routes.length > 0 && !o.remove ? (
                        <label className="flex min-w-0 flex-col gap-1 text-sm">
                            <span className="font-medium">{t("extras.station")}</span>
                            <Select
                                value={o.station ?? WITH_DISH}
                                onValueChange={(value) =>
                                    props.onChange({
                                        ...o,
                                        station: value === WITH_DISH ? null : value
                                    })
                                }
                                options={[
                                    { value: WITH_DISH, label: t("extras.sameStation") },
                                    ...routes
                                ]}
                            />
                        </label>
                    ) : null}
                    {!o.remove ? (
                        <div className="flex min-w-0 flex-col gap-1">
                            <span className="text-sm font-medium">{t("extras.allergens")}</span>
                            <AllergenPicker
                                value={(o.allergens ?? []) as Allergen[]}
                                onChange={(next) => props.onChange({ ...o, allergens: next })}
                                name={(a) => t(`allergens.${a}`)}
                            />
                        </div>
                    ) : null}
                    {places.length > 0 && !o.remove ? (
                        <div className="flex min-w-0 flex-col gap-2">
                            <span className="text-sm font-medium">{t("extras.prices")}</span>
                            {places.map((place) => (
                                <label
                                    key={place.id}
                                    className="flex min-w-0 items-center gap-2 text-sm"
                                >
                                    <span className="min-w-0 flex-1 truncate" title={place.name}>
                                        {place.name}
                                    </span>
                                    <Input
                                        className="w-24 shrink-0 text-end tabular-nums"
                                        value={o.prices?.[place.id] ?? ""}
                                        inputMode="decimal"
                                        placeholder={o.price || "0,00"}
                                        aria-label={`${t("extras.prices")}: ${place.name}`}
                                        aria-invalid={problem === "placePrice" || undefined}
                                        onChange={(e) =>
                                            props.onChange({
                                                ...o,
                                                prices: { ...o.prices, [place.id]: e.target.value }
                                            })
                                        }
                                    />
                                </label>
                            ))}
                            <span className="text-xs text-muted-foreground">
                                {t("extras.pricesHint")}
                            </span>
                        </div>
                    ) : null}
                </div>
            ) : null}
        </li>
    );
}
