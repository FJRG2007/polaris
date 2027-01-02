/**
 * The conversations a coding CLI kept on a machine: where they are, the scripts
 * that list and find them there, and how their answers read.
 *
 * Every path comes from the CLI's own home on that machine. A caller only ever
 * names a conversation by its id, which is checked before it reaches a script.
 */

import * as core from "@polaris/core";
import { shellQuote } from "./session-hooks";

/** The CLIs whose on-disk format is known here. */
export type HistoryCli = "claude" | "codex";

export function historyCli(cli: string): HistoryCli | null {
    return cli === "claude" || cli === "codex" ? cli : null;
}

/** Conversations per page: ten rows stay under the 16 KiB a command answers. */
export const CLI_HISTORY_PAGE = 10;
/** The newest files looked at, searched or not. */
export const CLI_HISTORY_MOST = 500;
/** A file written this recently may be open in another program. */
export const IN_USE_SECONDS = 60;
/** The longest words searched for. */
export const SEARCH_MAX = 200;

const ROOTS: Record<HistoryCli, { root: string; glob: string }> = {
    claude: { root: "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects", glob: "/*/*.jsonl" },
    codex: { root: "${CODEX_HOME:-$HOME/.codex}/sessions", glob: "/*/*/*/rollout-*.jsonl" }
};

/** The first thing the person asked: the line that holds it. */
const FIRST_ASK: Record<HistoryCli, string> = {
    claude: [
        `head -c 200000 "$f" | grep '"type":"user"'`,
        `grep -v -e '"isMeta":true' -e '"tool_result"' -e '<local-command' -e '<command-name>' -e '<system-reminder>'`,
        "head -n 1"
    ].join(" | "),
    codex: `head -c 200000 "$f" | grep -m 1 '"user_message"'`
};

/** The folder the conversation was held in, as its `"cwd"` fragment. */
const FOLDER = `cwd=$(head -c 40000 "$f" | grep -o '"cwd":"[^"\\\\]*"' | head -n 1 | head -c 300 | base64 | tr -d '\\n')`;

/** One page of conversations, newest first, one `C` line each. */
export function listScript(cli: HistoryCli, page: number, search: string): string {
    const { root, glob } = ROOTS[cli];
    const from = Math.max(0, Math.floor(page)) * CLI_HISTORY_PAGE;
    // One past the page says whether there is another.
    const to = from + CLI_HISTORY_PAGE + 1;
    return [
        `r="${root}"`,
        `q=${shellQuote(search.slice(0, SEARCH_MAX))}`,
        "n=0",
        `ls -t "$r"${glob} 2>/dev/null | head -n ${CLI_HISTORY_MOST} | while IFS= read -r f; do`,
        '  [ -f "$f" ] && [ ! -L "$f" ] || continue',
        '  if [ -n "$q" ]; then grep -qiF -e "$q" -- "$f" || continue; fi',
        "  n=$((n + 1))",
        `  [ "$n" -le ${from} ] && continue`,
        `  [ "$n" -gt ${to} ] && break`,
        `  ${FOLDER}`,
        `  ask=$(${FIRST_ASK[cli]} | sed 's/^.*"message":/"message":/' | head -c 600 | base64 | tr -d '\\n')`,
        `  printf 'C\\t%s\\t%s\\t%s\\t%s\\n' "$f" "$(stat -c %Y "$f")" "$cwd" "$ask"`,
        "done"
    ].join("\n");
}

/** The file of one conversation, as an `F` line with its age and folder. */
export function findScript(cli: HistoryCli, id: string): string {
    if (!core.isVendorSessionId(id)) throw new Error("That is not a conversation id.");
    const { root, glob } = ROOTS[cli];
    const named = cli === "claude" ? `/*/${id}.jsonl` : glob.replace("rollout-*", `rollout-*-${id}`);
    return [
        `r="${root}"`,
        `f=$(ls -t "$r"${named} 2>/dev/null | head -n 1)`,
        '[ -f "$f" ] && [ ! -L "$f" ] || exit 0',
        FOLDER,
        `printf 'F\\t%s\\t%s\\t%s\\n' "$f" "$(( $(date +%s) - $(stat -c %Y "$f") ))" "$cwd"`
    ].join("\n");
}

/**
 * Prints `held` when a running program names the conversation on its command
 * line. The id is put together on the machine, so this script never matches
 * itself.
 */
export function heldScript(id: string): string {
    if (!core.isVendorSessionId(id)) throw new Error("That is not a conversation id.");
    const half = Math.ceil(id.length / 2);
    return [
        `a=${shellQuote(id.slice(0, half))}`,
        `b=${shellQuote(id.slice(half))}`,
        "for p in /proc/[0-9]*/cmdline; do",
        `  c=$(tr '\\0' ' ' < "$p" 2>/dev/null)`,
        '  case "$c" in *"$a$b"*) echo held; break ;; esac',
        "done"
    ].join("\n");
}

const decode = (value: string | undefined) => Buffer.from(value ?? "", "base64").toString("utf8");

/** The folder a `"cwd":"..."` fragment names. */
function folderOf(fragment: string): string {
    return /"cwd":"([^"]*)"/.exec(decode(fragment))?.[1] ?? "";
}

/** The words of a line that may be cut anywhere, or "". */
export function askedText(line: string): string {
    const found = /"(?:text|content|message)":"((?:[^"\\]|\\.)*)/.exec(line)?.[1];
    if (!found) return "";
    const whole = found.replace(/\\u[0-9a-fA-F]{0,3}$/, "");
    let text: string;
    try {
        text = JSON.parse(`"${whole}"`) as string;
    } catch {
        text = whole;
    }
    return text.replace(/\uFFFD/g, "").replace(/\s+/g, " ").trim().slice(0, 160);
}

/** The id a conversation's file is named by. */
export function idOfPath(cli: HistoryCli, path: string): string | null {
    const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.jsonl$/, "");
    const id = cli === "codex" ? name.slice(-36) : name;
    return core.isVendorSessionId(id) ? id : null;
}

export interface CliConversation {
    id: string;
    title: string;
    folder: string;
    /** Last written, in epoch milliseconds. */
    at: number;
}

export function parseList(cli: HistoryCli, output: string): { rows: CliConversation[]; more: boolean } {
    const rows = output.split("\n").flatMap((line): CliConversation[] => {
        const [mark, path, at, cwd, ask] = line.split("\t");
        const id = mark === "C" && path ? idOfPath(cli, path) : null;
        if (!id) return [];
        return [{ id, title: askedText(decode(ask)), folder: folderOf(cwd ?? ""), at: Number(at) * 1000 || 0 }];
    });
    return { rows: rows.slice(0, CLI_HISTORY_PAGE), more: rows.length > CLI_HISTORY_PAGE };
}

export function parseFound(output: string): { path: string; age: number; folder: string } | null {
    const line = output.split("\n").find((one) => one.startsWith("F\t"));
    if (!line) return null;
    const [, path = "", age, cwd = ""] = line.split("\t");
    return path ? { path, age: Number(age) || 0, folder: folderOf(cwd) } : null;
}

/** The line to paste in a terminal to take the conversation up there. */
export function terminalResume(cli: HistoryCli, id: string, folder: string): string {
    const resume = cli === "claude" ? `claude --resume ${id}` : `codex resume ${id}`;
    return folder ? `cd ${shellQuote(folder)} && ${resume}` : resume;
}
