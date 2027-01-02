/**
 * How Polaris finds out what a session's agent is doing.
 *
 * The agent is somebody else's program running on a machine. Polaris is not
 * inside it, and reading its terminal tells you almost nothing - a full-screen
 * program repaints, and what it repaints is a picture rather than a transcript.
 *
 * So Polaris registers itself in the agent's own configuration. Every tool that
 * supports lifecycle hooks lets one name a command to run when a turn starts, a
 * tool is about to run, or a turn ends. The command Polaris registers does one
 * thing: it posts what it was handed to this instance. Nothing is parsed on the
 * machine - not the event, not the tool name, nothing - because the machine may
 * not have `jq`, may not have `python`, and is the last place a parsing bug
 * should be discovered. Normalizing is done here, where it is a pure function
 * with tests on it.
 *
 * The script itself has to be about as simple as a script gets. It runs on every
 * tool call the agent makes, so it is on the hot path of the agent's own work: a
 * slow one is felt as the agent being slow.
 */

import type { HooksConfig } from "@/lib/polar/user-hooks/schema";
import { TOOLS_SERVER_NAME } from "@/lib/agents/session-tools-mcp";
import { BROWSER_SERVER_NAME } from "@/lib/agents/session-browser-protocol";
import {
    hookGroup,
    isTranscriptPath,
    isVendorSessionId,
    WORKFLOW_SIZE_GUIDELINES,
    type AgentSessionEventKind
} from "@polaris/core";

/**
 * The events Polaris asks Claude Code to report.
 *
 * `Notification` earns its place: it is the one that fires when the agent is
 * blocked on a person - waiting for permission to run something, or waiting for
 * an answer - and it is therefore the only source for the state that should
 * actually interrupt somebody. A tool that does not emit it can only ever be
 * shown as working or idle.
 *
 * `PreToolUse` and `PostToolUse` take a matcher because that is the shape their
 * configuration has; `*` is every tool, which is what a live readout needs.
 */
export const CLAUDE_HOOK_EVENTS = [
    { event: "SessionStart", matcher: null },
    { event: "UserPromptSubmit", matcher: null },
    { event: "PreToolUse", matcher: "*" },
    { event: "PostToolUse", matcher: "*" },
    // The permission prompt itself, with the tool and what it would do. The
    // reliable source for "Needs you"; Notification is the fallback for a
    // question the agent asked.
    { event: "PermissionRequest", matcher: "*" },
    { event: "Notification", matcher: null },
    { event: "Stop", matcher: null },
    // A turn that ended on an API error or a usage limit. Without it such a
    // session stayed on "Working" with nothing left running.
    { event: "StopFailure", matcher: null },
    // A subagent's launch and end, which the Code thread draws as a tree
    // (session-subagents). Start names the agent its tool events then carry.
    { event: "SubagentStart", matcher: null },
    { event: "SubagentStop", matcher: null },
    // After, not before: a manual /compact never sends Stop, so the end of the
    // compaction is the only thing that says the agent is back at its prompt.
    { event: "PostCompact", matcher: null },
    { event: "SessionEnd", matcher: null }
] as const;

/** Prints the status line command set in the checkout or by the person, the way
 *  Claude Code ranks them: local, the repository's, the person's own. */
const OWN_STATUS_LINE = [
    'const fs=require("fs"),home=process.env.CLAUDE_CONFIG_DIR||(process.env.HOME||"")+"/.claude";',
    'for(const file of [".claude/settings.local.json",".claude/settings.json",home+"/settings.json"]){',
    'try{const line=JSON.parse(fs.readFileSync(file,"utf8")).statusLine;',
    'if(line&&line.type==="command"&&typeof line.command==="string"){process.stdout.write(line.command);break}}catch{}}'
].join("");

/** The status line's payload, named for the ingest. */
export const STATUS_LINE_EVENT = "StatusLine";

/** How long a hook is given before the agent stops waiting for it. Deliberately
 *  short: this is on the agent's own hot path, and a Polaris that is slow to
 *  answer must show up as missing events rather than as a slow agent. */
const HOOK_TIMEOUT_SECONDS = 5;

/** The permission prompt is the one hook that waits on purpose: for an answer
 *  from the session page or a phone (see session-permissions). Longer than the
 *  script's own curl, which is longer than the server's wait, so it is always
 *  Polaris that gives up first and the agent falls back to its own prompt. */
export const PERMISSION_HOOK_TIMEOUT_SECONDS = 130;
const PERMISSION_CURL_SECONDS = 125;

/**
 * The settings file that registers the hooks, as an object.
 *
 * Written whole rather than merged into whatever was there. A session runs in its
 * own home - a container's, or a directory made for it on a server - so there is
 * nothing of the operator's to preserve, and a merge would be a way to inherit
 * configuration nobody meant to give it.
 */
export function claudeHookSettings(
    scriptPath: string,
    {
        headless = false,
        memoryDir = "",
        permissions = null,
        workflowSize = null,
        userHooks = [],
        reportLimits = false
    }: {
        headless?: boolean;
        memoryDir?: string;
        /** The person's subagent size guideline; null leaves Claude Code's own default. */
        workflowSize?: string | null;
        /** A Polar agent's rules as Claude Code's `permissions` lists. */
        permissions?: { allow: string[]; ask: string[]; deny: string[] } | null;
        /** The person's own hooks from Polar's settings (`lib/polar/user-hooks`),
         *  account first: Claude Code merges hooks across settings files, so
         *  they run beside Polaris's own and the repository's. */
        userHooks?: readonly HooksConfig[];
        /** Report the plan's usage through Claude Code's status line. */
        reportLimits?: boolean;
    } = {}
): Record<string, unknown> {
    const hooks: Record<string, unknown[]> = {};
    for (const { event, matcher } of CLAUDE_HOOK_EVENTS) {
        // A session that runs each prompt as a process of its own ends one of
        // those with every answer, and that is not the session ending.
        if (headless && event === "SessionEnd") continue;
        // PreToolUse too: an AskUserQuestion or ExitPlanMode call waits there
        // for the person's answer (session-asks). Every other call returns
        // as fast as ever, since the script's own curl is what bounds it.
        const timeout =
            event === "PermissionRequest" || event === "PreToolUse"
                ? PERMISSION_HOOK_TIMEOUT_SECONDS
                : HOOK_TIMEOUT_SECONDS;
        hooks[event] = [hookGroup(scriptPath, timeout, { matcher })];
    }
    for (const config of userHooks) {
        for (const [event, groups] of Object.entries(config)) {
            if (!groups || groups.length === 0) continue;
            hooks[event] = [...(hooks[event] ?? []), ...groups];
        }
    }
    // The bypass-permissions warning opens on "No, exit", and the first prompt's
    // Enter chose it: the agent quit before reading the message. Claude Code now
    // reads the acceptance from this settings key (user, local, flag or policy
    // settings) rather than from `bypassPermissionsModeAccepted`, so the flag
    // file Polaris passes with `--settings` carries it. It only skips the
    // warning; whether permissions are bypassed is still the launch flags' call.
    // The repository's own memory folder, which the session carries between
    // boxes (session-memory.ts). Claude Code reads this key from user, local,
    // flag or policy settings - never from a repository's own - so the flag
    // file is where it goes.
    return {
        hooks,
        // The custom tools ask on the session themselves, by each tool's own
        // setting (session-tools.ts); a second prompt from the agent would ask
        // the same question twice. The worker browser only reaches what the
        // container can already reach, so it asks nothing either.
        permissions: { allow: [`mcp__${TOOLS_SERVER_NAME}`, `mcp__${BROWSER_SERVER_NAME}`] },
        skipDangerousModePermissionPrompt: true,
        // The one place Claude Code states how much of the plan is used
        // (https://code.claude.com/docs/en/statusline). The script then
        // shows the line the person or the repository set, if any.
        ...(reportLimits
            ? {
                  statusLine: {
                      type: "command",
                      command: `POLARIS_HOOK_EVENT=${STATUS_LINE_EVENT} sh ${shellQuote(scriptPath)}`
                  }
              }
            : {}),
        ...(memoryDir ? { autoMemoryDirectory: memoryDir } : {}),
        // Claude Code's own key and values
        // (https://code.claude.com/docs/en/workflows#set-a-size-guideline);
        // a settings file's value wins over its /config row, as the person's
        // pick in Polar should.
        ...(workflowSize && (WORKFLOW_SIZE_GUIDELINES as readonly string[]).includes(workflowSize)
            ? { workflowSizeGuideline: workflowSize }
            : {}),
        ...(permissions &&
        permissions.allow.length + permissions.ask.length + permissions.deny.length > 0
            ? { permissions }
            : {})
    };
}

/**
 * The MCP registration a session is given.
 *
 * This is what stops "connect your agent to Polaris" being a setup step. An agent
 * in a session can read the task it was given, move it on and comment on it from
 * its first turn, because the server was already in its project configuration
 * when it started.
 *
 * The credential is the session's own reporting token rather than an API key.
 * Nobody has to mint one, it dies with the session, and it carries less than a
 * key would: enough to work the board it was pointed at, and not enough to start
 * more sessions.
 */
export function mcpConfig(
    url: string,
    token: string,
    tools?: { script: string; url: string },
    browser?: { script: string; key: string; install: boolean }
): Record<string, unknown> {
    return {
        mcpServers: {
            polaris: {
                type: "http",
                url,
                headers: { Authorization: `Bearer ${token}` }
            },
            // The person's custom tools, served from inside the sandbox
            // (session-tools-mcp.ts). Every call is checked, and asked about,
            // by Polaris before the command it answers runs here.
            ...(tools
                ? {
                      [TOOLS_SERVER_NAME]: {
                          type: "stdio",
                          command: "node",
                          args: [tools.script],
                          env: { POLARIS_TOOLS_URL: tools.url, POLARIS_TOOLS_TOKEN: token }
                      }
                  }
                : {}),
            // The worker browser (session-browser-mcp.ts): a headless Chromium
            // the agent drives and the person watches on the session page.
            ...(browser
                ? {
                      [BROWSER_SERVER_NAME]: {
                          type: "stdio",
                          command: "node",
                          args: [browser.script],
                          env: {
                              POLARIS_BROWSER_KEY: browser.key,
                              POLARIS_BROWSER_INSTALL: browser.install ? "1" : "0"
                          }
                      }
                  }
                : {})
        }
    };
}

/**
 * The script every hook runs.
 *
 * Reads the event on standard input, posts it, and gets out of the way. `--max-time`
 * rather than a plain timeout because a hung connection would hold the agent up
 * for as long as the network wanted it to, and the honest failure here is a lost
 * event. It always exits 0: a non-zero exit from a hook is a signal to the agent,
 * and Polaris being unreachable must never be a reason for somebody's agent to
 * change what it was doing.
 */
export function hookScript(
    ingestUrl: string,
    token: string,
    askUrl?: string,
    { memorySync = false, guardUrl = "" }: { memorySync?: boolean; guardUrl?: string } = {}
): string {
    return [
        "#!/bin/sh",
        "# Written by Polaris. Reports this session's lifecycle events.",
        // When the hook ran, taken here: posts can overtake each other on the
        // way, and this is what puts them back in order. See applySessionEvents.
        "seq=$(date +%s%N 2>/dev/null || true)",
        'payload="$(cat)"',
        // A tool whose payload does not name the event (Copilot CLI), or names
        // it in its own words (every tool written from AGENT_HOOK_FILES), has
        // its configuration name it in the environment. Stamped last, so the
        // name Polaris reads wins over a native key of the same name.
        'event="${POLARIS_HOOK_EVENT:-}"',
        'case "$event" in *[!A-Za-z]*) event="" ;; esac',
        'if [ -n "$event" ]; then',
        '  payload="${payload%"${payload##*[![:space:]]}"}"',
        '  inner="${payload#\\{}"',
        '  inner="${inner%\\}}"',
        '  case "$inner" in',
        '    *[![:space:]]*) payload="{$inner,\\"hook_event_name\\":\\"$event\\"}" ;;',
        '    *) payload="{\\"hook_event_name\\":\\"$event\\"}" ;;',
        "  esac",
        "fi",
        // The agent's own id for the conversation, kept beside this script, so a
        // machine that restarts under the session reopens that conversation
        // rather than a blank one (see LAUNCH_SCRIPT). The first match is the
        // payload's own: every hook puts it before anything the agent said.
        // Only a hint for the reboot - Polaris stores what it parses itself.
        `id="$(printf %s "$payload" | grep -o '"session_\\{0,1\\}[iI]d" *: *"[A-Za-z0-9_-]*"' | head -n 1 | cut -d '"' -f 4)"`,
        'if [ -n "$id" ]; then printf %s "$id" > "$(dirname "$0")/agent-session-id" 2>/dev/null || true; fi',
        // The end of a turn carries the repository's memory to Polaris
        // (`memorySyncScript`). In the background and detached: it is an
        // upload, and the agent must not wait on it.
        ...(memorySync
            ? [
                  `if printf %s "$payload" | grep -Eq '"hook_event_name" *: *"(Stop|SessionEnd)"'; then`,
                  '    (sh "$(dirname "$0")/memory-sync.sh" >/dev/null 2>&1 &)',
                  "fi"
              ]
            : []),
        // Not in Chat (`CLAUDE_CHAT_SCRIPT`), whose driver records the turn and
        // its steps itself: reported here too, each would count twice.
        'if [ -z "${POLARIS_HOOK_CHAT:-}" ]; then',
        `printf %s "$payload" | curl -sS -m 4 -X POST ${shellQuote(ingestUrl)} \\`,
        '  -H "X-Polaris-Seq: $seq" \\',
        `  -H ${shellQuote(`Authorization: Bearer ${token}`)} \\`,
        '  -H "Content-Type: application/json" \\',
        "  --data-binary @- >/dev/null 2>&1",
        "fi",
        // A permission prompt is then handed to Polaris to answer. Whatever it
        // prints is the hook's decision; `-f` keeps an error page off standard
        // output. No answer is `{}`: Codex and Gemini CLI read a hook's output
        // as JSON, and an empty object decides nothing, so the agent asks in
        // its terminal.
        // The rules of the repository, before the tool runs. Anything but an
        // explicit pass refuses the call: no answer, an error page, no curl.
        ...(guardUrl
            ? [
                  `if printf %s "$payload" | grep -q '"hook_event_name" *: *"PreToolUse"'; then`,
                  `    verdict=$(printf %s "$payload" | curl -sf -m 20 -X POST ${shellQuote(guardUrl)} \\`,
                  `      -H ${shellQuote(`Authorization: Bearer ${token}`)} \\`,
                  '      -H "Content-Type: application/json" \\',
                  "      --data-binary @- 2>/dev/null || true)",
                  '    if [ "$verdict" != "{}" ]; then',
                  `        case "$verdict" in *'"deny"'*) ;; *) verdict=${shellQuote(JSON.stringify(ruleDenial("Polaris could not check this call against the rules of the repository.")))} ;; esac`,
                  '        printf %s "$verdict"',
                  "        exit 0",
                  "    fi",
                  "fi"
              ]
            : []),
        'answer=""',
        ...(askUrl
            ? [
                  // And a question or a plan, answered before the tool runs.
                  `ask=""`,
                  `if printf %s "$payload" | grep -q '"hook_event_name" *: *"PermissionRequest"'; then ask=1; fi`,
                  `if printf %s "$payload" | grep -q '"hook_event_name" *: *"PreToolUse"' && printf %s "$payload" | grep -Eq '"tool_name" *: *"(AskUserQuestion|ExitPlanMode)"'; then ask=1; fi`,
                  // Chat puts its own question to the person.
                  `if [ -n "$ask" ] && [ -z "\${POLARIS_HOOK_CHAT:-}" ]; then`,
                  `    answer=$(printf %s "$payload" | curl -sf -m ${PERMISSION_CURL_SECONDS} -X POST ${shellQuote(askUrl)} \\`,
                  `      -H ${shellQuote(`Authorization: Bearer ${token}`)} \\`,
                  '      -H "Content-Type: application/json" \\',
                  "      --data-binary @- 2>/dev/null || true)",
                  "fi"
              ]
            : []),
        // A status line shows what its command prints. Polaris's took the place of
        // the one the person or the repository set, so that one is run and shown;
        // with none set, nothing is.
        'if [ "$event" = "StatusLine" ] && command -v node >/dev/null 2>&1; then',
        `    line=$(node -e ${shellQuote(OWN_STATUS_LINE)} 2>/dev/null || true)`,
        '    if [ -n "$line" ]; then printf %s "$payload" | sh -c "$line"; fi',
        "fi",
        'if [ -n "$answer" ]; then printf %s "$answer"; elif [ "$event" != "StatusLine" ]; then printf "{}"; fi',
        "exit 0",
        ""
    ].join("\n");
}

/** Claude Code's own shape for a call a PreToolUse hook refuses. It holds with
 *  permissions bypassed too. */
export function ruleDenial(reason: string): Record<string, unknown> {
    return {
        hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: reason
        }
    };
}

/**
 * The git credential helper a session's checkout is given.
 *
 * The agent never holds a GitHub token of its own. When its git needs one - a
 * fetch, a push of its branch - git runs this, and this asks Polaris for a fresh
 * token with the session's own reporting token. Polaris mints it for the one
 * repository the session works in, with permission to read and write its
 * contents and nothing else, so a token an agent is talked into printing is
 * worth an hour on one repository rather than every repository of the
 * installation. Only `get` is answered: git's `store` and `erase` have nothing
 * to keep here. And only for https://github.com: a remote or submodule pointed
 * anywhere else is handed nothing.
 *
 * `token` is the session's `gh` asking (see `session-gh.ts`): the same mint,
 * with the issue and pull request permissions the GitHub CLI needs, answered as
 * the bare token for `GH_TOKEN` rather than in git's format.
 */
export function gitCredentialScript(url: string, token: string): string {
    return [
        "#!/bin/sh",
        "# Written by Polaris. Hands git a short-lived token for this session's repository.",
        'if [ "$1" = "token" ]; then',
        // Which repository the folder `gh` runs in is, for a session with more than one.
        `  repository="$(git config --get remote.origin.url 2>/dev/null | sed -n 's#^https://github.com/##p')"`,
        `  curl -sS -f -m 15 -X POST ${shellQuote(`${url}?tool=gh`)} -H "X-Polaris-Repository: $repository" \\`,
        `    -H ${shellQuote(`Authorization: Bearer ${token}`)} 2>/dev/null | sed -n 's/^password=//p' | head -n 1`,
        "  exit 0",
        "fi",
        '[ "$1" = "get" ] || exit 0',
        'protocol=""',
        'host=""',
        'repository=""',
        'while IFS= read -r line && [ -n "$line" ]; do',
        '    case "$line" in',
        '        protocol=*) protocol="${line#protocol=}" ;;',
        '        host=*) host="${line#host=}" ;;',
        // Given only where useHttpPath is on: a session with more than one repository.
        '        path=*) repository="${line#path=}" ;;',
        "    esac",
        "done",
        '[ "$protocol" = "https" ] && [ "$host" = "github.com" ] || exit 0',
        `curl -sS -f -m 15 -X POST ${shellQuote(url)} -H "X-Polaris-Repository: $repository" \\`,
        `  -H ${shellQuote(`Authorization: Bearer ${token}`)} 2>/dev/null`,
        "exit 0",
        ""
    ].join("\n");
}

/** Single-quote for a POSIX shell. Everything is safe inside single quotes except
 *  a single quote, which is closed, escaped and reopened. */
export function shellQuote(value: string): string {
    return "'" + value.replace(/'/g, "'\\''") + "'";
}

/**
 * A directory as the shell should see it.
 *
 * A container checkout is an absolute path, but a server's is stored as
 * `$HOME/.polaris/...` - the one place a session's directory is relative to
 * whoever it runs as - and quoting the whole of that would hand `cd` a directory
 * literally named `$HOME`.
 */
export function shellPath(path: string): string {
    if (path === "$HOME") return '"$HOME"';
    if (path.startsWith("$HOME/")) return `"$HOME"/${shellQuote(path.slice("$HOME/".length))}`;
    return shellQuote(path);
}

// ---------------------------------------------------------------------------
// Reading what arrived
// ---------------------------------------------------------------------------

/** What a vendor's event name means in Polaris's own vocabulary. Anything not
 *  here is dropped rather than guessed at - an event nobody has mapped says
 *  nothing about the state, and inventing one would move the session for reasons
 *  no screen could explain. */
const CLAUDE_EVENT_KINDS: Record<string, AgentSessionEventKind> = {
    SessionStart: "session.start",
    UserPromptSubmit: "prompt",
    PreToolUse: "tool.start",
    PostToolUse: "tool.end",
    // Stamped by the hook script for tools registered from AGENT_HOOK_FILES
    // whose native event reports a failed tool call on its own.
    PostToolUseFailure: "tool.failed",
    // Blocked on a person: a permission prompt, or a question it asked and is
    // waiting on. The one event that should reach somebody.
    Notification: "question",
    PermissionRequest: "permission",
    Stop: "turn.end",
    StopFailure: "turn.failed",
    SubagentStart: "subagent.start",
    SubagentStop: "subagent.end",
    PostCompact: "compact",
    SessionEnd: "session.end",
    // Codex uses Claude Code's names; these are the ones it adds.
    Interrupt: "turn.end",
    // Gemini CLI.
    BeforeAgent: "prompt",
    BeforeTool: "tool.start",
    AfterTool: "tool.end",
    AfterAgent: "turn.end",
    PreCompress: "compact",
    // Copilot CLI, camelCase.
    sessionStart: "session.start",
    userPromptSubmitted: "prompt",
    preToolUse: "tool.start",
    postToolUse: "tool.end",
    permissionRequest: "permission",
    notification: "question",
    agentStop: "turn.end",
    errorOccurred: "turn.failed",
    sessionEnd: "session.end"
};

export interface NormalizedHookEvent {
    readonly kind: AgentSessionEventKind;
    readonly detail: string;
    readonly subject: string;
}

/** As much of a value as belongs on a screen. Bounded here rather than at the
 *  database, because what makes it unreadable is length long before it makes the
 *  column complain. */
function clip(value: string, max = 160): string {
    const flat = value.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}...` : flat;
}

/**
 * One line describing what a tool was asked to do.
 *
 * Per tool rather than generic, because the useful half of the input is a
 * different key in each one and dumping the whole object gives a screen a wall of
 * JSON. Anything unrecognized falls back to the tool's name alone, which is
 * honest and still worth showing.
 */
function toolDetail(tool: string, input: Record<string, unknown>): string {
    const str = (key: string): string =>
        typeof input[key] === "string" ? (input[key] as string) : "";
    switch (tool) {
        case "Bash":
        case "PowerShell":
            return clip(str("command"));
        case "Read":
        case "Write":
        case "Edit":
            return clip(str("file_path"));
        case "NotebookEdit":
            return clip(str("notebook_path") || str("file_path"));
        case "LSP":
            return clip([str("operation"), str("filePath")].filter(Boolean).join(" "));
        case "Glob":
        case "Grep":
            return clip(str("pattern"));
        case "WebFetch":
            return clip(str("url"));
        case "WebSearch":
            return clip(str("query"));
        case "Monitor":
            return clip(str("description"));
        case "Skill":
            return clip(str("skill"));
        case "TaskCreate":
            return clip(str("subject"));
        // The subagent launcher: `Agent`, called `Task` before Claude Code 2.1.
        case "Agent":
        case "Task":
            return clip(str("description"));
        default:
            return "";
    }
}

/** A tool call's arguments, as an object or as the JSON string Copilot CLI sends. */
function toolInput(value: unknown): Record<string, unknown> {
    if (typeof value === "string") {
        try {
            value = JSON.parse(value);
        } catch {
            return {};
        }
    }
    return value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

/** An error as text, whether it came as a string or as `{ message }`. */
function errorText(value: unknown): unknown {
    if (value && typeof value === "object" && "message" in value)
        return (value as { message: unknown }).message;
    return value;
}

/**
 * Turn what a machine posted into an event, or null.
 *
 * Null for anything unrecognized, and that is the whole contract: this is fed by
 * a program running against somebody's repository, so the safe reading of an
 * unfamiliar payload is that it says nothing. An event that cannot be placed in
 * the vocabulary must not move the session.
 */
export function normalizeHookEvent(payload: unknown): NormalizedHookEvent | null {
    if (!payload || typeof payload !== "object") return null;
    const record = payload as Record<string, unknown>;
    const name = typeof record.hook_event_name === "string" ? record.hook_event_name : "";
    const kind = CLAUDE_EVENT_KINDS[name];
    if (!kind) return null;

    const tool =
        typeof record.tool_name === "string"
            ? record.tool_name
            : typeof record.toolName === "string"
              ? record.toolName
              : "";
    const input = toolInput(record.tool_input ?? record.toolArgs);

    // Gemini CLI tells an approval prompt apart from any other notice only by
    // its type.
    if (name === "Notification" && record.notification_type === "ToolPermission")
        return {
            kind: "permission",
            detail: clip(typeof record.message === "string" ? record.message : tool),
            subject: tool
        };

    // The 60-second "still waiting for your input" nudge fires after a turn
    // has already ended. It says nothing Stop did not, and reading it as a
    // permission prompt would interrupt somebody about a finished turn.
    if (kind === "question" && record.notification_type === "idle_prompt") return null;
    // An automatic compaction happens mid-turn and the turn carries on.
    if (kind === "compact" && record.trigger === "auto") return null;
    // Clearing or swapping the conversation is the tool starting over, not
    // ending: the agent is still running in the same terminal.
    if (kind === "session.end" && (record.reason === "clear" || record.reason === "resume"))
        return { kind: "session.clear", detail: "", subject: "" };
    // Why the tool says it ended (`prompt_input_exit`, `logout`, `other`), kept
    // on the event: a session that ends seconds after it starts is otherwise a
    // bare "ended" with nothing to say what ended it.
    if (kind === "session.end")
        return {
            kind,
            detail: typeof record.reason === "string" ? clip(record.reason) : "",
            subject: ""
        };
    if (kind === "turn.failed") {
        const said = [errorText(record.error), record.error_details]
            .filter((part): part is string => typeof part === "string" && part.trim() !== "")
            .join(": ");
        return { kind, detail: clip(said || "The turn stopped on an error"), subject: "" };
    }

    if (
        kind === "tool.start" ||
        kind === "tool.end" ||
        kind === "tool.failed" ||
        kind === "permission"
    ) {
        const detail = toolDetail(tool, input);
        return { kind, detail: detail ? `${tool}: ${detail}` : tool, subject: tool };
    }
    if (kind === "prompt") {
        return {
            kind,
            detail: clip(typeof record.prompt === "string" ? record.prompt : ""),
            subject: ""
        };
    }
    // The subagent's type ("Explore", "general-purpose") as the subject, which
    // the thread shows beside the line; never the detail, which would become
    // the session's own one-line status.
    if (kind === "subagent.start" || kind === "subagent.end") {
        const type = typeof record.agent_type === "string" ? clip(record.agent_type, 80) : "";
        return { kind, detail: "", subject: type };
    }
    if (kind === "question") {
        return {
            kind,
            detail: clip(typeof record.message === "string" ? record.message : "Waiting for you"),
            subject: ""
        };
    }
    return { kind, detail: "", subject: "" };
}

/**
 * A tool call the agent reported as having failed, told apart from one that
 * worked.
 *
 * Claude reports both through PostToolUse and puts the outcome in the response,
 * so the distinction is made here rather than by registering a second event that
 * not every version emits.
 */
export function hookEventFailed(payload: unknown): boolean {
    if (!payload || typeof payload !== "object") return false;
    const response = (payload as Record<string, unknown>).tool_response;
    if (!response || typeof response !== "object") return false;
    const record = response as Record<string, unknown>;
    return record.success === false || typeof record.error === "string";
}

/** What a hook said about the conversation itself, rather than about a turn. */
export interface HookConversation {
    readonly vendorSessionId: string | null;
    readonly transcriptPath: string | null;
}

/**
 * The agent's own id for its conversation and where it keeps the transcript.
 *
 * Every Claude hook carries both, whatever the event. Each is kept only if it
 * passes its check - the id ends up typed into a shell by the Resume button - and
 * one that does not is read as absent rather than as a reason to drop the event.
 */
export function hookConversation(payload: unknown): HookConversation {
    if (!payload || typeof payload !== "object")
        return { vendorSessionId: null, transcriptPath: null };
    const record = payload as Record<string, unknown>;
    return {
        vendorSessionId: isVendorSessionId(record.session_id)
            ? record.session_id
            : isVendorSessionId(record.sessionId)
              ? record.sessionId
              : null,
        transcriptPath: isTranscriptPath(record.transcript_path) ? record.transcript_path : null
    };
}
