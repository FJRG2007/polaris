/**
 * Where the native engine's file tools may reach: the session's workspace,
 * the folders the person added (`/add-dir`), and - for reading only - the
 * folders the session's own skills and memory live in.
 *
 * A path the model gives is resolved against the shell's folder, then checked
 * twice: as written (no `..` out of every root) and with its symlinks
 * resolved (`Workspace.realpath`), so a link inside the checkout that points
 * at `/etc` or the home is refused like the path it points at. A path that
 * does not exist yet is checked through its nearest existing folder, which is
 * where a write would land.
 *
 * Bash is not confined here: it is a shell, gated by the permission prompt,
 * and its folder is kept inside the same roots by the Bash tool itself.
 *
 * Imports only types from `tools.ts`. Server-free.
 */

import * as path from "node:path";
import type { Workspace } from "@/lib/polar/native/workspace";

export type PathAccess = "read" | "write";

/** The roots of one session; `readOnly` adds to them for reading. */
export interface PathRoots {
    readonly root: string;
    readonly dirs: readonly string[];
    readonly readOnly: readonly string[];
}

/** Whether `target` is `dir` or inside it, as written. Pure. */
export function within(dir: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
    const a = platform === "win32" ? dir.toLowerCase() : dir;
    const b = platform === "win32" ? target.toLowerCase() : target;
    const relative = path.relative(a, b);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** The roots a path of this access may be under. Pure. */
export function rootsFor(roots: PathRoots, access: PathAccess): string[] {
    return [roots.root, ...roots.dirs, ...(access === "read" ? roots.readOnly : [])].map((dir) => path.resolve(dir));
}

/** The sentence a refused path is answered with. */
export function outsideMessage(target: string, roots: readonly string[]): string {
    return `${target} is outside the folders this session may use (${roots.join(", ")}). Work inside them, or ask the user to add the folder with /add-dir.`;
}

/**
 * The absolute path for `given`, or why it is refused. Never throws: a
 * workspace that cannot resolve links is checked as written.
 */
export async function confine(
    ws: Pick<Workspace, "realpath" | "platform">,
    cwd: string,
    roots: PathRoots,
    given: string,
    access: PathAccess
): Promise<{ path: string } | { error: string }> {
    if (given.includes("\0")) return { error: "Remove the null byte from the path." };
    const target = path.resolve(cwd, given);
    const allowed = rootsFor(roots, access);
    if (!allowed.some((dir) => within(dir, target, ws.platform))) return { error: outsideMessage(target, allowed) };
    if (!ws.realpath) return { path: target };
    try {
        const [real, realRoots] = await Promise.all([ws.realpath(target), Promise.all(allowed.map((dir) => ws.realpath!(dir)))]);
        if (!realRoots.some((dir) => within(dir, real, ws.platform))) {
            return { error: `${target} leads through a symbolic link to ${real}, outside the folders this session may use.` };
        }
    } catch {
        return { error: `${target} could not be resolved.` };
    }
    return { path: target };
}

/** What of a session `confineIn` reads. */
export interface ConfinedState {
    readonly cwd: string;
    readonly dirs: readonly string[];
    readonly readRoots: readonly string[];
}

/** `confine` with a session's own folders. */
export function confineIn(
    ws: Pick<Workspace, "realpath" | "platform" | "root">,
    state: ConfinedState,
    given: string,
    access: PathAccess
): Promise<{ path: string } | { error: string }> {
    return confine(ws, state.cwd, { root: ws.root, dirs: state.dirs, readOnly: state.readRoots }, given, access);
}
