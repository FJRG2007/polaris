/**
 * The decision: which rules match one piece of what goes to or comes from a
 * model, and what they do with it. Pure - no database, no clock of its own.
 *
 * Each list (the whole Polaris, each organization, the person) is walked in
 * order as the firewall walks its rules: block, ask and route decide and stop
 * that list, allow stops it too, redact and log record and carry on. The lists
 * are then combined by strictness, so an allow only ever ends its own list and
 * a lower one can never loosen a higher one.
 */

import { PatternBudgetError, SafeRegex, StepBudget, type Span } from "@/lib/polar/rules/regex";
import {
    DETECTOR_LABEL,
    detect,
    detectorPendingFrom,
    mask,
    type DetectorId
} from "@/lib/polar/rules/detectors";
import {
    isContent,
    isGroup,
    leavesOf,
    type Group,
    type Leaf,
    type Level,
    type Phase,
    type Rule
} from "@/lib/polar/rules/schema";

export interface Subject {
    userId: string | null;
    orgIds: readonly string[];
    teamIds: readonly string[];
    apiKeyId: string | null;
    agentId: string | null;
}

export interface Facts {
    phase: Phase;
    provider: string;
    model: string;
    /** What the content conditions read. */
    text: string;
    toolName?: string;
    /** A tool call's arguments, parsed. */
    args?: unknown;
    /** Characters of the whole thing being checked; `text.length` when absent. */
    size?: number;
    /** Estimated cost of the call in USD, when the price is known. */
    cost?: number | null;
    now: Date;
    /** Shared by everything checked for one request. */
    budget?: StepBudget;
}

export interface Hit extends Span {
    /** The word a placeholder is named by. */
    label: string;
    detector: DetectorId | null;
}

export interface Matched {
    rule: Rule;
    /** A masked sample of what matched, or "". */
    sample: string;
    kind: string;
    /** Recorded only: the rule is watching. */
    watching: boolean;
}

export interface Decision {
    block: Rule | null;
    ask: Rule | null;
    route: Rule | null;
    redactions: Array<Hit & { restore: boolean; rule: Rule }>;
    matched: Matched[];
}

const LEVEL_ORDER: Record<Level, number> = { instance: 0, org: 1, user: 2 };

/** The rules that concern this caller and model, in the order they are walked. */
export function applicable(
    rules: readonly Rule[],
    subject: Subject,
    provider: string,
    model: string
): Rule[] {
    return rules
        .filter((rule) => {
            if (rule.mode === "off") return false;
            if (rule.level === "org" && !subject.orgIds.includes(rule.ownerId)) return false;
            if (rule.level === "user" && rule.ownerId !== subject.userId) return false;
            const { who, providers, models } = rule.definition;
            if (providers.length && !providers.includes(provider)) return false;
            if (models.length && !models.includes(model)) return false;
            if (!who.teams.length && !who.users.length && !who.apiKeys.length && !who.agents.length)
                return true;
            return (
                who.teams.some((id) => subject.teamIds.includes(id)) ||
                (subject.userId !== null && who.users.includes(subject.userId)) ||
                (subject.apiKeyId !== null && who.apiKeys.includes(subject.apiKeyId)) ||
                (subject.agentId !== null && who.agents.includes(subject.agentId))
            );
        })
        .sort(
            (a, b) =>
                LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] ||
                a.ownerId.localeCompare(b.ownerId) ||
                a.position - b.position
        );
}

const patterns = new Map<string, SafeRegex>();
function compiled(source: string, ignoreCase: boolean): SafeRegex {
    const key = `${ignoreCase ? "i" : "s"}${source}`;
    let pattern = patterns.get(key);
    if (!pattern) {
        if (patterns.size > 2000) patterns.clear();
        patterns.set(key, (pattern = new SafeRegex(source, { ignoreCase })));
    }
    return pattern;
}

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every place `value` appears, ignoring case. */
function occurrences(text: string, value: string): Span[] {
    const found: Span[] = [];
    const pattern = new RegExp(escape(value), "gi");
    for (let match = pattern.exec(text); match && found.length < 1000; match = pattern.exec(text)) {
        found.push({ start: match.index, end: match.index + match[0].length });
    }
    return found;
}

/** A name against a pattern whose `*` stands for anything. */
export function globMatches(pattern: string, value: string): boolean {
    const parts = pattern.toLowerCase().split("*");
    const text = value.toLowerCase();
    if (parts.length === 1) return text === parts[0];
    if (!text.startsWith(parts[0]!) || !text.endsWith(parts.at(-1)!)) return false;
    let at = parts[0]!.length;
    for (const part of parts.slice(1, -1)) {
        const found = text.indexOf(part, at);
        if (found < 0) return false;
        at = found + part.length;
    }
    return at <= text.length - parts.at(-1)!.length;
}

function stringsOf(value: unknown): string[] {
    const found: string[] = [];
    const left = [value];
    while (left.length) {
        const item = left.pop();
        if (typeof item === "string") found.push(item);
        else if (item && typeof item === "object")
            Object.values(item).forEach((inside) => left.push(inside));
    }
    return found;
}

/** The hosts and paths a call's arguments name, in URLs or bare. */
export function targetsOf(args: unknown): { hosts: string[]; paths: string[] } {
    const hosts: string[] = [];
    const paths: string[] = [];
    for (const value of stringsOf(args)) {
        for (const match of value.matchAll(/\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s"'<>`]+/gi)) {
            try {
                const url = new URL(match[0]);
                if (url.hostname) hosts.push(url.hostname.toLowerCase().replace(/\.$/, ""));
                paths.push(url.pathname);
            } catch {
                continue;
            }
        }
        for (const word of value.split(/[\s"'=;|&<>()]+/)) {
            if (/^(\/|~\/|\.\.?\/|[A-Za-z]:\\)/.test(word)) paths.push(word);
            else if (/^([a-z0-9-]+\.)+[a-z]{2,24}(:\d+)?$/i.test(word))
                hosts.push(word.split(":")[0]!.toLowerCase());
        }
    }
    return { hosts, paths };
}

function inWindow(condition: Extract<Leaf, { type: "time" }>, now: Date): boolean {
    const options: Intl.DateTimeFormatOptions = {
        hourCycle: "h23",
        hour: "2-digit",
        minute: "2-digit",
        weekday: "short"
    };
    let parts: Intl.DateTimeFormatPart[];
    try {
        parts = new Intl.DateTimeFormat("en-US", {
            ...options,
            timeZone: condition.zone
        }).formatToParts(now);
    } catch {
        parts = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).formatToParts(
            now
        );
    }
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
    const at = `${part("hour")}:${part("minute")}`;
    const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(part("weekday"));
    if (condition.days.length && !condition.days.includes(day)) return false;
    // "22:00" to "06:00" runs over midnight.
    return condition.from <= condition.to
        ? at >= condition.from && at < condition.to
        : at >= condition.from || at < condition.to;
}

interface Result {
    holds: boolean;
    hits: Hit[];
    /** Too costly to settle: counts as holding, whatever the condition asks. */
    failed?: boolean;
}

function leafHits(leaf: Leaf, facts: Facts): Result {
    const spans = (found: Span[], label: string, detector: DetectorId | null) => ({
        holds: found.length > 0,
        hits: found.map((span) => ({ ...span, label, detector }))
    });
    const plain = (holds: boolean) => ({ holds, hits: [] as Hit[] });
    switch (leaf.type) {
        case "contains":
            return spans(
                leaf.values.flatMap((value) => occurrences(facts.text, value)),
                "TEXT",
                null
            );
        case "regex":
            try {
                return spans(
                    compiled(leaf.pattern, false).matches(facts.text, facts.budget),
                    "MATCH",
                    null
                );
            } catch (error) {
                if (!(error instanceof PatternBudgetError)) throw error;
                // A text too costly to search is treated as matching all of it.
                return {
                    ...spans([{ start: 0, end: facts.text.length }], "MATCH", null),
                    failed: true
                };
            }
        case "detector":
            return spans(
                detect(leaf.detector, facts.text),
                DETECTOR_LABEL[leaf.detector],
                leaf.detector
            );
        case "tool":
            return plain(
                facts.toolName !== undefined &&
                    leaf.names.some((name) => globMatches(name, facts.toolName!))
            );
        case "target": {
            if (facts.args === undefined) return plain(false);
            const targets = targetsOf(facts.args);
            const host = leaf.hosts.some((pattern) =>
                targets.hosts.some((value) => globMatches(pattern, value))
            );
            const path = leaf.paths.some((pattern) =>
                targets.paths.some((value) =>
                    pattern.includes("*") ? globMatches(pattern, value) : value.startsWith(pattern)
                )
            );
            return plain(host || path);
        }
        case "size":
            return plain((facts.size ?? facts.text.length) > leaf.over);
        case "cost":
            return plain(typeof facts.cost === "number" && facts.cost > leaf.over);
        case "time":
            return plain(inWindow(leaf, facts.now));
    }
}

export function holds(condition: Leaf | Group, facts: Facts): Result {
    if (!isGroup(condition)) return leafHits(condition, facts);
    const results = condition.conditions.map((entry) => holds(entry, facts));
    const settled = results.some((entry) => entry.holds && !entry.failed);
    const unsettled = results.some((entry) => entry.failed);
    if (condition.match === "none")
        return { holds: !settled, hits: [], failed: !settled && unsettled };
    const passed =
        condition.match === "all"
            ? results.every((entry) => entry.holds)
            : results.length === 0 || results.some((entry) => entry.holds);
    return {
        holds: passed,
        hits: passed ? results.flatMap((entry) => (entry.holds ? entry.hits : [])) : [],
        failed: passed && unsettled && (condition.match === "all" || !settled)
    };
}

export function decide(rules: readonly Rule[], asked: Facts): Decision {
    const facts = { ...asked, budget: asked.budget ?? new StepBudget() };
    const decision: Decision = { block: null, ask: null, route: null, redactions: [], matched: [] };
    const done = new Set<string>();
    for (const rule of rules) {
        const list = `${rule.level}:${rule.ownerId}`;
        const { definition } = rule;
        if (done.has(list) || !definition.phases.includes(facts.phase)) continue;
        const result = holds(definition.when, facts);
        // An allow nobody could settle lets nothing past the rules after it.
        if (!result.holds || (result.failed && definition.action === "allow")) continue;
        const watching = rule.mode === "monitor";
        const first = result.hits[0];
        decision.matched.push({
            rule,
            watching,
            kind: first ? (first.detector ?? first.label.toLowerCase()) : "",
            sample: first ? mask(facts.text.slice(first.start, first.end), first.detector) : ""
        });
        if (watching || definition.action === "log") continue;
        if (definition.action === "redact") {
            decision.redactions.push(
                ...result.hits.map((hit) => ({ ...hit, restore: definition.restore, rule }))
            );
            continue;
        }
        done.add(list);
        if (definition.action === "block") decision.block ??= rule;
        else if (definition.action === "ask") decision.ask ??= rule;
        else if (definition.action === "route") decision.route ??= rule;
    }
    return decision;
}

/**
 * The stable stand-ins of one call: the same value is always the same
 * placeholder, numbered in the order first seen, so a history sent again reads
 * the same. Lives only as long as the call; never stored or logged.
 */
export class Redactor {
    private readonly byValue = new Map<string, string>();
    private readonly counts = new Map<string, number>();
    private readonly back = new Map<string, string>();

    apply(text: string, hits: ReadonlyArray<Hit & { restore: boolean }>): string {
        if (!hits.length) return text;
        const ordered = [...hits].sort((a, b) => a.start - b.start || b.end - a.end);
        let out = "";
        let at = 0;
        for (let i = 0; i < ordered.length; i++) {
            const hit = ordered[i]!;
            if (hit.end <= at) continue;
            let end = hit.end;
            let restore = hit.restore;
            // Overlapping matches become one placeholder covering both.
            while (ordered[i + 1] && ordered[i + 1]!.start < end) {
                const next = ordered[++i]!;
                end = Math.max(end, next.end);
                restore &&= next.restore;
            }
            const start = Math.max(hit.start, at);
            out +=
                text.slice(at, start) +
                this.placeholder(text.slice(start, end), hit.label, restore);
            at = end;
        }
        return out + text.slice(at);
    }

    private placeholder(value: string, label: string, restore: boolean): string {
        let placeholder = this.byValue.get(value);
        if (!placeholder) {
            const next = (this.counts.get(label) ?? 0) + 1;
            this.counts.set(label, next);
            this.byValue.set(value, (placeholder = `[${label}_${next}]`));
        }
        if (restore) this.back.set(placeholder, value);
        return placeholder;
    }

    restore(text: string): string {
        return this.back.size
            ? text.replace(/\[[A-Z_]+_\d+\]/g, (found) => this.back.get(found) ?? found)
            : text;
    }

    /** Where a placeholder still being written begins. */
    pendingFrom(text: string): number {
        if (!this.back.size) return text.length;
        const open = /\[[A-Z_]*\d*$/.exec(text);
        return open ? open.index : text.length;
    }
}

const acts = ({ definition, mode }: Rule, phase: Phase): boolean =>
    definition.phases.includes(phase) && mode === "on" && definition.action !== "log";

/** Whether a rule that would act needs the whole text before it is judged. */
export function holdsWhole(rules: readonly Rule[], phase: Phase): boolean {
    return rules.some((rule) => acts(rule, phase) && needsWhole(rule.definition.when));
}

/** How many patterns are run to read one text in this phase. */
export function patternsOf(rules: readonly Rule[], phase: Phase): number {
    return rules
        .filter((rule) => rule.definition.phases.includes(phase))
        .flatMap((rule) => leavesOf(rule.definition.when))
        .reduce(
            (sum, leaf) =>
                sum + (leaf.type === "contains" ? leaf.values.length : isContent(leaf) ? 1 : 0),
            0
        );
}

/**
 * Where, in text still arriving, something a rule reads may not be finished.
 * A rule that needs the whole text to be judged holds all of it.
 */
export function pendingFrom(
    rules: readonly Rule[],
    phase: Phase,
    text: string,
    budget = new StepBudget()
): number {
    let from = text.length;
    for (const rule of rules) {
        const { definition } = rule;
        if (!acts(rule, phase)) continue;
        if (needsWhole(definition.when)) return 0;
        for (const leaf of leavesOf(definition.when)) {
            if (leaf.type === "detector")
                from = Math.min(from, detectorPendingFrom(leaf.detector, text, budget));
            else if (leaf.type === "regex")
                from = Math.min(from, compiled(leaf.pattern, false).pendingFrom(text, budget));
            else if (leaf.type === "contains") {
                for (const value of leaf.values) {
                    from = Math.min(from, compiled(escape(value), true).pendingFrom(text, budget));
                }
            }
        }
    }
    return from;
}

/** Whether part of the text cannot settle the condition. */
function needsWhole(condition: Leaf | Group): boolean {
    if (!isGroup(condition)) return condition.type === "size";
    if (condition.match === "none" && leavesOf(condition).some(isContent)) return true;
    const reading = condition.conditions.filter((entry) => leavesOf(entry).some(isContent)).length;
    if (condition.match === "all" && reading > 1) return true;
    return condition.conditions.some(needsWhole);
}
