/**
 * One Codex session's agent over Codex's own app-server protocol, instead of
 * its terminal: started, connected and kept, its items stored as the
 * session's history, its turns reported as the session's state and its
 * approvals put to the person through the session's own permission prompts.
 * The Codex counterpart of `acp/session-driver.ts`, on the same pipe.
 *
 * The order of a conversation (learn.chatgpt.com/docs/app-server):
 * `initialize`, then the `initialized` notification; `thread/resume` on the
 * stored thread id where there is one, else `thread/start`; one `turn/start`
 * per message, the turn running until `turn/completed`; `turn/interrupt` to
 * stop it. An approval is a server request that holds the turn until it is
 * answered, so every request is answered - a decision for the two approvals
 * Polaris models, an error for anything else.
 *
 * A Codex with no app-server is not an error to show: the session goes back
 * to its terminal (`CodexAppServerMissing`, handled by `session-runtime.ts`),
 * which is how it ran before Chat existed.
 */

import type * as core from "@polaris/core";
import { CodexNormalizer } from "./normalize";
import { MAX_DRAFT_CHARS, ThoughtDraft } from "../draft-frames";
import { NO_DRAFTS, type DraftSink } from "../session-drafts";
import type { HistoryRow } from "../transcript-decoders";
import type { PermissionStatus } from "../session-permissions";
import { AcpRefusal, waitForAgent } from "../acp/session-driver";
import * as failures from "./failure";
import * as rpcs from "./rpc";
import { pipeByteStreams, type PipeIo, type PipeStreamOptions } from "../acp/transport";
import * as protocol from "./protocol";
import { codexAnswers, codexQuestions, QUESTION_METHOD } from "./questions";
import { codexMcpSettings } from "../acp/mcp-servers";

/** The installed Codex has no app-server: the session belongs in its terminal. */
export class CodexAppServerMissing extends Error {
    constructor() {
        super("This Codex has no app-server.");
        this.name = "CodexAppServerMissing";
    }
}

/**
 * There is no Codex on the session's machine: its install did not finish, so
 * neither Chat nor the terminal has an agent to talk to. A refusal, because
 * the sentence is for the person; `session-runtime.ts` also ends the start
 * instead of sending the message to a terminal with nothing in it.
 */
export class CodexNotInstalled extends AcpRefusal {
    constructor() {
        super(
            "Codex is not installed on this session's machine, and Polaris could not install it there."
        );
        this.name = "CodexNotInstalled";
    }
}

/** What a driver needs from the session and the machine. Tests replace it. */
export interface CodexDriverDeps {
    /**
     * The agent would not reopen the session's stored conversation (its
     * transcript is not in this home): what to put in front of the next
     * prompt so the new conversation still knows the old one, or null. Shown
     * on the thread as one notice line, never as the prompt it builds.
     */
    resumeRefused?(sessionId: string): Promise<string | null>;
    /** The session's checkout, stored thread and permission mode, or null
     *  when it is gone. */
    session(sessionId: string): Promise<{
        workdir: string;
        vendorSessionId: string | null;
        mode: core.SessionPermissionMode | null;
        /** The model picked for the session; null is Codex's own default. */
        model?: string | null;
        /** Whether it runs on the faster tier. */
        fast?: boolean;
    } | null>;
    /** What `codex app-server --help` printed on the session's machine, or
     *  null when it could not be run. */
    help(sessionId: string): Promise<string | null>;
    /** The session's `mcp.json`: its tool servers, or null for none. */
    mcpFile?(sessionId: string): Promise<string | null>;
    /** Start (or restart) the agent with this launch line. */
    start(sessionId: string, argv: readonly string[]): Promise<void>;
    pipe(sessionId: string): Promise<PipeIo>;
    storeRows(sessionId: string, rows: readonly HistoryRow[]): Promise<unknown>;
    recordEvents(
        sessionId: string,
        events: readonly { kind: core.AgentSessionEventKind; detail: string; subject: string }[]
    ): Promise<unknown>;
    recordVendorId(sessionId: string, vendorSessionId: string): Promise<void>;
    /** Put a request to the person; resolves to their answer. */
    ask(
        sessionId: string,
        prompt: protocol.ApprovalPrompt,
        signal: AbortSignal
    ): Promise<PermissionStatus>;
    /** Put a question to the person as the session's card. Refused when absent. */
    question?(
        sessionId: string,
        request: {
            tool: string;
            detail: string;
            input: Record<string, unknown>;
            carriesReason: boolean;
        },
        signal: AbortSignal
    ): Promise<{ status: PermissionStatus; answer?: unknown }>;
    /** A turn completed: the session's next queued message goes now. */
    turnEnded?(sessionId: string): Promise<unknown>;
    /** A turn failed, in Codex's own words: the account rotation reads them. */
    turnFailed?(sessionId: string, message: string): Promise<unknown>;
    touch(sessionId: string): void;
    /** Where the message being written is sent while it grows
     *  (`session-drafts.ts`); none when absent. */
    drafts?(sessionId: string): DraftSink;
    /** Server-side only. */
    log(message: string, error?: unknown): void;
    pipeOptions?: PipeStreamOptions;
    startWaitMs?: number;
    /** Overrides of `TIMEOUTS`, for tests. */
    timeouts?: Partial<typeof TIMEOUTS>;
    sleep?: (ms: number) => Promise<void>;
}

/** How long each request may go unanswered, and `stop`: how long a stopped
 *  turn may take to end before the connection is torn down. */
const TIMEOUTS = {
    initialize: 30_000,
    thread: 90_000,
    turnStart: 120_000,
    steer: 30_000,
    interrupt: 15_000,
    stop: 10_000
};

/** Pauses between tries of a `thread/resume` that failed for a passing reason. */
const RESUME_RETRY_MS = [500, 2_000];

interface Connection {
    rpc: rpcs.CodexRpc;
    threadId: string;
    normalizer: CodexNormalizer;
    /** The model and speed its turns already run on. */
    picked: { model: string | null; fast: boolean };
}

interface Turn {
    /** Null until `turn/start` answers. */
    id: string | null;
    done: Promise<void>;
    end: (status: string, error: unknown) => void;
    /** A Stop was asked for. */
    stopped: boolean;
    /** Resolves to null on that Stop. */
    stopSignal: Promise<null>;
    stop: () => void;
    /** Ends a stopped turn Codex has not ended itself. */
    grace?: ReturnType<typeof setTimeout>;
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The mode a session without one stored runs in: the terminal's own. */
const DEFAULT_MODE: core.SessionPermissionMode = "full";

export class CodexSessionDriver {
    private connection: Connection | null = null;
    private opening: Promise<Connection> | null = null;
    /** The connection still being opened, so a Stop or a close can end it. */
    private openingRpc: rpcs.CodexRpc | null = null;
    private readonly timeouts: typeof TIMEOUTS;
    private turn: Turn | null = null;
    /** The summary the next prompt carries after a refused `thread/resume`. */
    private carried: string | null = null;
    /** Turns that completed before `turn/start` answered with their id. */
    private readonly early = new Map<string, { status: string; error: string | null }>();
    private stored: Promise<unknown> = Promise.resolve();
    private closedByUs = false;
    /** A mode picked mid-session, for the next turn. */
    private mode: core.SessionPermissionMode | null = null;
    private readonly draft: DraftSink;
    private readonly thought = new ThoughtDraft();
    /** The agent message its deltas are adding up to, until the item completes. */
    private drafting: { itemId: string; text: string } | null = null;

    constructor(
        readonly sessionId: string,
        private readonly deps: CodexDriverDeps
    ) {
        this.draft = deps.drafts?.(sessionId) ?? NO_DRAFTS;
        this.timeouts = { ...TIMEOUTS, ...deps.timeouts };
    }

    get busy(): boolean {
        return this.turn !== null;
    }

    /** Send a message. Returns once Codex has started the turn; it runs on. */
    async prompt(text: string): Promise<void> {
        if (this.turn)
            throw new AcpRefusal(
                "The agent is still on the last message. Stop it or wait for it to finish."
            );
        // Claimed before the first await, so two sends never both start a turn
        // and a Stop during the start has a turn to stop.
        let settle: (ended: { status: string; error: unknown }) => void = () => undefined;
        const outcome = new Promise<{ status: string; error: unknown }>((resolve) => {
            settle = resolve;
        });
        let signal: (value: null) => void = () => undefined;
        const turn: Turn = {
            id: null,
            done: Promise.resolve(),
            end: (status, error) => settle({ status, error }),
            stopped: false,
            stopSignal: new Promise<null>((resolve) => {
                signal = resolve;
            }),
            stop: () => {
                turn.stopped = true;
                signal(null);
            }
        };
        this.turn = turn;

        let connection: Connection | null;
        let settings: (typeof protocol.MODE_SETTINGS)[core.SessionPermissionMode];
        let picked: { model?: string; serviceTier?: string } = {};
        try {
            connection = await Promise.race([this.connect(), turn.stopSignal]);
            const session = connection ? await this.deps.session(this.sessionId) : null;
            if (!connection || turn.stopped) return await this.abandon(turn);
            settings = protocol.MODE_SETTINGS[this.mode ?? session?.mode ?? DEFAULT_MODE];
            picked = await this.pickedFor(connection, session?.model ?? null, session?.fast ?? false);
            await this.deps.recordEvents(this.sessionId, [
                { kind: "prompt", detail: "", subject: "" }
            ]);
        } catch (error) {
            if (turn.stopped) return await this.abandon(turn);
            if (this.turn === turn) this.turn = null;
            throw this.shown(error);
        }

        const open = connection;
        turn.done = outcome.then((ended) => this.endTurn(open, turn, ended.status, ended.error));
        // Stopped, or the agent gone, while the prompt was being recorded.
        if (turn.stopped || this.connection !== open) {
            if (turn.stopped) turn.end("interrupted", null);
            else turn.end("failed", new rpcs.CodexConnectionClosed());
            await turn.done;
            return;
        }

        const carried = this.carried;
        this.carried = null;
        let started: unknown;
        try {
            started = await open.rpc.request(
                "turn/start",
                {
                    threadId: open.threadId,
                    input: [{ type: "text", text: carried ? `${carried}\n\n${text}` : text }],
                    approvalPolicy: settings.approvalPolicy,
                    sandboxPolicy: settings.sandboxPolicy,
                    ...picked
                },
                this.timeouts.turnStart
            );
        } catch (error) {
            // Kept for the next message: this one never reached the thread.
            this.carried ??= carried;
            this.deps.log(`${this.sessionId}: the turn did not start`, error);
            turn.end("failed", error);
            // It may yet start a turn nobody holds: drop the connection.
            if (error instanceof rpcs.CodexRpcTimeout) this.drop(open);
            await turn.done;
            return;
        }
        const parsed = protocol.turnResultSchema.safeParse(started);
        if (!parsed.success) {
            turn.end("failed", parsed.error);
            this.drop(open);
            await turn.done;
            return;
        }
        turn.id = parsed.data.turn.id;
        const early = this.early.get(turn.id);
        if (early) {
            this.early.delete(turn.id);
            turn.end(early.status, early.error);
        } else if (turn.stopped) {
            await this.interrupt(open, turn);
        }
    }

    /**
     * The model and tier to name on a turn. Codex keeps both for the turns
     * after it, so going back to the default has to name the default too:
     * `model/list` says which model that is.
     */
    private async pickedFor(
        connection: Connection,
        model: string | null,
        fast: boolean
    ): Promise<{ model?: string; serviceTier?: string }> {
        const before = connection.picked;
        let named = model;
        if (!named && before.model)
            named = await connection.rpc
                .request("model/list", {}, this.timeouts.thread)
                .then(protocol.defaultModelOf)
                .catch(() => null);
        connection.picked = { model, fast };
        return {
            ...(named ? { model: named } : {}),
            ...(fast || before.fast
                ? { serviceTier: fast ? protocol.FAST_TIER : protocol.STANDARD_TIER }
                : {})
        };
    }

    /**
     * Deliver a message into the running turn: `turn/steer`, which Codex
     * appends to the in-flight turn's input (app-server protocol v2,
     * `TurnSteerParams`; `expectedTurnId` makes it fail rather than land in a
     * later turn). False with no turn of this driver's to steer; a refusal
     * throws, and the caller queues the message.
     */
    async steer(text: string): Promise<boolean> {
        const connection = this.connection;
        const id = this.turn?.id;
        if (!connection || !id) return false;
        await connection.rpc.request(
            "turn/steer",
            { threadId: connection.threadId, input: [{ type: "text", text }], expectedTurnId: id },
            this.timeouts.steer
        );
        return true;
    }

    /** Stop the running turn, if there is one, at whatever stage it is. */
    async cancel(): Promise<boolean> {
        const turn = this.turn;
        if (!turn) return false;
        if (turn.id === null) {
            if (turn.stopped) return true;
            turn.stop();
            if (this.openingRpc) {
                // Still opening: end that too, so nothing waits on it.
                this.openingRpc.close();
                this.opening = null;
            } else if (this.connection) {
                // `turn/start` on its way: interrupted as soon as it names the
                // turn, or torn down if it never does.
                this.expectEnd(this.connection, turn);
            }
            return true;
        }
        const connection = this.connection;
        if (!connection) return false;
        await this.interrupt(connection, turn);
        return true;
    }

    /** Ask Codex to stop the turn; one it will not stop loses its connection. */
    private async interrupt(connection: Connection, turn: Turn): Promise<void> {
        this.expectEnd(connection, turn);
        try {
            await connection.rpc.request(
                "turn/interrupt",
                { threadId: connection.threadId, turnId: turn.id },
                this.timeouts.interrupt
            );
        } catch (error) {
            this.deps.log(`${this.sessionId}: Codex did not take the stop`, error);
            turn.end("interrupted", null);
            this.drop(connection);
        }
    }

    private expectEnd(connection: Connection, turn: Turn): void {
        clearTimeout(turn.grace);
        turn.grace = setTimeout(() => {
            if (this.turn !== turn) return;
            this.deps.log(
                `${this.sessionId}: the stopped turn did not end, dropping the connection`
            );
            turn.end("interrupted", null);
            this.drop(connection);
        }, this.timeouts.stop);
    }

    /** End a connection that stopped answering; the next message opens another. */
    private drop(connection: Connection): void {
        if (this.connection === connection) this.connection = null;
        connection.rpc.close();
    }

    /** A turn stopped before it was sent: recorded as one, so the session
     *  leaves "Starting". */
    private async abandon(turn: Turn): Promise<void> {
        try {
            await this.deps.recordEvents(this.sessionId, [
                { kind: "prompt", detail: "", subject: "" },
                { kind: "turn.end", detail: "", subject: "" }
            ]);
        } finally {
            if (this.turn === turn) this.turn = null;
        }
    }

    /** A failed start as the person reads it; anything that is not Codex's
     *  answer (or its silence) is left for the caller to log and replace. */
    private shown(error: unknown): unknown {
        const reason = failures.codexFailureOf(error);
        const fromCodex =
            error instanceof rpcs.CodexRpcError ||
            reason === "timeout" ||
            reason === "connection" ||
            reason === "unreadable";
        if (!fromCodex) return error;
        this.deps.log(`${this.sessionId}: Codex did not start`, error);
        return new AcpRefusal(failures.FAILURE_SENTENCES[reason]);
    }
    /** The mode for the next turn: Codex takes a turn's approval policy and
     *  sandbox as the thread's defaults from then on. */
    async setMode(mode: core.SessionPermissionMode): Promise<void> {
        this.mode = mode;
    }

    close(): void {
        this.closedByUs = true;
        this.endDraft();
        this.openingRpc?.close();
        this.connection?.rpc.close();
        this.connection = null;
    }

    /** Resolves when the running turn (if any) has been recorded. Tests. */
    async settled(): Promise<void> {
        await this.turn?.done;
        await this.stored;
    }

    private connect(): Promise<Connection> {
        if (this.connection) return Promise.resolve(this.connection);
        if (!this.opening) {
            this.closedByUs = false;
            const opening: Promise<Connection> = this.open().finally(() => {
                if (this.opening === opening) this.opening = null;
            });
            this.opening = opening;
        }
        return this.opening;
    }

    private async open(): Promise<Connection> {
        const session = await this.deps.session(this.sessionId);
        if (!session) throw new AcpRefusal("That session no longer exists.");
        const help = await this.deps.help(this.sessionId).catch(() => null);
        if (protocol.isNotInstalled(help)) throw new CodexNotInstalled();
        if (!protocol.hasAppServer(help)) throw new CodexAppServerMissing();
        await this.deps.start(this.sessionId, protocol.CODEX_APP_SERVER_ARGV);
        const io = await this.deps.pipe(this.sessionId);
        await waitForAgent(io, this.deps);

        let connection: Connection | null = null;
        const rpc = new rpcs.CodexRpc(pipeByteStreams(io, this.deps.pipeOptions), {
            onNotification: (method, params) => {
                if (connection) this.notified(connection, method, params);
            },
            onRequest: (method, params, signal) => this.requested(method, params, signal),
            onDropped: (what) =>
                this.deps.log(`${this.sessionId}: dropped a malformed ${what} frame`),
            onHandlerError: (what, error) =>
                this.deps.log(`${this.sessionId}: the ${what} handler failed`, error)
        });

        this.openingRpc = rpc;
        try {
            await rpc.request(
                "initialize",
                { clientInfo: protocol.CLIENT_INFO },
                this.timeouts.initialize
            );
            await rpc.notify("initialized", {});
            const settings = protocol.MODE_SETTINGS[this.mode ?? session.mode ?? DEFAULT_MODE];
            // A conversation without the tools is better than none.
            const file = (await this.deps.mcpFile?.(this.sessionId).catch(() => null)) ?? null;
            const servers = file ? codexMcpSettings(file) : {};
            const tools = Object.keys(servers).length > 0 ? { config: servers } : {};
            let threadId = session.vendorSessionId
                ? await this.resume(rpc, session.vendorSessionId, tools)
                : null;
            if (!threadId) {
                const opened = protocol.threadResultSchema.parse(
                    await rpc.request(
                        "thread/start",
                        {
                            cwd: session.workdir,
                            approvalPolicy: settings.approvalPolicy,
                            sandbox: settings.sandbox,
                            ...(session.model ? { model: session.model } : {}),
                            ...tools
                        },
                        this.timeouts.thread
                    )
                );
                threadId = opened.thread.id;
            }
            connection = {
                rpc,
                threadId,
                normalizer: new CodexNormalizer(threadId),
                picked: { model: session.model ?? null, fast: session.fast ?? false }
            };
            await this.deps.recordVendorId(this.sessionId, threadId);
        } catch (error) {
            rpc.close(error);
            throw error;
        } finally {
            if (this.openingRpc === rpc) this.openingRpc = null;
        }

        const ready = connection;
        this.connection = ready;
        void rpc.closed.then(() => {
            if (this.connection === ready) this.connection = null;
            // A turn still open when the agent went away will never complete.
            if (this.turn) this.turn.end("failed", new rpcs.CodexConnectionClosed());
            if (!this.closedByUs) this.deps.log(`${this.sessionId}: the connection to Codex ended`);
        });
        return ready;
    }

    /**
     * The stored thread reopened, or null when Codex says it holds no such
     * thread. Any other failure is retried and then thrown: a new thread over a
     * passing error would lose the conversation.
     */
    private async resume(
        rpc: rpcs.CodexRpc,
        stored: string,
        tools: { config?: Record<string, unknown> }
    ): Promise<string | null> {
        for (let attempt = 0; ; attempt++) {
            try {
                const answer = await rpc.request(
                    "thread/resume",
                    { threadId: stored, excludeTurns: true, ...tools },
                    this.timeouts.thread
                );
                return protocol.threadResultSchema.parse(answer).thread.id;
            } catch (error) {
                if (failures.isMissingThread(error)) {
                    this.deps.log(
                        `${this.sessionId}: Codex no longer has its thread, starting a new one`,
                        error
                    );
                    this.carried =
                        (await this.deps.resumeRefused?.(this.sessionId).catch(() => null)) ?? null;
                    return null;
                }
                const pause = RESUME_RETRY_MS[attempt];
                if (!(error instanceof rpcs.CodexRpcError) || pause === undefined) throw error;
                await (this.deps.sleep ?? sleepFor)(pause);
            }
        }
    }
    private notified(connection: Connection, method: string, params: unknown): void {
        const thread = (params as { threadId?: unknown } | null)?.threadId;
        if (typeof thread === "string" && thread !== connection.threadId) return;
        switch (method) {
            case "item/started":
            case "item/completed": {
                const event = protocol.itemEventSchema.safeParse(params);
                if (!event.success) return;
                const { type } = event.data.item as { type?: unknown };
                if (this.thought.draft() && type !== "reasoning") {
                    this.thought.clear();
                    this.draft.end();
                }
                const rows =
                    method === "item/started"
                        ? connection.normalizer.started(event.data.item)
                        : connection.normalizer.completed(event.data.item);
                if (method === "item/completed" && this.drafting?.itemId === event.data.item.id)
                    this.endDraft();
                if (rows.length > 0) this.store(rows);
                this.deps.touch(this.sessionId);
                return;
            }
            case "item/reasoning/summaryTextDelta": {
                const delta = protocol.itemDeltaSchema.safeParse(params);
                if (!delta.success || this.drafting) return;
                const { itemId, summaryIndex } = delta.data;
                this.thought.add(delta.data.delta, `${itemId}:${summaryIndex ?? 0}`);
                const thought = this.thought.draft();
                if (thought) this.draft.set(thought.id, thought.text);
                return;
            }
            case "item/agentMessage/delta": {
                // Nothing is stored until the item completes: the draft is
                // what the page sees of it meanwhile.
                const delta = protocol.itemDeltaSchema.safeParse(params);
                if (!delta.success) return;
                const { itemId } = delta.data;
                this.thought.clear();
                const before = this.drafting?.itemId === itemId ? this.drafting.text : "";
                const text =
                    before.length < MAX_DRAFT_CHARS ? `${before}${delta.data.delta}` : before;
                this.drafting = { itemId, text };
                const shown = text.trimStart();
                if (shown) this.draft.set(itemId, shown);
                return;
            }
            case "turn/completed": {
                const event = protocol.turnCompletedSchema.safeParse(params);
                if (!event.success) return;
                const { id, status, error } = event.data.turn;
                const message = error
                    ? `${error.message} ${JSON.stringify(error.codexErrorInfo ?? "")}`
                    : null;
                if (this.turn?.id === id) this.turn.end(status, message);
                else if (this.turn && this.turn.id === null)
                    this.early.set(id, { status, error: message });
                return;
            }
            default:
                return;
        }
    }

    private async requested(
        method: string,
        params: unknown,
        signal: AbortSignal
    ): Promise<unknown> {
        const tool = method === protocol.MCP_ASK_METHOD ? protocol.readMcpAsk(params) : null;
        if (tool) {
            const prompt = protocol.mcpAskPrompt(tool);
            const status = await this.askedOf(prompt, signal);
            if (status === "allow" || status === "always") await this.running(prompt);
            return protocol.mcpAskAnswer(tool, status);
        }
        const asked = method === QUESTION_METHOD ? codexQuestions(params) : null;
        if (asked && this.deps.question) {
            const name = "AskUserQuestion";
            const detail = asked.questions.map((each) => each.question).join("\n").slice(0, 400);
            await this.deps.recordEvents(this.sessionId, [
                { kind: "question", detail, subject: name }
            ]);
            const answered = await this.deps.question(
                this.sessionId,
                {
                    tool: name,
                    detail,
                    input: { questions: asked.questions },
                    carriesReason: asked.questions.length === 1
                },
                signal
            );
            await this.deps.recordEvents(this.sessionId, [
                { kind: "tool.start", detail: "", subject: name }
            ]);
            return codexAnswers(asked, answered.status, answered.answer);
        }
        if (!protocol.isApprovalMethod(method)) {
            // Answered, never left hanging: an unanswered request holds the
            // turn for good. Nothing else is consented to on anyone's behalf.
            throw new rpcs.CodexRpcError(
                rpcs.METHOD_NOT_FOUND,
                "Polaris does not answer this request."
            );
        }
        const parsed = protocol.approvalParamsSchema.safeParse(params);
        if (!parsed.success) return { decision: "cancel" };
        const prompt = protocol.approvalPrompt(method, parsed.data);
        const status = await this.askedOf(prompt, signal);
        const decision = protocol.decisionFor(status, parsed.data.availableDecisions);
        if (decision === "accept" || decision === "acceptForSession") await this.running(prompt);
        return { decision };
    }

    /** The person's answer, or nobody's where the prompt could not be put. */
    private async askedOf(
        prompt: protocol.ApprovalPrompt,
        signal: AbortSignal
    ): Promise<PermissionStatus> {
        await this.deps.recordEvents(this.sessionId, [
            { kind: "permission", detail: prompt.tool, subject: prompt.tool }
        ]);
        return this.deps
            .ask(this.sessionId, prompt, signal)
            .catch((error: unknown) => {
                this.deps.log(`${this.sessionId}: the approval was not put to the person`, error);
                return "expired" as const;
            });
    }

    /** Back to working once allowed: the prompt left the session waiting. */
    private async running(prompt: protocol.ApprovalPrompt): Promise<void> {
        await this.deps.recordEvents(this.sessionId, [
            { kind: "tool.start", detail: "", subject: prompt.tool }
        ]);
    }

    private endDraft(): void {
        this.drafting = null;
        this.thought.clear();
        this.draft.end();
    }

    private store(rows: readonly HistoryRow[]): void {
        this.stored = this.stored
            .then(() => this.deps.storeRows(this.sessionId, rows))
            .catch((error: unknown) =>
                this.deps.log(`${this.sessionId}: history rows were not stored`, error)
            );
    }

    private async endTurn(
        connection: Connection,
        turn: Turn,
        status: string,
        error: unknown
    ): Promise<void> {
        clearTimeout(turn.grace);
        // The completion can overtake the last items' handlers by a microtask.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        const rows = connection.normalizer.finish(status, turn.id ?? "turn");
        this.endDraft();
        if (rows.length > 0) this.store(rows);
        await this.stored;
        if (this.turn === turn) this.turn = null;
        if (status === "failed") {
            this.deps.log(`${this.sessionId}: the turn failed`, error ?? undefined);
            const detail = failures.FAILURE_SENTENCES[failures.codexFailureOf(error)];
            await this.deps
                .recordEvents(this.sessionId, [{ kind: "turn.failed", detail, subject: "" }])
                .catch(() => undefined);
            if (error && this.deps.turnFailed)
                void this.deps
                    .turnFailed(
                        this.sessionId,
                        typeof error === "string"
                            ? error
                            : error instanceof Error
                              ? error.message
                              : String(error)
                    )
                    .catch((error: unknown) =>
                        this.deps.log(`${this.sessionId}: the failure was not followed up`, error)
                    );
            return;
        }
        await this.deps
            .recordEvents(this.sessionId, [{ kind: "turn.end", detail: "", subject: "" }])
            .catch(() => undefined);
        // After the state is idle, so the queue's next message is taken as a
        // new turn. A failed turn holds the queue, as a hook-reported one does.
        if (this.deps.turnEnded)
            void Promise.resolve()
                .then(() => this.deps.turnEnded!(this.sessionId))
                .catch((error: unknown) =>
                    this.deps.log(`${this.sessionId}: the turn's end was not followed up`, error)
                );
    }
}
