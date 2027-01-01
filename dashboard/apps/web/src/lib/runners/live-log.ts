/**
 * What a running job has written so far, read from the disk of the contained
 * runner that has it. GitHub hands a job's log over only once the job ends, but
 * the runner writes every line to `_diag/blocks` as it goes.
 *
 * Secrets are already masked in those files: the runner masks each line before
 * its logger sees it (actions/runner, `ExecutionContext.Write` runs
 * `SecretMasker.MaskSecrets`, then `PagingLogger.Write` appends to the block).
 * https://github.com/actions/runner/blob/55f52e57985a/src/Runner.Worker/ExecutionContext.cs
 * https://github.com/actions/runner/blob/55f52e57985a/src/Runner.Common/Logging.cs
 *
 * A file is `<timelineId>_<recordId>.<n>`. The same `Write` also appends every
 * step's line to the job's own record, so when that record is there it alone is
 * the whole log, and reading every file would show each line twice.
 *
 * The job can write into that directory too. No name from it, and nothing from
 * the browser, is ever put into a script: a name has to match `BLOCK` and
 * travels as a positional argument.
 */

import { cleanLog } from "./log-text";
import { coalescer } from "@/lib/coalesce";
import { HostdPorts } from "@/lib/deploy/ports-hostd";
import { CONTAINER_RUNNER_ROOT } from "./runner-machine";

const DIR = `${CONTAINER_RUNNER_ROOT}/_diag/blocks`;

/** Bytes of one slice: base64 of it stays under the daemon's 16 KiB of output. */
export const SLICE = 12_000;
/** Slices one request may read while it is behind. */
const SLICES = 8;
/** The most of a log that is read when a screen first opens it. */
export const BACKLOG = 1024 * 1024;
/** How long one answer serves every tab asking for the same place. */
const TTL_MS = 1_500;

const BLOCK = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.([1-9]\d{0,3})$/;

/** One line per file: size, the time of its first line, name. */
const LIST_SCRIPT = `cd ${DIR} 2>/dev/null || exit 0
for f in *; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    printf '%s %s %s\\n' "$(wc -c < "$f")" "$(head -c 64 "$f" | head -n 1 | cut -d ' ' -f 1)" "$f"
done 2>/dev/null | tail -c "+$1" | head -c ${SLICE}`;

const SLICE_SCRIPT = `cd ${DIR} 2>/dev/null && [ ! -L "./$1" ] && tail -c "+$2" "./$1" 2>/dev/null | head -c ${SLICE} | base64 | tr -d '\\n'`;

export interface Block {
    name: string;
    record: string;
    number: number;
    size: number;
    /** The time on its first line, which sorts as text. */
    first: string;
}

export function parseBlocks(listing: string): Block[] {
    return listing.split("\n").flatMap((line) => {
        const [size = "", first = "", ...rest] = line.split(" ");
        const name = rest.join(" ");
        const match = BLOCK.exec(name);
        if (!match || !/^\d+$/.test(size)) return [];
        const time = first.replace("\uFEFF", "");
        return [{ name, record: match[1] as string, number: Number(match[2]), size: Number(size), first: time }];
    });
}

/**
 * The files to read, in order. The job's own record when one record holds as
 * much as all the others together (give or take what is not flushed yet);
 * otherwise every file by the time it was started.
 */
export function streamOf(blocks: readonly Block[]): Block[] {
    const totals = new Map<string, number>();
    for (const block of blocks) totals.set(block.record, (totals.get(block.record) ?? 0) + block.size);
    const all = [...totals.values()].reduce((sum, size) => sum + size, 0);
    const [record, most] = [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? ["", 0];
    if (most + 8192 >= all - most) {
        return blocks.filter((block) => block.record === record).sort((a, b) => a.number - b.number);
    }
    return [...blocks].sort((a, b) => a.first.localeCompare(b.first) || a.number - b.number);
}

export interface Cursor {
    file: number;
    offset: number;
}

export interface Chunk {
    text: string;
    next: Cursor;
    /** There is more already: ask again without waiting. */
    more: boolean;
    /** The start of the log was left out. */
    skipped: boolean;
}

/**
 * How many of `bytes` to hand over: up to the last whole line, so a line the
 * runner has half written is joined by the next read. A line longer than a
 * slice, or the unterminated end of a finished file, goes out as it is, cut
 * between characters.
 */
export function wholeLines(bytes: Buffer, finished: boolean): number {
    const newline = bytes.lastIndexOf(10);
    if (newline >= 0) return newline + 1;
    if (bytes.length < SLICE) return finished ? bytes.length : 0;
    let end = bytes.length - 1;
    while (end > 0 && ((bytes[end] as number) & 0xc0) === 0x80) end--;
    return end || bytes.length;
}

/** Where a screen that holds nothing starts: the beginning, or `BACKLOG` from the end. */
function startOf(stream: readonly Block[]): Cursor {
    let left = BACKLOG;
    for (let file = stream.length - 1; file >= 0; file--) {
        const { size } = stream[file] as Block;
        if (size > left) return { file, offset: size - left };
        left -= size;
    }
    return { file: 0, offset: 0 };
}

async function run(container: string, script: string, args: string[]): Promise<string> {
    const result = await new HostdPorts().runIn(container, ["sh", "-c", script, "sh", ...args]);
    if (result.code !== 0) throw new Error(`reading a runner's log exited ${result.code}`);
    return result.output;
}

const listings = coalescer<Block[]>({ ttlMs: TTL_MS, maxKeys: 500 });
const chunks = coalescer<Chunk>({ ttlMs: TTL_MS, maxKeys: 500 });

async function list(container: string): Promise<Block[]> {
    let listing = "";
    // The listing is read in slices too, for a job with very many steps.
    for (let round = 0; round < SLICES; round++) {
        const part = await run(container, LIST_SCRIPT, [String(listing.length + 1)]);
        listing += part;
        if (part.length < SLICE) break;
    }
    return streamOf(parseBlocks(listing));
}

async function read(container: string, cursor: Cursor | null): Promise<Chunk> {
    const stream = await listings.run(container, () => list(container));
    let { file, offset } = cursor ?? startOf(stream);
    const skipped = !cursor && (file > 0 || offset > 0);
    // Starting part way into a file lands inside a line, which is dropped.
    let cut = !cursor && offset > 0;
    const parts: Buffer[] = [];
    let more = false;
    for (let round = 0; round < SLICES; round++) {
        const block = stream[file];
        if (!block) {
            more = false;
            break;
        }
        const finished = file < stream.length - 1;
        const bytes = Buffer.from(await run(container, SLICE_SCRIPT, [block.name, String(offset + 1)]), "base64");
        const take = wholeLines(bytes, finished);
        let from = 0;
        if (cut && take > 0) {
            from = bytes.indexOf(10) + 1;
            cut = false;
        }
        if (take > from) parts.push(bytes.subarray(from, take));
        offset += take;
        const short = bytes.length < SLICE;
        if (short && finished && take === bytes.length) {
            file++;
            offset = 0;
            more = true;
            continue;
        }
        more = take > 0 && (!short || finished);
        if (!more) break;
    }
    const text = cleanLog(Buffer.concat(parts).toString("utf8").replaceAll("\uFEFF", ""));
    return { text, next: { file, offset }, more, skipped };
}

/** The next piece of the log in `container`, shared by everyone asking for it. */
export function readLiveChunk(container: string, cursor: Cursor | null): Promise<Chunk> {
    const at = cursor ? `${cursor.file}:${cursor.offset}` : "start";
    return chunks.run(`${container} ${at}`, () => read(container, cursor));
}
