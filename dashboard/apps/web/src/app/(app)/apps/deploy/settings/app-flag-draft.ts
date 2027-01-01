/**
 * A feature flag while somebody edits it: values as the text they typed, and
 * values referred to by an id of their own, so renaming one does not leave a rule
 * pointing at a name that is gone. Turned into the stored shape in one place.
 */

import * as core from "@polaris/core";

export interface VariantDraft {
    readonly id: string;
    readonly name: string;
    readonly text: string;
}

export interface ServeDraft {
    /** The value everybody gets, or null when they are split by percentage. */
    readonly one: string | null;
    /** By variant id, as typed. */
    readonly percent: Readonly<Record<string, string>>;
}

export interface ConditionDraft {
    readonly attribute: string;
    readonly operator: core.FlagOperator;
    /** Several, separated by commas. */
    readonly values: string;
}

export interface RuleDraft {
    readonly id: string;
    readonly conditions: readonly ConditionDraft[];
    readonly serve: ServeDraft;
}

export interface StateDraft {
    readonly enabled: boolean;
    readonly off: string;
    readonly rules: readonly RuleDraft[];
    readonly serve: ServeDraft;
}

export interface FlagDraft {
    readonly key: string;
    readonly description: string;
    readonly clientVisible: boolean;
    readonly type: core.AppFlagType;
    readonly variants: readonly VariantDraft[];
    readonly everywhere: StateDraft;
    readonly environments: Readonly<Record<string, StateDraft>>;
}

let made = 0;
export const newId = () => `d${++made}`;

export const EMPTY_CONDITION: ConditionDraft = { attribute: "", operator: "is", values: "" };

/** What a new flag of each type starts as: off, with values to change. */
export function emptyDraft(type: core.AppFlagType = "boolean"): FlagDraft {
    const [first, second] = [newId(), newId()];
    const text: Record<core.AppFlagType, [string, string]> = {
        boolean: ["true", "false"],
        string: ["", ""],
        number: ["", ""],
        json: ["{}", "{}"]
    };
    return {
        key: "",
        description: "",
        clientVisible: false,
        type,
        variants: [
            { id: first, name: "on", text: text[type][0] },
            { id: second, name: "off", text: text[type][1] }
        ],
        everywhere: {
            enabled: false,
            off: second,
            rules: [],
            serve: { one: first, percent: {} }
        },
        environments: {}
    };
}

export function draftOf(flag: {
    key: string;
    description: string;
    clientVisible: boolean;
    definition: core.FlagDefinition;
}): FlagDraft {
    const { type, variants, everywhere, environments } = flag.definition;
    const drafts = variants.map((variant) => ({
        id: newId(),
        name: variant.name,
        text: type === "json" ? JSON.stringify(variant.value, null, 2) : String(variant.value)
    }));
    const idOf = (name: string) => drafts.find((variant) => variant.name === name)?.id ?? "";
    const serveOf = (split: core.FlagSplit): ServeDraft => ({
        one: split.length === 1 ? idOf(split[0]!.variant) : null,
        percent: Object.fromEntries(
            split.map((part) => [idOf(part.variant), String(part.percent)])
        )
    });
    const stateOf = (state: core.FlagState): StateDraft => ({
        enabled: state.enabled,
        off: idOf(state.off),
        serve: serveOf(state.serve),
        rules: state.rules.map((rule) => ({
            id: newId(),
            serve: serveOf(rule.serve),
            conditions: rule.conditions.map((condition) => ({
                ...condition,
                values: condition.values.join(", ")
            }))
        }))
    });
    return {
        key: flag.key,
        description: flag.description,
        clientVisible: flag.clientVisible,
        type,
        variants: drafts,
        everywhere: stateOf(everywhere),
        environments: Object.fromEntries(
            Object.entries(environments).map(([id, state]) => [id, stateOf(state)])
        )
    };
}

/** What was typed as a value, or undefined when it is not one of that type. */
export function valueOf(type: core.AppFlagType, text: string): unknown {
    if (type === "string") return text;
    if (type === "boolean") return text === "true";
    if (type === "number") {
        const number = Number(text);
        return text.trim() !== "" && Number.isFinite(number) ? number : undefined;
    }
    try {
        const value: unknown = JSON.parse(text);
        return typeof value === "object" && value !== null ? value : undefined;
    } catch {
        return undefined;
    }
}

/** How much of a split is given out so far. */
export function percentTotal(serve: ServeDraft, variants: readonly VariantDraft[]): number {
    const total = variants.reduce((sum, one) => sum + (Number(serve.percent[one.id]) || 0), 0);
    return Math.round(total * 1000) / 1000;
}

/** A state with nothing pointing at a value that was removed. */
function without(state: StateDraft, gone: string, fallback: string): StateDraft {
    const serve = (one: ServeDraft): ServeDraft => {
        const { [gone]: _gone, ...percent } = one.percent;
        return { one: one.one === gone ? fallback : one.one, percent };
    };
    return {
        ...state,
        off: state.off === gone ? fallback : state.off,
        serve: serve(state.serve),
        rules: state.rules.map((rule) => ({ ...rule, serve: serve(rule.serve) }))
    };
}

export function withoutVariant(draft: FlagDraft, id: string): FlagDraft {
    const variants = draft.variants.filter((variant) => variant.id !== id);
    const fallback = variants[0]?.id;
    if (!fallback) return draft;
    return {
        ...draft,
        variants,
        everywhere: without(draft.everywhere, id, fallback),
        environments: Object.fromEntries(
            Object.entries(draft.environments).map(([environment, state]) => [
                environment,
                without(state, id, fallback)
            ])
        )
    };
}

/** The draft as it is sent, for the schema to accept or refuse. */
export function inputOf(
    draft: FlagDraft,
    target: { projectId: string; id?: string; revision?: number }
) {
    const nameOf = (id: string) =>
        draft.variants.find((variant) => variant.id === id)?.name.trim() ?? "";
    const splitOf = (serve: ServeDraft) =>
        serve.one !== null
            ? [{ variant: nameOf(serve.one), percent: 100 }]
            : draft.variants
                  .map((one) => ({
                      variant: one.name.trim(),
                      percent: Number(serve.percent[one.id] || 0)
                  }))
                  .filter((part) => part.percent !== 0);
    const stateOf = (state: StateDraft) => ({
        enabled: state.enabled,
        off: nameOf(state.off),
        serve: splitOf(state.serve),
        rules: state.rules.map((rule) => ({
            serve: splitOf(rule.serve),
            conditions: rule.conditions.map((condition) => ({
                attribute: condition.attribute,
                operator: condition.operator,
                values: core.VALUELESS_OPERATORS.includes(condition.operator)
                    ? []
                    : condition.values
                          .split(",")
                          .map((value) => value.trim())
                          .filter(Boolean)
            }))
        }))
    });
    return {
        ...target,
        key: draft.key,
        description: draft.description,
        clientVisible: draft.clientVisible,
        definition: {
            type: draft.type,
            variants: draft.variants.map((variant) => ({
                name: variant.name,
                value: valueOf(draft.type, variant.text)
            })),
            everywhere: stateOf(draft.everywhere),
            environments: Object.fromEntries(
                Object.entries(draft.environments).map(([id, state]) => [id, stateOf(state)])
            )
        }
    };
}
