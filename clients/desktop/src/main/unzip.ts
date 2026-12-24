/**
 * A zip archive inflated a slice at a time, one slice per turn of the event
 * loop. Plugin packages (up to 400 MB unpacked) and toolchain archives were
 * inflated with `unzipSync`, which held the window for seconds on every plugin
 * update or tool install (docs/bugs/desktop-and-clients/BUG-0382). fflate's async `unzip` is no
 * cure: it still inflates every entry under 512 KB inline in one turn, and
 * starts a worker of its own for each larger one, all at once. A worker of ours
 * cannot load fflate from inside `app.asar` (see `hang-watch.ts`), so the work
 * stays on the main process, bounded by `UNZIP_SLICE` compressed bytes a turn.
 */

import { nextTurn } from "./next-turn";
import { Unzip, UnzipInflate, type Unzipped } from "fflate";

/**
 * Compressed bytes inflated per turn of the event loop. fflate's `Unzip.push`
 * recurses twice for every entry that starts in a slice, so the slice also
 * bounds that depth: an empty entry takes 32 bytes or more, about 500 a slice.
 */
export const UNZIP_SLICE = 16 * 1024;

const EOCD_SIGNATURE = 0x06054b50;
const EOCD_SIZE = 22;
const ZIP64_COUNT = 0xffff;

/** The entry count from the end-of-central-directory record, `null` when it is a zip64 one; throws when there is none. */
function centralDirectoryCount(bytes: Uint8Array): number | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const floor = Math.max(0, bytes.length - EOCD_SIZE - 0xffff);
    for (let at = bytes.length - EOCD_SIZE; at >= floor; at--) {
        if (view.getUint32(at, true) !== EOCD_SIGNATURE) continue;
        const count = view.getUint16(at + 10, true);
        return count === ZIP64_COUNT ? null : count;
    }
    throw new Error("invalid zip data");
}

function joined(chunks: readonly Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
    if (chunks.length === 1) return chunks[0]!;
    const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let at = 0;
    for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.length;
    }
    return out;
}

export async function unzipInTurns(bytes: Uint8Array, slice: number = UNZIP_SLICE, turn: () => Promise<void> = nextTurn): Promise<Unzipped> {
    const expected = centralDirectoryCount(bytes);
    const files: Unzipped = {};
    let seen = 0;
    let failure: Error | null = null;
    const stream = new Unzip((file) => {
        seen++;
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        file.ondata = (error, data, final) => {
            if (error) {
                failure ??= error;
                return;
            }
            chunks.push(data as Uint8Array<ArrayBuffer>);
            if (final) files[file.name] = joined(chunks);
        };
        file.start();
    });
    stream.register(UnzipInflate);
    for (let at = 0; at < bytes.length; at += slice) {
        await turn();
        stream.push(bytes.subarray(at, at + slice), at + slice >= bytes.length);
        if (failure) throw failure;
    }
    if (expected !== null && seen !== expected) throw new Error("invalid zip data");
    return files;
}
