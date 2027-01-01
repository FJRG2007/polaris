/**
 * The wire under `tuya-protocol`: a TCP connection to a Tuya device on port
 * 6668, and the datagrams devices announce themselves with.
 *
 * A device that is listened to (`holdTuyaLocal`) keeps one connection, over
 * which it pushes every change and takes every command; anything else gets a
 * connection per request. Most devices admit one client at a time, so requests
 * to one device take turns. Every step has its own deadline, so a device that
 * went quiet costs seconds, not a hung request. The held connection and its
 * heartbeat follow tinytuya's persistent mode (`tinytuya/core/XenonDevice.py`)
 * and LocalTuya's (`custom_components/localtuya/pytuya`, 10 s heartbeat).
 *
 * The same address care as the rest of the LAN code: this machine, link-local
 * and reserved ranges are never dialed.
 *
 * Server-only.
 */

import { createSocket } from "node:dgram";
import { randomBytes } from "node:crypto";
import * as protocol from "./tuya-protocol";
import { connect, type Socket } from "node:net";
import { forbiddenAddress } from "./lan-address";

/** How long a connection is given to open, and each answer to arrive. */
const CONNECT_MS = 3_000;
const ANSWER_MS = 5_000;

/** Nothing a switch says comes near this; more is not a switch. */
const MAX_BUFFER = 256 * 1024;

export interface TuyaLanTarget {
    readonly id: string;
    readonly address: string;
    readonly version: protocol.TuyaVersion;
    readonly localKey: string;
}

/** Why a device could not be spoken to locally: not there, or there and not
 *  taking this key (a device re-paired since its key was read). */
export class TuyaLanError extends Error {
    readonly reason: "unreachable" | "key";

    constructor(message: string, reason: TuyaLanError["reason"]) {
        super(message);
        this.name = "TuyaLanError";
        this.reason = reason;
    }
}

export type TuyaConnector = (address: string, port: number) => Socket;

let connector: TuyaConnector = (address, port) => connect({ host: address, port });

/** Replace how connections are opened; for tests. No argument restores it. */
export function setTuyaConnector(next?: TuyaConnector): void {
    connector = next ?? ((address, port) => connect({ host: address, port }));
}

interface Link {
    send(cmd: number, payload: Buffer): void;
    next(accept: (frame: protocol.TuyaFrame) => boolean, ms?: number): Promise<protocol.TuyaFrame>;
    readonly session: protocol.TuyaSession;
}

/** A connection that is open and keyed, ready for requests. */
interface OpenLink extends Link {
    /** Resolves when the connection is over, for whatever reason. */
    readonly closed: Promise<void>;
    /** Forget frames nobody asked for, before a new request. */
    drain(): void;
    close(): void;
}

/** Frames kept for a request that has not asked for them yet. */
const MAX_FRAMES = 32;

async function openLink(
    target: TuyaLanTarget,
    answerMs: number,
    observe?: (link: Link, frame: protocol.TuyaFrame) => void
): Promise<OpenLink> {
    if (forbiddenAddress(target.address)) {
        throw new TuyaLanError("That address is not one Polaris dials", "unreachable");
    }
    let localKey: Buffer;
    try {
        localKey = protocol.localKeyBytes(target.localKey);
    } catch {
        throw new TuyaLanError("The device's key is not one Tuya issues", "key");
    }
    const session = protocol.newSession(target.version, localKey);
    const socket = connector(target.address, protocol.TUYA_PORT);
    let buffer = Buffer.alloc(0);
    const frames: protocol.TuyaFrame[] = [];
    let failure: TuyaLanError | null = null;
    let wake: (() => void) | null = null;
    let ended = () => {};
    const closed = new Promise<void>((resolve) => (ended = resolve));
    /** Set once the session key is agreed: nothing before it is the device's state. */
    let ready = false;
    const notify = () => {
        if (failure) ended();
        wake?.();
    };
    const fail = (message: string, reason: TuyaLanError["reason"] = "unreachable") => {
        failure ??= new TuyaLanError(message, reason);
        notify();
    };

    const waitFor = (isReady: () => boolean, ms: number, what: string) =>
        new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                wake = null;
                reject(new TuyaLanError(what, "unreachable"));
            }, ms);
            const check = () => {
                if (isReady()) {
                    clearTimeout(timer);
                    wake = null;
                    resolve();
                } else if (failure) {
                    clearTimeout(timer);
                    wake = null;
                    reject(failure);
                }
            };
            wake = check;
            check();
        });

    const link: OpenLink = {
        session,
        closed,
        send(cmd, payload) {
            socket.write(protocol.encodeMessage(session, cmd, payload));
        },
        async next(accept, ms = answerMs) {
            let found: protocol.TuyaFrame | undefined;
            await waitFor(
                () => {
                    const index = frames.findIndex(accept);
                    if (index < 0) return false;
                    found = frames.splice(index, 1)[0];
                    return true;
                },
                ms,
                "The device did not answer"
            );
            return found!;
        },
        drain() {
            frames.length = 0;
        },
        close() {
            socket.destroy();
            fail("The connection was closed");
        }
    };

    socket.on("data", (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > MAX_BUFFER) {
            fail("The device said too much");
            return socket.destroy();
        }
        try {
            for (;;) {
                const parsed = protocol.parseFrame(buffer, protocol.parseOptionsFor(session));
                if (!parsed) break;
                buffer = parsed.rest;
                if (ready) observe?.(link, parsed.frame);
                frames.push(parsed.frame);
                if (frames.length > MAX_FRAMES) frames.shift();
            }
        } catch {
            fail("The device did not take this key", "key");
        }
        notify();
    });
    socket.on("error", () => fail("The device could not be reached"));
    socket.on("close", () => fail("The device closed the connection"));

    let open = false;
    socket.once("connect", () => {
        open = true;
        notify();
    });

    try {
        await waitFor(
            () => open,
            Math.min(CONNECT_MS, answerMs),
            "The device could not be reached"
        );
        if (target.version !== "3.3") {
            const nonce = randomBytes(16);
            socket.write(protocol.negotiationStart(session, nonce));
            const answer = await link.next(
                (frame) => frame.cmd === protocol.TUYA_CMD.SESS_KEY_NEG_RESP
            );
            try {
                socket.write(protocol.negotiationFinish(session, nonce, answer));
            } catch {
                throw new TuyaLanError("The device did not take this key", "key");
            }
        }
    } catch (error) {
        link.close();
        throw error;
    }
    ready = true;
    return link;
}

/** Connections kept open to devices that are listened to, by device id. */
const held = new Map<string, OpenLink>();

/** The last request to each device: most admit one client at a time, so the
 *  requests to one go one after another, over its held connection if it has one. */
const turns = new Map<string, Promise<unknown>>();

function inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const mine = (turns.get(id) ?? Promise.resolve()).then(work, work);
    turns.set(id, mine);
    const done = () => {
        if (turns.get(id) === mine) turns.delete(id);
    };
    void mine.then(done, done);
    return mine;
}

/** One request: over the held connection where there is one, else over a
 *  connection of its own. */
function withLink<T>(
    target: TuyaLanTarget,
    run: (link: Link) => Promise<T>,
    answerMs = ANSWER_MS
): Promise<T> {
    return inTurn(target.id, async () => {
        const kept = held.get(target.id);
        if (kept) {
            kept.drain();
            try {
                return await run(kept);
            } catch (error) {
                // A connection that stopped answering is opened again.
                held.delete(target.id);
                kept.close();
                throw error;
            }
        }
        const link = await openLink(target, answerMs);
        try {
            return await run(link);
        } finally {
            link.close();
        }
    });
}

/** How often a held connection is kept alive (the protocol's heartbeat). */
export const HEARTBEAT_MS = 10_000;
/** A device silent this long is gone, whatever the socket says. */
const SILENT_MS = HEARTBEAT_MS * 2.5;

export interface TuyaListener {
    /** The connection is up: every change the device makes follows. */
    up(): void;
    /** Points the device reported, by number: all of them in answer to the
     *  first question, then what changed. */
    dps(points: Readonly<Record<string, unknown>>): void;
}

/**
 * Keep one connection to a device and hear what it says. The device pushes its
 * points on every change, a press at its own button included. Resolves when
 * the connection ends or `signal` aborts; rejects when it could not be opened.
 */
export async function holdTuyaLocal(
    target: TuyaLanTarget,
    listener: TuyaListener,
    signal: AbortSignal
): Promise<void> {
    let heard = Date.now();
    const link = await inTurn(target.id, async () => {
        const opened = await openLink(target, ANSWER_MS, (from, frame) => {
            heard = Date.now();
            if (!STATUS_CMDS.has(frame.cmd)) return;
            try {
                const points = protocol.dpsOf(protocol.decodePayload(from.session, frame));
                if (points) listener.dps(points);
            } catch {
                // A frame that cannot be read says nothing.
            }
        });
        held.get(target.id)?.close();
        held.set(target.id, opened);
        return opened;
    });
    const stop = () => link.close();
    signal.addEventListener("abort", stop);
    if (signal.aborted) stop();
    const beat = setInterval(() => {
        if (Date.now() - heard > SILENT_MS) return link.close();
        const { cmd, payload } = protocol.heartbeatMessage(target.id);
        link.send(cmd, payload);
    }, HEARTBEAT_MS);
    beat.unref?.();
    try {
        listener.up();
        // Where it stands now; only changes are pushed from here on.
        await inTurn(target.id, async () => {
            const { cmd, payload } = protocol.queryMessage(link.session, target.id);
            link.send(cmd, payload);
        });
        await link.closed;
    } finally {
        clearInterval(beat);
        signal.removeEventListener("abort", stop);
        if (held.get(target.id) === link) held.delete(target.id);
        link.close();
    }
}

/** Once more on a connection that failed to open or went quiet; never on a
 *  key the device refused, which a second try does not change. */
async function twice<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (caught) {
        if (caught instanceof TuyaLanError && caught.reason === "key") throw caught;
        return run();
    }
}

const STATUS_CMDS: ReadonlySet<number> = new Set([
    protocol.TUYA_CMD.DP_QUERY,
    protocol.TUYA_CMD.DP_QUERY_NEW,
    protocol.TUYA_CMD.STATUS
]);

function dpsIn(link: Link, frame: protocol.TuyaFrame): Record<string, unknown> | null {
    try {
        return protocol.dpsOf(protocol.decodePayload(link.session, frame));
    } catch {
        throw new TuyaLanError("The device did not take this key", "key");
    }
}

/** How long a guess at which device is at an address is given: one try, a
 *  short wait. A wrong guess is a device that says nothing. */
const GUESS_MS = 1_500;

/** Every data point the device has now, by number. `guess` for asking an
 *  address whether it is this device at all. */
export function readTuyaLocal(
    target: TuyaLanTarget,
    options: { readonly guess?: boolean } = {}
): Promise<Record<string, unknown>> {
    const attempt = () =>
        withLink(
            target,
            async (link) => {
                const { cmd, payload } = protocol.queryMessage(link.session, target.id);
                link.send(cmd, payload);
                let dps: Record<string, unknown> | null = null;
                await link.next((frame) => {
                    if (!STATUS_CMDS.has(frame.cmd)) return false;
                    dps = dpsIn(link, frame);
                    return dps !== null;
                });
                return dps!;
            },
            options.guess ? GUESS_MS : ANSWER_MS
        );
    return options.guess ? attempt() : twice(attempt);
}

/** Set data points, by number; resolves once the device has acknowledged.
 *  `once` for a caller with somewhere else to send it, which a second wait
 *  only delays. */
export function writeTuyaLocal(
    target: TuyaLanTarget,
    dps: Readonly<Record<string, unknown>>,
    options: { readonly once?: boolean } = {}
): Promise<void> {
    const attempt = () =>
        withLink(target, async (link) => {
            const { cmd, payload } = protocol.controlMessage(link.session, target.id, dps);
            link.send(cmd, payload);
            const answer = await link.next(
                (frame) => frame.cmd === cmd || frame.cmd === protocol.TUYA_CMD.STATUS
            );
            if (answer.retcode !== null && answer.retcode !== 0) {
                throw new TuyaLanError("The device refused that", "key");
            }
        });
    return options.once ? attempt() : twice(attempt);
}

/**
 * Every device that announced itself within the window. Devices broadcast every
 * few seconds; what arrives depends on Polaris sharing the LAN's broadcast
 * domain, which a container on a bridge network does not - `probeTuyaPorts`
 * is the way in from there.
 */
export async function listenForTuya(windowMs = 6_000): Promise<protocol.TuyaAnnouncement[]> {
    const found = new Map<string, protocol.TuyaAnnouncement>();
    const sockets = protocol.TUYA_DISCOVERY_PORTS.map((port) => {
        const socket = createSocket({ type: "udp4", reuseAddr: true });
        socket.on("error", () => socket.close());
        socket.on("message", (data) => {
            if (data.length > 4096) return;
            const announcement = protocol.parseAnnouncement(data);
            if (announcement && !forbiddenAddress(announcement.address))
                found.set(announcement.id, announcement);
        });
        try {
            socket.bind(port);
        } catch {
            // A port something else holds is a port this scan goes without.
        }
        return socket;
    });
    await new Promise((resolve) => setTimeout(resolve, windowMs));
    for (const socket of sockets) {
        try {
            socket.close();
        } catch {
            // Already closed after an error.
        }
    }
    return [...found.values()];
}

/** Which of these addresses accept a connection on Tuya's port, a few at a
 *  time, each given `timeoutMs`. */
export async function probeTuyaPorts(
    addresses: readonly string[],
    timeoutMs = 400,
    concurrency = 32
): Promise<string[]> {
    const open: string[] = [];
    const queue = addresses.filter((address) => !forbiddenAddress(address));
    const worker = async () => {
        for (let address = queue.shift(); address; address = queue.shift()) {
            const reached = await new Promise<boolean>((resolve) => {
                const socket = connector(address!, protocol.TUYA_PORT);
                const done = (result: boolean) => {
                    clearTimeout(timer);
                    socket.destroy();
                    resolve(result);
                };
                const timer = setTimeout(() => done(false), timeoutMs);
                socket.once("connect", () => done(true));
                socket.once("error", () => done(false));
            });
            if (reached) open.push(address);
        }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return open;
}
