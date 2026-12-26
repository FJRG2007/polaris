/**
 * Keeping this app up to date.
 *
 * Asked of GitHub as the app starts, every half hour after, and again when the
 * computer wakes, is unlocked or the app is brought forward after a while away,
 * without credentials. With "Update automatically" on (the default), a start
 * waits a few seconds for that first answer behind a small splash and, when it
 * names a newer version that installs in time, restarts into it before any
 * window opens (`launch-update.ts`); offline, slow or failed, the current
 * version opens and the update goes on in the background. An update installed
 * later is applied on its own while nobody is using the app (`idle-apply.ts`).
 * With the setting off the app opens at once (`open-first.ts`) and only the
 * restart button applies an update. What happens with a newer release depends
 * on what the system lets an app do to itself:
 *
 * - **Windows**, installed by the Squirrel installer: the update is downloaded
 *   in the background from the release itself (its `RELEASES` file and
 *   package) and installed then; the next start opens the new version.
 * - **macOS**, when the app is signed with a Developer ID: the same through
 *   Squirrel.Mac, from the feed the release carries for this architecture
 *   (`build/mac-feed.cjs`), which names the release's zip.
 * - **Linux**, run from an AppImage: the release's AppImage is downloaded
 *   beside it, checked against the release's checksums and put in its place
 *   (`appimage.ts`).
 *
 * In each, one notice, the Help menu and a button in the page's header
 * (`update-ready.ts`) offer to restart into it now.
 * Everywhere else - a .deb, an unsigned Mac app, a Windows copy not installed
 * by Squirrel - a notice once per version, and the Help menu, open the
 * release's page, where the installers are.
 *
 * GitHub's API allows sixty unauthenticated asks an hour per public address,
 * spent by everything behind it, so when it does not answer the newest release
 * is read without it (`release-lookup.ts`).
 *
 * A failed check says nothing and is tried again at the next interval; a
 * failed download or install, or a release with nothing newer in it, falls
 * back to the page.
 */

import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { perfEvent } from "./perf-watch";
import { downloadSetup, retryDelay } from "./setup-install";
import { LOGIN_ARG } from "./login-item";
import { markRelaunch } from "./relaunch";
import { replaceAppImage } from "./appimage";
import { releaseLookup } from "./release-lookup";
import { repository } from "../../package.json";
import { app, autoUpdater, net, powerMonitor } from "electron";
import { developerSigned } from "./mac-signature";
import type { UpdateCheck } from "@/shared/update-check";
import { describeNetError, netErrorCode } from "./reachability";
import { dirname, isAbsolute, resolve, win32 } from "node:path";
import { appImageAsset, CHECKSUMS, macFeedName, parseChecksums, releaseSource, type Release } from "./releases";

/** Often enough that a release reaches an app left open all day the same
 *  afternoon, and well inside GitHub's sixty unauthenticated asks an hour. */
export const EVERY_MS = 30 * 60_000;
/** A computer asleep runs no timers, so waking it, unlocking it or coming back
 *  to the app asks again - once this long has passed since the last ask. */
export const AWAY_MS = 10 * 60_000;
/** Squirrel.Windows holds a lock on the first launch after an install, and asks
 *  made during it fail. */
const AFTER_FIRST_RUN_MS = 30_000;
/** A checksums file is a line per installer; anything this large is not one. */
const CHECKSUMS_MAX_BYTES = 64 * 1024;

/** Why neither Squirrel nor the release's installer could update this copy. */
export interface UpdateFailure {
    readonly reason: string;
}

export interface Update {
    readonly version: string;
    /** The release's page on GitHub. */
    readonly page: string;
    /** Set once the update is installed and waits for a restart. */
    readonly restart?: () => void;
}

/** How this copy can be replaced: by Squirrel (Windows or macOS), by writing
 *  the AppImage it runs from, or not at all. */
type Installer = { readonly kind: "squirrel"; } | { readonly kind: "appimage"; readonly path: string; } | { readonly kind: "page"; };

/**
 * What opens this copy again once it has quit into an update Squirrel.Windows
 * installed: its `Update.exe`, which waits for this process to end and then
 * starts the newest version it holds. Electron's `quitAndInstall()` runs the
 * same command, but through one Update.exe slot it shares with the download:
 * while a check or a newer download is in flight it refuses ("AutoUpdater
 * process with arguments ... is already running", thrown inside a promise
 * nobody reads) and quits anyway, so the app closed and never came back
 * (docs/bugs/desktop-and-clients/BUG-0129-desktop-update-restart-does-not-reopen.md).
 */
export function squirrelRestart(
    execPath: string,
    startArgs: readonly string[] = []
): { readonly command: string; readonly args: readonly string[]; } {
    // Squirrel.Windows only: read as a Windows path wherever this runs.
    const command = win32.resolve(win32.dirname(execPath), "..", "Update.exe");
    const args = ["--processStartAndWait", win32.basename(execPath)];
    return { command, args: startArgs.length ? [...args, "--process-start-args", startArgs.join(" ")] : args };
}

/**
 * Whether the next restart into an update opens the new version in the tray
 * rather than in front: set for a restart nobody asked for - at a start the
 * computer made, or while the app sat unused in the tray - so an update does
 * not put a window on screen. Cleared again by the caller once that restart
 * did not happen, so a press of "Restart to update" opens the window.
 */
let restartHidden = false;

/**
 * On the command line of a restart `keepHiddenOnRestart` asked for, beside
 * `LOGIN_ARG`: that restart stays in the tray even with "Start in the tray"
 * off, since nobody was there to see a window open.
 */
export const RESTART_HIDDEN_ARG = "--updated-in-background";

export function keepHiddenOnRestart(hidden: boolean): void {
    restartHidden = hidden;
}

/**
 * What the release's installer runs with: nothing. Squirrel's Setup.exe opens
 * the app itself after an install unless it is `--silent` (`invokePostInstall`
 * in Squirrel.Windows' UpdateManager.ApplyReleases.cs returns before starting
 * it when `silentInstall`), so a silent install over this copy left it closed
 * (docs/bugs/desktop-and-clients/BUG-0130-desktop-installer-fallback-does-not-reopen.md).
 */
export const SETUP_ARGS: readonly string[] = [];

/** One line in `logs/perf.log` per step of an update, so a failed one can be
 *  read after the fact: which way it went and where it stopped, never a path
 *  or a message. */
export function trace(step: string, fields: Readonly<Record<string, string | number | boolean>> = {}): void {
    perfEvent("app-update", { step, from: app.getVersion(), ...fields });
}

async function installer(): Promise<Installer> {
    if (!app.isPackaged) return { kind: "page" };
    if (process.platform === "win32") {
        // Installed by Squirrel when its Update.exe sits above the app's folder.
        return existsSync(resolve(dirname(process.execPath), "..", "Update.exe")) ? { kind: "squirrel" } : { kind: "page" };
    }
    if (process.platform === "darwin") {
        // Polaris.app/Contents/MacOS/Polaris
        return (await developerSigned(resolve(process.execPath, "..", "..", ".."))) ? { kind: "squirrel" } : { kind: "page" };
    }
    const appImage = process.env.APPIMAGE;
    if (process.platform === "linux" && appImage && isAbsolute(appImage) && existsSync(appImage)) return { kind: "appimage", path: appImage };
    return { kind: "page" };
}

async function fetchText(url: string, limit: number): Promise<string> {
    const response = await net.fetch(url, { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    const text = await response.text();
    if (text.length > limit) throw new Error(`${url} is larger than expected`);
    return text;
}

/** What the first check of a start came to. */
export interface FirstCheck {
    /** Settled once this copy knows how it updates and the question goes out. */
    readonly asked: Promise<void>;
    /** The newer version it began installing, null when it will not. */
    readonly installing: Promise<string | null>;
    /** Whether that install finished, so the app can restart into it. */
    readonly installed: Promise<boolean>;
    /** Ask now, from a press, and say what was found. Never throws. */
    readonly checkNow: () => Promise<UpdateCheck>;
    /** After a check said "downloading": settles once that download is
     *  installed or has failed, with what it came to. Never throws. */
    readonly downloaded: () => Promise<UpdateCheck>;
    /** Try a failed update again now, without waiting out the pause after a
     *  failure (`retryDelay`): the "Try again" of the notice that said it
     *  failed. Never throws. */
    readonly retry: () => Promise<UpdateCheck>;
}

/**
 * When Squirrel cannot check for, download or apply an update on Windows, the
 * release's installer is downloaded, checked against its checksums and made
 * the update's restart: it runs over this install at the same moment
 * an installed update would restart, so nobody is asked to download anything.
 * `failed` hears only when that did not work either - an antivirus holding the
 * files is the usual cause - with the reason, in place of `found`'s
 * announcement. Squirrel is tried again later (`retryDelay`), so no copy is
 * left on a version by one bad try
 * (docs/bugs/desktop-and-clients/BUG-0042-desktop-windows-update-not-applied.md).
 */
export function watchForUpdates(found: (update: Update) => void, failed?: (update: Update, failure: UpdateFailure) => void): FirstCheck {
    let ready: () => void = () => undefined;
    let began: (version: string | null) => void = () => undefined;
    let ended: (installed: boolean) => void = () => undefined;
    let checkNow: () => Promise<UpdateCheck> = async () => ({ kind: "unsupported" });
    let downloaded: () => Promise<UpdateCheck> = async () => ({ kind: "unsupported" });
    let retry: () => Promise<UpdateCheck> = async () => ({ kind: "unsupported" });
    const first: FirstCheck = {
        asked: new Promise((resolve) => (ready = resolve)),
        installing: new Promise((resolve) => (began = resolve)),
        installed: new Promise((resolve) => (ended = resolve)),
        checkNow: () => checkNow(),
        downloaded: () => downloaded(),
        retry: () => retry()
    };
    const source = releaseSource(repository);
    if (!source) {
        ready();
        began(null);
        ended(false);
        return first;
    }
    const lookup = releaseLookup(source, (url, init) => net.fetch(url, { ...init, credentials: "omit", cache: "no-store" }));
    let announced: string | null = null;
    /** The version being downloaded or already installed, so it is fetched once. */
    let installing: string | null = null;
    let how: Promise<Installer> | null = null;
    /** The version installed and waiting for a restart. */
    let waiting: string | null = null;
    /** The release Squirrel was handed, for the installer to fall back on. */
    let handed: Release | null = null;
    /** Squirrel's failures in a row, and when it is tried again after them. */
    let failures = 0;
    let retryAt = 0;
    /** What the download in flight comes to, for a press waiting on it. */
    let outcome: { readonly done: Promise<UpdateCheck>; readonly settle: (check: UpdateCheck) => void; } | null = null;
    const settleDownload = (check: UpdateCheck) => {
        outcome?.settle(check);
        outcome = null;
    };

    // The page is the way left: say it once for the version that failed.
    // `broke` is Squirrel's own error, as opposed to finding nothing to install.
    const fallBack = (broke = false, reason = "") => {
        const version = installing;
        const release = handed;
        installing = null;
        handed = null;
        ended(false);
        if (version) settleDownload({ kind: "available", version });
        if (!version || version === announced) return;
        announced = version;
        const update = { version, page: source.page(`desktop-v${version}`) };
        if (broke && release && process.platform === "win32") {
            failures += 1;
            retryAt = Date.now() + retryDelay(failures);
            console.error(`Polaris ${version} did not install through Squirrel (try ${failures}): ${reason || "no reason given"}`);
            trace("squirrel-failed", { to: version, try: failures });
            void viaSetup(release).then(
                (setup) => {
                    trace("setup-ready", { to: version });
                    installed(version, setup);
                },
                (caught: unknown) => {
                    const why = `${reason || "Squirrel stopped without saying why."} The installer did not either: ${caught instanceof Error ? caught.message : String(caught)}`;
                    console.error(`Polaris ${version}: ${why}`);
                    trace("setup-failed", { to: version });
                    if (failed) failed(update, { reason: why });
                    else found(update);
                }
            );
            return;
        }
        trace("page", { to: version, broke });
        found(update);
    };

    /**
     * The release's installer, downloaded and checked; resolves with what runs
     * it. Run without `--silent` (`SETUP_ARGS`): it shows its own progress and
     * opens the new version when it is done. A start that fails throws, so the
     * press that asked for it hears why and this copy stays open.
     */
    const viaSetup = async (release: Release): Promise<() => void> => {
        const path = await downloadSetup({
            folder: source.download(release.tag),
            assets: release.assets,
            temp: app.getPath("temp"),
            fetchText: (url) => fetchText(url, CHECKSUMS_MAX_BYTES),
            fetch: (url, init) => net.fetch(url, { ...init, credentials: "omit", cache: "no-store" })
        });
        return () => {
            try {
                spawn(path, [...SETUP_ARGS], { detached: true, stdio: "ignore", windowsHide: false }).unref();
            } catch (caught) {
                console.error(`Polaris ${release.version}: the installer did not start: ${String(caught)}`);
                trace("restart-failed", { to: release.version, via: "setup" });
                throw new Error(`The installer of Polaris ${release.version} did not start.`, { cause: caught });
            }
            trace("restart", { to: release.version, via: "setup" });
            app.quit();
        };
    };
    const installed = (version: string, install: () => void) => {
        announced = version;
        waiting = version;
        // Whatever presses it - the page, the menu, the notice, the update at
        // start - the next run is told it began as this restart, so a call that
        // was on is walked back into rather than lost (`@/shared/relaunch`).
        const restart = () => {
            markRelaunch("update");
            install();
        };
        found({ version, page: source.page(`desktop-v${version}`), restart });
        ended(true);
        settleDownload({ kind: "ready", version });
    };

    const listenToSquirrel = () => {
        autoUpdater.on("error", (error) => fallBack(true, error instanceof Error ? error.message : String(error ?? "")));
        // Asked only once the release list named a newer version, so on Windows
        // "nothing to install" is Squirrel failing to see it, not the truth.
        autoUpdater.on("update-not-available", () =>
            fallBack(process.platform === "win32", "Squirrel found nothing to install although a newer release is published.")
        );
        autoUpdater.on("update-downloaded", () => {
            const version = installing;
            if (!version) return;
            failures = 0;
            handed = null;
            trace("installed", { to: version, via: "squirrel" });
            installed(version, () => restartSquirrel(version));
        });
    };

    /**
     * Into the version Squirrel installed. Squirrel.Mac applies the update as
     * the app quits and opens it again, which only `quitAndInstall()` asks for.
     * On Windows the update is in place already and all that is left is to
     * open it once this process ends: that is asked of `Update.exe` directly
     * (`squirrelRestart`), since Electron's own call refuses while a newer
     * download is in flight and quits without it.
     */
    const restartSquirrel = (version: string) => {
        if (process.platform !== "win32") {
            trace("restart", { to: version, via: "squirrel" });
            autoUpdater.quitAndInstall();
            return;
        }
        const { command, args } = squirrelRestart(process.execPath, restartHidden ? [LOGIN_ARG, RESTART_HIDDEN_ARG] : []);
        try {
            spawn(command, [...args], { detached: true, stdio: "ignore", windowsHide: true }).unref();
        } catch (caught) {
            console.error(`Polaris ${version}: Update.exe did not start: ${String(caught)}`);
            trace("restart-failed", { to: version, via: "squirrel" });
            throw new Error(`Polaris could not restart into ${version}.`, { cause: caught });
        }
        trace("restart", { to: version, via: "squirrel" });
        app.quit();
    };

    const viaSquirrel = (release: Release) => {
        const folder = source.download(release.tag);
        if (process.platform === "darwin") autoUpdater.setFeedURL({ url: `${folder}/${macFeedName(process.arch)}`, serverType: "json" });
        else autoUpdater.setFeedURL({ url: folder });
        autoUpdater.checkForUpdates();
    };

    const viaAppImage = async (release: Release, path: string) => {
        const asset = appImageAsset(release.assets, process.arch);
        if (!asset) throw new Error("The release has no AppImage for this architecture");
        const folder = source.download(release.tag);
        const sha256 = parseChecksums(await fetchText(`${folder}/${CHECKSUMS}`, CHECKSUMS_MAX_BYTES)).get(asset.name);
        if (!sha256) throw new Error(`${CHECKSUMS} does not list ${asset.name}`);
        await replaceAppImage(path, `${folder}/${encodeURIComponent(asset.name)}`, { size: asset.size, sha256 }, (url, init) =>
            net.fetch(url, { ...init, credentials: "omit", cache: "no-store" })
        );
        trace("installed", { to: release.version, via: "appimage" });
        installed(release.version, () => {
            trace("restart", { to: release.version, via: "appimage" });
            app.relaunch({ execPath: path, args: process.argv.slice(1) });
            app.quit();
        });
    };

    let lastAsked = 0;
    const check = async (): Promise<UpdateCheck> => {
        lastAsked = Date.now();
        try {
            if (!how) {
                how = installer().catch((): Installer => ({ kind: "page" }));
                if ((await how).kind === "squirrel") listenToSquirrel();
            }
            const mode = await how;
            ready();
            const answer = await lookup(app.getVersion());
            if (!answer.ok) {
                // Neither the API nor the way around it answered. Without a line here a
                // copy that never updated left nothing to say why.
                if (answer.status !== undefined) {
                    trace("check-failed", { status: answer.status });
                    return { kind: "failed", reason: `The list of releases answered with HTTP ${answer.status}. Try again later.` };
                }
                const code = netErrorCode(String(answer.error));
                trace("check-failed", { code: code ?? "unknown" });
                return { kind: "failed", reason: code ? describeNetError(code, "github.com") : "The list of releases did not answer. Try again later." };
            }
            trace("source", answer.apiStatus === undefined ? { via: answer.via } : { via: answer.via, api: answer.apiStatus });
            const { release } = answer;
            if (!release) return waiting ? { kind: "ready", version: waiting } : { kind: "current", version: app.getVersion() };
            if (release.version === waiting) return { kind: "ready", version: waiting };
            if (release.version === installing) return { kind: "downloading", version: installing };
            // Announced and neither installing nor installed: its page is the way,
            // unless Squirrel failed on it and its wait to be tried again is over.
            if (release.version === announced) {
                if (!(mode.kind === "squirrel" && failures > 0 && Date.now() >= retryAt)) return { kind: "available", version: release.version };
                announced = null;
            }
            if (mode.kind === "page") {
                announced = release.version;
                found({ version: release.version, page: source.page(release.tag) });
                return { kind: "available", version: release.version };
            }
            installing = release.version;
            let settle: (check: UpdateCheck) => void = () => undefined;
            outcome = { done: new Promise((resolve) => (settle = resolve)), settle: (check) => settle(check) };
            began(release.version);
            trace("found", { to: release.version, via: mode.kind });
            if (mode.kind === "appimage") {
                void viaAppImage(release, mode.path).catch(() => fallBack());
                return { kind: "downloading", version: release.version };
            }
            handed = release;
            try {
                viaSquirrel(release);
            } catch (caught) {
                fallBack(true, caught instanceof Error ? caught.message : String(caught));
                return { kind: "available", version: release.version };
            }
            return { kind: "downloading", version: release.version };
        } catch (caught) {
            const code = netErrorCode(String(caught));
            trace("check-failed", { code: code ?? "unknown" });
            return { kind: "failed", reason: code ? describeNetError(code, "github.com") : "The list of releases did not answer. Try again later." };
        }
    };
    /** One question at a time: a second press waits for the answer in flight. */
    let asking: Promise<UpdateCheck> | null = null;
    checkNow = () => (asking ??= check().finally(() => (asking = null)));
    // Nothing in flight any more: it ended before the page asked, and a check
    // says what it ended as - installed and waiting, or its page.
    downloaded = () => outcome?.done ?? checkNow();
    retry = () => {
        retryAt = 0;
        trace("retry");
        return checkNow();
    };

    // Nothing began: settled here, and later rounds are nobody's start.
    const settle = () => {
        ready();
        began(null);
    };
    if (process.platform === "win32" && process.argv.includes("--squirrel-firstrun")) {
        settle();
        setTimeout(() => void check(), AFTER_FIRST_RUN_MS);
    } else {
        void check().finally(settle);
    }
    setInterval(() => void check(), EVERY_MS);
    const back = () => {
        if (dueAgain(lastAsked, Date.now())) void checkNow();
    };
    powerMonitor.on("resume", back);
    powerMonitor.on("unlock-screen", back);
    app.on("browser-window-focus", back);
    return first;
}

/** Whether coming back to the app is reason enough to ask again. */
export function dueAgain(lastAsked: number, now: number): boolean {
    return now - lastAsked >= AWAY_MS;
}
