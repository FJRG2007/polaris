/**
 * Where the built `polaris-agent` bundle is (`scripts/build-native-agent.mjs`),
 * and how a session gets it: the boot downloads it from this instance
 * (`/api/agents/native/bundle`) and checks its digest before running it.
 */

import { join } from "node:path";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";

export const NATIVE_BUNDLE_FILE = "polaris-agent.mjs";

/** The bundle's route on this instance. */
export const NATIVE_BUNDLE_ROUTE = "/api/agents/native/bundle";

/** Where the build put it: beside the app in development, and under the app's
 *  own folder in the standalone tree, which runs from the workspace root. */
export function nativeBundleDir(cwd: string = process.cwd()): string | null {
    const candidates = [join(cwd, "native-agent"), join(cwd, "apps", "web", "native-agent")];
    return candidates.find((dir) => existsSync(join(dir, NATIVE_BUNDLE_FILE))) ?? null;
}

/** The bundle's digest and size, as a runner on a person's computer checks it
 *  (`native-agent` in the runner protocol). */
export interface NativeBundleFacts {
    readonly sha256: string;
    readonly bytes: number;
}

let known: { readonly file: string; readonly mtimeMs: number; readonly size: number; readonly facts: NativeBundleFacts } | null = null;

/**
 * The built bundle's SHA-256 and size, or null when this instance has none.
 * Hashed once per build: the file is read again only when its size or time
 * changed, so a session start does not reread megabytes each time.
 */
export async function nativeBundleFacts(cwd: string = process.cwd()): Promise<NativeBundleFacts | null> {
    const dir = nativeBundleDir(cwd);
    if (!dir) return null;
    const file = join(dir, NATIVE_BUNDLE_FILE);
    try {
        const info = await stat(file);
        if (known && known.file === file && known.mtimeMs === info.mtimeMs && known.size === info.size) return known.facts;
        const contents = await readFile(file);
        const facts = { sha256: createHash("sha256").update(contents).digest("hex"), bytes: contents.byteLength };
        known = { file, mtimeMs: info.mtimeMs, size: info.size, facts };
        return facts;
    } catch {
        return null;
    }
}
