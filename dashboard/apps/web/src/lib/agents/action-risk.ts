/**
 * Whether an agent's next action is one "auto" mode still asks about.
 *
 * Auto mode lets an agent work without a prompt for every step, the way Claude
 * Code's own auto mode does, and keeps the prompt for what a person would want
 * to see first: something destroyed or deleted, something pushed or published,
 * something sent outside the session, a command run as another user. The rule
 * is the safe side throughout - an action this cannot place (a command it does
 * not know, a tool it has never heard of, input it cannot read) is risky, and
 * so asked. A missed "safe" costs one extra prompt; a missed "risky" is what the
 * mode promised would not happen.
 *
 * Pure and dependency-free, so the native engine (`lib/polar/native/engine.ts`,
 * which runs inside a session's container) and the server share one copy, and
 * every case is asserted in a test.
 */

/** Why an action is asked about, or `read`/`workspace` for why it is not. */
export type RiskReason =
    | "read"
    | "workspace"
    | "destructive"
    | "push"
    | "publish"
    | "outward"
    | "privileged"
    | "outside_workspace"
    | "sensitive_file"
    | "external_tool"
    | "asks_person"
    | "unknown_command"
    | "unknown_tool"
    | "unreadable";

export interface RiskVerdict {
    readonly risk: "safe" | "risky";
    readonly reason: RiskReason;
    /** The part of a command that decided it, for the prompt; empty otherwise. */
    readonly detail: string;
}

const safe = (reason: RiskReason): RiskVerdict => ({ risk: "safe", reason, detail: "" });
const risky = (reason: RiskReason, detail = ""): RiskVerdict => ({ risk: "risky", reason, detail: detail.slice(0, 200) });

/** Tools that only look. */
const READ_TOOLS = new Set([
    "Read",
    "Glob",
    "Grep",
    "LS",
    "NotebookRead",
    "BashOutput",
    "TodoWrite",
    "TaskCreate",
    "TaskUpdate",
    "TaskList",
    "TaskGet",
    "TaskOutput",
    "LSP",
    "WebSearch",
    "Monitor",
    "EnterPlanMode"
]);

/** Tools that change files: safe inside the checkout, asked outside it. */
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/** Tools whose whole point is a person's answer. */
const PERSON_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);

/** Tools that only manage the agent's own work. */
const OWN_TOOLS = new Set(["Task", "Agent", "KillShell", "KillBash", "TaskStop"]);

/** Files that hold credentials or the repository's own history: never edited unasked. */
const SENSITIVE = [
    /(^|\/)\.git(\/|$)/,
    /(^|\/)\.env(\.[^/]*)?$/,
    /(^|\/)\.ssh(\/|$)/,
    /(^|\/)\.aws(\/|$)/,
    /(^|\/)\.gnupg(\/|$)/,
    /(^|\/)\.npmrc$/,
    /(^|\/)\.netrc$/,
    /(^|\/)\.docker\/config\.json$/,
    /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/,
    /\.(pem|key|p12|pfx)$/
];

function normalizePath(raw: string): string {
    const parts: string[] = [];
    for (const part of raw.replace(/\\/g, "/").split("/")) {
        if (part === "" || part === ".") continue;
        if (part === "..") {
            if (parts.length === 0 || parts.at(-1) === "..") parts.push("..");
            else parts.pop();
        } else parts.push(part);
    }
    return (raw.startsWith("/") ? "/" : "") + parts.join("/");
}

/** Whether a path the agent names stays inside `cwd`. A relative path is read
 *  against it; `~` and anything climbing out is outside. */
export function insideWorkspace(path: string, cwd: string | null): boolean {
    if (!path || path.includes("\0")) return false;
    if (path.startsWith("~")) return false;
    if (!path.startsWith("/")) {
        const relative = normalizePath(path);
        return relative !== ".." && !relative.startsWith("../");
    }
    if (!cwd || !cwd.startsWith("/")) return false;
    const root = normalizePath(cwd);
    const target = normalizePath(path);
    return target === root || target.startsWith(root === "/" ? "/" : `${root}/`);
}

function editVerdict(input: Record<string, unknown>, cwd: string | null): RiskVerdict {
    const path = [input.file_path, input.notebook_path, input.path].find((value) => typeof value === "string");
    if (typeof path !== "string" || path.trim() === "") return risky("unreadable");
    if (SENSITIVE.some((pattern) => pattern.test(path.replace(/\\/g, "/")))) return risky("sensitive_file", path);
    return insideWorkspace(path, cwd) ? safe("workspace") : risky("outside_workspace", path);
}

/** Commands that only read or build inside the checkout, whatever their flags
 *  (the ones below with flags that change that are checked first). */
const SAFE_COMMANDS = new Set([
    "ls", "cat", "head", "tail", "less", "more", "grep", "egrep", "fgrep", "rg", "ag", "find", "fd",
    "echo", "printf", "pwd", "cd", "wc", "sort", "uniq", "cut", "tr", "diff", "cmp", "comm", "tee",
    "sed", "awk", "jq", "yq", "which", "whereis", "type", "env", "printenv", "true", "false", "test",
    "[", "date", "sleep", "tree", "du", "df", "ps", "uname", "whoami", "id", "hostname", "file", "stat",
    "basename", "dirname", "realpath", "readlink", "mkdir", "touch", "cp", "mv", "ln", "xxd", "od",
    "md5sum", "sha1sum", "sha256sum", "base64", "seq", "nl", "column", "paste", "join", "fold", "rev",
    "tar", "gzip", "gunzip", "zip", "unzip", "zcat", "time", "timeout", "nice", "export", "set", "unset",
    "source", ".", "exit", "return", "read", "local", "declare", "shift", "wait", "jobs", "history",
    "node", "deno", "bun", "python", "python3", "pip", "pip3", "uv", "poetry", "pytest", "ruby", "bundle",
    "go", "cargo", "rustc", "rustup", "make", "cmake", "ninja", "gcc", "g++", "clang", "javac", "java",
    "mvn", "gradle", "dotnet", "tsc", "eslint", "prettier", "biome", "vitest", "jest", "mocha",
    "npm", "npx", "pnpm", "yarn", "composer", "php", "mix", "elixir", "swift", "kotlin", "lua", "perl",
    "black", "ruff", "flake8", "mypy", "pylint", "isort", "shellcheck", "gofmt", "rustfmt", "clippy-driver",
    "git", "gh", "curl", "wget", "http", "kill", "chmod", "patch", "xargs", "nohup", "bash", "sh", "zsh"
]);

/** Commands that are always asked about, by what they do. */
const RISKY_COMMANDS: Readonly<Record<string, RiskReason>> = {
    rm: "destructive",
    rmdir: "destructive",
    shred: "destructive",
    unlink: "destructive",
    dd: "destructive",
    mkfs: "destructive",
    fdisk: "destructive",
    truncate: "destructive",
    wipefs: "destructive",
    sudo: "privileged",
    su: "privileged",
    doas: "privileged",
    chown: "privileged",
    pkill: "destructive",
    killall: "destructive",
    shutdown: "destructive",
    reboot: "destructive",
    halt: "destructive",
    poweroff: "destructive",
    systemctl: "privileged",
    service: "privileged",
    crontab: "privileged",
    ssh: "outward",
    scp: "outward",
    sftp: "outward",
    rsync: "outward",
    ftp: "outward",
    nc: "outward",
    ncat: "outward",
    netcat: "outward",
    telnet: "outward",
    mail: "outward",
    sendmail: "outward",
    docker: "privileged",
    podman: "privileged",
    kubectl: "outward",
    helm: "outward",
    terraform: "outward",
    pulumi: "outward",
    aws: "outward",
    gcloud: "outward",
    az: "outward",
    vercel: "publish",
    netlify: "publish",
    flyctl: "publish",
    heroku: "publish",
    twine: "publish",
    eval: "unreadable"
};

/** Split a command line into its simple commands: `;`, `&&`, `||`, `|`, `&`,
 *  newlines, and what runs inside `$( )` and backticks. Quotes are kept
 *  together. Null when the quoting does not close - that is unreadable. */
export function splitCommands(line: string): string[] | null {
    const out: string[] = [];
    let current = "";
    let quote: "'" | '"' | null = null;
    for (let at = 0; at < line.length; at++) {
        const char = line[at]!;
        if (quote) {
            current += char;
            if (char === quote) quote = null;
            else if (char === "\\" && quote === '"' && at + 1 < line.length) current += line[++at];
            // A substitution inside double quotes still runs.
            if (quote === '"' && char === "$" && line[at + 1] === "(") {
                const end = closing(line, at + 1);
                if (end < 0) return null;
                const inner = splitCommands(line.slice(at + 2, end));
                if (!inner) return null;
                out.push(...inner);
                current += line.slice(at + 1, end + 1);
                at = end;
            }
            continue;
        }
        if (char === "\\" && at + 1 < line.length) {
            current += char + line[++at];
            continue;
        }
        if (char === "'" || char === '"') {
            quote = char;
            current += char;
            continue;
        }
        if (char === "$" && line[at + 1] === "(") {
            const end = closing(line, at + 1);
            if (end < 0) return null;
            const inner = splitCommands(line.slice(at + 2, end));
            if (!inner) return null;
            out.push(...inner);
            at = end;
            continue;
        }
        if (char === "`") {
            const end = line.indexOf("`", at + 1);
            if (end < 0) return null;
            const inner = splitCommands(line.slice(at + 1, end));
            if (!inner) return null;
            out.push(...inner);
            at = end;
            continue;
        }
        if (char === ";" || char === "|" || char === "&" || char === "\n" || char === "(" || char === ")") {
            if (current.trim()) out.push(current.trim());
            current = "";
            continue;
        }
        current += char;
    }
    if (quote) return null;
    if (current.trim()) out.push(current.trim());
    return out;
}

function closing(line: string, open: number): number {
    let depth = 0;
    for (let at = open; at < line.length; at++) {
        if (line[at] === "(") depth++;
        else if (line[at] === ")" && --depth === 0) return at;
    }
    return -1;
}

/** A simple command's words, quotes taken off. */
function words(command: string): string[] {
    const out: string[] = [];
    const pattern = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
    for (const match of command.matchAll(pattern)) out.push(match[1] ?? match[2] ?? match[3] ?? "");
    return out;
}

const GIT_RISKY: Readonly<Record<string, RiskReason>> = {
    push: "push",
    clean: "destructive",
    "filter-branch": "destructive",
    "filter-repo": "destructive",
    "update-ref": "destructive",
    reflog: "destructive",
    gc: "destructive",
    prune: "destructive",
    "send-email": "outward",
    "request-pull": "outward",
    remote: "outward",
    config: "privileged",
    submodule: "outward"
};

function gitVerdict(args: string[]): RiskVerdict | null {
    const sub = args.find((arg) => !arg.startsWith("-")) ?? "";
    const joined = `git ${args.join(" ")}`;
    if (sub in GIT_RISKY) {
        // Reading the remotes or the config changes nothing.
        if (sub === "remote" && (args.length === 1 || args.includes("-v") || args.includes("show"))) return null;
        if (sub === "config" && (args.includes("--get") || args.includes("--list") || args.includes("-l"))) return null;
        if (sub === "reflog" && !args.includes("expire") && !args.includes("delete")) return null;
        return risky(GIT_RISKY[sub]!, joined);
    }
    if (sub === "reset" && args.includes("--hard")) return risky("destructive", joined);
    if ((sub === "checkout" || sub === "restore") && (args.includes("--") || args.includes(".") || args.includes("--force") || args.includes("-f")))
        return risky("destructive", joined);
    if (sub === "branch" && args.some((arg) => arg === "-D" || arg === "-d" || arg === "--delete" || arg === "-M"))
        return risky("destructive", joined);
    if (sub === "tag" && args.some((arg) => arg === "-d" || arg === "--delete")) return risky("destructive", joined);
    if (sub === "stash" && args.some((arg) => arg === "drop" || arg === "clear")) return risky("destructive", joined);
    if ((sub === "rebase" || sub === "commit") && args.some((arg) => arg === "--root")) return risky("destructive", joined);
    return null;
}

/** `gh` reads safely; anything that writes on GitHub is outward. */
const GH_WRITES = /^(create|merge|close|reopen|edit|delete|comment|review|ready|lock|unlock|transfer|archive|rename|upload|sync|fork|cancel|rerun|run|enable|disable|set|remove|add)$/;

function ghVerdict(args: string[]): RiskVerdict | null {
    const joined = `gh ${args.join(" ")}`;
    if (args[0] === "api") {
        const method = args.findIndex((arg) => arg === "-X" || arg === "--method");
        const value = method >= 0 ? (args[method + 1] ?? "").toUpperCase() : "GET";
        const sends = args.some((arg) => arg === "-f" || arg === "-F" || arg === "--field" || arg === "--raw-field" || arg === "--input");
        return value === "GET" && !sends ? null : risky("outward", joined);
    }
    if (args[0] === "release" || args[0] === "secret" || args[0] === "auth" || args[0] === "extension") return risky("publish", joined);
    if (args[0] === "repo" && args[1] === "delete") return risky("destructive", joined);
    if (args.slice(1, 3).some((arg) => GH_WRITES.test(arg))) return risky("outward", joined);
    return null;
}

const SENDS_DATA = new Set(["-d", "--data", "--data-raw", "--data-binary", "--data-urlencode", "-F", "--form", "--upload-file", "-T", "--json", "--post-data", "--post-file", "--body-data", "--body-file"]);

function fetchVerdict(name: string, args: string[]): RiskVerdict | null {
    const joined = `${name} ${args.join(" ")}`;
    if (args.some((arg) => SENDS_DATA.has(arg) || [...SENDS_DATA].some((flag) => flag.startsWith("--") && arg.startsWith(`${flag}=`))))
        return risky("outward", joined);
    const method = args.findIndex((arg) => arg === "-X" || arg === "--request" || arg === "--method");
    if (method >= 0 && (args[method + 1] ?? "").toUpperCase() !== "GET") return risky("outward", joined);
    if (args.some((arg) => /^--(request|method)=/i.test(arg) && !/=get$/i.test(arg))) return risky("outward", joined);
    if (name === "http" && args.some((arg) => /^(POST|PUT|PATCH|DELETE)$/i.test(arg))) return risky("outward", joined);
    return null;
}

const PUBLISH_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
    npm: ["publish", "unpublish", "deprecate", "owner", "access", "adduser", "login", "token", "dist-tag"],
    pnpm: ["publish"],
    yarn: ["publish", "npm"],
    cargo: ["publish", "yank", "owner", "login"],
    gem: ["push", "yank"],
    poetry: ["publish"],
    uv: ["publish"],
    dotnet: ["nuget"],
    mvn: ["deploy"],
    gradle: ["publish"]
};

/** One simple command's verdict. */
function commandVerdict(command: string, depth: number): RiskVerdict {
    let list = words(command);
    // Leading assignments (`FOO=1 cmd`) and wrappers that only change how the
    // command after them runs.
    while (list.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(list[0]!)) list = list.slice(1);
    if (list.length === 0) return safe("read");
    // A redirect that writes somewhere other than the checkout or /dev/null.
    for (let at = 0; at < list.length; at++) {
        const word = list[at]!;
        const target = /^\d*>>?$/.test(word) ? list[at + 1] : /^\d*>>?(.+)$/.exec(word)?.[1];
        if (target !== undefined && target !== "/dev/null" && !target.startsWith("&")) {
            if (target === "") return risky("unreadable", command);
            if (SENSITIVE.some((pattern) => pattern.test(target))) return risky("sensitive_file", command);
            if (target.startsWith("/dev/")) return risky("destructive", command);
            if (target.startsWith("/") || target.startsWith("~") || target.startsWith("..")) return risky("outside_workspace", command);
        }
    }
    const name = (list[0] ?? "").split("/").pop() ?? "";
    const args = list.slice(1);
    if (name in RISKY_COMMANDS) return risky(RISKY_COMMANDS[name]!, command);
    if (!SAFE_COMMANDS.has(name)) return risky("unknown_command", command);
    switch (name) {
        case "git":
            return gitVerdict(args) ?? safe("workspace");
        case "gh":
            return ghVerdict(args) ?? safe("read");
        case "curl":
        case "wget":
        case "http":
            return fetchVerdict(name, args) ?? safe("read");
        case "find":
            if (args.some((arg) => arg === "-delete" || arg === "-exec" || arg === "-execdir" || arg === "-ok"))
                return risky("destructive", command);
            return safe("read");
        case "kill":
            // Signaling the agent's own background job is fine; -9 to a pid
            // it may not own is not.
            return args.some((arg) => arg === "-9" || arg === "-KILL" || arg === "-1") ? risky("destructive", command) : safe("workspace");
        case "chmod":
            return args.some(
                (arg) => arg === "-R" || arg === "--recursive" || arg.startsWith("/") || arg.startsWith("~") || arg.startsWith("..")
            )
                ? risky("privileged", command)
                : safe("workspace");
        case "xargs":
        case "nohup":
        case "time":
        case "timeout":
        case "nice": {
            // What they run decides: everything from the first word that is not
            // one of their flags (after `timeout`'s duration).
            let start = args.findIndex((arg) => !arg.startsWith("-"));
            if (name === "timeout" && start >= 0) start += 1;
            const rest = start < 0 ? [] : args.slice(start);
            if (rest.length === 0) return safe("read");
            return depth > 4 ? risky("unreadable", command) : commandVerdict(rest.join(" "), depth + 1);
        }
        case "bash":
        case "sh":
        case "zsh": {
            const flag = args.indexOf("-c");
            if (flag < 0) return args.length === 0 ? risky("unreadable", command) : safe("workspace");
            const script = args[flag + 1];
            if (script === undefined || depth > 4) return risky("unreadable", command);
            return classifyCommand(script, depth + 1);
        }
        case "sed":
        case "cp":
        case "mv":
        case "ln":
        case "touch":
        case "mkdir":
        case "tee":
        case "tar":
        case "unzip": {
            // Writers: only inside the checkout.
            const paths = args.filter((arg) => !arg.startsWith("-"));
            const outside = paths.find((path) => path.startsWith("/") || path.startsWith("~") || path.startsWith(".."));
            if (outside && !(name === "sed" && !args.some((arg) => arg.startsWith("-i")))) return risky("outside_workspace", command);
            const secret = paths.find((path) => SENSITIVE.some((pattern) => pattern.test(path)));
            if (secret && name !== "sed") return risky("sensitive_file", command);
            return safe("workspace");
        }
        default: {
            const publishing = PUBLISH_SUBCOMMANDS[name];
            const sub = args.find((arg) => !arg.startsWith("-"));
            if (publishing && sub && publishing.includes(sub)) return risky("publish", command);
            if ((name === "npm" || name === "pnpm" || name === "yarn") && args.includes("-g")) return risky("privileged", command);
            return safe("workspace");
        }
    }
}

/** A whole command line: risky when any command in it is. */
export function classifyCommand(line: string, depth = 0): RiskVerdict {
    if (line.includes("\0")) return risky("unreadable");
    const commands = splitCommands(line);
    if (!commands) return risky("unreadable", line);
    let verdict: RiskVerdict = safe("read");
    for (const command of commands) {
        const one = commandVerdict(command, depth);
        if (one.risk === "risky") return one;
        if (one.reason === "workspace") verdict = one;
    }
    return verdict;
}

/** The last segment of an MCP tool name, read as a verb: what only reads. */
const MCP_READS = /^(get|list|read|search|find|query|describe|show|view|fetch|lookup|count|stat|status|inspect)([_A-Z-]|$)/i;

/**
 * Whether auto mode asks before this tool call. `cwd` is the session's working
 * directory, for edits named by absolute path.
 */
export function classifyActionRisk(
    tool: string,
    input: unknown,
    options: { readonly cwd?: string | null } = {}
): RiskVerdict {
    const cwd = options.cwd ?? null;
    if (typeof tool !== "string" || tool === "") return risky("unknown_tool");
    const fields = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : null;
    if (READ_TOOLS.has(tool)) return safe("read");
    if (OWN_TOOLS.has(tool)) return safe("workspace");
    if (PERSON_TOOLS.has(tool)) return risky("asks_person");
    if (EDIT_TOOLS.has(tool)) return fields ? editVerdict(fields, cwd) : risky("unreadable");
    if (tool === "Bash" || tool === "PowerShell") {
        const command = fields?.command;
        if (typeof command !== "string" || command.trim() === "") return risky("unreadable");
        return classifyCommand(command);
    }
    if (tool === "WebFetch") {
        const url = fields?.url;
        if (typeof url !== "string") return risky("unreadable");
        try {
            const parsed = new URL(url);
            return parsed.protocol === "https:" || parsed.protocol === "http:" ? safe("read") : risky("outward", url);
        } catch {
            return risky("unreadable", url);
        }
    }
    if (tool.startsWith("mcp__")) {
        const verb = tool.split("__").pop() ?? "";
        return MCP_READS.test(verb) ? safe("read") : risky("external_tool", tool);
    }
    return risky("unknown_tool", tool);
}
