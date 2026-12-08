/**
 * Which model a subagent runs on.
 *
 * A session's main model is chosen for the hard part of the work. Most of what
 * it delegates is not hard: reading files, searching, running a test. Sending
 * those to the same model spends its price on work a smaller one does equally
 * well, so by default each kind of task goes to the tier that fits it:
 * exploring to the fastest, implementing to the middle, planning to the
 * strongest. An operator who wants one model for everything picks it.
 *
 * The rules, in one place so the Claude Code session, the native agent and the
 * translation pass cannot drift apart:
 *
 *   - A tier setting with two modes. `task` (the default) routes by role; `one`
 *     runs every subagent on a single model.
 *   - A role never runs on a stronger model than its session: when the session's
 *     own model ranks below the role's, the role inherits it.
 *   - Enigma can route subagents itself. When the session's Enigma settings
 *     carry `subagent-models` (and it is not `off`), Polaris writes neither the
 *     definitions nor the environment, so there is one router and not two.
 *
 * Everything here is pure: the callers write the files and the environment.
 */

import type { ResolvedEnigma } from "./enigma.js";

export const SUBAGENT_MODES = ["task", "one"] as const;
export type SubagentMode = (typeof SUBAGENT_MODES)[number];

/** `model` is only read in `one` mode. An empty one there means "no choice yet"
 *  and behaves as `task`. */
export interface SubagentModels {
    readonly mode: SubagentMode;
    readonly model: string;
}

/** Works on every install with no configuration. */
export const DEFAULT_SUBAGENT_MODELS: SubagentModels = { mode: "task", model: "" };

/** What a subagent is for, which is what decides its model. */
export const SUBAGENT_ROLES = ["explore", "implement", "plan", "translate"] as const;
export type SubagentRole = (typeof SUBAGENT_ROLES)[number];

/** Claude Code's model aliases, weakest to strongest. */
export const MODEL_TIERS = ["haiku", "sonnet", "opus"] as const;
export type ModelTier = (typeof MODEL_TIERS)[number];

/** The role table. Translation starts on the cheap tier and escalates on a failed check. */
export const ROLE_TIERS: Readonly<Record<SubagentRole, ModelTier>> = {
    explore: "haiku",
    implement: "sonnet",
    plan: "opus",
    translate: "haiku"
};

/** The tier a failed translation is re-run on. */
export const ESCALATION_TIER: ModelTier = "sonnet";

/** A model id that can travel in an environment value and a frontmatter line. */
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/;

export function isSafeModelId(value: string): boolean {
    return SAFE_MODEL.test(value);
}

/** Read a stored value. Anything unrecognized is null: inherit, not a default. */
export function parseSubagentModels(raw: unknown): SubagentModels | null {
    if (!raw || typeof raw !== "object") return null;
    const record = raw as Record<string, unknown>;
    if (typeof record.mode !== "string" || !(SUBAGENT_MODES as readonly string[]).includes(record.mode))
        return null;
    const model = typeof record.model === "string" ? record.model.trim() : "";
    return { mode: record.mode as SubagentMode, model: isSafeModelId(model) ? model : "" };
}

/** `one` with a usable model; everything else routes by task. */
export function pinnedSubagentModel(settings: SubagentModels): string | null {
    return settings.mode === "one" && isSafeModelId(settings.model) ? settings.model : null;
}

/**
 * The tier a session model id belongs to, from its name; null when it names no
 * tier this table knows (another vendor's model, a custom id).
 */
export function tierOfModel(model: string | null | undefined): ModelTier | null {
    const name = (model ?? "").toLowerCase();
    for (const tier of MODEL_TIERS) if (name.includes(tier)) return tier;
    return null;
}

const rank = (tier: ModelTier): number => MODEL_TIERS.indexOf(tier);

/**
 * What a role runs on inside a session: the role's tier, or `inherit` when the
 * session's own model is cheaper than that. An unknown session model keeps the
 * role's tier, since there is nothing to compare it with.
 */
export function modelForRole(role: SubagentRole, sessionModel?: string | null): ModelTier | "inherit" {
    const wanted = ROLE_TIERS[role];
    const own = tierOfModel(sessionModel);
    return own !== null && rank(own) < rank(wanted) ? "inherit" : wanted;
}

/** Whether Enigma already routes this session's subagents. */
export function enigmaRoutesSubagents(resolved: Pick<ResolvedEnigma, "enabled" | "config">): boolean {
    if (!resolved.enabled) return false;
    const value = resolved.config["subagent-models"];
    return typeof value === "string" && value !== "" && value !== "off";
}

/** The Claude Code environment for `one` mode. Empty otherwise. */
export function subagentEnv(settings: SubagentModels): Record<string, string> {
    const model = pinnedSubagentModel(settings);
    return model ? { CLAUDE_CODE_SUBAGENT_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1" } : {};
}

interface AgentDefinition {
    readonly name: string;
    readonly role: Exclude<SubagentRole, "translate">;
    readonly description: string;
    readonly tools: string;
    readonly body: string;
}

const DEFINITIONS: readonly AgentDefinition[] = [
    {
        name: "polaris-explorer",
        role: "explore",
        description:
            "Searches and reads code to answer a question. Use it to find where something lives or to read files and summarize them, without editing anything.",
        tools: "Read, Grep, Glob, Bash",
        body: "You explore a codebase and report what you found: paths, line numbers and the facts asked for. You never edit files. Answer the question you were given and stop."
    },
    {
        name: "polaris-implementer",
        role: "implement",
        description:
            "Makes a well-specified change: implements a feature, fixes a bug whose cause is known, writes or updates tests, runs them and reports the result.",
        tools: "Read, Edit, Write, Grep, Glob, Bash",
        body: "You implement the change you were given, in the style of the code around it, and verify it by running the relevant tests. Report what changed and what you ran."
    },
    {
        name: "polaris-planner",
        role: "plan",
        description:
            "Designs an approach before code is written: architecture, trade-offs, hard debugging where the cause is not yet known. Use it for decisions that are expensive to get wrong.",
        tools: "Read, Grep, Glob, Bash",
        body: "You design the approach and return a concrete plan: the files involved, the order of the steps, the risks and how to check each one. You do not edit files."
    }
];

/** Definitions are written under this prefix; the boot decoder never overwrites a file of the repository's own. */
export const SUBAGENT_DEFINITION_PREFIX = ".claude/agents/";

/** One agent definition file with its model in the frontmatter. */
function renderAgentDefinition(def: AgentDefinition, model: string): string {
    return [
        "---",
        `name: ${def.name}`,
        `description: ${def.description}`,
        `tools: ${def.tools}`,
        `model: ${model}`,
        "---",
        "",
        def.body,
        ""
    ].join("\n");
}

/**
 * The definitions a `task` session gets, as `{path: text}` in the shape the boot
 * script's agent-files decoder takes. Empty when subagents are pinned to one model.
 */
export function subagentDefinitionFiles(
    settings: SubagentModels,
    sessionModel?: string | null
): Record<string, string> {
    if (pinnedSubagentModel(settings)) return {};
    const files: Record<string, string> = {};
    for (const def of DEFINITIONS) {
        files[`${SUBAGENT_DEFINITION_PREFIX}${def.name}.md`] = renderAgentDefinition(
            def,
            modelForRole(def.role, sessionModel)
        );
    }
    return files;
}

/** Native agent subagent types and the role each is. */
export const NATIVE_TYPE_ROLES: Readonly<Record<string, SubagentRole>> = {
    Explore: "explore",
    Plan: "plan",
    "general-purpose": "implement"
};

/**
 * The model id per native subagent type. Model ids there are provider strings,
 * so none is ever guessed: `one` pins the operator's choice for every type, and
 * `task` sends only exploring to `cheaperSibling` (the weaker model the session
 * model's catalogue entry names). Planning and implementing stay on the
 * session's model, which is never weaker than their role. With no sibling the
 * map is empty and every subagent inherits.
 */
export function nativeRoleModels(settings: SubagentModels, cheaperSibling: string | null): Record<string, string> {
    const pinned = pinnedSubagentModel(settings);
    if (pinned) return Object.fromEntries(Object.keys(NATIVE_TYPE_ROLES).map((type) => [type, pinned]));
    return cheaperSibling && isSafeModelId(cheaperSibling) ? { Explore: cheaperSibling } : {};
}

/* ---------------------------------------------------------------- translation */

/** One message pair: the source copy and a candidate translation. */
export interface TranslationPair {
    readonly key: string;
    readonly source: string;
    readonly target: string;
}

function findClose(text: string, open: number): number | null {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        const ch = text[i];
        if (ch === "'" && (text[i + 1] === "{" || text[i + 1] === "}")) {
            i++;
            continue;
        }
        if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) return i;
    }
    return null;
}

/**
 * What an ICU message has to keep: its arguments with their kinds, and the
 * branches of every plural or select. Null when the braces do not balance.
 */
export function icuSignature(message: string): string[] | null {
    const out: string[] = [];
    const branches = (text: string, prefix: string): boolean => {
        let i = 0;
        while (i < text.length) {
            while (i < text.length && /\s/.test(text[i] ?? "")) i++;
            if (i >= text.length) break;
            const open = text.indexOf("{", i);
            if (open === -1) return false;
            const selector = text.slice(i, open).replace(/^offset:\d+\s*/, "").trim();
            if (!selector) return false;
            const close = findClose(text, open);
            if (close === null) return false;
            out.push(`${prefix}${selector}`);
            const nested = icuSignature(text.slice(open + 1, close));
            if (nested === null) return false;
            for (const entry of nested) out.push(`${prefix}${selector}>${entry}`);
            i = close + 1;
        }
        return true;
    };
    let i = 0;
    while (i < message.length) {
        const ch = message[i];
        if (ch === "'" && (message[i + 1] === "{" || message[i + 1] === "}")) {
            i += 2;
            continue;
        }
        if (ch === "}") return null;
        if (ch !== "{") {
            i++;
            continue;
        }
        const close = findClose(message, i);
        if (close === null) return null;
        const inner = message.slice(i + 1, close);
        const first = inner.indexOf(",");
        const name = (first === -1 ? inner : inner.slice(0, first)).trim();
        if (!name) return null;
        const rest = first === -1 ? "" : inner.slice(first + 1);
        const second = rest.indexOf(",");
        const kind = (second === -1 ? rest : rest.slice(0, second)).trim();
        out.push(kind ? `${name}:${kind}` : name);
        if (/^(plural|selectordinal|select)$/.test(kind) && !branches(rest.slice(second + 1), `${name}.`)) return null;
        i = close + 1;
    }
    return out.sort();
}

/** Same room as the lengths test gives a translation: a quarter more, at least three characters. */
export function lengthBudget(length: number): number {
    return length + Math.max(3, Math.ceil(length * 0.25));
}

const NO_LETTERS = /^[^\p{L}]*$/u;

export type TranslationFault = "empty" | "icu" | "placeholders" | "length" | "untranslated";

/**
 * The deterministic checks one translation has to pass; every fault found, empty
 * when it is good. `keepsSource` is for terms the target language leaves as they
 * are (a brand, a unit), which the caller names.
 */
export function checkTranslation(pair: TranslationPair, keepsSource = false): TranslationFault[] {
    if (!pair.target.trim()) return ["empty"];
    const faults: TranslationFault[] = [];
    const want = icuSignature(pair.source);
    const got = icuSignature(pair.target);
    if (got === null) faults.push("icu");
    else if (want !== null && want.join("\n") !== got.join("\n")) faults.push("placeholders");
    if (pair.target.length > lengthBudget(pair.source.length)) faults.push("length");
    if (!keepsSource && !NO_LETTERS.test(pair.source) && pair.source.trim() === pair.target.trim())
        faults.push("untranslated");
    return faults;
}

/** Keys that differ between the source catalogue and a translated one. */
export function keySetFaults(
    source: Readonly<Record<string, string>>,
    target: Readonly<Record<string, string>>
): { missing: string[]; extra: string[] } {
    return {
        missing: Object.keys(source).filter((key) => !(key in target)),
        extra: Object.keys(target).filter((key) => !(key in source))
    };
}

/** Translates items on one model. The caller owns the call to the model. */
export type TranslateFn = (
    items: readonly { key: string; source: string }[],
    model: string
) => Promise<Record<string, string>>;

export interface TranslatedItem {
    readonly key: string;
    readonly text: string;
    /** The model whose output was kept. */
    readonly model: string;
    readonly escalated: boolean;
    /** Faults of the kept text; empty means it passed. */
    readonly faults: TranslationFault[];
}

export interface TranslationRun {
    readonly items: TranslatedItem[];
    readonly missing: string[];
    readonly extra: string[];
}

/**
 * Translate on the cheap model, check every item, and re-run only the items that
 * failed on the stronger one. The stronger model's answer is kept whether or not
 * it passes, and its faults are reported, so a failure is visible and never
 * shipped as good.
 */
export async function translateWithEscalation(options: {
    items: readonly { key: string; source: string; keepsSource?: boolean }[];
    translate: TranslateFn;
    cheapModel: string;
    strongModel: string;
}): Promise<TranslationRun> {
    const { items, translate, cheapModel, strongModel } = options;
    const keeps = new Map(items.map((item) => [item.key, item.keepsSource === true]));
    const plain = items.map(({ key, source }) => ({ key, source }));
    const first = await translate(plain, cheapModel);
    const done = new Map<string, TranslatedItem>();
    const retry: { key: string; source: string }[] = [];
    for (const item of plain) {
        const text = first[item.key] ?? "";
        const faults = checkTranslation({ ...item, target: text }, keeps.get(item.key));
        if (faults.length === 0)
            done.set(item.key, { key: item.key, text, model: cheapModel, escalated: false, faults });
        else retry.push(item);
    }
    if (retry.length > 0) {
        const second = await translate(retry, strongModel);
        for (const item of retry) {
            const text = second[item.key] ?? "";
            const faults = checkTranslation({ ...item, target: text }, keeps.get(item.key));
            done.set(item.key, { key: item.key, text, model: strongModel, escalated: true, faults });
        }
    }
    const result = plain.map((item) => done.get(item.key) as TranslatedItem);
    return {
        items: result,
        ...keySetFaults(
            Object.fromEntries(plain.map((item) => [item.key, item.source])),
            Object.fromEntries(result.map((item) => [item.key, item.text]))
        )
    };
}
