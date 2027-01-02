/** Measuring and dropping a machine's downloaded packages, and nothing else. */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";

vi.mock("@/lib/agents/machine/processes", () => ({ inMachine: async () => null }));

import { CLEAR_SCRIPT, readCaches, SIZES_SCRIPT } from "@/lib/agents/machine/caches";

const home = mkdtempSync(join(tmpdir(), "machine-caches-"));
const sh = (script: string) =>
    spawnSync("sh", ["-c", script], {
        windowsHide: true,
        encoding: "utf8",
        env: { ...process.env, HOME: home }
    }).stdout;

afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("the packages a machine keeps", () => {
    it("adds up a tool's folders, largest first, without the empty ones", () => {
        const printed = "cache npm 2048\ncache go 1024\ncache go 4096\ncache pip 4\nnoise";
        expect(readCaches(printed)).toEqual({
            caches: [
                { tool: "go", bytes: 5120 * 1024 },
                { tool: "npm", bytes: 2048 * 1024 }
            ]
        });
    });

    it.skipIf(process.platform !== "linux")(
        "removes the caches, never what a link leads to",
        () => {
            mkdirSync(join(home, ".npm/_cacache"), { recursive: true });
            writeFileSync(join(home, ".npm/_cacache/blob"), "x".repeat(2 * 1024 * 1024));
            writeFileSync(join(home, ".npm/kept"), "mine");
            mkdirSync(join(home, "project"));
            writeFileSync(join(home, "project/work"), "mine");
            mkdirSync(join(home, ".cache"));
            symlinkSync(join(home, "project"), join(home, ".cache/pip"));

            const tools = readCaches(sh(SIZES_SCRIPT)).caches.map((cache) => cache.tool);
            expect(tools).toEqual(["npm"]);
            expect(sh(CLEAR_SCRIPT)).toContain("cleared");
            expect(existsSync(join(home, ".npm/_cacache"))).toBe(false);
            expect(existsSync(join(home, ".npm/kept"))).toBe(true);
            expect(existsSync(join(home, "project/work"))).toBe(true);
        }
    );
});
