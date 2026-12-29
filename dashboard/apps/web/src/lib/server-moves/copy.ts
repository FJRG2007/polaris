/**
 * Carrying a volume's files from a container on one server to a container on
 * another, sending only what differs.
 *
 * Polaris is in the middle because the two servers need not be able to reach each
 * other, and never holds more than one piece of the stream: the archive is read
 * from the old server and written into a pipe on the new one, which unpacks it as
 * it arrives. What to send is worked out on the new server from the two lists, so
 * a volume of millions of files costs this process nothing either.
 *
 * See `plan.ts` for what each script does. Server-only.
 */

import * as plan from "./plan";
import { Readable } from "node:stream";
import type { RuntimePorts } from "@polaris/deploy";

/** How much is written into the pipe at a time. */
export const PIECE_BYTES = 32 * 1024 * 1024;
/** How long one command over a volume may take. A listing of millions of files on
 *  a slow disk is minutes. */
const JOB_LIMIT_MS = 6 * 60 * 60_000;
/** How long unpacking may trail the last piece. */
const UNPACK_LIMIT_MS = 30 * 60_000;

export class CopyFailed extends Error {
    public constructor(public readonly problem: plan.MoveProblem) {
        super(problem.code);
        this.name = "CopyFailed";
    }
}

/** One side of the copy: a helper container and the ports that reach it. */
export interface CopySide {
    readonly ports: RuntimePorts;
    readonly container: string;
    readonly root: string;
}

export interface PassResult {
    readonly entries: number;
    readonly sentBytes: number;
    readonly gone: number;
    /** The old server's own clock when this pass read its files: what changed from
     *  then on is the next one's to send. */
    readonly since: number;
}

export interface PassOptions {
    /** What changed on the old server from this moment is sent whatever it looks
     *  like. Nought sends everything. */
    readonly since: number;
    /** The service is stopped: a stream that ends early is a failure rather than a
     *  file that changed while it was read. */
    readonly strict: boolean;
    readonly onProgress?: (sentBytes: number, totalBytes: number) => Promise<void> | void;
}

/** A seam, so a test does not wait. */
export const copyClock = {
    wait: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
};

async function say(side: CopySide, script: string): Promise<{ code: number; output: string }> {
    return side.ports.runIn(side.container, ["sh", "-c", script]);
}

async function sayOrFail(side: CopySide, script: string): Promise<string> {
    const result = await say(side, script);
    if (result.code !== 0) throw failed("copy", result.output);
    return result.output;
}

function failed(code: plan.MoveFailureCode, said?: string): CopyFailed {
    const detail = said?.trim().slice(0, 300);
    return new CopyFailed({ code, ...(detail ? { detail } : {}) });
}

/**
 * Run a script that may take long, without holding a connection open for it: it is
 * left running in the container and asked about. Resolves its exit code and the
 * head of what it printed.
 */
async function job(side: CopySide, script: string): Promise<{ code: number; output: string }> {
    await sayOrFail(
        side,
        `rm -f /tmp/job; ( ( ${script} ) > /tmp/job.out 2>&1; echo $? > /tmp/job.code; mv /tmp/job.code /tmp/job ) > /dev/null 2>&1 &`
    );
    const deadline = Date.now() + JOB_LIMIT_MS;
    for (let wait = 100; ; wait = Math.min(wait * 2, 3_000)) {
        const state = await say(side, "cat /tmp/job 2>/dev/null; true");
        const code = /^\s*(\d+)\s*$/.exec(state.output);
        if (code) {
            const said = await say(side, "head -c 2000 /tmp/job.out");
            return { code: Number(code[1]), output: said.output };
        }
        if (Date.now() > deadline) throw failed("copy", "a step did not finish in time");
        await copyClock.wait(wait);
    }
}

async function list(side: CopySide): Promise<void> {
    const result = await job(side, plan.listScript(side.root));
    if (result.code === plan.LINE_BREAK_EXIT) throw failed("line-break");
    if (result.code !== 0) throw failed("copy", result.output);
}

/** Copy one file from a helper to the other. Lists only, and staged nowhere. */
async function carryFile(from: CopySide, path: string, to: CopySide, into: string): Promise<void> {
    await sayOrFail(to, `: > ${into}`);
    const stream = await from.ports.readFile(from.container, path);
    // In pieces like the archive: appended to through a part of its own, because a
    // write replaces the file it names.
    await inPieces(stream, async (piece) => {
        await write(to, `${into}.part`, piece);
        await sayOrFail(to, `cat ${into}.part >> ${into} && rm -f ${into}.part`);
    });
}

async function write(side: CopySide, path: string, piece: Buffer): Promise<void> {
    if (!side.ports.writeFile) throw failed("copy", "this server cannot be written to");
    await side.ports.writeFile(side.container, path, Readable.from([piece]), piece.length);
}

/** Hand a stream on in pieces of `PIECE_BYTES`, reading no further than the piece
 *  being handed on. */
export async function inPieces(
    stream: ReadableStream<Uint8Array>,
    take: (piece: Buffer) => Promise<void>
): Promise<void> {
    const reader = stream.getReader();
    let held: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (value && value.length > 0) {
                held.push(value);
                size += value.length;
            }
            if (size > 0 && (done || size >= PIECE_BYTES)) {
                const piece = Buffer.concat(held, size);
                held = [];
                size = 0;
                await take(piece);
            }
            if (done) return;
        }
    } catch (error) {
        await reader.cancel().catch(() => undefined);
        throw error;
    } finally {
        reader.releaseLock();
    }
}

/** Send one slice. Resolves whether all of it arrived. */
async function sendSlice(from: CopySide, to: CopySide, slice: plan.Slice): Promise<boolean> {
    if (!from.ports.readCommand) throw failed("copy", "this server cannot be read from");
    await sayOrFail(from, plan.sliceScript(slice));
    await sayOrFail(to, plan.receiveScript(to.root));
    let whole = true;
    try {
        const stream = await from.ports.readCommand(from.container, plan.sendArgv(from.root));
        await inPieces(stream, (piece) => write(to, plan.PIPE, piece));
    } catch (error) {
        // A file that shrank or went away while it was read ends the stream here.
        // The caller decides whether that is expected.
        whole = false;
        console.warn("polaris: a stream between two servers ended early:", reason(error));
    } finally {
        await say(to, plan.RECEIVED_SCRIPT).catch(() => undefined);
    }
    const deadline = Date.now() + UNPACK_LIMIT_MS;
    for (;;) {
        const state = await sayOrFail(to, plan.UNPACKED_SCRIPT);
        const code = /unpacked (\d+)/.exec(state);
        if (code) return whole && code[1] === "0";
        if (Date.now() > deadline) throw failed("copy", "unpacking did not finish in time");
        await copyClock.wait(200);
    }
}

function reason(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Work out what differs, on the new server. */
async function compare(from: CopySide, to: CopySide, since: number): Promise<plan.DiffReport> {
    await Promise.all([list(from), list(to)]);
    await carryFile(from, plan.LIST_FILE, to, plan.PEER_LIST_FILE);
    const said = await job(to, plan.diffScript(since));
    const report = said.code === 0 ? plan.parseDiff(said.output) : null;
    if (!report) throw failed("copy", said.output);
    return report;
}

/** The old server's clock, a moment back: its file dates are in whole seconds. */
async function clockOf(side: CopySide): Promise<number> {
    const now = Number((await sayOrFail(side, "date +%s")).trim());
    if (!Number.isFinite(now)) throw failed("copy", "the server did not say what time it is");
    return now - 2;
}

/**
 * Make the new server's volume hold what the old one's does, once. While the
 * service runs this is as close as it gets; `verify` is what says it is the same.
 */
export async function copyPass(
    from: CopySide,
    to: CopySide,
    options: PassOptions
): Promise<PassResult> {
    const since = await clockOf(from);
    const report = await compare(from, to, options.since);
    if (report.entries === 0 && report.gone === 0)
        return { entries: 0, sentBytes: 0, gone: 0, since };

    const cleared = await job(to, plan.clearScript(to.root));
    if (cleared.code !== 0) throw failed("copy", cleared.output);
    // Files being replaced give their room back, so only what is new has to fit;
    // asking for all of it errs on the side of refusing before anything is sent.
    const free = plan.parseFree(cleared.output);
    if (options.since === 0 && free !== null && free < report.bytes)
        throw new CopyFailed({ code: "no-space", neededBytes: report.bytes, freeBytes: free });

    await carryFile(to, plan.NEED_FILE, from, plan.NEED_FILE);
    const slices = plan.parseSlices(await readText(to, plan.SLICES_FILE));
    let sent = 0;
    for (const slice of slices) {
        const whole = await sendSlice(from, to, slice);
        if (!whole && options.strict) {
            const said = await say(to, "head -c 300 /tmp/unpack.err").catch(() => null);
            throw failed("copy", said?.output);
        }
        sent += slice.bytes;
        await options.onProgress?.(sent, report.bytes);
    }
    return { entries: report.entries, sentBytes: report.bytes, gone: report.gone, since };
}

async function readText(side: CopySide, path: string): Promise<string> {
    const stream = await side.ports.readFile(side.container, path);
    return new Response(stream).text();
}

/** Whether the two sides hold the same entries, throwing with the first that does
 *  not. Only meaningful with the service stopped. */
export async function verify(from: CopySide, to: CopySide): Promise<void> {
    const report = await compare(from, to, Number.MAX_SAFE_INTEGER);
    if (report.entries === 0 && report.gone === 0) return;
    const first = await say(to, plan.FIRST_DIFFERENCE_SCRIPT).catch(() => null);
    throw failed("mismatch", first?.output);
}

/** The last copy, with the service stopped: what changed since the live one, then
 *  the check. A difference is given one more pass before it is a failure. */
export async function finalCopy(from: CopySide, to: CopySide, since: number): Promise<void> {
    await copyPass(from, to, { since, strict: true });
    try {
        await verify(from, to);
    } catch (error) {
        if (!(error instanceof CopyFailed) || error.problem.code !== "mismatch") throw error;
        await copyPass(from, to, { since, strict: true });
        await verify(from, to);
    }
}
