/**
 * The rules behind a knob's program list, kept apart from the drawing so they
 * can be tested: the device's `programs` setting read into knob lists and
 * per-category overrides and written back, and what each list holds.
 *
 * Mirrors `crates/polaris-stream100/src/audio.rs`: entries split on `;` or a
 * new line, name and programs on the first `:` or `=`; `2: Spotify` is a knob's
 * own list (the first one for a knob wins), `games+: javaw` puts a program in a
 * category and `games-: CurseForge` takes it out, an exclusion winning. Anything
 * else in the line is kept as it was.
 */

export const RULE_CATEGORIES = ["calls", "music", "games", "browser", "system", "other"] as const;
export type RuleCategory = (typeof RULE_CATEGORIES)[number];

export const MAX_APPS = 16;
export const MAX_LENGTH = 200;
const KNOBS = 4;
const VENDORS = ["microsoft", "google", "apple", "adobe", "mozilla", "steam"];

export interface Rules {
    knobs: string[][];
    include: Record<RuleCategory, string[]>;
    exclude: Record<RuleCategory, string[]>;
    rest: string[];
}

export interface RunningProgram {
    readonly name: string;
    readonly playing: boolean;
    readonly category: RuleCategory | null;
}

/** What a list is for: one knob's own programs, or a category the device sorts programs into. */
export type Scope = { readonly kind: "knob"; readonly knob: number } | { readonly kind: "category"; readonly category: RuleCategory };

export type MemberKind = "added" | "automatic" | "excluded";

export interface Member {
    readonly name: string;
    readonly kind: MemberKind;
    readonly playing: boolean;
    readonly running: boolean;
}

/** A name reduced to its letters and digits, lowercased, without a folder or `.exe`. */
export function compact(name: string): string {
    const base = (String(name || "").trim().split(/[/\\]/).pop() ?? "").toLowerCase();
    return (base.endsWith(".exe") ? base.slice(0, -4) : base).replace(/[^a-z0-9]/g, "");
}

/** Whether a program named in the rules (`app`) is the running `program`, as the device decides it. */
export function appMatches(app: string, program: string): boolean {
    const wanted = compact(app);
    const running = compact(program);
    if (!wanted || !running) return false;
    if (wanted === running) return true;
    const [short, long] = wanted.length < running.length ? [wanted, running] : [running, wanted];
    if (short.length >= 4 && long.startsWith(short)) return true;
    const first = (String(app).split(/[^A-Za-z0-9]/).find((word) => word !== "") ?? "").toLowerCase();
    return first.length >= 5 && !VENDORS.includes(first) && running.startsWith(first);
}

/** A program name as one list item: no control characters, nor the separators that would split it. */
export function cleanName(name: string): string {
    // eslint-disable-next-line no-control-regex
    return String(name || "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").replace(/[,;]/g, " ").trim().slice(0, 120);
}

function appList(text: string): string[] {
    return text.split(/[,;\n]/).map(cleanName).filter((app) => app !== "").slice(0, MAX_APPS);
}

function byCategory(): Record<RuleCategory, string[]> {
    return Object.fromEntries(RULE_CATEGORIES.map((category) => [category, []])) as unknown as Record<RuleCategory, string[]>;
}

function addUnique(list: string[], app: string): void {
    if (list.length < MAX_APPS && !list.some((named) => compact(named) === compact(app))) list.push(app);
}

/** The `programs` setting read into knob lists, overrides by category, and whatever else it held. */
export function parseRules(text: string): Rules {
    const rules: Rules = { knobs: Array.from({ length: KNOBS }, () => []), include: byCategory(), exclude: byCategory(), rest: [] };
    const seen = new Set<number>();
    for (const raw of String(text || "").split(/[;\n]/)) {
        const entry = raw.trim();
        if (!entry) continue;
        const at = entry.search(/[:=]/);
        if (at < 0) continue;
        const name = entry.slice(0, at).trim().toLowerCase();
        const apps = entry.slice(at + 1);
        if (/^[1-4]$/.test(name)) {
            const knob = Number(name) - 1;
            if (seen.has(knob)) continue;
            seen.add(knob);
            rules.knobs[knob] = appList(apps);
            continue;
        }
        const sign = name.slice(-1);
        const category = name.slice(0, -1).trim() as RuleCategory;
        if ((sign === "+" || sign === "-") && RULE_CATEGORIES.includes(category)) {
            const list = (sign === "+" ? rules.include : rules.exclude)[category];
            for (const app of appList(apps)) addUnique(list, app);
            continue;
        }
        rules.rest.push(entry);
    }
    return rules;
}

/** The rules written back as one line, knobs first, then the overrides, then what was kept. */
export function serializeRules(rules: Rules): string {
    const entries: string[] = [];
    rules.knobs.forEach((apps, index) => {
        if (apps.length) entries.push(`${index + 1}: ${apps.join(", ")}`);
    });
    for (const category of RULE_CATEGORIES) {
        if (rules.include[category].length) entries.push(`${category}+: ${rules.include[category].join(", ")}`);
        if (rules.exclude[category].length) entries.push(`${category}-: ${rules.exclude[category].join(", ")}`);
    }
    return [...entries, ...rules.rest].join("; ");
}

function copyRules(rules: Rules): Rules {
    const copy = (lists: Record<RuleCategory, string[]>) => Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, [...list]])) as unknown as Record<RuleCategory, string[]>;
    return { knobs: rules.knobs.map((apps) => [...apps]), include: copy(rules.include), exclude: copy(rules.exclude), rest: [...rules.rest] };
}

function excludedFrom(rules: Rules, category: RuleCategory, name: string): boolean {
    return rules.exclude[category].some((app) => appMatches(app, name));
}

/**
 * The category a running program counts in under these rules: one put in a
 * category by hand goes there, one taken out of its own falls to Other, and one
 * taken out of Other as well counts nowhere (null).
 */
export function effectiveCategory(rules: Rules, program: Pick<RunningProgram, "name" | "category">): RuleCategory | null {
    for (const category of RULE_CATEGORIES) {
        if (rules.include[category].some((app) => appMatches(app, program.name)) && !excludedFrom(rules, category, program.name)) return category;
    }
    const reported = program.category;
    if (reported === null || !excludedFrom(rules, reported, program.name)) return reported;
    return excludedFrom(rules, "other", program.name) ? null : "other";
}

/**
 * What a list holds: the programs put there by hand (`added`), the running ones
 * that count there by the device's own rules (`automatic`, categories only),
 * and the ones taken out (`excluded`, categories only).
 */
export function members(rules: Rules, running: readonly RunningProgram[], scope: Scope): Member[] {
    const playing = (name: string) => running.some((program) => program.playing && appMatches(name, program.name));
    const isRunning = (name: string) => running.some((program) => appMatches(name, program.name));
    if (scope.kind === "knob") return (rules.knobs[scope.knob] ?? []).map((name) => ({ name, kind: "added", playing: playing(name), running: isRunning(name) }));
    const { category } = scope;
    const out: Member[] = rules.include[category].map((name) => ({ name, kind: "added", playing: playing(name), running: isRunning(name) }));
    for (const program of running) {
        if (effectiveCategory(rules, program) !== category) continue;
        if (out.some((member) => appMatches(member.name, program.name) || compact(member.name) === compact(program.name))) continue;
        out.push({ name: program.name, kind: "automatic", playing: program.playing, running: true });
    }
    for (const name of rules.exclude[category]) out.push({ name, kind: "excluded", playing: playing(name), running: isRunning(name) });
    return out;
}

/** The running programs that are not in the list yet, so one click can add them. */
export function suggestions(listed: readonly Member[], running: readonly RunningProgram[]): RunningProgram[] {
    return running.filter((program) => !listed.some((member) => member.kind !== "excluded" && (compact(member.name) === compact(program.name) || appMatches(member.name, program.name))));
}

/** A program added to the list: in the knob's own list, or counted in the category (an exclusion of it is lifted). */
export function addTo(rules: Rules, scope: Scope, program: Pick<RunningProgram, "name" | "category">): Rules {
    const next = copyRules(rules);
    const name = cleanName(program.name);
    if (!name) return next;
    if (scope.kind === "knob") {
        const list = next.knobs[scope.knob];
        if (list && !list.some((app) => compact(app) === compact(name))) list.push(name);
        return next;
    }
    const { category } = scope;
    next.exclude[category] = next.exclude[category].filter((app) => !appMatches(app, name));
    for (const other of RULE_CATEGORIES) {
        if (other !== category) next.include[other] = next.include[other].filter((app) => !appMatches(app, name));
    }
    const already = next.include[category].some((app) => appMatches(app, name));
    if (!already && effectiveCategory(next, { name, category: program.category }) !== category) next.include[category].push(name);
    return next;
}

/** A program taken out: one put there by hand is no longer, one there by the rules is excluded. */
export function removeFrom(rules: Rules, scope: Scope, member: Pick<Member, "name" | "kind">): Rules {
    const next = copyRules(rules);
    if (scope.kind === "knob") {
        next.knobs[scope.knob] = (next.knobs[scope.knob] ?? []).filter((app) => compact(app) !== compact(member.name));
        return next;
    }
    const { category } = scope;
    if (member.kind === "added") {
        next.include[category] = next.include[category].filter((app) => compact(app) !== compact(member.name));
        return next;
    }
    const name = cleanName(member.name);
    if (name && !excludedFrom(next, category, name)) next.exclude[category].push(name);
    return next;
}

/** An excluded program put back: its exclusion is dropped. */
export function restoreTo(rules: Rules, scope: Scope, name: string): Rules {
    const next = copyRules(rules);
    if (scope.kind === "category") next.exclude[scope.category] = next.exclude[scope.category].filter((app) => compact(app) !== compact(name));
    return next;
}

/** Whether the rules fit the setting: at most 16 programs in a list and 200 characters in all. */
export function fits(rules: Rules, limit = MAX_LENGTH): boolean {
    const lists = [...rules.knobs, ...Object.values(rules.include), ...Object.values(rules.exclude)];
    return lists.every((list) => list.length <= MAX_APPS) && serializeRules(rules).length <= limit;
}

/** The letter shown on a program's badge. */
export function initial(name: string): string {
    const letter = String(name || "").match(/[\p{L}\p{N}]/u);
    return letter ? letter[0]!.toUpperCase() : "?";
}

/** The knob action's list: `apps` is the knob's own, a category name sorts programs by what they are. */
export function scopeFor(action: string, knob: number): Scope | null {
    if (action === "apps") return { kind: "knob", knob };
    return (RULE_CATEGORIES as readonly string[]).includes(action) ? { kind: "category", category: action as RuleCategory } : null;
}
