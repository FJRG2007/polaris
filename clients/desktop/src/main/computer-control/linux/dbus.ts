/**
 * Just enough of D-Bus to call a method and read its answer, over a unix socket
 * with EXTERNAL authentication, little endian. Nothing to compile or install.
 *
 * Layout: the D-Bus specification, "Message Protocol".
 */

import { connect, type Socket } from "node:net";

const ALIGNMENT: Readonly<Record<string, number>> = { y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, a: 4, "(": 8, "{": 8, v: 1 };

/** The first complete type of a signature. */
export function firstType(signature: string): string {
    if (signature[0] === "a") return `a${firstType(signature.slice(1))}`;
    if (signature[0] !== "(" && signature[0] !== "{") return signature[0] ?? "";
    let depth = 0;
    for (let at = 0; at < signature.length; at += 1) {
        if (signature[at] === "(" || signature[at] === "{") depth += 1;
        else if (signature[at] === ")" || signature[at] === "}") depth -= 1;
        if (depth === 0) return signature.slice(0, at + 1);
    }
    throw new Error("an unfinished signature");
}

export function splitSignature(signature: string): string[] {
    const types: string[] = [];
    for (let rest = signature; rest; rest = rest.slice(types.at(-1)!.length)) types.push(firstType(rest));
    return types;
}

export class Writer {
    #bytes: number[] = [];

    get length(): number {
        return this.#bytes.length;
    }

    align(to: number): void {
        while (this.#bytes.length % to) this.#bytes.push(0);
    }

    #number(value: number, size: number): void {
        this.align(size);
        const bytes = Buffer.alloc(size);
        if (size === 2) bytes.writeUInt16LE(value & 0xffff);
        else bytes.writeUInt32LE(value >>> 0);
        this.#bytes.push(...bytes);
    }

    write(type: string, value: unknown): void {
        const code = type[0]!;
        if (code === "y") this.#bytes.push(value as number);
        else if (code === "b") this.#number(value ? 1 : 0, 4);
        else if (code === "n" || code === "q") this.#number(value as number, 2);
        else if (code === "i" || code === "u") this.#number(value as number, 4);
        else if (code === "s" || code === "o") {
            const text = Buffer.from(value as string, "utf8");
            this.#number(text.length, 4);
            this.#bytes.push(...text, 0);
        } else if (code === "g") {
            const text = Buffer.from(value as string, "latin1");
            this.#bytes.push(text.length, ...text, 0);
        } else if (code === "v") {
            const variant = value as { type: string; value: unknown; };
            this.write("g", variant.type);
            this.write(variant.type, variant.value);
        } else if (code === "a") {
            const inner = type.slice(1);
            this.#number(0, 4);
            const sizeAt = this.#bytes.length - 4;
            this.align(ALIGNMENT[inner[0]!]!);
            const start = this.#bytes.length;
            for (const item of value as unknown[]) this.write(inner, item);
            const size = Buffer.alloc(4);
            size.writeUInt32LE(this.#bytes.length - start);
            this.#bytes.splice(sizeAt, 4, ...size);
        } else if (code === "(" || code === "{") {
            this.align(8);
            splitSignature(type.slice(1, -1)).forEach((each, index) => this.write(each, (value as unknown[])[index]));
        } else throw new Error(`D-Bus type ${type} is not written`);
    }

    done(): Buffer {
        return Buffer.from(this.#bytes);
    }
}

export class Reader {
    at = 0;

    constructor(private readonly data: Buffer) {}

    align(to: number): void {
        this.at += (to - (this.at % to)) % to;
    }

    #take(size: number): number {
        this.align(size);
        const start = this.at;
        this.at += size;
        return start;
    }

    #text(length: number): string {
        const text = this.data.toString("utf8", this.at, this.at + length);
        this.at += length + 1;
        return text;
    }

    read(type: string): unknown {
        const code = type[0]!;
        if (code === "y") return this.data[this.at++];
        if (code === "b") return this.data.readUInt32LE(this.#take(4)) !== 0;
        if (code === "n") return this.data.readInt16LE(this.#take(2));
        if (code === "q") return this.data.readUInt16LE(this.#take(2));
        if (code === "i") return this.data.readInt32LE(this.#take(4));
        if (code === "u" || code === "h") return this.data.readUInt32LE(this.#take(4));
        if (code === "x" || code === "t") return Number(this.data.readBigInt64LE(this.#take(8)));
        if (code === "d") return this.data.readDoubleLE(this.#take(8));
        if (code === "s" || code === "o") return this.#text(this.data.readUInt32LE(this.#take(4)));
        if (code === "g") return this.#text(this.data[this.at++]!);
        if (code === "v") return this.read(this.read("g") as string);
        if (code === "a") {
            const inner = type.slice(1);
            const length = this.data.readUInt32LE(this.#take(4));
            this.align(ALIGNMENT[inner[0]!]!);
            const end = this.at + length;
            const items: unknown[] = [];
            while (this.at < end) items.push(this.read(inner));
            return items;
        }
        if (code === "(" || code === "{") {
            this.align(8);
            return splitSignature(type.slice(1, -1)).map((each) => this.read(each));
        }
        throw new Error(`D-Bus type ${type} is not read`);
    }
}

/** The socket of a bus address: `unix:path=...` or `unix:abstract=...`. */
export function socketPath(address: string): string | null {
    for (const each of address.split(";")) {
        if (!each.startsWith("unix:")) continue;
        const keys = new Map(each.slice(5).split(",").map((pair) => pair.split("=") as [string, string]));
        const path = keys.get("path");
        if (path) return decodeURIComponent(path);
        const abstract = keys.get("abstract");
        if (abstract) return `\0${decodeURIComponent(abstract)}`;
    }
    return null;
}

export interface Call {
    readonly destination: string;
    readonly path: string;
    readonly interface: string;
    readonly member: string;
    readonly signature?: string;
    readonly body?: readonly unknown[];
}

export function callMessage(serial: number, call: Call): Buffer {
    const body = new Writer();
    splitSignature(call.signature ?? "").forEach((type, index) => body.write(type, call.body![index]));
    const fields: [number, { type: string; value: unknown; }][] = [
        [1, { type: "o", value: call.path }],
        [2, { type: "s", value: call.interface }],
        [3, { type: "s", value: call.member }],
        [6, { type: "s", value: call.destination }]
    ];
    if (call.signature) fields.push([8, { type: "g", value: call.signature }]);
    const head = new Writer();
    for (const value of [0x6c, 1, 0, 1]) head.write("y", value);
    head.write("u", body.length);
    head.write("u", serial);
    head.write("a(yv)", fields);
    head.align(8);
    return Buffer.concat([head.done(), body.done()]);
}

const CALL_TIMEOUT_MS = 2_000;

export class Bus {
    #buffer: Buffer = Buffer.alloc(0);
    #serial = 0;
    #waiting = new Map<number, { resolve: (body: unknown[]) => void; reject: (error: Error) => void; timer: NodeJS.Timeout; }>();

    private constructor(private readonly socket: Socket) {
        socket.on("error", () => undefined);
        socket.on("close", () => {
            for (const entry of this.#waiting.values()) {
                clearTimeout(entry.timer);
                entry.reject(new Error("the bus closed"));
            }
            this.#waiting.clear();
        });
    }

    get open(): boolean {
        return !this.socket.destroyed;
    }

    static async open(address: string): Promise<Bus> {
        const path = socketPath(address);
        if (!path) throw new Error("no unix bus address");
        const socket = connect({ path });
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("the bus did not answer")), CALL_TIMEOUT_MS);
            socket.once("error", reject);
            socket.once("connect", () => {
                const uid = Buffer.from(String(process.getuid?.() ?? 0), "latin1").toString("hex");
                socket.write(`\0AUTH EXTERNAL ${uid}\r\n`);
            });
            socket.once("data", (data) => {
                clearTimeout(timer);
                if (data.toString("latin1").startsWith("OK ")) resolve();
                else reject(new Error("the bus refused us"));
            });
        });
        socket.write("BEGIN\r\n");
        const bus = new Bus(socket);
        socket.on("data", (chunk) => {
            bus.#buffer = bus.#buffer.length ? Buffer.concat([bus.#buffer, chunk]) : chunk;
            bus.#read();
        });
        await bus.call({ destination: "org.freedesktop.DBus", path: "/org/freedesktop/DBus", interface: "org.freedesktop.DBus", member: "Hello" });
        return bus;
    }

    /** The answer's values, in order. */
    call(call: Call): Promise<unknown[]> {
        return new Promise((resolve, reject) => {
            if (this.socket.destroyed) return reject(new Error("the bus closed"));
            const serial = ++this.#serial;
            const timer = setTimeout(() => {
                this.#waiting.delete(serial);
                reject(new Error(`${call.member} did not answer`));
            }, CALL_TIMEOUT_MS);
            this.#waiting.set(serial, { resolve, reject, timer });
            this.socket.write(callMessage(serial, call));
        });
    }

    #read(): void {
        while (this.#buffer.length >= 16) {
            const bodyLength = this.#buffer.readUInt32LE(4);
            const fieldsLength = this.#buffer.readUInt32LE(12);
            const headLength = 16 + fieldsLength + ((8 - (fieldsLength % 8)) % 8);
            const total = headLength + bodyLength;
            if (this.#buffer.length < total) return;
            const message = this.#buffer.subarray(0, total);
            this.#buffer = this.#buffer.subarray(total);
            // A big-endian message would come from another machine; none does.
            if (message[0] !== 0x6c || (message[1] !== 2 && message[1] !== 3)) continue;
            const head = new Reader(message);
            head.at = 12;
            const fields = new Map((head.read("a(yv)") as [number, unknown][]).map(([code, value]) => [code, value]));
            const entry = this.#waiting.get(fields.get(5) as number);
            if (!entry) continue;
            this.#waiting.delete(fields.get(5) as number);
            clearTimeout(entry.timer);
            if (message[1] === 3) {
                entry.reject(new Error(String(fields.get(4))));
                continue;
            }
            const body = new Reader(message.subarray(headLength));
            entry.resolve(splitSignature((fields.get(8) as string | undefined) ?? "").map((type) => body.read(type)));
        }
    }

    close(): void {
        this.socket.destroy();
    }
}
