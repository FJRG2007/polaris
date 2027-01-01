/**
 * A project's own say in grouping and ownership.
 *
 * A fingerprint rule puts every event it matches into one issue, whatever its
 * stack says. An ownership rule gives a new issue to a person when a file in its
 * stack is theirs. Both are pure here, so what a pattern matches can be tested
 * without a database.
 */

import { z } from "zod";

export const RULE_FIELDS = ["type", "message", "path"] as const;
export type RuleField = (typeof RULE_FIELDS)[number];

const id = z.string().regex(/^[\w-]{1,64}$/);
const pattern = z.string().trim().min(1).max(300);

export const fingerprintRuleSchema = z.object({ id, field: z.enum(RULE_FIELDS), pattern });
export const ownershipRuleSchema = z.object({ id, pattern, userId: z.string().uuid() });

export type FingerprintRule = z.infer<typeof fingerprintRuleSchema>;
export type OwnershipRule = z.infer<typeof ownershipRuleSchema>;

export const fingerprintRulesSchema = z.array(fingerprintRuleSchema).max(200);
export const ownershipRulesSchema = z.array(ownershipRuleSchema).max(200);

/** A stored column of rules, dropping whatever does not read. */
export function readRules<S extends z.ZodTypeAny>(column: string | null | undefined, rule: S): z.output<S>[] {
    if (!column) return [];
    try {
        const list: unknown = JSON.parse(column);
        if (!Array.isArray(list)) return [];
        return list.flatMap((entry) => {
            const read = rule.safeParse(entry);
            return read.success ? [read.data] : [];
        });
    } catch {
        return [];
    }
}

/**
 * Whether `value` contains `pattern`, where `*` stands for anything. Case is
 * ignored. Matched by walking the literal parts rather than by building a
 * regular expression, so no pattern somebody types can make an ingest backtrack.
 */
export function matchesPattern(value: string, wanted: string): boolean {
    const text = value.toLowerCase();
    let from = 0;
    for (const part of wanted.toLowerCase().split("*")) {
        const at = text.indexOf(part, from);
        if (at === -1) return false;
        from = at + part.length;
    }
    return true;
}

export interface RuleSubject {
    readonly type: string;
    readonly value: string;
    readonly culprit: string;
    readonly transaction?: string | null;
    readonly frames: readonly { readonly file: string; readonly inApp: boolean }[];
}

/** The application's own files where a stack names any, else all of them. */
function pathsOf(event: RuleSubject): string[] {
    const own = event.frames.filter((frame) => frame.inApp);
    const files = (own.length > 0 ? own : event.frames).map((frame) => frame.file);
    return [...files, event.transaction ?? "", event.culprit].filter(Boolean);
}

export function matchFingerprintRule(
    rules: readonly FingerprintRule[],
    event: RuleSubject
): FingerprintRule | null {
    return (
        rules.find((rule) => {
            if (rule.field === "type") return matchesPattern(event.type, rule.pattern);
            if (rule.field === "message") return matchesPattern(event.value, rule.pattern);
            return pathsOf(event).some((path) => matchesPattern(path, rule.pattern));
        }) ?? null
    );
}

/** Who a new issue belongs to: the last rule that matches, as in CODEOWNERS. */
export function ownerFor(rules: readonly OwnershipRule[], event: RuleSubject): string | null {
    const paths = pathsOf(event);
    const matching = rules.filter((rule) => paths.some((path) => matchesPattern(path, rule.pattern)));
    return matching[matching.length - 1]?.userId ?? null;
}
