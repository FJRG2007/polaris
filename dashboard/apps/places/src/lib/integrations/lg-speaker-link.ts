/**
 * One TCP connection per LG soundbar or speaker, shared by everything that
 * talks to it: a read, a button pressed, and the channel that hears it change.
 *
 * A unit is asked over the same connection for as long as anything needs it,
 * and that connection is closed a little after the last one lets go - so a
 * read followed by a press is one connection, and a unit somebody added costs
 * one idle socket while its live channel is open (`DeviceDriver.listen`), and
 * nothing at all otherwise. Whether a unit takes a second connection at once
 * is not known, so there is never more than one per address.
 *
 * Every frame that arrives is checked (`lg-speaker-protocol.ts`) and folded
 * into the unit's state; what does not decrypt or does not have the
 * protocol's shape is counted and dropped, never trusted.
 *
 * Server-only.
 */

import { Socket } from "node:net";
import { DriverError } from "../drivers/contract";
import * as protocol from "./lg-speaker-protocol";
import { forbiddenAddress, forbiddenError } from "./lan-address";

/** How long a connection is given to open. */
export const CONNECT_MS = 3000;
/** How long a unit is given to answer a request. */
export const ANSWER_MS = 4000;
/** How long an unused connection is kept, for the press after a read. */
export const IDLE_MS = 15_000;
/** How often a held connection asks the unit something, so a unit that lost
 *  power - which closes nothing - is noticed. */
export const HEARTBEAT_MS = 60_000;

// --- the socket, replaceable in tests ---------------------------------------------

export interface SpeakerWire {
    write(data: Buffer): void;
    close(): void;
}

export interface WireEvents {
    data(chunk: Buffer): void;
    closed(): void;
}

export interface SpeakerTransport {
    connect(
        address: string,
        port: number,
        timeoutMs: number,
        events: WireEvents
    ): Promise<SpeakerWire>;
}

function netConnect(
    address: string,
    port: number,
    timeoutMs: number,
    events: WireEvents
): Promise<SpeakerWire> {
    return new Promise((resolve, reject) => {
        const socket = new Socket();
        let open = false;
        socket.setTimeout(timeoutMs, () => socket.destroy(new Error("timeout")));
        socket.once("connect", () => {
            open = true;
            socket.setTimeout(0);
            socket.setKeepAlive(true, HEARTBEAT_MS);
            resolve({ write: (data) => void socket.write(data), close: () => socket.destroy() });
        });
        socket.on("data", (chunk: Buffer) => events.data(chunk));
        socket.on("error", (error) => {
            if (!open) reject(error);
        });
        socket.on("close", () => {
            if (open) events.closed();
        });
        socket.connect({ host: address, port });
    });
}

const DEFAULT_TRANSPORT: SpeakerTransport = { connect: netConnect };
let transport = DEFAULT_TRANSPORT;

/** Replace the socket; for tests. No argument restores it. */
export function setSpeakerTransport(next?: SpeakerTransport): void {
    transport = next ?? DEFAULT_TRANSPORT;
    for (const link of links.values()) link.drop();
    links.clear();
}

// --- errors, as the screen says them ------------------------------------------------

export function unreachableAt(address: string): DriverError {
    return new DriverError(
        `The speaker at ${address} did not answer. Check it is switched on and on the same network as Polaris.`,
        "unreachable"
    );
}

/** Something is at the address, and it is not speaking this protocol. */
export function notSpeakingAt(address: string): DriverError {
    return new DriverError(
        `Something at ${address} accepted the connection but did not answer as an LG speaker. It may be another device, or a model that does not have this kind of local control.`,
        "refused"
    );
}

// --- one unit's connection ------------------------------------------------------------

type Waiter = { readonly want: Set<string>; readonly done: () => void };

class SpeakerLink {
    state: protocol.SpeakerState = protocol.EMPTY_SPEAKER_STATE;
    /** Frames that arrived and were the protocol's; and ones that were not. */
    heard = 0;
    garbled = 0;
    private wire: SpeakerWire | null = null;
    private opening: Promise<void> | null = null;
    private readonly reader = new protocol.FrameReader();
    private readonly waiters = new Set<Waiter>();
    private readonly watchers = new Set<() => void>();
    private readonly closers = new Set<() => void>();
    private users = 0;
    private idle: ReturnType<typeof setTimeout> | null = null;

    constructor(readonly address: string) {}

    get open(): boolean {
        return this.wire !== null;
    }

    async ensure(): Promise<void> {
        if (this.wire) return;
        this.opening ??= transport
            .connect(this.address, protocol.LG_SPEAKER_PORT, CONNECT_MS, {
                data: (chunk) => this.received(chunk),
                closed: () => this.drop()
            })
            .then(
                (wire) => {
                    this.wire = wire;
                    this.opening = null;
                },
                () => {
                    this.opening = null;
                    throw unreachableAt(this.address);
                }
            );
        await this.opening;
    }

    private received(chunk: Buffer): void {
        let frames: protocol.FrameOutcome[];
        try {
            frames = this.reader.push(chunk);
        } catch {
            // Not this protocol's framing at all: nothing more is read from it.
            this.garbled += 1;
            this.drop();
            return;
        }
        let changed = false;
        for (const frame of frames) {
            const message = "json" in frame ? protocol.parseSpeakerMessage(frame.json) : null;
            if (!message) {
                this.garbled += 1;
                continue;
            }
            this.heard += 1;
            this.state = protocol.mergeSpeakerState(this.state, message);
            changed = true;
            for (const waiter of this.waiters) {
                waiter.want.delete(message.msg);
                if (waiter.want.size === 0) waiter.done();
            }
        }
        if (changed) for (const watcher of this.watchers) watcher();
    }

    /**
     * Send these and wait until each `get` among them is answered. A unit
     * answers a `set` by sending what changed, so a `set` is followed by a
     * `get` of the same message where the caller wants it confirmed.
     */
    async ask(requests: readonly protocol.LgRequest[], timeoutMs = ANSWER_MS): Promise<void> {
        await this.ensure();
        const want = new Set(
            requests.filter((request) => request.cmd === "get").map((request) => request.msg)
        );
        const answered = new Promise<void>((resolve, reject) => {
            const waiter: Waiter = {
                want,
                done: () => {
                    clearTimeout(timer);
                    this.waiters.delete(waiter);
                    this.closers.delete(closed);
                    resolve();
                }
            };
            const closed = () => {
                clearTimeout(timer);
                this.waiters.delete(waiter);
                reject(unreachableAt(this.address));
            };
            const timer = setTimeout(() => {
                this.waiters.delete(waiter);
                this.closers.delete(closed);
                reject(
                    this.heard === 0 ? notSpeakingAt(this.address) : unreachableAt(this.address)
                );
            }, timeoutMs);
            timer.unref?.();
            if (want.size === 0) waiter.done();
            else {
                this.waiters.add(waiter);
                this.closers.add(closed);
            }
        });
        for (const request of requests) this.wire?.write(protocol.encodeFrame(request));
        await answered;
    }

    /** Call `changed` whenever the unit says something new, until `signal`
     *  aborts or the connection closes. */
    watch(changed: () => void, signal: AbortSignal): Promise<void> {
        return new Promise((resolve) => {
            const heartbeat = setInterval(() => {
                this.ask([protocol.getRequest("SPK_LIST_VIEW_INFO")]).catch(() => this.drop());
            }, HEARTBEAT_MS);
            heartbeat.unref?.();
            const stop = () => {
                clearInterval(heartbeat);
                signal.removeEventListener("abort", stop);
                this.watchers.delete(changed);
                this.closers.delete(stop);
                resolve();
            };
            if (signal.aborted || !this.wire) {
                stop();
                return;
            }
            this.watchers.add(changed);
            this.closers.add(stop);
            signal.addEventListener("abort", stop);
        });
    }

    hold(): void {
        this.users += 1;
        if (this.idle) clearTimeout(this.idle);
        this.idle = null;
    }

    release(): void {
        this.users = Math.max(0, this.users - 1);
        if (this.users > 0 || this.idle) return;
        this.idle = setTimeout(() => {
            this.idle = null;
            if (this.users === 0) this.drop();
        }, IDLE_MS);
        this.idle.unref?.();
    }

    /** Close the connection and tell whoever waits on it. The link stays,
     *  with what was heard: the next connection starts from it. */
    drop(): void {
        if (this.idle) clearTimeout(this.idle);
        this.idle = null;
        const wire = this.wire;
        this.wire = null;
        wire?.close();
        for (const closer of [...this.closers]) closer();
        this.closers.clear();
        this.waiters.clear();
    }
}

const links = new Map<string, SpeakerLink>();

/** Use the unit at `address` over its one connection, opened if need be. */
export async function withSpeaker<T>(
    address: string,
    use: (link: {
        readonly state: () => protocol.SpeakerState;
        readonly ask: (
            requests: readonly protocol.LgRequest[],
            timeoutMs?: number
        ) => Promise<void>;
    }) => Promise<T>
): Promise<T> {
    if (forbiddenAddress(address)) throw forbiddenError();
    let link = links.get(address);
    if (!link) {
        link = new SpeakerLink(address);
        links.set(address, link);
    }
    const held = link;
    held.hold();
    try {
        return await use({
            state: () => held.state,
            ask: (requests, timeoutMs) => held.ask(requests, timeoutMs)
        });
    } finally {
        held.release();
    }
}

/**
 * Hold the unit's connection open and call `changed` whenever it says
 * something new. Resolves when the connection closes or `signal` aborts, for
 * the caller to open it again; rejects only when it could not be opened.
 */
export async function watchSpeaker(
    address: string,
    changed: () => void,
    signal: AbortSignal
): Promise<void> {
    await withSpeaker(address, async (link) => {
        // The first picture, so the watch starts from where the unit is.
        await link.ask(protocol.STATE_REQUESTS);
        const held = links.get(address);
        if (held) await held.watch(changed, signal);
    });
}

/** Close every connection; for tests. */
export function dropSpeakers(): void {
    for (const link of links.values()) link.drop();
    links.clear();
}
