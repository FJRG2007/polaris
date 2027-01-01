/**
 * What a rule is, validated the same way on the screen and on the server.
 */

import { z } from "zod";
import { DETECTORS } from "@/lib/polar/rules/detectors";
import { PatternError, SafeRegex } from "@/lib/polar/rules/regex";

export const PHASES = ["prompt", "answer", "tool_call", "tool_result", "file"] as const;
export const ACTIONS = ["block", "redact", "ask", "route", "log", "allow"] as const;
export const MODES = ["on", "monitor", "off"] as const;
export const LEVELS = ["instance", "org", "user"] as const;
export type Phase = (typeof PHASES)[number];
export type Action = (typeof ACTIONS)[number];
export type Mode = (typeof MODES)[number];
export type Level = (typeof LEVELS)[number];

/** Rules one list may hold: every call walks all of them. */
export const RULES_MOST = 200;

const list = (most: number, length = 200) =>
    z.array(z.string().trim().min(1).max(length)).max(most).default([]);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const leaf = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("contains"),
        values: z.array(z.string().min(1).max(200)).min(1).max(100)
    }),
    z.object({ type: z.literal("regex"), pattern: z.string().min(1).max(500) }),
    z.object({ type: z.literal("detector"), detector: z.enum(DETECTORS) }),
    z.object({
        type: z.literal("tool"),
        names: z.array(z.string().trim().min(1).max(200)).min(1).max(50)
    }),
    z.object({ type: z.literal("target"), hosts: list(50), paths: list(50, 500) }),
    z.object({ type: z.literal("size"), over: z.number().int().min(1).max(100_000_000) }),
    z.object({ type: z.literal("cost"), over: z.number().min(0).max(100_000) }),
    z.object({
        type: z.literal("time"),
        from: clock,
        to: clock,
        /** 0 is Sunday; empty is every day. */
        days: z.array(z.number().int().min(0).max(6)).max(7).default([]),
        zone: z.string().min(1).max(64).default("UTC")
    })
]);
export type Leaf = z.infer<typeof leaf>;
export type Match = "all" | "any" | "none";
export interface Group {
    match: Match;
    conditions: Array<Leaf | Group>;
}
const match = z.enum(["all", "any", "none"]);
const inner = z.object({ match, conditions: z.array(leaf).min(1).max(20) });
const group = z.object({ match, conditions: z.array(z.union([leaf, inner])).max(20) });

/** Who and which models a rule covers, readable on its own. */
export const coverageSchema = z.object({
    /** All four empty is everyone. */
    who: z
        .object({ teams: list(50), users: list(200), apiKeys: list(100), agents: list(100) })
        .default({ teams: [], users: [], apiKeys: [], agents: [] }),
    providers: list(50),
    models: list(100)
});

export const definitionSchema = coverageSchema
    .extend({
        phases: z.array(z.enum(PHASES)).min(1),
        /** No conditions is every call the rest of the rule covers. */
        when: group,
        action: z.enum(ACTIONS),
        message: z.string().trim().max(500).default(""),
        /** For redaction: put the values back in what the person reads. */
        restore: z.boolean().default(true),
        routeTo: z
            .object({ provider: z.string().min(1).max(80), model: z.string().min(1).max(200) })
            .nullable()
            .default(null)
    })
    .superRefine((rule, context) => {
        const problem = (path: string, message: string) =>
            context.addIssue({ code: "custom", path: [path], message });
        const leaves = leavesOf(rule.when);
        if (rule.action === "redact" && !leaves.some(isContent))
            problem("when", "redactNeedsContent");
        if (rule.action === "ask" && rule.phases.includes("answer"))
            problem("phases", "askNotForAnswers");
        if (rule.action === "route" && !rule.routeTo) problem("routeTo", "routeNeedsModel");
        if (
            rule.action === "route" &&
            rule.phases.some((phase) => phase === "answer" || phase === "tool_call")
        ) {
            problem("phases", "routeOnlyBefore");
        }
        for (const condition of leaves) {
            if (condition.type === "target" && !condition.hosts.length && !condition.paths.length) {
                problem("when", "targetEmpty");
            }
            if (condition.type !== "regex") continue;
            try {
                new SafeRegex(condition.pattern);
            } catch (error) {
                if (!(error instanceof PatternError)) throw error;
                problem("when", "badPattern");
            }
        }
    });
export type Definition = z.infer<typeof definitionSchema>;

export const ruleInputSchema = z.object({
    name: z.string().trim().min(1).max(80),
    mode: z.enum(MODES),
    definition: definitionSchema
});
export type RuleInput = z.infer<typeof ruleInputSchema>;

export interface Rule extends RuleInput {
    id: string;
    level: Level;
    /** "" for the whole Polaris, else the organization or the person. */
    ownerId: string;
    position: number;
    version: number;
    /** What is stored no longer reads: whoever it covers is sent nothing. */
    unreadable?: boolean;
}

export function isGroup(condition: Leaf | Group): condition is Group {
    return "match" in condition;
}

export function leavesOf(condition: Leaf | Group): Leaf[] {
    return isGroup(condition) ? condition.conditions.flatMap(leavesOf) : [condition];
}

export function isContent(condition: Leaf): boolean {
    return (
        condition.type === "contains" || condition.type === "regex" || condition.type === "detector"
    );
}
