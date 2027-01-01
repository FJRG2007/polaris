/**
 * Just enough of the X11 protocol, spoken over the display's own socket: which
 * windows are on screen and whose, their pixels, XTEST input, and XInput's raw
 * events, which name the device each input came from - so the person's is told
 * apart from the XTEST device Polar presses with. Nothing to compile or install.
 *
 * Layouts: the X11 core protocol, XTEST, SHAPE and XInput 2.2 (`xorgproto`).
 */

import { join } from "node:path";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";

const pad = (length: number) => (4 - (length % 4)) % 4;

/** `:0`, `:99.0`, `unix:1`; null for a display that is not a local socket. */
export function displayNumber(display: string): number | null {
    const match = /^(?:unix)?:(\d+)(?:\.\d+)?$/.exec(display.trim());
    return match ? Number(match[1]) : null;
}

/** The MIT cookie of a display from the bytes of an Xauthority file. */
export function cookieFor(file: Buffer, display: number): { name: Buffer; data: Buffer; } | null {
    let at = 0;
    const field = () => {
        const length = file.readUInt16BE(at);
        const value = file.subarray(at + 2, at + 2 + length);
        at += 2 + length;
        return value;
    };
    while (at + 2 <= file.length) {
        at += 2;
        field();
        const number = field().toString("latin1");
        const name = field();
        const data = field();
        if ((number === "" || number === String(display)) && name.toString("latin1") === "MIT-MAGIC-COOKIE-1") return { name, data };
    }
    return null;
}

export interface XWindowGeometry {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

interface Waiting {
    readonly resolve: (reply: Buffer) => void;
    readonly reject: (error: Error) => void;
}

/** One raw input event: what it was, its key or button, and the device behind it. */
export interface RawInput {
    readonly type: number;
    readonly detail: number;
    readonly source: number;
    readonly repeat: boolean;
}

export const RAW_KEY_PRESS = 13;
export const RAW_BUTTON_PRESS = 15;
export const RAW_MOTION = 17;

export class X11 {
    root = 0;
    screenWidth = 0;
    screenHeight = 0;
    minKeycode = 8;
    maxKeycode = 255;
    onRaw: (event: RawInput) => void = () => undefined;
    onClose: () => void = () => undefined;

    #socket: Socket;
    #buffer: Buffer = Buffer.alloc(0);
    #sequence = 0;
    #waiting = new Map<number, Waiting>();
    #setup: ((reply: Buffer) => void) | null = null;
    #atoms = new Map<string, Promise<number>>();
    #extensions = new Map<string, Promise<number | null>>();

    private constructor(socket: Socket) {
        this.#socket = socket;
        socket.on("data", (chunk) => {
            this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
            this.#read();
        });
        socket.on("error", () => undefined);
        socket.on("close", () => {
            for (const entry of this.#waiting.values()) entry.reject(new Error("the display closed"));
            this.#waiting.clear();
            this.onClose();
        });
    }

    static async open(display = process.env["DISPLAY"] ?? ""): Promise<X11> {
        const number = displayNumber(display);
        if (number === null) throw new Error("no local display");
        const socket = connect({ path: `/tmp/.X11-unix/X${number}` });
        await new Promise<void>((resolve, reject) => {
            socket.once("connect", () => resolve());
            socket.once("error", reject);
        });
        const x = new X11(socket);
        let cookie: ReturnType<typeof cookieFor> = null;
        try {
            cookie = cookieFor(readFileSync(process.env["XAUTHORITY"] ?? join(homedir(), ".Xauthority")), number);
        } catch {
            // A display that asks for no cookie.
        }
        await x.#handshake(cookie);
        return x;
    }

    close(): void {
        this.#socket.destroy();
    }

    #handshake(cookie: { name: Buffer; data: Buffer; } | null): Promise<void> {
        const name = cookie?.name ?? Buffer.alloc(0);
        const data = cookie?.data ?? Buffer.alloc(0);
        const head = Buffer.alloc(12);
        head.write("l", 0, "latin1");
        head.writeUInt16LE(11, 2);
        head.writeUInt16LE(name.length, 6);
        head.writeUInt16LE(data.length, 8);
        return new Promise((resolve, reject) => {
            const closed = () => reject(new Error("the display refused the connection"));
            this.#socket.once("close", closed);
            this.#setup = (reply) => {
                this.#socket.off("close", closed);
                if (reply[0] !== 1) return reject(new Error("the display refused the connection"));
                const body = reply.subarray(8);
                const vendor = body.readUInt16LE(16);
                const formats = body.readUInt8(21);
                this.minKeycode = body.readUInt8(26);
                this.maxKeycode = body.readUInt8(27);
                const screen = 32 + vendor + pad(vendor) + formats * 8;
                this.root = body.readUInt32LE(screen);
                this.screenWidth = body.readUInt16LE(screen + 20);
                this.screenHeight = body.readUInt16LE(screen + 22);
                resolve();
            };
            this.#socket.write(Buffer.concat([head, name, Buffer.alloc(pad(name.length)), data, Buffer.alloc(pad(data.length))]));
        });
    }

    #read(): void {
        for (;;) {
            if (this.#setup) {
                if (this.#buffer.length < 8) return;
                const length = 8 + this.#buffer.readUInt16LE(6) * 4;
                if (this.#buffer.length < length) return;
                const reply = this.#buffer.subarray(0, length);
                this.#buffer = this.#buffer.subarray(length);
                const setup = this.#setup;
                this.#setup = null;
                setup(reply);
                continue;
            }
            if (this.#buffer.length < 32) return;
            const type = this.#buffer[0]!;
            const generic = (type & 0x7f) === 35;
            const length = 32 + (type === 1 || generic ? this.#buffer.readUInt32LE(4) * 4 : 0);
            if (this.#buffer.length < length) return;
            const packet = Buffer.from(this.#buffer.subarray(0, length));
            this.#buffer = this.#buffer.subarray(length);
            if (type === 0 || type === 1) {
                const sequence = packet.readUInt16LE(2);
                const entry = this.#waiting.get(sequence);
                if (!entry) continue;
                this.#waiting.delete(sequence);
                if (type === 1) entry.resolve(packet);
                else entry.reject(new Error(`X error ${packet[1]}`));
            } else if (generic && length >= 28) {
                const event = packet.readUInt16LE(8);
                if (event === RAW_KEY_PRESS || event === RAW_BUTTON_PRESS || event === RAW_MOTION)
                    this.onRaw({ type: event, detail: packet.readUInt32LE(16), source: packet.readUInt16LE(20), repeat: (packet.readUInt32LE(24) & 0x10000) !== 0 });
            }
        }
    }

    /** A request whose length field is filled in from its size. */
    #send(request: Buffer): number {
        request.writeUInt16LE(request.length / 4, 2);
        this.#sequence = (this.#sequence + 1) & 0xffff;
        this.#socket.write(request);
        return this.#sequence;
    }

    #ask(request: Buffer): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            if (this.#socket.destroyed) return reject(new Error("the display closed"));
            this.#waiting.set(this.#send(request), { resolve, reject });
        });
    }

    /** opcode, the header's spare byte, then 32-bit words. */
    #words(opcode: number, data: number, ...values: number[]): Buffer {
        const request = Buffer.alloc(4 + values.length * 4);
        request.writeUInt8(opcode, 0);
        request.writeUInt8(data, 1);
        values.forEach((value, index) => request.writeUInt32LE(value >>> 0, 4 + index * 4));
        return request;
    }

    #named(opcode: number, name: string): Buffer {
        const length = Buffer.byteLength(name, "latin1");
        const request = Buffer.alloc(8 + length + pad(length));
        request.writeUInt8(opcode, 0);
        request.writeUInt16LE(length, 4);
        request.write(name, 8, "latin1");
        return request;
    }

    atom(name: string): Promise<number> {
        let known = this.#atoms.get(name);
        if (!known) {
            known = this.#ask(this.#named(16, name)).then((reply) => reply.readUInt32LE(8));
            this.#atoms.set(name, known);
        }
        return known;
    }

    /** The major opcode of an extension, or null when the display has none. */
    extension(name: string): Promise<number | null> {
        let known = this.#extensions.get(name);
        if (!known) {
            known = this.#ask(this.#named(98, name)).then((reply) => (reply[8] ? reply[9]! : null));
            this.#extensions.set(name, known);
        }
        return known;
    }

    /** A property's bytes; null when the window has none or is gone. */
    async property(window: number, name: string): Promise<Buffer | null> {
        const atom = await this.atom(name);
        const reply = await this.#ask(this.#words(20, 0, window, atom, 0, 0, 4096)).catch(() => null);
        if (!reply || reply.readUInt32LE(8) === 0) return null;
        const bytes = reply.readUInt32LE(16) * (reply[1]! / 8);
        return reply.subarray(32, 32 + bytes);
    }

    async cardinals(window: number, name: string): Promise<number[]> {
        const data = await this.property(window, name);
        return data ? Array.from({ length: data.length / 4 }, (_, index) => data.readUInt32LE(index * 4)) : [];
    }

    /** Bottom to top. */
    async children(window: number): Promise<number[]> {
        const reply = await this.#ask(this.#words(15, 0, window)).catch(() => null);
        if (!reply) return [];
        return Array.from({ length: reply.readUInt16LE(16) }, (_, index) => reply.readUInt32LE(32 + index * 4));
    }

    /** Mapped, and one that draws. */
    async viewable(window: number): Promise<boolean> {
        const reply = await this.#ask(this.#words(3, 0, window)).catch(() => null);
        return reply !== null && reply[26] === 2 && reply.readUInt16LE(12) === 1;
    }

    /** Where a window is on the root, its border included. */
    async geometry(window: number): Promise<XWindowGeometry | null> {
        const reply = await this.#ask(this.#words(14, 0, window)).catch(() => null);
        if (!reply) return null;
        const border = reply.readUInt16LE(20);
        return {
            // Every window asked about is the root's child, so these are its coordinates.
            x: reply.readInt16LE(12),
            y: reply.readInt16LE(14),
            width: reply.readUInt16LE(16) + border * 2,
            height: reply.readUInt16LE(18) + border * 2
        };
    }

    async pointer(): Promise<{ x: number; y: number; }> {
        const reply = await this.#ask(this.#words(38, 0, this.root));
        return { x: reply.readInt16LE(16), y: reply.readInt16LE(18) };
    }

    async inputFocus(): Promise<number> {
        return (await this.#ask(this.#words(43, 0))).readUInt32LE(8);
    }

    /** Ask the window manager to bring a window to the front. */
    async activate(window: number): Promise<void> {
        const active = await this.atom("_NET_ACTIVE_WINDOW");
        const request = Buffer.alloc(44);
        request.writeUInt8(25, 0);
        request.writeUInt32LE(this.root, 4);
        // SubstructureRedirect | SubstructureNotify.
        request.writeUInt32LE(0x180000, 8);
        request.writeUInt8(33, 12);
        request.writeUInt8(32, 13);
        request.writeUInt32LE(window, 16);
        request.writeUInt32LE(active, 20);
        // From a pager: the window manager does as asked.
        request.writeUInt32LE(2, 24);
        this.#send(request);
    }

    /** The pixels of part of the screen, BGRA with the spare byte as it came. */
    async image(area: XWindowGeometry): Promise<Buffer> {
        const request = this.#words(73, 2, this.root, 0, 0, 0xffffffff);
        request.writeInt16LE(area.x, 8);
        request.writeInt16LE(area.y, 10);
        request.writeUInt16LE(area.width, 12);
        request.writeUInt16LE(area.height, 14);
        const reply = await this.#ask(request);
        const data = reply.subarray(32);
        if (data.length < area.width * area.height * 4) throw new Error("the display's colors are not 32 bits a pixel");
        return data;
    }

    /** Clicks pass through it: its input shape is empty. */
    async clickThrough(window: number): Promise<boolean> {
        const shape = await this.extension("SHAPE");
        if (shape === null) return false;
        // Minor 8, GetRectangles, of the input kind (2).
        const request = this.#words(shape, 8, window, 2);
        const reply = await this.#ask(request).catch(() => null);
        return reply !== null && reply.readUInt32LE(8) === 0;
    }

    /** One XTEST event: 2/3 key down/up, 4/5 button down/up, 6 pointer to x,y. */
    async fake(type: number, detail: number, x = 0, y = 0): Promise<void> {
        const xtest = await this.extension("XTEST");
        if (xtest === null) throw new Error("the display takes no test input");
        const request = Buffer.alloc(36);
        request.writeUInt8(xtest, 0);
        request.writeUInt8(2, 1);
        request.writeUInt8(type, 4);
        request.writeUInt8(detail, 5);
        if (type === 6) {
            request.writeUInt32LE(this.root, 12);
            request.writeInt16LE(x, 24);
            request.writeInt16LE(y, 26);
        }
        this.#send(request);
    }

    /** Wait until the display has done everything sent so far. */
    async sync(): Promise<void> {
        await this.inputFocus();
    }

    /** The keysyms of every keycode, in order, `per` of them each. */
    async keyboard(): Promise<{ per: number; keysyms: number[]; }> {
        const request = Buffer.alloc(8);
        request.writeUInt8(101, 0);
        request.writeUInt8(this.minKeycode, 4);
        request.writeUInt8(this.maxKeycode - this.minKeycode + 1, 5);
        const reply = await this.#ask(request);
        const total = reply.readUInt32LE(4);
        return { per: reply[1]!, keysyms: Array.from({ length: total }, (_, index) => reply.readUInt32LE(32 + index * 4)) };
    }

    /** Give a keycode a symbol, plain and shifted; 0 takes it away. */
    mapKey(keycode: number, keysym: number): void {
        const request = Buffer.alloc(16);
        request.writeUInt8(100, 0);
        request.writeUInt8(1, 1);
        request.writeUInt8(keycode, 4);
        request.writeUInt8(2, 5);
        request.writeUInt32LE(keysym, 8);
        request.writeUInt32LE(keysym, 12);
        this.#send(request);
    }

    /** Hear the raw input of every device, and return the ids of XTEST's. */
    async watchInput(): Promise<ReadonlySet<number>> {
        const xi = await this.extension("XInputExtension");
        if (xi === null) throw new Error("the display has no XInput");
        // XIQueryVersion 2.2, before anything else of XInput 2 is asked.
        const version = Buffer.alloc(8);
        version.writeUInt8(xi, 0);
        version.writeUInt8(47, 1);
        version.writeUInt16LE(2, 4);
        version.writeUInt16LE(2, 6);
        await this.#ask(version);

        const devices = await this.#ask(this.#words(xi, 48, 0));
        const injected = new Set<number>();
        let at = 32;
        for (let index = 0; index < devices.readUInt16LE(8); index += 1) {
            const id = devices.readUInt16LE(at);
            const classes = devices.readUInt16LE(at + 6);
            const length = devices.readUInt16LE(at + 8);
            if (devices.toString("latin1", at + 12, at + 12 + length).includes("XTEST")) injected.add(id);
            at += 12 + length + pad(length);
            for (let each = 0; each < classes; each += 1) at += devices.readUInt16LE(at + 2) * 4;
        }

        // XISelectEvents on the root, for all master devices.
        const select = Buffer.alloc(20);
        select.writeUInt8(xi, 0);
        select.writeUInt8(46, 1);
        select.writeUInt32LE(this.root, 4);
        select.writeUInt16LE(1, 8);
        select.writeUInt16LE(1, 12);
        select.writeUInt16LE(1, 14);
        select.writeUInt32LE((1 << RAW_KEY_PRESS) | (1 << RAW_BUTTON_PRESS) | (1 << RAW_MOTION), 16);
        this.#send(select);
        return injected;
    }
}
