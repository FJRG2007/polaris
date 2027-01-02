/**
 * Polaris's own agent (`polaris-agent`, engine `polaris-native`) on this
 * computer: the runner feature `native-agent`.
 *
 * Unlike the coding CLIs, nothing is installed for it ahead of time. Each
 * `session.start` for it names the bundle's path on the Polaris this runner is
 * connected to and the SHA-256 it must have, over the authenticated socket.
 * The runner fetches that path from the address it already dials (never an
 * address in the frame), refuses a copy whose digest differs, and keeps it by
 * digest, so the next session of the same build starts without a download.
 *
 * It then runs as any CLI does, in a terminal of its own: `node <bundle>`,
 * with the managed Node the toolchain put first on the PATH (else the one the
 * computer has). Only when neither exists does it fall back to this app's own
 * binary as Node (`ELECTRON_RUN_AS_NODE`), which works where the RunAsNode fuse
 * is on - a development build; the released app keeps that fuse off, and the
 * toolchain's Node is always there once a session has been prepared.
 *
 * The launch variables (the session's token among them) go into the agent's
 * environment and nowhere else: not its command line, not a log, not a frame.
 *
 * Pure apart from what is handed in, so it is tested with fakes.
 */

import { createHash } from "node:crypto";
import { join } from "node:path";
import * as clis from "../../../../../dashboard/packages/core/src/agent-clis";
import { NATIVE_BUNDLE_MAX_BYTES, type RunnerNativeLaunch } from "../../../../../dashboard/packages/core/src/runner-protocol";
import { sha256Matches } from "@toolchain/index";
import { findOnPath, resumeWords, type SessionStart } from "./launch";

/** The engine's id, as a `session.start` names it. */
export const NATIVE_CLI = clis.NATIVE_AGENT_CLI;

/** How long a bundle download may take. */
const DOWNLOAD_TIMEOUT_MS = 120_000;

export type NativeBundle = RunnerNativeLaunch["bundle"];

export interface BundleDeps {
    /** The Polaris this runner is connected to (an origin), or null. */
    readonly server: string | null;
    readonly fetch: (url: string, init: { signal: AbortSignal; }) => Promise<Response>;
    /** A file's bytes, or null when it is not there. */
    readonly readFile: (file: string) => Promise<Uint8Array | null>;
    readonly writeFile: (file: string, data: Uint8Array) => Promise<void>;
    readonly rename: (from: string, to: string) => Promise<void>;
    readonly mkdir: (dir: string) => Promise<void>;
    /** The names in a folder; empty when it is not there. */
    readonly list: (dir: string) => Promise<string[]>;
    readonly remove: (file: string) => Promise<void>;
}

export type BundleAnswer = { ok: true; file: string; } | { ok: false; reason: "download" | "digest"; };

/** Where bundles are kept, under the runner's own folder. */
export function bundleDir(root: string): string {
    return join(root, "native");
}

/** One build's file, named by its digest. */
export function bundleFile(root: string, sha256: string): string {
    return join(bundleDir(root), `polaris-agent-${sha256}.mjs`);
}

export function sha256Hex(data: Uint8Array): string {
    return createHash("sha256").update(data).digest("hex");
}

/** The body, or null past `max` bytes or on a broken stream. */
async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > max) return null;
    if (!response.body) return null;
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > max) {
                await reader.cancel().catch(() => undefined);
                return null;
            }
            chunks.push(value);
        }
    } catch {
        return null;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}

/**
 * The bundle as a local file whose digest is the one the frame named:
 * the kept copy when it still matches, else a fresh download from this
 * runner's Polaris, written beside it and renamed into place. Older builds
 * are cleared once a new one is in place.
 */
export async function ensureBundle(bundle: NativeBundle, root: string, deps: BundleDeps): Promise<BundleAnswer> {
    const file = bundleFile(root, bundle.sha256);
    const kept = await deps.readFile(file).catch(() => null);
    if (kept && sha256Matches(sha256Hex(kept), bundle.sha256)) return { ok: true, file };
    if (!deps.server) return { ok: false, reason: "download" };
    let url: URL;
    try {
        // A path, resolved against the Polaris this runner dials: the frame
        // cannot send it anywhere else.
        url = new URL(bundle.path, deps.server);
        if (url.origin !== new URL(deps.server).origin) return { ok: false, reason: "download" };
    } catch {
        return { ok: false, reason: "download" };
    }
    let response: Response;
    try {
        response = await deps.fetch(url.href, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    } catch {
        return { ok: false, reason: "download" };
    }
    if (!response.ok) return { ok: false, reason: "download" };
    const body = await readCapped(response, Math.min(bundle.bytes, NATIVE_BUNDLE_MAX_BYTES));
    // Longer than announced, cut short, or altered: never run.
    if (!body || body.byteLength !== bundle.bytes || !sha256Matches(sha256Hex(body), bundle.sha256)) return { ok: false, reason: "digest" };
    const dir = bundleDir(root);
    await deps.mkdir(dir);
    const part = `${file}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.part`;
    await deps.writeFile(part, body);
    await deps.rename(part, file);
    // Each build replaces the last; a session already running read its copy at start.
    for (const name of await deps.list(dir).catch(() => [] as string[])) {
        const path = join(dir, name);
        if (path !== file && /^polaris-agent-[0-9a-f]{64}\.mjs$/.test(name)) await deps.remove(path).catch(() => undefined);
    }
    return { ok: true, file };
}

/** The session's MCP registration, as the container boot writes it: Polaris's
 *  own server with the session's token. Kept in the session's state folder. */
export function nativeMcpConfig(native: RunnerNativeLaunch): Record<string, unknown> {
    return {
        mcpServers: {
            polaris: {
                type: "http",
                url: `${native.env.POLARIS_URL.replace(/\/+$/, "")}/api/mcp`,
                headers: { Authorization: `Bearer ${native.env.POLARIS_SESSION_TOKEN}` }
            }
        }
    };
}

/** This app's own binary, and whether it may run as Node. */
export interface NodeFallback {
    readonly execPath: string;
    readonly runAsNode: boolean;
}

export type NativeLaunchAnswer = { ok: true; command: string; args: string[]; env: Record<string, string>; } | { ok: false; reason: "node" | "launch"; };

/**
 * The agent's program, arguments and environment: Node on the session's PATH
 * (the toolchain's first), or this app as Node, running the bundle in its
 * interactive mode, which takes each pasted prompt as a turn and Ctrl+C as an
 * interrupt like any CLI's terminal.
 */
export function nativeLaunch(
    start: SessionStart,
    bundle: string,
    env: Record<string, string>,
    platform: string,
    exists: (file: string) => boolean,
    fallback: NodeFallback | null,
    dirs: { readonly workdir: string; readonly stateDir: string; }
): NativeLaunchAnswer {
    const native = start.native;
    if (!native) return { ok: false, reason: "launch" };
    const node = findOnPath("node", env, platform, exists);
    if (!node && !fallback?.runAsNode) return { ok: false, reason: "node" };
    return {
        ok: true,
        command: node ?? fallback!.execPath,
        args: resumeWords(NATIVE_CLI, [bundle, ...(clis.permissionModeArgs(NATIVE_CLI, start.permissionMode) ?? [])], start.resume),
        env: {
            ...env,
            ...(node ? {} : { ELECTRON_RUN_AS_NODE: "1" }),
            ...native.env,
            POLARIS_PLACE: "computer",
            POLARIS_WORKDIR: dirs.workdir,
            POLARIS_STATE_DIR: dirs.stateDir,
            POLARIS_WORKFLOW_SIZE: start.workflowSize ?? "",
            POLARIS_MAX_AGENTS: start.maxAgents ? String(start.maxAgents) : "",
            TERM: "xterm-256color",
            COLORTERM: "truecolor"
        }
    };
}

/** What a mid-session settings change is typed into the agent as: its own
 *  slash commands, read after the turn in progress. */
export function nativeSettingsLines(settings: { permissionMode?: string; model?: string; effort?: string; }): string[] {
    const lines: string[] = [];
    if (settings.model && /^[A-Za-z0-9][A-Za-z0-9._:/@\[\]-]{0,199}$/.test(settings.model)) lines.push(`/model ${settings.model}`);
    if (settings.effort && (clis.AGENT_EFFORT_LEVELS as readonly string[]).includes(settings.effort)) lines.push(`/effort ${settings.effort}`);
    const mode = settings.permissionMode ? clis.permissionModeArgs(NATIVE_CLI, settings.permissionMode as clis.SessionPermissionMode)?.[1] : undefined;
    if (mode) lines.push(`/config mode=${mode}`);
    return lines;
}
