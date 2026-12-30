/**
 * Runs the shell host (`shell-host.mjs`) in its own container.
 *
 * The dashboard copies this bundle onto the shared volume at boot. A newer one
 * is picked up by ending this process once it holds no shell, so the restart
 * policy starts it again on the new file: code never changes under a session.
 */

import { readFileSync, statSync } from "node:fs";
import { createShellHost } from "./shell-host.mjs";
import { openSshSession, redeemTicket } from "./ssh-shell.mjs";
import {
    DEFAULT_IDLE_MINUTES,
    DEFAULT_SCROLLBACK_BYTES,
    createSessionRegistry,
    positiveInt
} from "./terminal-sessions.mjs";

const dir = process.env.POLARIS_DESKTOP_GATEWAY_DIR || "/desktop-gateway";
const bundle = `${dir}/shell-host-service.bundle.cjs`;
const port = positiveInt(process.env.POLARIS_SHELL_HOST_PORT, 3003);
const base = process.env.POLARIS_SHELL_CALLBACK_URL || "http://web:3000";

/** The key the dashboard writes on the volume, or "" until it has. */
function secret() {
    try {
        return readFileSync(`${dir}/secret`, "utf8").trim();
    } catch {
        return "";
    }
}

function bundleStamp() {
    try {
        const stat = statSync(bundle);
        return `${stat.mtimeMs}:${stat.size}`;
    } catch {
        return "";
    }
}

const sessions = createSessionRegistry({
    idleMs: positiveInt(process.env.POLARIS_TERMINAL_IDLE_MINUTES, DEFAULT_IDLE_MINUTES) * 60_000,
    scrollbackBytes: positiveInt(process.env.POLARIS_TERMINAL_SCROLLBACK_BYTES, DEFAULT_SCROLLBACK_BYTES)
});
const host = createShellHost({
    sessions,
    secret,
    base,
    openSsh: openSshSession,
    redeem: (token) => redeemTicket({ base, key: secret(), token })
});
host.server.listen(port, () => console.log(`polaris shell host: listening on ${port}`));

const stamp = bundleStamp();
setInterval(() => sessions.sweep(), 60_000).unref();
setInterval(() => void host.checkStanding(), 60_000).unref();
setInterval(() => {
    if (bundleStamp() !== stamp && host.idle()) process.exit(0);
}, 15_000).unref();

// Stopped for real (the machine, or a release that changes this service): close
// each SSH connection so the servers hang their shells up at once.
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => {
        sessions.endAll(1001, "going away");
        setTimeout(() => process.exit(0), 500).unref();
    });
}
