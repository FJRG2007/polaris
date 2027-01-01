"use client";

/** The house rules of a new match, for every game: one list built from what the
 *  game declares, back to standard, and keep as mine. */

import { useArcadeT } from "../../i18n";
import { Button, Input, Switch } from "@polaris/ui";
import type { PartyKind } from "../../../lib/party/schema";
import { CATEGORIES } from "../../../lib/party/trivia/options";
import type { RulesState } from "../../party/use-rules";
import { changedRules, gameOptions } from "../../../lib/party/house-rules";
import { offered, type RuleOption, type RuleValue } from "../../../lib/party/rules/options";

const isCategory = (key: string) => (CATEGORIES as readonly string[]).includes(key);

/** How a value of an option reads. */
export function useRuleText(kind: PartyKind) {
    const t = useArcadeT();
    const label = (key: string) => t(`party.house.options.${kind}.${key}` as never);
    const value = (key: string, held: RuleValue) => {
        if (typeof held === "boolean") return t(held ? "party.house.on" : "party.house.off");
        if (typeof held === "number")
            return held === 0 ? t("party.house.noLimit") : String(held);
        return t(`party.house.values.${kind}.${key}.${held}` as never);
    };
    return { label, value };
}

const valuesOf = (option: Exclude<RuleOption, { type: "boolean" }>): readonly RuleValue[] =>
    option.type === "choice"
        ? option.values
        : Array.from({ length: option.max - option.min + 1 }, (_, index) => option.min + index);

/** Where the rules are only changed, as in a lobby, there is nothing to save. */
type Setup = Pick<RulesState, "rules" | "set" | "reset"> &
    Partial<Pick<RulesState, "save" | "isSaved" | "failed">>;

export function RulesSetup({
    kind,
    state,
    only,
    hide = []
}: {
    kind: PartyKind;
    state: Setup;
    /** Just these options, with no heading or actions: part of a bigger panel. */
    only?: readonly string[];
    /** Options chosen elsewhere on the same screen. */
    hide?: readonly string[];
}) {
    const t = useArcadeT();
    const text = useRuleText(kind);
    const { rules, set } = state;
    const changed = changedRules(kind, rules).length > 0;
    const shown = Object.entries(gameOptions(kind)).filter(
        ([key, option]) =>
            offered(option, rules) && (only ? only.includes(key) : !hide.includes(key))
    );
    const fields = (
        <>
            {shown.map(([key, option]) => {
                const label = text.label(key);
                const held = rules[key] ?? option.default;
                // The wheel always keeps at least one of its categories
                const last =
                    held === true &&
                    isCategory(key) &&
                    CATEGORIES.filter((each) => rules[each] !== false).length === 1;
                if (option.type === "boolean")
                    return (
                        <label key={key} className="flex min-w-0 items-center gap-3 text-sm">
                            <Switch
                                checked={held === true}
                                disabled={last}
                                onChange={(next) => set(key, next)}
                                aria-label={label}
                            />
                            <span className="min-w-0 break-words">{label}</span>
                        </label>
                    );
                // A wide range is typed, not offered as a button for each value
                if (option.type === "number" && option.max - option.min > 12)
                    return (
                        <label key={key} className="flex min-w-0 flex-col gap-1 text-sm">
                            <span>
                                {label} ({option.min}-{option.max})
                            </span>
                            <Input
                                key={String(held)}
                                type="number"
                                inputMode="numeric"
                                min={option.min}
                                max={option.max}
                                defaultValue={Number(held)}
                                className="w-24"
                                onBlur={(event) => {
                                    const typed = Math.round(Number(event.target.value));
                                    const next = Math.min(option.max, Math.max(option.min, typed));
                                    set(key, Number.isFinite(next) ? next : option.default);
                                    event.target.value = String(next);
                                }}
                            />
                        </label>
                    );
                return (
                    <div key={key} className="flex min-w-0 flex-col gap-1 text-sm">
                        <span>{label}</span>
                        <div
                            role="group"
                            aria-label={label}
                            className="flex w-fit max-w-full min-w-0 flex-wrap gap-1 rounded-lg bg-muted p-1"
                        >
                            {(key === "players" ? [...valuesOf(option)].sort((a, b) => Number(a) - Number(b)) : valuesOf(option)).map((value) => (
                                <Button
                                    key={String(value)}
                                    size="sm"
                                    variant={value === held ? "primary" : "ghost"}
                                    aria-pressed={value === held}
                                    onClick={() => set(key, value)}
                                >
                                    {text.value(key, value)}
                                </Button>
                            ))}
                        </div>
                    </div>
                );
            })}
        </>
    );
    if (only) return shown.length ? fields : null;
    return (
        <section aria-label={t("party.house.title")} className="flex min-w-0 flex-col gap-3">
            {fields}
            <p role="alert" className="text-sm text-danger empty:hidden">
                {state.failed && t("party.house.saveFailed")}
            </p>
            <div className="flex min-w-0 flex-wrap gap-2">
                <Button variant="ghost" size="sm" disabled={!changed} onClick={state.reset}>
                    {t("party.house.reset")}
                </Button>
                {state.save && (
                    <Button variant="outline" size="sm" disabled={state.isSaved} onClick={state.save}>
                        {state.isSaved ? t("party.house.saved") : t("party.house.save")}
                    </Button>
                )}
            </div>
        </section>
    );
}
