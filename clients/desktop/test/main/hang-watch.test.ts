/**
 * The main-process hang watcher: its worker, run for real, writes `main-stuck`
 * while this thread is blocked and `main-back` once it moves again, and writes
 * nothing for a thread that keeps beating.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTask } from "@/main/current-task";
import { startHangWatch, type HangWatch } from "@/main/hang-watch";

let folder: string;
let watch: HangWatch | null = null;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), "hang-watch-"))));
afterEach(async () => {
    await watch?.stop();
    watch = null;
    rmSync(folder, { recursive: true, force: true });
});

/** Block this thread the way a synchronous call does: nothing else runs meanwhile. */
function blockFor(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

async function linesOf(file: string, wanted: number, timeoutMs = 5_000): Promise<string[]> {
    const until = Date.now() + timeoutMs;
    for (;;) {
        const lines = existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
        if (lines.length >= wanted || Date.now() > until) return lines;
        await sleep(25);
    }
}

describe("the hang watcher", () => {
    it("writes main-stuck while this thread is blocked, then main-back", async () => {
        const file = join(folder, "perf.log");
        watch = startHangWatch(file, 25, [150]);
        expect(watch).not.toBeNull();
        await sleep(100);
        blockFor(600);
        const lines = await linesOf(file, 2);
        expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\S+Z main-stuck ms=\d+ task=none last=\S+$/);
        expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2}T\S+Z main-back ms=\d+ task=none last=\S+$/);
        expect(Number(/ms=(\d+)/.exec(lines[1]!)?.[1])).toBeGreaterThanOrEqual(Number(/ms=(\d+)/.exec(lines[0]!)?.[1]));
    }, 10_000);

    it("names the work that holds this thread, on both lines", async () => {
        const file = join(folder, "perf.log");
        watch = startHangWatch(file, 25, [150]);
        await sleep(100);
        runTask("ipc:desktop:test", () => runTask("fs:readFileSync", () => blockFor(600)));
        const lines = await linesOf(file, 2);
        expect(lines[0]).toContain(" main-stuck ");
        expect(lines[1]).toContain(" main-back ");
        for (const line of lines) expect(line).toContain("task=ipc:desktop:test+fs:readFileSync ");
    }, 10_000);

    it("writes nothing while this thread keeps beating", async () => {
        const file = join(folder, "perf.log");
        watch = startHangWatch(file, 25, [150]);
        await sleep(500);
        expect(existsSync(file)).toBe(false);
    });
});
