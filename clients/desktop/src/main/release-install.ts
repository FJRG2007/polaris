/**
 * Downloads a file from one of Polaris's own releases into the Downloads folder,
 * checks it, and starts it - for the Downloads page open in this app, which then
 * shows how it went instead of a guide to the browser's download list.
 *
 * What may be fetched and how it is started is decided by
 * `shared/release-install.ts`. The size and SHA-256 come from GitHub's release
 * API, or from the release's list of files when the API does not answer
 * (`release-lookup.ts`), read here; the file is written under a temporary name, hashed as it
 * arrives, and only renamed to its own name once both match, so a cut download
 * or a different file never sits in Downloads looking like the installer.
 * Programs are started with an argument array and no shell.
 */

import { join } from "node:path";
import { app, shell } from "electron";
import { spawn } from "node:child_process";
import { repositorySlug } from "@/shared/install-tools";
import { repository } from "../../package.json";
import * as release from "@/shared/release-install";
import { releaseSource } from "./releases";
import { githubApi, listedFile } from "./release-lookup";
import { createHash, randomBytes } from "node:crypto";
import { chmod, open, rename, rm } from "node:fs/promises";

/** The most an installer may take before it is given up on. */
const INSTALL_TIMEOUT_MS = 15 * 60_000;
/** Fewest milliseconds between two progress reports. */
const PROGRESS_EVERY_MS = 250;

let running = false;

class InstallError extends Error {
    constructor(readonly reason: release.ReleaseInstallFailure, message: string) {
        super(message);
    }
}

function failureOf(error: unknown): release.ReleaseInstallFailure {
    if (error instanceof InstallError) return error.reason;
    const code = (error as { code?: string; } | null)?.code;
    if (code === "ENOSPC" || code === "EDQUOT") return "disk";
    // What a file held by an antivirus scan, or a running installer, looks like.
    if (code === "EPERM" || code === "EACCES" || code === "EBUSY") return "blocked";
    return "offline";
}

async function expected(repo: string, asset: release.ReleaseAsset, url: string): Promise<release.ExpectedFile> {
    const answer = await githubApi.get(fetch, release.releaseApiUrl(repo, asset.tag));
    let file: release.ExpectedFile | null;
    if ("response" in answer) file = release.expectedFile(await answer.response.json().catch(() => null), url);
    else {
        const list = releaseSource(repository)?.files(asset.tag);
        if (!list) throw new InstallError("unsupported", "the release has nowhere to be looked up");
        try {
            file = await listedFile(fetch, list, url);
        } catch {
            throw new InstallError("offline", "the release could not be looked up");
        }
    }
    if (!file) throw new InstallError("unsupported", "the release does not hold that file");
    return file;
}

async function download(url: string, target: string, file: release.ExpectedFile, report: (progress: Omit<release.ReleaseInstallProgress, "url">) => void): Promise<void> {
    let res: Response;
    try {
        res = await fetch(url, { redirect: "follow" });
    } catch {
        throw new InstallError("offline", "the file could not be downloaded");
    }
    if (!res.ok || !res.body) throw new InstallError("offline", `the download answered ${res.status}`);
    if (!release.trustedDownloadHost(res.url)) throw new InstallError("refused", "the download was redirected elsewhere");
    const part = `${target}.${randomBytes(6).toString("hex")}.part`;
    const sha256 = createHash("sha256");
    const out = await open(part, "w");
    let received = 0;
    let last = 0;
    try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            received += chunk.byteLength;
            // Bounded by what the release says, so a wrong answer cannot fill the disk.
            if (received > file.size) throw new InstallError("checksum", "the download is larger than the release says");
            sha256.update(chunk);
            await out.write(chunk);
            const now = Date.now();
            if (now - last >= PROGRESS_EVERY_MS) {
                last = now;
                report({ step: "download", received, total: file.size });
            }
        }
        await out.close();
        report({ step: "verify", received, total: file.size });
        if (received !== file.size || (file.sha256 && sha256.digest("hex") !== file.sha256))
            throw new InstallError("checksum", "the download does not match the release");
        await rename(part, target);
    } catch (error) {
        await out.close().catch(() => undefined);
        await rm(part, { force: true });
        throw error;
    }
}

function waitForExit(file: string, args: readonly string[]): Promise<number | null> {
    return new Promise((resolve, reject) => {
        // Shown: the installer's progress window is what tells somebody it is working.
        const child = spawn(file, [...args], { windowsHide: false, stdio: "ignore", timeout: INSTALL_TIMEOUT_MS });
        child.once("error", reject);
        child.once("exit", (code) => resolve(code));
    });
}

/** Starts a program that keeps running on its own, resolving once it has started. */
function startDetached(file: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(file, [], { windowsHide: false, stdio: "ignore", detached: true });
        child.once("error", reject);
        child.once("spawn", () => {
            child.unref();
            resolve();
        });
    });
}

async function start(kind: release.ReleaseFileKind, file: string): Promise<"installed" | "opened"> {
    if (kind === "inno-installer") {
        const outcome = release.innoOutcome(await waitForExit(file, release.INNO_ARGS));
        if (outcome !== "installed") throw new InstallError(outcome, "the installer did not finish");
        return "installed";
    }
    if (kind === "disk-image") {
        // Finder mounts it and shows the window to drag the app from.
        if ((await waitForExit("/usr/bin/open", [file])) !== 0) throw new InstallError("install", "the disk image did not open");
        return "opened";
    }
    if (kind === "appimage") {
        await chmod(file, 0o755);
        await startDetached(file);
        return "opened";
    }
    // The Stream Deck app installs a plugin it is handed, asking first.
    const said = await shell.openPath(file);
    if (said) throw new InstallError("install", said);
    return "opened";
}

/** Downloads, checks and starts the release file `url` names; `onProgress`
 *  hears each step while it runs. One at a time. */
export async function installRelease(
    input: release.ReleaseInstallRequest,
    onProgress: (progress: release.ReleaseInstallProgress) => void
): Promise<release.ReleaseInstallResult> {
    const repo = repositorySlug(repository);
    const asset = repo ? release.releaseAsset(input.url, repo, process.platform, process.arch) : null;
    if (!repo || !asset) return { ok: false, reason: "unsupported" };
    if (running) return { ok: false, reason: "busy" };
    running = true;
    const report = (progress: Omit<release.ReleaseInstallProgress, "url">) => onProgress({ url: input.url, ...progress });
    try {
        report({ step: "download", received: 0 });
        const file = await expected(repo, asset, input.url);
        const target = join(app.getPath("downloads"), asset.name);
        await download(input.url, target, file, report);
        report({ step: "install" });
        return { ok: true, outcome: await start(asset.kind, target), file: asset.name };
    } catch (error) {
        console.error("polaris: a release install did not finish:", error);
        return { ok: false, reason: failureOf(error) };
    } finally {
        running = false;
    }
}
