"use client";

/**
 * Sizes and extras, edited inside the product dialog. Each group is a card:
 * its name, whether the waiter must choose, how many it takes, and its options
 * with what each adds to the price. The order screen already offers them as
 * the product's modifier groups.
 */

import { TOUCH, TOUCH_ROW } from "./touch";
import { useHospitalityT } from "./i18n";
import { Minus, Plus, Trash2 } from "lucide-react";
import { Button, Checkbox, Input, cn } from "@polaris/ui";
import { MAX_GROUPS, MAX_OPTIONS, MAX_PICKS, type DraftCheck, type GroupDraft, type OptionDraft } from "../model/modifier-draft";
import { randomUuid } from "@polaris/core";

const newId = () => randomUuid();

export function ModifierEditor(props: { value: readonly GroupDraft[]; check: DraftCheck; onChange: (next: GroupDraft[]) => void }) {
    const t = useHospitalityT();
    const groups = props.value;
    const set = (index: number, next: GroupDraft) => props.onChange(groups.map((g, i) => (i === index ? next : g)));
    const add = (group: Omit<GroupDraft, "id">) => props.onChange([...groups, { ...group, id: newId() }]);
    const full = groups.length >= MAX_GROUPS;
    return (
        <fieldset className="flex min-w-0 flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">{t("modifiers.title")}</legend>
            {groups.length === 0 ? <p className="text-sm text-muted-foreground">{t("modifiers.empty")}</p> : null}
            {groups.map((group, index) => (
                <GroupCard
                    key={group.id}
                    group={group}
                    check={props.check.groups[index] ?? { group: null, options: [] }}
                    onChange={(next) => set(index, next)}
                    onRemove={() => props.onChange(groups.filter((_, i) => i !== index))}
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
                            options: [t("modifiers.sizes.small"), t("modifiers.sizes.double"), t("modifiers.sizes.pitcher")].map((name) => ({ id: newId(), name, price: "" }))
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
                    onClick={() => add({ name: t("modifiers.extras.name"), required: false, max: 3, options: [{ id: newId(), name: "", price: "" }] })}
                >
                    <Plus aria-hidden /> {t("modifiers.addExtras")}
                </Button>
            </div>
        </fieldset>
    );
}

function GroupCard(props: {
    group: GroupDraft;
    check: DraftCheck["groups"][number];
    onChange: (next: GroupDraft) => void;
    onRemove: () => void;
}) {
    const t = useHospitalityT();
    const g = props.group;
    const setOption = (index: number, next: OptionDraft) => props.onChange({ ...g, options: g.options.map((o, i) => (i === index ? next : o)) });
    // The most it can take is one per option; a required group takes at least one.
    const ceiling = Math.max(1, Math.min(g.options.length, MAX_PICKS));
    const max = Math.min(Math.max(g.max, 1), ceiling);
    const nameId = `group-${g.id}`;
    return (
        <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-border p-3" aria-labelledby={nameId}>
            <div className="flex min-w-0 items-end gap-2">
                <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                    <span id={nameId} className="font-medium">{`${t("modifiers.groupName")} *`}</span>
                    <Input value={g.name} maxLength={60} aria-invalid={props.check.group === "name" || undefined} onChange={(e) => props.onChange({ ...g, name: e.target.value })} />
                </label>
                <Button type="button" variant="ghost" size="icon" className={cn("shrink-0", TOUCH)} aria-label={t("modifiers.removeGroup", { name: g.name || t("modifiers.title") })} onClick={props.onRemove}>
                    <Trash2 aria-hidden />
                </Button>
            </div>
            {props.check.group === "name" ? <p className="text-sm text-destructive">{t("modifiers.problems.groupName")}</p> : null}
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
                <label className={`flex min-h-8 items-center gap-2 text-sm ${TOUCH_ROW}`}>
                    <Checkbox checked={g.required} onChange={(e) => props.onChange({ ...g, required: e.target.checked })} />
                    {t("modifiers.required")}
                </label>
                <div className="flex items-center gap-2 text-sm" role="group" aria-label={t("modifiers.upTo")}>
                    <span>{t("modifiers.upTo")}</span>
                    <Button type="button" variant="outline" size="icon" className={TOUCH} aria-label={t("modifiers.fewer")} disabled={max <= 1} onClick={() => props.onChange({ ...g, max: max - 1 })}>
                        <Minus aria-hidden />
                    </Button>
                    <output className="min-w-6 text-center font-semibold tabular-nums" aria-live="polite">{max}</output>
                    <Button type="button" variant="outline" size="icon" className={TOUCH} aria-label={t("modifiers.more")} disabled={max >= ceiling} onClick={() => props.onChange({ ...g, max: max + 1 })}>
                        <Plus aria-hidden />
                    </Button>
                </div>
            </div>
            <ul className="flex min-w-0 flex-col gap-2">
                {g.options.map((o, index) => {
                    const problem = props.check.options[index] ?? null;
                    return (
                        <li key={o.id} className="flex min-w-0 flex-col gap-1">
                            <div className="flex min-w-0 items-center gap-2">
                                <Input
                                    className="min-w-0 flex-1"
                                    value={o.name}
                                    maxLength={60}
                                    placeholder={t("modifiers.optionName")}
                                    aria-label={t("modifiers.optionName")}
                                    aria-invalid={problem === "name" || problem === "repeated" || undefined}
                                    onChange={(e) => setOption(index, { ...o, name: e.target.value })}
                                />
                                <Input
                                    className="w-24 shrink-0 text-end tabular-nums"
                                    value={o.price}
                                    inputMode="decimal"
                                    placeholder="+0,00"
                                    aria-label={t("modifiers.optionPrice")}
                                    aria-invalid={problem === "price" || undefined}
                                    onChange={(e) => setOption(index, { ...o, price: e.target.value })}
                                />
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className={cn("shrink-0", TOUCH)}
                                    aria-label={t("modifiers.removeOption", { name: o.name || t("modifiers.optionName") })}
                                    onClick={() => props.onChange({ ...g, options: g.options.filter((_, i) => i !== index) })}
                                >
                                    <Trash2 aria-hidden />
                                </Button>
                            </div>
                            {problem && problem !== "name" ? <p className="text-sm text-destructive">{t(`modifiers.problems.${problem}`)}</p> : null}
                        </li>
                    );
                })}
            </ul>
            {props.check.group === "options" ? <p className="text-sm text-destructive">{t("modifiers.problems.options")}</p> : null}
            <p className="text-xs text-muted-foreground">{t("modifiers.priceHint")}</p>
            <Button
                type="button"
                variant="ghost"
                className={cn("self-start", TOUCH)}
                disabled={g.options.length >= MAX_OPTIONS}
                onClick={() => props.onChange({ ...g, options: [...g.options, { id: newId(), name: "", price: "" }] })}
            >
                <Plus aria-hidden /> {t("modifiers.addOption")}
            </Button>
        </section>
    );
}
