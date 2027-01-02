/** Who gets which value of a feature flag. */

import * as core from "@polaris/core";
import { describe, expect, it } from "vitest";
import { bucketOf, evaluateFlag } from "@/lib/deploy/app-flag-evaluate";

const everybody = (variant: string) => [{ variant, percent: 100 }];
const half = [
    { variant: "on", percent: 50 },
    { variant: "off", percent: 50 }
];

function flag(state: Partial<core.FlagState>) {
    const definition = core.flagDefinitionSchema.parse({
        type: "boolean",
        variants: core.BOOLEAN_VARIANTS,
        everywhere: { enabled: true, off: "off", rules: [], serve: everybody("on"), ...state }
    });
    return (context: core.FlagContext) =>
        evaluateFlag(definition, definition.everywhere, "salt", context);
}

describe("evaluateFlag", () => {
    it("serves the off value while it is off, whatever its rules say", () => {
        const ask = flag({
            enabled: false,
            rules: [
                {
                    conditions: [{ attribute: "plan", operator: "exists", values: [] }],
                    serve: everybody("on")
                }
            ]
        });
        expect(ask({ plan: "pro" })).toEqual({ variant: "off", value: false, reason: "DISABLED" });
    });

    it("lets the first rule whose every condition holds decide", () => {
        const ask = flag({
            serve: everybody("off"),
            rules: [
                {
                    conditions: [
                        { attribute: "plan", operator: "is", values: ["pro", "team"] },
                        { attribute: "seats", operator: "gte", values: ["5"] }
                    ],
                    serve: everybody("on")
                }
            ]
        });
        expect(ask({ plan: "team", seats: 5 })).toMatchObject({
            value: true,
            reason: "TARGETING_MATCH"
        });
        expect(ask({ plan: "team", seats: 4 })).toMatchObject({ value: false, reason: "STATIC" });
        expect(ask({ seats: 9 })).toMatchObject({ value: false });
    });

    it.each([
        ["is", ["a"], ["b", "a"], true],
        ["isNot", ["a"], undefined, true],
        ["isNot", ["a"], "a", false],
        ["contains", ["@example.com"], "ana@example.com", true],
        ["startsWith", ["ES"], "ES-MD", true],
        ["endsWith", ["ES"], "ES-MD", false],
        ["lt", ["10"], "9", true],
        ["gt", ["1"], "", false],
        ["lte", ["1"], "many", false],
        ["exists", [], null, false],
        ["missing", [], undefined, true],
        ["is", ["true"], true, true],
        ["is", ["[object Object]"], {}, false]
    ] as const)("%s %j against %j is %s", (operator, values, given, expected) => {
        const ask = flag({
            serve: everybody("off"),
            rules: [
                {
                    conditions: [{ attribute: "it", operator, values: [...values] }],
                    serve: everybody("on")
                }
            ]
        });
        expect(ask(given === undefined ? {} : { it: given })).toMatchObject({ value: expected });
    });

    it("does not read an attribute off the object itself", () => {
        const ask = flag({
            serve: everybody("off"),
            rules: [
                {
                    conditions: [{ attribute: "constructor", operator: "exists", values: [] }],
                    serve: everybody("on")
                }
            ]
        });
        expect(ask({})).toMatchObject({ value: false });
    });

    it("keeps a person on one side of a percentage, and moves nobody back as it grows", () => {
        const people = Array.from({ length: 4000 }, (_, index) => `user-${index}`);
        const on = (percent: number) => {
            const ask = flag({
                serve: [
                    { variant: "on", percent },
                    { variant: "off", percent: 100 - percent }
                ]
            });
            return new Set(
                people.filter((targetingKey) => {
                    const answer = ask({ targetingKey });
                    return "value" in answer && answer.value === true;
                })
            );
        };
        const few = on(10);
        const more = on(30);
        expect(few.size).toBeGreaterThan(320);
        expect(few.size).toBeLessThan(480);
        expect([...few].every((one) => more.has(one))).toBe(true);
        expect(on(10)).toEqual(few);
        // Fixed on purpose: a different number here moves everybody who is in a
        // percentage today.
        expect(bucketOf("salt", "user-1")).toBeCloseTo(BUCKET, 6);
    });

    it("says who is asking is missing, and only where it matters", () => {
        expect(flag({ serve: half })({})).toEqual({ error: "TARGETING_KEY_MISSING" });
        expect(flag({})({})).toMatchObject({ value: true });
        expect(
            flag({
                serve: [
                    { variant: "on", percent: 100 },
                    { variant: "off", percent: 0 }
                ]
            })({})
        ).toMatchObject({ value: true, reason: "STATIC" });
    });
});

const BUCKET = 74.41716135945171;

describe("what a flag may be", () => {
    const state = { enabled: true, off: "off", rules: [], serve: everybody("on") };
    const parse = (definition: unknown) => core.flagDefinitionSchema.safeParse(definition).success;

    it("refuses a value that is not there, and shares that do not add up", () => {
        const variants = core.BOOLEAN_VARIANTS;
        expect(parse({ type: "boolean", variants, everywhere: state })).toBe(true);
        expect(
            parse({ type: "boolean", variants, everywhere: { ...state, serve: everybody("x") } })
        ).toBe(false);
        expect(
            parse({
                type: "boolean",
                variants,
                everywhere: { ...state, serve: [{ variant: "on", percent: 90 }] }
            })
        ).toBe(false);
        expect(parse({ type: "number", variants, everywhere: state })).toBe(false);
    });

    it("turns off everywhere, the environments set apart too", () => {
        const definition = core.flagDefinitionSchema.parse({
            type: "boolean",
            variants: core.BOOLEAN_VARIANTS,
            everywhere: state
        });
        const id = "00000000-0000-4000-8000-000000000002";
        const apart = core.flagSwitched(definition, id, true);
        expect(core.flagSwitched(definition, id, false).everywhere.enabled).toBe(true);
        const off = core.flagSwitched(apart, null, false);
        expect(core.flagStateIn(off, id).enabled).toBe(false);
        expect(core.flagStateIn(off, null).enabled).toBe(false);
    });
});
