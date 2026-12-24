/**
 * What a start does about an update before any window opens, when "Update
 * automatically" is on. Pure, for the tests: `index.ts` hands it the first
 * check (`watchForUpdates` in `updates.ts`) and shows each phase on a splash.
 *
 * The question waits `checkMs` at most: at sign-in the network may not be up
 * yet, and an app that does not open is worse than an old version. A newer
 * version that began downloading gets `installMs` more to install; past that,
 * or on any failure, the current version opens and the install carries on in
 * the background, so its restart button appears when it is done.
 *
 * Squirrel.Windows reports no download progress, so the install wait is one
 * overall cap rather than a watchdog on progress.
 */

export const LAUNCH_CHECK_MS = 9_000;
export const LAUNCH_INSTALL_MS = 120_000;

export type LaunchPhase =
    | { readonly kind: "checking"; }
    | { readonly kind: "updating"; readonly version: string; }
    | { readonly kind: "starting"; };

export type LaunchDecision = "open-current" | "restart";

export interface LaunchUpdate {
    /** The newer version that began installing, null when none will. */
    readonly installing: Promise<string | null>;
    /** Whether that install finished, ready to restart into. */
    readonly installed: Promise<boolean>;
    readonly checkMs?: number;
    readonly installMs?: number;
    readonly onPhase?: (phase: LaunchPhase) => void;
}

const TIMED_OUT = Symbol("timed-out");

/** `promise`'s value, or `TIMED_OUT` once `ms` pass or it rejects. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expiry = new Promise<typeof TIMED_OUT>((resolve) => (timer = setTimeout(() => resolve(TIMED_OUT), ms)));
    try {
        return await Promise.race([promise.catch((): typeof TIMED_OUT => TIMED_OUT), expiry]);
    } finally {
        clearTimeout(timer);
    }
}

export async function decideAtLaunch(launch: LaunchUpdate): Promise<LaunchDecision> {
    const { checkMs = LAUNCH_CHECK_MS, installMs = LAUNCH_INSTALL_MS, onPhase } = launch;
    onPhase?.({ kind: "checking" });
    const version = await within(launch.installing, checkMs);
    if (version === TIMED_OUT || version === null) return "open-current";
    onPhase?.({ kind: "updating", version });
    const installed = await within(launch.installed, installMs);
    if (installed !== true) return "open-current";
    onPhase?.({ kind: "starting" });
    return "restart";
}
