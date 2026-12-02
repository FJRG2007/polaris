/**
 * Carrying the repository's memory to Polaris after each native turn.
 *
 * A container session's boot writes `memory-sync.sh` into the state folder
 * (`session-memory.ts` `memorySyncScript`), runs it with `restore` before the
 * agent starts, and a CLI's hook script runs it again on every `Stop` and
 * `SessionEnd` to upload what the agent kept (its memory folder and Enigma's
 * handoff pages). `polaris-agent` posts its hooks itself, so it starts the
 * same script at the same moments (`withTurnEndSync` in `hooks.ts`).
 *
 * The script holds the session's token and checks every path itself; nothing
 * here reads or passes a secret. It runs detached and in the background, like
 * the hook script's `( ... &)`, so an upload never holds a turn up, and a
 * one-turn run (`-p`) may exit while it finishes. Server-free.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawn } from "node:child_process";

/** The script's name in the session's state folder. */
export const MEMORY_SYNC_FILE = "memory-sync.sh";

/** The script, when the boot wrote one into `stateDir` (an absolute folder),
 *  or null: a session that carries no memory (a person's computer, a shared
 *  home, a workspace with no repository). */
export function memorySyncScriptIn(stateDir: string | null, exists: (file: string) => boolean = fs.existsSync): string | null {
    if (!stateDir || !path.isAbsolute(stateDir)) return null;
    const file = path.join(stateDir, MEMORY_SYNC_FILE);
    return exists(file) ? file : null;
}

/** What starting a program needs here; `child_process.spawn` in the agent. */
export type SpawnDetached = (
    command: string,
    args: readonly string[],
    options: { detached: true; stdio: "ignore" }
) => { once(event: "exit" | "error", listener: () => void): unknown; unref(): void };

/**
 * A function that uploads the memory now: one upload at a time, and a turn
 * that ends while one runs gets one more after it, so the last turn's memory
 * is always the one stored.
 */
export function memorySyncRunner(file: string, spawnImpl: SpawnDetached = spawn as unknown as SpawnDetached): () => void {
    let running = false;
    let again = false;
    const start = () => {
        running = true;
        let settled = false;
        const done = () => {
            if (settled) return;
            settled = true;
            running = false;
            if (again) {
                again = false;
                start();
            }
        };
        const child = spawnImpl("sh", [file], { detached: true, stdio: "ignore" });
        child.once("error", done);
        child.once("exit", done);
        child.unref();
    };
    return () => {
        if (running) {
            again = true;
            return;
        }
        start();
    };
}
