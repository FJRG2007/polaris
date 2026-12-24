/**
 * The Claude Agent SDK on the Polaris server, for "Claude (your
 * subscription)" turns no computer of the person's is online to run.
 *
 * The same SDK release the desktop runner installs
 * (`TOOLCHAIN_CLAUDE_AGENT_SDK`), with the Claude Code binary its own package
 * ships for this platform (`@anthropic-ai/claude-agent-sdk-<platform>`, the
 * optional dependency the SDK resolves `claude` from). Both are npm tarballs
 * held to the integrity pinned here, fetched the first time a turn needs them
 * and unpacked into a directory of their own; nothing is bundled into the
 * image, so a deployment that never uses the subscription never downloads it,
 * and an existing install needs no new setting to use it.
 *
 * Only glibc Linux on x64 or arm64 is served - the platform the dashboard
 * image runs on. Anywhere else the server path is simply not offered.
 *
 * Server-only.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import * as pins from "@polaris/core/toolchain";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";

/** The part of `@anthropic-ai/claude-agent-sdk` a turn uses. */
export interface ClaudeSdk {
    query(input: { prompt: string; options: Record<string, unknown> }): AsyncIterable<unknown> & { interrupt?: () => Promise<void> };
}

export type ServerPlatform = "linux-x64" | "linux-arm64";

/** The Claude Code binary package per SDK release and platform: npm's
 *  `dist.integrity` for each, read from the registry for that release. A
 *  release with no entry here is not run on the server, so bumping the SDK pin
 *  without these is a server path switched off, which a test catches. */
export const PLATFORM_PINS: Readonly<Record<string, Readonly<Record<ServerPlatform, string>>>> = {
    "0.3.316": {
        "linux-x64": "sha512-+csYyGkHziNp4It+ZykqTmXRZBuNrieTiBnji+zwAxNmLLCWz8xEWjNmwhaLPIMpUiaYREkDhZXt/AS6xXta5w==",
        "linux-arm64": "sha512-+lm9XSw/em14yMZ41fbo80kfblbylfBQc9nYS6GgLoZVvgT3wSeEbv88v+mEK/jFw9g3VCH4ZI01sjNM34o7uw=="
    }
};

/** The platform this process can run Claude Code on, or null. */
export function serverPlatform(
    platform: string = process.platform,
    arch: string = process.arch,
    glibc: boolean = runsOnGlibc()
): ServerPlatform | null {
    if (platform !== "linux" || !glibc) return null;
    if (arch === "x64") return "linux-x64";
    if (arch === "arm64") return "linux-arm64";
    return null;
}

let onGlibc: boolean | null = null;

/** Whether this process runs on glibc, read once: a diagnostic report names
 *  the glibc it runs on and has no such field under musl. */
function runsOnGlibc(): boolean {
    if (onGlibc === null) {
        const report = typeof process.report?.getReport === "function" ? (process.report.getReport() as { header?: { glibcVersionRuntime?: string } }) : null;
        onGlibc = typeof report?.header?.glibcVersionRuntime === "string";
    }
    return onGlibc;
}

/** What to fetch for a platform: the SDK and its binary package, each with
 *  the integrity it must have. Null when this release is not pinned for it. Pure. */
export function downloadsFor(platform: ServerPlatform, sdk = pins.TOOLCHAIN_CLAUDE_AGENT_SDK): { name: string; url: string; integrity: string }[] | null {
    const binary = PLATFORM_PINS[sdk.version]?.[platform];
    if (!binary) return null;
    const binaryName = `${sdk.name}-${platform}`;
    return [
        { name: sdk.name, url: pins.npmTarballUrl(sdk.name, sdk.version), integrity: sdk.integrity },
        { name: binaryName, url: pins.npmTarballUrl(binaryName, sdk.version), integrity: binary }
    ];
}

/** Whether bytes match an npm `sha512-<base64>` integrity. Pure. */
export function matchesIntegrity(bytes: Uint8Array, integrity: string): boolean {
    const [algorithm, expected] = integrity.split("-", 2);
    if (algorithm !== "sha512" || !expected) return false;
    return createHash("sha512").update(bytes).digest("base64") === expected;
}

/** Most bytes one tarball may be: the binary package is about 100 MB packed. */
const MOST_BYTES = 400 * 1024 * 1024;
/** How long one download may take. */
const DOWNLOAD_MS = 10 * 60_000;

async function download(url: string): Promise<Uint8Array> {
    const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!response.ok) throw new Error(`the registry answered ${response.status}`);
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MOST_BYTES) throw new Error("the package is larger than expected");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > MOST_BYTES) throw new Error("the package is larger than expected");
    return bytes;
}

function untar(file: string, into: string): Promise<void> {
    return new Promise((resolve, reject) => {
        // An argument array and no shell; npm tarballs keep everything under
        // `package/`, which is stripped.
        execFile("tar", ["-xzf", file, "-C", into, "--strip-components=1", "--no-same-owner"], { windowsHide: true, timeout: 5 * 60_000 }, (error) =>
            error ? reject(error) : resolve()
        );
    });
}

/** Where a release lives once unpacked. */
function rootFor(version: string, platform: ServerPlatform): string {
    return join(tmpdir(), "polaris-claude-chat", `${version}-${platform}`);
}

export interface PreparedSdk {
    readonly sdk: ClaudeSdk;
    readonly claudePath: string;
    /** A folder of its own for turns, with nothing in it: Claude Code's
     *  working directory and home. */
    readonly home: string;
}

async function install(platform: ServerPlatform): Promise<PreparedSdk> {
    const sdkPin = pins.TOOLCHAIN_CLAUDE_AGENT_SDK;
    const wanted = downloadsFor(platform, sdkPin);
    if (!wanted) throw new Error(`no pinned Claude Code binary for ${sdkPin.version} on ${platform}`);
    const root = rootFor(sdkPin.version, platform);
    const ready = join(root, "ready");
    const packageDir = (name: string) => join(root, "node_modules", ...name.split("/"));
    if (!existsSync(ready)) {
        await rm(root, { recursive: true, force: true });
        for (const item of wanted) {
            const bytes = await download(item.url);
            if (!matchesIntegrity(bytes, item.integrity)) throw new Error(`${item.name} does not match its pinned integrity`);
            const dir = packageDir(item.name);
            await mkdir(dir, { recursive: true });
            const tarball = join(root, `${item.name.replace(/[^a-z0-9.-]/gi, "_")}.tgz`);
            await writeFile(tarball, bytes);
            await untar(tarball, dir);
            await rm(tarball, { force: true });
        }
        await writeFile(ready, sdkPin.version);
    }
    const sdkDir = packageDir(sdkPin.name);
    const manifest = JSON.parse(await readFile(join(sdkDir, "package.json"), "utf8")) as { main?: unknown; module?: unknown };
    const entry = typeof manifest.main === "string" ? manifest.main : typeof manifest.module === "string" ? manifest.module : "sdk.mjs";
    const sdk = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ /* @vite-ignore */ pathToFileURL(join(sdkDir, entry)).href)) as ClaudeSdk;
    const claudePath = join(packageDir(`${sdkPin.name}-${platform}`), "claude");
    if (!existsSync(claudePath)) throw new Error("the Claude Code binary is missing from its package");
    const home = join(root, "home");
    await mkdir(home, { recursive: true });
    return { sdk, claudePath, home };
}

let preparing: Promise<PreparedSdk> | null = null;

/**
 * The SDK and Claude Code, fetched and verified on first use and kept for the
 * life of the process. Null on a platform that is not served or when the
 * download failed; a failed attempt is forgotten, so the next turn tries
 * again.
 */
export async function prepareServerSdk(): Promise<PreparedSdk | null> {
    const platform = serverPlatform();
    if (!platform || !downloadsFor(platform)) return null;
    preparing ??= install(platform).catch((error: unknown) => {
        preparing = null;
        throw error;
    });
    try {
        return await preparing;
    } catch (error) {
        console.error("[polar] the Claude Agent SDK could not be prepared:", error instanceof Error ? error.message : "unknown");
        return null;
    }
}

/** Whether this server can run a subscription turn at all, without fetching
 *  anything. */
export function serverSdkSupported(): boolean {
    const platform = serverPlatform();
    return platform !== null && downloadsFor(platform) !== null;
}
