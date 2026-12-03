/**
 * The tunnel engine `polaris share` runs: the polaris-tunnel daemon (Rust,
 * `crates/polaris-tunnel`), the same one that runs both ends of a Polaris tunnel.
 *
 * It is not inside the bundle - it is a native program - so it is fetched once
 * from the CLI release this copy came from (`cli-v<version>`, where the release
 * workflow attaches one build per system), checked against the SHA-256 digest
 * GitHub publishes for every asset, and kept beside the CLI's config. A copy
 * named by `POLARIS_TUNNEL_BIN` is used as it is, for systems the release does
 * not cover or a build of your own.
 */

import { z } from "zod";
import { join } from "node:path";
import { CliError } from "./errors.js";
import { createHash } from "node:crypto";
import { userAgent } from "./version.js";
import { CLI_VERSION } from "./version.js";
import { unreachableReason, type Fetch } from "./api.js";
import { CLI_TAG_PREFIX, DEFAULT_REPO } from "./releases.js";
import { chmod, mkdir, rename, stat, writeFile } from "node:fs/promises";

/** The release asset for this system, or null when the release has none. */
export function engineAssetName(platform: NodeJS.Platform, arch: string): string | null {
    const systems: Record<string, readonly string[]> = {
        linux: ["x64", "arm64"],
        darwin: ["x64", "arm64"],
        win32: ["x64"]
    };
    if (!systems[platform]?.includes(arch)) return null;
    return `polaris-tunnel-${platform}-${arch}${platform === "win32" ? ".exe" : ""}`;
}

const releaseSchema = z.object({
    assets: z
        .array(
            z.object({
                name: z.string(),
                browser_download_url: z.string().url(),
                digest: z.string().nullish()
            })
        )
        .default([])
});

/** The largest engine download accepted: it is a few megabytes. */
const MAX_ENGINE_BYTES = 64 * 1024 * 1024;

export interface EngineHost {
    readonly platform: NodeJS.Platform;
    readonly arch: string;
    readonly env: NodeJS.ProcessEnv;
    readonly configDir: string;
    readonly fetch: Fetch;
}

async function exists(path: string): Promise<boolean> {
    return stat(path).then(
        (found) => found.isFile(),
        () => false
    );
}

/** The engine's path, downloading and checking it the first time. */
export async function ensureEngine(host: EngineHost, repo: string = DEFAULT_REPO): Promise<string> {
    const named = host.env.POLARIS_TUNNEL_BIN?.trim();
    if (named) {
        if (!(await exists(named))) throw new CliError(`POLARIS_TUNNEL_BIN names ${named}, which is not a file.`);
        return named;
    }
    const asset = engineAssetName(host.platform, host.arch);
    if (!asset) {
        throw new CliError(
            `There is no tunnel engine build for ${host.platform}-${host.arch} yet. Build crates/polaris-tunnel and point POLARIS_TUNNEL_BIN at it.`
        );
    }
    const dir = join(host.configDir, "bin");
    const path = join(dir, `${CLI_VERSION}-${asset}`);
    if (await exists(path)) return path;

    const tag = `${CLI_TAG_PREFIX}${CLI_VERSION}`;
    const headers = { accept: "application/vnd.github+json", "user-agent": userAgent() };
    let found: z.infer<typeof releaseSchema>["assets"][number] | undefined;
    try {
        const response = await host.fetch(
            `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`,
            { headers, signal: AbortSignal.timeout(20_000) }
        );
        if (!response.ok)
            throw new CliError(`GitHub has no ${tag} release with the tunnel engine (HTTP ${response.status}).`);
        const parsed = releaseSchema.safeParse(await response.json().catch(() => null));
        found = parsed.success ? parsed.data.assets.find((entry) => entry.name === asset) : undefined;
    } catch (caught) {
        if (caught instanceof CliError) throw caught;
        throw new CliError(`Could not reach GitHub for the tunnel engine: ${unreachableReason(caught)}.`);
    }
    const digest = /^sha256:([0-9a-f]{64})$/i.exec(found?.digest ?? "");
    if (!found || !digest) throw new CliError(`The ${tag} release has no checked ${asset}.`);

    let bytes: Buffer;
    try {
        const response = await host.fetch(found.browser_download_url, {
            headers: { "user-agent": userAgent() },
            signal: AbortSignal.timeout(120_000)
        });
        if (!response.ok) throw new CliError(`Downloading the tunnel engine failed (HTTP ${response.status}).`);
        bytes = Buffer.from(await response.arrayBuffer());
    } catch (caught) {
        if (caught instanceof CliError) throw caught;
        throw new CliError(`Could not download the tunnel engine: ${unreachableReason(caught)}.`);
    }
    if (bytes.length === 0 || bytes.length > MAX_ENGINE_BYTES)
        throw new CliError("The tunnel engine download was empty or too large.");
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== digest[1]!.toLowerCase())
        throw new CliError("The tunnel engine download does not match its published digest. Nothing was kept.");

    await mkdir(dir, { recursive: true, mode: 0o700 });
    // Written beside its final name and renamed over it, so an interrupted
    // download never leaves a half file that looks like the engine.
    const partial = `${path}.${process.pid}.partial`;
    await writeFile(partial, bytes, { mode: 0o755 });
    await chmod(partial, 0o755).catch(() => undefined);
    await rename(partial, path);
    return path;
}
