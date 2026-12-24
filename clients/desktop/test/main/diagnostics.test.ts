/**
 * "Copy diagnostics": the report carries the app's version and the newest
 * lines of perf.log (the rotated file first) and startup.log, never the logs
 * that keep words, and reads a large file only from its end.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DIAGNOSTICS_PERF_LINES, diagnosticsReport, readTail } from "@/main/diagnostics";

let folder: string;
beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), "diagnostics-"))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const ABOUT = { version: "0.1.190", electron: "44.3.0", os: "win32-10.0.26100-x64", uptimeSeconds: 61.4 };
const AT = new Date("2026-12-06T10:00:00.000Z");

describe("the diagnostics report", () => {
    it("holds the version and both perf files in order, and startup.log", async () => {
        writeFileSync(join(folder, "perf.log.1"), "2026-12-06T09:00:00.000Z loop p99=812 max=20113\n");
        writeFileSync(join(folder, "perf.log"), "2026-12-06T09:59:00.000Z main-stuck ms=5003\n");
        writeFileSync(join(folder, "startup.log"), "2026-12-06T08:00:00.000Z 0.1.190 manual bundle=+1\n");
        writeFileSync(join(folder, "plugins.log"), "2026-12-06T09:00:00.000Z plugin id=x \"somebody's words\"\n");
        const report = await diagnosticsReport(folder, ABOUT, AT);
        expect(report).toContain("version 0.1.190 electron 44.3.0 os win32-10.0.26100-x64 uptime 61s");
        expect(report.indexOf("loop p99=812")).toBeLessThan(report.indexOf("main-stuck ms=5003"));
        expect(report).toContain("0.1.190 manual bundle=+1");
        expect(report).not.toContain("somebody's words");
    });

    it("says empty for logs that do not exist yet", async () => {
        const report = await diagnosticsReport(folder, ABOUT, AT);
        expect(report.match(/\(empty\)/g)).toHaveLength(2);
    });

    it("keeps only the newest perf lines", async () => {
        const lines = Array.from({ length: DIAGNOSTICS_PERF_LINES + 50 }, (_, index) => `2026-12-06T09:00:00.000Z loop n=${index}`);
        writeFileSync(join(folder, "perf.log"), `${lines.join("\n")}\n`);
        const report = await diagnosticsReport(folder, ABOUT, AT);
        expect(report).toContain(`n=${DIAGNOSTICS_PERF_LINES + 49}`);
        expect(report).not.toContain("loop n=0\n");
    });

    it("reads a large file from its end, from a whole line", async () => {
        writeFileSync(join(folder, "big.log"), `${"x".repeat(100)}\nfirst whole\nlast\n`);
        expect(await readTail(join(folder, "big.log"), 20)).toBe("first whole\nlast\n");
        expect(await readTail(join(folder, "missing.log"))).toBe("");
    });
});
