/**
 * One RCON connection per running Java server, kept open and shared by every
 * caller, instead of one connection per command.
 *
 * Every RCON connection the game accepts starts a thread on the server and
 * writes a pair of lines into its console - `Thread RCON Client /0:0:0:0:0:0:0:1
 * started`, `... shutting down` - so a panel, an event and a trap loop each
 * asking every few seconds left the console the operator reads as a wall of
 * those, all day, with the client counter in the thousands. Panels that manage a
 * game server (Pterodactyl's, Crafty's, AMP's) and RCON libraries built for
 * polling (mcrcon, rcon-client) settle on the same shape, and this is it: one
 * authenticated connection per server, one request in flight on it at a time
 * (RCON answers have no ordering guarantee beyond "after the request", and
 * Minecraft fills every connection's answer from one shared buffer - see
 * `rcon-turn`), a bounded queue in front of it, and a fresh connection with a
 * backoff when it drops.
 *
 * The connection is the console tool the server image already ships
 * (`rcon-cli`), left running in its interactive mode inside the container
 * rather than started once per command. That keeps the property the rest of
 * Polaris relies on: no RCON port is published and the password never leaves
 * the container - the tool reads it from the image's own configuration, exactly
 * as every one-shot `rcon-cli` before it did. Request ids, authentication and
 * the packet framing are the tool's (Source RCON); what crosses the exec stream
 * is its prompt protocol, which `say-each` already documents: with neither end
 * a terminal it prints `> `, reads a line, and prints the answer and a newline,
 * every newline inside an answer followed by a color reset - so a line that
 * starts with the prompt is always the next prompt and never part of an answer.
 * The first prompt arrives only after it has connected and authenticated.
 *
 * Pure apart from timers: the channel is opened by the caller (`open`), so a
 * test drives this against a fake server, and `service.ts` decides where it
 * runs and when to fall back to one command per connection.
 */

import type { Duplex } from "node:stream";
import { StringDecoder } from "node:string_decoder";

/** A running console tool: its input and output as one stream, and a way to end it. */
export interface RconChannel {
    readonly stream: Duplex;
    close(): Promise<void>;
}

const PROMPT = "> ";
/** Where one answer ends: its trailing newline, then the next prompt. */
const ANSWER_END = `\n${PROMPT}`;
/** How long the tool gets to connect and authenticate before it is given up on. */
const READY_MS = 10_000;
/**
 * The channel, or a failure once `ms` have passed without one. A channel that
 * arrives after that is closed rather than leaked. Unbounded, a container that
 * never attached left the session opening forever, and the opening is shared:
 * every command to that server waited on it, inside the server's console turn.
 */
async function openWithin(open: () => Promise<RconChannel>, ms: number): Promise<RconChannel> {
    let late = false;
    const opening = open();
    return new Promise<RconChannel>((resolve, reject) => {
        const timer = setTimeout(() => {
            late = true;
            reject(new Error("the console tool did not connect in time"));
        }, ms);
        timer.unref?.();
        opening.then(
            (channel) => {
                clearTimeout(timer);
                if (late) void channel.close().catch(() => undefined);
                else resolve(channel);
            },
            (error: unknown) => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });
}

/** Why a request was given up on when the game took too long to answer it. */
export const RCON_NO_ANSWER = "no answer in time";
/** Requests waiting behind the one in flight before more are refused. */
export const RCON_QUEUE_MAX = 64;

/**
 * The tool's own complaint about a command, on a line of its own where an
 * answer belongs (itzg/rcon-cli `cli/entry.go`: 1.7.8 says "Failed to send
 * command" / "Failed to read command", later releases "Failed to execute
 * command"), or its note that an answer belongs to another request. Any of them
 * means this connection can no longer be lined up with its requests.
 */
const COMPLAINT =
    /^(?:Failed to (?:send|read|execute) command:|Weird\. This response is for another request\.)/;
/** A complaint that says the command never left: safe to send again elsewhere. */
const NOT_SENT = /^Failed to send command:|^Failed to execute command:.*\b(?:write|broken pipe)\b/i;

/** Why a request did not get an answer over the session. `sent` is whether the
 *  game may have received it - only an unsent one may be asked again. */
export class RconSessionError extends Error {
    public constructor(
        message: string,
        public readonly sent: boolean
    ) {
        super(message);
        this.name = "RconSessionError";
    }
}

interface Pending {
    resolve(answer: string): void;
    reject(error: RconSessionError): void;
}

/**
 * Docker's multiplexed stream framing (stdcopy), which an engine applies to an
 * exec started without a terminal: an 8-byte header - stream, three zeroes, a
 * big-endian length - in front of every frame. The tool's first byte is always
 * the prompt, so a first chunk that starts like a header is one.
 */
function demuxer(): (chunk: Buffer) => Buffer {
    let framed: boolean | null = null;
    let pending = Buffer.alloc(0);
    return (chunk) => {
        if (framed === null) {
            framed =
                chunk.length >= 4 &&
                (chunk[0] === 1 || chunk[0] === 2) &&
                chunk[1] === 0 &&
                chunk[2] === 0 &&
                chunk[3] === 0;
        }
        if (!framed) return chunk;
        pending = Buffer.concat([pending, chunk]);
        const out: Buffer[] = [];
        while (pending.length >= 8) {
            const size = pending.readUInt32BE(4);
            if (pending.length < 8 + size) break;
            out.push(pending.subarray(8, 8 + size));
            pending = pending.subarray(8 + size);
        }
        return Buffer.concat(out);
    };
}

export interface RconSession {
    /** Send one command line and resolve with the answer exactly as a one-shot
     *  `rcon-cli <line>` prints it (trailing newline included). */
    ask(line: string, timeoutMs: number): Promise<string>;
    close(): void;
    readonly closed: boolean;
}

/**
 * Start the tool and wait for its first prompt - the sign it is connected and
 * authenticated. Rejects, having closed the channel, when it exits first (the
 * server is not up, or not past its startup) or takes longer than `READY_MS`.
 */
export async function openRconSession(open: () => Promise<RconChannel>): Promise<RconSession> {
    const channel = await openWithin(open, READY_MS);
    const { stream } = channel;
    const decoder = new StringDecoder("utf8");
    const demux = demuxer();
    let text = "";
    let ready = false;
    let closed = false;
    let pending: Pending | null = null;
    let tail: Promise<unknown> = Promise.resolve();
    let queued = 0;
    let onReady: ((error: Error | null) => void) | null = null;

    const shut = (reason: string): void => {
        if (closed) return;
        closed = true;
        const waiting = pending;
        pending = null;
        waiting?.reject(new RconSessionError(reason, true));
        onReady?.(new Error(reason));
        stream.removeAllListeners("data");
        void channel.close().catch(() => undefined);
    };

    const settle = (): void => {
        if (!ready) {
            if (!text.startsWith(PROMPT)) return;
            ready = true;
            text = text.slice(PROMPT.length);
            onReady?.(null);
        }
        if (!pending) {
            // Output nobody asked for: the tool and this side no longer agree on
            // which answer is which.
            if (text.length > 0) shut("unexpected output from the console tool");
            return;
        }
        const end = text.indexOf(ANSWER_END);
        if (end === -1) return;
        const answer = text.slice(0, end + 1);
        text = text.slice(end + ANSWER_END.length);
        const waiting = pending;
        pending = null;
        if (COMPLAINT.test(answer)) {
            const sent = !NOT_SENT.test(answer);
            shut(answer.trim());
            waiting.reject(new RconSessionError(answer.trim(), sent));
            return;
        }
        if (text.length > 0) {
            waiting.resolve(answer);
            shut("unexpected output from the console tool");
            return;
        }
        waiting.resolve(answer);
    };

    stream.on("data", (chunk: Buffer | string) => {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        text += decoder.write(demux(bytes));
        settle();
    });
    const ended = (): void => shut(text.trim() || "the console tool exited");
    stream.once("end", ended);
    stream.once("close", ended);
    // Kept for the life of the stream: an error after the end must not go unhandled.
    stream.on("error", (error: Error) => shut(error.message));

    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
            shut("the console tool did not connect in time");
        }, READY_MS);
        onReady = (error) => {
            clearTimeout(timer);
            onReady = null;
            if (error) reject(error);
            else resolve();
        };
        settle();
    });

    const exchange = (line: string, timeoutMs: number): Promise<string> =>
        new Promise<string>((resolve, reject) => {
            if (closed) {
                reject(new RconSessionError("the console tool exited", false));
                return;
            }
            const timer = setTimeout(() => {
                // The answer may still come; with no way to tell it from the next
                // one's, the connection is ended rather than trusted again.
                shut(RCON_NO_ANSWER);
            }, timeoutMs);
            const entry: Pending = {
                resolve: (answer) => {
                    clearTimeout(timer);
                    resolve(answer);
                },
                reject: (error) => {
                    clearTimeout(timer);
                    reject(error);
                }
            };
            pending = entry;
            try {
                stream.write(`${line}\n`);
            } catch {
                // The stream was already gone: nothing left, so nothing reached the game.
                pending = null;
                shut("the console tool exited");
                entry.reject(new RconSessionError("the console tool exited", false));
            }
        });

    return {
        get closed() {
            return closed;
        },
        ask(line, timeoutMs) {
            if (closed) return Promise.reject(new RconSessionError("closed", false));
            // A line the tool would read as something else: a newline would make it
            // two commands, the tool trims what it is given, and `exit` ends it.
            if (/[\0\r\n]/.test(line) || line !== line.trim() || line === "exit" || !line) {
                return Promise.reject(new RconSessionError("not a session line", false));
            }
            if (queued >= RCON_QUEUE_MAX) {
                return Promise.reject(new RconSessionError("too many waiting", false));
            }
            queued += 1;
            const turn = tail.then(() => exchange(line, timeoutMs));
            tail = turn.catch(() => undefined).finally(() => {
                queued -= 1;
            });
            return turn;
        },
        close: () => shut("closed")
    };
}

interface Entry {
    /** What the session was opened against; a different one is a new session. */
    signature: string;
    session: RconSession | null;
    opening: Promise<RconSession | null> | null;
    lastUsed: number;
    idle: ReturnType<typeof setTimeout> | null;
    failures: number;
    retryAt: number;
}

export interface RconSessionPoolOptions {
    /** Sessions held at once, across every server; the least recently used goes. */
    readonly max: number;
    /** Closed after this long with nothing asked. */
    readonly idleMs: number;
    /** First wait after a session would not open, doubled per failure up to `backoffMaxMs`. */
    readonly backoffMs: number;
    readonly backoffMaxMs: number;
    readonly now?: () => number;
}

/**
 * The sessions, one per server, bounded. `ask` resolves with the answer, or with
 * null when there is no session to ask over right now - none would open, it is
 * waiting out a backoff, or it dropped before the command left - and the caller
 * sends that command the old way, one connection for it. A command the game may
 * have received is never sent twice: that failure is thrown.
 */
export function rconSessionPool(options: RconSessionPoolOptions) {
    const now = options.now ?? Date.now;
    const entries = new Map<string, Entry>();

    const drop = (key: string, entry: Entry): void => {
        if (entry.idle) clearTimeout(entry.idle);
        entry.session?.close();
        if (entries.get(key) === entry) entries.delete(key);
    };

    const touch = (key: string, entry: Entry): void => {
        entry.lastUsed = now();
        if (entry.idle) clearTimeout(entry.idle);
        entry.idle = setTimeout(() => drop(key, entry), options.idleMs);
        entry.idle.unref?.();
    };

    const evict = (): void => {
        while (entries.size > options.max) {
            const oldest = [...entries.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
            if (!oldest) return;
            drop(oldest[0], oldest[1]);
        }
    };

    async function sessionFor(
        key: string,
        signature: string,
        open: () => Promise<RconChannel>
    ): Promise<RconSession | null> {
        let entry = entries.get(key);
        if (entry && entry.signature !== signature) {
            drop(key, entry);
            entry = undefined;
        }
        if (!entry) {
            entry = {
                signature,
                session: null,
                opening: null,
                lastUsed: now(),
                idle: null,
                failures: 0,
                retryAt: 0
            };
            entries.set(key, entry);
            evict();
        }
        touch(key, entry);
        if (entry.session && !entry.session.closed) return entry.session;
        entry.session = null;
        if (entry.opening) return entry.opening;
        if (now() < entry.retryAt) return null;
        const current = entry;
        current.opening = openRconSession(open)
            .then((session) => {
                current.failures = 0;
                if (entries.get(key) !== current) {
                    session.close();
                    return null;
                }
                current.session = session;
                return session;
            })
            .catch(() => {
                current.failures += 1;
                current.retryAt =
                    now() +
                    Math.min(
                        options.backoffMs * 2 ** (current.failures - 1),
                        options.backoffMaxMs
                    );
                return null;
            })
            .finally(() => {
                current.opening = null;
            });
        return current.opening;
    }

    return {
        async ask(
            key: string,
            signature: string,
            open: () => Promise<RconChannel>,
            line: string,
            timeoutMs: number
        ): Promise<string | null> {
            const session = await sessionFor(key, signature, open);
            if (!session) return null;
            try {
                return await session.ask(line, timeoutMs);
            } catch (error) {
                if (error instanceof RconSessionError && !error.sent) return null;
                throw error;
            }
        },
        /** End a server's session now: it stopped, or was removed. */
        close(key: string): void {
            const entry = entries.get(key);
            if (entry) drop(key, entry);
        },
        /** How many sessions are open or opening, for tests and diagnostics. */
        size: () => entries.size
    };
}
