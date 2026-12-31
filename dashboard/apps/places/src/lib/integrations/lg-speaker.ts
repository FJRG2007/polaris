/**
 * LG speakers and soundbars over their local protocol, TCP 9741.
 *
 * Ported from google/python-temescal (Apache-2.0,
 * https://github.com/google/python-temescal), which Home Assistant's
 * `lg_soundbar` integration runs on. Power (`b_powerkey`, `b_powerstatus`), the
 * higher sound-mode numbers and reading each frame whole come from
 * https://github.com/spydey74/ha-lg-soundbar, verified there on a Sound Suite H7.
 *
 * A message is JSON, AES-256-CBC with a fixed key and IV, behind `0x10` and a
 * four-byte big-endian length. The speaker answers each `get` with a message of
 * the same name, and pushes others of its own.
 *
 * Server-only.
 */

import { Socket } from "node:net";
import { DriverError } from "../drivers/contract";
import { createCipheriv, createDecipheriv } from "node:crypto";
import { forbiddenAddress, forbiddenError, guardedLookup } from "./lan-address";

export const LG_SPEAKER_PORT = 9741;

/** The same pair on every unit; published in temescal. */
const KEY = Buffer.from("T^&*J%^7tr~4^%^&I(o%^!jIJ__+a0 k", "latin1");
const IV = Buffer.from("'%^Ur7gy$~t+f)%@", "latin1");

const HEADER = 0x10;
/** Far above the largest answer a speaker gives. */
const MAX_FRAME = 64 * 1024;
const OPEN_MS = 3_000;
/** How long the answers are waited for, and, once the one that matters has
 *  arrived, how long the rest are given. */
const ANSWER_MS = 4_000;
const SETTLE_MS = 800;

export const SPEAKER_INFO = "SPK_LIST_VIEW_INFO";
export const FUNC_INFO = "FUNC_VIEW_INFO";
export const EQ_INFO = "EQ_VIEW_INFO";
export const SETTING_INFO = "SETTING_VIEW_INFO";
export const PRODUCT_INFO = "PRODUCT_INFO";

export interface LgMessage {
    readonly cmd?: "get" | "set";
    readonly msg: string;
    readonly data?: Readonly<Record<string, unknown>>;
}

/** One message as it goes on the wire. */
export function encodeLgFrame(message: LgMessage): Buffer {
    const cipher = createCipheriv("aes-256-cbc", KEY, IV);
    const body = Buffer.concat([cipher.update(JSON.stringify(message), "utf8"), cipher.final()]);
    const head = Buffer.alloc(5);
    head[0] = HEADER;
    head.writeUInt32BE(body.length, 1);
    return Buffer.concat([head, body]);
}

/** Whole messages out of what has arrived, and what is still partial. A body
 *  that does not decrypt to a message is skipped. */
export function readLgFrames(buffer: Buffer): { messages: LgMessage[]; rest: Buffer } {
    const messages: LgMessage[] = [];
    let at = 0;
    while (at < buffer.length) {
        if (buffer[at] !== HEADER) {
            at += 1;
            continue;
        }
        if (buffer.length - at < 5) break;
        const length = buffer.readUInt32BE(at + 1);
        if (length > MAX_FRAME) {
            at += 1;
            continue;
        }
        if (buffer.length - at - 5 < length) break;
        const body = buffer.subarray(at + 5, at + 5 + length);
        at += 5 + length;
        if (length === 0 || length % 16 !== 0) continue;
        try {
            const decipher = createDecipheriv("aes-256-cbc", KEY, IV);
            const text = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
            const parsed = JSON.parse(text) as LgMessage;
            if (parsed && typeof parsed.msg === "string") messages.push(parsed);
        } catch {
            // Not one of ours.
        }
    }
    return { messages, rest: buffer.subarray(at) };
}

/** Every answer's fields, by message name. */
export type LgAnswers = ReadonlyMap<string, Readonly<Record<string, unknown>>>;

/**
 * One short connection: send these, collect the answers until `needed` has
 * arrived and the rest have had a moment. Rejects when nothing listens there or
 * `needed` never came.
 */
export function lgExchange(
    address: string,
    messages: readonly LgMessage[],
    needed: string,
    port = LG_SPEAKER_PORT
): Promise<LgAnswers> {
    if (forbiddenAddress(address)) return Promise.reject(forbiddenError());
    return new Promise((resolve, reject) => {
        const answers = new Map<string, Record<string, unknown>>();
        const wanted = messages.map((message) => message.msg);
        const socket = new Socket();
        let buffer: Buffer = Buffer.alloc(0);
        let timer = setTimeout(() => done(), OPEN_MS);
        let settling = false;
        let over = false;

        const done = (): void => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            socket.destroy();
            if (answers.has(needed)) resolve(answers);
            else
                reject(
                    new DriverError("The speaker did not answer on the network.", "unreachable")
                );
        };
        const wait = (ms: number): void => {
            clearTimeout(timer);
            timer = setTimeout(done, ms);
        };

        socket.on("error", done);
        socket.on("close", done);
        socket.on("data", (chunk: Buffer) => {
            const read = readLgFrames(Buffer.concat([buffer, chunk]));
            buffer = read.rest;
            for (const message of read.messages) {
                if (message.data) {
                    answers.set(message.msg, { ...answers.get(message.msg), ...message.data });
                }
            }
            if (wanted.every((name) => answers.has(name))) done();
            else if (!settling && answers.has(needed)) {
                settling = true;
                wait(SETTLE_MS);
            }
        });
        socket.connect({ host: address, port, lookup: guardedLookup }, () => {
            wait(ANSWER_MS);
            for (const message of messages) socket.write(encodeLgFrame(message));
        });
    });
}

/** A connection held to a speaker: what it says arrives on it, asked or not. */
export interface LgHold {
    send(messages: readonly LgMessage[]): void;
    close(): void;
}

/** How long a held connection may be quiet before TCP is asked whether it is
 *  still there. */
const KEEPALIVE_MS = 30_000;

/**
 * Open a connection and keep it (`temescal.listen`): `heard` takes every
 * message, `closed` is told once when the connection is gone.
 */
export function holdLg(
    address: string,
    heard: (message: LgMessage) => void,
    closed: () => void,
    port = LG_SPEAKER_PORT
): Promise<LgHold> {
    if (forbiddenAddress(address)) return Promise.reject(forbiddenError());
    return new Promise((resolve, reject) => {
        const socket = new Socket();
        let buffer: Buffer = Buffer.alloc(0);
        const gone = () =>
            new DriverError("The speaker did not answer on the network.", "unreachable");
        const timer = setTimeout(() => socket.destroy(), OPEN_MS);
        socket.on("error", () => socket.destroy());
        socket.on("close", () => {
            clearTimeout(timer);
            reject(gone());
            closed();
        });
        socket.on("data", (chunk: Buffer) => {
            const read = readLgFrames(Buffer.concat([buffer, chunk]));
            buffer = read.rest;
            for (const message of read.messages) heard(message);
        });
        socket.connect({ host: address, port, lookup: guardedLookup }, () => {
            clearTimeout(timer);
            socket.setKeepAlive(true, KEEPALIVE_MS);
            resolve({
                send(messages) {
                    if (socket.destroyed) throw gone();
                    for (const message of messages) socket.write(encodeLgFrame(message));
                },
                close: () => socket.destroy()
            });
        });
    });
}

