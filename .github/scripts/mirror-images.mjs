#!/usr/bin/env node
/**
 * Copy the published images and app bundles from GHCR to the mirror's registry
 * (docs/mirrors.md).
 *
 *   MIRROR_REGISTRY=registry.gitlab.com/<namespace>/<project> node .github/scripts/mirror-images.mjs
 *
 * Copied by digest and byte for byte (`--all --preserve-digests`), so a digest
 * means the same thing on both sides. A tag that already names the right digest
 * is left alone, which is nearly all of them on any run. Nothing is deleted from
 * the mirror: a tag dropped from GHCR stays until somebody removes it there.
 *
 * What is not an image - an app bundle, a game world, a signature - goes to a
 * generic package named after the image, versioned by the tag: GitLab's registry
 * answers "manifest invalid" to those. The files are skopeo's `dir:` layout, so
 * `skopeo copy dir:<folder> docker://...` puts one back with the same digest.
 *
 * Reads the registries with skopeo, which finds its logins in
 * REGISTRY_AUTH_FILE. MIRROR_PACKAGES narrows the run to some packages, and a
 * registry on localhost is spoken to without TLS; both are for the test in
 * mirror-test.yml.
 */

import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { gitlabFromEnv } from "./mirror-gitlab.mjs";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";

export const SOURCE = "ghcr.io/fjrg2007";

/** Every package dashboard-publish.yml ships; the build cache is not one. */
export const PACKAGES = [
    "polaris-dashboard",
    "polaris-hostd",
    "polaris-updater",
    "polaris-edge-guard",
    "polaris-mdns",
    "polaris-postgres",
    "polaris-camera-relay",
    "polaris-matter-bridge",
    "polaris-mqtt-broker",
    "polaris-hytale",
    "polaris-vision",
    "polaris-face"
];

const AT_ONCE = 4;
const run = promisify(execFile);

/** The tags to copy: every named one. `sha256-<digest>` tags are signatures,
 *  and only the ones of a digest a named tag resolves to are worth having. */
export function selectTags(tags, digests = []) {
    const live = new Set(digests.map((digest) => digest.replace(":", "-")));
    return tags.filter((tag) => {
        const signature = /^(sha256-[0-9a-f]{64})/.exec(tag);
        return signature ? live.has(signature[1]) : true;
    });
}

/** Whether a manifest describes files rather than an image that can run. */
export function isArtifact(manifest) {
    return Boolean(
        manifest.artifactType ||
            manifest.config?.mediaType === "application/vnd.oci.empty.v1+json" ||
            manifest.manifests?.some((entry) => entry.artifactType)
    );
}

/** The digests a signature can name: the manifest's own and, for an index, the
 *  ones inside it. cosign signs the build, which `latest` wraps in an index. */
export function signedDigests(digest, manifest) {
    return [digest, ...(manifest.manifests ?? []).map((entry) => entry.digest)];
}

const sha256 = (data) => `sha256:${createHash("sha256").update(data).digest("hex")}`;

/** Store a `dir:` copy as a package. `manifest.json` goes last: a package whose
 *  manifest has the right digest is whole. */
export async function storeArtifact({ gitlab, name, tag, digest, dir }) {
    const files = readdirSync(dir).filter((file) => file !== "manifest.json");
    for (const file of [...files, "manifest.json"]) await gitlab.uploadFile(name, tag, file, join(dir, file));
    const landed = sha256((await gitlab.text(name, tag, "manifest.json")) ?? "");
    if (landed !== digest) throw new Error(`stored as ${landed}, not ${digest}`);
    const entry = (await gitlab.packages(name)).find((item) => item.version === tag);
    if (entry) await gitlab.tidyPackage(entry.id, new Set([...files, "manifest.json"]));
}

const isLocal = (registry) => /^localhost[:/]/.test(registry);

async function skopeo(...args) {
    const { stdout } = await run("skopeo", args, { maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
    return stdout;
}

/** The manifest a reference resolves to and its digest, or null when the registry
 *  has none. */
async function manifestOf(reference, registry) {
    try {
        const raw = await skopeo("inspect", "--raw", "--retry-times", "2", `--tls-verify=${!isLocal(registry)}`, `docker://${reference}`);
        return { digest: sha256(raw), manifest: JSON.parse(raw.toString()) };
    } catch (error) {
        if (/manifest unknown|name unknown|not found|404/i.test(String(error.stderr ?? error.message))) return null;
        throw error;
    }
}

/** Run `task` over `items`, a few at a time. */
async function each(items, task) {
    const queue = [...items];
    await Promise.all(
        Array.from({ length: AT_ONCE }, async () => {
            while (queue.length > 0) await task(queue.shift());
        })
    );
}

/** Copy one package's tags. Without `gitlab` everything goes to the registry. */
export async function mirrorPackage(name, registry, gitlab, log = console.log) {
    const from = `${SOURCE}/${name}`;
    const to = `${registry}/${name}`;
    const { Tags: tags } = JSON.parse(await skopeo("list-tags", "--retry-times", "3", `docker://${from}`));
    const result = { copied: 0, current: 0, failed: [] };
    const digests = [];

    const copy = async (tag) => {
        try {
            const source = await manifestOf(`${from}:${tag}`, SOURCE);
            // Moved or pruned since it was listed; the next run sees what is there.
            if (!source) return;
            const { digest, manifest } = source;
            digests.push(...signedDigests(digest, manifest));
            if (gitlab && isArtifact(manifest)) {
                const stored = await gitlab.text(name, tag, "manifest.json");
                if (stored !== null && sha256(stored) === digest) {
                    result.current += 1;
                    return;
                }
                const dir = mkdtempSync(join(tmpdir(), "polaris-artifact-"));
                try {
                    await skopeo("copy", "--all", "--preserve-digests", "--retry-times", "3", `docker://${from}@${digest}`, `dir:${dir}`);
                    await storeArtifact({ gitlab, name, tag, digest, dir });
                } finally {
                    rmSync(dir, { recursive: true, force: true });
                }
                result.copied += 1;
                log(`${name}:${tag} ${digest} (package)`);
                return;
            }
            if ((await manifestOf(`${to}:${tag}`, registry))?.digest === digest) {
                result.current += 1;
                return;
            }
            await skopeo(
                "copy", "--all", "--preserve-digests", "--retry-times", "3", `--dest-tls-verify=${!isLocal(registry)}`,
                `docker://${from}@${digest}`, `docker://${to}:${tag}`
            );
            const landed = (await manifestOf(`${to}:${tag}`, registry))?.digest;
            if (landed !== digest) throw new Error(`landed as ${landed}, not ${digest}`);
            result.copied += 1;
            log(`${name}:${tag} ${digest}`);
        } catch (error) {
            result.failed.push(`${name}:${tag}: ${String(error.stderr ?? error.message).trim().slice(-300)}`);
        }
    };
    const named = tags.filter((tag) => !tag.startsWith("sha256-"));
    await each(named, copy);
    await each(selectTags(tags, digests).filter((tag) => !named.includes(tag)), copy);
    return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const registry = (process.env.MIRROR_REGISTRY ?? "").toLowerCase();
    const packages = process.env.MIRROR_PACKAGES?.split(/\s+/).filter(Boolean) ?? PACKAGES;
    if (!/^[a-z0-9.-]+(:\d+)?(\/[a-z0-9._-]+)+$/.test(registry)) throw new Error("MIRROR_REGISTRY is not a registry path");
    const gitlab = isLocal(registry) ? null : gitlabFromEnv();
    const failed = [];
    for (const name of packages) {
        try {
            const result = await mirrorPackage(name, registry, gitlab);
            failed.push(...result.failed);
            console.log(`${name}: ${result.copied} copied, ${result.current} already there, ${result.failed.length} failed`);
        } catch (error) {
            failed.push(`${name}: ${String(error.stderr ?? error.message).trim().slice(-300)}`);
        }
    }
    if (failed.length > 0) {
        console.error(`::error::not mirrored:%0A${failed.join("%0A").replace(/\n/g, " ")}`);
        process.exitCode = 1;
    }
}
