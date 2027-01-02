/**
 * Rules to start from. Each arrives watching, so what it would have done is
 * counted before it acts.
 */

import type { Definition, Leaf, RuleInput } from "@/lib/polar/rules/schema";

export const PRESETS = ["card", "secrets", "personal", "commands"] as const;
export type PresetId = (typeof PRESETS)[number];

export function emptyDefinition(): Definition {
    return {
        phases: ["prompt"],
        who: { teams: [], users: [], apiKeys: [], agents: [] },
        providers: [],
        models: [],
        when: { match: "any", conditions: [] },
        action: "block",
        message: "",
        restore: true,
        routeTo: null
    };
}

const detectors = (
    ...ids: Array<Extract<Leaf, { type: "detector" }>["detector"]>
): Definition["when"] => ({
    match: "any",
    conditions: ids.map((detector) => ({ type: "detector", detector }))
});

const EVERY_TEXT: Definition["phases"] = ["prompt", "answer", "tool_result", "file"];

/** Commands that destroy data, as a pattern over a tool call's arguments. */
export const DANGEROUS_COMMANDS =
    "(rm\\s+-[a-zA-Z]*[rf][a-zA-Z]*\\s|mkfs|dd\\s+if=|DROP\\s+(TABLE|DATABASE)|TRUNCATE\\s+TABLE|git\\s+push\\s+(-f|--force)|shutdown\\s+-)";

export function preset(id: PresetId, name: string, message: string): RuleInput {
    const base = { ...emptyDefinition(), action: "redact" as const, phases: EVERY_TEXT };
    const definition: Definition =
        id === "card"
            ? { ...base, when: detectors("card", "iban") }
            : id === "secrets"
              ? { ...base, when: detectors("private_key", "api_token") }
              : id === "personal"
                ? { ...base, when: detectors("email", "phone", "es_id") }
                : {
                      ...emptyDefinition(),
                      phases: ["tool_call"],
                      action: "ask",
                      message,
                      when: {
                          match: "any",
                          conditions: [{ type: "regex", pattern: DANGEROUS_COMMANDS }]
                      }
                  };
    return { name, mode: "monitor", definition };
}
