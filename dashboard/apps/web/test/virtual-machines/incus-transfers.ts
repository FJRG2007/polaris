/**
 * The half of the stand-in that sends and receives machines: an operation with
 * a secret for each of its WebSockets, a disk sent in binary messages that ends
 * with an empty text one, and an answer on the control socket. The order and
 * the kinds of message are Incus's; what they carry is made up.
 */

import { createHash } from "node:crypto";
import type { Duplex } from "node:stream";
import type { IncomingMessage } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";

/** How a test makes a transfer go wrong. */
export type Trouble =
    /** The receiving server says no once everything is there. */
    | "refusedAtTheEnd"
    /** The connection of the disk breaks half way. */
    | "cutHalfWay"
    | null;

interface Transfer {
    readonly secrets: Record<string, string>;
    readonly sockets: Map<string, WebSocket>;
    readonly outcome: Promise<string | null>;
    open(name: string, socket: WebSocket): void;
    end(failure: string | null): void;
}

export interface MovableMachine extends Record<string, unknown> {
    name: string;
    status: string;
    /** Its disk, in a stand-in: every byte derived from this. */
    disk?: string;
}

const CHUNK = 256 * 1024;

/** A disk of `chunks` messages that never repeat, so a lost or swapped one shows. */
function piece(disk: string, at: number): Buffer {
    return Buffer.alloc(CHUNK, createHash("sha256").update(`${disk}:${at}`).digest());
}

export function transfers(options: { chunks: () => number; trouble: () => Trouble; slow: () => boolean }) {
    const running = new Map<string, Transfer>();
    const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false });

    function begin(id: string, names: readonly string[], opened: (transfer: Transfer) => void): Transfer {
        let end: (failure: string | null) => void = () => {};
        const outcome = new Promise<string | null>((resolve) => (end = resolve));
        const transfer: Transfer = {
            secrets: Object.fromEntries(names.map((name) => [name, createHash("sha256").update(`${id}${name}`).digest("hex")])),
            sockets: new Map(),
            outcome,
            end,
            open(name, socket) {
                transfer.sockets.set(name, socket);
                socket.on("error", () => {});
                // Nothing may arrive before there is somebody to read it.
                socket.pause();
                if (transfer.sockets.size < names.length) return;
                opened(transfer);
                transfer.sockets.forEach((one) => one.resume());
            }
        };
        void outcome.then(() => transfer.sockets.forEach((socket) => socket.close()));
        running.set(id, transfer);
        return transfer;
    }

    return {
        running,
        /** Send this machine. A live one is paused before the last of it goes, and runs again if it did not arrive. */
        send(id: string, machine: MovableMachine, live: boolean): Transfer {
            const sending = begin(id, live ? ["control", "filesystem", "state"] : ["control", "filesystem"], (transfer) => {
                const [control, disk] = [transfer.sockets.get("control")!, transfer.sockets.get("filesystem")!];
                control.on("message", (data: Buffer) => {
                    const answer = data.toString();
                    transfer.end(answer === "done" ? null : "the target refused");
                });
                for (const socket of transfer.sockets.values()) socket.on("close", () => transfer.end("cut off"));
                control.send(JSON.stringify({ disk: machine.disk ?? machine.name, addresses: machine.addresses }));
                transfer.sockets.get("state")?.send(Buffer.from("memory"));
                for (let at = 0; at < options.chunks(); at += 1) {
                    if (options.trouble() === "cutHalfWay" && at === Math.floor(options.chunks() / 2)) return disk.terminate();
                    disk.send(piece(machine.disk ?? machine.name, at));
                }
                if (live) machine.status = "Frozen";
                disk.send("");
            });
            void sending.outcome.then((failure) => failure && live && (machine.status = "Running"));
            return sending;
        },
        /** Receive one; `arrived` puts it in place. */
        receive(id: string, live: boolean, arrived: (disk: string, addresses?: object[]) => void): Transfer {
            return begin(id, live ? ["control", "filesystem", "state"] : ["control", "filesystem"], (transfer) => {
                const [control, disk] = [transfer.sockets.get("control")!, transfer.sockets.get("filesystem")!];
                let name: string | null = null;
                // What it answers at is set inside it, so it arrives with it.
                let addresses: object[] | undefined;
                let count = 0;
                let whole = true;
                control.on("message", (data: Buffer) => ({ disk: name, addresses } = JSON.parse(data.toString()) as { disk: string; addresses?: object[] }));
                for (const socket of transfer.sockets.values()) socket.on("close", () => transfer.end("cut off"));
                disk.on("message", (data: Buffer, binary: boolean) => {
                    if (binary) {
                        if (name === null || !data.equals(piece(name, count))) whole = false;
                        count += 1;
                        if (options.slow() && count % 8 === 0) {
                            disk.pause();
                            setTimeout(() => disk.resume(), 1);
                        }
                        return;
                    }
                    const good = whole && count === options.chunks() && options.trouble() !== "refusedAtTheEnd";
                    if (good) arrived(name!, addresses);
                    control.send(good ? "done" : "no");
                    transfer.end(good ? null : "the disk is not whole");
                });
            });
        },
        upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
            const url = new URL(req.url ?? "/", "https://incus");
            const transfer = running.get(url.pathname.split("/")[3] ?? "");
            const found = transfer && Object.entries(transfer.secrets).find(([, secret]) => secret === url.searchParams.get("secret"));
            if (!transfer || !found) return void socket.destroy();
            sockets.handleUpgrade(req, socket, head, (opened) => transfer.open(found[0], opened));
        }
    };
}
