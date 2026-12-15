/**
 * Build and run the Quick AI paste harness (`main.ts`) in a real Electron. Exits with
 * Electron's code, so a failed case fails the command. It opens windows and
 * presses keys on the desktop it runs on: Windows CI only.
 */

import { build } from "esbuild";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { mainNode } from "../../../build/node-build.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = join(HERE, "../../..");
const out = mkdtempSync(join(tmpdir(), "polaris-quick-paste-harness-"));

try {
    await build({ ...mainNode, entryPoints: [join(HERE, "main.ts")], outfile: join(out, "main.js"), logLevel: "warning", alias: { ...mainNode.alias, "@": join(DESKTOP, "src") } });
    const electron = createRequire(import.meta.url)("electron");
    const code = await new Promise((resolve) => {
        const child = spawn(electron, [join(out, "main.js"), "--mute-audio"], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
        let said = "";
        child.stdout.on("data", (chunk) => {
            process.stdout.write(chunk);
            said += chunk.toString("utf8");
        });
        // An Electron that quit before its last line (a window-all-closed quit) exits 0 having run nothing more.
        child.on("exit", (exit) => resolve(exit === 0 && !said.includes("every case passed") ? 1 : (exit ?? 1)));
        child.on("error", () => resolve(1));
    });
    process.exitCode = Number(code);
} finally {
    rmSync(out, { recursive: true, force: true });
}
