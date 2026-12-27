/**
 * What a call looks like to the screens that draw one.
 *
 * Separate from the hook that fills it in, so the grid, the audio, the controls
 * and the guest page are written against a shape rather than against a
 * connection - and none of them mentions the media server, which is the only
 * thing that carries a call here.
 */

import type { MuteReason } from "./mute-cause";
import type { CallLock } from "./call-e2ee-session";
import type { MeetingView } from "@/lib/chat/meetings";
import type { CallAudioReport } from "./call-diagnosis";
import type { FilteredMic, MicFilter } from "./mic-filter";
import type { BackgroundScene, CameraBackground } from "./camera-background";
import type { CameraLook } from "./camera-look";
import type { CameraProblem } from "./camera-problem";
import type { CallLevel, CallQuality, QualityLadder } from "./call-quality";
import type { Reaction, ShownReaction } from "./call-signals";
import type { AudioRole, CombineRequest } from "./call-combine";
import type { SeatRestriction } from "@/lib/chat/voice-moderation";

/** What somebody else's controls are set to, as far as they have said. */
export interface PeerState {
    /**
     * Whether their microphone is off, as far as anybody here can honestly say.
     *
     * `unknown` is the state this used to be missing, and it is the difference
     * between a claim about somebody and a fact. A person who has said nothing
     * about themselves and has no microphone on the connection is not somebody
     * who muted themselves - they are somebody this browser has never heard
     * from. Drawing a mute icon over them says they chose to be quiet, and it is
     * the wrong answer badly enough that people press their own mute button
     * twice trying to fix it.
     *
     * Reachable in practice only when a connection did not finish, because a
     * browser that gets as far as talking to the call server announces itself
     * either way - including a browser that joined with no microphone at all,
     * which says so.
     */
    readonly mic: "on" | "muted" | "unknown";
    /** Kept as the plain question the tiles ask. True only when it is actually
     *  known to be off. */
    readonly muted: boolean;
    /** What turned it off, and when, as their browser said - see `mute-cause`.
     *  Null while it is on, or when an older browser says nothing. */
    readonly muteReason?: MuteReason | null;
    readonly deafened: boolean;
    /** Whether they are writing this call to a file. */
    readonly recording: boolean;
    /** Whether their hand is up. A state rather than an event, which is why it
     *  reaches somebody who joined after it went up - see `call-signals`. */
    readonly hand: boolean;
    /** When it went up, so a room draws one queue rather than one order each. */
    readonly handAt: number;
    /** The seat they are listening through, for people sitting in one room
     *  sharing one microphone between their devices - see `call-combine`. Null
     *  for an ordinary device, which is almost everybody. */
    readonly group: string | null;
    /** The game they claim to be playing in this call, as their attribute
     *  carries it; empty for none. Unvouched - see `lib/chat/call-activity`. */
    readonly activity?: string;
    /** Who they let draw on the screen they are sharing. */
    readonly annotators?: readonly string[];
    /** Whether the screen they are sharing can be controlled from the call:
     *  they are in the desktop app on a system that allows it, sharing a whole
     *  screen - see `lib/chat/call-control`. */
    readonly controllable?: boolean;
    /** Whether the window they are sharing is minimized or hidden, as their
     *  browser says - see `call-share-pause`. */
    readonly sharePaused?: boolean;
}

/** One microphone or camera, as the picker lists it. */
export interface CallDevice {
    readonly id: string;
    readonly label: string;
}

export interface CallState {
    readonly meeting: MeetingView | null;
    /** Seats the call server saw leave that the roster still lists. Not drawn:
     *  their leaving was already announced - see `call-arrivals`. */
    readonly departed: ReadonlySet<string>;
    readonly participantId: string | null;
    /** End-to-end encryption of this call's media: `off` only on a stage. */
    readonly lock: CallLock;
    readonly localStream: MediaStream | null;
    /** This browser's own screen, while it is sharing one. Kept apart from the
     *  stream above so the room can put it where every other screen goes -
     *  folded in, the one person who could not see the share was the sharer. */
    readonly localScreen: MediaStream | null;
    /** Remote camera and audio, by the participant id it belongs to. */
    readonly remote: ReadonlyMap<string, MediaStream>;
    /** Remote screens, by the participant id sharing one. Separate from their
     *  camera, because they are two different pictures of two different things
     *  and a room shows them differently. */
    readonly screens: ReadonlyMap<string, MediaStream>;
    /** The participant ids talking right now, this browser's own included. */
    readonly speaking: ReadonlySet<string>;
    /** What everybody else's microphone and headphones are set to, as far as
     *  they have said. Absent for somebody whose browser has not said yet, which
     *  draws as nothing rather than as "on". */
    readonly states: ReadonlyMap<string, PeerState>;
    readonly micOn: boolean;
    readonly cameraOn: boolean;
    /** Whether this browser has a camera to turn on at all. */
    readonly hasCamera: boolean;
    /** Whether a screen is going out. */
    readonly sharing: boolean;
    /** Between the press on Share and a share that is up or failed. */
    readonly shareStarting: boolean;
    /** Whether what this browser shares has stopped sending pictures - a
     *  minimized window. Optional so a hand-made state need not say. */
    readonly shareStill?: boolean;
    /** Whether everybody else is silenced here. Nobody else is told: it is a
     *  decision about this pair of ears. */
    readonly deafened: boolean;
    /** What a moderator has put on this browser's seat. The media server
     *  enforces it; the buttons read it so they do not offer to undo it. */
    readonly moderation: SeatRestriction;
    readonly ended: boolean;
    /** Whether it ended here because another device of the same account took
     *  the seat - the reader is still in the room, on that device. Optional so
     *  a hand-made state need not say. */
    readonly displaced?: boolean;
    /** When the room's own chat last changed, as a moment in time. What was said
     *  is read from the server by whatever draws it; this is the nudge that
     *  there is something new to read, so nothing has to poll. */
    readonly saidAt: number;
    /** What went wrong, in a sentence the call screen can show. Most often the
     *  browser refusing the camera, which is the reader's decision to reverse. */
    readonly error: string;
    readonly microphones: readonly CallDevice[];
    readonly cameras: readonly CallDevice[];
    readonly microphoneId: string | null;
    readonly cameraId: string | null;
    /**
     * Whether your own tile is drawn the way a mirror would draw it.
     *
     * Yours only, and never what is sent: a camera pointed at a face already
     * sends a picture that is the right way round for everybody watching it, and
     * flipping that would turn the writing on your shirt backwards for them.
     * Worked out from which way the camera faces, and overridable - see
     * `call-mirror`.
     */
    readonly mirrored: boolean;
    /** Draw it the other way round, and remember that for this browser. */
    flipCamera: () => void;
    /** How much picture to send, as chosen. `auto` is the default and means the
     *  connection decides - see `call-quality`. */
    readonly cameraQuality: CallQuality;
    readonly screenQuality: CallQuality;
    /** What is actually going out. The same as the setting unless it is `auto`,
     *  in which case this is where the connection has settled - which is worth
     *  showing, because "automatic" with no number is a shrug. */
    readonly cameraLevel: CallLevel;
    readonly screenLevel: CallLevel;
    /** The ladder `screenLevel` is a rung of, once a share has been seen
     *  moving on auto; absent means the ordinary screen ladder. */
    readonly screenLadder?: QualityLadder;
    setCameraQuality: (value: CallQuality) => void;
    setScreenQuality: (value: CallQuality) => void;
    /** How much is being done to what the microphone hears. */
    readonly cleanMic: MicFilter;
    setCleanMic: (level: MicFilter) => void;
    /** Which filter is actually running, or null for none. Not always the one
     *  asked for: a model can fail to start, and a license can fail to load. */
    readonly micFilter: FilteredMic["using"] | null;
    /** Whether this instance has a licensed filter connected at all. */
    readonly licensedFilter: boolean;
    /** What is drawn behind the camera, as chosen - see `camera-background`. */
    readonly background: CameraBackground;
    setBackground: (value: CameraBackground) => void;
    /** The picture behind `image`, kept in this browser and nowhere else. Null
     *  until somebody has chosen one, which is also why the setting that uses it
     *  is not offered until then. */
    readonly backgroundImage: string | null;
    /** Choose a picture from this machine and use it. Rejects with something
     *  worth reading when the file is not one. */
    pickBackground: (file: File) => Promise<void>;
    /** Use one of the pictures Polaris ships. */
    chooseBackgroundScene: (scene: BackgroundScene) => void;
    /** Which background is actually being drawn, or null for none. Not always
     *  the one asked for: the model has to download and start. */
    readonly backgroundRunning: CameraBackground | null;
    /** Why the background that was asked for is not running. */
    readonly backgroundProblem: CameraProblem | null;
    /** The camera's light, color and framing - see `camera-look`. */
    readonly look: CameraLook;
    setLook: (patch: Partial<CameraLook>) => void;
    /**
     * Join the call server again, after the client has given up on it.
     *
     * The room it gave up on is kept, and a kept room is what stops every later
     * attempt from starting - so without this, "nothing more will be heard" was
     * true until the reader left the call. Does nothing while a room is still
     * connected or trying to be.
     */
    rejoin: () => void;
    toggleMic: () => void;
    toggleCamera: () => void;
    toggleShare: () => void;
    /** Pick another screen, tab or window without ending the share. */
    changeShare: () => void;
    /** A change of stream waiting on the picker. */
    readonly changingShare: boolean;
    /** Whether the share carries sound, and whether that sound is going out. */
    readonly shareAudio: { readonly has: boolean; readonly on: boolean };
    setShareAudio: (on: boolean) => void;
    toggleDeafen: () => void;
    chooseMicrophone: (deviceId: string) => void;
    chooseCamera: (deviceId: string) => void;
    refresh: () => void;

    /**
     * Everybody in this call whose device this one can hear in the room around
     * it - see `call-nearby`. A suggestion and never an instruction: nothing is
     * combined without somebody pressing something.
     */
    readonly nearby: ReadonlySet<string>;

    /** The part this browser plays in its audio group, or null when it is in
     *  none - which is every ordinary call. */
    readonly audioRole: AudioRole | null;
    /** The seat of the device carrying the room for the group. */
    readonly audioHost: string | null;
    /** The other seats in the group. */
    readonly audioMembers: readonly string[];
    /** Whether combining is offered right now: only with three or more people
     *  in the call - see `combineOffered`. */
    readonly combineOpen: boolean;
    /** Somebody this browser has asked to go quiet, until they answer. */
    readonly combineAsked: string | null;
    /** Somebody asking this browser to go quiet, until it answers. */
    readonly combineRequest: CombineRequest | null;
    /** Go quiet and let their device carry the room. Changes nothing for
     *  anybody else, which is why it needs nobody's permission. */
    combineWith: (participantId: string) => void;
    /** Ask them to go quiet while this device carries the room. It turns off
     *  their microphone and their speakers, so it is a request rather than an
     *  instruction. */
    askToCombine: (participantId: string) => void;
    answerCombine: (accept: boolean) => void;
    leaveCombine: () => void;

    /** Whether this browser is announcing that it is recording. What is actually
     *  being written lives with the recorder - see `call-recorder`; this is the
     *  half everybody else in the call can see. */
    readonly recording: boolean;
    setRecording: (on: boolean) => void;

    /** Whether this browser's own hand is up, and the control that changes it.
     *  Everybody else's is in their `PeerState`. */
    readonly handRaised: boolean;
    setHandRaised: (up: boolean) => void;
    /** Who has a hand up, oldest first - a hand is a queue, and knowing who to
     *  go to next is the reason anybody puts one up. */
    readonly hands: readonly string[];
    /**
     * Put a hand down: your own, or - for whoever is chairing - somebody else's.
     *
     * Somebody else's is a request rather than an instruction, because a hand
     * rides in an attribute and a browser may only write its own. Theirs hears
     * it, checks it came from the host, and lowers. Offer it to nobody else: the
     * refusal is on their side, but a button that does nothing is worse than no
     * button.
     */
    lowerHand: (participantId: string) => void;
    /** Whether the reader is chairing this call. What the queue is for, and who
     *  the sound of a hand going up is played to. */
    readonly hosting: boolean;

    /** Reactions on screen right now, each for a few seconds. Ephemeral by
     *  design: see `call-signals`. */
    readonly reactions: readonly ShownReaction[];
    react: (reaction: Reaction) => void;

    /** Say which game this browser is playing in the call (an encoded claim),
     *  or "" for none. A state: whoever joins later reads it. */
    setActivity: (claim: string) => void;
    /** Pass a game message to these seats only, unreliably: a late position is
     *  worth nothing. */
    sendActivity: (to: readonly string[], message: unknown) => void;
    /** Hear game messages from the other seats; returns the way to stop. */
    listenActivity: (listener: (from: string, raw: unknown) => void) => () => void;

    /** Say who may draw on this browser's shared screen (see
     *  `lib/chat/call-annotate`), send a drawing message to some seats or the
     *  whole room, and hear the room's. Optional so a hand-made state need not
     *  say; a call without them offers no drawing. */
    setAnnotators?: (value: string) => void;
    sendAnnotate?: (to: readonly string[] | null, message: unknown) => void;
    listenAnnotate?: (listener: (from: string, raw: unknown) => void) => () => void;

    /** Say whether this browser's shared screen can be controlled, send a
     *  control ask or answer to one seat, and hear them (`lib/chat/call-control`).
     *  Optional: a call without them offers no control. */
    setControlOffer?: (on: boolean) => void;
    sendControl?: (to: string, message: unknown) => void;
    listenControl?: (listener: (from: string, raw: unknown) => void) => () => void;
    /** What a control code is sealed to: the call's own id. */
    readonly roomName?: string | null;

    /**
     * Whether sound is actually flowing, and what to say when it is not.
     *
     * Everything else here is true long before any sound has moved - a face, a
     * ring, a subscribed track - so a call that carried nothing looked exactly
     * like one that worked. This is the half read off the counters; see
     * `call-diagnosis`.
     */
    readonly audio: CallAudioReport;

    /**
     * The track this browser is actually publishing as its voice.
     *
     * Not the same object as the microphone whenever a filter is running: what
     * goes out is then the model's output, and watching the device instead would
     * miss a graph that had stopped producing anything - which is the exact way
     * a call publishes silence while every control on screen says it is fine.
     */
    readonly outgoing: MediaStreamTrack | null;
}
