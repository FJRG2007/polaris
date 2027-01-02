/**
 * A session's machine, used from a program: run a command on it, follow one that
 * is still going, and list, read, write and remove its files.
 *
 * It is what the session's own terminal can already do, so it asks for the same
 * permission and reaches nothing more. Every value a caller sent travels as an
 * argument of its own or as base64, never inside a script.
 *
 * A command is always started the same way and leaves its output in files of its
 * own, so one that outlives the request that started it is the same command,
 * read again later. Output is handed over in pieces from an offset the caller
 * keeps: a build's log is read to its end without ever being held whole here.
 *
 * Only for a session in a container, here or on a server of the pool. One on
 * somebody's own server or computer has that machine's files, which are not the
 * session's to hand out.
 *
 * Server-only.
 */

import * as core from "@polaris/core";
import type * as sdk from "@polaris/sdk";
import { randomBytes } from "node:crypto";
import { runStaged } from "./session-exec";
import { EXEC_ROOT, readRuns, RUNS_SCRIPT, type SessionRun } from "./session-runs";
import { Readable, Transform } from "node:stream";
import type { RuntimePorts } from "@polaris/deploy";
import { pipeThenDispose } from "@/lib/drive-stream";
import { containerPorts, withContainerPorts } from "./session-ports";
import { containerOf, readAll } from "./session-files";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

/** The most of each output one answer carries. */
export const OUTPUT_CHUNK_BYTES = 1024 * 1024;
/** The most entries one directory listing answers. */
export const ENTRIES_MOST = 10_000;
const LISTING_MOST_BYTES = 8 * 1024 * 1024;
/** The largest file one call may write. */
export const UPLOAD_MOST_BYTES = 512 * 1024 * 1024;

const PATH_MOST = 4096;
const ROOT = EXEC_ROOT;
const EXEC_ID = /^[a-f0-9]{24}$/;

export type MachineProblem =
    | "unavailable"
    | "badPath"
    | "noFolder"
    | "notFound"
    | "notAFile"
    | "notAFolder"
    | "protected"
    | "failed";

/** A refusal the route words; nothing about the machine beneath it. */
export class SessionMachineError extends Error {
    constructor(readonly problem: MachineProblem) {
        super(problem);
        this.name = "SessionMachineError";
    }
}

interface Machine {
    ports: RuntimePorts;
    container: string;
    workdir: string;
}

async function onMachine<T>(sessionId: string, work: (machine: Machine) => Promise<T>): Promise<T> {
    const found = await containerOf(sessionId);
    if (!found) throw new SessionMachineError("unavailable");
    return withContainerPorts(found.hostId, (ports) =>
        work({ ports, container: found.containerId, workdir: found.workdir })
    );
}

/** A path on the machine: absolute as given, or from the checkout. Pure. */
export function machinePath(path: string, workdir: string): string {
    if (path.length > PATH_MOST || core.hasControlCharacter(path))
        throw new SessionMachineError("badPath");
    const parts: string[] = [];
    for (const part of `${path.startsWith("/") ? "" : `${workdir}/`}${path}`.split("/")) {
        if (part === "" || part === ".") continue;
        if (part === "..") parts.pop();
        else parts.push(part);
    }
    return `/${parts.join("/")}`;
}

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

/** Runs `$1/cmd` for `$2` seconds at most and writes down how it ended. `timeout`
 *  leads its own process group, so the command and all it starts end together. */
const KEEPER = `timeout -k 5 "$2" sh "$1/cmd" > "$1/out" 2> "$1/err" & p=$!; echo "$p" > "$1/pid"; wait "$p"; echo $? > "$1/code.new"; mv "$1/code.new" "$1/code"`;

/** Start a command and leave it running. The numbers and the id are ours;
 *  everything the caller wrote is base64. Pure. */
export function execScript(input: {
    id: string;
    command: string;
    cwd: string;
    env: Readonly<Record<string, string>>;
    timeoutSeconds: number;
}): string {
    const env = Object.entries(input.env)
        .map(([name, value]) => `export ${name}="$(printf %s ${base64(`${value}.`)} | base64 -d)"; ${name}="\${${name}%.}"`)
        .join("\n");
    return [
        `d=${ROOT}/${input.id}`,
        "umask 077",
        'mkdir -p "$d" || exit 1',
        // Its output can be read for a day after the command ended.
        `find ${ROOT} -mindepth 1 -maxdepth 1 -type d -mmin +1440 -exec test -e '{}/code' ';' -exec rm -rf '{}' + 2>/dev/null`,
        `printf %s ${base64(input.command)} | base64 -d > "$d/cmd"`,
        `w="$(printf %s ${base64(`${input.cwd}.`)} | base64 -d)"; w="\${w%.}"`,
        'cd "$w" 2>/dev/null || { rm -rf "$d"; exit 90; }',
        "umask 022",
        env,
        ': > "$d/out"; : > "$d/err"',
        // Its own session, so it does not go when the call that started it does.
        `if command -v setsid > /dev/null; then setsid sh -c '${KEEPER}' sh "$d" ${input.timeoutSeconds} > /dev/null 2>&1 < /dev/null &`,
        `else sh -c '${KEEPER}' sh "$d" ${input.timeoutSeconds} > /dev/null 2>&1 < /dev/null & fi`,
        // Not before it has begun: until then it could still go with this call.
        'i=0; until [ -s "$d/pid" ]; do [ "$i" -lt 100 ] || exit 1; sleep 0.1; i=$((i+1)); done',
        "exit 0"
    ]
        .filter(Boolean)
        .join("\n");
}

/** Where a command stands and the next piece of each output, as files the
 *  daemon streams: `runIn` answers a string it cuts short. One that is gone
 *  without an exit code went with the machine, and is over all the same. */
const READ_SCRIPT = `d="$1"; [ -d "$d" ] || exit 91
${'i=0; while [ "$i" -lt "$5" ] && [ ! -f "$d/code" ]; do sleep 0.2; i=$((i+1)); done'}
c=; [ -f "$d/code" ] || [ ! -s "$d/pid" ] || kill -0 "$(cat "$d/pid")" 2>/dev/null || { sleep 0.5; [ -f "$d/code" ] || c=137; }
[ -f "$d/code" ] && c="$(cat "$d/code")"
tail -c "+$(($2+1))" "$d/out" | head -c "$4" > "$d/$6.out"
tail -c "+$(($3+1))" "$d/err" | head -c "$4" > "$d/$6.err"
printf '%s|%s|%s' "$c" "$(wc -c < "$d/out" | tr -d ' ')" "$(wc -c < "$d/err" | tr -d ' ')"`;

/** Bytes as text, stopping before a character the piece cuts in half. The rest
 *  comes with the next piece, unless there is none. Pure. */
export function wholeText(bytes: Buffer, last: boolean): { text: string; used: number } {
    let end = bytes.length;
    if (!last) {
        // At most three bytes of a started character can hang off the end.
        for (let back = 1; back <= Math.min(3, bytes.length); back++) {
            const byte = bytes[bytes.length - back]!;
            if ((byte & 0b1100_0000) === 0b1000_0000) continue;
            const needs = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
            if (needs > back) end = bytes.length - back;
            break;
        }
    }
    return { text: bytes.subarray(0, end).toString("utf8"), used: end };
}

async function readRun(
    machine: Machine,
    id: string,
    from: { stdout: number; stderr: number },
    waitSeconds: number
): Promise<sdk.ExecResult> {
    const { ports, container } = machine;
    const folder = `${ROOT}/${id}`;
    const piece = randomBytes(6).toString("hex");
    const files = [`${folder}/${piece}.out`, `${folder}/${piece}.err`] as const;
    const state = await ports.runIn(container, [
        "sh",
        "-c",
        READ_SCRIPT,
        "sh",
        folder,
        String(from.stdout),
        String(from.stderr),
        String(OUTPUT_CHUNK_BYTES),
        String(waitSeconds * 5),
        piece
    ], { long: true });
    if (state.code === 91) throw new SessionMachineError("notFound");
    const parsed = /^(\d*)\|(\d+)\|(\d+)$/.exec(state.output.trim());
    if (state.code !== 0 || !parsed) throw new SessionMachineError("failed");
    const code = parsed[1] === "" ? null : Number(parsed[1]);
    const sizes = [Number(parsed[2]), Number(parsed[3])] as const;
    try {
        const read = async (file: string, size: number, offset: number) => {
            if (size <= offset) return { text: "", next: offset };
            const bytes = await readAll(await ports.readFile(container, file), OUTPUT_CHUNK_BYTES);
            if (!bytes) throw new SessionMachineError("failed");
            const { text, used } = wholeText(
                bytes,
                code !== null && offset + bytes.length >= size
            );
            return { text, next: offset + used };
        };
        const [stdout, stderr] = await Promise.all([
            read(files[0], sizes[0], from.stdout),
            read(files[1], sizes[1], from.stderr)
        ]);
        return {
            id,
            running: code === null,
            exitCode: code,
            stdout: stdout.text,
            stderr: stderr.text,
            stdoutOffset: stdout.next,
            stderrOffset: stderr.next,
            more: stdout.next < sizes[0] || stderr.next < sizes[1]
        };
    } finally {
        await ports.runIn(container, ["rm", "-f", ...files]).catch(() => undefined);
    }
}

/** Run a command. One that is still going when the wait is over goes on, and is
 *  read with `readExec`. */
export async function startExec(
    sessionId: string,
    body: sdk.ExecBodyParsed
): Promise<sdk.ExecResult> {
    return onMachine(sessionId, async (machine) => {
        const id = randomBytes(12).toString("hex");
        const started = await runStaged(
            machine.ports,
            machine.container,
            execScript({
                id,
                command: body.command,
                env: body.env,
                timeoutSeconds: body.timeoutSeconds,
                cwd: machinePath(body.cwd, machine.workdir)
            })
        );
        if (started.code === 90) throw new SessionMachineError("noFolder");
        if (started.code !== 0) throw new SessionMachineError("failed");
        return readRun(machine, id, { stdout: 0, stderr: 0 }, body.waitSeconds);
    });
}

export async function readExec(
    sessionId: string,
    id: string,
    query: sdk.ExecQueryParsed
): Promise<sdk.ExecResult> {
    if (!EXEC_ID.test(id)) throw new SessionMachineError("notFound");
    return onMachine(sessionId, (machine) =>
        readRun(machine, id, { stdout: query.stdout, stderr: query.stderr }, query.waitSeconds)
    );
}

/** Asked to stop as a group, and made to five seconds later: `timeout` leads the
 *  group everything the command started is in. */
const KILL_SCRIPT = `[ -f "$1/pid" ] || exit 91; [ -f "$1/code" ] && exit 0
p="$(cat "$1/pid")"; kill -TERM "-$p" 2>/dev/null || kill -TERM "$p" 2>/dev/null
( sleep 5; [ -f "$1/code" ] || kill -KILL "-$p" ) > /dev/null 2>&1 &
exit 0`;

/** The commands run this way that the machine still holds, newest first. */
export async function listRuns(sessionId: string): Promise<SessionRun[]> {
    return onMachine(sessionId, async ({ ports, container }) => {
        const listed = await ports.runIn(container, ["sh", "-c", RUNS_SCRIPT, "sh", ROOT]);
        if (listed.code !== 0) throw new SessionMachineError("failed");
        return readRuns(listed.output);
    });
}

/** End a command and everything it started. One already over is already done. */
export async function killExec(sessionId: string, id: string): Promise<void> {
    if (!EXEC_ID.test(id)) throw new SessionMachineError("notFound");
    await onMachine(sessionId, async ({ ports, container }) => {
        const done = await ports.runIn(container, [
            "sh",
            "-c",
            KILL_SCRIPT,
            "sh",
            `${ROOT}/${id}`
        ]);
        if (done.code === 91) throw new SessionMachineError("notFound");
    });
}

const TYPES = { f: "file", d: "directory", l: "link" } as const;

/** `find -printf` records, NUL between them: a name may hold anything else. Pure. */
export function parseEntries(listing: string): sdk.FileEntry[] {
    return listing
        .split("\0")
        .filter(Boolean)
        .map((record) => {
            const [type = "", size = "", at = "", ...name] = record.split("\t");
            return {
                name: name.join("\t"),
                type: TYPES[type as keyof typeof TYPES] ?? ("other" as const),
                size: Number(size) || 0,
                modifiedAt: new Date(Math.floor(Number(at) || 0) * 1000).toISOString()
            };
        })
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export async function listFolder(sessionId: string, path: string): Promise<sdk.FileList> {
    return onMachine(sessionId, async ({ ports, container, workdir }) => {
        const folder = machinePath(path, workdir);
        const listing = `/tmp/polaris-list-${randomBytes(12).toString("hex")}`;
        try {
            const listed = await ports.runIn(container, [
                "sh",
                "-c",
                '[ -e "$1" ] || exit 91; [ -d "$1" ] || exit 92; umask 077; find "$1/" -mindepth 1 -maxdepth 1 -printf "%y\\t%s\\t%T@\\t%f\\0" | head -z -n "$3" > "$2"',
                "sh",
                folder,
                listing,
                String(ENTRIES_MOST + 1)
            ]);
            if (listed.code === 91) throw new SessionMachineError("notFound");
            if (listed.code === 92) throw new SessionMachineError("notAFolder");
            if (listed.code !== 0) throw new SessionMachineError("failed");
            const bytes = await readAll(await ports.readFile(container, listing), LISTING_MOST_BYTES);
            if (!bytes) throw new SessionMachineError("failed");
            const entries = parseEntries(bytes.toString("utf8"));
            return {
                path: folder,
                entries: entries.slice(0, ENTRIES_MOST),
                truncated: entries.length > ENTRIES_MOST
            };
        } finally {
            await ports.runIn(container, ["rm", "-f", listing]).catch(() => undefined);
        }
    });
}

/** A file's bytes as they come, and how many there are. The caller reads the
 *  stream to its end or cancels it; either lets go of the machine. */
export async function openFile(
    sessionId: string,
    path: string
): Promise<{ size: number; body: ReadableStream<Uint8Array> }> {
    const found = await containerOf(sessionId);
    if (!found) throw new SessionMachineError("unavailable");
    const ports = await containerPorts(found.hostId);
    const release = async () => void (await Promise.resolve(ports.dispose?.()).catch(() => undefined));
    try {
        const file = machinePath(path, found.workdir);
        const sized = await ports.runIn(found.containerId, [
            "sh",
            "-c",
            '[ -e "$1" ] || exit 91; [ -f "$1" ] || exit 93; wc -c < "$1"',
            "sh",
            file
        ]);
        if (sized.code === 91) throw new SessionMachineError("notFound");
        if (sized.code === 93) throw new SessionMachineError("notAFile");
        const size = Number(sized.output.trim());
        if (sized.code !== 0 || !Number.isSafeInteger(size)) throw new SessionMachineError("failed");
        const body = await ports.readFile(found.containerId, file);
        return { size, body: pipeThenDispose(body, { dispose: release }) };
    } catch (error) {
        await release();
        throw error;
    }
}

/** Put a file on the machine, folders on the way included, replacing the one
 *  there only once every byte has arrived. */
export async function writeFile(
    sessionId: string,
    path: string,
    body: ReadableStream<Uint8Array> | null,
    size: number
): Promise<{ path: string; size: number }> {
    return onMachine(sessionId, async ({ ports, container, workdir }) => {
        if (!ports.writeFile) throw new SessionMachineError("unavailable");
        const file = machinePath(path, workdir);
        if (file === "/" || file === workdir) throw new SessionMachineError("badPath");
        const part = `${file}.polaris-${randomBytes(6).toString("hex")}`;
        const ready = await ports.runIn(container, [
            "sh",
            "-c",
            '[ -d "$1" ] && exit 93; mkdir -p "$(dirname "$1")"',
            "sh",
            file
        ]);
        if (ready.code === 93) throw new SessionMachineError("notAFile");
        if (ready.code !== 0) throw new SessionMachineError("failed");
        try {
            const source = body
                ? Readable.fromWeb(body as unknown as NodeReadableStream<Uint8Array>)
                : Readable.from([]);
            const counted = exactly(size);
            source.on("error", (error) => counted.destroy(error));
            source.pipe(counted);
            await ports.writeFile(container, part, counted, size);
            const placed = await ports.runIn(container, [
                "sh",
                "-c",
                // Whose folder it is in owns it, and one it replaces keeps its mode.
                'chown --reference="$(dirname "$2")" "$1" 2>/dev/null; if [ -e "$2" ]; then chmod --reference="$2" "$1"; else chmod 644 "$1"; fi; mv -f "$1" "$2"',
                "sh",
                part,
                file
            ]);
            if (placed.code !== 0) throw new SessionMachineError("failed");
        } catch (error) {
            await ports.runIn(container, ["rm", "-f", part]).catch(() => undefined);
            throw error;
        }
        return { path: file, size };
    });
}

/** Passes on exactly as many bytes as were announced, or fails: the daemon is
 *  told the size first, and a short file would be one nobody sent. */
export function exactly(size: number): Transform {
    let seen = 0;
    return new Transform({
        transform(chunk: Buffer, _encoding, done) {
            seen += chunk.length;
            if (seen > size) done(new SessionMachineError("failed"));
            else done(null, chunk);
        },
        flush(done) {
            done(seen === size ? null : new SessionMachineError("failed"));
        }
    });
}

export async function removePath(sessionId: string, path: string): Promise<void> {
    await onMachine(sessionId, async ({ ports, container, workdir }) => {
        const target = machinePath(path, workdir);
        // The checkout itself, or anything it is inside of, is the session's.
        if (`${workdir}/`.startsWith(target === "/" ? "/" : `${target}/`))
            throw new SessionMachineError("protected");
        const removed = await ports.runIn(container, [
            "sh",
            "-c",
            '[ -e "$1" ] || [ -L "$1" ] || exit 91; rm -rf -- "$1"',
            "sh",
            target
        ]);
        if (removed.code === 91) throw new SessionMachineError("notFound");
        if (removed.code !== 0) throw new SessionMachineError("failed");
    });
}
