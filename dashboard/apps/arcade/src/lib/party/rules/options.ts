/** How a game declares the house rules it offers. Each rules module lists its
 *  own; `../house-rules` checks, completes and reads them back for every game. */

export type RuleValue = boolean | string | number;
export type HouseRules = Readonly<Record<string, RuleValue>>;

export type RuleOption = (
    | { readonly type: "boolean"; readonly default: boolean }
    | { readonly type: "choice"; readonly values: readonly string[]; readonly default: string }
    | {
          readonly type: "number";
          readonly min: number;
          readonly max: number;
          readonly default: number;
      }
) & {
    /** A yes or no option without which this one means nothing. */
    readonly requires?: string;
};

export type RuleOptions = Readonly<Record<string, RuleOption>>;

export const toggle = (value: boolean): RuleOption => ({ type: "boolean", default: value });

/** The first value is the standard one. */
export const choice = (...values: [string, ...string[]]): RuleOption => ({
    type: "choice",
    values,
    default: values[0]
});

export const bounded = (
    min: number,
    max: number,
    value: number,
    requires?: string
): RuleOption => ({ type: "number", min, max, default: value, requires });
