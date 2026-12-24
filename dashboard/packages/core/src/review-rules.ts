/**
 * Rules: the things a pull request must never do, and the things it must always
 * do, decided by code and not by a model.
 *
 * Each rule is one deterministic matcher, so whether it holds has one answer
 * that anybody can check by hand. Every rule in the list applies: there is no
 * "allow" that could let a later rule be skipped, and the order is only the
 * order they are listed and reported in. The evaluator lives in the web app
 * (`lib/rules`); this is the shape and the words, so a form and the server
 * cannot disagree about them.
 *
 * Pure and server-free.
 */

import { z } from "zod";

/** The check a commit carries. Do not rename: branch protection matches on it. */
export const RULES_CHECK_NAME = "polaris-rules";

export const RULE_KINDS = ["path", "pattern", "together", "size", "dependency", "command", "tool"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** `block` fails when the matcher is found, `require` fails when it is not. */
export const RULE_ACTIONS = ["block", "require"] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];

/** Which actions each matcher can mean something with. */
export const RULE_KIND_ACTIONS: Readonly<Record<RuleKind, readonly RuleAction[]>> = {
    path: ["block", "require"],
    pattern: ["block", "require"],
    together: ["require", "block"],
    size: ["block"],
    dependency: ["block"],
    command: ["block"],
    tool: ["block"]
};

/** Matchers only a session can be held to: a pull request shows no commands. */
export const SESSION_ONLY_KINDS: readonly RuleKind[] = ["command", "tool"];

/** A bound on one stored list, so a request cannot be made arbitrarily large. */
export const RULES_MOST = 200;
export const RULE_LIST_MOST = 100;

const line = (most: number) => z.string().trim().min(1).max(most);
const globs = z.array(line(200)).max(RULE_LIST_MOST);
const someGlobs = globs.min(1);

const base = {
    id: line(64),
    name: line(100),
    message: line(500),
    action: z.enum(RULE_ACTIONS)
};

/** A regular expression the server can compile. */
const pattern = z
    .string()
    .min(1)
    .max(500)
    .refine((value) => {
        try {
            new RegExp(value);
            return true;
        } catch {
            return false;
        }
    }, "invalid-pattern");

const ruleShape = z.discriminatedUnion("kind", [
    z.object({ ...base, kind: z.literal("path"), paths: someGlobs }).strict(),
    z.object({ ...base, kind: z.literal("pattern"), pattern, paths: globs.default([]) }).strict(),
    z.object({ ...base, kind: z.literal("together"), paths: someGlobs, others: someGlobs }).strict(),
    z
        .object({
            ...base,
            kind: z.literal("size"),
            maxLines: z.number().int().min(1).max(10_000_000),
            paths: globs.default([])
        })
        .strict(),
    z
        .object({ ...base, kind: z.literal("dependency"), names: z.array(line(200)).min(1).max(RULE_LIST_MOST) })
        .strict(),
    z.object({ ...base, kind: z.literal("command"), pattern }).strict(),
    z.object({ ...base, kind: z.literal("tool"), names: z.array(line(200)).min(1).max(RULE_LIST_MOST) }).strict()
]);

export const ruleSchema = ruleShape.refine((rule) => RULE_KIND_ACTIONS[rule.kind].includes(rule.action), {
    message: "invalid-action",
    path: ["action"]
});

export const rulesSchema = z
    .array(ruleSchema)
    .max(RULES_MOST)
    .refine((rules) => new Set(rules.map((rule) => rule.id)).size === rules.length, "duplicate-id");

export type Rule = z.infer<typeof ruleShape>;

/**
 * The stored column. Null is a repository that never had rules. Anything that
 * does not read back as rules throws: a broken list must block, never pass as
 * an empty one.
 */
export function parseRules(stored: string | null | undefined): Rule[] {
    if (stored === null || stored === undefined) return [];
    return rulesSchema.parse(JSON.parse(stored));
}

/** What a rule checks, in one line, for the model. */
function ruleSentence(rule: Rule): string {
    const list = (values: readonly string[]) => values.map((value) => `\`${value}\``).join(", ");
    const must = rule.action === "require";
    switch (rule.kind) {
        case "path":
            return must
                ? `Must change a file matching ${list(rule.paths)}.`
                : `Must not change files matching ${list(rule.paths)}.`;
        case "pattern":
            return `Added lines ${must ? "must" : "must not"} match /${rule.pattern}/${rule.paths.length ? ` in ${list(rule.paths)}` : ""}.`;
        case "together":
            return `A change to ${list(rule.paths)} ${must ? "must" : "must not"} come with a change to ${list(rule.others)}.`;
        case "size":
            return `Must not change more than ${rule.maxLines} lines${rule.paths.length ? ` in ${list(rule.paths)}` : ""}.`;
        case "dependency":
            return `Must not add these dependencies: ${list(rule.names)}.`;
        case "command":
            return `Never run a command matching /${rule.pattern}/.`;
        case "tool":
            return `Never use these tools: ${list(rule.names)}.`;
    }
}

/**
 * The same rules as instructions, the extra layer. The check does not depend on
 * the model reading them.
 */
export function rulesInstructions(rules: readonly Rule[]): string {
    if (rules.length === 0) return "";
    return [
        "Unbreakable rules of this repository. Never break one, never work around one, never do one halfway. Code checks them on the pull request, and a broken rule fails it.",
        ...rules.map((rule, index) => `${index + 1}. ${rule.name}: ${ruleSentence(rule)} ${rule.message}`)
    ].join("\n");
}
