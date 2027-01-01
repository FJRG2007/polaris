/**
 * Asking the dish. It serves gRPC at 192.168.100.1:9200 and the same service as
 * gRPC-Web at :9201, both without a login, to anything that can reach that
 * address (the Starlink router's own LAN, and what it routes). A unary gRPC call
 * is one length-prefixed message each way, so both are done with what Node
 * ships: `node:http2` for the native port, `fetch` for the web one. No gRPC
 * library, no reflection: the two requests Polaris makes are fixed.
 *
 * The address is fixed in the dish's firmware, never taken from input.
 */

import * as http2 from "node:http2";

export const DISH_HOST = "192.168.100.1";
const GRPC_PORT = 9200;
const WEB_PORT = 9201;
const PATH = "/SpaceX.API.Device.Device/Handle";
/** A dish that is there answers in well under a second; one that is not drops the packets. */
const TIMEOUT_MS = 4000;
/** A reply bigger than this is not the dish (the history is about 40 KiB). */
const MAX_BYTES = 4 * 1024 * 1024;

export class DishCallError extends Error {}

export function frame(message: Uint8Array): Uint8Array {
    const out = new Uint8Array(5 + message.length);
    new DataView(out.buffer).setUint32(1, message.length);
    out.set(message, 5);
    return out;
}

/** The first data message of a reply, and the status its trailers carry (null if it sent none). */
export function unframe(reply: Uint8Array): { message: Uint8Array | null; status: number | null } {
    let message: Uint8Array | null = null;
    let status: number | null = null;
    for (let at = 0; at + 5 <= reply.length; ) {
        const length = new DataView(reply.buffer, reply.byteOffset + at + 1, 4).getUint32(0);
        const end = at + 5 + length;
        if (end > reply.length) throw new DishCallError("truncated reply");
        const part = reply.subarray(at + 5, end);
        if (((reply[at] ?? 0) & 0x80) !== 0) {
            const code = /grpc-status:\s*(\d+)/i.exec(new TextDecoder().decode(part));
            if (code) status = Number(code[1]);
        } else if (message === null) message = part;
        at = end;
    }
    return { message, status };
}

export function answer(reply: Uint8Array, trailerStatus: number | null): Uint8Array {
    const { message, status } = unframe(reply);
    const code = trailerStatus ?? status;
    if (code !== null && code !== 0) throw new DishCallError(`grpc status ${code}`);
    if (message === null) throw new DishCallError("empty reply");
    return message;
}

function overHttp2(request: Uint8Array, host: string): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
        const session = http2.connect(`http://${host}:${GRPC_PORT}`);
        const chunks: Buffer[] = [];
        let size = 0;
        let trailerStatus: number | null = null;
        const finish = (error: Error | null, value?: Uint8Array) => {
            clearTimeout(timer);
            session.destroy();
            if (error) reject(error);
            else resolve(value as Uint8Array);
        };
        const timer = setTimeout(() => finish(new DishCallError("timed out")), TIMEOUT_MS);
        session.on("error", (error) => finish(error));
        const stream = session.request({
            ":method": "POST",
            ":path": PATH,
            "content-type": "application/grpc",
            te: "trailers"
        });
        stream.on("trailers", (trailers) => {
            const code = Number(trailers["grpc-status"]);
            trailerStatus = Number.isFinite(code) ? code : null;
        });
        stream.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BYTES) finish(new DishCallError("reply too large"));
            else chunks.push(chunk);
        });
        stream.on("error", (error) => finish(error));
        stream.on("end", () => {
            try {
                finish(null, answer(Buffer.concat(chunks), trailerStatus));
            } catch (error) {
                finish(error as Error);
            }
        });
        stream.end(frame(request));
    });
}

async function overWeb(request: Uint8Array, host: string): Promise<Uint8Array> {
    const response = await fetch(`http://${host}:${WEB_PORT}${PATH}`, {
        method: "POST",
        headers: { "content-type": "application/grpc-web+proto", "x-grpc-web": "1" },
        body: frame(request) as BodyInit,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: "error"
    });
    if (!response.ok) throw new DishCallError(`HTTP ${response.status}`);
    const reply = new Uint8Array(await response.arrayBuffer());
    if (reply.length > MAX_BYTES) throw new DishCallError("reply too large");
    const header = response.headers.get("grpc-status");
    return answer(reply, header === null ? null : Number(header));
}

const SILENT = new Set(["ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "EHOSTDOWN"]);
const silent = (error: unknown): boolean =>
    (error instanceof DishCallError && error.message === "timed out") ||
    SILENT.has((error as NodeJS.ErrnoException).code ?? "");

/** One unary call: native gRPC first, gRPC-Web when that port is closed or refuses. */
export async function callDish(request: Uint8Array, host = DISH_HOST): Promise<Uint8Array> {
    try {
        return await overHttp2(request, host);
    } catch (first) {
        // Nobody there at all: the second port would only repeat the wait.
        if (silent(first)) throw first;
        return overWeb(request, host).catch(() => {
            throw first;
        });
    }
}
