import * as path from "node:path";
import * as url from "node:url";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * The Desktop workflow starts for every source the app is built from.
 *
 * The app compiles files of the dashboard's packages, and one of them once
 * changed without starting this check, which left main failing for everybody
 * else's change. The compiler's own file list is the truth: a new import is a
 * change to a file already listed, so this runs in time to name what is missing.
 */

const desktop = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "..", "..");
const repo = path.join(desktop, "..", "..");

interface Trigger { event: string; keys: Record<string, string[]>; }
interface Filters {
    readTriggers(source: string): Trigger[];
    triggers(paths: string[], file: string): boolean;
}

/** Read by the styles build, not by the compiler. */
const BUILD_ONLY = ["dashboard/packages/ui/src/search/search-styles.mjs"];

function dashboardSources(): string[] {
    const tsc = path.join(desktop, "node_modules", "typescript", "bin", "tsc");
    const listed = execFileSync(process.execPath, [tsc, "--noEmit", "--listFilesOnly", "-p", desktop], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const sources = listed.split(/\r?\n/)
        .filter(Boolean)
        .map((file) => path.relative(repo, path.resolve(desktop, file)).replaceAll("\\", "/"))
        .filter((file) => file.startsWith("dashboard/") && !file.includes("/node_modules/"));
    return [...sources, ...BUILD_ONLY];
}

describe("the Desktop workflow's path filter", () => {
    it("starts for every dashboard file the app is built from", async () => {
        const script = url.pathToFileURL(path.join(repo, ".github", "scripts", "workflow-triggers.mjs")).href;
        const filters = await import(/* @vite-ignore */ script) as Filters;
        const events = filters.readTriggers(readFileSync(path.join(repo, ".github", "workflows", "desktop.yml"), "utf8").replaceAll("\r\n", "\n"));
        const sources = dashboardSources();
        expect(sources.length).toBeGreaterThan(20);
        expect(events.map((entry) => entry.event).sort()).toEqual(["pull_request", "push"]);
        for (const { event, keys } of events) {
            const missed = sources.filter((file) => !filters.triggers(keys.paths ?? [], file));
            expect(missed, `add these to the ${event} paths of .github/workflows/desktop.yml`).toEqual([]);
        }
    }, 60_000);
});
