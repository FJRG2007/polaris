/**
 * What an agent did, the way Polar shows it while it works and after: every
 * tool call as one `ActionStep` that knows what kind of work it was and what
 * it acted on, and consecutive steps of one kind folded into an
 * `ActionGroup` that reads as one line - "Ran 4 commands", "Read 3 files,
 * searched for 2 patterns", "Edited polar.json", "Running 2 subagents" - the
 * way the Claude Code app folds its own.
 *
 * One model for both of Polar's threads: a Code session's stored steps
 * (`code-steps.ts`, whose input is a string and sometimes JSON) and a chat's
 * tool parts (whose input is the object the model sent). Everything here is
 * cheap enough to run on every poll of a long thread: the output is kept as
 * it came, and what is read out of it (hits, sources, a diff) is worked out
 * only by the step that is opened. Pure and client-safe; takes the translator
 * it is given.
 */

import * as steps from "@/lib/polar/code-steps";
import type { NamespaceTranslator } from "@/lib/i18n/types";

type Translate = NamespaceTranslator<"polar">;

/** Where a step is: still running, waiting on the person, or ended one way. */
export const ACTION_STATES = ["running", "waiting", "done", "failed", "denied", "ended"] as const;
export type ActionState = (typeof ACTION_STATES)[number];

/**
 * What a group is made of. Steps of one family in a row fold into one line:
 * every shell command; reading, listing and searching the code (Claude Code
 * says those in one line too); edits; the web; subagents; one MCP server's
 * tools; the to-do list. Any other tool folds only with itself.
 */
export type ActionFamily =
    "command" | "explore" | "edit" | "web" | "task" | "todo" | "mcp" | "other";

export interface TodoItem {
    readonly text: string;
    readonly status: "pending" | "in_progress" | "completed";
}

export interface ActionStep {
    /** Stable across reads: the stored row's id or the tool call's id. */
    readonly id: string;
    /** The tool's own name, or the agent's title for the call. */
    readonly name: string;
    readonly verb: steps.CodeStepVerb;
    readonly family: ActionFamily;
    readonly state: ActionState;
    /** The caller's own words for this one step, when it has better ones than
     *  the table (Polar's chat names the repository a read was in). */
    readonly title: string | null;
    /** The model's short account of the call: Bash's `description`, a
     *  subagent's task. Said as written; it is the model's language. */
    readonly description: string | null;
    readonly command: string | null;
    readonly path: string | null;
    /** The lines a read asked for, when it asked for some. */
    readonly range: { readonly from: number; readonly to: number | null } | null;
    readonly pattern: string | null;
    readonly query: string | null;
    readonly url: string | null;
    /** An MCP tool's server and its own name. */
    readonly server: string | null;
    readonly tool: string | null;
    /** The call's top-level arguments as `name: value`, each cut short. */
    readonly args: readonly (readonly [string, string])[];
    /** The replacements an edit made, in order; a Write is one from nothing. */
    readonly edits: readonly { readonly before: string; readonly after: string }[];
    /** A patch the call was given, when it was given one. */
    readonly patch: string | null;
    readonly todos: readonly TodoItem[];
    /** What came back, as text, without a fence an agent wrapped it in. */
    readonly output: string;
    /** A command's standard error, when it came back apart from its output. */
    readonly stderr: string;
    readonly exitCode: number | null;
    /** Why it failed, when the call itself said. */
    readonly error: string | null;
    /** The input as it was given, for a step nothing above could read. */
    readonly input: string;
    /** The original input object, for a chat step drawn as parameters. */
    readonly raw: unknown;
    /** When it started (epoch ms) and how long it took, when known. */
    readonly startedAt: number | null;
    readonly ms: number | null;
}

export interface ActionGroup {
    /** The first step's id: the group's identity for remembering it open. */
    readonly id: string;
    readonly family: ActionFamily;
    readonly steps: readonly ActionStep[];
}

/** The most characters of one argument a step keeps for its summary. */
const ARG_CHARS = 160;
/** The most arguments a summary names. */
const ARGS_MOST = 8;
/** The most characters of a replaced or written text kept for a diff. */
const EDIT_CHARS = 200_000;
/** The most to-do items read from one call. */
const TODOS_MOST = 200;

const FAMILY_OF: Readonly<Record<steps.CodeStepVerb, ActionFamily>> = {
    command: "command",
    shellOutput: "command",
    killShell: "command",
    edit: "edit",
    write: "edit",
    delete: "edit",
    read: "explore",
    list: "explore",
    grep: "explore",
    glob: "explore",
    // A language server's definitions and references: reading the code.
    lookup: "explore",
    webSearch: "web",
    webFetch: "web",
    task: "task",
    todo: "todo",
    // Reading the task list back carries no checklist to draw: its own words.
    readPlan: "other",
    ask: "other",
    plan: "other",
    skill: "other",
    memory: "other",
    meta: "other",
    other: "other"
};

function record(value: unknown): Record<string, unknown> | null {
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

function text(value: unknown): string | null {
    return typeof value === "string" && value.trim() !== "" ? value : null;
}

function firstText(source: Record<string, unknown> | null, keys: readonly string[]): string | null {
    if (!source) return null;
    for (const key of keys) {
        const found = text(source[key]);
        if (found !== null) return found;
    }
    return null;
}

function count(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

/** A string input read as the JSON object it may be; anything else stays text. */
function parsedInput(input: unknown): { object: Record<string, unknown> | null; text: string } {
    if (typeof input !== "string") {
        let shown = "";
        try {
            shown = input === undefined ? "" : (JSON.stringify(input) ?? "");
        } catch {
            shown = String(input);
        }
        return { object: record(input), text: shown };
    }
    const trimmed = input.trim();
    if (trimmed.startsWith("{")) {
        try {
            return { object: record(JSON.parse(trimmed)), text: input };
        } catch {
            // A summary cut at its stored length is no longer JSON: text it is.
        }
    }
    return { object: null, text: input };
}

/** What came back, as text, with a command's parts apart when it gave them. */
function readOutput(output: unknown): { text: string; stderr: string; exitCode: number | null } {
    if (output === undefined || output === null) return { text: "", stderr: "", exitCode: null };
    if (typeof output === "string")
        return { text: steps.stepOutputText(output), stderr: "", exitCode: null };
    const value = record(output);
    if (value) {
        const stdout = text(value.stdout);
        const stderr = text(value.stderr) ?? "";
        const exitCode = count(value.exitCode) ?? count(value.exit_code) ?? count(value.code);
        if (stdout !== null || stderr || exitCode !== null) {
            return {
                text: steps.stepOutputText(stdout ?? text(value.text) ?? ""),
                stderr: stderr.trimEnd(),
                exitCode
            };
        }
        const said =
            text(value.text) ?? text(value.output) ?? text(value.result) ?? text(value.content);
        if (said !== null) return { text: steps.stepOutputText(said), stderr: "", exitCode: null };
    }
    try {
        return { text: JSON.stringify(output, null, 2) ?? "", stderr: "", exitCode: null };
    } catch {
        return { text: String(output), stderr: "", exitCode: null };
    }
}

/** "Exit code 2" as the shells and Polar's own Bash end a failed run. Only
 *  the end of the output is looked at, so a long log costs nothing. */
function exitCodeIn(output: string): number | null {
    const tail = output.slice(-200);
    const found =
        /(?:^|\n)\s*(?:Exit code|exit code|exited with code|Exit status)[:\s]+(-?\d+)\s*$/.exec(
            tail
        );
    if (found) return Number(found[1]);
    const head = /^Exit code (-?\d+)\b/.exec(output.slice(0, 40));
    return head ? Number(head[1]) : null;
}

/** A command's exit code from what it returned, when it says one. Pure. */
export function commandExitOf(output: unknown): number | null {
    const read = readOutput(output);
    return read.exitCode ?? exitCodeIn(read.text);
}

function readTodos(source: Record<string, unknown> | null): TodoItem[] {
    const list = source
        ? Array.isArray(source.todos)
            ? source.todos
            : Array.isArray(source.plan)
              ? source.plan
              : null
        : null;
    if (!list) return [];
    const found: TodoItem[] = [];
    for (const item of list.slice(0, TODOS_MOST)) {
        const value = record(item);
        const said = firstText(value, ["content", "step", "text", "title"]);
        if (!value || said === null) continue;
        const status = value.status;
        found.push({
            text: said,
            status: status === "completed" || status === "in_progress" ? status : "pending"
        });
    }
    return found;
}

function readEdits(
    source: Record<string, unknown> | null,
    verb: steps.CodeStepVerb
): ActionStep["edits"] {
    if (!source) return [];
    const clip = (value: string) =>
        value.length > EDIT_CHARS ? value.slice(0, EDIT_CHARS) : value;
    const one = (value: Record<string, unknown> | null) => {
        if (!value) return null;
        const before =
            typeof value.old_string === "string"
                ? value.old_string
                : typeof value.oldText === "string"
                  ? value.oldText
                  : null;
        const after =
            typeof value.new_string === "string"
                ? value.new_string
                : typeof value.newText === "string"
                  ? value.newText
                  : null;
        return before !== null && after !== null
            ? { before: clip(before), after: clip(after) }
            : null;
    };
    if (Array.isArray(source.edits)) {
        return source.edits.flatMap((edit) => {
            const found = one(record(edit));
            return found ? [found] : [];
        });
    }
    const single = one(source);
    if (single) return [single];
    if (verb === "write" && typeof source.content === "string")
        return [{ before: "", after: clip(source.content) }];
    return [];
}

function readArgs(source: Record<string, unknown> | null): (readonly [string, string])[] {
    if (!source) return [];
    return Object.entries(source)
        .slice(0, ARGS_MOST)
        .map(([key, value]) => {
            let shown: string;
            if (typeof value === "string") shown = value;
            else {
                try {
                    shown = JSON.stringify(value) ?? "";
                } catch {
                    shown = String(value);
                }
            }
            shown = shown.replace(/\s+/g, " ").trim();
            return [
                key,
                shown.length > ARG_CHARS ? `${shown.slice(0, ARG_CHARS - 1)}…` : shown
            ] as const;
        });
}

/** An MCP tool's server and name: `mcp__github__create_issue`, Codex's
 *  `github/create_issue`. */
export function mcpToolOf(name: string): { server: string; tool: string } | null {
    const prefixed = /^mcp__(.+?)__(.+)$/.exec(name.trim());
    if (prefixed) return { server: prefixed[1]!, tool: prefixed[2]! };
    const slashed = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(name.trim());
    return slashed ? { server: slashed[1]!, tool: slashed[2]! } : null;
}

/** A call as the display reads it, before it is an `ActionStep`. */
export interface RawAction {
    readonly id: string;
    readonly name: string;
    /** An object (a chat part) or a string that may be JSON (a stored step). */
    readonly input: unknown;
    readonly output: unknown;
    readonly state: ActionState;
    readonly error?: string | null;
    readonly startedAt?: number | null;
    readonly ms?: number | null;
    readonly title?: string | null;
    /** The verb when the caller knows better than the tool's name. */
    readonly verb?: steps.CodeStepVerb;
    /** The kind a stored step was given, for a call titled by its command. */
    readonly kind?: steps.CodeStepKind;
    /** What the caller already read out of the input (a chat's repository
     *  read names its path; a web read its address). */
    readonly fields?: Partial<
        Pick<ActionStep, "command" | "path" | "query" | "url" | "pattern" | "description">
    >;
}

/** A call as one step of the display. Cheap: reads the input, keeps the
 *  output as text, and leaves anything that needs the whole output to the
 *  step that is opened. Pure. */
export function actionOf(raw: RawAction): ActionStep {
    const mcp = mcpToolOf(raw.name);
    const verb =
        raw.verb ??
        steps.verbOfStep({ name: raw.name, kind: raw.kind ?? steps.stepKindOf(raw.name) });
    const family: ActionFamily = mcp && verb === "other" ? "mcp" : FAMILY_OF[verb];
    const { object, text: inputText } = parsedInput(raw.input);
    // A stored step keeps only the part of its input a person knows it by.
    const bare = object === null && typeof raw.input === "string" ? raw.input.trim() : "";
    const output = readOutput(raw.output);
    const failed = raw.state === "failed";
    const exitCode =
        output.exitCode ??
        (family === "command"
            ? exitCodeIn(failed ? (raw.error ?? output.text) : output.text)
            : null);
    const fields = raw.fields ?? {};
    const command =
        fields.command ??
        (family === "command"
            ? (firstText(object, ["command", "cmd"]) ??
              (Array.isArray(object?.command)
                  ? (object.command as unknown[])
                        .filter((part) => typeof part === "string")
                        .join(" ") || null
                  : null) ??
              (bare || steps.stepCommand({ name: raw.name, input: "" }) || null))
            : null);
    const pathKeys = [
        "file_path",
        "path",
        "notebook_path",
        "filePath",
        "absolute_path",
        "target_file"
    ];
    const path =
        fields.path ??
        firstText(object, pathKeys) ??
        // Codex's patch names the files it touched (`codex/normalize.ts`).
        (Array.isArray(object?.files) &&
        object.files.length > 0 &&
        object.files.every((file) => typeof file === "string")
            ? (object.files as string[]).join(", ")
            : null) ??
        (bare && (family === "edit" || verb === "read" || verb === "list") ? bare : null);
    const offset = count(object?.offset) ?? count(object?.start_line) ?? count(object?.line);
    const limit = count(object?.limit);
    const end = count(object?.end_line);
    const range =
        offset !== null || limit !== null
            ? {
                  from: Math.max(1, offset ?? 1),
                  to: end ?? (limit !== null ? Math.max(1, offset ?? 1) + limit - 1 : null)
              }
            : null;
    const patchText =
        firstText(object, ["patch", "diff"]) ??
        (typeof raw.input === "string" && /^\*\*\* Begin Patch/.test(bare) ? bare : null);
    return {
        id: raw.id,
        name: raw.name,
        verb,
        family,
        state: raw.state,
        title: raw.title ?? null,
        description:
            fields.description ??
            (family === "command" || family === "task"
                ? firstText(object, ["description"])
                : null) ??
            (family === "task" && bare ? bare : null),
        command,
        path,
        range,
        pattern:
            fields.pattern ??
            firstText(object, ["pattern", "regex", "glob_pattern"]) ??
            (bare && (verb === "grep" || verb === "glob") ? bare : null),
        query:
            fields.query ??
            firstText(object, ["query", "q", "search_term"]) ??
            (bare && verb === "webSearch" ? bare : null),
        url:
            fields.url ??
            firstText(object, ["url", "uri"]) ??
            (bare && verb === "webFetch" ? bare : null),
        server: mcp?.server ?? null,
        tool: mcp?.tool ?? null,
        args: family === "mcp" || family === "other" ? readArgs(object) : [],
        edits: family === "edit" ? readEdits(object, verb) : [],
        patch: family === "edit" ? patchText : null,
        todos: family === "todo" ? readTodos(object) : [],
        output: output.text,
        stderr: output.stderr,
        exitCode,
        error: raw.error ?? null,
        input: inputText,
        raw: object ?? raw.input,
        startedAt: raw.startedAt ?? null,
        ms: raw.ms ?? null
    };
}

/** A Code session's stored step as one step of the display. */
export function actionFromCode(
    step: steps.CodeToolStep,
    id: string,
    at: string | null
): ActionStep {
    const started = at ? Date.parse(at) : Number.NaN;
    return actionOf({
        id,
        name: step.name,
        input: step.input,
        output: step.state === "failed" ? "" : step.output,
        error: step.state === "failed" ? steps.stepOutputText(step.output) || null : null,
        state: step.state,
        startedAt: Number.isFinite(started) ? started : null,
        ms: step.ms,
        kind: step.kind
    });
}

/** The display's step back as the stored shape `step-words.ts` reads. */
export function codeStepOf(step: ActionStep): steps.CodeToolStep {
    const stored: steps.CodeStepState =
        step.state === "running" || step.state === "waiting"
            ? "running"
            : step.state === "denied"
              ? "ended"
              : step.state;
    const input =
        step.family === "command"
            ? (step.command ?? "")
            : (step.path ??
              step.pattern ??
              step.query ??
              step.url ??
              (step.family === "task" ? step.description : null) ??
              step.input);
    return {
        name: step.name,
        kind: step.family === "command" ? "command" : steps.stepKindOf(step.name),
        input,
        output: step.output,
        state: stored,
        ms: step.ms
    };
}

/** The key a step folds by: its family, one server's tools, or itself. */
export function foldKey(step: ActionStep): string {
    if (step.family === "mcp") return `mcp:${step.server ?? ""}`;
    if (step.family === "other") return `other:${step.name}`;
    return step.family;
}

/**
 * Consecutive steps of one family folded into groups, the agent's
 * housekeeping left out. `keyOf` may fold by another rule (Polar's chat keeps
 * its own); a null key stands alone. Pure.
 */
export function actionGroups(
    list: readonly ActionStep[],
    keyOf: (step: ActionStep) => string | null = foldKey
): ActionGroup[] {
    const shown = list.filter((step) => step.verb !== "meta");
    return steps.groupRuns(shown, keyOf).map((run) => {
        const members = run.kind === "one" ? [run.entry] : run.entries;
        return { id: members[0]!.id, family: members[0]!.family, steps: members };
    });
}

/** Whether a step is still going: running, or waiting on the person. */
export function isLive(step: Pick<ActionStep, "state">): boolean {
    return step.state === "running" || step.state === "waiting";
}

/** Where a group is: running while any step is, else failed when any did. */
export function groupState(group: ActionGroup): ActionState {
    if (group.steps.some((step) => step.state === "waiting")) return "waiting";
    if (group.steps.some((step) => step.state === "running")) return "running";
    if (group.steps.some((step) => step.state === "failed")) return "failed";
    if (group.steps.every((step) => step.state === "denied")) return "denied";
    if (group.steps.every((step) => step.state === "ended")) return "ended";
    return "done";
}

/** The group's start: the earliest step that says when it started. */
export function groupStart(group: ActionGroup): number | null {
    let start: number | null = null;
    for (const step of group.steps) {
        if (step.startedAt !== null && (start === null || step.startedAt < start))
            start = step.startedAt;
    }
    return start;
}

/**
 * How long a finished group took: from its first start to its last end when
 * every step was timed from a known start (parallel subagents overlap, so a
 * sum would overstate them), else the sum of what was timed. Null when
 * nothing was. Pure.
 */
export function groupElapsed(group: ActionGroup): number | null {
    const timed = group.steps.filter((step) => step.ms !== null);
    if (timed.length === 0) return null;
    if (timed.length === group.steps.length && timed.every((step) => step.startedAt !== null)) {
        const start = Math.min(...timed.map((step) => step.startedAt!));
        const end = Math.max(...timed.map((step) => step.startedAt! + step.ms!));
        return Math.max(0, end - start);
    }
    return timed.reduce((sum, step) => sum + step.ms!, 0);
}

/** "42s", "3m 9s", "1h 2m": a duration the way the live row counts it. */
export function formatElapsed(t: Translate, ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) return t("actionDisplay.elapsed.hours", { hours, minutes });
    if (minutes > 0) return t("actionDisplay.elapsed.minutes", { minutes, seconds });
    return t("actionDisplay.elapsed.seconds", { seconds });
}

/** A signature that changes whenever what a group draws could: for keeping
 *  a long thread's rows from drawing again on every poll. */
export function groupSignature(group: ActionGroup): string {
    let signature = `${group.id}:${group.steps.length}`;
    for (const step of group.steps) {
        signature += `|${step.id}:${step.state}:${step.output.length}:${step.stderr.length}:${step.ms ?? ""}:${step.title ?? ""}:${step.input.length}`;
    }
    return signature;
}

function baseName(path: string): string {
    return steps.baseName(path) || path;
}

function sentence(value: string): string {
    return value ? value[0]!.toLocaleUpperCase() + value.slice(1) : value;
}

/** A step's one line, the way a row or a single-step group says it: the
 *  caller's words, else the model's description of a command or a subagent,
 *  else the words of the table (`step-words.ts`). */
export function stepSaid(
    t: Translate,
    step: ActionStep,
    line: (step: steps.CodeToolStep) => string
): string {
    if (step.title) return step.title;
    if (step.description && (step.family === "command" || step.family === "task"))
        return step.description;
    if (step.family === "mcp" && step.tool) {
        const human = steps.humanToolName(step.name);
        return t("actionDisplay.mcp.one", {
            tool: human.label,
            server: human.source || step.server || ""
        });
    }
    if (step.family === "todo")
        return t(
            isLive(step) ? "actionDisplay.group.todo.running" : "actionDisplay.group.todo.done"
        );
    return line(codeStepOf(step));
}

type ExploreVerb = "read" | "list" | "grep" | "glob";
type EditVerb = "edit" | "write" | "delete";
type WebVerb = "webSearch" | "webFetch";

/**
 * A group's one line: a single step in its own words, several in a count of
 * what they did - in the present while any runs ("Running 2 subagents", or
 * the running step's words when only one runs), in the past once all ended
 * ("Ran 4 commands"). `join` lists the parts in the reader's language
 * (`Intl.ListFormat`), never glued with a comma. Pure.
 */
export function groupSummary(
    t: Translate,
    group: ActionGroup,
    line: (step: steps.CodeToolStep) => string,
    join: (parts: readonly string[]) => string
): string {
    const members = group.steps;
    if (members.length === 1) return stepSaid(t, members[0]!, line);
    const live = members.filter(isLive);
    const tense = live.length > 0 ? "running" : "done";
    // One step running at the end of a run says what it is doing now, the
    // way Claude Code's live row does; parallel ones are counted.
    if (live.length === 1 && group.family !== "task") return stepSaid(t, live[0]!, line);
    const counted = live.length > 1 ? live : members;
    const n = counted.length;
    switch (group.family) {
        case "command":
            return t(`actionDisplay.group.command.${tense}`, { count: n });
        case "task":
            return live.length > 0
                ? t("actionDisplay.group.task.running", { count: live.length })
                : t("actionDisplay.group.task.done", { count: n });
        case "todo":
            return t(`actionDisplay.group.todo.${tense}`);
        case "mcp": {
            const human = steps.humanToolName(members[0]!.name);
            return t(`actionDisplay.group.mcp.${tense}`, {
                server: human.source || members[0]!.server || "",
                count: n
            });
        }
        case "explore": {
            const order: ExploreVerb[] = ["read", "list", "grep", "glob"];
            const parts = order.flatMap((verb) => {
                const of = counted.filter((step) => step.verb === verb);
                if (of.length === 0) return [];
                const amount =
                    verb === "read"
                        ? new Set(of.map((step) => step.path ?? step.id)).size
                        : of.length;
                return [t(`actionDisplay.group.${verb}.${tense}`, { count: amount })];
            });
            return sentence(join(parts));
        }
        case "edit": {
            const files = new Set(counted.map((step) => step.path ?? step.id));
            if (files.size === 1 && counted[0]!.path) {
                const verb = counted.every((step) => step.verb === "write")
                    ? "write"
                    : counted.every((step) => step.verb === "delete")
                      ? "delete"
                      : "edit";
                return t(`actionDisplay.group.${verb}.${tense}One`, {
                    file: baseName(counted[0]!.path)
                });
            }
            const order: EditVerb[] = ["edit", "write", "delete"];
            const parts = order.flatMap((verb) => {
                const of = counted.filter((step) => step.verb === verb);
                if (of.length === 0) return [];
                return [
                    t(`actionDisplay.group.${verb}.${tense}`, {
                        count: new Set(of.map((step) => step.path ?? step.id)).size
                    })
                ];
            });
            return sentence(join(parts));
        }
        case "web": {
            const order: WebVerb[] = ["webSearch", "webFetch"];
            const parts = order.flatMap((verb) => {
                const of = counted.filter((step) => step.verb === verb);
                return of.length === 0
                    ? []
                    : [t(`actionDisplay.group.${verb}.${tense}`, { count: of.length })];
            });
            return sentence(join(parts));
        }
        default:
            return t("actionDisplay.group.other", {
                label: stepSaid(t, members[0]!, line),
                count: n
            });
    }
}

/** What a finished step's output says it found, read when it is opened. */
export interface OutputFacts {
    /** The lines a read showed, from the `cat -n` numbers it came back with. */
    readonly lines: { readonly from: number; readonly to: number } | null;
    /** A search's hits, the first few, and how many there were. */
    readonly hits: readonly string[];
    readonly hitCount: number;
    /** Addresses a web step came back with, each once. */
    readonly sources: readonly string[];
}

/** The most hits and sources an opened step lists. */
export const HITS_SHOWN = 20;

/** What a step's output says, for the opened step only: it reads the whole
 *  output, which a closed row never needs. Pure. */
export function outputFacts(step: ActionStep): OutputFacts {
    const body = step.output;
    let lines: OutputFacts["lines"] = null;
    if (step.verb === "read" && body) {
        const numbered = /^\s*(\d+)(?:→|\t|:)/;
        const all = body.split("\n");
        const first = numbered.exec(all[0] ?? "");
        let last: RegExpExecArray | null = null;
        for (let index = all.length - 1; index >= 0 && index >= all.length - 5; index--) {
            last = numbered.exec(all[index]!);
            if (last) break;
        }
        if (first && last) lines = { from: Number(first[1]), to: Number(last[1]) };
    }
    let hits: string[] = [];
    let hitCount = 0;
    if ((step.verb === "grep" || step.verb === "glob" || step.verb === "list") && body) {
        const all = body.split("\n").filter((entry) => entry.trim() !== "");
        const found = /^Found (\d+)/i.exec(all[0] ?? "");
        const rest = found ? all.slice(1) : all;
        if (!/^no (files|matches)( found)?/i.test(all[0] ?? "")) {
            hitCount = found ? Number(found[1]) : rest.length;
            hits = rest.slice(0, HITS_SHOWN);
        }
    }
    let sources: string[] = [];
    if (step.family === "web" && body) {
        sources = [
            ...new Set(body.slice(0, 200_000).match(/https?:\/\/[^\s)"'\]>]+/g) ?? [])
        ].slice(0, HITS_SHOWN);
    }
    return { lines, hits, hitCount, sources };
}

/** A tool state from the AI SDK, as the display's. */
export function actionStateOfTool(state: string): ActionState {
    switch (state) {
        case "approval-requested":
            return "waiting";
        case "output-available":
            return "done";
        case "output-error":
            return "failed";
        case "output-denied":
            return "denied";
        default:
            return "running";
    }
}

/** Lines an output shows closed, and the most it shows opened. */
export const OUTPUT_LINES_CLOSED = 12;
export const OUTPUT_LINES_OPEN = 1_000;
/** The most characters an output draws, however few its lines. */
export const OUTPUT_CHARS_OPEN = 100_000;

/**
 * The start of an output, at most `lines` lines and `chars` characters, and
 * how many lines were left out. Walks the text only as far as it needs to
 * and counts the rest with `indexOf`, so a log of megabytes costs a scan,
 * never an array of every line. Pure.
 */
export function outputExcerpt(
    body: string,
    lines: number,
    chars: number
): {
    readonly shown: string;
    readonly total: number;
    readonly hidden: number;
    readonly clipped: boolean;
} {
    if (!body) return { shown: "", total: 0, hidden: 0, clipped: false };
    let end = 0;
    let taken = 0;
    while (taken < lines && end < body.length) {
        const next = body.indexOf("\n", end);
        taken++;
        end = next === -1 ? body.length : next + 1;
    }
    // The lines after the excerpt, counted without splitting the text.
    let rest = 0;
    if (end < body.length) {
        for (let at = body.indexOf("\n", end); at !== -1; at = body.indexOf("\n", at + 1)) rest++;
        if (!body.endsWith("\n")) rest++;
    }
    const total = taken + rest;
    const cut = Math.min(end, chars);
    const shown = body.slice(0, cut).replace(/\n$/, "");
    return { shown, total, hidden: rest, clipped: cut < body.length };
}
