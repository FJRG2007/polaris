/**
 * One kept RCON connection per server (`lib/minecraft/rcon-session.ts`).
 *
 * Against a fake game: a real TCP server speaking Source RCON (auth, then one
 * response packet per command), and in front of it a stand-in for the console
 * tool the image ships, behaving as itzg/rcon-cli 1.7.8 does with neither end a
 * terminal - connect and authenticate, print `> `, read a line, send it, print
 * the answer and a newline, prompt again, and exit when the server hangs up or
 * its input ends. The game counts connections and how many requests are in
 * flight at once, so what is measured is what the server would see.
 *
 * Pinned: many callers share one connection; requests never overlap on it and
 * every caller gets its own answer; a connection the server drops is replaced on
 * the next command, as is one whose container went away; a server that will not
 * take a connection is answered with null (the caller sends the old way) and is
 * not tried again until its backoff runs out; an answer that never comes ends
 * the connection rather than leaving it out of step.
 */

import { once } from "node:events";
import { Duplex, PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createServer, connect, type AddressInfo, type Server, type Socket } from "node:net";
import {
    RCON_NO_ANSWER,
    RconSessionError,
    openRconSession,
    rconSessionPool,
    type RconChannel
} from "@polaris-app/game-servers/src/lib/minecraft/rcon-session";

const AUTH = 3;
const EXEC = 2;
const AUTH_RESPONSE = 2;
const RESPONSE = 0;

function packet(id: number, type: number, body: string): Buffer {
    const text = Buffer.from(body, "utf8");
    const out = Buffer.alloc(14 + text.length);
    out.writeInt32LE(10 + text.length, 0);
    out.writeInt32LE(id, 4);
    out.writeInt32LE(type, 8);
    text.copy(out, 12);
    return out;
}

/** Whole packets out of a byte stream, as they complete. */
function packets(socket: Socket, onPacket: (id: number, type: number, body: string) => void) {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4) {
            const size = buffer.readInt32LE(0);
            if (buffer.length < 4 + size) return;
            const id = buffer.readInt32LE(4);
            const type = buffer.readInt32LE(8);
            const body = buffer.subarray(12, 4 + size - 2).toString("utf8");
            buffer = buffer.subarray(4 + size);
            onPacket(id, type, body);
        }
    });
}

interface Game {
    readonly port: number;
    readonly server: Server;
    connections: number;
    inFlight: number;
    maxInFlight: number;
    /** Commands as the game received them, in order. */
    readonly received: string[];
    /** Hold answers back (for the timeout case). */
    silent: boolean;
    /** Every connection still open, so a test can hang up on them. */
    readonly sockets: Set<Socket>;
}

const PASSWORD = "fixture-password";

async function fakeGame(): Promise<Game> {
    const game = {
        connections: 0,
        inFlight: 0,
        maxInFlight: 0,
        received: [] as string[],
        silent: false,
        sockets: new Set<Socket>()
    } as Omit<Game, "port" | "server">;
    const server = createServer((socket) => {
        game.connections += 1;
        game.sockets.add(socket);
        socket.on("close", () => game.sockets.delete(socket));
        socket.on("error", () => undefined);
        let authed = false;
        packets(socket, (id, type, body) => {
            if (!authed) {
                authed = type === AUTH && body === PASSWORD;
                socket.write(packet(authed ? id : -1, AUTH_RESPONSE, ""));
                return;
            }
            if (type !== EXEC) return;
            game.inFlight += 1;
            game.maxInFlight = Math.max(game.maxInFlight, game.inFlight);
            game.received.push(body);
            if (game.silent) return;
            // A little later, by a varying amount, so two in flight would cross.
            setTimeout(
                () => {
                    game.inFlight -= 1;
                    if (!socket.destroyed) socket.write(packet(id, RESPONSE, `echo:${body}`));
                },
                1 + (game.received.length % 3)
            );
        });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return Object.assign(game, { server, port: (server.address() as AddressInfo).port });
}

interface Counters {
    opened: number;
    ended: number;
    /** Make each tool started so far exit, as its container stopping would. */
    exits: (() => void)[];
}

/**
 * The console tool, as a channel: its input and output joined into one stream,
 * connected to the game the way the real one is. `ended` counts the tools that
 * exited.
 */
function consoleTool(game: Game, counters: Counters): RconChannel {
    counters.opened += 1;
    const input = new PassThrough();
    const output = new PassThrough();
    const stream = Duplex.from({ readable: output, writable: input });
    let finished = false;
    const exit = (said?: string): void => {
        if (finished) return;
        finished = true;
        counters.ended += 1;
        if (said) output.write(said);
        output.end();
        socket.destroy();
    };
    counters.exits.push(() => exit());
    const socket = connect(game.port, "127.0.0.1");
    socket.on("error", () => exit("Failed to connect to RCON server\n"));
    let nextId = 1;
    let waiting: ((body: string | null) => void) | null = null;
    let authed = false;
    packets(socket, (id, type, body) => {
        if (!authed) {
            if (id === -1) return exit("Failed to connect to RCON server bad password\n");
            authed = true;
            output.write("> ");
            return;
        }
        if (type === RESPONSE) waiting?.(body);
    });
    socket.on("connect", () => socket.write(packet(nextId++, AUTH, PASSWORD)));
    // rcon-cli only notices a hang-up when it next reads.
    socket.on("close", () => waiting?.(null));
    let lines = "";
    let busy = Promise.resolve();
    input.on("data", (chunk: Buffer) => {
        lines += chunk.toString("utf8");
        let at: number;
        while ((at = lines.indexOf("\n")) !== -1) {
            const line = lines.slice(0, at);
            lines = lines.slice(at + 1);
            busy = busy.then(
                () =>
                    new Promise<void>((done) => {
                        if (finished) return done();
                        if (socket.destroyed) {
                            exit();
                            return done();
                        }
                        waiting = (body) => {
                            waiting = null;
                            if (body === null) exit();
                            else output.write(`${body}\n> `);
                            done();
                        };
                        socket.write(packet(nextId++, EXEC, line));
                    })
            );
        }
    });
    input.on("end", () => void busy.then(() => exit()));
    return {
        stream,
        close: async () => {
            input.end();
            exit();
        }
    };
}

const games: Game[] = [];
afterEach(async () => {
    for (const game of games.splice(0)) {
        for (const socket of game.sockets) socket.destroy();
        game.server.close();
    }
});

async function setup() {
    const game = await fakeGame();
    games.push(game);
    const counters: Counters = { opened: 0, ended: 0, exits: [] };
    const pool = rconSessionPool({ max: 4, idleMs: 60_000, backoffMs: 1_000, backoffMaxMs: 30_000 });
    const open = async () => consoleTool(game, counters);
    const ask = (line: string, timeoutMs = 2_000) => pool.ask("mc", "sig", open, line, timeoutMs);
    return { game, counters, pool, ask, open };
}

describe("a kept RCON connection", () => {
    it("sends many commands over one connection, one at a time, each answered as its own", async () => {
        const { game, ask, pool } = await setup();
        const lines = Array.from({ length: 40 }, (_, index) => `data get entity Steve${index} XpLevel`);
        // Everyone at once, the way a panel, an event and a trap loop ask.
        const answers = await Promise.all(lines.map((line) => ask(line)));

        expect(answers).toEqual(lines.map((line) => `echo:${line}\n`));
        expect(game.connections).toBe(1);
        expect(game.maxInFlight).toBe(1);
        expect(game.received).toEqual(lines);
        pool.close("mc");
    });

    it("opens a fresh connection after the server hangs up, and only one", async () => {
        const { game, ask, counters, pool } = await setup();
        expect(await ask("list")).toBe("echo:list\n");
        for (const socket of game.sockets) socket.destroy();
        await new Promise((resolve) => setTimeout(resolve, 10));

        // The tool only finds out on its next read: that command may or may not
        // have reached the game, so it is reported, never sent twice.
        await expect(ask("say one")).rejects.toBeInstanceOf(RconSessionError);
        expect(await ask("list")).toBe("echo:list\n");
        expect(await ask("time query daytime")).toBe("echo:time query daytime\n");
        expect(game.connections).toBe(2);
        expect(counters.opened).toBe(2);
        pool.close("mc");
    });

    it("reopens without an error when the tool itself went away while idle", async () => {
        const { game, ask, counters, pool } = await setup();
        expect(await ask("list")).toBe("echo:list\n");
        // The container restarted: the exec ended while nothing was in flight.
        counters.exits[0]!();
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(await ask("list")).toBe("echo:list\n");
        expect(game.connections).toBe(2);
        pool.close("mc");
    });

    it("answers null while the server takes no connection, and waits out the backoff", async () => {
        const { game, counters, pool } = await setup();
        const closed = game.port;
        game.server.close();
        for (const socket of game.sockets) socket.destroy();
        await once(game.server, "close");
        let now = 0;
        const timed = rconSessionPool({
            max: 4,
            idleMs: 60_000,
            backoffMs: 1_000,
            backoffMaxMs: 30_000,
            now: () => now
        });
        const open = async () => consoleTool({ ...game, port: closed }, counters);

        expect(await timed.ask("mc", "sig", open, "list", 1_000)).toBeNull();
        expect(counters.opened).toBe(1);
        // Inside the backoff nothing is opened: the caller sends the old way.
        now = 500;
        expect(await timed.ask("mc", "sig", open, "list", 1_000)).toBeNull();
        expect(counters.opened).toBe(1);
        now = 1_001;
        expect(await timed.ask("mc", "sig", open, "list", 1_000)).toBeNull();
        expect(counters.opened).toBe(2);
        // The wait doubles.
        now = 2_500;
        expect(await timed.ask("mc", "sig", open, "list", 1_000)).toBeNull();
        expect(counters.opened).toBe(2);
        timed.close("mc");
        pool.close("mc");
    });

    it("ends a connection whose answer never came, and the next command gets a new one", async () => {
        const { game, ask, pool } = await setup();
        expect(await ask("list")).toBe("echo:list\n");
        game.silent = true;
        await expect(ask("list", 50)).rejects.toThrow(RCON_NO_ANSWER);
        game.silent = false;
        game.inFlight = 0;
        expect(await ask("list")).toBe("echo:list\n");
        expect(game.connections).toBe(2);
        pool.close("mc");
    });

    it("never sends a line the tool would read as something else", async () => {
        const { game, ask, pool } = await setup();
        expect(await ask("say a\nop Mallory")).toBeNull();
        expect(await ask("exit")).toBeNull();
        expect(await ask(" list")).toBeNull();
        expect(game.received).toEqual([]);
        pool.close("mc");
    });

    it("keeps one connection per server and gives back the least recently used", async () => {
        const { game, open } = await setup();
        const small = rconSessionPool({ max: 2, idleMs: 60_000, backoffMs: 1, backoffMaxMs: 1 });
        await small.ask("a", "sig", open, "list", 2_000);
        await small.ask("b", "sig", open, "list", 2_000);
        await small.ask("a", "sig", open, "list", 2_000);
        await small.ask("c", "sig", open, "list", 2_000);
        expect(small.size()).toBe(2);
        expect(game.connections).toBe(3);
        await new Promise((resolve) => setTimeout(resolve, 10));
        // "b" was dropped, so its connection closed; "a" and "c" stay.
        expect(game.sockets.size).toBe(2);
        small.close("a");
        small.close("c");
    });

    it("reads an engine's multiplexed exec framing as plain output", async () => {
        const output = new PassThrough();
        const input = new PassThrough();
        const frame = (text: string): Buffer => {
            const body = Buffer.from(text, "utf8");
            const head = Buffer.alloc(8);
            head[0] = 1;
            head.writeUInt32BE(body.length, 4);
            return Buffer.concat([head, body]);
        };
        input.on("data", (chunk: Buffer) => {
            const line = chunk.toString("utf8").trim();
            const bytes = frame(`echo:${line}\n> `);
            // Split mid-header, the way a socket hands it over.
            output.write(bytes.subarray(0, 5));
            output.write(bytes.subarray(5));
        });
        const session = await (async () => {
            const opening = openRconSession(async () => ({
                stream: Duplex.from({ readable: output, writable: input }),
                close: async () => undefined
            }));
            output.write(frame("> "));
            return opening;
        })();
        expect(await session.ask("list", 1_000)).toBe("echo:list\n");
        session.close();
    });
});
