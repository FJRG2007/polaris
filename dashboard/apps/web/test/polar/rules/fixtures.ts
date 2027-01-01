import {
    definitionSchema,
    type Definition,
    type Level,
    type Mode,
    type Rule
} from "@/lib/polar/rules/schema";

let next = 0;

export function rule(
    definition: Partial<Definition> & Pick<Definition, "action">,
    options: { level?: Level; ownerId?: string; mode?: Mode; position?: number; id?: string } = {}
): Rule {
    next += 1;
    return {
        id: options.id ?? `rule-${next}`,
        name: `Rule ${next}`,
        level: options.level ?? "instance",
        ownerId: options.ownerId ?? "",
        mode: options.mode ?? "on",
        position: options.position ?? next,
        version: 1,
        definition: definitionSchema.parse({
            phases: ["prompt", "answer"],
            providers: [],
            models: [],
            when: { match: "all", conditions: [] },
            ...definition
        })
    };
}

export const contains = (...values: string[]): Definition["when"] => ({
    match: "any",
    conditions: [{ type: "contains", values }]
});

/** Obviously made up, and valid by their checksums. */
export const CARD = "4111 1111 1111 1111";
export const IBAN = "ES91 2100 0418 4502 0005 1332";
export const DNI = "12345678Z";
export const TOKEN = "sk-test-000000000000000000000000";
export const PRIVATE_KEY =
    "-----BEGIN PRIVATE KEY-----\nAAAAfixtureAAAA\n-----END PRIVATE KEY-----";
