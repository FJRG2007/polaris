/**
 * "Copy diagnostics": what this app knows about its own slowdowns, hangs and
 * crashes, as text for the clipboard, so somebody can paste it to whoever helps
 * them without opening a folder.
 *
 * Only the logs written to carry nothing personal go in - `perf.log` (numbers
 * and short tokens, `perf-log.ts`) and `startup.log` (`startup-log.ts`) - never
 * `plugins.log` or `links.log`, which keep words and addresses. Each file is
 * read from its end and bounded, so a large log cannot stall the copy. Free of
 * Electron so the tests run it against a folder of their own.
 */

import { join } from "node:path";
import { open } from "node:fs/promises";

/** The most of one file read, from its end. */
export const DIAGNOSTICS_FILE_BYTES = 64 * 1024;

/** The most `perf.log` lines kept, newest last. */
export const DIAGNOSTICS_PERF_LINES = 300;

/** The most `startup.log` lines kept. */
export const DIAGNOSTICS_STARTUP_LINES = 20;

export interface DiagnosticsAbout {
    readonly version: string;
    readonly electron: string;
    readonly os: string;
    readonly uptimeSeconds: number;
}

/** The last `bytes` of a file, or "" when it is missing or unreadable. */
export async function readTail(file: string, bytes: number = DIAGNOSTICS_FILE_BYTES): Promise<string> {
    let handle;
    try {
        handle = await open(file, "r");
        const { size } = await handle.stat();
        const length = Math.min(size, bytes);
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, size - length);
        const text = buffer.toString("utf8");
        // Cut into the middle of a line: drop that partial first line.
        return size > length ? text.slice(text.indexOf("\n") + 1) : text;
    } catch {
        return "";
    } finally {
        await handle?.close().catch(() => undefined);
    }
}

function lastLines(text: string, max: number): string[] {
    return text.split(/\r?\n/).filter((line) => line.length > 0).slice(-max);
}

/** The report: what this app is, then the newest lines of each log. */
export async function diagnosticsReport(folder: string, about: DiagnosticsAbout, now: Date = new Date()): Promise<string> {
    const [previous, current, startup] = await Promise.all([
        readTail(join(folder, "perf.log.1")),
        readTail(join(folder, "perf.log")),
        readTail(join(folder, "startup.log"))
    ]);
    const perf = lastLines(`${previous}\n${current}`, DIAGNOSTICS_PERF_LINES);
    const starts = lastLines(startup, DIAGNOSTICS_STARTUP_LINES);
    return [
        "Polaris desktop diagnostics",
        `at ${now.toISOString()}`,
        `version ${about.version} electron ${about.electron} os ${about.os} uptime ${Math.round(about.uptimeSeconds)}s`,
        "",
        "-- perf.log",
        ...(perf.length > 0 ? perf : ["(empty)"]),
        "",
        "-- startup.log",
        ...(starts.length > 0 ? starts : ["(empty)"]),
        ""
    ].join("\n");
}
