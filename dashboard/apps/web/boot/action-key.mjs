/**
 * The key this deployment encrypts server action arguments with, printed for
 * the entrypoint to export as NEXT_SERVER_ACTIONS_ENCRYPTION_KEY.
 *
 * The image is built with a fixed, public key so the ids of server actions are
 * the same from one release to the next and a tab opened before an update keeps
 * working (docker/Dockerfile). A public key must not encrypt anything, so at run
 * time Next is given this one instead: random, made on the first boot and kept
 * on the data volume, which the container being replaced and its replacement
 * both mount.
 */

import { pathToFileURL } from "node:url";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";

/** Whether `value` is 32 bytes in canonical base64. */
function isKey(value) {
    const bytes = Buffer.from(value, "base64");
    return bytes.length === 32 && bytes.toString("base64") === value;
}

function read(path) {
    try {
        return readFileSync(path, "utf8").trim();
    } catch {
        return null;
    }
}

/** The key kept at `path`, made there when there is none. */
export function actionKey(path) {
    const stored = read(path);
    if (stored !== null && isKey(stored)) return stored;
    const made = randomBytes(32).toString("base64");
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, made, { mode: 0o600 });
    try {
        // A damaged file is replaced; a missing one is claimed only if still missing.
        if (stored !== null) renameSync(temporary, path);
        else linkSync(temporary, path);
    } catch (error) {
        if (error.code !== "EEXIST") throw error;
    } finally {
        try {
            unlinkSync(temporary);
        } catch {
            // Already renamed into place.
        }
    }
    const kept = read(path);
    return kept !== null && isKey(kept) ? kept : made;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const given = process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY;
    const dir = process.env.POLARIS_DATA_DIR || "/var/lib/polaris";
    try {
        process.stdout.write(given || actionKey(join(dir, "server-action.key")));
    } catch (error) {
        // Nowhere to keep it: a key for this boot only, never the build's public one.
        console.error(`polaris: could not keep the server action key: ${error.message}`);
        process.stdout.write(randomBytes(32).toString("base64"));
    }
}
