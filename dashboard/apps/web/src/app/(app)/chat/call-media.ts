"use client";

/**
 * Getting hold of a microphone, a camera or a screen, and saying what happened
 * when it did not work.
 *
 * Shared by both ways a call is carried, because opening the devices is the one
 * part that is the same either way - and because the sentences below are the
 * only thing standing between somebody and a call where nobody can hear them
 * with nothing on screen saying why.
 */

import { ShareStartError, withinStep } from "./call-share-start";
import type { CallDevice } from "./call-state";
import { desktopBridge } from "@/lib/desktop-bridge";
import { micConstraints } from "./mic-cleanup";
import { screenFit } from "./call-quality";
import { withCameraDevice } from "./camera-device";
import { canPickDesktopShare, pickDesktopShare } from "./desktop-share-picker";
import { ownAudioCanBeLeftOut, screenAudioRequest } from "./share-audio";

/**
 * Open what this browser can, and say what it could not.
 *
 * Asked in three goes rather than one, because one is how a busy camera takes
 * the microphone with it: a single `getUserMedia` for both fails as a whole, so
 * somebody with Discord or OBS holding the camera joined a call able to hear and
 * unable to speak, with nothing on screen saying why. So both, then sound alone,
 * then picture alone.
 *
 * @param camera - The size to ask the camera for, from `call-quality`. Left out,
 *   the browser picks, and what it picks is 640x480 - which is where every
 *   report of a soft picture in a call came from.
 */
export async function openMedia(
    withVideo: boolean,
    camera?: MediaTrackConstraints
): Promise<{ stream: MediaStream | null; note: Refusal | null; denied: boolean }> {
    const ask = (audio: boolean, video: boolean) =>
        navigator.mediaDevices.getUserMedia({
            // Echo, background noise and a level that keeps somebody audible
            // from across the room, all handled by the browser before anything
            // is sent - see `mic-cleanup`.
            audio: audio ? micConstraints() : false,
            // Even with no size asked for, the camera this browser was told to
            // prefer: `true` opens whichever one the browser felt like, which on
            // a machine with a webcam and a capture card is a coin toss nobody
            // can see the result of until they are on screen.
            video: video ? withCameraDevice(camera ?? {}) : false
        });

    try {
        return { stream: await ask(true, withVideo), note: null, denied: false };
    } catch (first) {
        if (!withVideo) {
            return { stream: null, note: refused(first, "microphone"), denied: isDenial(first) };
        }

        // The camera is the likelier of the two to be busy, and the one nobody
        // needs. Try again without it before giving up on being heard.
        try {
            return {
                stream: await ask(true, false),
                note: refused(first, "camera"),
                denied: false
            };
        } catch (second) {
            try {
                return {
                    stream: await ask(false, true),
                    note: refused(second, "microphone"),
                    denied: false
                };
            } catch (third) {
                return {
                    stream: null,
                    note: refused(second, "other"),
                    denied: isDenial(second) || isDenial(third)
                };
            }
        }
    }
}

/** Where a browser that cannot capture a screen's sound is written down, so it
 *  is asked for one once rather than on every press. */
const NO_SCREEN_SOUND = "polaris.call.no-screen-sound";

/**
 * Which browser said so: the note holds for that build and no other.
 *
 * It used to be a bare "1" kept for good, so one bad moment - or a browser
 * since updated to one that can - left every share from that machine silent
 * with nothing on screen saying why. A note from another build, those included,
 * is asked about again.
 */
function engine(): string {
    return (typeof navigator !== "undefined" && navigator.userAgent) || "unknown";
}

/** Whether a screen's sound is worth asking this browser for at all. */
function screenSoundWorthAsking(): boolean {
    if (typeof window === "undefined") return false;
    try {
        return window.localStorage.getItem(NO_SCREEN_SOUND) !== engine();
    } catch {
        // Storage refused. Asking is the right guess: every browser that can
        // carry a screen's sound is one that would have answered yes here.
        return true;
    }
}

/** Written down the moment a browser says it cannot: a fact about the engine,
 *  not about the moment, so it holds until the browser changes. */
function rememberNoScreenSound(): void {
    if (typeof window === "undefined") return;
    try {
        window.localStorage.setItem(NO_SCREEN_SOUND, engine());
    } catch {
        // The share still happens; this browser will simply be asked the long
        // way round again next time.
    }
}

/** The refusals that are about what the engine can do, not about this moment. */
function cannotCarrySound(error: unknown): boolean {
    const name = (error as Error | undefined)?.name;
    return name === "TypeError" || name === "NotSupportedError";
}

/**
 * Whether this browser can share a screen at all.
 *
 * No phone browser can: neither Chrome on Android nor Safari on iOS has
 * `getDisplayMedia`, so a Share button there could only ever fail with "could
 * not reach your screen". Asked of the browser rather than guessed from its
 * name, so a phone that gains it gets the button the day it does.
 */
export function canShareScreen(): boolean {
    return typeof navigator?.mediaDevices?.getDisplayMedia === "function";
}

/** How long bringing an oversized capture down is waited for. */
const FIT_MS = 4_000;

/** Each open screen's own size, read before anything scaled it. */
const sources = new WeakMap<MediaStreamTrack, { readonly width: number; readonly height: number }>();

/**
 * The size of the screen behind this track, as it was opened - not the size it
 * is being sent at - so a later change of quality never hands an oversized
 * screen back at full size.
 */
export function screenSource(
    track: MediaStreamTrack | null | undefined
): { readonly width?: number; readonly height?: number } | null {
    if (!track) return null;
    return sources.get(track) ?? track.getSettings?.() ?? null;
}

/**
 * Bring a screen larger than a 4K display's worth of pixels down to it, in its
 * own shape (`screenFit`).
 *
 * Asked of the open track rather than in the request, because naming a size in
 * the request is what caps Safari's capture far below it. A screen that already
 * fits is never touched, and a refusal leaves the capture as it was.
 */
export async function fitScreen(stream: MediaStream): Promise<MediaStream> {
    const track = stream.getVideoTracks?.()[0];
    const settings = track?.getSettings?.();
    if (!track || !settings?.width || !settings.height) return stream;
    sources.set(track, { width: settings.width, height: settings.height });
    const fit = screenFit(settings);
    if (!fit.width) return stream;
    // A constraint that never settles leaves the capture as it was.
    await Promise.race([
        track.applyConstraints({ ...track.getConstraints(), ...fit }).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, FIT_MS))
    ]);
    return stream;
}

/**
 * Open a screen, with its sound where this browser has any to offer.
 *
 * Asked in two goes rather than one, for the reason `openMedia` is asked in
 * three: a browser that cannot capture a screen's sound at all - Firefox, on
 * most platforms - rejects the whole request rather than handing back a picture
 * without one, and a share with no sound is worth having where no share at all
 * is not.
 *
 * The second go is not free, though, which is why it is not simply left to run
 * every time. `getDisplayMedia` requires the press that opened it and spends it
 * as it goes, so a retry issued after the first request has already been
 * rejected has no activation left to spend and is refused before any picker
 * appears - which is a Share button that does nothing at all. So a browser that
 * has once refused the sound is not asked for it again: the fact is remembered
 * here, per browser, and from then on the first request is the one that works.
 * Learned from a refusal rather than guessed at from the name of an engine,
 * because the guess is the part that ages badly.
 *
 * @param video - The size to ask the screen for, from `call-quality`.
 */
export async function openScreen(video: MediaTrackConstraints): Promise<MediaStream> {
    // Inside the desktop app, the app's screens and windows are offered in
    // Polaris's own picker first; the pick is handed over just before the
    // request below, which then shares exactly that. Closing it is the same
    // answer as canceling a browser's picker.
    // The picker opens at once and fills itself in: listing what can be shared
    // takes the app most of a second on Windows. A capture device (a capture
    // card, a camera) picked there is opened as a camera and goes out as the
    // share; macOS, whose own picker is the one to use, never sees this one.
    const desktop = desktopBridge();
    /** Picked in Polaris's picker: nothing is left to wait on a person for. */
    let picked = false;
    if (
        desktop?.shareSources &&
        desktop.chooseShare &&
        desktop.platform !== "darwin" &&
        canPickDesktopShare()
    ) {
        const pick = await pickDesktopShare(desktop);
        if (!pick) throw new DOMException("The share was canceled.", "AbortError");
        if (pick.kind === "device") {
            return withinStep("capture", openCaptureDevice(pick, video), stopStream).catch(
                (caught: unknown) => {
                    throw isDenial(caught) ? caught : shareStartError(caught);
                }
            );
        }
        if (pick.kind === "source") {
            await withinStep("handover", desktop.chooseShare({ id: pick.id, sound: pick.sound }));
            picked = true;
        }
    }
    // Whether the system can keep the call out of the sound. Asked once and
    // kept; the first answer is a quick round trip to the browser, well inside
    // the few seconds the press on Share stays usable for.
    const restrictOwnAudio = screenSoundWorthAsking() && (await ownAudioCanBeLeftOut());
    const request = (withSound: boolean) =>
        navigator.mediaDevices.getDisplayMedia(
            // Offered, never forced: the browser's picker has the box that says
            // whether a tab's or the system's sound goes with it. The call
            // itself is left out of that sound where the system can - see
            // `share-audio`.
            withSound
                ? { ...PICKER, video, ...screenAudioRequest(restrictOwnAudio) }
                : { ...PICKER, video }
        );
    // A browser's own picker waits as long as the person does. A source already
    // picked does not: it is answered in time or it failed, and a refusal then
    // is a failure to say, not somebody canceling (BUG-0493).
    const ask = (withSound: boolean): Promise<MediaStream> =>
        picked ? withinStep("capture", request(withSound), stopStream) : request(withSound);
    const silent = () =>
        ask(false).then(fitScreen, (caught: unknown) => {
            throw picked ? shareStartError(caught) : caught;
        });

    if (!screenSoundWorthAsking()) return silent();
    try {
        return await fitScreen(await ask(true));
    } catch (caught) {
        // A refusal is the reader's own answer - canceling the picker is what
        // it usually is - and asking the same question twice over one press is
        // not something to do with it.
        if (!picked && (isDenial(caught) || (caught as Error)?.name === "AbortError"))
            throw caught;
        // The sound is the only difference between the two requests, so this
        // share goes without it. Only an engine that says it cannot take the
        // request is written down - before the retry, because the retry is the
        // half that may have nothing left to spend. Anything else, a capture
        // that would not start this once, costs this share its sound and not
        // every share after it.
        if (cannotCarrySound(caught)) rememberNoScreenSound();
        return silent();
    }
}

function stopStream(stream: MediaStream): void {
    for (const track of stream.getTracks()) track.stop();
}

function shareStartError(cause: unknown): ShareStartError {
    return cause instanceof ShareStartError ? cause : new ShareStartError("capture", cause);
}

/**
 * Open a capture device picked in the desktop picker, as a share.
 *
 * `getUserMedia` rather than `getDisplayMedia`: a capture card is a camera as
 * far as the browser is concerned. Its sound, when asked for, is the audio
 * input that belongs to the same device, raw for the reason a screen's is.
 *
 * @param video - The size to ask for, from `call-quality`; only ideals, so a
 *   device that cannot meet them still opens.
 */
async function openCaptureDevice(
    pick: { readonly deviceId: string; readonly audioId: string | null },
    video: MediaTrackConstraints
): Promise<MediaStream> {
    return navigator.mediaDevices.getUserMedia({
        video: { ...video, deviceId: { exact: pick.deviceId } },
        audio: pick.audioId
            ? {
                  deviceId: { exact: pick.audioId },
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false
              }
            : false
    });
}

/**
 * What the browser's picker offers, in Chrome's names; any other browser ignores
 * them.
 *
 * - The tab Polaris is in is left out. Chosen, it filmed itself filming itself:
 *   a picture of the call inside the call inside the call, which on the other
 *   side reads as the share being broken.
 * - The bar the browser shows while sharing offers "share this tab instead", so
 *   the wrong window can be swapped without stopping and starting again.
 * - Whole screens are offered beside windows and tabs, because a game or anything
 *   that takes the whole screen is often only capturable that way.
 */
const PICKER = {
    selfBrowserSurface: "exclude",
    surfaceSwitching: "include",
    monitorTypeSurfaces: "include"
} as object;

/**
 * Whether the browser refused rather than failed.
 *
 * The difference decides who has to do something. A device that is busy or
 * missing is a fact about the machine and the call can go ahead without it; a
 * permission that was never granted is a question the reader has to answer, and
 * until they do, nothing they try will work - so it is the one failure that has
 * to stay on screen instead of being replaced a second later by whatever the
 * call server had to say about a call that was never going to carry anything.
 */
export function isDenial(error: unknown): boolean {
    const name = error instanceof Error ? error.name : "";
    return name === "NotAllowedError" || name === "SecurityError";
}

/** A device the browser can refuse, as the catalogs' `{device}` select names
 *  it: `other` is the microphone and the camera together. */
export type RefusedDevice = "microphone" | "camera" | "screen" | "other";

/** What the browser refused and why, worded by whoever shows it - in the
 *  reader's language, from `chat.media.refused.<kind>`. */
export interface Refusal {
    readonly kind: ReturnType<typeof refusalOf>;
    readonly device: RefusedDevice;
}

/**
 * What the browser refused, for a sentence somebody can do something about.
 *
 * `NotReadable` is the one worth naming precisely: on Windows a device is held
 * exclusively, and "another application is using it" is a sentence somebody can
 * act on in a way that "could not reach your microphone" is not.
 */
export function refused(error: unknown, device: RefusedDevice): Refusal {
    return { kind: refusalOf(error), device };
}

/** Which of those refusals it was, for a screen that words it in the reader's
 *  language: `chat.media.refused.<kind>` in the catalogs. */
export function refusalOf(error: unknown): "denied" | "busy" | "missing" | "unreachable" {
    const name = error instanceof Error ? error.name : "";
    if (name === "NotAllowedError" || name === "SecurityError") return "denied";
    if (name === "NotReadableError" || name === "AbortError") return "busy";
    if (name === "NotFoundError" || name === "OverconstrainedError") return "missing";
    return "unreachable";
}

/** What this browser has to offer, named. Labels are only filled in once a
 *  permission has been granted, which is why this is asked after the stream. */
export async function callDevices(): Promise<{
    microphones: CallDevice[];
    cameras: CallDevice[];
}> {
    const found = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const named = (kind: MediaDeviceKind, fallback: string): CallDevice[] =>
        found
            .filter((device) => device.kind === kind && device.deviceId)
            .map((device, index) => ({
                id: device.deviceId,
                label: device.label || `${fallback} ${index + 1}`
            }));
    return {
        microphones: named("audioinput", "Microphone"),
        cameras: named("videoinput", "Camera")
    };
}

/** What this browser's own screen is keyed by, whoever else is in the room and
 *  whether or not its seat has been named yet. A key that changed when the seat
 *  landed would take the video element down with it and drop the focus somebody
 *  had just asked for. */
export const LOCAL_SCREEN_KEY = "screen:self";

/** One screen with the big place in the room: which picture, whose, and how it
 *  is named while it is up there. */
export interface CallStage {
    readonly key: string;
    readonly stream: MediaStream;
    readonly name: string;
}

/**
 * Every screen being shared into the room, this browser's own included.
 *
 * Its own included, and that is the whole reason this exists. A screen used to
 * be folded into the sharer's own camera stream, so the one person in the call
 * who could not see what was being shared was the person sharing it: it turned
 * up in their head-sized tile down in the grid while everybody else had it
 * across the top of theirs.
 *
 * Theirs first, because it is the one they are responsible for and the one they
 * need to notice is going out. A list rather than a single value because several
 * people can share at once - each subscriber is only sent what they are
 * watching, so there was never a reason to allow only one.
 */
export function stagesOf(room: {
    localScreen: MediaStream | null;
    /** The sharer asked not to see their own stream: neither the local one nor
     *  the copy coming back from the server is drawn. */
    ownHidden?: boolean;
    /** This browser's seat, which is how its own screen is recognized coming
     *  back from the server. Not known for the first moment of a call. */
    participantId: string | null;
    screens: ReadonlyMap<string, MediaStream>;
    nameOf: (personId: string) => string;
    /** What a screen is called on the stage, in the reader's language. */
    words: { yourScreen: string; theirScreen: (name: string) => string };
}): CallStage[] {
    const stages: CallStage[] = [];
    if (room.localScreen && !room.ownHidden) {
        stages.push({
            key: LOCAL_SCREEN_KEY,
            stream: room.localScreen,
            name: room.words.yourScreen
        });
    }
    for (const [personId, stream] of room.screens) {
        // This browser's own screen coming back from the server, which happens
        // where a client subscribes to itself. Drawn twice it would be two
        // copies of one picture, one of them a round trip late.
        if ((room.localScreen || room.ownHidden) && personId === room.participantId) continue;
        stages.push({
            key: `screen:${personId}`,
            stream,
            name: room.words.theirScreen(room.nameOf(personId))
        });
    }
    return stages;
}

/**
 * The screens this reader has not put away.
 *
 * Somebody putting a screen up decides how much room the call takes on
 * everybody else's, and on a small one that is all of it. Putting one away is
 * the way out that is not leaving the call, and it has to work by removing the
 * screen from the room rather than by hiding it: everything downstream - whether
 * anything is staged, how tall the panel is, whether the faces are a strip -
 * reads the list, so a screen that is still on it is still holding the room open.
 */
export function watched(stages: readonly CallStage[], away: readonly string[]): CallStage[] {
    return stages.filter((stage) => !away.includes(stage.key));
}

/**
 * The screens this reader put away that are still going out.
 *
 * The other half of `watched`, and deliberately not "everything not on the
 * stage": a share that has ended is gone from the room, and saying somebody is
 * still sharing it would be saying something that is no longer true. What this
 * answers is the set worth telling the reader about - somebody is sharing, right
 * now, and they cannot tell nobody is looking.
 */
export function putAwayOf(stages: readonly CallStage[], away: readonly string[]): CallStage[] {
    return stages.filter((stage) => away.includes(stage.key));
}

/**
 * The put-away screens still worth remembering, once the shares have changed.
 *
 * A key outlives the share it names: a screen is keyed by whose it is, so the
 * same person sharing a second time arrives under the same key as the share that
 * was put away. Left alone, that is a decision made about something that is over
 * quietly hiding something new - somebody shares, and one person in the call
 * never sees it and is never told. Dropping keys whose share has ended means
 * putting one away lasts exactly as long as the thing it was about.
 */
export function stillShared(away: readonly string[], stages: readonly CallStage[]): string[] {
    return away.filter((key) => stages.some((stage) => stage.key === key));
}

/** How the room is laid out around whatever is being watched. */
export interface CallStaging {
    /** The screens with the big place, in the order they take it. */
    readonly showing: readonly CallStage[];
    /** Something is being watched, so the faces are a strip along the bottom
     *  rather than an even grid, and the panel is worth more of the column it
     *  sits in. */
    readonly staged: boolean;
    /** A screen was asked for by name and takes the panel whole. With one screen
     *  shared the faces are the only room left to give it: the share already had
     *  the big place and the strip, so "make this bigger" made nothing bigger
     *  until a second person shared. */
    readonly enlarged: boolean;
    /** The game being played in the call has its place on the stage. Off while
     *  something else was asked for by name - the game is kept running out of
     *  sight then, never closed, so it does not load again. */
    readonly activity: boolean;
}

/** The key a game played in the call has among the stage's pictures. */
export const ACTIVITY_KEY = "activity";

/**
 * What the room is built around right now.
 *
 * One answer rather than the same question asked in several places. The height
 * of the panel was decided a second time from the streams alone and disagreed
 * with the room: a face enlarged with nobody sharing got no more room, and a
 * screen hidden behind an enlarged face held room it was not using.
 *
 * A game played in the call is one more picture on the stage, the way a shared
 * screen is: it takes the big place with the faces a strip under it, it can be
 * asked for by name (`ACTIVITY_KEY`) to take the panel whole, and it steps
 * aside for a screen or a face asked for by name.
 *
 * @param live The key somebody asked to see bigger, already checked against
 *  what is in the room. A key naming nothing leaves the room as it was.
 * @param playing Whether this reader is playing a game in the call.
 */
export function stagingOf(
    stages: readonly CallStage[],
    live: string | null,
    playing = false
): CallStaging {
    // A face and a screen take the same place, so only one of them can have it.
    const camera = live !== null && live.startsWith("camera:");
    const showing = camera ? [] : stages.filter((stage) => live === null || live === stage.key);
    const activity = playing && !camera && (live === null || live === ACTIVITY_KEY);
    const pictures = showing.length + (activity ? 1 : 0);
    return {
        showing,
        staged: pictures > 0 || camera,
        enlarged: !camera && live !== null && pictures > 0,
        activity
    };
}

/**
 * The new picture of the room, keeping every stream that has not changed.
 *
 * A `MediaStream` is what a tile's video element is pointed at, and pointing one
 * at a different object restarts it - a black frame, a re-attach, and on a wall
 * of faces all of them at once. Since the whole room is worked out on every
 * track event, that would be the ordinary case rather than a rare one, so a
 * participant whose set of tracks is unchanged keeps the exact object they had.
 *
 * Compared by track identity rather than by count: a camera swapped for another
 * camera is the same number of tracks and a completely different picture.
 */
export function settle(
    held: ReadonlyMap<string, MediaStream>,
    found: ReadonlyMap<string, MediaStreamTrack[]>
): ReadonlyMap<string, MediaStream> {
    const next = new Map<string, MediaStream>();
    for (const [id, tracks] of found) {
        const before = held.get(id);
        const same =
            before !== undefined &&
            before.getTracks().length === tracks.length &&
            tracks.every((track) => before.getTrackById(track.id) !== null);
        next.set(id, same ? before : new MediaStream(tracks));
    }
    return next;
}
