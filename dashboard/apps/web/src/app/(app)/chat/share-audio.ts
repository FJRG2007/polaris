/**
 * Keeping the call out of a shared screen's sound.
 *
 * A screen's sound is a loopback of everything the computer plays, and that
 * includes the call itself: everybody watching heard their own voice come back
 * a moment later inside the share. Chromium can leave its own process tree out
 * of that loopback when the page asks with `restrictOwnAudio` - the
 * "loopbackWithoutChrome" device, a WASAPI process loopback that excludes the
 * browser's audio service on Windows, a Core Audio tap on macOS. The desktop
 * app goes through the same request: its `setDisplayMediaRequestHandler`
 * answers "loopback", and Electron 44 swaps in "loopbackWithoutChrome" when the
 * page asked with `restrictOwnAudio` (electron/electron#52534). A shared window
 * sends only that program's sound where Chromium can (`windowAudio: "window"`),
 * which is what Discord does.
 *
 * The exclusion is not asked for where the system cannot do it: Chromium opens
 * "loopbackWithoutChrome" unconditionally, and on Windows 10, which has no
 * process loopback, that device fails to open and takes the share's sound with
 * it. There the plain loopback is used, and `ownAudioOf` reports that the call
 * is in it so the person sharing is told rather than everybody being echoed in
 * silence.
 */

/** What a shared screen's sound holds as far as the call goes. */
export type OwnAudio = "none" | "excluded" | "included" | "unknown";

/** Chromium's whole-system loopback devices; each carries the call. */
const WITH_CALL = new Set(["loopback", "loopbackWithMute", "loopbackAllDevices"]);

/**
 * Read from the opened tracks rather than assumed from the request: the audio
 * device Chromium opened is the one fact that says whether the call is in it.
 *
 * - The process-excluding loopback, one program's sound, or the browser's own
 *   window with itself left out: the call is not in it.
 * - Another tab: only that tab's sound (the Polaris tab is never offered).
 * - A whole-system loopback: the call is in it.
 * - Anything else (an engine that does not say, a capture card's input) is not
 *   guessed at.
 */
export function ownAudioOf(
    audio: { readonly deviceId?: string; readonly restrictOwnAudio?: boolean } | null,
    video: { readonly displaySurface?: string } | null
): OwnAudio {
    if (!audio) return "none";
    const device = typeof audio.deviceId === "string" ? audio.deviceId : "";
    if (WITH_CALL.has(device)) return "included";
    if (
        device === "loopbackWithoutChrome" ||
        device.startsWith("restrictOwnAudioBrowserLoopback") ||
        device.startsWith("applicationLoopback")
    ) {
        return "excluded";
    }
    if (video?.displaySurface === "browser") return "excluded";
    if (audio.restrictOwnAudio === true) return "excluded";
    return "unknown";
}

/** The parts of `navigator.userAgentData` this needs. */
export type PlatformHints = {
    readonly platform?: string;
    readonly getHighEntropyValues?: (hints: string[]) => Promise<{ readonly platformVersion?: string }>;
};

/**
 * Whether this system can leave the browser's own sound out of a screen's.
 *
 * - Windows needs process loopback, which Windows 11 has and Windows 10 does
 *   not; Chromium reports Windows 11 as platform version 13 and up.
 * - macOS needs the audio taps of 14.2.
 * - ChromeOS always can.
 * - Linux has no system sound for a screen in Chromium, so nothing is lost by
 *   not asking.
 * - An engine without client hints is not Chromium; it ignores the constraint,
 *   so asking is harmless.
 *
 * A system that will not say is not asked: a share that sends the call with a
 * warning beats a share whose sound fails to open.
 */
export async function canLeaveOwnAudioOut(hints: PlatformHints | undefined): Promise<boolean> {
    if (!hints) return true;
    const platform = hints.platform ?? "";
    if (platform === "Chrome OS" || platform === "ChromeOS") return true;
    if (platform !== "Windows" && platform !== "macOS") return false;
    let version = "";
    try {
        version = (await hints.getHighEntropyValues?.(["platformVersion"]))?.platformVersion ?? "";
    } catch {
        return false;
    }
    const [major = Number.NaN, minor = 0] = version.split(".").map(Number);
    if (!Number.isFinite(major)) return false;
    if (platform === "Windows") return major >= 13;
    return major > 14 || (major === 14 && minor >= 2);
}

let cached: Promise<boolean> | null = null;

/** `canLeaveOwnAudioOut` for this browser, asked once. */
export function ownAudioCanBeLeftOut(): Promise<boolean> {
    if (!cached) {
        const hints =
            typeof navigator === "undefined"
                ? undefined
                : (navigator as Navigator & { userAgentData?: PlatformHints }).userAgentData;
        cached = canLeaveOwnAudioOut(hints).catch(() => false);
    }
    return cached;
}

/**
 * The sound half of a screen request.
 *
 * Raw, because echo canceling a film against the call is what turns music into
 * mush. `suppressLocalAudioPlayback` stays off so whatever is shared keeps
 * playing here; `restrictOwnAudio` is the one that keeps the call out.
 */
export function screenAudioRequest(restrictOwnAudio: boolean): object {
    return {
        audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            suppressLocalAudioPlayback: false,
            ...(restrictOwnAudio ? { restrictOwnAudio: true } : {})
        },
        // Chrome's names for "offer the whole system's sound too" and "a shared
        // window sends that program's sound".
        systemAudio: "include",
        windowAudio: "window"
    };
}

/** `ownAudioOf` for an opened screen's tracks. */
export function ownAudioOfTracks(
    audio: MediaStreamTrack | null | undefined,
    video: MediaStreamTrack | null | undefined
): OwnAudio {
    const settings = (track: MediaStreamTrack | null | undefined) => {
        try {
            return track?.getSettings?.() ?? null;
        } catch {
            return null;
        }
    };
    return ownAudioOf(
        audio ? ((settings(audio) ?? {}) as { deviceId?: string; restrictOwnAudio?: boolean }) : null,
        settings(video) as { displaySurface?: string } | null
    );
}
