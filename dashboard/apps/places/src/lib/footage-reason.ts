/**
 * Why an event has no footage, as a decision rather than a shrug.
 *
 * "No footage of this moment was kept" is true and useless: the owner needs to
 * know whether to turn something on, fix a cable or accept that retention did its
 * job. Each reason here maps to one of those, and to the button that acts on it.
 *
 * Pure, so every branch is a test instead of a camera to unplug.
 */

/** How long after an event its clip may still be being written. */
export const SAVING_GRACE_MS = 90_000;

export type FootageReason =
    /** The camera's recording is off, so nothing was ever going to be kept. */
    | "recordingOff"
    /** Privacy was on, and nothing reads a frame while it is. */
    | "privacy"
    /** The camera was switched off in Polaris. */
    | "disabled"
    /** The camera was not answering when it happened. */
    | "unreachable"
    /** Kept once, and removed by the camera's retention. */
    | "expired"
    /** It just happened and the clip is still being saved. */
    | "saving"
    /** The camera was recording and answering, and nothing was written: the place
     *  footage is kept could not take it. */
    | "notSaved"
    /** An outage is a fact about the camera, not a moment of video. */
    | "notVideo";

export interface ReasonInput {
    readonly kind: string;
    readonly at: Date;
    readonly now: Date;
    readonly recording: string;
    readonly enabled: boolean;
    readonly privacy: boolean;
    readonly retentionDays: number;
    /** When the camera's current outage began, or null while it is answering. */
    readonly offlineSince: Date | null;
}

export function footageReason(input: ReasonInput): FootageReason {
    if (input.kind === "offline") return "notVideo";
    if (input.privacy) return "privacy";
    if (!input.enabled) return "disabled";

    const age = input.now.getTime() - input.at.getTime();
    if (input.recording === "off") return "recordingOff";

    // Retention before the outage check: a clip that is gone is gone whether or
    // not the camera was reachable that night.
    if (age > input.retentionDays * 24 * 60 * 60 * 1000) return "expired";
    if (input.offlineSince && input.offlineSince.getTime() <= input.at.getTime())
        return "unreachable";
    if (age >= 0 && age < SAVING_GRACE_MS) return "saving";
    return "notSaved";
}

/** What the reader can do about each reason. */
export type FootageFix = "turnOnRecording" | "openSettings" | "none";

export function footageFix(reason: FootageReason): FootageFix {
    switch (reason) {
        case "recordingOff":
            return "turnOnRecording";
        case "privacy":
        case "disabled":
        case "unreachable":
        case "notSaved":
            return "openSettings";
        default:
            return "none";
    }
}
