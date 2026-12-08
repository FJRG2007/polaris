/**
 * The key the dashboard and the standalone remote desktop gateway share, on a
 * volume both mount.
 *
 * The gateway is a container of its own so that a session outlives the
 * dashboard's update, and it needs a key to check the tickets the dashboard
 * signs and to call back into it. That key cannot be the instance's auth
 * secret: the gateway would then hold the value every sign-in is sealed with.
 * And it cannot travel through `.env`, which is only ever written by a script
 * and never reconciled in the limited edition. So the dashboard mints a key of
 * its own here at startup, the gateway reads the file, and an install that
 * never ran a script has one from its first boot after the update.
 *
 * Written 0600: the gateway runs as the same `node` user the dashboard does,
 * which is why the mount point is created for that user in the Dockerfile.
 *
 * Server-only.
 */

import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { coalescer } from "@/lib/coalesce";
import { chmod, readFile, stat, writeFile } from "node:fs/promises";

/** The volume the dashboard and the gateway mount. */
export function desktopGatewayDir(): string {
    return process.env.POLARIS_DESKTOP_GATEWAY_DIR ?? "/desktop-gateway";
}

/** The file the gateway is pointed at by `POLARIS_DESKTOP_SECRET_FILE`. */
export function desktopGatewaySecretFile(): string {
    return join(desktopGatewayDir(), "secret");
}

/** How long a failure stands before the file is tried again: every ticket asks
 *  for the key, and a deployment with no volume would otherwise log once per
 *  session opened. */
const RETRY_AFTER_MS = 30_000;

let cached: { file: string; key: string } | null = null;
let missed: { file: string; at: number } | null = null;
const inflight = coalescer<string | null>();

/** Throw the cached key away. For tests; the file never changes under a running process. */
export function forgetDesktopGatewayKey(): void {
    cached = null;
    missed = null;
    inflight.forget();
}

/**
 * Read the key, or mint it. Null when the volume is not there - a dev run
 * outside compose, or a compose file older than the image - and then tickets
 * are signed with the auth secret, which the sidecar gateway still accepts.
 *
 * Idempotent: a key already on disk is read, never replaced, because the
 * gateway read it once at start and a new one would refuse every ticket after.
 */
export async function ensureDesktopGatewayKey(): Promise<string | null> {
    const file = desktopGatewaySecretFile();
    if (cached?.file === file) return cached.key;
    if (missed?.file === file && Date.now() - missed.at < RETRY_AFTER_MS) return null;
    return inflight.run(file, () => resolve(file));
}

async function resolve(file: string): Promise<string | null> {
    const existing = await load(file);
    if (existing.key) await secure(file);
    const key = existing.key ?? (existing.read ? await mint(file) : null);
    if (key) {
        cached = { file, key };
        missed = null;
    } else {
        missed = { file, at: Date.now() };
    }
    return key;
}

/**
 * Write a key nobody has written yet. Created exclusively, because two
 * dashboards starting together is the ordinary case during an update, and the
 * loser reads back what the winner wrote so both sign with one key.
 */
async function mint(file: string): Promise<string | null> {
    const key = randomBytes(32).toString("base64url");
    if (await write(file, key, "wx")) return key;
    // A file that was read and is empty holds no key anybody could be using.
    const raced = await load(file);
    if (raced.key || !raced.read) return raced.key;
    return (await write(file, key, "w")) ? key : null;
}

async function write(file: string, key: string, flag: "w" | "wx"): Promise<boolean> {
    try {
        await writeFile(file, `${key}\n`, { encoding: "utf8", mode: 0o600, flag });
        await secure(file);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "EEXIST") return false;
        console.error(
            "polaris: could not write the remote desktop gateway key:",
            error instanceof Error ? error.message : error
        );
        return false;
    }
}

/** Take the group and others bits off a key somebody else left readable. Never throws. */
async function secure(file: string): Promise<void> {
    try {
        if (((await stat(file)).mode & 0o077) === 0) return;
        await chmod(file, 0o600);
    } catch (error) {
        console.error(
            "polaris: could not restrict who may read the remote desktop gateway key:",
            error instanceof Error ? error.message : error
        );
    }
}

/**
 * What is in the file, and whether it could be looked at. A missing file counts
 * as read - the first boot - and a file that could not be read is never
 * replaced, since the gateway may be holding exactly that key.
 */
async function load(file: string): Promise<{ read: boolean; key: string | null }> {
    try {
        const key = (await readFile(file, "utf8")).trim();
        return { read: true, key: key || null };
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { read: true, key: null };
        console.error(
            "polaris: could not read the remote desktop gateway key:",
            error instanceof Error ? error.message : error
        );
        return { read: false, key: null };
    }
}
