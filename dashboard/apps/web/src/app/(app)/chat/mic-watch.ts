/**
 * Noticing that the microphone was taken away, and getting it back.
 *
 * A browser ends a microphone track on its own: a headset unplugged or switched
 * to its call profile, the system's default device changed, the privacy switch,
 * another application taking the device. Nothing in the call listened for it,
 * so the button went on saying "on" while nothing was sent - and the call
 * client, handed a track it did not open, mutes the publication when that track
 * ends, which everybody else sees as the person muting themselves. The only way
 * back was pressing a button that already said the microphone was on.
 *
 * A track that stays `muted` (no data from the device) for a few seconds is
 * treated the same way: that is the system holding the device for something
 * else, and a fresh one is the way out of it.
 *
 * Kept apart from the call so the rules can be checked without a microphone.
 */

/** How long a track may deliver nothing before it is reopened. Long enough for
 *  a Bluetooth headset switching profile to come back by itself. */
export const MIC_SILENT_MS = 4000;

export type MicTrouble = "ended" | "silent";

/** The part of a track this needs. */
export interface WatchedTrack {
    readonly readyState: MediaStreamTrackState;
    readonly muted: boolean;
    addEventListener(type: "ended" | "mute" | "unmute", listener: () => void): void;
    removeEventListener(type: "ended" | "mute" | "unmute", listener: () => void): void;
}

/** Calls `onTrouble` once when the browser ends `track`, or when it delivers
 *  nothing for `silentMs`. Stopping it ourselves fires nothing - a stopped track
 *  does not raise `ended`. Returns the function that stops watching. */
export function watchMic(
    track: WatchedTrack,
    onTrouble: (trouble: MicTrouble) => void,
    silentMs: number = MIC_SILENT_MS
): () => void {
    let done = false;
    let silent: ReturnType<typeof setTimeout> | null = null;
    const fire = (trouble: MicTrouble) => {
        if (done) return;
        stop();
        onTrouble(trouble);
    };
    const onEnded = () => fire("ended");
    const onMute = () => {
        if (silent) return;
        silent = setTimeout(() => {
            silent = null;
            if (track.muted && track.readyState === "live") fire("silent");
        }, silentMs);
    };
    const onUnmute = () => {
        if (silent) clearTimeout(silent);
        silent = null;
    };
    function stop(): void {
        done = true;
        if (silent) clearTimeout(silent);
        track.removeEventListener("ended", onEnded);
        track.removeEventListener("mute", onMute);
        track.removeEventListener("unmute", onUnmute);
    }
    track.addEventListener("ended", onEnded);
    track.addEventListener("mute", onMute);
    track.addEventListener("unmute", onUnmute);
    // Already gone or already silent by the time anybody looked.
    if (track.readyState === "ended") queueMicrotask(onEnded);
    else if (track.muted) onMute();
    return stop;
}

/** Whether the device behind `deviceId` is no longer among the inputs. */
export function deviceGone(
    deviceId: string | null | undefined,
    devices: readonly { readonly kind: string; readonly deviceId: string }[]
): boolean {
    if (!deviceId) return false;
    const inputs = devices.filter((device) => device.kind === "audioinput");
    // No inputs listed at all is a browser hiding them, not every device gone.
    if (inputs.length === 0) return false;
    return !inputs.some((device) => device.deviceId === deviceId);
}

export type Reacquired = "same" | "default" | "lost";

/**
 * Open a microphone again: the one that was in use, and failing that whatever
 * the system offers. `open` resolves true when a device was opened and put on
 * the call. An empty id asks for the system's default.
 */
export async function reacquireMic(
    deviceId: string | null | undefined,
    open: (deviceId: string) => Promise<boolean>
): Promise<Reacquired> {
    if (deviceId && deviceId !== "default" && (await open(deviceId))) return "same";
    if (await open("")) return deviceId && deviceId !== "default" ? "default" : "same";
    return "lost";
}

/** How often what is sent is compared with what the device hears. */
export const OUTPUT_CHECK_MS = 1000;

/** Consecutive checks of a voice going in and nothing coming out before the
 *  filter is rebuilt - about three seconds. */
export const SILENT_OUTPUT_CHECKS = 3;

/**
 * Whether one check found the filter swallowing a voice: the device is hearing
 * somebody talk (its level at a speaking threshold) while the track on the wire
 * is digital zero. Exactly zero, not merely quiet - a noise model keeps a
 * whisper of the room, and a filter that is working on a quiet room must never
 * be rebuilt for it.
 */
export function swallowedVoice(rawLevel: number, sentPeak: number, threshold = 12): boolean {
    return rawLevel >= threshold && sentPeak === 0;
}
