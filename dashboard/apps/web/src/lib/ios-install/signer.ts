/**
 * The published unsigned IPA, signed for this Polaris with zsign
 * (https://github.com/zhlynn/zsign, pinned in docker/Dockerfile), which takes
 * the entitlements from the provisioning profile.
 *
 * The signed file is a cache, not data: it lives in the temporary directory, is
 * keyed by the release and the profile it was made from, and is made again when
 * either changes or the container restarts. One signing at a time per key.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { IOS_BUNDLE } from "./shared";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { loadEnv } from "@polaris/config";
import { execFile } from "node:child_process";
import { iosDownload } from "@/lib/app-releases";
import { isReleaseAsset } from "@/lib/extension-package";
import { signingIdentity, type AccountRow } from "./account";
import { associatedHosts, signingEntitlements } from "./domains";
import { pickFile } from "@polaris/ui/account-downloads/app-releases";
import { chmod, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";

const MAX_IPA_BYTES = 200 * 1024 * 1024;
/** A failed signing is not tried again at once by every screen polling it. */
const RETRY_MS = 60_000;

export interface Release {
    readonly version: string;
    readonly ipaUrl: string;
    readonly sumsUrl: string;
}

export async function iosRelease(): Promise<Release | null> {
    const repo = loadEnv().POLARIS_REPO;
    const found = await iosDownload(repo);
    if (!found) return null;
    const ipa = pickFile(found.files, ["polaris-ios.ipa"]);
    const sums = pickFile(found.files, ["SHA256SUMS"]);
    if (!ipa || !sums || !isReleaseAsset(ipa.url, repo) || !isReleaseAsset(sums.url, repo)) return null;
    return { version: found.version.replace(/^ios-v/, ""), ipaUrl: ipa.url, sumsUrl: sums.url };
}

export function signedPath(row: AccountRow, release: Release, hosts: readonly string[]): string {
    const key = createHash("sha256")
        .update([release.version, release.ipaUrl, row.profileResourceId, ...hosts].join())
        .digest("hex")
        .slice(0, 32);
    return join(tmpdir(), "polaris-ios", `${key}.ipa`);
}

/** The arguments zsign is run with: paths only, never key material. */
export function zsignArgs(files: {
    key: string;
    cert: string;
    profile: string;
    out: string;
    temp: string;
    ipa: string;
    bundle: string;
    entitlements: string | null;
}): string[] {
    const rename = files.bundle === IOS_BUNDLE ? [] : ["-b", files.bundle];
    return [
        "-f",
        "-q",
        "-k",
        files.key,
        "-c",
        files.cert,
        "-m",
        files.profile,
        ...(files.entitlements ? ["-e", files.entitlements] : []),
        ...rename,
        "-t",
        files.temp,
        "-o",
        files.out,
        files.ipa
    ];
}

/** Whether the release's checksum list names these bytes as the IPA. */
export function listedChecksum(ipa: Uint8Array, sums: string): boolean {
    const digest = createHash("sha256").update(ipa).digest("hex");
    return sums.split("\n").some((line) => {
        const [hash, name] = line.trim().split(/\s+\*?/);
        return hash === digest && name === "polaris-ios.ipa";
    });
}

async function get(url: string): Promise<Buffer> {
    const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`release download answered ${response.status}`);
    if (Number(response.headers.get("content-length") ?? 0) > MAX_IPA_BYTES) throw new Error("release too large");
    return Buffer.from(await response.arrayBuffer());
}

async function sign(row: AccountRow, release: Release, hosts: readonly string[], out: string): Promise<void> {
    const identity = signingIdentity(row);
    if (!identity || !row.profileContent || !row.bundleIdentifier) throw new Error("not provisioned");
    const [ipa, sums] = await Promise.all([get(release.ipaUrl), get(release.sumsUrl)]);
    if (!listedChecksum(ipa, sums.toString("utf8"))) throw new Error("the IPA does not match its checksum");

    const folder = join(tmpdir(), "polaris-ios");
    await mkdir(folder, { recursive: true, mode: 0o700 });
    // Beside the cache, so the finished file is moved into it in one step.
    const work = await mkdtemp(join(folder, "work-"));
    try {
        await chmod(work, 0o700);
        const at = (name: string) => join(work, name);
        const entitlements = signingEntitlements(row.profileContent, hosts);
        const files = {
            key: at("key.pem"),
            cert: at("cert.pem"),
            profile: at("profile.mobileprovision"),
            out: at("signed.ipa"),
            temp: at("tmp"),
            ipa: at("app.ipa"),
            bundle: row.bundleIdentifier,
            entitlements: entitlements ? at("entitlements.plist") : null
        };
        await mkdir(files.temp);
        await writeFile(files.key, identity.keyPem, { mode: 0o600 });
        await writeFile(files.cert, identity.certPem);
        await writeFile(files.profile, Buffer.from(row.profileContent, "base64"));
        await writeFile(files.ipa, ipa);
        if (files.entitlements) await writeFile(files.entitlements, entitlements!);
        await promisify(execFile)("zsign", zsignArgs(files), { cwd: work, timeout: 5 * 60_000 });
        await rename(files.out, out);
        // Older builds go, except ones young enough to still be downloading.
        for (const name of await readdir(folder)) {
            const path = join(folder, name);
            if (path === out || !name.endsWith(".ipa")) continue;
            if (Date.now() - (await stat(path)).mtimeMs > 60 * 60_000) await rm(path, { force: true });
        }
    } finally {
        await rm(work, { recursive: true, force: true });
    }
}

const signing = new Map<string, Promise<void>>();
const failed = new Map<string, number>();

/** Where the build stands. Starts it when it is missing. */
export async function signedBuild(row: AccountRow, release: Release): Promise<"ready" | "preparing" | "failed"> {
    const hosts = await associatedHosts();
    const out = signedPath(row, release, hosts);
    if (await stat(out).then(() => true, () => false)) return "ready";
    if (Date.now() - (failed.get(out) ?? 0) < RETRY_MS) return "failed";
    if (!signing.has(out)) {
        signing.set(
            out,
            sign(row, release, hosts, out)
                .then(() => void failed.delete(out))
                .catch((caught: unknown) => {
                    console.error("[ios-install] signing failed", caught instanceof Error ? caught.message : "");
                    failed.set(out, Date.now());
                })
                .finally(() => signing.delete(out))
        );
    }
    return "preparing";
}
