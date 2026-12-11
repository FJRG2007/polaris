/**
 * Code's own "/" commands: the ones Polaris runs itself (a new task, the
 * history, stopping a turn) and the ones handed to the agent's own CLI, spelled
 * the way that CLI spells them.
 *
 * Handed over only where the CLI has the command and it finishes without a
 * picker of its own to answer: Claude Code's /clear, /compact, /review,
 * /security-review, /init, /plan and /simplify
 * (https://code.claude.com/docs/en/commands),
 * Codex's /new, /compact and /init
 * (https://developers.openai.com/codex/cli/slash-commands), opencode's /new,
 * /compact and /init (https://opencode.ai/docs/tui/) and Gemini CLI's /clear
 * and /compress. Commands that open a picker inside the terminal (/model,
 * /resume, /config, Codex's /review) are left out: nothing here can answer
 * that picker. Only Claude Code takes words after a command; the others are
 * sent the bare name. /context and /export are Polaris's own: they read what
 * the session reported and its stored transcript, for every CLI.
 *
 * Polaris runs /goal itself for every CLI, the way Polar's chat does
 * (`lib/agents/session-goal.ts`), at the start too, plus /memory (the
 * repository's agent memory), /hooks (the person's hooks, in Polar's settings), /copy and /exit. /btw is listed so it says why
 * it cannot run here: the agent's own CLI holds the conversation, and a side
 * question to it would be a turn of its own (Polar chat answers /btw itself). The full inventory
 * and why each other command is or is not here is in
 * `docs/polar-claude-code-parity.md` (section 8).
 *
 * Polaris's own agent (`polaris-native`) is a CLI of Polaris's making: it
 * answers Claude Code's commands itself (`native/commands.ts`), so a native
 * session is handed every command it runs, words after it included, and
 * prints and records what it answers, which the history shows. That adds
 * /btw (a side question the agent answers out of the conversation), /cost,
 * /effort, /permissions, /agents, /mcp, /rewind, /add-dir, /status, /todos,
 * /doctor, /output-style and /skills, offered only where the CLI has them.
 *
 * Client-safe: no server imports.
 */

import * as polarSlash from "@/lib/polar/slash";

export const CODE_COMMANDS = [
    "help",
    "new",
    "resume",
    "model",
    "clear",
    "compact",
    "review",
    "security-review",
    "init",
    "stop",
    "rename",
    "diff",
    "context",
    "export",
    "memory",
    "goal",
    "plan",
    "simplify",
    "copy",
    "btw",
    "config",
    "hooks",
    "cost",
    "effort",
    "permissions",
    "agents",
    "mcp",
    "rewind",
    "add-dir",
    "status",
    "todos",
    "doctor",
    "output-style",
    "skills",
    "exit"
] as const;
export type CodeCommand = (typeof CODE_COMMANDS)[number];

/** Where a command is typed: the composer that starts a task, or a running
 *  session's reply box. */
export type CodeCommandPlace = "start" | "thread";

type Forwarded =
    | "clear"
    | "compact"
    | "review"
    | "security-review"
    | "init"
    | "plan"
    | "simplify"
    | "cost"
    | "effort"
    | "permissions"
    | "agents"
    | "mcp"
    | "rewind"
    | "add-dir"
    | "status"
    | "todos"
    | "doctor"
    | "output-style"
    | "skills";

/** Polaris's own agent's id (`NATIVE_ENGINE` in native/engine-choice.ts). */
const NATIVE = "polaris-native";

/** Each CLI's spelling of a command Code hands over, by the CLI's id
 *  (`AGENT_CLIS` in `@polaris/core`). A CLI missing from a row lacks it. */
const FORWARDED: Record<Forwarded, Readonly<Record<string, string>>> = {
    clear: { claude: "clear", codex: "new", opencode: "new", gemini: "clear", [NATIVE]: "clear" },
    compact: { claude: "compact", codex: "compact", opencode: "compact", gemini: "compress", [NATIVE]: "compact" },
    review: { claude: "review", [NATIVE]: "review" },
    "security-review": { claude: "security-review", [NATIVE]: "security-review" },
    init: { claude: "init", codex: "init", opencode: "init", [NATIVE]: "init" },
    plan: { claude: "plan", [NATIVE]: "plan" },
    simplify: { claude: "simplify", [NATIVE]: "simplify" },
    // Claude Code runs these with no picker of its own when given their words.
    effort: { claude: "effort", [NATIVE]: "effort" },
    "add-dir": { claude: "add-dir", [NATIVE]: "add-dir" },
    agents: { claude: "agents", [NATIVE]: "agents" },
    doctor: { claude: "doctor", [NATIVE]: "doctor" },
    // Claude Code opens a dialog for these; Polaris's own agent prints them.
    cost: { [NATIVE]: "cost" },
    permissions: { [NATIVE]: "permissions" },
    mcp: { [NATIVE]: "mcp" },
    rewind: { [NATIVE]: "rewind" },
    status: { [NATIVE]: "status" },
    todos: { [NATIVE]: "todos" },
    "output-style": { [NATIVE]: "output-style" },
    skills: { [NATIVE]: "skills" }
};

/** Commands Polaris runs itself for every other CLI that Polaris's own agent
 *  answers in the session instead. */
const NATIVE_RUNS: ReadonlySet<CodeCommand> = new Set(["btw"]);

/** Polaris's own commands, by where each applies. */
const LOCAL: Record<Exclude<CodeCommand, Forwarded>, readonly CodeCommandPlace[]> = {
    help: ["start", "thread"],
    new: ["thread"],
    resume: ["start", "thread"],
    model: ["start"],
    stop: ["thread"],
    rename: ["thread"],
    diff: ["thread"],
    context: ["thread"],
    export: ["thread"],
    memory: ["thread"],
    goal: ["start", "thread"],
    copy: ["thread"],
    btw: ["thread"],
    config: ["start", "thread"],
    hooks: ["start", "thread"],
    exit: ["thread"]
};

/** Commands whose words after them matter, so picking one from the list
 *  puts it in the box instead of running it. */
const TAKES_TEXT = new Set<CodeCommand>([
    "compact",
    "review",
    "rename",
    "goal",
    "plan",
    "simplify",
    "config",
    "btw",
    "effort",
    "add-dir",
    "rewind",
    "output-style"
]);

/** The CLIs that read words after a command. */
const TAKE_WORDS = new Set(["claude", NATIVE]);

export function takesText(command: CodeCommand): boolean {
    return TAKES_TEXT.has(command);
}

function isForwarded(command: CodeCommand): command is Forwarded {
    return command in FORWARDED;
}

/**
 * The commands on offer in a place, in the list's order. In a session the
 * handed-over ones follow the CLI it runs; at the start, /clear empties the
 * composer instead, since there is no conversation yet to clear.
 */
export function codeCommandsFor(place: CodeCommandPlace, cli: string | null): CodeCommand[] {
    return CODE_COMMANDS.filter((command) => {
        if (place === "start")
            return command === "clear" || (!isForwarded(command) && LOCAL[command].includes("start"));
        if (isForwarded(command)) return cli !== null && cli in FORWARDED[command];
        return LOCAL[command].includes("thread");
    });
}

/** The commands that match what was typed after the "/", best first. */
export function matchCodeCommands(input: string, available: readonly CodeCommand[]): CodeCommand[] {
    const query = polarSlash.slashQuery(input);
    if (query === null) return [];
    return polarSlash.rankedByShortcut(available, (command) => command, query);
}

/** A command typed whole at the start of the message, with what follows its
 *  name; null for any other text or one not on offer here. */
export function codeCommandIn(
    raw: string,
    available: readonly CodeCommand[]
): { command: CodeCommand; rest: string } | null {
    const found = /^\/([a-z-]+)(?:\s+([\s\S]*))?$/i.exec(raw.trim());
    const name = found?.[1]?.toLowerCase();
    const command = available.find((entry) => entry === name);
    return command ? { command, rest: (found?.[2] ?? "").trim() } : null;
}

/** What is sent to the session for a handed-over command, in the CLI's own
 *  spelling; null for a command Polaris runs itself or one the CLI lacks. */
export function forwardedText(command: CodeCommand, rest: string, cli: string): string | null {
    if (cli === NATIVE && NATIVE_RUNS.has(command)) return rest ? `/${command} ${rest}` : `/${command}`;
    if (!isForwarded(command)) return null;
    const name = FORWARDED[command][cli];
    if (!name) return null;
    return rest && TAKE_WORDS.has(cli) && TAKES_TEXT.has(command) ? `/${name} ${rest}` : `/${name}`;
}

/**
 * The handed-over commands each agent runs when the session is in Chat, where
 * the text goes over its protocol instead of into its terminal. Claude Code's
 * adapter passes "/name" to the SDK, which runs it, except /clear, which the
 * adapter lists as unsupported (claude-agent-acp, `UNSUPPORTED_COMMANDS`).
 * opencode's ACP runs its own command list plus a built-in /compact, and has no
 * /new (packages/cli-rs/crates/acp `BUILTIN_COMMANDS`). Codex's app-server
 * hands `turn/start` text to the model as it stands: no slash commands at all.
 * An agent missing here has no documented handling, so nothing is sent for it
 * rather than a "/name" the model would read as words.
 */
const RUNS_IN_CHAT: Readonly<Record<string, readonly Forwarded[]>> = {
    claude: ["compact", "review", "security-review", "init", "plan", "simplify"],
    opencode: ["compact", "init"]
};

/** Whether a handed-over command does anything when sent through Chat. */
export function runsInChat(command: CodeCommand, cli: string): boolean {
    return isForwarded(command) && (RUNS_IN_CHAT[cli] ?? []).includes(command);
}

/** Which answer `/copy [N]` copies: 1 for the newest, null for words that are
 *  not a whole number from 1 up. */
export function copyIndex(rest: string): number | null {
    if (!rest.trim()) return 1;
    const found = /^\d{1,4}$/.exec(rest.trim());
    const index = found ? Number(found[0]) : 0;
    return index >= 1 ? index : null;
}
