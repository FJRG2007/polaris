/**
 * The copy between two servers, run for real: each "container" is a folder of its
 * own on this machine and every command goes through this machine's shell, so the
 * scripts are exercised rather than compared with themselves.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Readable } from "node:stream";
import * as fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import type { RuntimePorts } from "@polaris/deploy";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    copyPass,
    finalCopy,
    inPieces,
    PIECE_BYTES,
    verify,
    type CopySide
} from "@/lib/server-moves/copy";

const run = promisify(execFile);
let base: string;

/** A path as the shell spells it: Git's shell on Windows has no drive letters. */
async function shellPath(path: string): Promise<string> {
    if (process.platform !== "win32") return path;
    return (await run("cygpath", ["-u", path])).stdout.trim();
}

/** A helper container played by a folder: its /tmp and its volume. */
async function side(name: string): Promise<CopySide & { folder: string }> {
    const folder = join(base, name);
    const work = join(base, `${name}-tmp`);
    await fs.mkdir(folder, { recursive: true });
    await fs.mkdir(work, { recursive: true });
    const tmp = await shellPath(work);
    const root = await shellPath(folder);
    const inside = (text: string) =>
        text.replace(/\/tmp\/|\/volume\b/g, (found) => (found === "/tmp/" ? `${tmp}/` : root));
    const start = (argv: readonly string[]) => {
        const [program, ...rest] = argv.map(inside);
        return spawn(program as string, rest, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    };
    const finish = (argv: readonly string[], input?: NodeJS.ReadableStream) =>
        new Promise<{ code: number; output: string }>((resolve, reject) => {
            const child = start(argv);
            const said: Buffer[] = [];
            child.stdout.on("data", (chunk: Buffer) => said.push(chunk));
            child.stderr.on("data", (chunk: Buffer) => said.push(chunk));
            child.on("error", reject);
            child.on("close", (code) =>
                resolve({ code: code ?? -1, output: Buffer.concat(said).toString("utf8") })
            );
            if (input) input.pipe(child.stdin);
            else child.stdin.end();
        });
    const read = async (argv: readonly string[]) => {
        const child = start(argv);
        child.stdin.end();
        return Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>;
    };
    const ports = {
        runIn: (_container: string, argv: readonly string[]) => finish(argv),
        readFile: (_container: string, path: string) => read(["cat", "--", path]),
        readCommand: (_container: string, argv: readonly string[]) => read(argv),
        writeFile: async (_container: string, path: string, body: NodeJS.ReadableStream) => {
            const result = await finish(["sh", "-c", 'cat > "$1"', "polaris", path], body);
            if (result.code !== 0) throw new Error(result.output);
        }
    } as unknown as RuntimePorts;
    return { ports, container: name, root: "/volume", folder };
}

const put = async (at: { folder: string }, path: string, text: string) => {
    await fs.mkdir(join(at.folder, path, ".."), { recursive: true });
    await fs.writeFile(join(at.folder, path), text);
};
const get = (at: { folder: string }, path: string) => fs.readFile(join(at.folder, path), "utf8");

beforeEach(async () => {
    base = await fs.mkdtemp(join(tmpdir(), "polaris-server-move-"));
});
afterEach(async () => {
    await fs.rm(base, { recursive: true, force: true, maxRetries: 5 });
});

describe("copying a volume between two servers", () => {
    it("carries everything, then only what changed, and removes what went away", async () => {
        const [from, to] = [await side("from"), await side("to")];
        await put(from, "db/data file.bin", "one");
        await put(from, "db/deep/er/x", "two");
        await put(from, "-dash $HOME 'q'.txt", "odd name");
        await put(from, "empty", "");
        await fs.mkdir(join(from.folder, "hollow"));
        await put(to, "stale/left", "from an earlier stay");

        const first = await copyPass(from, to, { since: 0, strict: false });
        expect(first.sentBytes).toBe(14);
        expect(first.gone).toBeGreaterThan(0);
        expect(await get(to, "db/data file.bin")).toBe("one");
        expect(await get(to, "-dash $HOME 'q'.txt")).toBe("odd name");
        expect(await fs.readdir(to.folder)).toEqual(
            expect.arrayContaining(["db", "empty", "hollow"])
        );
        expect(await fs.readdir(to.folder)).not.toContain("stale");
        await verify(from, to);

        await put(from, "db/deep/er/x", "TWO!");
        await fs.rm(join(from.folder, "empty"));
        await finalCopy(from, to, first.since);
        expect(await get(to, "db/deep/er/x")).toBe("TWO!");
        expect(await fs.readdir(to.folder)).not.toContain("empty");
    }, 60_000);

    it("sends a file rewritten in place to the same size and date", async () => {
        const [from, to] = [await side("from"), await side("to")];
        await put(from, "page", "AAAA");
        const kept = new Date("2026-01-02T03:04:05Z");
        await fs.utimes(join(from.folder, "page"), kept, kept);
        const first = await copyPass(from, to, { since: 0, strict: false });
        await put(from, "page", "BBBB");
        await fs.utimes(join(from.folder, "page"), kept, kept);
        await finalCopy(from, to, first.since);
        expect(await get(to, "page")).toBe("BBBB");
    }, 60_000);

    it("replaces a file with a folder of the same name", async () => {
        const [from, to] = [await side("from"), await side("to")];
        await put(to, "thing", "a file");
        await put(from, "thing/inside", "now a folder");
        await finalCopy(from, to, 0);
        expect(await get(to, "thing/inside")).toBe("now a folder");
    }, 60_000);

    it("names the first entry that differs", async () => {
        const [from, to] = [await side("from"), await side("to")];
        await put(from, "a", "1");
        await expect(verify(from, to)).rejects.toMatchObject({
            problem: { code: "mismatch", detail: "./a" }
        });
    }, 60_000);

    it("moves an empty volume", async () => {
        const [from, to] = [await side("from"), await side("to")];
        await finalCopy(from, to, 0);
        expect(await fs.readdir(to.folder)).toEqual([]);
    }, 60_000);
});

describe("a stream in pieces", () => {
    it("never reads past the piece being written", async () => {
        const chunk = new Uint8Array(PIECE_BYTES / 2);
        let made = 0;
        const stream = new ReadableStream<Uint8Array>(
            {
                pull(controller) {
                    made += 1;
                    if (made > 6) controller.close();
                    else controller.enqueue(chunk);
                }
            },
            { highWaterMark: 0 }
        );
        const madeAt: number[] = [];
        await inPieces(stream, async (piece) => {
            expect(piece.length).toBe(PIECE_BYTES);
            madeAt.push(made);
        });
        expect(madeAt).toEqual([2, 4, 6]);
    });
});
