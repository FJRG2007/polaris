/**
 * What a live agent session is doing, and how Polaris learns it.
 *
 * A session is a real command-line agent running on a real machine (see
 * `agent-clis.ts`). Polaris is not inside it and cannot ask it questions, so
 * everything on this screen is inferred from two streams:
 *
 *   - The tool's own lifecycle hooks, where it has them. Polaris registers a
 *     small script in the tool's configuration that reports each turn, tool call
 *     and permission prompt to the session's ingest endpoint. Exact, and it keeps
 *     reporting whether or not anybody has the terminal open.
 *   - What the process prints, for everything else. Most of these tools set the
 *     window title to say whether they are thinking or waiting, which is enough
 *     to separate working from idle and nothing more.
 *
 * Both are normalized into the one vocabulary below before anything stores or
 * renders them, so a screen never branches on which vendor it is looking at, and
 * a tool gaining hooks later does not change a single consumer.
 *
 * Pure: the state machine is a function of the events, so a session's history can
 * be replayed and asserted without a machine, a container or a terminal.
 */

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/**
 * Where a session is, from the point of view of somebody deciding whether to look
 * at it.
 *
 * The distinction that matters is `waiting` against `idle`. Both are a process
 * that is not computing, and they mean opposite things: `waiting` is the agent
 * blocked on a person - a permission prompt, a question it asked - and is the
 * only state that should ever interrupt anybody. `idle` is a finished turn, which
 * is a session you may come back to whenever you like.
 */
export const AGENT_SESSION_STATES = [
    "queued",
    "starting",
    "working",
    "waiting",
    "idle",
    "stopped",
    "failed"
] as const;
export type AgentSessionState = (typeof AGENT_SESSION_STATES)[number];

export const AGENT_SESSION_STATE_LABELS: Record<AgentSessionState, string> = {
    queued: "Queued",
    starting: "Starting",
    working: "Working",
    waiting: "Needs you",
    idle: "Ready",
    stopped: "Stopped",
    failed: "Failed"
};

/** A session nobody can send anything to any more. */
export function isSessionOver(state: AgentSessionState): boolean {
    return state === "stopped" || state === "failed";
}

/** A session waiting for a free slot. It has no machine yet, so nothing can be
 *  sent to it and nothing has to be torn down to cancel it. */
export function isSessionQueued(state: AgentSessionState): boolean {
    return state === "queued";
}

/**
 * A session that finished its turn and is at its prompt, so a message typed
 * now lands as the next turn. Not `waiting`: an agent blocked on a permission
 * prompt or a question is not listening for a new turn - what is typed there
 * would land in the prompt itself - so that request is answered first.
 */
export function isSessionListening(state: AgentSessionState): boolean {
    return state === "idle";
}

/** A session blocked on a permission prompt or a question it put to somebody. */
export function isSessionAsking(state: AgentSessionState): boolean {
    return state === "waiting";
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/**
 * Everything a session can report, whichever tool is running.
 *
 * Named for what happened rather than for the vendor event that produced it:
 * Claude's `Stop`, another tool's `turn_complete` and a terminal going quiet are
 * all `turn.end` here, and the adapter that normalizes them is the only code that
 * has to know the difference.
 */
export const AGENT_SESSION_EVENTS = [
    "session.start",
    "prompt",
    "tool.start",
    "tool.end",
    "tool.failed",
    "permission",
    "question",
    "subagent.start",
    "subagent.end",
    "compact",
    "turn.end",
    // A turn the tool gave up on - a usage limit, a refused key, the provider
    // down. The agent is still there and still listening, so it is not `error`.
    "turn.failed",
    // The tool is sitting on its own sign-in screen, so nothing typed reaches it.
    // Reported by Polaris, which reads the terminal; no tool has a hook for it.
    "signin.needed",
    // The conversation was cleared or swapped, and the agent is still running.
    // Claude reports it as the end of a session; for the person it is not one.
    "session.clear",
    "session.end",
    "error"
] as const;
export type AgentSessionEventKind = (typeof AGENT_SESSION_EVENTS)[number];

export function isAgentSessionEvent(value: string): value is AgentSessionEventKind {
    return (AGENT_SESSION_EVENTS as readonly string[]).includes(value);
}

/**
 * One thing that happened, as stored.
 *
 * `detail` is whatever the event is about in one line - the tool being run, the
 * command a permission prompt is asking about, the question. It is shown to a
 * person, so it is prose and never parsed. `at` is when Polaris received it, never
 * when the tool says it happened: a clock on somebody else's machine is not a
 * clock this instance can order anything by.
 */
export interface AgentSessionEvent {
    readonly kind: AgentSessionEventKind;
    readonly detail: string;
    readonly at: Date;
}

/**
 * The state an event leaves a session in, or null for one that says nothing about
 * it.
 *
 * A tool call says the agent is working even if the turn began before Polaris was
 * watching, which is what makes a reattached session settle into the right state
 * without being told. `tool.end` deliberately says nothing: a turn is a sequence
 * of tool calls, and treating the end of one as the end of the turn would flicker
 * the session to idle between every edit.
 */
export function stateAfterEvent(kind: AgentSessionEventKind): AgentSessionState | null {
    switch (kind) {
        // A tool that just opened is at its prompt, not mid-turn. Calling it
        // working left a session nobody had prompted on "Working" forever.
        case "session.start":
            return "idle";
        case "tool.start":
        case "subagent.start":
        case "prompt":
            return "working";
        case "permission":
        case "question":
        case "signin.needed":
            return "waiting";
        // A compaction somebody asked for ends at the prompt. An automatic one
        // is dropped before it gets here: the turn it interrupted carries on.
        case "compact":
        case "turn.end":
        case "turn.failed":
            return "idle";
        case "session.end":
            return "stopped";
        case "error":
            return "failed";
        default:
            return null;
    }
}

/**
 * Where a run of events leaves a session, starting from `initial`.
 *
 * Order is the caller's: events arrive over HTTP from a machine that may retry, so
 * the reducer is only ever handed a sequence somebody has already put in receipt
 * order. Replaying the whole run is what recovers a session whose state column was
 * written by a build that did not know an event yet.
 */
export function replaySessionState(
    events: readonly { kind: AgentSessionEventKind }[],
    initial: AgentSessionState = "starting"
): AgentSessionState {
    let state = initial;
    for (const event of events) {
        const next = stateAfterEvent(event.kind);
        if (next) state = next;
    }
    return state;
}

/** Where a session's ordering stands: its state, and the sequence of the newest
 *  event that moved it. */
export interface SessionPosition {
    readonly state: AgentSessionState;
    readonly seq: bigint | null;
}

/**
 * What a batch of events does to a session, given where it is.
 *
 * Hooks are posted by separate processes, so two of them can arrive the wrong
 * way round - a PreToolUse after the Stop that ended its turn, which left a
 * finished session on "Working". Each post carries a sequence taken on the
 * machine when the hook ran; one older than the newest already applied is kept
 * as history but moves nothing. Equal is applied, because a machine whose clock
 * has only seconds gives every event in a second the same number, and dropping
 * those would drop most of them. A post with no sequence is applied as it
 * arrives, which is all an older hook script could ever have had.
 *
 * A session that is over stays over: nothing a late hook says reopens it.
 */
export function applySessionEvents(
    position: SessionPosition,
    events: readonly { kind: AgentSessionEventKind }[],
    seq: bigint | null
): { state: AgentSessionState; seq: bigint | null; stale: boolean } {
    const stale = seq !== null && position.seq !== null && seq < position.seq;
    if (stale || isSessionOver(position.state))
        return { state: position.state, seq: position.seq, stale: true };
    return {
        state: replaySessionState(events, position.state),
        seq: seq ?? position.seq,
        stale: false
    };
}

/**
 * The ordering number a hook sent, in nanoseconds, or null.
 *
 * The script sends `date +%s%N`. GNU date fills in the nanoseconds; a date that
 * does not know `%N` leaves seconds followed by junk, which is read as whole
 * seconds so a machine's events still compare with each other.
 */
export function parseHookSequence(value: string | null | undefined): bigint | null {
    const digits = /^\d+/.exec((value ?? "").trim())?.[0] ?? "";
    if (!digits || digits.length > 19) return null;
    const read = BigInt(digits);
    return digits.length <= 10 ? read * 1_000_000_000n : read;
}

/** What asking a session's machine whether its terminal is there came back
 *  with. `unreachable` is the machine not answering at all - a server that is
 *  down, a daemon restarting - which is not the same as an answer of no.
 *  `gone` is a machine that answered and has no such container at all - deleted,
 *  not merely out of reach - so there is nothing left to wait for. */
export type SessionProbe = "alive" | "dead" | "unreachable" | "gone";

/**
 * Whether the silence sweep fails a quiet session, given what a probe said.
 *
 * Only a machine that answered "no terminal" is dead. One that could not be
 * asked is given four times the silence allowance before it is written off,
 * because a box rebooting or a server briefly offline would otherwise fail
 * every session on it - and past that, a machine nobody can reach for a day is
 * not coming back for these sessions.
 */
export function sweepVerdict(
    probe: SessionProbe,
    silentForMs: number,
    maxSilentMs: number
): "keep" | "fail" {
    if (probe === "alive") return "keep";
    if (probe === "dead" || probe === "gone") return "fail";
    return silentForMs > maxSilentMs * 4 ? "fail" : "keep";
}

// ---------------------------------------------------------------------------
// Steering
// ---------------------------------------------------------------------------

/**
 * Text on its way into a running agent's terminal, made inert first.
 *
 * This is a security boundary, not tidying. A prompt can come from a Linear issue,
 * a task description, a pull request comment - text a stranger wrote - and it is
 * delivered by writing it into a terminal that a full-screen program is reading.
 * An escape character in it is not content: it is a command to that program, and a
 * well-chosen run of them can move the cursor, redraw the screen, or submit
 * something the person watching never saw. Every escape is therefore replaced with
 * a visible marker rather than stripped, so a prompt that contained one still says
 * so instead of quietly losing a character.
 *
 * Carriage returns go too, for the same reason with a blunter effect: one of them
 * in the middle of a pasted prompt submits half of it.
 */
export function sanitizeAgentPrompt(text: string): string {
    return text
        .replace(/\u001b/g, "<ESC>")
        .replace(/\r\n?/g, "\n")
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

/** The terminal's bracketed-paste markers. Inside them a full-screen program
 *  treats the whole run as pasted text rather than as keys, which is what stops a
 *  newline in a long prompt submitting it early. */
export const PASTE_START = "\u001b[200~";
export const PASTE_END = "\u001b[201~";
export const SUBMIT = "\r";

/**
 * The bytes that deliver `text` to an agent's terminal as one prompt.
 *
 * Returned as two pieces rather than one string because they are not sent
 * together: the paste has to be ingested by the program before the newline that
 * submits it means anything, and how long that takes is a property of the
 * transport rather than of the prompt. The caller waits between them.
 */
export function promptKeystrokes(text: string): { paste: string; submit: string } {
    return { paste: `${PASTE_START}${sanitizeAgentPrompt(text)}${PASTE_END}`, submit: SUBMIT };
}

/**
 * How long to wait after the paste before submitting, for a prompt of this size.
 *
 * A paste is not delivered instantly: it crosses a socket, a daemon and a
 * pseudo-terminal, and the program on the far end has to attach the whole run
 * before a newline can mean "send that". Submitting early sends half a prompt,
 * which reads to the person watching as the agent ignoring what they typed. The
 * floor covers the fixed cost and the slope covers the bytes; neither is capped,
 * because a cap is exactly the mid-paste submit this exists to prevent.
 */
export function promptSubmitDelayMs(byteLength: number): number {
    const settle = 500;
    if (!Number.isFinite(byteLength) || byteLength <= 0) return settle;
    return settle + Math.ceil(byteLength / 4096);
}

// ---------------------------------------------------------------------------
// Where a session runs
// ---------------------------------------------------------------------------

/**
 * The machine a session's process lives on.
 *
 * `local` is a container on the Polaris box, started through the host daemon the
 * same way a deployed service is - isolated, disposable, and gone when the session
 * ends. `host` is an enrolled server reached over SSH, which is what an operator
 * picks when the work needs the machine that already has the toolchain, the caches
 * and the agent's own login on it.
 *
 * `computer` is the starter's own PC, through the runner they paired with it
 * (`runner-protocol.ts`): it dials out to Polaris, so Polaris never reaches into
 * it, and the agent runs on that machine's own sign-ins.
 */
export const AGENT_SESSION_PLACES = ["local", "host", "computer"] as const;
export type AgentSessionPlace = (typeof AGENT_SESSION_PLACES)[number];

export const AGENT_SESSION_PLACE_LABELS: Record<AgentSessionPlace, string> = {
    local: "This Polaris box",
    host: "An enrolled server",
    computer: "This computer"
};

/**
 * The branch name a session works on.
 *
 * One worktree per session is the whole reason several agents can be pointed at
 * one repository at once, and a worktree needs a branch nothing else is on. The
 * session id is in the name because it is the only thing guaranteed unique, and
 * the label in front of it is there so the branch list stays readable to a person
 * who did not start the session.
 */
export function sessionBranchName(sessionId: string, label: string, prefix = ""): string {
    const slug = label
        // A ticket key keeps its capitals, which is how trackers match it.
        .replace(/\b[A-Z][A-Z0-9]{1,9}-\d+\b|[^]/g, (part) =>
            part.length > 1 ? part : part.toLowerCase()
        )
        .replace(/[^A-Za-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40);
    const short = sessionId.replace(/-/g, "").slice(0, 8);
    const under = BRANCH_PREFIX.test(prefix) ? prefix : "agent";
    return slug ? `${under}/${slug}-${short}` : `${under}/${short}`;
}

/** What a person may put in front of their sessions' branches: one part of a
 *  git ref, nothing git would refuse. */
export const BRANCH_PREFIX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$/;

/** The state a session is shown in, everywhere one is named: one that never
 *  reported is still starting, whatever its row says. */
export function shownSessionState(
    state: AgentSessionState,
    hasReported: boolean
): AgentSessionState {
    return state === "idle" && !hasReported ? "starting" : state;
}

/**
 * What to call a session on a screen, given whether it has ever reported.
 *
 * `idle` means "the machine is up and the agent is not mid-turn", and its label
 * is "Ready" because that is what it means once an agent has actually
 * been working. Before the first report it means something else entirely - the
 * container exists and nothing has been heard from inside it - and calling that
 * "Ready" is the screen telling somebody the agent is done and it is
 * their turn, about an agent that has not started.
 *
 * That is exactly what a session stuck on its tool's own trust menu looked like,
 * and it is why nobody could tell it apart from a finished turn. The state
 * machine is right; the word was wrong for one case, so the word is chosen here
 * rather than the state being bent to fit it.
 */
export function sessionStateLabel(state: AgentSessionState, hasReported: boolean): string {
    return AGENT_SESSION_STATE_LABELS[shownSessionState(state, hasReported)];
}

/**
 * How a tool reopens one of its conversations: a flag after the command
 * (`claude --resume <id>`), a subcommand before the flags (`codex resume <id>`),
 * or not at all. Empty for every tool nothing has been sourced about.
 */
export function agentResumeStyle(cliId: string): "flag" | "subcommand" | "" {
    if (cliId === "claude") return "flag";
    if (cliId === "codex") return "subcommand";
    // `gemini --resume <session id>`, from its session-management docs.
    if (cliId === "gemini") return "flag";
    // Polaris's own agent (`polaris-native`) takes Claude Code's `--resume`.
    if (cliId === "polaris-native") return "flag";
    return "";
}

/**
 * An agent's own id for one of its conversations, as its hooks report it.
 *
 * Narrow on purpose: the id comes from a payload the agent's machine sent and
 * ends up typed into a shell by the Resume button, so anything but the letters,
 * digits and dashes these ids are made of is refused rather than quoted.
 */
export function isVendorSessionId(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}

/**
 * Where an agent says it keeps a conversation's transcript, as its hooks report it.
 *
 * Text from the agent's machine, opened only by readers that hold it to a
 * shape of their own: an absolute path of printable characters with no `..`
 * segment, short enough for a column, or nothing. A Windows path (`C:\...`)
 * counts, since a session can run on the person's own computer.
 */
export function isTranscriptPath(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 1024) return false;
    if (!value.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(value)) return false;
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(value)) return false;
    return !value.split(/[\\/]/).includes("..");
}
