/** The apps of a Linux desktop, from its `.desktop` files. Pure apart from reading them. */

import type { StartApp } from "../engine";
import { join, isAbsolute } from "node:path";
import { readdir, readFile } from "node:fs/promises";
import { accessSync, constants, realpathSync } from "node:fs";

/** The program an `Exec=` line starts: its first word, past any `env NAME=value`. */
export function execProgram(exec: string): string | null {
    const words = exec.match(/"[^"]*"|\S+/g)?.map((word) => word.replace(/^"|"$/g, "")) ?? [];
    let at = 0;
    if (words[at] === "env" || words[at]?.endsWith("/env")) at += 1;
    while (words[at]?.includes("=") && !words[at]!.includes("/")) at += 1;
    return words[at] ?? null;
}

export function parseDesktopEntry(text: string): { name: string; exec: string; } | null {
    const values = new Map<string, string>();
    let inside = false;
    for (const line of text.split("\n")) {
        const trimmed = line.trim();
        if (trimmed.startsWith("[")) inside = trimmed === "[Desktop Entry]";
        const at = trimmed.indexOf("=");
        if (inside && at > 0) values.set(trimmed.slice(0, at).trim(), trimmed.slice(at + 1).trim());
    }
    const name = values.get("Name");
    const exec = values.get("Exec");
    if (!name || !exec || values.get("Type") !== "Application" || values.get("NoDisplay") === "true" || values.get("Hidden") === "true") return null;
    return { name, exec };
}

/** The file a program name runs, links followed, as `/proc/<pid>/exe` would name it. */
function resolveProgram(program: string, path: string): string | null {
    for (const candidate of isAbsolute(program) ? [program] : path.split(":").filter(Boolean).map((folder) => join(folder, program))) {
        try {
            accessSync(candidate, constants.X_OK);
            return realpathSync(candidate);
        } catch {
            // Not there.
        }
    }
    return null;
}

export async function desktopApps(folders: readonly string[], path = process.env["PATH"] ?? ""): Promise<StartApp[]> {
    const found: StartApp[] = [];
    for (const folder of folders) {
        for (const entry of await readdir(folder).catch(() => [] as string[])) {
            if (!entry.endsWith(".desktop")) continue;
            const shortcut = join(folder, entry);
            const parsed = parseDesktopEntry(await readFile(shortcut, "utf8").catch(() => ""));
            const program = parsed && execProgram(parsed.exec);
            const resolved = program ? resolveProgram(program, path) : null;
            if (parsed && resolved) found.push({ name: parsed.name, path: resolved, shortcut });
        }
    }
    return found;
}
