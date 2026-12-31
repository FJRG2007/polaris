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
 * Reads the registries with skopeo, which finds its logins in
 * REGISTRY_AUTH_FILE. MIRROR_PACKAGES narrows the run to some packages, and a
 * registry on localhost is spoken to without TLS; both are for the test in
 * mirror-test.yml.
 */

import { resolve } from "node:path";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";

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

const isLocal = (registry) => /^localhost[:/]/.test(registry);

async function skopeo(...args) {
    const { stdout } = await run("skopeo", args, { maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
    return stdout;
}

/** The digest a reference resolves to, or null when the registry has none. */
async function digestOf(reference, registry) {
    try {
        const raw = await skopeo("inspect", "--raw", "--retry-times", "2", `--tls-verify=${!isLocal(registry)}`, `docker://${reference}`);
        return `sha256:${createHash("sha256").update(raw).digest("hex")}`;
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

export async function mirrorPackage(name, registry, log = console.log) {
    const from = `${SOURCE}/${name}`;
    const to = `${registry}/${name}`;
    const { Tags: tags } = JSON.parse(await skopeo("list-tags", "--retry-times", "3", `docker://${from}`));
    const result = { copied: 0, current: 0, failed: [] };
    const digests = [];

    const copy = async (tag) => {
        try {
            const digest = await digestOf(`${from}:${tag}`, SOURCE);
            // Moved or pruned since it was listed; the next run sees what is there.
            if (!digest) return;
            digests.push(digest);
            if ((await digestOf(`${to}:${tag}`, registry)) === digest) {
                result.current += 1;
                return;
            }
            await skopeo(
                "copy", "--all", "--preserve-digests", "--retry-times", "3", `--dest-tls-verify=${!isLocal(registry)}`,
                `docker://${from}@${digest}`, `docker://${to}:${tag}`
            );
            const landed = await digestOf(`${to}:${tag}`, registry);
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
    const failed = [];
    for (const name of packages) {
        try {
            const result = await mirrorPackage(name, registry);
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
