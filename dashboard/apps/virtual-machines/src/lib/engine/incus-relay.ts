/**
 * The streams of a machine on its way from one Incus server to another, carried
 * through Polaris: the two servers never have to reach each other, open a port
 * or trust each other, because each already trusts Polaris.
 *
 * Messages are passed on whole and as the kind they came as: Incus ends one
 * part of a transfer with an empty text message among binary ones. Reading
 * stops while the other side is behind, so memory stays bounded whatever the
 * size of the machine.
 *
 * Server-only.
 */

import WebSocket from "ws";
import { EngineError } from "./types";
import { openTls, type Connect, type TransportIdentity } from "./incus-transport";

/** What waits to be written to one side before reading from the other stops. */
const HIGH_WATER = 8 * 1024 * 1024;
const LOW_WATER = 2 * 1024 * 1024;
/** One message: Incus writes at most a few MiB at a time. */
const MAX_MESSAGE = 64 * 1024 * 1024;
const OPEN_TIMEOUT_MS = 15_000;

/** One operation's socket on an Incus server, over its own checked TLS session. */
export async function operationSocket(connect: Connect, identity: TransportIdentity, path: string): Promise<WebSocket> {
    const { socket } = await openTls(connect, identity);
    return new Promise((resolve, reject) => {
        const opened = new WebSocket(`ws://incus${path}`, {
            createConnection: () => socket,
            perMessageDeflate: false,
            skipUTF8Validation: true,
            maxPayload: MAX_MESSAGE,
            handshakeTimeout: OPEN_TIMEOUT_MS
        });
        // Nothing that arrives with the handshake may be lost before it is relayed.
        opened.once("open", () => {
            opened.pause();
            resolve(opened);
        });
        opened.on("error", (error) => {
            socket.destroy();
            reject(new EngineError("unreachable", error.message));
        });
    });
}

/** Pass everything between the two, both ways, until both have ended. */
export function relay(one: WebSocket, other: WebSocket, onBytes: (count: number) => void): Promise<void> {
    return new Promise((resolve) => {
        let left = 2;
        const forward = (from: WebSocket, to: WebSocket) => {
            from.on("message", (data: Buffer, binary: boolean) => {
                if (to.readyState !== WebSocket.OPEN) return;
                onBytes(data.length);
                to.send(data, { binary }, () => {
                    if (from.isPaused && to.bufferedAmount < LOW_WATER) from.resume();
                });
                if (to.bufferedAmount > HIGH_WATER) from.pause();
            });
            // Every message was handed over by now; closing the other side
            // writes what still waits there before it ends.
            from.once("close", () => {
                if (to.isPaused) to.resume();
                to.close();
                left -= 1;
                if (left === 0) resolve();
            });
        };
        forward(one, other);
        forward(other, one);
        one.resume();
        other.resume();
    });
}
