/**
 * Build and run the key store harness (`main.ts`) in a real Electron. Exits with
 * Electron's code, so a failed case fails the command. No display is needed on
 * Windows or macOS: the harness opens no window.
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
const out = mkdtempSync(join(tmpdir(), "polaris-key-store-harness-"));

try {
    await build({ ...mainNode, entryPoints: [join(HERE, "main.ts")], outfile: join(out, "main.js"), logLevel: "warning", alias: { ...mainNode.alias, "@": join(DESKTOP, "src") } });
    const electron = createRequire(import.meta.url)("electron");
    const code = await new Promise((resolve) => {
        const child = spawn(electron, [join(out, "main.js"), "--mute-audio"], { stdio: "inherit", windowsHide: true });
        child.on("exit", (exit) => resolve(exit ?? 1));
        child.on("error", () => resolve(1));
    });
    process.exitCode = Number(code);
} finally {
    rmSync(out, { recursive: true, force: true });
}
