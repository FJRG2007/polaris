"use client";

/**
 * A call through the media server.
 *
 * The only way a call is carried. Each browser opens **one** connection,
 * publishes its microphone and camera **once**, and receives everybody else's
 * back from the server - rather than one connection and one upload of the same
 * camera per other person, which is fine for two people on one wifi and falls
 * over at four on domestic upstream.
 *
 * Three things follow from having something in the middle, and they are the
 * reasons for doing it rather than side effects:
 *
 * - **It connects.** The server has an address both browsers can reach, so
 *   neither has to discover its own and neither needs a relay of its own.
 * - **It sends less.** `dynacast` stops publishing the quality layers nobody is
 *   currently watching, and each tile asks for the resolution it is actually
 *   drawn at (`call-layer`) - so a face in a 160px tile is not a 720p stream
 *   being thrown away after decode, and the screen somebody is watching comes
 *   in at its top copy.
 * - **There is nothing to negotiate.** No offers, no answers, no candidates, no
 *   book of which slot carries the screen. Publishing a track says what it is,
 *   and a subscriber is told.
 *
 * What Polaris still owns is everything about *who*: the meeting, the roster,
 * the waiting room, and the ticket that lets a browser in - see `call-server`.
 * The media server is only ever told "this identity may be in this room", and it
 * is the seat somebody already holds that decides whether they get told that.
 *
 * The microphone is opened here rather than by the media server's own helper,
 * because the noise filter lives between the device and the call: what gets
 * published is the track that comes out of the model - see `mic-filter` - and
 * the raw device track stays behind it, which is what mute, the device picker
 * and the teardown all refer to.
 */

import { z } from "zod";
import { callRemoteSchema, emitCallRemote } from "@/lib/chat/call-remote";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as shareStart from "./call-share-start";
import * as quality from "./call-quality";
import * as layer from "./call-layer";
import * as pressure from "./call-pressure";
import { setStreamPrefs, streamShape, useStreamPrefs } from "./stream-shape";
import * as shareHeal from "./call-share-heal";
import * as sharePause from "./call-share-pause";
import * as shareReport from "./call-share-report";
import { volumeFor } from "./call-volumes";
import { setMicDevice } from "./mic-device";
import { callDeviceId } from "./call-device";
import * as actions from "./meeting-actions";
import { isTvIdentity } from "@/lib/tv/show/room";
import * as callKeys from "./call-e2ee-session";
import { callBinding } from "@/lib/chat/e2ee/sealed-chat";
import * as callRequests from "./call-requests";
import { callServerUrl } from "./call-address";
import { followCallStream } from "./call-stream";
import {
    holdSeat,
    keepSeat,
    leaveSeat,
    takeSeatBack,
    type CarriedCall,
    type SeatStanding,
    type VoiceState
} from "./call-seat";
import { restoreLeft } from "./call-departures";
import { NEARBY_SLOTS, nearbyEnabled, scanNearby } from "./call-nearby";
// What somebody says about their own controls, and why muting has to be said
// out loud at all rather than read off the publication.
import { DEAFENED, MUTED, RECORDING, peerState } from "./call-peer-state";
import {
    HAND,
    HAND_AT,
    REACTION_FOR_MS,
    callSignalSchema,
    handQueue,
    type CallSignal,
    type Reaction,
    type ShownReaction,
    withShown
} from "./call-signals";
import { useToast } from "@polaris/ui";
import { useVoiceGate } from "./voice-gate";
import { measureVoice } from "./voice-level";
import { MUTE_CAUSE, sayMuteCause, type MuteCause } from "./mute-cause";
import {
    OUTPUT_CHECK_MS,
    SILENT_OUTPUT_CHECKS,
    deviceGone,
    reacquireMic,
    swallowedVoice,
    watchMic,
    type MicTrouble
} from "./mic-watch";
import { clipBusy, onClipsChanged, ownEcho, playClip, stopClips } from "./soundboard-player";
import { soundListener } from "./soundboard-prefs";
import {
    playbackVolume,
    soundPlayedSchema,
    soundStoppedSchema,
    SOUNDBOARD_TOPIC,
    type SoundPlayed
} from "@/lib/chat/soundboard";
import {
    CALL_MODERATIONS,
    heldBack,
    microphoneAllowed,
    moderationNotice,
    subscriptionRules,
    UNRESTRICTED,
    type SeatRestriction
} from "@/lib/chat/voice-moderation";
import { useMicGain } from "./mic-gain";
import { useVoiceSettings, voiceSettings } from "./voice-settings";
import * as cues from "@/lib/call-cues";
import { useWatchedStreams } from "./call-stream-audio";
import * as arrivals from "./call-arrivals";
import * as rosterSync from "./call-roster-sync";
import { knownMeeting } from "./call-known-roster";
import { shareSound } from "./call-share-sound";
import { withCameraDevice } from "./camera-device";
import { callMuted, setCallMuted } from "./call-muted";
import { rememberVoice, startingVoice, takeRememberedVoice } from "./call-voice-resume";
import type { MeetingView } from "@/lib/chat/meetings";
import { pressDeafen, pressMic } from "./call-voice-controls";
import { afterPaint, maskCamera, type MaskedCamera } from "./camera-filter";
import type { CameraProblem } from "./camera-problem";
import { cameraLook, lookIsPlain, lookKey, useCameraLook, type CameraLook } from "./camera-look";
import type { CallDevice, CallState, PeerState } from "./call-state";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { holdReload } from "@/lib/reload-safety";
import { filterMic, type FilteredMic, type MicFilter } from "./mic-filter";
import { applyMicCleanup, micCleanup, micConstraints, useMicCleanup } from "./mic-cleanup";
import {
    callDevices,
    isDenial,
    LOCAL_SCREEN_KEY,
    openMedia,
    openScreen,
    refused,
    screenSource,
    settle,
    type Refusal,
    type RefusedDevice
} from "./call-media";
import { mirrorChoice, mirrorsPicture, setMirrorChoice, type MirrorChoice } from "./call-mirror";
import { ownAudioCanBeLeftOut, ownAudioOfTracks } from "./share-audio";
import { extraPublications, oneVoice, serialized, type PublishedTrack } from "./call-tracks";
import { retuneScreenEncoding, swapScreen, type EncodedTrack } from "./call-share-menu";
import { CALL_ROOM_OPTIONS } from "./call-room-options";
import type {
    LocalVideoTrack,
    Participant,
    RemoteTrackPublication,
    Room,
    Track,
    TrackPublication
} from "livekit-client";
import { ACTIVITY_ATTRIBUTE, ACTIVITY_TOPIC, reportPoseFailure } from "@/lib/chat/call-activity";
import { ANNOTATE_TOPIC, ANNOTATORS } from "@/lib/chat/call-annotate";
import { CONTROL_OFFER, CONTROL_TOPIC } from "@/lib/chat/call-control";
import {
    cameraBackground,
    useCameraBackground,
    type BackgroundScene,
    type CameraBackground
} from "./camera-background";
import {
    AUDIO_GROUP,
    audioPlan,
    combineMessageSchema,
    combineOffered,
    type AudioRole,
    type CombineMessage,
    type CombineRequest
} from "./call-combine";
import {
    carriedSound,
    diagnoseCall,
    SERVER_LOST,
    roomClosed,
    settlingFor,
    UNKNOWN_AUDIO,
    type CallAudioFacts,
    type CallAudioReport,
    type CallLink,
    type HeardFrom,
    type MicSending
} from "./call-diagnosis";

/** How often the server is told this browser is still on the call. Comfortably
 *  inside the window it sweeps on. */
const KEEPALIVE_MS = 10_000;

/** The longest wait between attempts to join again after the call server dropped the room. */
const REJOIN_MAX_MS = 15_000;

/** How long after the roster changes this browser starts listening for the other
 *  devices in the room. Long enough for whoever caused the change to have
 *  finished joining, so they are playing their tone while everybody listens. */
const LISTEN_AFTER_MS = 400;

/** How long arrivals and departures are gathered into one toast. The chime is
 *  not held for it. */
const ARRIVAL_BATCH_MS = 600;

/** The longest a sound's cue waits on the sound: longer than the slowest
 *  MyInstants fetch plus the fifteen seconds such a sound may play. */
const SOUND_CUE_MAX_MS = 30_000;

/** How often a shared screen's frames are counted for starving, and the
 *  slowest rung judged: at 5 fps a dropped frame is the point of the rung. */
const STARVED_EVERY_MS = 2_000;
const STARVED_RUNG_FPS = 15;
/** A share is not judged in its first seconds, while the line's estimate is
 *  still climbing and every picture, a still page too, drops frames; and it
 *  has to starve on this many readings in a row. */
const STARVED_AFTER_MS = 6_000;
const STARVED_READINGS = 2;

/**
 * How many times in a row the seat may fail to be kept before this stops asking.
 *
 * A beat that never gives up sounds harmless and is not: on this instance the
 * firewall once read a flood of failing beats as somebody trying URLs and banned
 * the address, which took the entire dashboard away from a signed-in person in
 * the middle of a call.
 *
 * The beat goes to a route (`seatUrl`), not a server action. An action is named
 * by an id the build that served the page minted, so a Polaris update under an
 * open call made every beat a 404, the tabs gave up, and the new server swept
 * everybody off the roster and ended the call. The route is the same in every
 * build, so an update no longer fails the beat at all.
 *
 * It never gives up while the call is on screen. It used to stop after three
 * misses - half a minute - and an update that took longer than that to come back
 * left every tab silent for good, so the new server swept every seat and closed
 * every call. A seat swept while the server was away is taken back by the next
 * beat that lands (`holdSeat`).
 */

/**
 * The client for the media server, fetched at the moment a call needs it.
 *
 * Types at the top of the file, code only here. The provider that holds a call
 * is mounted above every screen in Polaris - which is what lets somebody walk
 * around mid-call - so anything imported here for real would be in the bundle of
 * the settings page, the deploy page and every other page, downloaded by people
 * who will never be in a call and by instances that have no call server at all.
 * A few hundred kilobytes of media client is not the price of opening a
 * dashboard.
 *
 * Cached across calls, because the second call of the day should not fetch it
 * again.
 */
type LiveKit = typeof import("livekit-client");
let client: LiveKit | null = null;

async function livekit(): Promise<LiveKit> {
    client ??= await import("livekit-client");
    return client;
}

/**
 * The three kinds of thing a browser publishes, spelled out.
 *
 * These are the values of the media client's own enum, written here so that
 * naming one does not drag the module in - an enum is a runtime object, and
 * importing it for a constant would undo the whole of the paragraph above.
 * Asserted to the enum's type rather than declared as strings, so a rename on
 * the other side is a build error here.
 */
const MICROPHONE = "microphone" as Track.Source;
const CAMERA = "camera" as Track.Source;
const SCREEN = "screen_share" as Track.Source;
const SCREEN_AUDIO = "screen_share_audio" as Track.Source;
/** How often a viewer looks at the screens it is receiving - see
 *  `call-share-heal`. */
const SHARE_LOOK_MS = 2_500;
/** How long a stalled screen is let go of before it is taken again. Long
 *  enough for the server to drop the old subscription first. */
const SHARE_RESUBSCRIBE_GAP_MS = 500;
/** What `Room.state` reads when the connection is up, spelled out for the same
 *  reason. */
const CONNECTED = "connected" as Room["state"];

/** The other three the sampler has to tell apart, spelled out for the same
 *  reason. A client putting itself back together is not one that has given up,
 *  and saying so is the difference between a reader waiting a moment and a
 *  reader rejoining a call that was about to come back. */
const CONNECTING = "connecting" as Room["state"];
const RECONNECTING = "reconnecting" as Room["state"];
/** What the call says after the microphone was reopened - see `recoverDevice`. */
const RECOVERED_NOTICE = {
    same: "callRoom.micReconnected",
    default: "callRoom.micSwitchedToDefault",
    lost: "callRoom.micLost"
} as const;

const SIGNAL_RECONNECTING = "signalReconnecting" as Room["state"];
const DISCONNECTED = "disconnected" as Room["state"];

/**
 * How often the call is asked whether sound is actually flowing.
 *
 * Slow on purpose. This is a diagnosis rather than a meter: it exists to answer
 * "why can nobody hear anything" a few seconds after somebody starts wondering,
 * and reading a connection's statistics is not free.
 */
const AUDIO_CHECK_MS = 3_000;

/**
 * How long the byte counter may sit still before it is treated as stopped.
 *
 * Bytes keep arriving through a pause - audio is sent discontinuously, so
 * silence is cheap frames rather than no frames - and a gap of several seconds in
 * those is a connection that has stopped carrying. Sound is not timed at all:
 * whether somebody's audio carries sound is asked once, of everything they have
 * sent since they joined, because a person listening without muting is silent for
 * as long as they listen - see `heardFrom`.
 */
const ARRIVING_WITHIN_MS = 8_000;

/*
 * How long the room is left alone after it changes before anything is judged -
 * and it is longer for a call that has never carried a byte. Somebody admitted
 * to a call is on the roster before their browser has asked for a ticket,
 * connected, opened a microphone and published it; every one of those seconds
 * looks exactly like a person whose audio never arrived. The rule is
 * `settlingFor` in `call-diagnosis`, where it can be checked without a browser.
 */

/** How many times a microphone that will not go on the call is put back before
 *  Polaris stops trying and says so. Three, because the two causes worth
 *  retrying - a graph that had not started and a publication lost to a
 *  reconnection - are both fixed by the first or second attempt, and a fourth is
 *  a browser that is not going to do it. */
const MIC_REPAIR_TRIES = 3;

/** A second stall of the microphone filter within this long means the machine
 *  cannot keep it running, and the raw microphone goes out instead. */
const STALL_FALLBACK_MS = 2 * 60_000;

/**
 * How long somebody is alone in a call before the room behind it is let go of.
 *
 * Not immediately, and the margin is the whole of the design. Somebody hanging
 * up and coming straight back, or the first of two people arriving half a minute
 * early, are the ordinary shapes of a call - and releasing on the second they
 * are alone would make every one of those a reconnection, paid to save a room
 * that was about to be used again anyway.
 *
 * Forty-five seconds is past both of those and well short of the case this is
 * for, which is somebody sitting in an empty room while they wait.
 */
const REST_AFTER_MS = 45_000;

/**
 * The meeting's own stream, which is about people rather than media.
 *
 * Only the room, never the media: with a server in the middle there is nothing
 * for one browser to say to another. What is left is who is here, who is
 * waiting, and whether it is over.
 */
const frameSchema = z.discriminatedUnion("kind", [
    z.object({
        kind: z.literal("seated"),
        participantId: z.string(),
        admission: z.string()
    }),
    z.object({ kind: z.literal("roster"), joined: rosterSync.joinedSchema.optional() }),
    z.object({ kind: z.literal("present"), present: z.array(rosterSync.joinedSchema) }),
    z.object({ kind: z.literal("ended") }),
    // Somebody typed something into the room's chat. Carried on the connection
    // the room already holds rather than on one of its own: a second stream per
    // browser, to the same route, to be told the same kind of thing, is a
    // connection nobody needs.
    z.object({ kind: z.literal("said") }),
    /** Another browser of this same account took the call. */
    z.object({ kind: z.literal("claimed"), deviceId: z.string().optional() }),
    /** A moderator muted, deafened or disconnected this seat, or undid it. */
    z.object({ kind: z.literal("moderated"), action: z.enum(CALL_MODERATIONS) }),
    /** The person in this seat asked for one of their own controls from a
     *  deck key. Acted on by the provider, which holds the recorder too. */
    z.object({ kind: z.literal("remote"), remote: callRemoteSchema })
]);

/** Whether two verdicts say the same thing, so a call that has not changed does
 *  not re-render every screen drawing one every few seconds. */
function sameReport(left: CallAudioReport, right: CallAudioReport): boolean {
    return (
        left.ok === right.ok &&
        left.blame === right.blame &&
        left.headline === right.headline &&
        left.fix === right.fix &&
        left.lines.length === right.lines.length &&
        left.lines.every((line, index) => {
            const other = right.lines[index];
            return (
                other !== undefined &&
                line.label === other.label &&
                line.value === other.value &&
                line.state === other.state
            );
        })
    );
}

/** What asking for a ticket answers. Named so a request that could not be made
 *  at all can be turned into the same shape and read the same way. */
type CallTicket = Awaited<ReturnType<typeof actions.callTokenAction>>;

export function useSfuCall(
    meetingId: string | null,
    options?: {
        video?: boolean;
        channelId?: string;
        viewerId?: string;
        /** A call still being joined: nothing is opened, only drawn. */
        pendingMeetingId?: string | null;
    }
): CallState {
    const t = useTranslations("chat");
    const words = useRef(t);
    words.current = t;
    const withVideo = options?.video ?? true;

    const [meeting, setMeeting] = useState<MeetingView | null>(null);
    const [participantId, setParticipantId] = useState<string | null>(null);
    const [localStream, setLocalStream] = useState<MediaStream | null>(null);
    const [localScreen, setLocalScreen] = useState<MediaStream | null>(null);
    const [remote, setRemote] = useState<ReadonlyMap<string, MediaStream>>(new Map());
    const [screens, setScreens] = useState<ReadonlyMap<string, MediaStream>>(new Map());
    const [states, setStates] = useState<ReadonlyMap<string, PeerState>>(new Map());
    const [speaking, setSpeaking] = useState<ReadonlySet<string>>(new Set());
    const [micOn, setMicOn] = useState(true);
    /** The same, for the buttons: they decide from what the person asked for,
     *  which the track's own flag stops saying once a gate is closing it. */
    const micOnRef = useRef(true);
    micOnRef.current = micOn;
    /** What last turned the microphone off, as said to the room - see
     *  `mute-cause`. Empty while nothing has. */
    const muteCauseRef = useRef("");
    /** Whether the microphone was on when this browser deafened, so
     *  undeafening gives back what it took. */
    const micBeforeDeafen = useRef(true);
    const [cameraOn, setCameraOn] = useState(withVideo);
    const [hasCamera, setHasCamera] = useState(false);
    const [sharing, setSharing] = useState(false);
    /** Between the press on Share and a share that is up or failed. */
    const [shareStarting, setShareStarting] = useState(false);
    /** Which share is current: a later press or a stop overtakes the one opening. */
    const shareAttempt = useRef(0);
    /** The attempt still opening, or -1. */
    const shareOpening = useRef(-1);
    /** The share goes out at `SHARE_REDUCED`, because the path asked for it. */
    const shareReduced = useRef(false);
    const failShareRef = useRef<(why: "publish") => void>(() => undefined);
    const watchShareMediaRef = useRef<(track: MediaStreamTrack) => void>(() => undefined);
    /**
     * Whether what is being shared has stopped sending pictures: the browser
     * mutes the track while the window it films is minimized or covered - a
     * game in full screen minimizes itself the moment somebody switches away.
     * Everybody else then sees the last picture, frozen, and only the person
     * sharing can do anything about it, so they are the one told.
     */
    const [shareStill, setShareStill] = useState(false);
    /**
     * Whether a shared window has stopped delivering frames without the browser
     * muting it - the other way a minimized window shows up. Read off the
     * sender's stats; see `call-share-pause`.
     */
    const [shareStalled, setShareStalled] = useState(false);
    /** Either of the two, while sharing: what the room is told as "paused". */
    const sharePausedNow = sharing && (shareStill || shareStalled);
    const sharePausedRef = useRef(false);
    sharePausedRef.current = sharePausedNow;
    /** Whether the share carries a sound track, and whether it is going out -
     *  the box in the share menu. */
    const [shareAudio, setShareAudioState] = useState({ has: false, on: true });
    /** The box as last set, kept for the next pick: somebody who turned the
     *  sound off does not get it back by changing what they share. */
    const shareAudioOn = useRef(true);
    /** A change of stream waiting on the picker. */
    const [changingShare, setChangingShare] = useState(false);
    const [deafened, setDeafened] = useState(false);
    /** What the seat is told on every beat. A ref, because the beat is set up
     *  once per room and would otherwise keep reporting the state it started
     *  with. */
    const voiceRef = useRef<VoiceState>({ muted: false, deafened: false, streaming: false });
    const [ended, setEnded] = useState(false);
    /** `ended`, for the timers that outlive a render. */
    const over = useRef(false);
    over.current = ended;
    /** When the room last said something in its own chat. A moment rather than
     *  the messages themselves: what was said is read from the server by
     *  whatever is drawing it, and this is only the nudge to go and ask. */
    const [saidAt, setSaidAt] = useState(0);
    const [error, setError] = useState("");
    /** The sentence a device that would not open put on screen, and which
     *  device it was about, so that device opening after all takes it back -
     *  and nothing else the call has said. */
    const deviceTrouble = useRef<{ device: RefusedDevice; message: string } | null>(null);
    /** Say that a device would not open, in the reader's language. */
    const sayDevice = useCallback((device: RefusedDevice, said: Refusal | string): string => {
        const message =
            typeof said === "string"
                ? said
                : words.current(`media.refused.${said.kind}` as const, { device: said.device });
        deviceTrouble.current = { device, message };
        setError(message);
        return message;
    }, []);
    /** That device is working now: what was said about it no longer holds. The
     *  microphone and the camera together are answered by either of them. */
    const deviceBack = useCallback((device: RefusedDevice) => {
        const trouble = deviceTrouble.current;
        if (!trouble) return;
        if (trouble.device !== device && !(trouble.device === "other" && device !== "screen"))
            return;
        deviceTrouble.current = null;
        setError((current) => (current === trouble.message ? "" : current));
    }, []);
    /** What the call shows about its end-to-end encryption - see `call-e2ee`. */
    const [lock, setLock] = useState<callKeys.CallLock>("pending");
    const [microphones, setMicrophones] = useState<readonly CallDevice[]>([]);
    const [cameras, setCameras] = useState<readonly CallDevice[]>([]);
    const [microphoneId, setMicrophoneId] = useState<string | null>(null);
    const [cameraId, setCameraId] = useState<string | null>(null);
    /**
     * Which way round your own picture is drawn for you.
     *
     * Local to this browser and never sent: mirroring what other people receive
     * would turn the writing on your shirt backwards for them. What is kept here
     * is the camera's own answer about which way it faces, so the default can be
     * the right one without anybody being asked - see `call-mirror`.
     */
    const [cameraFacing, setCameraFacing] = useState<string | null>(null);
    const [mirror, setMirror] = useState<MirrorChoice>("auto");
    useEffect(() => setMirror(mirrorChoice()), []);
    const [micFilter, setMicFilter] = useState<FilteredMic["using"] | null>(null);
    /**
     * The microphone as something the gate can watch.
     *
     * A ref cannot be an effect's dependency, and the gate has to start when the
     * device opens and stop when it closes. Held as state beside the ref rather
     * than replacing it: everything else here reads the track synchronously, in
     * the middle of publishing.
     */
    const [micTrack, setMicTrack] = useState<MediaStreamTrack | null>(null);
    /** The same, for the track the noise model produces - what voice activity
     *  listens to when the reader asked for the better detection. */
    const [filteredTrack, setFilteredTrack] = useState<MediaStreamTrack | null>(null);
    const [licensedFilter, setLicensedFilter] = useState(false);
    /** Which background is actually being drawn behind this browser, and why
     *  there is none when one was asked for - see `camera-filter`. */
    const [cameraMask, setCameraMask] = useState<CameraBackground | null>(null);
    const [maskProblem, setMaskProblem] = useState<CameraProblem | null>(null);
    /**
     * Everything about sharing one microphone with the people sitting next to
     * you - see `call-combine` for what a group is and `call-nearby` for how a
     * room is noticed at all.
     *
     * The role is derived rather than chosen: it is `companion` while this
     * browser is pointing at somebody, `room` while somebody is pointing here,
     * and null in an ordinary call, which is almost all of them.
     */
    const [audioGroup, setAudioGroup] = useState<string | null>(null);
    const [audioRole, setAudioRole] = useState<AudioRole | null>(null);
    const [audioHost, setAudioHost] = useState<string | null>(null);
    const [audioMembers, setAudioMembers] = useState<readonly string[]>([]);
    const [combineAsked, setCombineAsked] = useState<string | null>(null);
    const [combineRequest, setCombineRequest] = useState<CombineRequest | null>(null);
    const [nearby, setNearby] = useState<ReadonlySet<string>>(new Set());
    /** How many other people are on the media connection, for `combineOpen`. */
    const [connected, setConnected] = useState(0);
    /** Whether combining is open, for the paths that decide it outside a render:
     *  a menu is a screen, and the rule belongs to the call rather than to
     *  whatever happens to be drawn. */
    const combineOpenRef = useRef(false);
    /** Whether this browser is telling the room it is recording. What is being
     *  written lives in `call-recorder`; this is the half everybody can see. */
    const [recording, setRecordingSaid] = useState(false);
    /** This browser's own hand. Said out loud as an attribute as well, which is
     *  what carries it to somebody who joins after it went up. */
    const [handRaised, setHandUp] = useState(false);
    /** When this browser's own hand went up, so its place in the queue is the
     *  same one everybody else computes for it. */
    const handUpAt = useRef(0);
    /**
     * The seat the host is sitting in, which is not the same thing as their
     * account.
     *
     * A call is addressed by seat: the media server knows identities it handed
     * out for this meeting and nothing about who owns them. The meeting knows the
     * other half, so the two are joined once here - and this is what a request
     * arriving over the wire is checked against, in a ref rather than in the
     * dependencies of the room's listeners, which are set up once and must not be
     * rebuilt every time somebody's name changes.
     */
    const hostSeat = useRef<string | null>(null);
    /**
     * Lower this browser's own hand, reachable from the data handler that is set
     * up long before the control which does it exists.
     *
     * The same shape as `reopen` further down, and for the same reason: the
     * room's listeners are attached once, and reaching forwards through a ref is
     * what keeps them from being torn down and rebuilt every time a hand moves.
     */
    const putHandDown = useRef<(() => void) | null>(null);
    /** Reactions on screen, each swept a few seconds after it arrived. */
    const [reactions, setReactions] = useState<readonly ShownReaction[]>([]);
    useEffect(() => {
        hostSeat.current =
            meeting?.participants.find(
                (person) => person.userId !== null && person.userId === meeting.hostId
            )?.id ?? null;
    }, [meeting]);
    /**
     * Whether the reader is the one chairing this call, which is what a queue of
     * hands is actually for.
     *
     * Read from the meeting rather than from the ref above, though they say the
     * same thing: a ref changing schedules no render, so a screen drawn from one
     * would keep whatever it was told first. The ref is for the listeners, which
     * are not redrawn; this is for the screen, which is.
     */
    const hosting = Boolean(
        participantId &&
        meeting &&
        meeting.participants.some(
            (person) =>
                person.id === participantId &&
                person.userId !== null &&
                person.userId === meeting.hostId
        )
    );
    /**
     * Whether this browser is holding a room nobody else is in.
     *
     * A call with one person in it carries nothing: there is no subscriber, so
     * every packet published is encoded, sent and thrown away, and the room
     * itself is a session the media server keeps alive for an audience of
     * nobody. On a small machine running everything else Polaris runs, that is
     * a cost paid for a person sitting alone waiting.
     *
     * So the room is let go of and the seat is not. Who is in the call is
     * Polaris' own fact - the roster, the presence, the badge on the channel -
     * and none of it comes from the media server, so everybody else goes on
     * seeing this person in the call exactly as before. What stops is the
     * publishing.
     *
     * The microphone stays open. Reopening a device is the slow part - a fifth
     * of a second at best, two seconds at worst, and on some systems a
     * recording indicator that blinks off and on - so what is released is the
     * publication, never the capture. Mute, camera and the noise filter are
     * exactly where they were when somebody arrives.
     */
    const [resting, setResting] = useState(false);
    /** The clock on going to rest, so a room that empties for ten seconds and
     *  fills again costs nothing at all. */
    const resign = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** Taking the room again, reachable from outside the effect that builds it -
     *  which is where the decision to rest is made. */
    const rejoin = useRef<(() => void) | null>(null);
    /** Readable from inside the connect closure, which was built before any of
     *  this was decided. */
    const restingRef = useRef(false);

    /**
     * Whether sound is actually flowing, and what to say when it is not.
     *
     * Sampled rather than derived, because every fact worth having here is a
     * counter that has to be looked at twice - see `call-diagnosis`.
     */
    const [audio, setAudio] = useState<CallAudioReport>(UNKNOWN_AUDIO);

    /**
     * How much picture this browser sends, and how much it is sending now.
     *
     * Two halves that have to be kept apart. The *setting* is what somebody
     * chose and is read from storage by `useCallQuality` after mount, which is
     * the only way a value that does not exist on the server can be rendered
     * without a mismatch. The *rung* is what is actually going out, which under
     * `auto` is the connection's business rather than anybody's choice.
     *
     * Everything that opens a device reads the setting straight out of storage
     * instead of off this state - see `levelNow`. A call that starts in the same
     * commit as the hook that loads the setting would otherwise open its camera
     * at the default before the stored answer arrived, and nothing after that
     * reopens it.
     */
    const chosen = quality.useCallQuality();
    const autoCamera = useRef<quality.AutoState>(quality.startAuto(quality.CAMERA_LADDER));
    const autoScreen = useRef<quality.AutoState>(quality.startAuto(quality.SCREEN_LADDER));
    const [cameraLevel, setCameraLevel] = useState<quality.CallLevel>(
        quality.CAMERA_LADDER.ceiling
    );
    const [screenLevel, setScreenLevel] = useState<quality.CallLevel>(
        quality.SCREEN_LADDER.ceiling
    );
    /** Whether the bar should describe the moving ladder - see `screenMotion`. */
    const [screenMotionShown, setScreenMotionShown] = useState(false);

    /** The connection to the media server, for as long as this browser is in the
     *  call. One of them, whatever the size of the room. */
    const room = useRef<Room | null>(null);
    // The three devices this browser can put on the wire, held separately: what
    // is published is one of them, and the others have to stay openable without
    // a second permission prompt.
    const mic = useRef<MediaStreamTrack | null>(null);
    const camera = useRef<MediaStreamTrack | null>(null);
    const screen = useRef<MediaStreamTrack | null>(null);
    /** Whether the screen being shared has been seen moving faster than its
     *  encoder kept up with - a game, a film - and is tuned for motion since
     *  (`quality.screenStarved`). Reset with every new pick. */
    const screenMoving = useRef(false);
    /** Whether the share's largest copy is being starved by the sharer's own
     *  line right now (`quality.screenLineStarved`), read by the auto walk. */
    const screenStalled = useRef(false);
    /** Whether auto walks the share on the moving ladder: seen moving, and on
     *  auto - a rung somebody picked stays as picked. */
    const screenMotion = useCallback(
        (): boolean => screenMoving.current && quality.screenQuality() === "auto",
        []
    );
    /** The sound of the shared screen, when the browser offered some - a tab's
     *  audio, or the whole system's. */
    const screenAudio = useRef<MediaStreamTrack | null>(null);
    // The microphone with a model between it and the call, when one is running.
    const filtered = useRef<FilteredMic | null>(null);
    const filterRound = useRef(0);
    /** What to do when the running filter stops making sound - see `onStall`.
     *  A ref because the filter is built before the publishing it needs exists. */
    const recoverMic = useRef<(() => void) | null>(null);
    /** When the filter last stalled, to tell a one-off from a filter this
     *  machine cannot keep running. */
    const lastStall = useRef(0);
    // The camera with a background drawn behind it, on the same terms.
    const masked = useRef<MaskedCamera | null>(null);
    /**
     * Which attempt to build one is the current one.
     *
     * The microphone graph is built in milliseconds; this one downloads six
     * megabytes of model the first time, and a menu is a thing people press
     * twice. Without a round number the slower of two overlapping attempts
     * wins, and the one that lost is left running a segmenter nobody can
     * reach to stop.
     */
    const maskRound = useRef(0);
    /**
     * The setting this hook has already acted on.
     *
     * The background can be changed from somewhere that is not this call - the
     * Voice & Video screen, or another tab - and the call has to follow it
     * rather than keep the one it joined with. Null until the first build, so
     * joining does not build the same background twice.
     */
    const maskApplied = useRef<string | null>(null);
    const licensed = useRef<{ moduleUrl: string; token: string } | null>(null);
    const me = useRef<string | null>(null);
    /**
     * Whether this browser was pushed off the call by another device of the same
     * account, rather than leaving.
     *
     * The two look identical on the way out and must not be treated alike. An
     * account has one seat, so both devices are the same participant row: a
     * browser that tears down and releases the seat releases the seat the OTHER
     * device is sitting in. Picking a call up on a phone therefore killed it on
     * the phone a moment later - the row went to `leftAt`, the heartbeat could
     * never revive it, the phone was gone from everybody's roster while still
     * holding a microphone, and getting back in took a reload.
     *
     * So this says which of the two happened. Displaced, the seat is not this
     * browser's to give up; it hangs up and says nothing to the server.
     */
    const displaced = useRef(false);
    /** The call this tab is carrying right now: set when the seat is taken,
     *  cleared the moment the call is let go of. What lets a seat that was swept
     *  under a live tab be taken back without ever putting back somebody who
     *  hung up - which call it is included, so an answer about the last one is
     *  never read as being about this one. */
    const carrying = useRef<CarriedCall | null>(null);
    const standingIn = useCallback((call: CarriedCall): SeatStanding => {
        if (carrying.current?.meetingId !== call.meetingId)
            return call.displaced ? "displaced" : "left";
        if (displaced.current) return "displaced";
        return removed.current ? "left" : "carrying";
    }, []);
    /** Whether this pair of ears is switched off, held beside the state it
     *  mirrors so a connection made after the press still says so. */
    const deafenedRef = useRef(false);
    /**
     * What a moderator has put on this seat, and what it took away.
     *
     * The media server is what enforces it; this is the half that keeps the
     * buttons honest - a mute button offering to unmute a seat the server will
     * not take a microphone from is a button that lies. Read off the roster,
     * which is where the seat's row reaches this browser.
     */
    const [moderation, setModeration] = useState<SeatRestriction>(UNRESTRICTED);
    const forced = useRef<SeatRestriction>(UNRESTRICTED);
    /** The other seats a moderator has deafened, by the identity the media server
     *  knows them by - the ones this browser must not send its sound to. */
    const deafenedSeats = useRef<ReadonlySet<string>>(new Set());
    /**
     * Tell the media server who may receive this browser's tracks: everybody
     * everything, except a deafened seat, which gets the pictures and no sound.
     * Held in a ref so the room's own event handlers, registered once, call the
     * current one.
     */
    const guardEars = useRef<() => void>(() => undefined);
    guardEars.current = () => {
        const joined = room.current;
        if (!joined) return;
        const rules = subscriptionRules({
            others: [...joined.remoteParticipants.keys()],
            deafened: deafenedSeats.current,
            tracks: [...joined.localParticipant.trackPublications.values()].map((publication) => ({
                sid: publication.trackSid,
                kind: publication.kind
            }))
        });
        joined.localParticipant.setTrackSubscriptionPermissions(
            rules.allParticipantsAllowed,
            rules.participantTrackPermissions
        );
    };
    /** Whether the microphone was on, and the ears off, before a moderator took
     *  them, so lifting it gives back what the person had rather than a default. */
    const micBeforeForce = useRef(true);
    const deafenedBeforeForce = useRef(false);
    /** Whether a moderator showed this seat out, so the connection closing is
     *  not reported as the call server going away. */
    const removed = useRef(false);
    const toast = useToast();
    const toastRef = useRef(toast);
    toastRef.current = toast;
    /** The same, for the two facts a reconnection has to say again: the seat
     *  this device is listening through, and whether it is recording. */
    const groupRef = useRef<string | null>(null);
    const recordingRef = useRef(false);
    /** The same for a shared screen, readable from the timer that decides
     *  whether the room may be let go of. */
    const sharingRef = useRef(false);
    /** The republish of a shared screen waiting to happen, and how many tries
     *  this one has spent - see `call-share-heal`. */
    const shareRepair = useRef<{
        timer: ReturnType<typeof setTimeout> | null;
        attempt: number;
        /** The screen's publication sid when the connection began to drop,
         *  until the reconnection that follows has been judged. */
        dropped?: string | null;
        /** The sid to compare against in the repair waiting to run, when it
         *  follows a reconnection rather than a failed publish. */
        since?: string | null;
    }>({
        timer: null,
        attempt: 0
    });
    /** The repair, as the room's reconnection handler reaches it. Assigned on
     *  every render. */
    const healShareRef = useRef<() => void>(() => undefined);
    const roleRef = useRef<AudioRole | null>(null);
    /** Whether the microphone was on before this device went quiet for a room,
     *  so leaving the group gives back what it took rather than a default. */
    const micBeforeGroup = useRef(true);
    /** Whether it is currently quiet because of a group, which is what tells the
     *  restore apart from an ordinary render. */
    const quieted = useRef(false);
    /** The admitted roster, sorted, as the tone slots are handed out from it.
     *  A ref because the scan is started from callbacks that must not be rebuilt
     *  every time somebody joins. */
    const seats = useRef<readonly string[]>([]);

    /** The scan currently running, so a roster change can stop it and start one
     *  against the roster it actually belongs to. */
    const scan = useRef<AbortController | null>(null);

    /**
     * When each person in the call was last heard, in the two senses.
     *
     * A counter is only evidence read twice, and neither of these may be read as
     * "right now": audio is sent discontinuously, so a person who has stopped
     * talking stops adding bytes and stops adding energy without anything being
     * wrong. What is kept is therefore the moment each counter last moved, and
     * the question asked of it is how long ago that was.
     */
    const flow = useRef(
        new Map<string, { bytes: number; energy: number; bytesAt: number; heard: boolean }>()
    );

    /** When the room last changed under this browser. Nothing is judged for a
     *  moment afterwards - see `settlingFor`. */
    const settledAt = useRef(0);
    /** What the link was at the last look, so coming back from a reconnection
     *  can be told from having been connected all along. */
    const wasLinked = useRef<CallLink>("connecting");
    /** Whether a single audio packet has arrived from anybody on this call. It
     *  is what tells "the sound stopped" from "the sound never had a way in" -
     *  see `everHeard` in `call-diagnosis`. */
    const everHeard = useRef(false);
    /** How many times this call has put the microphone back up. Reset per call:
     *  it is a budget for one room, not for the session. */
    const micRepairs = useRef(0);
    /** The repair, as the sampler reaches it. Assigned on every render. */
    const repair = useRef<() => Promise<void>>(async () => undefined);

    /** What the sampler needs about the room and cannot read off the connection:
     *  who is admitted, what they have said about themselves, and what this
     *  browser has decided about its own ears. Held in a ref so the sampler is
     *  started once per call rather than on every roster change. */
    const watching = useRef<{
        others: { id: string; name: string; volumeKey: string }[];
        states: ReadonlyMap<string, PeerState>;
    }>({ others: [], states: new Map() });

    /**
     * The rung in force right now, for one of the two ladders.
     *
     * Read from storage rather than from state on purpose: this is called by the
     * code that opens a device, and that code runs in the same commit as the
     * effect which loads the setting. State would still hold the default.
     */
    const levelNow = useCallback((which: "camera" | "screen"): quality.CallLevel => {
        return which === "camera"
            ? quality.levelOf(quality.cameraQuality(), autoCamera.current.level)
            : quality.levelOf(quality.screenQuality(), autoScreen.current.level);
    }, []);

    /** Whether auto has had to bring the shared screen below the top of its
     *  ladder - which is when it is held sharp rather than smooth, see
     *  `screenTuning`. A rung somebody picked is never degraded. */
    const screenDegraded = useCallback((level: quality.CallLevel): boolean => {
        return (
            quality.screenQuality() === "auto" &&
            !streamShape() &&
            level !== quality.SCREEN_LADDER.ceiling
        );
    }, []);

    /** Put what is actually going out on screen. Only the controls read this;
     *  nothing about the call depends on it. */
    const settleLevels = useCallback(() => {
        setCameraLevel(levelNow("camera"));
        setScreenLevel(levelNow("screen"));
        setScreenMotionShown(screenMotion());
    }, [levelNow, screenMotion]);

    /**
     * Say something about this browser to everybody in the room.
     *
     * Attributes are the one small bag of strings the call server keeps per
     * person and hands to every subscriber, including somebody who joins
     * afterwards - which is what makes them the place for a fact that is
     * invisible in the media itself. An empty value is how one is taken back.
     */
    /** The game this browser claims to be playing, said again on every announce. */
    const activityRef = useRef("");
    /** Who hears game messages: the call's game panel, while it is open. */
    const heardActivity = useRef<((from: string, raw: unknown) => void) | null>(null);
    /** Who this browser lets draw on its screen, said again on every announce. */
    const annotatorsRef = useRef("");
    /** Who hears drawing messages: the call's drawing layer, while it is mounted. */
    const heardAnnotate = useRef<((from: string, raw: unknown) => void) | null>(null);
    /** Whether this browser's shared screen can be controlled from the call ("1"), said again on every announce. */
    const controlOfferRef = useRef("");
    /** Who hears control asks and answers: the call's control layer, while it is mounted. */
    const heardControl = useRef<((from: string, raw: unknown) => void) | null>(null);

    /** The seats whose screens this browser has on its stage, as said to the
     *  room, so a sharer can hear somebody start or stop watching. */
    const watchingRef = useRef("");
    /** Everybody's `watching`, at the last look, for this browser's viewers. */
    const viewersSeen = useRef<Map<string, readonly string[]>>(new Map());

    const say = useCallback((attributes: Record<string, string>) => {
        void room.current?.localParticipant.setAttributes(attributes).catch(() => undefined);
    }, []);

    /**
     * Say everything this browser is, in one breath.
     *
     * Each of these was announced where it was changed, which is right, and each
     * was announced separately on the way in, which was not. Arriving said only
     * whether the microphone was on; the rest was sent only where it happened to
     * be true, so a browser that walked in deafened said so and one that walked
     * in recording said so, and nothing at all said "and everything else about me
     * is the ordinary way round".
     *
     * That is fine when nobody is listening yet and wrong the moment somebody is,
     * because a state nobody has been told is a state every other browser is left
     * to infer - and what it infers from is the publication, which was settled
     * before any of this was true. Answering a call and being drawn muted while
     * talking is that: the person is heard, the icon says otherwise, and the only
     * way out was to press mute twice so that something was finally said.
     *
     * So it is said in full, from the values that are actually true at the
     * moment of saying, whenever this browser arrives and whenever anybody else
     * does. An empty value is how an attribute is taken back, which is what makes
     * this able to say a thing is *not* so - the half that was missing.
     */
    const announce = useCallback(() => {
        const participant = room.current?.localParticipant;
        if (!participant) return;
        void participant
            .setAttributes({
                // No microphone at all is quiet, and has to read as quiet. It is
                // the state a browser that could not open one is in, and drawing
                // it as live is the same lie in the other direction.
                [MUTED]: mic.current?.enabled ? "0" : "1",
                [MUTE_CAUSE]: mic.current?.enabled ? "" : muteCauseRef.current,
                [DEAFENED]: deafenedRef.current ? "1" : "",
                [RECORDING]: recordingRef.current ? "1" : "",
                [AUDIO_GROUP]: groupRef.current ?? "",
                [HAND]: handUpAt.current ? "1" : "",
                [HAND_AT]: handUpAt.current ? String(handUpAt.current) : "",
                [ACTIVITY_ATTRIBUTE]: activityRef.current,
                [ANNOTATORS]: annotatorsRef.current,
                [CONTROL_OFFER]: controlOfferRef.current,
                [sharePause.SHARE_PAUSED]: sharePausedRef.current ? "1" : "",
                [cues.WATCHING]: watchingRef.current
            })
            .catch(() => undefined);
    }, []);

    /**
     * What this browser is putting out, in the two shapes the room draws.
     *
     * Two, not one, and that split is a bug fix. A screen used to be folded into
     * the same stream as the camera and shown in place of it - so the one person
     * who could not see the screen being shared was the person sharing it: it
     * arrived in their own head-sized tile down in the grid while everybody else
     * had it across the top. It is its own publication on the wire; it is its own
     * picture here too.
     *
     * The screen stream keeps its object while the track behind it is unchanged.
     * Pointing a video element at a different object restarts it, and this is
     * called on every track event in the call.
     */
    const publishLocalPreview = useCallback(() => {
        // The camera as it is being sent, background and all. Anything else is a
        // self-view that disagrees with every other tile in the room, and the
        // one person who cannot check what their background looks like is the
        // person who chose it.
        const tracks = [mic.current, masked.current?.track ?? camera.current].filter(
            (track): track is MediaStreamTrack => track !== null
        );
        setLocalStream(tracks.length > 0 ? new MediaStream(tracks) : null);
        setLocalScreen((current) => {
            const track = screen.current;
            if (!track) return null;
            if (current?.getTrackById(track.id)) return current;
            return new MediaStream([track]);
        });
    }, []);

    /** What this browser has to offer, named. */
    const listDevices = useCallback(async () => {
        const found = await callDevices();
        setMicrophones(found.microphones);
        setCameras(found.cameras);
    }, []);

    // Reads of the roster overlap - joining alone starts one before the seat is
    // taken and another once it is - and they only land forwards. An older one
    // answered last put back a room with nobody else in it, and the people
    // already in the call stayed off screen until something read it again.
    const rosterReads = useRef(rosterSync.readGate());
    // The roster last applied, so the call server's participants can be checked
    // against it from the room's own events.
    const rosterSeen = useRef<MeetingView["participants"]>([]);
    const refresh = useCallback(() => {
        if (!meetingId) return;
        const ticket = rosterReads.current.next();
        void callRequests
            .readCall(meetingId)
            .then((result) => {
                if (!rosterReads.current.accept(ticket)) return;
                // No seat. This browser is not in that call - it ended, the seat was
                // swept, or another device took it over - and the honest thing is to
                // let go rather than draw a sentence under a bar for a room nobody
                // is in.
                if (result.gone) {
                    // The seat is asked for again before the call is let go of.
                    // A dashboard that was away for a while (an update, a held-up
                    // process) may have swept a seat whose tab was never gone,
                    // and ending the call on that is the drop nobody can explain.
                    // The server refuses it for a call that ended or a seat a
                    // moderator closed, and only that refusal ends the call: no
                    // answer is left to the next beat, which asks again.
                    const call = carrying.current;
                    if (call?.meetingId !== meetingId || standingIn(call) !== "carrying") {
                        setEnded(true);
                        return;
                    }
                    void takeSeatBack(meetingId, voiceRef.current, () => standingIn(call)).then(
                        (answer) => {
                            if (carrying.current !== call) return;
                            if (answer === "held") refresh();
                            if (answer === "refused") setEnded(true);
                        }
                    );
                    return;
                }
                if (result.error) {
                    setError(result.error);
                    return;
                }
                setMeeting(result.meeting ?? null);
                rosterSeen.current = result.meeting?.participants ?? [];
                if (result.participantId) {
                    me.current = result.participantId;
                    setParticipantId(result.participantId);
                }
                if (result.meeting?.ended) setEnded(true);
            })
            // Not answered this time: what is on screen stays, and the next
            // roster change asks again.
            .catch(() => undefined);
    }, [meetingId, standingIn]);

    /**
     * Rebuild who is sending what, from the tracks currently subscribed to.
     *
     * Read off the room rather than accumulated as events arrive, because the
     * room is the thing that is actually true: a participant who republishes,
     * reconnects or is resubscribed to would otherwise leave a dead track behind
     * in a map nobody rebuilt.
     *
     * Which tile a track belongs in is the publication's `source`, decided by
     * the publisher when it published and carried by the server, so there is no
     * book of which slot carries what and nothing to keep in step.
     *
     * Everybody's is worked out, and only the ones that actually changed get a
     * new `MediaStream` - see `settle`. A stream object is what a tile is pointed
     * at, so handing back new ones for the whole room whenever one person turns a
     * camera on would restart every video element on the screen.
     */
    const resort = useCallback(() => {
        const current = room.current;
        if (!current) return;

        const faces = new Map<string, MediaStreamTrack[]>();
        const shared = new Map<string, MediaStreamTrack[]>();
        for (const participant of current.remoteParticipants.values()) {
            const own: PublishedTrack<MediaStreamTrack>[] = [];
            const display: MediaStreamTrack[] = [];
            for (const publication of participant.trackPublications.values()) {
                const track = publication.track?.mediaStreamTrack;
                if (!track || track.readyState !== "live") continue;
                const onScreen =
                    publication.source === SCREEN || publication.source === SCREEN_AUDIO;
                if (onScreen) display.push(track);
                else own.push({ source: publication.source, kind: track.kind, track });
            }
            // Heard once, however many microphones they have up - see
            // `call-tracks`.
            const camera = oneVoice(own, MICROPHONE);
            // Only where there is something live in it, exactly as a shared
            // screen is. A participant who has published nothing yet used to be
            // given an empty `MediaStream` all the same, and an empty stream is
            // not the same thing as no stream: it is a source an audio element
            // will accept and then refuse to play, which is recorded as this
            // browser having been blocked from starting audio. That is where
            // "Press to hear the call" came from in a call with nothing to hear
            // - and pressing it asked the same element to play the same nothing,
            // which is why it did nothing.
            if (camera.length > 0) faces.set(participant.identity, camera);
            // A screen tile with nothing live in it is not a screen: left out, so
            // the big tile closes when somebody stops sharing rather than
            // freezing on the last frame they sent.
            // Its sound alone is not a screen either - the picture is what
            // makes one, and the sound rides along with it.
            if (display.some((track) => track.kind === "video")) {
                shared.set(participant.identity, display);
            }
        }
        setRemote((held) => settle(held, faces));
        setScreens((held) => settle(held, shared));
        // A room's TV watches; it is not somebody in the call.
        setConnected(
            [...current.remoteParticipants.keys()].filter((identity) => !isTvIdentity(identity))
                .length
        );
    }, []);

    /** What everybody's controls are set to: what they say about themselves,
     *  and what the publication says for anybody who says nothing. */
    const resortStates = useCallback(() => {
        const current = room.current;
        if (!current) return;
        const next = new Map<string, PeerState>();
        for (const participant of current.remoteParticipants.values()) {
            // Whether there is a microphone on the connection at all, which the
            // client's own flag cannot be asked: it answers false both for
            // somebody who muted themselves and for somebody whose media never
            // arrived, and those are different things to say about a person.
            const microphone = participant.getTrackPublication(MICROPHONE);
            const state = peerState({
                attributes: participant.attributes,
                isMicrophoneEnabled: participant.isMicrophoneEnabled,
                hasMicrophone: microphone !== undefined
            });
            next.set(participant.identity, state);
            // Somebody who is deafened is not heard, whatever their own browser
            // is doing with its microphone. Their voice is not even fetched: a
            // browser that has not caught up - an old tab across an update, one
            // that unmuted without undeafening - is exactly the one that would
            // otherwise go on being heard by everybody else.
            // Against what was asked for, not what has arrived: a subscription
            // still on its way would otherwise be asked for again on every
            // change in the room.
            if (microphone && microphone.isDesired === state.deafened) {
                microphone.setSubscribed(!state.deafened);
            }
        }
        setStates(next);
    }, []);

    /** What the call sends as this browser's voice: the filtered track when a
     *  model is running, and the microphone itself otherwise. */
    const outgoingMic = useCallback(
        (): MediaStreamTrack | null => filtered.current?.track ?? mic.current,
        []
    );

    /** What the call sends as this browser's picture: the composited canvas when
     *  a background is running, and the camera itself otherwise. */
    const outgoingCamera = useCallback(
        (): MediaStreamTrack | null => masked.current?.track ?? camera.current,
        []
    );

    /**
     * Put a track on the connection in place of whatever was in that slot, or
     * take it off.
     *
     * One publication per source, and a swap is a swap rather than a teardown:
     * a different microphone or a rebuilt filter is `replaceTrack` on the
     * publication that is already up, which changes nothing about the session
     * and is not noticed by anybody receiving it. Publishing again instead would
     * make every subscriber resubscribe, which is a second of silence for the
     * whole room every time somebody opens the device menu.
     *
     * Nothing here stops a device. The tracks are this hook's, stopped once at
     * the end - stopping one on unpublish would cost a permission prompt to turn
     * a camera back on.
     *
     * `again` is for the one case a swap cannot cover: the allowance handed to
     * the encoder is fixed when a track is published and `replaceTrack` does not
     * revisit it, so moving the quality bar to a rung with a different ceiling
     * has to take the publication down and put it back up. It costs everybody a
     * moment of black rectangle, which is why it is reserved for somebody
     * deliberately moving the bar and never used by the automatic walk.
     */
    const publishOnce = useCallback(
        async (
            source: Track.Source,
            track: MediaStreamTrack | null,
            options?: { again?: boolean }
        ): Promise<boolean> => {
            const current = room.current;
            if (!current || current.state !== CONNECTED) return false;
            const local = current.localParticipant;
            const existing = local.getTrackPublication(source);

            if (!track) {
                if (existing?.track) {
                    await local.unpublishTrack(existing.track, false).catch(() => undefined);
                }
                // Nothing to send is not a failure to send it.
                return true;
            }
            if (existing?.track && !options?.again) {
                // `true` is "this track is the caller's": the old one is left
                // alone rather than stopped, which is what makes a microphone
                // swap reversible.
                await existing.track.replaceTrack(track, true).catch(() => undefined);
                return true;
            }
            if (existing?.track) {
                await local.unpublishTrack(existing.track, false).catch(() => undefined);
            }
            // A share brought down to what a poor path carries: one small copy,
            // in VP8, which every machine can encode (BUG-0493).
            const reduced = source === SCREEN && shareReduced.current;
            if (reduced) {
                const fit = quality.screenFit(
                    track.getSettings(),
                    shareStart.SHARE_REDUCED.maxPixels
                );
                if (fit.width) {
                    await track
                        .applyConstraints({ ...track.getConstraints(), ...fit })
                        .catch(() => undefined);
                }
            }
            const screening = source === SCREEN;
            const level = levelNow(screening ? "screen" : "camera");
            if (source === SCREEN_AUDIO) {
                try {
                    // A film or a game rather than a voice: no gaps cut into
                    // the quiet parts, and the bits music needs.
                    await local.publishTrack(track, {
                        source,
                        dtx: false,
                        audioPreset: { maxBitrate: 96_000 }
                    });
                    return true;
                } catch (caught) {
                    console.error("call: the screen's sound could not be published", caught);
                    return false;
                }
            }
            // The smaller copies of a shared screen, cut from the size it is
            // actually being sent at - see `screenLayers`.
            const lk = screening && !reduced ? await livekit() : null;
            const screenShareSimulcastLayers = lk
                ? quality
                      .screenLayers(track.getSettings())
                      .map(
                          (one) =>
                              new lk.VideoPreset(
                                  one.width,
                                  one.height,
                                  one.maxBitrate,
                                  one.maxFramerate
                              )
                      )
                : undefined;
            try {
                const sent = local.publishTrack(track, {
                    source,
                    // What the encoder is allowed to spend, sized to the picture
                    // it is being given. Left out, the client sizes it from the
                    // track's own dimensions, which is right for a camera and
                    // half the story for a screen - and either way says nothing
                    // about the rung somebody chose.
                    ...(source === CAMERA
                        ? {
                              videoEncoding: quality.encodingFor(quality.CAMERA_LADDER, level)
                          }
                        : {}),
                    ...(screening
                        ? {
                              screenShareEncoding: reduced
                                  ? { ...shareStart.SHARE_REDUCED.encoding }
                                  : quality.screenEncoding(level, screenMotion()),
                              ...(screenShareSimulcastLayers?.length
                                  ? { screenShareSimulcastLayers }
                                  : {}),
                              // A shared screen goes out with plain simulcast,
                              // not the room's VP9 layers. Published again as
                              // VP9 after a reconnection, the server refused one
                              // of its layers ("duplicate layer") and viewers
                              // whose dependency descriptor did not match were
                              // sent nothing. The camera keeps VP9.
                              //
                              // H.264 rather than VP8, because it is the codec
                              // the graphics card encodes and decodes: in
                              // Chromium on Windows the same 1080p share went
                              // from three libvpx encoders in software to the
                              // GPU's own H.264 encoder (BUG-0161), and a viewer
                              // decodes it in hardware too. Where there is no
                              // such encoder the browser uses OpenH264, which
                              // costs about what VP8 did. A viewer that cannot
                              // decode H.264 is sent the client's VP8 backup.
                              // That backup is not sent on an encrypted call,
                              // so an encrypted share stays VP8, which every
                              // browser decodes.
                              videoCodec: current.isE2EEEnabled || reduced
                                  ? ("vp8" as const)
                                  : ("h264" as const)
                          }
                        : {}),
                    // A document survives a dropped frame far better than it
                    // survives being blurred; a video is the other way round.
                    // Which of the two this is was decided by the framerate on
                    // the rung - see `screenIsMotion`.
                    //
                    // A camera says so too now, rather than being left to the
                    // client's default. That default is `maintain-framerate`,
                    // which under any pressure at all spends the resolution
                    // first and keeps thirty frames a second of a soft face -
                    // while a shared screen, whose default is the opposite,
                    // stayed sharp beside it. `balanced` is the honest middle
                    // for a call: it gives ground on both rather than emptying
                    // one of them, so a face stays legible without the freezing
                    // that keeping every pixel on a thin uplink causes.
                    degradationPreference: screening
                        ? quality.screenTuning(level, screenDegraded(level), screenMoving.current)
                              .preference
                        : "balanced"
                });
                await (screening ? shareStart.withinStep("publish", sent) : sent);
                return true;
            } catch (caught) {
                // Swallowed until now, and that was the whole of a reported
                // outage: a microphone that would not go up left a call
                // connected, both names on screen, sound in one direction only,
                // and nothing anywhere saying so - least of all to the person it
                // happened to, since what is missing is their own voice.
                //
                // Nothing is shown from here. A camera that will not publish is
                // worth far less noise than a voice is, so the caller decides;
                // what this does is stop pretending it worked.
                console.error("call: a track could not be published", caught);
                return false;
            }
        },
        [levelNow, screenDegraded, screenMotion]
    );

    /** One publish per source at a time - see `call-tracks`. */
    const sendQueue = useMemo(() => serialized(), []);

    /**
     * `publishOnce`, in turn with every other publish of the same source, and
     * followed by taking down anything else of that source still on the
     * connection. The turn is what stops two callers both finding no microphone
     * up and both putting one up; the sweep is what clears one that got up
     * anyway - a publish that timed out here and still arrived at the server, then
     * retried by `repairMic` with the other track.
     */
    const publish = useCallback(
        (source: Track.Source, track: MediaStreamTrack | null, options?: { again?: boolean }) =>
            sendQueue(String(source), async () => {
                const done = await publishOnce(source, track, options);
                const local = room.current?.localParticipant;
                if (!done || !local) return done;
                const all = [...local.trackPublications.values()];
                // The one carrying this track - or, should a swap have been
                // refused and left the old track up, whichever is up: a sweep
                // must never take a voice down because it could not tell which
                // publication was the voice.
                const keep = track
                    ? (all.find(
                          (one) => one.source === source && one.track?.mediaStreamTrack === track
                      ) ?? local.getTrackPublication(source))
                    : undefined;
                for (const extra of extraPublications(all, source, keep)) {
                    if (extra.track)
                        await local.unpublishTrack(extra.track, false).catch(() => undefined);
                }
                return done;
            }),
        [publishOnce, sendQueue]
    );

    /**
     * Turn this browser's voice on or off.
     *
     * Both tracks, because there are two: the device track going quiet is what
     * stops the filter having anything to work on, and the published track going
     * quiet is what stops the packets. The publication is muted as well as the
     * track - which is what tells everybody else, without a message of our own.
     */
    const setVoiceEnabled = useCallback(
        (on: boolean, cause?: MuteCause) => {
            if (mic.current) mic.current.enabled = on;
            if (filtered.current) filtered.current.track.enabled = on;
            // What turned it off travels with the mute, so "it muted me on its
            // own" can be answered by hovering the icon. Given only by the
            // callers that decide; re-applying a state leaves the cause alone.
            if (cause !== undefined || on) {
                const next = on ? "" : sayMuteCause(cause ?? null);
                if (next !== muteCauseRef.current) {
                    muteCauseRef.current = next;
                    if (cause && cause !== "gate") console.info("call: microphone off -", cause);
                }
            }
            // Said out loud as well as done, so it reaches whoever joins next. The
            // publication's own flag only travels to the browsers that were in the
            // room when it changed.
            say({ [MUTED]: on ? "0" : "1", [MUTE_CAUSE]: muteCauseRef.current });
            const publication = room.current?.localParticipant.getTrackPublication(MICROPHONE);
            if (!publication?.track) return;
            if (on) void publication.track.unmute().catch(() => undefined);
            else void publication.track.mute().catch(() => undefined);
        },
        [say]
    );

    /**
     * Make the room's idea of this microphone match the person's, and say so.
     *
     * Called after every publication of it, which is more often than it sounds: a
     * different microphone was picked, the cleanup was changed, a publication
     * that failed was repaired. Each of those hands the room a track it has never
     * seen, and a new publication is live by definition - so somebody who muted
     * themselves and then changed device was published unmuted, with nothing
     * anywhere saying otherwise.
     *
     * Both halves, because they travel differently: the publication's own flag
     * reaches whoever is in the room now, and the attribute reaches whoever
     * arrives later.
     */
    const settleMic = useCallback(() => {
        setVoiceEnabled(mic.current?.enabled === true);
        announce();
    }, [announce, setVoiceEnabled]);

    /**
     * Push to talk, or voice activity, when this browser has asked for one.
     *
     * It only ever opens and closes the track - the same thing the mute button
     * does, so everybody else is told either way - and it is only consulted
     * while the microphone is on. Mute is a person saying they do not want to be
     * heard, and a threshold that reopened them on the next word would be the
     * product overruling them.
     *
     * Voice activity listens to the cleaned-up track when the reader asked for
     * it, which is the whole of the difference: a threshold on the raw input is
     * opened by a keyboard and a fan, and the same threshold after the noise
     * model is opened by a voice.
     */
    useVoiceGate({
        micOn,
        track: voiceSettings().advancedActivity ? (filteredTrack ?? micTrack) : micTrack,
        setSending: useCallback((on: boolean) => setVoiceEnabled(on, "gate"), [setVoiceEnabled])
    });

    /**
     * Put the chosen filter between the microphone and the call, or take away
     * the one that was there.
     */
    const startFilter = useCallback(async (): Promise<boolean> => {
        const round = (filterRound.current += 1);
        await filtered.current?.stop();
        filtered.current = null;
        setMicFilter(null);
        setFilteredTrack(null);

        const track = mic.current;
        if (!track) return round === filterRound.current;

        // The browser's own processors first, whatever comes after them.
        await applyMicCleanup(track);

        const built = await filterMic(track, micCleanup(), licensed.current);
        if (round !== filterRound.current) {
            await built?.stop();
            return false;
        }
        if (!built) return true;
        // The microphone may have been muted while the model was loading.
        built.track.enabled = track.enabled;
        filtered.current = built;
        built.onStall(() => {
            if (filtered.current === built) recoverMic.current?.();
        });
        setMicFilter(built.using);
        // The gate listens to whichever of the two the reader asked for. Told
        // here because this is where the second one starts existing.
        setFilteredTrack(built.track);
        return true;
    }, []);

    /**
     * Put the chosen background behind the camera, or take away the one that
     * was there.
     *
     * The camera is never reopened. What changes is which track is published -
     * the device, or the canvas the device is being composited onto - and a swap
     * of that kind is `replaceTrack` on a publication that is already up, which
     * nobody in the room notices.
     *
     * It is deliberately quiet about a background that will not start. A
     * microphone that fails is a person nobody can hear; a background that fails
     * is a picture with a room in it, and the reason is put on the line under
     * the setting rather than in front of the call.
     */
    const startBackground = useCallback(async () => {
        const round = (maskRound.current += 1);
        const track = camera.current;
        // A camera that is off is not something to composite: it delivers black
        // frames, the model would be asked to find a person in them, and the
        // canvas would go up carrying that. It is built when the camera is
        // turned on instead - see `toggleCamera`.
        const usable = track?.readyState === "live" && track.enabled;
        const wanted = usable ? cameraBackground() : "off";
        // The light, color and framing go through the same canvas, so they are
        // built - and swapped - on exactly the same terms as the background.
        const look = cameraLook();
        const nothing = !usable || (wanted === "off" && lookIsPlain(look));
        // What was asked for, which is not always what is buildable: a camera
        // that is off gets nothing built, and the answer to "has this already
        // been acted on" is still yes.
        maskApplied.current = effectsKey(cameraBackground(), look);

        /**
         * The one that is running stays running until the next one is ready.
         *
         * Tearing it down first is the obvious order and the wrong one twice
         * over: the publication would hold a stopped track for as long as the
         * new model takes to start, which the room sees as frozen video, and a
         * background that then failed to build would have taken the working one
         * with it - leaving the room on screen, which is the one outcome this
         * whole feature exists to prevent.
         */
        const previous = masked.current;
        // The same yield the devices screen makes, for the same second of main
        // thread: the menu's "Starting" line, and the call's own controls, get
        // drawn before it is taken.
        if (!nothing) await afterPaint();
        const built = nothing || !track ? null : await maskCamera(track, wanted, undefined, look);

        // Somebody moved on while the model was loading. Whatever was built
        // belongs to nobody, and the round that came after this one owns what is
        // running.
        if (round !== maskRound.current) {
            await built?.stop();
            return;
        }

        if (built && !built.track) {
            // Asked for and not built. What was already running is left running:
            // somebody swapping a blur for a picture that will not load is
            // better off blurred than shown their room.
            setMaskProblem(built.problem);
            return;
        }

        masked.current = built;
        setCameraMask(built?.using ?? null);
        setMaskProblem(null);
        await previous?.stop();
    }, []);

    /**
     * Put the microphone back on the call when it is not on it.
     *
     * This is the one fault on a call that the person it happens to cannot hear,
     * because what is missing is their own voice: the room is connected, both
     * names are on screen, sound arrives, and nothing they send goes anywhere. It
     * reached us as "calls work in one direction" and as a panel reading `Your
     * microphone: Open, not being sent`, which named it exactly and could do
     * nothing about it.
     *
     * Two attempts, and the order matters. The cleaned-up track first, because
     * that is what the call should be carrying; then the bare device, because the
     * filter is the half that fails on its own - a graph built on an audio
     * context the browser declined to start hands back a track that nothing will
     * accept, and a raw microphone is worth immeasurably more than a filtered
     * silence. A few goes, then it is said out loud rather than retried for the
     * length of the call.
     */
    const repairMic = useCallback(async (): Promise<void> => {
        const current = room.current;
        const device = mic.current;
        if (!current || current.state !== CONNECTED) return;
        if (!device || device.readyState !== "live") return;
        if (current.localParticipant.getTrackPublication(MICROPHONE)?.track) return;
        // Held back by a moderator: the media server will refuse it, and three
        // refusals would end in telling the person their device is broken.
        if (forced.current.serverMuted || forced.current.serverDeafened) return;
        if (!microphoneAllowed(current.localParticipant.permissions)) return;
        if (micRepairs.current >= MIC_REPAIR_TRIES) return;
        micRepairs.current += 1;

        if (await publish(MICROPHONE, outgoingMic())) {
            settleMic();
            deviceBack("microphone");
            return;
        }
        // Only worth a second attempt when there was something between the
        // device and the call to leave out.
        if (filtered.current && (await publish(MICROPHONE, device))) {
            settleMic();
            deviceBack("microphone");
            return;
        }
        if (micRepairs.current >= MIC_REPAIR_TRIES) {
            sayDevice("microphone", words.current("callNotices.micUnpublishable"));
        }
    }, [deviceBack, outgoingMic, publish, sayDevice]);

    /**
     * Everything that was true of the last call and is not true of this one.
     *
     * A hook outlives the calls it carries - the provider holding it is above
     * every screen in Polaris - so state left behind is state the next call
     * starts with. What is deliberately not reset is the microphone and camera:
     * they are set from what opens, a moment later, and blanking them here would
     * flicker the controls on the way in.
     */
    const forget = useCallback(() => {
        setMeeting(null);
        rosterReads.current.reset();
        rosterSeen.current = [];
        setEnded(false);
        // A moderator's decision is about one seat in one call. The next call's
        // roster says whatever is true there.
        forced.current = UNRESTRICTED;
        setModeration(UNRESTRICTED);
        removed.current = false;
        // Being displaced is about one call too. Left standing, every later
        // call in this tab skipped giving its seat back on hang-up, and the
        // reader stayed in that room's roster until the sweep.
        displaced.current = false;
        deviceTrouble.current = null;
        setError("");
        setRemote(new Map());
        setScreens(new Map());
        setConnected(0);
        setStates(new Map());
        setSpeaking(new Set());
        // The screen is reset, unlike the microphone and camera, because
        // nothing opens one on the way in. Leaving stops the track without
        // going back through `publishLocalPreview`, so a call left while
        // sharing kept a picture over a track that had ended - and the next
        // call opened on a dead "Your screen" holding the big place, above a
        // button offering to stop a share nobody was making.
        setLocalScreen(null);
        setSharing(false);
        setShareStill(false);
        setShareStalled(false);
        setShareAudioState({ has: false, on: true });
        shareAudioOn.current = true;
        sharingRef.current = false;
        // Nothing about the last room is true of this one: the seats it named
        // are gone, and a browser that walked into a new call still pointing at
        // one of them would be silent at both ends for nobody.
        groupRef.current = null;
        roleRef.current = null;
        quieted.current = false;
        setAudioGroup(null);
        setAudioRole(null);
        setAudioHost(null);
        setAudioMembers([]);
        setCombineAsked(null);
        setCombineRequest(null);
        // A hand left up would be raised in the next call, at nobody.
        setHandUp(false);
        handUpAt.current = 0;
        setReactions([]);
        setNearby(new Set());
    }, []);

    /**
     * A sound, unless this device is quiet for a room.
     *
     * A companion's speakers are the one thing it must not use: whatever it
     * would have played is already coming out of the speakers next to it, a
     * moment earlier, and a room full of laptops chiming one after another for
     * the same arrival is exactly the noise combining was pressed to stop.
     */
    const sound = useCallback((name: cues.CueSound) => {
        if (roleRef.current === "companion") return;
        cues.playCue(name);
    }, []);
    // What the shared cue gate needs to know about this device - see
    // `call-cues`: deafened hears no chimes, a companion plays none.
    useEffect(() => {
        cues.setCueContext({ deafened, quiet: audioRole === "companion" });
        return () => cues.setCueContext({ deafened: false, quiet: false });
    }, [deafened, audioRole]);

    /**
     * Somebody arrived, or somebody left.
     *
     * Sounded rather than only drawn: whoever is in a call is usually looking at
     * something else, which is the whole reason to be on a call rather than in a
     * document together. And drawn as well as sounded, because a chime says
     * that somebody moved and not who.
     *
     * Two sources report it - the roster and the call server - and
     * `call-arrivals` keeps them to one announcement each. The chime is played
     * on the first change; the toast waits a moment so that several people
     * walking in together read as one line rather than a stack of them.
     */
    const presence = useRef<arrivals.Presence | null>(null);
    // Seats the call server saw leave that the roster still lists: drawn as
    // gone at once, the moment their leaving is announced, rather than when the
    // seat is swept minutes later - see `call-arrivals`.
    const [departed, setDeparted] = useState<ReadonlySet<string>>(() => new Set());
    const keepDeparted = useCallback((state: arrivals.Presence | null) => {
        const next = state?.departed ?? new Map<string, string>();
        setDeparted((current) =>
            current.size === next.size && [...next.keys()].every((id) => current.has(id))
                ? current
                : new Set(next.keys())
        );
    }, []);
    const batch = useRef<{
        joined: string[];
        left: string[];
        timer: ReturnType<typeof setTimeout>;
    } | null>(null);
    const announceChange = useCallback(
        (change: arrivals.PresenceChange) => {
            presence.current = change.state;
            keepDeparted(change.state);
            if (change.joined.length === 0 && change.left.length === 0) return;
            if (batch.current) {
                batch.current.joined.push(...change.joined);
                batch.current.left.push(...change.left);
                return;
            }
            sound(change.joined.length > 0 ? "join" : "leave");
            const held = {
                joined: [...change.joined],
                left: [...change.left],
                timer: setTimeout(() => {
                    batch.current = null;
                    const notice = arrivals.arrivalNotice(held.joined, held.left);
                    if (!notice) return;
                    toastRef.current.show({
                        key: "call-arrivals",
                        title: words.current(`callRoom.arrivals.${notice.key}`, {
                            name: notice.name,
                            others: notice.others
                        })
                    });
                }, ARRIVAL_BATCH_MS)
            };
            batch.current = held;
        },
        [sound, keepDeparted]
    );
    useEffect(
        () => () => {
            if (batch.current) clearTimeout(batch.current.timer);
            batch.current = null;
        },
        []
    );

    // A reload leaves the room: the browser hangs up and walks back in seconds
    // later, which everybody else hears as a drop. So a tab in a call never
    // takes an update by itself - the card offers it instead.
    useEffect(() => (meetingId ? holdReload() : undefined), [meetingId]);

    /** Open the devices, connect, publish, and take it all down again. */
    useEffect(() => {
        if (!meetingId) return;
        const inCall = meetingId;
        let stopped = false;
        const call: CarriedCall = { meetingId, displaced: false };
        let closeStream: (() => void) | null = null;
        // A budget for this room rather than for the session.
        micRepairs.current = 0;
        let beat: ReturnType<typeof setInterval> | null = null;
        /**
         * Whether the connection has been made, so the waiting room does not
         * make it twice.
         *
         * Somebody let in from the lobby gets no ticket until they are admitted,
         * so the attempt is repeated on each roster change until it lands. This
         * is what keeps it from being repeated afterwards as well.
         */
        let connecting = false;

        /**
         * Settled once this browser's microphone and camera are open (or could
         * not be). The seat, the ticket and the call server are reached while
         * they open rather than after: the join used to be a chain of the
         * permission prompt, the noise filter and the background model, and
         * only then the seat - seconds of a Join that showed nothing. Only the
         * first publication waits for this.
         */
        let mediaReady!: () => void;
        const media = new Promise<void>((resolve) => {
            mediaReady = resolve;
        });
        /**
         * What a failed attempt put on screen, so the attempt that succeeds can
         * take it back down.
         *
         * Only that message. A call that opens while the media server is
         * restarting fails once and joins on the next roster change, and the
         * banner it left said the call reached nobody while both people could
         * hear each other. What the devices had to say - no microphone, no
         * camera - is not this and stays where it is.
         */
        let reported = "";

        /**
         * A permission the browser has not granted, which outranks everything
         * else this call has to say.
         *
         * Somebody who never allowed the microphone joined, was told so, and
         * then watched that sentence replaced a second later by one about the
         * call server - a report about a call that was never going to carry
         * anything either way. The server's news is true and it is not the
         * answer, so while this stands nothing else writes over it.
         */
        let blocked = "";

        /** Say why the call has not started. */
        function report(message: string): void {
            reported = message;
            if (blocked) return;
            setError(message);
        }

        /** Take back what the last failed attempt said, if it is still what the
         *  screen is showing. */
        function connected(): void {
            // The devices are still refused, so the call server being reachable
            // changes nothing the reader can see. Their message stays.
            if (blocked) return;
            if (!reported) return;
            const stale = reported;
            reported = "";
            setError((current) => (current === stale ? "" : current));
        }

        rejoin.current = () => void connect();

        /** Join again after the call server dropped the room, waiting longer
         *  each time - 1, 2, 4... up to 15 seconds - until it is back. */
        let rejoinAttempt = 0;
        let rejoinTimer: ReturnType<typeof setTimeout> | null = null;
        /** The re-reads still due because the room holds somebody the roster lacks. */
        const rosterChecks = new Set<ReturnType<typeof setTimeout>>();
        /**
         * Read the roster again while the media room holds somebody it does not
         * list, since a tile is drawn from the roster alone: a read answered a
         * moment before they sat leaves them out until the next roster frame.
         * Twice more after the first, then it rests on the stream.
         */
        const reconcileRoster = (joined: Room) => {
            const missing = () =>
                rosterSync.missingFromRoster(
                    rosterSeen.current,
                    joined.remoteParticipants.keys(),
                    me.current
                ).length > 0;
            if (stopped || rosterChecks.size > 0 || !missing()) return;
            refresh();
            for (const wait of [1_500, 4_000]) {
                const check = setTimeout(() => {
                    rosterChecks.delete(check);
                    if (!stopped && room.current === joined && missing()) refresh();
                }, wait);
                rosterChecks.add(check);
            }
        };
        function rejoinLater(): void {
            if (stopped || rejoinTimer) return;
            const wait = Math.min(REJOIN_MAX_MS, 1_000 * 2 ** rejoinAttempt);
            rejoinAttempt += 1;
            rejoinTimer = setTimeout(() => {
                rejoinTimer = null;
                if (stopped || restingRef.current || removed.current || displaced.current) return;
                const held = room.current;
                if (held && held.state !== DISCONNECTED) return;
                room.current = null;
                void connect().then(() => {
                    if (!stopped && !room.current) rejoinLater();
                });
            }, wait);
        }

        // This is a different call, so nothing about the last one is true of it.
        // `ended` in particular: it is only ever set, never cleared, so a second
        // call in the same tab opened straight onto "the call has ended" - the
        // answer to a question about a room nobody is in any more.
        forget();

        /**
         * Ask for the ticket and join, if there is one to be had.
         *
         * Waiting is the ordinary case and says nothing: somebody in the lobby
         * is told "not yet", and the next roster change asks again. Anything
         * else has gone wrong and goes on screen - most often a media server
         * that is not answering, which without this was a room that showed
         * everybody's name and carried no sound, with nothing to read.
         */
        async function connect(): Promise<void> {
            if (stopped || connecting || room.current) return;
            // Resting is a deliberate absence, not a connection that failed. A
            // roster change arriving while alone must not undo it - what ends it
            // is somebody actually being here, which the effect below decides.
            if (restingRef.current) return;
            // Claimed here, before the first await, and not after the ticket comes
            // back. Two attempts a moment apart - the roster change that admits
            // somebody, and the one that follows it - both got past this guard while
            // the first was still waiting for its ticket, and both went on to join.
            // The media server sees one identity twice and closes the older session,
            // which that tab reports as having lost the call server: a call that
            // connects, publishes, and is then thrown out of itself.
            connecting = true;
            const ticket = await callRequests
                .callTicket(inCall)
                .catch(() => ({ error: t("errors.callUnreachable") }) as CallTicket);
            // Released on every path that gives up before there is a room to guard
            // the attempt instead. `waiting` in particular: somebody in the lobby is
            // told "not yet", and the next roster change has to be able to try again.
            if (stopped || ticket.waiting) {
                connecting = false;
                return;
            }
            if (ticket.error) {
                report(ticket.error);
                connecting = false;
                return;
            }
            if (!ticket.url || !ticket.token) {
                connecting = false;
                return;
            }

            // Fetched now rather than imported: see `livekit` above. It is one
            // request, cached, and it happens while the browser is already
            // waiting on the ticket.
            const lk = await livekit();
            const { ConnectionState, ParticipantEvent, Room, RoomEvent, VideoQuality } = lk;
            if (stopped) {
                connecting = false;
                return;
            }

            // Every call but a stage's is end-to-end encrypted, and one this
            // browser cannot encrypt is not joined at all: never in the clear,
            // and never without saying why.
            const encrypted = ticket.e2ee === true;
            if (encrypted && !lk.isE2EESupported()) {
                report(t("errors.callE2eeUnsupported"));
                connecting = false;
                return;
            }
            setLock(encrypted ? "pending" : "off");
            const keyProvider = encrypted ? callKeys.makeKeyProvider(lk) : null;
            const cryptor = keyProvider
                ? new Worker(new URL("livekit-client/e2ee-worker", import.meta.url), {
                      type: "module",
                      name: "Call encryption"
                  })
                : null;
            // `e2ee` rather than `encryption`: the second also encrypts data
            // messages with the call key, and the key itself travels on one -
            // a browser waiting for its key could never read it. The key
            // messages are wrapped for their recipient on their own.
            const joined = new Room(
                keyProvider && cryptor
                    ? { ...CALL_ROOM_OPTIONS, e2ee: { keyProvider, worker: cryptor } }
                    : CALL_ROOM_OPTIONS
            );
            let keys: callKeys.CallKeys | null = null;
            joined.on(RoomEvent.Disconnected, () => {
                keys?.stop();
                cryptor?.terminate();
            });
            room.current = joined;
            // A new room: nobody is watching this browser's screen in it yet.
            viewersSeen.current = new Map();
            const noteShareDrop = () => {
                const held = shareRepair.current;
                if (!screen.current || held.dropped !== undefined) return;
                held.dropped =
                    joined.localParticipant.getTrackPublication(SCREEN)?.trackSid ?? null;
            };

            joined
                // Both, because a track arriving is also the first thing that
                // says whether the microphone behind it is muted: somebody who
                // joined muted publishes a muted track and never fires a mute
                // event, so their icon would only appear if they happened to
                // unmute and mute again.
                .on(RoomEvent.TrackSubscribed, (track, publication) => {
                    // The tiles say which copy of a picture they need, and
                    // this is where that reaches the server - see `call-layer`.
                    if (track.kind === "video") {
                        const remote = publication as RemoteTrackPublication;
                        layer.bindLayerSink(track.mediaStreamTrack.id, (want) => {
                            if ("top" in want) remote.setVideoQuality(VideoQuality.HIGH);
                            else remote.setVideoDimensions(want);
                        });
                    }
                    resort();
                    resortStates();
                })
                .on(RoomEvent.TrackUnsubscribed, (track) => {
                    if (track.kind === "video")
                        layer.bindLayerSink(track.mediaStreamTrack.id, null);
                    resort();
                    resortStates();
                })
                // Published and unpublished as well as subscribed and not, and
                // the second pair is what closes a share. A track being taken
                // down is announced whether or not this browser had got as far
                // as subscribing to it - and where it had not, nothing else here
                // ever fires: the room kept the last stream it had been given,
                // so a screen that had stopped went on holding the big place
                // above everybody's faces, frozen, until somebody reloaded.
                //
                // They are also where somebody else's screen is heard going up
                // or coming down - see `call-share-sound`. Only fired for what
                // changes after this browser is in the room, so walking into a
                // call with a screen already up is not announced.
                .on(RoomEvent.TrackPublished, (publication) => {
                    resort();
                    const cue = shareSound({
                        source: publication.source,
                        published: true,
                        stillHere: true
                    });
                    if (cue) sound(cue);
                })
                .on(RoomEvent.TrackUnpublished, (publication, participant) => {
                    resort();
                    const cue = shareSound({
                        source: publication.source,
                        published: false,
                        stillHere: joined.remoteParticipants.has(participant.identity)
                    });
                    if (cue) sound(cue);
                })
                // Back from a dropped connection with a screen up: the client has
                // republished it by itself, and that is the publication the server
                // has been seen to refuse. It is put up again cleanly - once per
                // reconnection, on a backoff - see `healShare`.
                .on(RoomEvent.Reconnecting, noteShareDrop)
                .on(RoomEvent.SignalReconnecting, noteShareDrop)
                .on(RoomEvent.Reconnected, () => {
                    const held = shareRepair.current;
                    const dropped = held.dropped;
                    held.dropped = undefined;
                    if (!screen.current) return;
                    if (!held.timer) {
                        held.attempt = 0;
                        held.since = dropped;
                    }
                    healShareRef.current();
                })
                .on(RoomEvent.LocalTrackPublished, () => {
                    publishLocalPreview();
                    // A new track is nobody's until the rules name it, while a
                    // deafened seat is in the room.
                    guardEars.current();
                })

                // The sharer's own copy of the same thing, and the button that
                // says whether they are sharing along with it: what is true is
                // whether this browser is still holding a screen, whichever of
                // the ways out of one it took.
                .on(RoomEvent.LocalTrackUnpublished, () => {
                    publishLocalPreview();
                    guardEars.current();
                    setSharing(screen.current !== null);
                })
                .on(RoomEvent.TrackMuted, onMuteChanged)
                .on(RoomEvent.TrackUnmuted, onMuteChanged)
                .on(RoomEvent.ParticipantAttributesChanged, () => {
                    resortStates();
                    // Somebody put this browser's screen on their stage, or
                    // took it off - heard only by the one sharing, as Discord
                    // plays a viewer joining a stream.
                    const after = new Map<string, readonly string[]>();
                    for (const [seat, person] of joined.remoteParticipants) {
                        after.set(seat, cues.readWatching(person.attributes[cues.WATCHING]));
                    }
                    const change = cues.viewerChange(
                        viewersSeen.current,
                        after,
                        joined.localParticipant.identity
                    );
                    viewersSeen.current = after;
                    if (!screen.current) return;
                    if (change.joined > 0) sound("viewerJoin");
                    else if (change.left > 0) sound("viewerLeave");
                })
                .on(RoomEvent.DataReceived, onData)
                .on(RoomEvent.ParticipantConnected, (participant) => {
                    resort();
                    resortStates();
                    // Somebody left out of the rules receives nothing, so the
                    // rules are said again whenever the room changes.
                    guardEars.current();
                    // Say what this browser is again, to whoever just walked in.
                    //
                    // An attribute is meant to be handed to somebody arriving
                    // afterwards, and mostly it is. But everything on the way in
                    // is a race - the publication, the attribute, the moment the
                    // server settles who is in the room - and losing that race
                    // puts a mute icon on somebody who is talking, which is the
                    // one wrong state nobody thinks to question. It is a few
                    // bytes per person joining, and it makes arriving order stop
                    // mattering.
                    //
                    // All of it rather than the microphone alone: a hand that is
                    // up, a browser that is recording and one that is deafened
                    // are in exactly the same race, and losing it is quieter but
                    // no less wrong.
                    announce();
                    // A room's TV is nobody's seat: no roster read, no arrival.
                    if (isTvIdentity(participant.identity)) return;
                    reconcileRoster(joined);
                    // A seat the call server dropped and took back, or one that
                    // was open before this browser came in and is only now
                    // really here - the roster says nothing about either.
                    if (presence.current) {
                        announceChange(
                            arrivals.fromMediaJoined(presence.current, participant.identity)
                        );
                    }
                })
                .on(RoomEvent.ParticipantDisconnected, (participant) => {
                    // Their leaving is the leave sound's to say, not a viewer's.
                    viewersSeen.current.delete(participant.identity);
                    resort();
                    resortStates();
                    // Gone now, which the roster only says once the seat is
                    // swept - see `call-arrivals`.
                    if (isTvIdentity(participant.identity)) return;
                    queueMicrotask(() => {
                        if (stopped || !presence.current) return;
                        if (joined.state !== ConnectionState.Connected) return;
                        if (joined.remoteParticipants.has(participant.identity)) return;
                        announceChange(
                            arrivals.fromMediaLeft(presence.current, participant.identity)
                        );
                    });
                })
                .on(RoomEvent.ActiveSpeakersChanged, onSpeakers)
                // A moderator's mute lifted reaches the media server's side of
                // the seat first. Once the microphone is allowed again it goes
                // back up, with a fresh budget - the refusals it met while held
                // were not the device's fault.
                .on(RoomEvent.ParticipantPermissionsChanged, (_before, participant) => {
                    if (participant !== joined.localParticipant) return;
                    if (forced.current.serverMuted || forced.current.serverDeafened) return;
                    micRepairs.current = 0;
                    void repairMic();
                })
                .on(RoomEvent.Disconnected, (reason?: number) => {
                    // Only ever after it has given up: a connection that drops is
                    // retried by the client on its own, and only the last one is
                    // reported here. Not on the way out, where a disconnection is
                    // what leaving is.
                    if (stopped) return;
                    const closed = roomClosed(reason, restingRef.current);
                    // This page let the room go - resting while alone, which is
                    // the call working as designed. Nothing to say.
                    if (closed === "ours" && !removed.current) return;
                    // The same seat joined somewhere else, which is the other
                    // device taking the call, not this one losing it.
                    if (closed === "elsewhere" && !removed.current) {
                        displaced.current = true;
                        setEnded(true);
                        return;
                    }
                    // Shown out by a moderator, which is not the call server
                    // going away. Usually already said by the stream; said here
                    // too for the case it arrived second.
                    if (removed.current || closed === "removed") {
                        if (!removed.current) {
                            removed.current = true;
                            toastRef.current.show({
                                key: "call-moderated",
                                title: moderationNotice("disconnect"),
                                life: 0
                            });
                        }
                        setEnded(true);
                        return;
                    }
                    setRemote(new Map());
                    setScreens(new Map());
                    // Discord's "voice disconnected": the call went away under
                    // this browser, not by a press.
                    sound("hangUp");
                    report(SERVER_LOST);
                    // The client has given up on this connection, not on the call:
                    // an update or a restart of the call server drops every room at
                    // once. Joined again on a backoff until it takes, with whatever
                    // this browser had open - microphone, camera, screen.
                    rejoinLater();
                });

            /**
             * This machine cannot encode what it is being asked to send.
             *
             * The browser reports it as a CPU quality limitation, and what it
             * does about it on its own is quietly send a worse picture - which
             * is the other half of "my camera looks bad and freezes", and the
             * half no setting on this screen explains. A laptop with four cores
             * encoding 1080p is the ordinary case.
             *
             * So the client is told to stop trying: `prioritizePerformance`
             * drops what the encoder is attempting to something the machine can
             * hold, which is a smaller picture that arrives whole rather than a
             * large one that stutters. Said out loud once - the browser reports
             * the limitation continuously, and a sentence that reappears every
             * few seconds is one people stop reading.
             *
             * On the local participant rather than on the room, which is where
             * the client raises it.
             */
            joined.localParticipant.on(
                ParticipantEvent.LocalTrackCpuConstrained,
                (track: LocalVideoTrack) => {
                    if (strained.current) return;
                    strained.current = true;
                    void track.prioritizePerformance().catch(() => undefined);
                    setError(words.current("callNotices.videoMadeSmaller"));
                }
            );

            try {
                await joined.connect(callServerUrl(ticket.url), ticket.token);
            } catch {
                connecting = false;
                room.current = null;
                cryptor?.terminate();
                report(t("callNotices.serverUnreachable"));
                return;
            }
            connecting = false;
            if (stopped) {
                await joined.disconnect().catch(() => undefined);
                room.current = null;
                return;
            }
            // Whoever the call server already has was on the call before this
            // browser - see `call-arrivals`.
            if (presence.current) {
                presence.current = arrivals.fromMediaHere(
                    presence.current,
                    joined.remoteParticipants.keys()
                );
            }
            if (keyProvider) {
                // Before anything is published, so no frame ever leaves this
                // browser unencrypted.
                try {
                    await joined.setE2EEEnabled(true);
                    keys = await callKeys.startCallKeys({
                        room: joined,
                        lk,
                        provider: keyProvider,
                        roomName: inCall,
                        binding: () =>
                            ticket.channelId
                                ? callBinding(ticket.channelId, inCall)
                                : Promise.resolve(null),
                        onLock: (next) => {
                            if (room.current === joined) setLock(next);
                        }
                    });
                } catch {
                    connecting = false;
                    room.current = null;
                    await joined.disconnect().catch(() => undefined);
                    report(t("errors.callE2eeFailed"));
                    return;
                }
            }
            connected();
            rejoinAttempt = 0;
            await media;
            if (stopped || room.current !== joined) return;

            // Everything this browser already had open goes up now. Nothing was
            // published before the connection existed, so this is the one place
            // the first publication happens.
            // Checked rather than fired and forgotten. A publication that never
            // went up is a call this browser is silent on, and it used to be
            // invisible from both ends - see `repairMic`.
            if (!(await publish(MICROPHONE, outgoingMic()))) await repairMic();
            // Both halves of the truth, whichever it is - and the second half
            // used to be missing on the way in.
            //
            // Walking in muted did the two things: the device is disabled, and
            // the publication is muted, which is what puts the icon on this
            // browser's tile for everybody else. Walking in *unmuted* only ever
            // said so in an attribute and never touched the publication - so a
            // publication that had come up muted stayed muted, and the only
            // thing that could clear it was the person muting and unmuting
            // themselves. Which is exactly what people were doing, and exactly
            // what they reported: "they see me muted until I press it twice".
            //
            // A publication comes up muted more easily than it looks. The track
            // handed to `publishTrack` is disabled for the whole of a call
            // joined from a browser that remembered being muted, and a track
            // rebuilt by the filter a moment earlier is a *different* track from
            // the one the publication was made with. Rather than reason about
            // which of those happened, the state is asserted here, in full, in
            // both directions.
            settleMic();
            await publish(CAMERA, outgoingCamera());
            if (screen.current) await publish(SCREEN, screen.current);
            if (screenAudio.current) await publish(SCREEN_AUDIO, screenAudio.current);
            // Everything else about this browser, including the facts a
            // reconnection would otherwise drop. A device that came back without
            // saying it is quiet for a room reappears as a second live microphone
            // in that room; one that came back without saying it is recording is
            // recording a call that thinks it is not being recorded, which is the
            // worse of the two.
            announce();
            publishLocalPreview();
            resort();
            resortStates();
            reconcileRoster(joined);
        }

        /**
         * Somebody in the call said something to this browser directly.
         *
         * The only things that travel this way are the two that cannot be read
         * off an attribute: a request to go quiet for a room, and a refusal -
         * see `call-combine`. It arrives from another browser, so it is parsed
         * and validated exactly as strictly as a request body would be, and
         * anything that does not fit is dropped without a word.
         */
        function onData(
            payload: Uint8Array,
            participant?: { identity: string },
            _kind?: unknown,
            topic?: string
        ): void {
            let raw: unknown;
            try {
                raw = JSON.parse(new TextDecoder().decode(payload));
            } catch {
                return;
            }
            // A soundboard play, which only Polaris sends: it arrives in the
            // media server's own voice, with no participant attached - a thing
            // no browser in the room can fake, since the server stamps whatever
            // one publishes with who sent it. The same shape from a participant
            // is somebody trying to play a sound the server never allowed, and
            // is dropped.
            // A game message: handed to the game panel, which validates it and
            // drops anything not from a vouched player in the same game.
            if (topic === ACTIVITY_TOPIC) {
                if (participant) heardActivity.current?.(participant.identity, raw);
                return;
            }
            // Drawing on a shared screen: handed to the drawing layer, which
            // validates it and believes a stroke only from a seat the sharer
            // let draw - see `lib/chat/call-annotate`.
            if (topic === ANNOTATE_TOPIC) {
                if (participant) heardAnnotate.current?.(participant.identity, raw);
                return;
            }
            // Asking to control a shared screen and the answer: handed to the
            // control layer, which validates them - see `lib/chat/call-control`.
            if (topic === CONTROL_TOPIC) {
                if (participant) heardControl.current?.(participant.identity, raw);
                return;
            }
            if (topic === SOUNDBOARD_TOPIC) {
                if (participant) return;
                const played = soundPlayedSchema.safeParse(raw);
                if (played.success) heardSound.current?.(played.data);
                // Whoever played it stopped it - for this listener too.
                const stopped = soundStoppedSchema.safeParse(raw);
                if (stopped.success) stopClips(stopped.data.from);
                return;
            }
            if (!participant) return;
            // A reaction, which is the other thing that travels this way. Checked
            // as strictly as a request body: it comes from somebody else's
            // browser, and sharing a call with us makes it no more trustworthy.
            const signal = callSignalSchema.safeParse(raw);
            if (signal.success) {
                // The chair asking for a hand to come down. A hand rides in an
                // attribute and a browser may only write its own, so this is a
                // request rather than an instruction - and who is making it is
                // the whole of the safety, which is why it is honored from the
                // host's seat and dropped from every other one.
                if (signal.data.kind === "lower-hand") {
                    if (participant.identity === hostSeat.current) putHandDown.current?.();
                    return;
                }
                show({
                    id: `${participant.identity}:${Date.now()}:${Math.random()}`,
                    from: participant.identity,
                    reaction: signal.data.reaction,
                    at: Date.now()
                });
                return;
            }
            const message = combineMessageSchema.safeParse(raw);
            if (!message.success) return;
            if (message.data.kind === "combine-ask") {
                // A call of two has nothing to combine, whoever asked and
                // whatever their screen believes.
                if (combineOpenRef.current) setCombineRequest({ from: participant.identity });
                return;
            }
            // Turned down. Only ever about the person this browser asked, so a
            // refusal meant for somebody else cannot clear the wrong question.
            setCombineAsked((current) => (current === participant.identity ? null : current));
        }

        /** Somebody muted or unmuted something, ours included. */
        function onMuteChanged(_publication: TrackPublication, participant: Participant): void {
            if (participant.isLocal) return;
            resortStates();
        }

        /** Who is talking, measured by the server rather than by this browser.
         *  One number per participant instead of an analyzer per stream. */
        function onSpeakers(speakers: Participant[]): void {
            setSpeaking(new Set(speakers.map((speaker) => speaker.identity)));
        }

        /** Take the seat and follow the call: the roster, the ticket, and what
         *  happens to this browser in it. */
        function follow(): void {
            carrying.current = call;
            const onFrame = (event: MessageEvent<string>): void => {
                let raw: unknown;
                try {
                    raw = JSON.parse(event.data);
                } catch {
                    return;
                }
                const frame = frameSchema.safeParse(raw);
                if (!frame.success) return;

                if (frame.data.kind === "seated") {
                    me.current = frame.data.participantId;
                    setParticipantId(frame.data.participantId);
                    refresh();
                    if (frame.data.admission === "admitted") void connect();
                    // This browser is on the call now, so say so. Any other
                    // browser of the same account that thought it was hangs up
                    // on hearing it - one seat, one device, and the newest press
                    // is the one that meant it.
                    if (frame.data.admission === "admitted") {
                        void callRequests.claimCall(inCall, callDeviceId()).catch(() => undefined);
                    }
                    return;
                }
                if (frame.data.kind === "present") {
                    const { present } = frame.data;
                    setMeeting((current) => present.reduce(rosterSync.withJoined, current));
                    return;
                }
                if (frame.data.kind === "roster") {
                    const { joined } = frame.data;
                    // Drawn from the frame itself; the read below says the rest.
                    if (joined) setMeeting((current) => rosterSync.withJoined(current, joined));
                    refresh();
                    // Somebody may have just been let out of the waiting room,
                    // and it may have been us.
                    void connect();
                    return;
                }
                // Another browser of this account took the seat. An account has
                // one place in a call, so this browser no longer has it - and
                // being told is the whole point: without it two devices sat on
                // one seat, both holding a microphone, neither aware.
                if (frame.data.kind === "claimed") {
                    if (frame.data.deviceId && frame.data.deviceId !== callDeviceId()) {
                        // Marked before the teardown it is about to cause, so
                        // the cleanup below knows not to hand back a seat that
                        // is now the other device's.
                        displaced.current = true;
                        setEnded(true);
                    }
                    return;
                }
                if (frame.data.kind === "remote") {
                    // A browser that was replaced no longer speaks for the seat.
                    if (!displaced.current && !removed.current) emitCallRemote(frame.data.remote);
                    return;
                }
                if (frame.data.kind === "said") {
                    setSaidAt(Date.now());
                    return;
                }
                // Told what a moderator did, so the person it happened to reads
                // that rather than finding a dead microphone. Shown out, the
                // call is over for this browser - the note stays until it is
                // dismissed, because the call screen it would sit over is gone.
                if (frame.data.kind === "moderated") {
                    const out = frame.data.action === "disconnect";
                    toastRef.current.show({
                        key: "call-moderated",
                        title: moderationNotice(frame.data.action),
                        ...(out ? { life: 0 } : {})
                    });
                    if (out) {
                        removed.current = true;
                        setEnded(true);
                    } else {
                        refresh();
                    }
                    return;
                }
                if (frame.data.kind === "ended") setEnded(true);
            };

            closeStream = followCallStream({
                meetingId: inCall,
                onMessage: onFrame,
                live: () => !over.current && standingIn(call) === "carrying"
            });

            // A beat nobody answered is not shown to anybody, and the next one
            // tries again: the call itself is held by the media server, and the
            // person on it does not need a dialog about a heartbeat. A seat the
            // server would not give back is the roster's to settle.
            beat = setInterval(() => {
                if (over.current) return;
                void holdSeat(inCall, voiceRef.current, () => standingIn(call)).then((answer) => {
                    if (stopped || over.current) return;
                    if (answer === "held" || answer === "refused") refresh();
                });
            }, KEEPALIVE_MS);
            refresh();
            void connect();
        }

        async function start(): Promise<void> {
            // Everything that does not need the devices starts now: the seat,
            // the call client's code, and the two answers about this person's
            // voice - all while the browser asks for the microphone.
            void livekit().catch(() => undefined);
            follow();
            try {
                await openDevices();
            } finally {
                mediaReady();
            }
        }

        async function openDevices(): Promise<void> {
            const voices = Promise.all([
                callRequests.licensedFilter(inCall).catch(() => null),
                callRequests.ownVoice(inCall).catch(() => null)
            ]);
            const opening = openMedia(withVideo, quality.cameraConstraints(levelNow("camera")));
            const [filter, seatVoice] = await voices;
            licensed.current = filter;
            setLicensedFilter(licensed.current !== null);

            // What this tab had asked for before it reloaded, or else what the
            // seat it is taking back was left with - read before anything is
            // opened, so nothing is published live first.
            const resumed = startingVoice(takeRememberedVoice(inCall), seatVoice, !callMuted());
            if (resumed?.deafened && !deafenedRef.current) {
                deafenedRef.current = true;
                setDeafened(true);
            }
            const opened = await opening;
            if (stopped) {
                for (const track of opened.stream?.getTracks() ?? []) track.stop();
                return;
            }
            if (opened.stream) {
                mic.current = opened.stream.getAudioTracks()[0] ?? null;
                setMicTrack(mic.current);
                camera.current = opened.stream.getVideoTracks()[0] ?? null;
                setHasCamera(camera.current !== null);
                setMicOn(mic.current !== null);
                setCameraOn(camera.current !== null);
                // Muted the way this browser was left, before anything is
                // published. Opening a voice channel is now a single press, so
                // without this a press opens a microphone - see `call-muted`.
                if (mic.current && (resumed ? !resumed.micOn : callMuted())) {
                    mic.current.enabled = false;
                    muteCauseRef.current = sayMuteCause(resumed ? "you" : "remembered");
                    setMicOn(false);
                }
                // Deafened already - pressed while the microphone was still
                // opening, or carried over from the last call - is muted too, as
                // it is when deafening mid-call. Opening it live left a person
                // shown as not listening talking into the room; undeafening
                // gives back what they would have opened with.
                if (mic.current && deafenedRef.current) {
                    micBeforeDeafen.current = resumed?.deafened
                        ? resumed.micBeforeDeafen
                        : mic.current.enabled;
                    mic.current.enabled = false;
                    muteCauseRef.current = sayMuteCause("deafen");
                    micOnRef.current = false;
                    setMicOn(false);
                }
                setMicrophoneId(mic.current?.getSettings().deviceId ?? null);
                setCameraId(camera.current?.getSettings().deviceId ?? null);
                setCameraFacing(camera.current?.getSettings().facingMode ?? null);
                publishLocalPreview();
                void listDevices();
                // Built before anything is published, so the first packet already
                // carries the filtered track and nobody hears the raw room for
                // the second it would take to swap.
                await startFilter();
                // The same for the picture, and the stakes are higher: the
                // second of raw camera a later swap would cost is a second of
                // somebody's room going out to the call they turned a background
                // on to keep it out of.
                await startBackground();
                publishLocalPreview();
            }
            // A call with no camera, or none with no microphone, is still a call.
            // What could not be opened is said out loud, because sitting in a
            // room where nobody can hear you and nothing says so is the worst
            // version of this.
            //
            // A permission that was refused is not that: it is a question only
            // the reader can answer, and until they do nothing they try will
            // work. It stands until the devices open.
            const note = opened.note ? sayDevice(opened.note.device, opened.note) : "";
            if (opened.denied && !opened.stream) blocked = note;
        }

        void start();
        const pageGone = () => void room.current?.disconnect().catch(() => undefined);
        window.addEventListener("pagehide", pageGone);

        return () => {
            stopped = true;
            window.removeEventListener("pagehide", pageGone);
            rejoin.current = null;
            if (rejoinTimer) clearTimeout(rejoinTimer);
            for (const check of rosterChecks) clearTimeout(check);
            rosterChecks.clear();
            call.displaced = displaced.current;
            carrying.current = null;
            if (beat) clearInterval(beat);
            closeStream?.();
            // A scan plays a tone into the room on a timer of its own. Left
            // running past the call, it would go on doing that for a room
            // nobody is in.
            scan.current?.abort();
            scan.current = null;
            void room.current?.disconnect().catch(() => undefined);
            room.current = null;
            // The filter first: it reads from the microphone, and a graph left
            // running over a stopped track is a wasm module and an audio thread
            // nobody ever closes.
            void filtered.current?.stop();
            filtered.current = null;
            void masked.current?.stop();
            masked.current = null;
            for (const track of [
                mic.current,
                camera.current,
                screen.current,
                screenAudio.current
            ]) {
                track?.stop();
            }
            screenAudio.current = null;
            mic.current = null;
            setMicTrack(null);
            camera.current = null;
            screen.current = null;
            // Leaving releases the participant row, and an account has one of
            // those however many devices it is signed in on. So a browser that
            // was displaced must not: the row it would hand back is the one the
            // phone that just took the call is sitting in, and handing it back
            // struck that phone off the roster mid-call, with a heartbeat that
            // could never revive it and a reload the only way back in.
            // The reader was taken out of this room's lists the moment they
            // left (`call-departures`); a seat the server did not take back
            // means they are still in it there, so they are drawn in it again.
            if (!displaced.current) {
                void leaveSeat(inCall).then((taken) => {
                    if (!taken) restoreLeft(inCall);
                });
            }
        };
    }, [
        forget,
        levelNow,
        listDevices,
        meetingId,
        outgoingCamera,
        outgoingMic,
        publish,
        publishLocalPreview,
        refresh,
        repairMic,
        resort,
        resortStates,
        say,
        setVoiceEnabled,
        sound,
        standingIn,
        startBackground,
        startFilter,
        withVideo
    ]);

    /** Say something to one person in the call and to nobody else: the two things
     *  that cannot be read off an attribute - see `call-combine` - and the one
     *  thing that can only be asked of the browser holding it. */
    const tell = useCallback((participantId: string, message: CombineMessage | CallSignal) => {
        const local = room.current?.localParticipant;
        if (!local) return;
        void local
            .publishData(new TextEncoder().encode(JSON.stringify(message)), {
                reliable: true,
                destinationIdentities: [participantId]
            })
            .catch(() => undefined);
    }, []);

    /**
     * Go quiet, and listen to this call through the device next to you.
     *
     * Needs nobody's permission, which is the point of saying it from this end:
     * it turns off this microphone and these speakers and touches nothing of
     * anybody else's. The device pointed at carries on exactly as it was, and
     * finds out it is carrying a room the same way everybody else does.
     */
    const combineWith = useCallback(
        (participantId: string) => {
            if (!combineOpenRef.current) return;
            groupRef.current = participantId;
            setAudioGroup(participantId);
            setCombineAsked(null);
            setCombineRequest(null);
            say({ [AUDIO_GROUP]: participantId });
        },
        [say]
    );

    /**
     * Stop being quiet for a room.
     *
     * The microphone and the speakers come back to what they were before the
     * group took them - see the effect below, which is what actually gives them
     * back. Everybody else finds out by this browser no longer pointing at
     * anybody.
     */
    const leaveCombine = useCallback(() => {
        groupRef.current = null;
        setAudioGroup(null);
        say({ [AUDIO_GROUP]: "" });
    }, [say]);

    /**
     * Ask somebody else to go quiet and listen through this device.
     *
     * The one thing in here that has to be asked rather than done: it turns off
     * their microphone and their speakers, and a call where anybody can silence
     * anybody from a menu is not a call.
     */
    const seated =
        meeting?.participants.filter((person) => person.admission === "admitted").length ?? 0;
    const combineOpen = combineOffered(seated, connected);
    useEffect(() => {
        combineOpenRef.current = combineOpen;
    }, [combineOpen]);

    const askToCombine = useCallback(
        (participantId: string) => {
            if (!combineOpen) return;
            setCombineAsked(participantId);
            tell(participantId, { kind: "combine-ask" });
        },
        [combineOpen, tell]
    );

    // Down to two people, whatever was pending is moot: a question on screen
    // about combining with the only other person in the call has one answer.
    useEffect(() => {
        if (combineOpen) return;
        setCombineAsked(null);
        setCombineRequest(null);
    }, [combineOpen]);

    /** Answer whoever asked. Yes is this browser pointing at them, which they
     *  see for themselves; no is the one message that has to be sent, or their
     *  screen sits on a question that has already been answered. */
    const answerCombine = useCallback(
        (accept: boolean) => {
            const asking = combineRequest?.from;
            setCombineRequest(null);
            if (!asking) return;
            if (accept) combineWith(asking);
            else tell(asking, { kind: "combine-no" });
        },
        [combineRequest, combineWith, tell]
    );

    /**
     * Listen for the other devices in this room, and remember who was heard.
     *
     * The roster is read from the ref rather than from state, so that a scan
     * started from a menu rendered a moment ago cannot map the tones it heard
     * onto the wrong people: the slots are positions in that exact list.
     */
    const rescan = useCallback(() => {
        const roster = seats.current;
        const seat = me.current;
        if (!seat || roster.length < 2) return;
        const mySlot = roster.indexOf(seat);
        if (mySlot < 0 || mySlot >= NEARBY_SLOTS) return;
        // Whatever is running was started against a roster that is no longer
        // this one.
        scan.current?.abort();
        const round = new AbortController();
        scan.current = round;
        // Through the microphone the call is already using, never one of its
        // own - see `call-nearby`.
        void scanNearby({ mySlot, microphone: mic.current, signal: round.signal })
            .then((found) => {
                // A scan that could not listen is not evidence of an empty room,
                // so it leaves whatever the last one heard standing.
                if (round.signal.aborted || !found.listened) return;
                setNearby(
                    new Set(
                        [...found.heard]
                            .map((slot) => roster[slot])
                            .filter((id): id is string => Boolean(id))
                    )
                );
            })
            .catch(() => {
                // A room that could not be listened to is one nothing is said
                // about; combining by hand is still there on somebody's tile.
            });
    }, []);

    /**
     * Put one reaction on screen and take it off again.
     *
     * Swept by its own timer rather than by a tick over the list: a room of ten
     * agreeing at once is ten timers that each cost nothing, against a re-render
     * every fraction of a second for as long as anybody is in a call.
     */
    const show = useCallback((shown: ShownReaction) => {
        setReactions((current) => withShown(current, shown));
        const sweep = () =>
            setReactions((current) => current.filter((entry) => entry.id !== shown.id));
        setTimeout(() => {
            // A sound's cue stays for as long as the sound is still coming or
            // still sounding here: a MyInstants one is fetched whole and can
            // start after the three seconds are up (BUG-0324).
            if (!shown.sound || !clipBusy(shown.from)) return sweep();
            const stop = onClipsChanged(() => {
                if (clipBusy(shown.from)) return;
                stop();
                sweep();
            });
            setTimeout(() => {
                stop();
                sweep();
            }, SOUND_CUE_MAX_MS);
        }, REACTION_FOR_MS);
    }, []);

    /**
     * Somebody played a sound - this browser included, which hears its own
     * play back the same way everybody else does, so "it played" means the
     * room heard it.
     *
     * The cue goes over their face whatever this listener chose, the way
     * Discord still shows the emoji at zero volume: muting somebody's sounds is
     * not the same as not knowing they are playing them. The clip itself is
     * played at the sound's volume times this listener's, not at all from
     * somebody they muted, and not at all while they are deafened - by
     * themselves or by a moderator - since a deafened person hears nothing.
     */
    const heardSound = useRef<((played: SoundPlayed) => void) | null>(null);
    useEffect(() => {
        heardSound.current = (played: SoundPlayed) => {
            show({
                id: played.id,
                from: played.from,
                at: Date.now(),
                sound: { emoji: played.emoji, name: played.name, ref: played.sound }
            });
            if (deafenedRef.current || forced.current.serverDeafened) return;
            // The reader's own press, already sounding here since the click.
            if (ownEcho(played.from, played.sound)) return;
            const tune = () => playbackVolume(played, soundListener());
            void playClip(played.sound, {
                url: played.url ?? null,
                volume: tune(),
                channel: played.from,
                tune
            });
        };
    }, [show]);

    /** Tell the room this browser is recording it, or that it has stopped. */
    const setRecording = useCallback(
        (on: boolean) => {
            recordingRef.current = on;
            setRecordingSaid(on);
            say({ [RECORDING]: on ? "1" : "" });
        },
        [say]
    );

    /**
     * Put a hand up, or take it down.
     *
     * Two keys rather than one: the hand, and the moment it went up. A hand is a
     * queue - the reason to raise one in a call of twenty is so whoever is
     * chairing knows who is next - and the moment is what lets every browser sort
     * the same list from what the server already hands it, with nothing to agree
     * on and no message to miss.
     */
    const setHandRaised = useCallback(
        (up: boolean) => {
            handUpAt.current = up ? Date.now() : 0;
            setHandUp(up);
            say({ [HAND]: up ? "1" : "", [HAND_AT]: up ? String(handUpAt.current) : "" });
        },
        [say]
    );

    useEffect(() => {
        putHandDown.current = () => setHandRaised(false);
    }, [setHandRaised]);

    /**
     * Ask for a hand to come down.
     *
     * Your own is simply lowered - it is this browser's attribute and nobody
     * else's business. Somebody else's is asked for, because it is theirs to
     * write and the call server would refuse anything else: their browser hears
     * the request, checks it came from the chair, and lowers it. Offered only to
     * the host on screen, and checked again on arrival - an offer withheld is a
     * courtesy, not a permission.
     */
    const lowerHand = useCallback(
        (seat: string) => {
            if (seat === me.current) {
                setHandRaised(false);
                return;
            }
            tell(seat, { kind: "lower-hand" });
        },
        [setHandRaised, tell]
    );

    /**
     * Say something without saying it.
     *
     * Sent to the room and drawn here too, from the same path: a reaction that
     * only appeared on everybody else's screen would leave the person who sent it
     * unsure whether it went. Unreliable on purpose - it is worth nothing a
     * second later, so it is not worth the retransmissions that would guarantee
     * it and would arrive after the moment had passed.
     */
    const react = useCallback(
        (reaction: Reaction) => {
            const seat = me.current;
            if (!seat) return;
            show({ id: `${seat}:${Date.now()}`, from: seat, reaction, at: Date.now() });
            const body = new TextEncoder().encode(JSON.stringify({ kind: "reaction", reaction }));
            void room.current?.localParticipant
                .publishData(body, { reliable: false })
                .catch(() => undefined);
        },
        [show]
    );

    const setActivity = useCallback(
        (claim: string) => {
            activityRef.current = claim;
            say({ [ACTIVITY_ATTRIBUTE]: claim });
        },
        [say]
    );

    const sendActivity = useCallback((to: readonly string[], message: unknown) => {
        const local = room.current?.localParticipant;
        if (!local || to.length === 0) return;
        void local
            .publishData(new TextEncoder().encode(JSON.stringify(message)), {
                reliable: false,
                topic: ACTIVITY_TOPIC,
                destinationIdentities: [...to]
            })
            .catch(reportPoseFailure);
    }, []);

    const setAnnotators = useCallback(
        (value: string) => {
            if (annotatorsRef.current === value) return;
            annotatorsRef.current = value;
            say({ [ANNOTATORS]: value });
        },
        [say]
    );

    /** A drawing message: to these seats, or to the whole room for null.
     *  Reliable, because a stroke with a gap in it is drawn wrong for good. */
    const sendAnnotate = useCallback((to: readonly string[] | null, message: unknown) => {
        const local = room.current?.localParticipant;
        if (!local || to?.length === 0) return;
        void local
            .publishData(new TextEncoder().encode(JSON.stringify(message)), {
                reliable: true,
                topic: ANNOTATE_TOPIC,
                ...(to ? { destinationIdentities: [...to] } : {})
            })
            .catch(() => undefined);
    }, []);

    const setControlOffer = useCallback(
        (on: boolean) => {
            const value = on ? "1" : "";
            if (controlOfferRef.current === value) return;
            controlOfferRef.current = value;
            say({ [CONTROL_OFFER]: value });
        },
        [say]
    );

    /** A control ask or answer, to one seat. Reliable: a lost answer is a request left hanging. */
    const sendControl = useCallback((to: string, message: unknown) => {
        const local = room.current?.localParticipant;
        if (!local) return;
        void local
            .publishData(new TextEncoder().encode(JSON.stringify(message)), {
                reliable: true,
                topic: CONTROL_TOPIC,
                destinationIdentities: [to]
            })
            .catch(() => undefined);
    }, []);

    const listenControl = useCallback((listener: (from: string, raw: unknown) => void) => {
        heardControl.current = listener;
        return () => {
            if (heardControl.current === listener) heardControl.current = null;
        };
    }, []);

    const listenAnnotate = useCallback((listener: (from: string, raw: unknown) => void) => {
        heardAnnotate.current = listener;
        return () => {
            if (heardAnnotate.current === listener) heardAnnotate.current = null;
        };
    }, []);

    const listenActivity = useCallback((listener: (from: string, raw: unknown) => void) => {
        heardActivity.current = listener;
        return () => {
            if (heardActivity.current === listener) heardActivity.current = null;
        };
    }, []);

    /**
     * Who has a hand up, oldest first, this browser included.
     *
     * Its own seat is folded in from local state rather than read back off the
     * attributes: the server echoes what this browser said a moment later, and a
     * hand that appears in the queue half a second after it was raised reads as
     * the button not having worked.
     */
    const hands = useMemo(
        () =>
            handQueue([
                ...(participantId && handRaised
                    ? [{ id: participantId, hand: true, handAt: handUpAt.current }]
                    : []),
                ...[...states.entries()]
                    .filter(([id]) => id !== participantId)
                    .map(([id, state]) => ({ id, hand: state.hand, handAt: state.handAt }))
            ]),
        [handRaised, participantId, states]
    );

    /**
     * A chime when somebody puts a hand up, for the person chairing.
     *
     * Only for them, and that is the whole design: a hand is raised at the chair,
     * and a room of twenty that all chimed at each other would be twenty people
     * learning to ignore the sound by the third one. It is the same reason the
     * host is who gets the button to lower one.
     *
     * Sounded from the queue rather than from an arriving attribute, so a hand
     * that was already up when this browser walked in is not announced as if it
     * had just gone up - the seats already seen are remembered, and only a seat
     * that was not there before is new.
     */
    const handsHeard = useRef<ReadonlySet<string> | null>(null);
    useEffect(() => {
        const now = new Set(hands);
        const before = handsHeard.current;
        handsHeard.current = now;
        // Nothing on the first pass: everything is new to a browser that has just
        // arrived, and none of it happened while it was watching.
        if (before === null) return;
        if (!hosting) return;
        if (hands.some((seat) => seat !== me.current && !before.has(seat))) sound("handUp");
    }, [hands, hosting, sound]);

    /** The device swap, reachable from the controls above where it is declared.
     *  Reopening a track that has ended is the same operation as picking a
     *  different one, and it is two hundred lines further down. */
    const reopen = useRef<((kind: "audio" | "video", deviceId: string) => Promise<boolean>) | null>(
        null
    );
    /** Whether this machine has already been told it cannot keep up. Said once
     *  per call: the browser reports the limitation continuously, and a sentence
     *  that reappears every few seconds is one people stop reading. */
    const strained = useRef(false);

    // Said as soon as it changes rather than at the next beat, so somebody
    // watching the conversation from outside the call sees the mute when it
    // happens. A browser that was displaced no longer speaks for the seat.
    useEffect(() => {
        const voice = { muted: !micOn || deafened, deafened, streaming: sharing };
        voiceRef.current = voice;
        if (!meetingId || !participantId || displaced.current) return;
        void keepSeat(meetingId, voice).catch(() => undefined);
    }, [meetingId, participantId, micOn, deafened, sharing]);

    const toggleMic = useCallback(() => {
        // A moderator's mute is not this button's to lift. Said rather than
        // ignored, so a press that does nothing explains itself.
        const held = heldBack(forced.current);
        if (held) {
            toastRef.current.show({ key: "call-moderated", title: held });
            return;
        }
        const track = mic.current;
        if (!track) return;
        // The same trap as the camera: a track that has ended - a headset
        // unplugged, a device another application took - accepts being enabled
        // and carries nothing, so unmuting would put somebody back in the room
        // believing they were audible. Reopened from the device instead, which
        // is the path a swap already goes down.
        if (track.readyState !== "live") {
            // Pressed to be heard: the reopened device comes up live, and the
            // remembered mute goes with it. Reopening it with whatever the dead
            // one was left at kept somebody muted who had just pressed unmute.
            if (!micOnRef.current && !deafenedRef.current) {
                micOnRef.current = true;
                setMicOn(true);
                setCallMuted(false);
            }
            void reopen.current?.("audio", track.getSettings().deviceId ?? "");
            return;
        }
        // Decided from what the person asked for, not from `track.enabled`:
        // push to talk and voice activity close the track between sentences,
        // and reading that as muted made the mute button do nothing. Unmuting
        // while deafened undeafens too - see `call-voice-controls`.
        const next = pressMic(
            {
                micOn: micOnRef.current,
                deafened: deafenedRef.current,
                micBeforeDeafen: micBeforeDeafen.current
            },
            roleRef.current === "companion"
        );
        const undeafened = deafenedRef.current && !next.deafened;
        if (undeafened) {
            deafenedRef.current = false;
            setDeafened(false);
            say({ [DEAFENED]: "" });
        }
        // Pressing unmute while this device is quiet for a room is somebody
        // saying they want to be heard, which is a decision to stop sharing the
        // room's microphone rather than a mute to be argued with. The effect
        // below is what gives the microphone back.
        if (next.leaveGroup) {
            micBeforeGroup.current = true;
            leaveCombine();
            return;
        }
        // Heard by the one who pressed it, so a shortcut pressed with the call
        // behind another window is known to have landed.
        if (undeafened) sound("undeafen");
        else if (next.micOn !== micOnRef.current) sound(next.micOn ? "unmute" : "mute");
        micOnRef.current = next.micOn;
        setVoiceEnabled(next.micOn, "you");
        setMicOn(next.micOn);
        // Kept for the next room. Only a deliberate press is remembered:
        // deafening also silences the microphone, and coming back tomorrow
        // muted because you once put your headphones down is not what anybody
        // meant by it.
        setCallMuted(!next.micOn);
    }, [leaveCombine, say, setVoiceEnabled, sound]);

    /**
     * Turn the camera on or off.
     *
     * Off is unpublished rather than left running and disabled: with a server in
     * the middle, an unpublished track is one everybody stops being sent, and a
     * disabled one is a black rectangle the server still has to deliver. The
     * device itself stays open underneath, so coming back costs nothing.
     */
    const toggleCamera = useCallback(() => {
        // A stage's audience publishes nothing until a moderator invites them
        // to speak; the media server refuses it either way.
        if (forced.current.audience && !cameraOn) {
            toastRef.current.show({
                key: "call-moderated",
                title: moderationNotice("move-to-audience")
            });
            return;
        }
        const existing = camera.current;
        /**
         * A camera that is still there to turn back on.
         *
         * A `MediaStreamTrack` ends without anybody asking: a laptop lid, a USB
         * camera taken by another application, a device the operating system
         * reassigned. The track object stays, and it stays useless - `enabled`
         * accepts being set and nothing flows - so turning the camera off and on
         * again left the last frame frozen on screen and every further press did
         * nothing at all, because the branch below kept reusing the dead one.
         *
         * So it is checked rather than assumed, and a dead one is let go of and
         * reopened from the device.
         */
        const alive = existing && existing.readyState === "live" ? existing : null;
        if (existing && !alive) {
            existing.stop();
            camera.current = null;
            setHasCamera(false);
            // Whatever was being composited was being composited from that
            // camera. It is now a canvas drawing a frozen frame of a device that
            // has gone, which is worse than no background at all.
            void masked.current?.stop();
            masked.current = null;
            setCameraMask(null);
        }

        if (alive) {
            const next = !cameraOn;
            alive.enabled = next;
            setCameraOn(next);
            void (async () => {
                // A background chosen while the camera was off was never built
                // against anything. It is built now, before the first frame goes
                // anywhere, because the alternative is a second of the room on
                // its way to a call somebody turned a background on to keep it
                // out of.
                if (next && !masked.current) await startBackground();
                await publish(CAMERA, next ? outgoingCamera() : null);
                publishLocalPreview();
            })();
            return;
        }
        void navigator.mediaDevices
            // The camera this browser was told to prefer, and the size the rung
            // asks for - the same request `openMedia` makes on the way in. Asking
            // for the size alone opened whichever camera the browser felt like,
            // which on a machine with a webcam and a capture card is a coin toss.
            .getUserMedia({
                video: withCameraDevice(quality.cameraConstraints(levelNow("camera")))
            })
            .then(async (stream) => {
                const track = stream.getVideoTracks()[0] ?? null;
                camera.current = track;
                setHasCamera(track !== null);
                setCameraOn(track !== null);
                setCameraId(track?.getSettings().deviceId ?? null);
                setCameraFacing(track?.getSettings().facingMode ?? null);
                // Rebuilt against the camera that has just opened, before it is
                // published: this is the path a camera turned on mid-call takes,
                // and the background has to be on the first frame of it.
                await startBackground();
                await publish(CAMERA, outgoingCamera());
                publishLocalPreview();
                deviceBack("camera");
                void listDevices();
            })
            // What the browser actually said, rather than one sentence for all of
            // it: a permission that was refused, a camera another application is
            // holding and a camera that is not there send somebody to three
            // different places.
            .catch((caught) => sayDevice("camera", refused(caught, "camera")));
    }, [
        cameraOn,
        levelNow,
        listDevices,
        outgoingCamera,
        publish,
        publishLocalPreview,
        startBackground
    ]);

    /**
     * Share a screen, or stop.
     *
     * Its own publication beside the camera, rather than in place of it: the
     * server sends each subscriber only what they are watching, so a sharer's
     * face costs nothing to keep on and everybody can share at once.
     */
    /** Take the screen and its sound down together, however it ended. */
    const stopSharing = useCallback(() => {
        screen.current = null;
        shareAttempt.current += 1;
        shareReduced.current = false;
        setShareStarting(false);
        if (shareRepair.current.timer) clearTimeout(shareRepair.current.timer);
        shareRepair.current = { timer: null, attempt: 0 };
        screenAudio.current?.stop();
        screenAudio.current = null;
        void publish(SCREEN, null);
        void publish(SCREEN_AUDIO, null);
        publishLocalPreview();
        setSharing(false);
        setShareStill(false);
        setShareStalled(false);
        setShareAudioState({ has: false, on: true });
        shareAudioOn.current = true;
        sharingRef.current = false;
        sound("shareOff");
    }, [publish, publishLocalPreview, sound]);

    /**
     * Put the shared screen up again, cleanly, on the backoff in
     * `call-share-heal`.
     *
     * The publication is taken down and the same capture published again with
     * this hook's own options, and anything else of the source still on the
     * connection is swept by `publish`. Called after a reconnection - where
     * the client's own republish is what the server refused - and after a
     * publish that failed. One at a time: a repair already waiting is the one
     * that runs.
     */
    const healShare = useCallback(() => {
        const held = shareRepair.current;
        if (held.timer) return;
        const wait = shareHeal.republishDelay(held.attempt);
        if (wait === null) {
            console.error("call: the shared screen could not be put back up");
            failShareRef.current("publish");
            return;
        }
        held.timer = setTimeout(() => {
            held.timer = null;
            const track = screen.current;
            const current = room.current;
            if (!track || track.readyState !== "live") return;
            // Not connected now: the next reconnection starts this again.
            if (!current || current.state !== CONNECTED) return;
            const since = held.since;
            held.since = undefined;
            if (since !== undefined) {
                const sid = current.localParticipant.getTrackPublication(SCREEN)?.trackSid;
                if (!shareHeal.republishAfterReconnect(since, sid)) return;
            }
            held.attempt += 1;
            void publish(SCREEN, track, { again: true }).then((done) => {
                if (screen.current !== track) return;
                if (!done) {
                    healShareRef.current();
                    return;
                }
                held.attempt = 0;
                publishLocalPreview();
                watchShareMediaRef.current(track);
            });
        }, wait);
    }, [publish, publishLocalPreview]);
    healShareRef.current = healShare;

    /** Take a share that did not work down, and say why on screen. */
    const failShare = useCallback(
        (why: "capture" | "publish" | "noFrames" | "notReceived") => {
            screen.current?.stop();
            stopSharing();
            sayDevice("screen", words.current(`callRoom.shareFailed.${why}` as const));
        },
        [sayDevice, stopSharing]
    );
    failShareRef.current = failShare;

    /**
     * See that a published share reaches the server. One that does not is put
     * up again much smaller, and one that still does not is stopped with the
     * reason - never left on as a share nobody can see.
     */
    const watchShareMedia = useCallback(
        async (track: MediaStreamTrack): Promise<void> => {
            const attempt = shareAttempt.current;
            const stillIt = () =>
                attempt === shareAttempt.current &&
                screen.current === track &&
                track.readyState === "live" &&
                room.current?.state === CONNECTED;
            if (!stillIt()) return;
            const publication = room.current?.localParticipant.getTrackPublication(SCREEN);
            const sender = (publication?.track as EncodedTrack | undefined)?.sender;
            const media = await shareStart.shareMedia(sender);
            if (media === "received" || media === "unknown" || !stillIt()) return;
            // Replaced meanwhile: what was watched is not what is going out.
            const now = room.current?.localParticipant.getTrackPublication(SCREEN);
            if (now?.trackSid !== publication?.trackSid) return;
            console.error(`call: screen share step=media result=${media}`);
            if (shareReduced.current) {
                failShare(media === "no-frames" ? "noFrames" : "notReceived");
                return;
            }
            shareReduced.current = true;
            toastRef.current.show({
                key: "call-share-reduced",
                title: words.current("callRoom.shareReduced")
            });
            if (!(await publish(SCREEN, track, { again: true }))) {
                healShareRef.current();
                return;
            }
            watchShareMediaRef.current(track);
        },
        [failShare, publish]
    );
    watchShareMediaRef.current = (track) => void watchShareMedia(track);

    /**
     * Make a freshly picked screen the one being followed: what the encoder is
     * told it is looking at, and the browser's own "stop sharing" and
     * still-picture signals. Used for the first pick and every change after it.
     */
    const watchScreen = useCallback(
        (track: MediaStreamTrack, level: quality.CallLevel) => {
            // What the encoder is looking at, said out loud. Without it the
            // browser guesses from the track alone and guesses "motion",
            // which spends the whole allowance smoothing a page of text that
            // never moved.
            screenMoving.current = false;
            setScreenMotionShown(false);
            track.contentHint = quality.screenTuning(
                level,
                screenDegraded(level),
                screenMoving.current
            ).hint;
            // The browser's own "stop sharing" bar ends the track without
            // going through this hook, and the call has to notice.
            track.onended = () => {
                if (screen.current === track) stopSharing();
            };
            track.onmute = () => {
                if (screen.current === track) setShareStill(true);
            };
            track.onunmute = () => {
                if (screen.current === track) setShareStill(false);
            };
            setShareStill(track.muted);
            setShareStalled(false);
        },
        [screenDegraded, stopSharing]
    );

    /** Send the screen's sound or hold it back, as the share menu's box says. */
    const applyShareAudio = useCallback((on: boolean) => {
        const track = screenAudio.current;
        if (track) track.enabled = on;
        const publication = room.current?.localParticipant.getTrackPublication(SCREEN_AUDIO);
        if (publication?.track) {
            if (on) void publication.track.unmute().catch(() => undefined);
            else void publication.track.mute().catch(() => undefined);
        }
        setShareAudioState({ has: track !== null, on });
    }, []);

    /**
     * Tell the person sharing when the stream's sound carries the call, so
     * everybody watching would hear themselves - see `share-audio`. Said once
     * per pick, from what was actually opened.
     */
    const warnShareSound = useCallback(
        (audio: MediaStreamTrack | null, video: MediaStreamTrack | null) => {
            if (ownAudioOfTracks(audio, video) !== "included") return;
            void ownAudioCanBeLeftOut().then((can) =>
                toastRef.current.show({
                    key: "call-share-sound",
                    title: words.current(`callRoom.shareSoundHasCall.${can ? "app" : "system"}`)
                })
            );
        },
        []
    );

    const setShareAudio = useCallback(
        (on: boolean) => {
            shareAudioOn.current = on;
            applyShareAudio(on);
        },
        [applyShareAudio]
    );

    /**
     * Share something else without ending the share - see `swapScreen`.
     * Everybody watching keeps the stream; only what is in it changes.
     */
    const changeShare = useCallback(() => {
        const video = screen.current;
        if (!video) return;
        const level = levelNow("screen");
        setChangingShare(true);
        void swapScreen({
            current: { video, audio: screenAudio.current },
            open: () => openScreen(quality.screenConstraints(level)),
            // A share stopped while the picker was open is not started again
            // by the answer to it.
            publishVideo: async (track) => screen.current === video && publish(SCREEN, track),
            publishAudio: (track) => {
                // Held back from the first packet when the box is off.
                if (track) track.enabled = shareAudioOn.current;
                return publish(SCREEN_AUDIO, track);
            }
        })
            .then((result) => {
                if (result.kind === "failed") {
                    if (screen.current === video)
                        sayDevice("screen", refused(result.error, "screen"));
                    return;
                }
                if (result.kind === "kept") return;
                if (screen.current !== video) {
                    // Stopped while the new pick was going up: whatever of it
                    // reached the wire comes down with it.
                    result.tracks.video.stop();
                    result.tracks.audio?.stop();
                    void publish(SCREEN, null);
                    void publish(SCREEN_AUDIO, null);
                    return;
                }
                screen.current = result.tracks.video;
                screenAudio.current = result.tracks.audio;
                watchScreen(result.tracks.video, level);
                applyShareAudio(shareAudioOn.current);
                warnShareSound(result.tracks.audio, result.tracks.video);
                publishLocalPreview();
                deviceBack("screen");
            })
            .finally(() => setChangingShare(false));
    }, [applyShareAudio, levelNow, publish, publishLocalPreview, warnShareSound, watchScreen]);

    const toggleShare = useCallback(() => {
        if (screen.current) {
            screen.current.stop();
            stopSharing();
            return;
        }
        if (forced.current.audience) {
            toastRef.current.show({
                key: "call-moderated",
                title: moderationNotice("move-to-audience")
            });
            return;
        }
        // A second press while the first share is still being opened cancels
        // it: there is always a way back from a share that is taking long.
        if (shareOpening.current === shareAttempt.current) {
            stopSharing();
            return;
        }
        const level = levelNow("screen");
        const attempt = (shareAttempt.current += 1);
        const overtaken = () => attempt !== shareAttempt.current;
        const settled = () => {
            if (shareOpening.current === attempt) shareOpening.current = -1;
            if (!overtaken()) setShareStarting(false);
        };
        shareOpening.current = attempt;
        const connection = String(room.current?.localParticipant.connectionQuality ?? "");
        shareReduced.current = connection === "poor" || connection === "lost";
        setShareStarting(true);
        // Asked for with its sound where this browser has any to offer, and
        // without where it has not - see `openScreen`, which owns both the
        // asking and what is remembered about a browser that cannot.
        void openScreen(quality.screenConstraints(level))
            .then(async (stream) => {
                const track = stream.getVideoTracks()[0];
                const audio = stream.getAudioTracks()[0] ?? null;
                if (!track || overtaken()) {
                    track?.stop();
                    audio?.stop();
                    return;
                }
                watchScreen(track, level);
                screen.current = track;
                screenAudio.current = audio;
                const up = await publish(SCREEN, track);
                // Stopped while it was going up: whatever reached the server
                // comes down too.
                if (overtaken()) {
                    void publish(SCREEN, null);
                    return;
                }
                if (!up) healShareRef.current();
                if (audio) await publish(SCREEN_AUDIO, audio);
                if (overtaken()) {
                    void publish(SCREEN, null);
                    void publish(SCREEN_AUDIO, null);
                    return;
                }
                applyShareAudio(shareAudioOn.current);
                warnShareSound(audio, track);
                publishLocalPreview();
                setSharing(true);
                sharingRef.current = true;
                deviceBack("screen");
                sound("shareOn");
                if (up) watchShareMediaRef.current(track);
            })
            .catch((caught) => {
                if (overtaken()) return;
                if (caught instanceof shareStart.ShareStartError) {
                    // In the desktop app this line reaches `perf.log`.
                    console.error(`call: screen share step=${caught.step} ${caught.message}`);
                    sayDevice("screen", words.current("callRoom.shareFailed.capture"));
                    return;
                }
                // Canceling the picker is the ordinary way out of this dialog,
                // not a failure worth a line on the screen.
                if (isDenial(caught) || (caught as Error)?.name === "AbortError") return;
                // Anything else is a share that did not happen for a reason the
                // reader cannot see. Said out loud rather than swallowed: a
                // Share button that does nothing and says nothing is the one
                // failure nobody can act on.
                sayDevice("screen", refused(caught, "screen"));
            })
            .finally(settled);
    }, [
        applyShareAudio,
        levelNow,
        publish,
        publishLocalPreview,
        sound,
        stopSharing,
        warnShareSound,
        watchScreen
    ]);

    /**
     * Silence everybody, and yourself with them.
     *
     * Said out loud, because it is the one thing about somebody's controls the
     * media server cannot work out for itself: a deafened person publishes
     * exactly what an attentive one does.
     */
    const toggleDeafen = useCallback(() => {
        if (forced.current.serverDeafened) {
            toastRef.current.show({ key: "call-moderated", title: moderationNotice("deafen") });
            return;
        }
        // Undeafening gives back the microphone as it was before, and never to
        // a device that is quiet for a room: that one is silent because the
        // laptop next to it is carrying the call, and handing it a live
        // microphone here would put two of them in one room - the howl this
        // browser went quiet to stop.
        const next = pressDeafen(
            {
                micOn: micOnRef.current,
                deafened: deafenedRef.current,
                micBeforeDeafen: micBeforeDeafen.current
            },
            roleRef.current === "companion"
        );
        if (next.deafened !== deafenedRef.current) sound(next.deafened ? "deafen" : "undeafen");
        deafenedRef.current = next.deafened;
        micBeforeDeafen.current = next.micBeforeDeafen;
        setDeafened(next.deafened);
        // Undeafening under a moderator's mute gives nothing back: what the
        // microphone would have been is kept for when the mute is lifted.
        const micOnNow = next.micOn && !forced.current.serverMuted;
        if (forced.current.serverMuted) micBeforeForce.current = next.micOn;
        if (mic.current) {
            micOnRef.current = micOnNow;
            setVoiceEnabled(
                micOnNow,
                forced.current.serverMuted ? "moderator" : next.deafened ? "deafen" : "you"
            );
            setMicOn(micOnNow);
        }
        say({ [DEAFENED]: next.deafened ? "1" : "" });
    }, [say, setVoiceEnabled, sound]);

    /**
     * Mute and deafen, written down as the page is left mid-call, so a reload
     * walks back into the call the way the person left it - see
     * `call-voice-resume`. What a moderator imposed is not theirs to keep: the
     * seat is told again by the server, and lifting it gives back what they had.
     */
    useEffect(() => {
        if (!meetingId) return;
        const note = (event: PageTransitionEvent) => {
            if (event.persisted) return;
            const restriction = forced.current;
            const quiet = restriction.serverMuted || restriction.serverDeafened;
            rememberVoice(meetingId, {
                micOn: quiet ? micBeforeForce.current : micOnRef.current,
                deafened: restriction.serverDeafened
                    ? deafenedBeforeForce.current
                    : deafenedRef.current,
                micBeforeDeafen: micBeforeDeafen.current
            });
        };
        window.addEventListener("pagehide", note);
        return () => window.removeEventListener("pagehide", note);
    }, [meetingId]);

    /**
     * Swap one input for another, mid-call. Resolves whether it worked.
     *
     * `recovering` is the microphone being reopened after the browser took it
     * away: a failure is the caller's to report (it tries another device first),
     * and the device it lands on is not remembered as the person's choice. An
     * empty id asks for the system's default.
     */
    const chooseDevice = useCallback(
        (kind: "audio" | "video", deviceId: string, recovering = false): Promise<boolean> => {
            const constraints: MediaStreamConstraints =
                kind === "audio"
                    ? { audio: micConstraints(deviceId || undefined) }
                    : { video: quality.cameraConstraints(levelNow("camera"), deviceId) };
            return navigator.mediaDevices
                .getUserMedia(constraints)
                .then(async (stream) => {
                    const track =
                        kind === "audio" ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
                    if (!track) return false;
                    const previous = kind === "audio" ? mic.current : camera.current;
                    previous?.stop();
                    if (kind === "audio") {
                        // What the person asked for now, not what this callback
                        // was made with: a reopen after the device went away can
                        // run long after the render that made it.
                        track.enabled = !deafenedRef.current && micOnRef.current;
                        mic.current = track;
                        // The gate and the watch below follow this; a swap that
                        // did not say so left them on a stopped device.
                        setMicTrack(track);
                        setMicrophoneId(track.getSettings().deviceId ?? (deviceId || null));
                        // Remembered for this browser, so the next call and the
                        // next voice message use the microphone somebody went to
                        // the trouble of picking.
                        if (!recovering && deviceId) setMicDevice(deviceId);
                        // Rebuilt against the new device: the old graph was
                        // reading from the track just stopped.
                        await startFilter();
                        await publish(MICROPHONE, outgoingMic());
                        settleMic();
                    } else {
                        track.enabled = cameraOn;
                        camera.current = track;
                        setCameraId(deviceId);
                        setCameraFacing(track.getSettings().facingMode ?? null);
                        // Rebuilt against the new device: the old canvas was
                        // compositing the camera that has just been stopped.
                        await startBackground();
                        // The screen is its own publication, so a camera swap
                        // never touches it: picking a different camera is not a
                        // decision to stop sharing.
                        if (cameraOn) await publish(CAMERA, outgoingCamera());
                    }
                    publishLocalPreview();
                    deviceBack(kind === "audio" ? "microphone" : "camera");
                    return true;
                })
                .catch(() => {
                    if (!recovering) {
                        sayDevice(
                            kind === "audio" ? "microphone" : "camera",
                            words.current("callNotices.deviceNotOpened")
                        );
                    }
                    return false;
                });
        },
        [
            cameraOn,
            levelNow,
            outgoingCamera,
            outgoingMic,
            publish,
            publishLocalPreview,
            startBackground,
            startFilter
        ]
    );

    useEffect(() => {
        reopen.current = chooseDevice;
    }, [chooseDevice]);

    const chooseMicrophone = useCallback(
        (deviceId: string) => void chooseDevice("audio", deviceId),
        [chooseDevice]
    );
    const chooseCamera = useCallback(
        (deviceId: string) => void chooseDevice("video", deviceId),
        [chooseDevice]
    );

    /**
     * Get the microphone back when the browser or the system took it away - see
     * `mic-watch`. The same device if it is still there, the default one if not,
     * and said in the call either way: a silent mute is the failure this exists
     * for. What the person asked for is kept - somebody muted stays muted on the
     * new device, somebody talking is heard again.
     */
    const recovering = useRef(false);
    const recoverDevice = useCallback(
        (trouble: MicTrouble) => {
            const lost = mic.current;
            if (!lost || recovering.current || !room.current) return;
            recovering.current = true;
            console.warn("call: the microphone was taken away -", trouble);
            void reacquireMic(lost.getSettings().deviceId, (id) => chooseDevice("audio", id, true))
                .then((outcome) => {
                    toastRef.current.show({
                        key: "call-mic-recovered",
                        title: words.current(RECOVERED_NOTICE[outcome])
                    });
                    if (outcome !== "lost") return;
                    // Nothing could be opened. Shown as off, with the reason,
                    // rather than as a live button over a dead device; pressing
                    // unmute tries again.
                    lost.stop();
                    micOnRef.current = false;
                    setVoiceEnabled(false, "device-lost");
                    setMicOn(false);
                })
                .finally(() => {
                    recovering.current = false;
                });
        },
        [chooseDevice, setVoiceEnabled]
    );

    useEffect(() => {
        if (!micTrack) return;
        return watchMic(micTrack, (trouble) => {
            if (mic.current === micTrack) recoverDevice(trouble);
        });
    }, [micTrack, recoverDevice]);

    // The filter going quiet under a live microphone: the published track is
    // unmuted, so everybody sees the person as on, and carries nothing. Its
    // clock can keep running while it does (which the stall watch cannot see),
    // so what goes out is compared with what comes in, and a voice swallowed
    // for a few seconds rebuilds the filter - and on a second time, sends the
    // microphone without it. Both measured on copies, so a mute is not read as
    // a fault: a disabled track is skipped, not measured.
    useEffect(() => {
        if (!micTrack || !filteredTrack) return;
        const copies: MediaStreamTrack[] = [];
        const copy = (track: MediaStreamTrack): MediaStreamTrack | null => {
            try {
                const made = track.clone();
                made.enabled = true;
                copies.push(made);
                return made;
            } catch {
                return null;
            }
        };
        const rawCopy = copy(micTrack);
        const sentCopy = copy(filteredTrack);
        const raw = rawCopy ? measureVoice(rawCopy) : null;
        const sent = sentCopy ? measureVoice(sentCopy) : null;
        let misses = 0;
        const timer =
            raw && sent
                ? setInterval(() => {
                      if (!micTrack.enabled || !filteredTrack.enabled) {
                          misses = 0;
                          return;
                      }
                      if (!swallowedVoice(raw.read(), sent.peak())) {
                          misses = 0;
                          return;
                      }
                      misses += 1;
                      if (misses < SILENT_OUTPUT_CHECKS) return;
                      misses = 0;
                      console.warn("call: the noise filter is sending silence; rebuilding it");
                      recoverMic.current?.();
                  }, OUTPUT_CHECK_MS)
                : null;
        return () => {
            if (timer) clearInterval(timer);
            raw?.stop();
            sent?.stop();
            for (const made of copies) made.stop();
        };
    }, [micTrack, filteredTrack]);

    // A device unplugged does not always end its track first, so the list of
    // inputs is asked as well whenever it changes.
    useEffect(() => {
        const devices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
        if (!micTrack || !devices?.addEventListener) return;
        const check = () => {
            void devices
                .enumerateDevices()
                .then((list) => {
                    if (mic.current !== micTrack) return;
                    if (deviceGone(micTrack.getSettings().deviceId, list)) recoverDevice("ended");
                })
                .catch(() => undefined);
        };
        devices.addEventListener("devicechange", check);
        return () => devices.removeEventListener("devicechange", check);
    }, [micTrack, recoverDevice]);

    /**
     * Change how much is done to the microphone, mid-call.
     *
     * The device is never reopened: the browser's three processors move on the
     * track that is already open, and the model is a graph built beside it. What
     * is published is then swapped, which nobody else notices.
     */
    const [cleanMic, rememberCleanMic] = useMicCleanup();
    const setCleanMic = useCallback(
        (level: MicFilter) => {
            rememberCleanMic(level);
            void (async () => {
                await startFilter();
                await publish(MICROPHONE, outgoingMic());
                settleMic();
                publishLocalPreview();
            })();
        },
        [outgoingMic, publish, publishLocalPreview, rememberCleanMic, startFilter]
    );

    /**
     * Get this person heard again when their filter stops making sound.
     *
     * Rebuilt once, which is what leaving and rejoining the call used to do. A
     * second stall soon after is a machine that cannot keep the model running -
     * a game holding every core, say - and the raw microphone goes out instead:
     * a voice without noise suppression is a voice, and a filter that keeps
     * stopping is silence.
     */
    useEffect(() => {
        recoverMic.current = () => {
            const now = Date.now();
            const again = now - lastStall.current < STALL_FALLBACK_MS;
            lastStall.current = now;
            void (async () => {
                if (again) {
                    filterRound.current += 1;
                    await filtered.current?.stop();
                    filtered.current = null;
                    setMicFilter(null);
                    setFilteredTrack(null);
                    // Said, because it changes how they sound and they did not
                    // ask for it.
                    console.warn(
                        "call: the noise filter kept stopping; sending the microphone without it"
                    );
                    toastRef.current.show({
                        key: "call-filter-dropped",
                        title: words.current("callRoom.micFilterDropped")
                    });
                } else if (!(await startFilter())) {
                    return;
                }
                if (room.current?.state !== CONNECTED) return;
                await publish(MICROPHONE, outgoingMic());
                settleMic();
                publishLocalPreview();
            })();
        };
        return () => {
            recoverMic.current = null;
        };
    }, [outgoingMic, publish, publishLocalPreview, settleMic, startFilter]);

    /**
     * The microphone volume, followed during the call.
     *
     * It used to be read once, when the graph was built, so somebody told they
     * were quiet moved the slider - in the call's own menu or on the devices
     * screen - and nothing changed until the next call. A running graph takes
     * the new level as it is; a microphone with no graph yet (no model, volume
     * untouched) gets one, which is a swap of the published track like a change
     * of the noise setting.
     */
    const [volumeNow] = useMicGain();
    const volumeSeen = useRef(volumeNow);
    const volumeBuilding = useRef(false);
    useEffect(() => {
        if (volumeSeen.current === volumeNow) return;
        volumeSeen.current = volumeNow;
        const running = filtered.current;
        if (running) {
            running.setGain(volumeNow);
            return;
        }
        if (volumeBuilding.current) return;
        // Before the call has a microphone up, the graph built while joining
        // reads the setting for itself.
        if (!mic.current || room.current?.state !== CONNECTED) return;
        volumeBuilding.current = true;
        void (async () => {
            try {
                if (!(await startFilter())) return;
                filtered.current?.setGain(volumeSeen.current);
                await publish(MICROPHONE, outgoingMic());
                settleMic();
                publishLocalPreview();
            } finally {
                volumeBuilding.current = false;
            }
        })();
    }, [outgoingMic, publish, publishLocalPreview, settleMic, startFilter, volumeNow]);

    /**
     * The browser's gain control and the bypass, followed during the call too.
     * Both are constraints on the open track, so nothing is republished.
     */
    const [voiceNow] = useVoiceSettings();
    useEffect(() => {
        void applyMicCleanup(mic.current);
    }, [voiceNow.autoGainControl, voiceNow.bypassProcessing]);

    /**
     * Change what is drawn behind the camera, mid-call.
     *
     * The camera is never reopened and nothing is renegotiated: the canvas is
     * rebuilt beside the device, and what is published is then swapped for it.
     * The first time somebody turns one on this takes as long as the model takes
     * to arrive, which is why it is not awaited by anything on screen - the menu
     * closes, the call carries on, and the background appears when it is ready.
     */
    const {
        background,
        image: backdrop,
        choose: rememberBackground,
        chooseScene,
        pickImage
    } = useCameraBackground();

    /** Light, color and framing: the rest of what is done to the camera. */
    const { look, change: rememberLook } = useCameraLook();

    const swapBackground = useCallback(async () => {
        await startBackground();
        if (cameraOn) await publish(CAMERA, outgoingCamera());
        publishLocalPreview();
    }, [cameraOn, outgoingCamera, publish, publishLocalPreview, startBackground]);

    const setBackground = useCallback(
        (next: CameraBackground) => {
            rememberBackground(next);
            void swapBackground();
        },
        [rememberBackground, swapBackground]
    );

    const setLook = useCallback(
        (patch: Partial<CameraLook>) => {
            rememberLook(patch);
            void swapBackground();
        },
        [rememberLook, swapBackground]
    );

    /** Take a picture from this machine, keep it, and put it behind the camera.
     *  Awaited by the caller, which is the half that can fail in a way somebody
     *  has to be told about - a file that is not an image. */
    const pickBackground = useCallback(
        async (file: File) => {
            await pickImage(file);
            await swapBackground();
        },
        [pickImage, swapBackground]
    );

    /** One of the pictures Polaris ships. Nothing can fail here - the file is
     *  already on this origin - so it is not awaited by anything. */
    const chooseBackgroundScene = useCallback(
        (scene: BackgroundScene) => {
            chooseScene(scene);
            void swapBackground();
        },
        [chooseScene, swapBackground]
    );

    /**
     * Follow a background chosen somewhere that is not this call.
     *
     * The setting lives in the browser rather than in the call - the Voice &
     * Video screen writes it, and so does another tab - and a call that kept
     * drawing whatever it joined with would make that screen a preview of
     * something that is not happening.
     *
     * Guarded by what the hook has already acted on rather than by what is
     * running: a background that failed to build leaves nothing running, and
     * comparing against that would rebuild it on every render for as long as
     * the call lasted, downloading the model each time.
     */
    useEffect(() => {
        if (maskApplied.current === null || maskApplied.current === effectsKey(background, look))
            return;
        void swapBackground();
    }, [background, look, swapBackground]);

    /**
     * Move the quality bar, mid-call.
     *
     * Two things happen and they are not the same thing. The device is retuned,
     * which changes the picture being captured and nothing else - no
     * renegotiation, no gap. Then the publication is put up again, because the
     * allowance the encoder was given is fixed at publish time and a bar moved
     * to "Highest" that quietly kept the old ceiling would be a setting that
     * does nothing.
     *
     * Choosing a rung by hand also resets the automatic walk. Somebody who
     * turns automatic back on later should get a fresh look at their line rather
     * than the rung it had drifted to before they overrode it.
     */
    const changeQuality = useCallback(
        (which: "camera" | "screen", value: quality.CallQuality) => {
            if (which === "camera") {
                // Stored through the module rather than through the hook's own
                // setter, so this callback does not depend on an object the hook
                // rebuilds every render. The hook hears the same announcement
                // every other tab does and catches up with it.
                quality.setCameraQuality(value);
                autoCamera.current = quality.startAuto(quality.CAMERA_LADDER);
            } else {
                quality.setScreenQuality(value);
                autoScreen.current = quality.startAuto(quality.SCREEN_LADDER);
            }
            const level = quality.levelOf(
                value,
                which === "camera" ? autoCamera.current.level : autoScreen.current.level
            );
            if (which === "camera") setCameraLevel(level);
            else setScreenLevel(level);

            void (async () => {
                if (which === "camera") {
                    await quality.retune(
                        camera.current,
                        quality.cameraConstraints(level, undefined, camera.current?.getSettings())
                    );
                    if (cameraOn && camera.current) {
                        // The canvas follows the camera's new size by itself -
                        // it reads it on every frame - so the background never
                        // has to be rebuilt for this.
                        await publish(CAMERA, outgoingCamera(), { again: true });
                    }
                } else {
                    await quality.retune(
                        screen.current,
                        quality.screenConstraints(
                            level,
                            screen.current?.getSettings(),
                            screenSource(screen.current),
                            screenMotion()
                        )
                    );
                    if (screen.current) {
                        const tuning = quality.screenTuning(
                            level,
                            screenDegraded(level),
                            screenMoving.current
                        );
                        screen.current.contentHint = tuning.hint;
                        // In place where the browser allows it, so nobody
                        // watching sees the share drop and come back; published
                        // again only where it does not.
                        const published = room.current?.localParticipant.getTrackPublication(SCREEN)
                            ?.track as EncodedTrack | undefined;
                        const live = await retuneScreenEncoding(
                            published,
                            quality.screenEncoding(level, screenMotion()),
                            tuning.preference
                        );
                        if (!live) await publish(SCREEN, screen.current, { again: true });
                    }
                }
                publishLocalPreview();
            })();
        },
        [cameraOn, outgoingCamera, publish, publishLocalPreview, screenDegraded, screenMotion]
    );

    const setCameraQuality = useCallback(
        (value: quality.CallQuality) => changeQuality("camera", value),
        [changeQuality]
    );
    /**
     * A rung of the screen ladder, picked by hand or left to auto, replaces a
     * frame rate and resolution chosen for the stream: the two are one choice.
     */
    const chosenShape = useStreamPrefs().shape;
    const shapeKey = chosenShape ? `${chosenShape.frameRate}@${chosenShape.resolution}` : "";
    const shapeSeen = useRef(shapeKey);
    const setScreenQuality = useCallback(
        (value: quality.CallQuality) => {
            shapeSeen.current = "";
            setStreamPrefs({ shape: null });
            changeQuality("screen", value);
        },
        [changeQuality]
    );

    // A frame rate or resolution chosen from the picker or a menu goes out on
    // the screen already being shared, through the same path as a rung.
    useEffect(() => {
        if (shapeSeen.current === shapeKey) return;
        shapeSeen.current = shapeKey;
        if (screen.current) changeQuality("screen", quality.screenQuality());
        else settleLevels();
    }, [shapeKey, changeQuality, settleLevels]);

    /**
     * What the encoder says about one of the two pictures going out.
     *
     * The connection alone was never enough to be greedy on. It notices packets
     * going missing, which is late; the encoder knows it is being held back
     * while it is happening, and knows which of the two things is holding it -
     * this machine, or this line. That is what lets automatic ask for the top
     * rung and simply listen, rather than settling for the middle and never
     * finding out what the line could have carried.
     *
     * Read through the publication rather than the raw track, because it is the
     * publication that has a sender behind it. Nothing here is required to
     * answer: a browser that does not report the reason, or a picture that is
     * not currently published, comes back as no evidence rather than as bad
     * news.
     */
    const senderHealth = useCallback(
        async (
            source: Track.Source,
            connection: string,
            countFrames: boolean,
            uplink: quality.Uplink
        ): Promise<quality.CallHealth> => {
            const publication = room.current?.localParticipant.getTrackPublication(source);
            const sender = publication?.track as
                | {
                      getSenderStats?: () => Promise<
                          {
                              qualityLimitationReason?: string;
                              framesPerSecond?: number;
                              frameHeight?: number;
                          }[]
                      >;
                  }
                | undefined;
            const stats = await sender?.getSenderStats?.().catch(() => undefined);
            return quality.senderHealthFrom(
                stats,
                connection,
                countFrames,
                uplink,
                pressure.machineStrained()
            );
        },
        []
    );

    /**
     * The round trip and the send estimate of this browser's connection, off
     * the first published track whose report carries them. Every publication
     * rides the same connection, so any of them answers for all. Nothing
     * published, or a browser that reports neither, is no evidence.
     */
    const uplinkNow = useCallback(async (): Promise<quality.Uplink> => {
        const local = room.current?.localParticipant;
        if (!local) return {};
        for (const publication of local.trackPublications.values()) {
            const track = publication.track as
                { getRTCStatsReport?: () => Promise<RTCStatsReport | undefined> } | undefined;
            const report = await track?.getRTCStatsReport?.().catch(() => undefined);
            if (!report) continue;
            const uplink = quality.uplinkFrom(report.values() as Iterable<quality.UplinkStatEntry>);
            if (uplink.rtt !== undefined || uplink.available !== undefined) return uplink;
        }
        return {};
    }, []);

    // Whether the machine is short of processor, and whether this browser's
    // line is losing the call's sound, watched for as long as a call is open:
    // the walk above reads the first, the tiles both - see `call-pressure`.
    useEffect(() => {
        if (!meetingId) return;
        const unwatch = pressure.watchPressure(() => undefined);
        let before: pressure.AudioIn | null = null;
        let stopped = false;
        const sample = async () => {
            const current = room.current;
            if (!current) return;
            const entries: pressure.AudioInStatEntry[] = [];
            for (const participant of current.remoteParticipants.values()) {
                for (const publication of participant.audioTrackPublications.values()) {
                    const track = publication.track as
                        | { getRTCStatsReport?: () => Promise<RTCStatsReport | undefined> }
                        | undefined;
                    const report = await track?.getRTCStatsReport?.().catch(() => undefined);
                    if (report)
                        entries.push(...(report.values() as Iterable<pressure.AudioInStatEntry>));
                }
            }
            if (stopped) return;
            const now = pressure.audioInFrom(entries);
            // A voice leaving takes its totals with it; that is a new start,
            // not negative loss.
            if (before && now.received >= before.received && now.samples >= before.samples) {
                pressure.reportLink(pressure.audioLinkTroubled(before, now));
            }
            before = now;
        };
        const timer = setInterval(() => void sample(), AUDIO_CHECK_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
            unwatch();
        };
    }, [meetingId]);

    /**
     * Follow the picture, while nobody has taken the wheel.
     *
     * Polled rather than driven by the client's own quality event, and that is
     * the point of it: the event fires when the reading *changes*, so a line
     * that went bad once and has been quietly excellent for ten minutes since
     * says nothing at all - and a call that dropped a rung during that one bad
     * minute would sit there for the rest of the hour.
     *
     * The picture is retuned and nothing is republished. A wobble in the wifi
     * must not cost everybody in the room a black rectangle, and it does not
     * need to: the allowance is a ceiling, and a smaller picture spends less of
     * it without being told to.
     *
     * Rescheduled rather than a fixed interval, because the first readings of a
     * call matter more than the rest: auto opens at the top rung, so a line that
     * cannot carry it is stuttering until the walk down finishes. Those come
     * quickly - see `DRIFT_SETTLING_MS` - and the ordinary cadence takes over
     * once the call has had a chance to find its level.
     */
    useEffect(() => {
        if (!meetingId) return;
        // What is stored, before the first reading: a call opened at a rung
        // somebody chose should say so rather than showing the default for a
        // quarter of a minute.
        settleLevels();
        let timer: ReturnType<typeof setTimeout>;
        // Readings actually taken, not ticks: a call still connecting must not
        // spend the settling window on nothing.
        let taken = 0;
        function again() {
            timer = setTimeout(
                read,
                taken < quality.DRIFT_SETTLING_READS
                    ? quality.DRIFT_SETTLING_MS
                    : quality.DRIFT_EVERY_MS
            );
        }
        function read() {
            const current = room.current;
            if (!current || current.state !== CONNECTED) {
                again();
                return;
            }
            const connection = String(current.localParticipant.connectionQuality ?? "unknown");
            taken += 1;
            again();

            void (async () => {
                let moved = false;
                const uplink = await uplinkNow();
                if (quality.cameraQuality() === "auto") {
                    // Frames counted here and not below: a camera always has
                    // some, and a screen nobody is touching has almost none
                    // because there is no new picture to send.
                    const health = await senderHealth(CAMERA, connection, true, uplink);
                    const next = quality.driftAuto(
                        autoCamera.current,
                        health,
                        quality.CAMERA_LADDER
                    );
                    if (next.level !== autoCamera.current.level) {
                        moved = true;
                        void quality.retune(
                            camera.current,
                            quality.cameraConstraints(
                                next.level,
                                undefined,
                                camera.current?.getSettings()
                            )
                        );
                    }
                    autoCamera.current = next;
                }
                // A frame rate and resolution somebody chose stay as chosen.
                if (quality.screenQuality() === "auto" && !streamShape()) {
                    const health = {
                        ...(await senderHealth(SCREEN, connection, false, uplink)),
                        stalled: screenStalled.current
                    };
                    // A share seen moving walks the ladder that keeps its
                    // frames and gives up size - see `SCREEN_MOTION_LADDER`.
                    const moving = screenMotion();
                    const next = quality.driftAuto(
                        autoScreen.current,
                        health,
                        quality.screenLadder(moving)
                    );
                    if (next.level !== autoScreen.current.level) {
                        moved = true;
                        void quality.retune(
                            screen.current,
                            quality.screenConstraints(
                                next.level,
                                screen.current?.getSettings(),
                                screenSource(screen.current),
                                moving
                            )
                        );
                        // Held sharp once it has had to come down, and given the
                        // new allowance in place - never republished from here.
                        const tuning = quality.screenTuning(
                            next.level,
                            screenDegraded(next.level),
                            screenMoving.current
                        );
                        if (screen.current) screen.current.contentHint = tuning.hint;
                        void retuneScreenEncoding(
                            current.localParticipant.getTrackPublication(SCREEN)?.track as
                                EncodedTrack | undefined,
                            quality.screenEncoding(next.level, moving),
                            tuning.preference
                        );
                    }
                    autoScreen.current = next;
                }
                if (moved) settleLevels();
            })();
        }
        again();
        return () => clearTimeout(timer);
    }, [meetingId, screenDegraded, screenMotion, senderHealth, settleLevels, uplinkNow]);

    /**
     * A shared game that freezes, caught and let move.
     *
     * A shared screen is held at its full size so text stays sharp, and a game
     * held there overshoots its allowance on every frame: the encoder drops
     * nearly all of them and the share freezes, while the browser reports no
     * limitation at all (BUG-0161). So the frames captured and the frames
     * encoded are compared every couple of seconds; a share encoding a sliver
     * of what it captures is retuned in place for motion - it keeps its
     * frames and gives up size - and stays that way until the next pick.
     */
    useEffect(() => {
        if (!meetingId) return;
        let before: quality.ScreenFrames | null = null;
        let watched: MediaStreamTrack | null = null;
        let since = 0;
        let streak = 0;
        let lineStreak = 0;
        let busy = false;
        const timer = setInterval(() => {
            const track = screen.current;
            const current = room.current;
            if (busy || !track || !current || current.state !== CONNECTED) return;
            if (track !== watched) {
                watched = track;
                before = null;
                since = Date.now();
                streak = 0;
                lineStreak = 0;
                screenStalled.current = false;
            }
            const level = levelNow("screen");
            // The motion check below only applies to a share not yet seen
            // moving and on a rung that asks for frames; the line check
            // (`screenLineStarved`) applies to every share, whatever it shows.
            const judgeMotion =
                !screenMoving.current && quality.screenRung(level).frameRate >= STARVED_RUNG_FPS;
            const published = current.localParticipant.getTrackPublication(SCREEN)?.track as
                | (EncodedTrack & { getRTCStatsReport?: () => Promise<RTCStatsReport | undefined> })
                | undefined;
            busy = true;
            void (async () => {
                try {
                    const report = await published?.getRTCStatsReport?.().catch(() => undefined);
                    const after = quality.screenFramesFrom(
                        report?.values() as Iterable<quality.FrameStatEntry> | undefined,
                        Date.now()
                    );
                    const settled = Date.now() - since >= STARVED_AFTER_MS;
                    const starved = judgeMotion && settled && quality.screenStarved(before, after);
                    // A share the line cannot carry at its size gets smaller
                    // (auto reads this as trouble on the line); it is never
                    // taken for a game, whose answer would keep its frames.
                    lineStreak =
                        settled && quality.screenLineStarved(before, after) ? lineStreak + 1 : 0;
                    screenStalled.current = lineStreak >= STARVED_READINGS;
                    before = after;
                    streak = starved ? streak + 1 : 0;
                    if (streak < STARVED_READINGS || screen.current !== track) return;
                    screenMoving.current = true;
                    const tuning = quality.screenTuning(level, screenDegraded(level), true);
                    track.contentHint = tuning.hint;
                    // On auto the share moves onto the moving ladder at the
                    // same rung: its frame rate comes back up if auto had
                    // taken it down, and only size is given up from here.
                    const moving = screenMotion();
                    if (moving) {
                        await quality.retune(
                            track,
                            quality.screenConstraints(
                                level,
                                track.getSettings(),
                                screenSource(track),
                                true
                            )
                        );
                    }
                    await retuneScreenEncoding(
                        published,
                        quality.screenEncoding(level, moving),
                        tuning.preference
                    );
                    settleLevels();
                } finally {
                    busy = false;
                }
            })();
        }, STARVED_EVERY_MS);
        return () => clearInterval(timer);
    }, [meetingId, levelNow, screenDegraded, screenMotion, settleLevels]);

    /** Tell the room whenever the share is paused or resumes - see
     *  `call-share-pause`. An empty value takes it back. */
    useEffect(() => {
        if (!meetingId) return;
        say({ [sharePause.SHARE_PAUSED]: sharePausedNow ? "1" : "" });
    }, [meetingId, say, sharePausedNow]);

    /**
     * This browser's own shared screen, read from the sender every few seconds
     * for the two things only the sharer can see.
     *
     * A window whose captured frames have stood still is minimized or hidden:
     * the sharer is told, and so is everybody watching (`call-share-pause`). A
     * capture that is moving while not one frame has gone out is a blank share
     * for every viewer, and is put up again (`watchSend` in `call-share-heal`).
     */
    useEffect(() => {
        if (!meetingId) return;
        let watched: MediaStreamTrack | null = null;
        let capture: sharePause.CaptureWatch | undefined;
        let send: shareHeal.SendWatch | undefined;
        let sample: shareHeal.ShareSample | undefined;
        let busy = false;
        const timer = setInterval(() => {
            const track = screen.current;
            const current = room.current;
            if (busy || !track || !current || current.state !== CONNECTED) return;
            if (track !== watched) {
                watched = track;
                capture = undefined;
                send = undefined;
                sample = undefined;
            }
            const publication = current.localParticipant.getTrackPublication(SCREEN);
            const published = publication?.track as
                | (EncodedTrack & {
                      mediaStreamTrack?: MediaStreamTrack;
                      getRTCStatsReport?: () => Promise<RTCStatsReport | undefined>;
                  })
                | undefined;
            const sid = publication?.trackSid;
            if (!sid || !published || published.mediaStreamTrack !== track) return;
            busy = true;
            void (async () => {
                try {
                    const report = await published.getRTCStatsReport?.().catch(() => undefined);
                    if (screen.current !== track) return;
                    const counts = shareHeal.shareCountsFrom(
                        report?.values() as Iterable<shareHeal.SendStatEntry> | undefined
                    );
                    if (!counts) return;
                    const at = Date.now();
                    const surface = (track.getSettings() as { displaySurface?: string })
                        .displaySurface;
                    capture = sharePause.watchCapture(capture, { frames: counts.captured, at });
                    setShareStalled(
                        sharePause.sharePaused({
                            muted: false,
                            surface,
                            width: counts.width,
                            watch: capture,
                            at
                        })
                    );
                    const step = shareHeal.watchSend(send, {
                        sid,
                        captured: counts.captured,
                        sent: counts.sent,
                        at
                    });
                    send = step.watch;
                    // Where a picture that freezes for viewers stalls is only
                    // visible from here, so it is written down now and then.
                    if (!sample) sample = { ...counts, at };
                    else if (at - sample.at >= shareHeal.SHARE_HEALTH_EVERY_MS) {
                        const health = shareHeal.shareHealth(sample, { ...counts, at }, surface);
                        sample = { ...counts, at };
                        if (health) {
                            const detail = {
                                surface,
                                width: counts.width,
                                capturedFps: Math.round(health.capturedFps),
                                sentFps: Math.round(health.sentFps),
                                limitation: counts.limitation ?? "none"
                            };
                            if (health.trouble)
                                console.warn("call: share health", health.trouble, detail);
                            else console.info("call: share health", detail);
                        }
                    }
                    if (step.republish) {
                        console.warn(
                            "call: the shared screen is captured but not sent; putting it up again"
                        );
                        healShareRef.current();
                    }
                } finally {
                    busy = false;
                }
            })();
        }, SHARE_LOOK_MS);
        return () => clearInterval(timer);
    }, [meetingId]);

    /**
     * The figures of every shared screen this browser sends or watches, sent to
     * the server's log while the share is up - see `call-share-report`.
     */
    useEffect(() => {
        if (!meetingId) return;
        const id = meetingId;
        const totals = new Map<string, shareReport.ShareTotals>();
        type Reported = { getRTCStatsReport?: () => Promise<RTCStatsReport | undefined> };
        async function send(
            key: string,
            role: shareReport.ShareReport["role"],
            track: Reported
        ): Promise<void> {
            const stats = await track.getRTCStatsReport?.().catch(() => undefined);
            if (!stats) return;
            const next = shareReport.shareReportFrom(
                id,
                role,
                stats.values() as Iterable<shareReport.ShareStatEntry>,
                totals.get(key),
                Date.now()
            );
            totals.set(key, next.totals);
            // A report that does not arrive costs its line and nothing else.
            if (next.report) await callRequests.reportShare(next.report).catch(() => undefined);
        }
        const timer = setInterval(() => {
            const current = room.current;
            if (!current || current.state !== CONNECTED) return;
            const own = current.localParticipant.getTrackPublication(SCREEN);
            if (own?.track) void send(own.trackSid, "sharer", own.track as Reported);
            for (const person of current.remoteParticipants.values()) {
                const publication = person.getTrackPublication(SCREEN);
                if (publication?.track && publication.track.attachedElements.length > 0)
                    void send(publication.trackSid, "viewer", publication.track as Reported);
            }
        }, shareReport.SHARE_REPORT_EVERY_MS);
        return () => clearInterval(timer);
    }, [meetingId]);

    /**
     * Somebody else's screen that never arrives, taken again.
     *
     * Every few seconds each shared screen this browser is subscribed to and
     * showing is asked how many frames it has decoded; one that has decoded
     * none for a while - or that keeps receiving frames it cannot decode, a
     * picture stuck mid-stream - is let go of and taken again, a few times, and
     * only then is the viewer told - see `call-share-heal` for what counts. A screen not
     * on show is not judged: the server is right to send it nothing.
     */
    useEffect(() => {
        if (!meetingId) return;
        const watches = new Map<string, shareHeal.ShareWatch>();
        let stopped = false;
        async function look(): Promise<void> {
            const current = room.current;
            if (!current || current.state !== CONNECTED) return;
            const at = Date.now();
            const present = new Set<string>();
            for (const person of current.remoteParticipants.values()) {
                const publication = person.getTrackPublication(SCREEN);
                if (!publication) continue;
                const sid = publication.trackSid;
                present.add(sid);
                // Mid-resubscription, or deliberately not on show: neither is
                // judged, and the clock starts again when it is back.
                if (!publication.isSubscribed || !publication.track) continue;
                // Not on show: switched off, muted, drawn nowhere, or paused by
                // the server - which is what a tile out of sight is under the
                // adaptive stream, and is the server being right.
                if (
                    !publication.isEnabled ||
                    publication.isMuted ||
                    // Paused by the sharer's own window: nothing is coming,
                    // and taking it again would not change that.
                    sharePause.sharePausedOf(person.attributes) ||
                    publication.track.attachedElements.length === 0 ||
                    String(publication.track.streamState) !== "active"
                ) {
                    // The clock stops; the tries already spent are kept, so a
                    // tile that blinks out of sight cannot reset the budget.
                    const held = watches.get(sid);
                    if (held) watches.set(sid, { ...held, since: at, stuckSince: null });
                    continue;
                }
                const receiver = publication.track as {
                    getReceiverStats?: () => Promise<
                        { framesDecoded?: number; framesReceived?: number } | undefined
                    >;
                };
                const stats = await receiver.getReceiverStats?.().catch(() => undefined);
                if (stopped) return;
                const { watch, verdict } = shareHeal.watchShare(watches.get(sid), {
                    sid,
                    frames: stats?.framesDecoded,
                    received: stats?.framesReceived,
                    at
                });
                watches.set(sid, watch);
                if (verdict === "resubscribe") {
                    console.info("call: a shared screen is not decoding; taking it again", sid, {
                        decoded: watch.frames,
                        received: watch.received,
                        tries: watch.tries
                    });
                    const remote = publication as { setSubscribed?: (on: boolean) => void };
                    remote.setSubscribed?.(false);
                    setTimeout(() => {
                        if (!stopped && room.current === current) remote.setSubscribed?.(true);
                    }, SHARE_RESUBSCRIBE_GAP_MS);
                } else if (verdict === "give-up") {
                    console.warn("call: a shared screen is not arriving", sid);
                    toastRef.current.show({
                        key: `call-share-stalled-${sid}`,
                        title: words.current("callRoom.shareNotArriving", {
                            name: person.name || person.identity
                        })
                    });
                }
            }
            for (const sid of [...watches.keys()]) if (!present.has(sid)) watches.delete(sid);
        }
        const timer = setInterval(() => void look(), SHARE_LOOK_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }, [meetingId]);

    /**
     * What the sampler is looking at, refreshed on every render.
     *
     * Written here rather than passed in, so the interval below is started once
     * per call instead of being torn down and rebuilt every time somebody mutes
     * themselves or joins.
     */
    // Read by the sampler, which is started once per call and must not be torn
    // down every time this identity changes.
    repair.current = repairMic;

    watching.current = {
        others: (meeting?.participants ?? [])
            .filter((person) => person.admission === "admitted" && person.id !== participantId)
            .map((person) => ({
                id: person.id,
                name: person.name,
                // The same key the sound is played under, so "turned down to
                // nothing" here means what it means there.
                volumeKey: person.userId ?? person.id
            })),
        states
    };

    /**
     * Whether sound is actually flowing, asked of the connection itself.
     *
     * The reason this exists: everything else on a call screen is drawn from
     * things that are true long before any sound has moved. A face appears when
     * somebody takes a seat, a ring lights up because the server said they are
     * talking, and a track is handed over when the connection is described -
     * none of which is evidence that a single packet has arrived. So a call
     * where neither person could hear the other looked, on both screens,
     * exactly like a call that was working.
     *
     * What is actually true is in the counters, and a counter is only evidence
     * when it is read twice. This is that second reading; the rules it feeds are
     * in `call-diagnosis`, where they can be checked without a browser.
     */
    useEffect(() => {
        if (!meetingId) return;
        let stopped = false;
        settledAt.current = Date.now();
        // A new call has heard nothing yet. Carried over from the last one, a
        // call that never gets a byte would be told to rejoin rather than told
        // what is actually wrong.
        everHeard.current = false;

        /** How this browser stands with the call server. */
        function linkNow(current: Room | null): CallLink {
            // A room deliberately let go of, because nobody else is here for it
            // to carry anything to. Asked before "no room yet", since with no
            // room those two look identical and only one of them is a wait for
            // something to happen.
            if (restingRef.current) return "resting";
            // No room yet is a call still being joined rather than a failure:
            // the ticket is asked for first, and somebody in the waiting room
            // has not been given one. What went wrong on that path is already
            // said in `error`.
            if (!current) return "connecting";
            if (current.state === CONNECTED) return "connected";
            if (current.state === CONNECTING) return "connecting";
            if (current.state === RECONNECTING || current.state === SIGNAL_RECONNECTING) {
                return "reconnecting";
            }
            return "lost";
        }

        /**
         * What this browser is doing with its own voice.
         *
         * Read off the device and the publication rather than off the controls,
         * because the whole point is to catch the case where they disagree: the
         * microphone button is drawn from what somebody pressed, and a track
         * that ended underneath it looks identical.
         */
        function micNow(current: Room | null): MicSending {
            const device = mic.current;
            if (!device) return "no-device";
            const publication = current?.localParticipant.getTrackPublication(MICROPHONE);
            // Deliberate silence first, so a muted person is never told their
            // microphone is broken.
            if (!device.enabled || publication?.isMuted) return "muted";
            if (device.readyState !== "live") return "dead";
            // The browser's own flag: the device has stopped handing over data.
            // A headset switched off at the cable reads exactly like somebody
            // who has decided not to talk, and this is what tells them apart.
            if (device.muted) return "no-input";
            if (!publication?.track) return "unpublished";
            return "sending";
        }

        /** What has arrived from one person since the last look. */
        async function heardFrom(
            current: Room,
            person: { id: string; name: string; volumeKey: string },
            at: number
        ): Promise<HeardFrom> {
            const muted = watching.current.states.get(person.id)?.muted ?? false;
            const turnedDown = volumeFor(person.volumeKey) === 0;
            const remote = current.remoteParticipants.get(person.id);
            const publication = remote?.getTrackPublication(MICROPHONE);
            const live = publication?.track?.mediaStreamTrack.readyState === "live";
            // Whether they have a microphone on the call at all, and whether the
            // server still hears from them. Both read structurally, like the
            // statistics below: naming the media client's own enum here would
            // drag the module into every bundle. A build that does not report the
            // quality reads as reachable, which is exactly how this behaved
            // before it was asked.
            //
            // Somebody the roster still holds and the room no longer has is
            // gone, not refusing a microphone: the roster keeps a seat for
            // `PARTICIPANT_TTL_MS` and the call server drops people on its own,
            // shorter clock, so this window is every closed tab rather than a
            // rare one. Nothing is claimed about a microphone that cannot be
            // looked at.
            const sharing = !remote || Boolean(publication);
            const quality = (remote as { connectionQuality?: string } | undefined)
                ?.connectionQuality;
            const reachable = Boolean(remote) && quality !== "lost";
            // Structurally, as the sender statistics are read: naming the media
            // client's own class here would drag the module into every bundle -
            // see `livekit` at the top of this file.
            const receiver = publication?.track as
                | {
                      getReceiverStats?: () => Promise<
                          { bytesReceived?: number; totalAudioEnergy?: number } | undefined
                      >;
                  }
                | undefined;
            if (!live || !receiver?.getReceiverStats) {
                flow.current.delete(person.id);
                return {
                    id: person.id,
                    name: person.name,
                    muted,
                    subscribed: false,
                    sharing,
                    reachable,
                    arriving: false,
                    carrying: false,
                    turnedDown
                };
            }

            const stats = await receiver.getReceiverStats().catch(() => undefined);
            const bytes = stats?.bytesReceived ?? 0;
            const energy = stats?.totalAudioEnergy ?? 0;
            // The first reading of somebody is given the benefit of the doubt.
            // Nothing has stopped yet, and a call is not accused of silence in
            // the three seconds it has been up.
            const before = flow.current.get(person.id) ?? {
                bytes,
                energy,
                bytesAt: at,
                heard: false
            };
            const heard = carriedSound({
                before: before.heard,
                energyBefore: before.energy,
                energyNow: energy,
                lastSpokeAt: (remote as { lastSpokeAt?: Date } | undefined)?.lastSpokeAt,
                at,
                within: AUDIO_CHECK_MS * 2
            });
            const moved = {
                bytes,
                energy,
                bytesAt: bytes > before.bytes ? at : before.bytesAt,
                heard
            };
            flow.current.set(person.id, moved);
            return {
                id: person.id,
                name: person.name,
                muted,
                subscribed: true,
                sharing,
                reachable,
                arriving: at - moved.bytesAt < ARRIVING_WITHIN_MS,
                carrying: moved.heard,
                turnedDown
            };
        }

        async function sample(): Promise<void> {
            const current = room.current;
            const at = Date.now();
            const link = linkNow(current);
            // Back from a reconnection - which is what a Polaris update looks
            // like from inside a call, the server restarting under it. The room
            // is as new as it was on the first join, so it is given the same
            // moment rather than being judged on the second it returns.
            if (link === "connected" && wasLinked.current !== "connected") {
                settledAt.current = at;
            }
            wasLinked.current = link;
            const others =
                current && link === "connected"
                    ? await Promise.all(
                          watching.current.others.map((person) => heardFrom(current, person, at))
                      )
                    : [];
            if (stopped) return;
            // Once anything has arrived it has arrived, for the rest of this
            // call: a call that had sound and lost it is a different fault from
            // one that never had any, and only the second is about the way
            // sound reaches this machine at all.
            if (others.some((person) => person.arriving)) everHeard.current = true;
            const facts: CallAudioFacts = {
                link,
                mic: micNow(current),
                others,
                deafened: deafenedRef.current,
                companion: roleRef.current === "companion",
                everHeard: everHeard.current
            };
            // The rows are always worth showing; the verdict is held back
            // while the room is still settling, because a person who has just
            // been admitted has not connected yet and reads exactly like one
            // whose audio never arrived.
            // The one row here that can be repaired rather than only reported.
            // Asked every tick and guarded by its own budget, so a publication
            // lost to a reconnection comes back without anybody pressing
            // anything.
            if (link === "connected" && facts.mic === "unpublished") void repair.current();
            const judged = diagnoseCall(facts);
            // A call that has just connected, or just come back, is given time
            // before it is accused of anything - and a call that has never heard
            // a byte is given more of it, but only for a verdict that needed the
            // far end. A microphone that is not open, or one that stopped, was
            // settled here without waiting on a packet, and holding that back for
            // three quarters of a minute - restarted every time anybody joins or
            // leaves - is a blank panel on the one fault the reader could have
            // fixed themselves. Both hand the rows back, so the panel can be
            // opened and read while it settles.
            const waiting = settlingFor(everHeard.current, judged.farEnd);
            const report =
                at - settledAt.current < waiting
                    ? { ...UNKNOWN_AUDIO, lines: judged.lines }
                    : judged;
            // Compared before it is set, because this runs on a timer and a new
            // object every three seconds is every screen holding one rendering
            // again for a verdict that has not changed.
            setAudio((held) => (sameReport(held, report) ? held : report));
        }

        void sample();
        const timer = setInterval(() => void sample(), AUDIO_CHECK_MS);
        return () => {
            stopped = true;
            clearInterval(timer);
            flow.current.clear();
            setAudio(UNKNOWN_AUDIO);
        };
    }, [meetingId]);

    /**
     * Settle what this browser should be doing about audio.
     *
     * Everything is worked out from what everybody has said about themselves and
     * nothing is agreed with anybody - see `audioPlan`, which is where the rules
     * are. Run on every attribute change, because that is exactly when one of
     * them becomes untrue: somebody leaving is the group's host leaving, and the
     * device that has to take over is the one that notices.
     */
    useEffect(() => {
        const seat = participantId;
        if (!seat) return;
        // Only while the connection is up. A client that is reconnecting has an
        // empty room for a moment, which reads exactly like everybody having
        // left - and a device that took that at face value would promote itself
        // out of a group whose host is still sitting next to it, putting two
        // live microphones in one room until somebody pressed something.
        if (room.current?.state !== CONNECTED) return;
        const others = [...states].map(([id, state]) => ({ id, group: state.group }));
        const plan = audioPlan({ id: seat, group: audioGroup }, others);

        roleRef.current = plan.role;
        setAudioRole(plan.role);
        setAudioHost(plan.host);
        // Compared rather than replaced: this runs on every mute, every camera
        // and every attribute in the call, and a new array each time would
        // re-render every screen holding one.
        setAudioMembers((current) =>
            current.join(" ") === plan.members.join(" ") ? current : plan.members
        );

        if (plan.correcting === null) return;
        groupRef.current = plan.correcting || null;
        setAudioGroup(plan.correcting || null);
        say({ [AUDIO_GROUP]: plan.correcting });
    }, [audioGroup, participantId, say, states]);

    /**
     * Going quiet for a room, and getting your voice back afterwards.
     *
     * The microphone is turned off rather than unpublished, so the seat, the
     * tile and the icons stay exactly as they were - a companion is a person in
     * the call whose voice is arriving through the laptop next to them, not
     * somebody who has half left.
     *
     * What it took is what it gives back, which is why the state before is
     * remembered instead of assumed: somebody who was already muted when they
     * joined a room must not find themselves live when they leave it. Deafening
     * outranks both, because it is a separate decision that was never made here.
     */
    useEffect(() => {
        if (audioRole === "companion") {
            if (!quieted.current) {
                quieted.current = true;
                micBeforeGroup.current = mic.current?.enabled ?? true;
            }
            if (mic.current?.enabled) {
                setVoiceEnabled(false, "room-audio");
                setMicOn(false);
            }
            return;
        }
        if (!quieted.current) return;
        quieted.current = false;
        if (micBeforeGroup.current && !deafenedRef.current && mic.current) {
            setVoiceEnabled(true);
            setMicOn(true);
        }
    }, [audioRole, setVoiceEnabled]);

    /**
     * Listen for the room whenever the roster changes.
     *
     * The roster change is the clock. Every browser in the call is told about it
     * within the same moment, so every browser starts listening while every
     * other one is playing its tone - which is the only synchronization this
     * needs, and it costs nothing because the frame was already being sent.
     *
     * A short wait first, so the browser that caused the change has finished
     * joining and is playing along with everybody else.
     */
    const listening = (meeting?.participants ?? [])
        .filter((person) => person.admission === "admitted")
        .map((person) => person.id)
        .sort()
        .join(" ");

    /** How many people are admitted to this call, Polaris' own count rather than
     *  the media server's - which is exactly the distinction that lets the room
     *  be let go of without anybody disappearing from the call. */
    const admittedCount = listening === "" ? 0 : listening.split(" ").length;

    /**
     * Hold the room only while there is somebody to carry sound to.
     *
     * Alone means nothing published is ever delivered, so the room is released
     * after a margin and taken again the moment the roster says somebody else is
     * here. The trigger is that roster frame rather than the first sound: it
     * arrives while the person joining is still negotiating their own
     * connection, so the two happen at once and what they walk into is a call
     * already carrying.
     *
     * Three things hold it open regardless. A recording is being written from
     * what this browser publishes; a shared screen would have to be picked again
     * from the operating system's own dialog, which is not something to do to
     * somebody behind their back; and a call that is still connecting has
     * nothing to release yet.
     */
    useEffect(() => {
        if (resign.current) {
            clearTimeout(resign.current);
            resign.current = null;
        }
        if (!meetingId || ended) return;

        const alone = admittedCount <= 1;
        if (!alone) {
            // Somebody is here. Whatever was resting comes back, and `connect`
            // is a no-op for a browser that never left.
            if (resting) setResting(false);
            return;
        }
        if (recording || sharing || resting) return;

        resign.current = setTimeout(() => {
            resign.current = null;
            // Asked again at the moment it fires rather than trusted from when
            // it was set: forty-five seconds is long enough for all of this to
            // have changed.
            if (!room.current || recordingRef.current || sharingRef.current) return;
            setResting(true);
        }, REST_AFTER_MS);

        return () => {
            if (resign.current) clearTimeout(resign.current);
            resign.current = null;
        };
    }, [meetingId, ended, admittedCount, recording, sharing, resting]);

    /**
     * Let the room go, and take it again.
     *
     * The publications come down first and the connection after, so what the
     * media server sees is a participant leaving rather than one that vanished -
     * which is what it would otherwise report to everybody as a peer that
     * dropped.
     *
     * Coming back is `connect` again, unchanged: it opens the room, publishes
     * whatever this browser has open and reapplies mute exactly as it does on
     * the way in. There is nothing here that a fresh join does not already do,
     * which is the reason this is safe to do at all.
     */
    useEffect(() => {
        restingRef.current = resting;
        if (!meetingId || ended) return;
        if (!resting) {
            rejoin.current?.();
            return;
        }
        const held = room.current;
        if (!held) return;
        void (async () => {
            await publish(MICROPHONE, null);
            await publish(CAMERA, null);
            await held.disconnect().catch(() => undefined);
            room.current = null;
        })();
    }, [resting, meetingId, ended, publish]);
    useEffect(() => {
        seats.current = listening ? listening.split(" ") : [];
        // The room changed, so the sound in it is given a moment to catch up
        // before anything is said about it - see `settlingFor`.
        settledAt.current = Date.now();
        if (!meetingId || !nearbyEnabled()) return;
        if (seats.current.length < 2) {
            setNearby(new Set());
            return;
        }
        const timer = setTimeout(rescan, LISTEN_AFTER_MS);
        return () => clearTimeout(timer);
    }, [listening, meetingId, rescan]);

    /**
     * The roster's side of who arrived and who left - see `announceChange`.
     *
     * The first roster of a call is not announced - joining a call of four is
     * not four people arriving - and neither is the room emptying around this
     * browser when it is the one that left.
     */
    const rosterOf = useRef<string | null>(null);
    useEffect(() => {
        const self = me.current;
        const inside = arrivals.othersInRoom(meeting?.participants ?? [], self);
        if (!meeting || meeting.ended || !inside) {
            presence.current = null;
            rosterOf.current = null;
            keepDeparted(null);
            return;
        }
        if (!presence.current || rosterOf.current !== meeting.id) {
            presence.current = arrivals.startPresence(inside);
            keepDeparted(null);
            rosterOf.current = meeting.id;
            // Connected before the roster came: the call server's word on who
            // is already here is in, so only the rest are left to announce.
            const live = room.current;
            if (live?.state === CONNECTED) {
                presence.current = arrivals.fromMediaHere(
                    presence.current,
                    live.remoteParticipants.keys()
                );
            }
            // This browser walked in: one arrival sound for itself, as Discord
            // plays on joining a channel, and none for whoever was already here.
            sound("join");
            return;
        }
        announceChange(arrivals.fromRoster(presence.current, inside, self));
    }, [meeting, announceChange, sound, keepDeparted]);

    /** Tell the room whose screens are on this browser's stage - see
     *  `viewersSeen`. This browser's own screen is never one of them. */
    const watchedKeys = useWatchedStreams();
    useEffect(() => {
        const value = cues.watchingValue(watchedKeys.filter((key) => key !== LOCAL_SCREEN_KEY));
        if (value === watchingRef.current) return;
        watchingRef.current = value;
        say({ [cues.WATCHING]: value });
    }, [watchedKeys, say]);

    /**
     * Follow what a moderator has put on this seat, as the roster reports it.
     *
     * Taking: the microphone goes off and, for a deafen, so do the ears, with
     * what they were remembered. Lifting: they come back as they were, the
     * microphone is put back on the call if the media server had taken it off,
     * and everything arriving is asked for again - the server stopped sending it
     * while the seat was deafened.
     */
    /**
     * Hold this browser's sound back from every seat a moderator deafened, and
     * give it back when the deafen is lifted. Their cameras and screens still
     * reach them, as they do in Discord.
     */
    useEffect(() => {
        const deaf = new Set(
            (meeting?.participants ?? [])
                .filter((person) => person.serverDeafened && person.id !== participantId)
                .map((person) => person.id)
        );
        const was = deafenedSeats.current;
        if (deaf.size === was.size && [...deaf].every((id) => was.has(id))) return;
        deafenedSeats.current = deaf;
        guardEars.current();
    }, [meeting, participantId]);

    useEffect(() => {
        const own = meeting?.participants.find((person) => person.id === participantId);
        // A stage's audience is held the way a muted seat is - the microphone
        // stays off and only a moderator gives it back - and its camera and
        // screen go with it.
        const audience = own?.audience ?? false;
        const next: SeatRestriction = {
            serverMuted: (own?.serverMuted ?? false) || audience,
            serverDeafened: own?.serverDeafened ?? false,
            audience
        };
        const was = forced.current;
        if (
            was.serverMuted === next.serverMuted &&
            was.serverDeafened === next.serverDeafened &&
            (was.audience ?? false) === audience
        ) {
            return;
        }
        forced.current = next;
        setModeration(next);
        if (audience && !was.audience) {
            if (camera.current) camera.current.enabled = false;
            setCameraOn(false);
            if (screen.current) {
                screen.current.stop();
                stopSharing();
            }
        }
        const quietBefore = was.serverMuted || was.serverDeafened;
        const quietNow = next.serverMuted || next.serverDeafened;

        if (next.serverDeafened && !was.serverDeafened) {
            deafenedBeforeForce.current = deafenedRef.current;
            deafenedRef.current = true;
            setDeafened(true);
            say({ [DEAFENED]: "1" });
        }
        if (!next.serverDeafened && was.serverDeafened) {
            const back = deafenedBeforeForce.current;
            deafenedRef.current = back;
            setDeafened(back);
            say({ [DEAFENED]: back ? "1" : "" });
            for (const person of room.current?.remoteParticipants.values() ?? []) {
                for (const publication of person.trackPublications.values()) {
                    publication.setSubscribed(true);
                }
            }
        }
        if (quietNow && !quietBefore) {
            micBeforeForce.current = micOnRef.current;
            if (mic.current) {
                micOnRef.current = false;
                setVoiceEnabled(false, next.audience ? "stage" : "moderator");
                setMicOn(false);
            }
        }
        if (!quietNow && quietBefore) {
            const back = micBeforeForce.current && !deafenedRef.current;
            if (mic.current) {
                micOnRef.current = back;
                setVoiceEnabled(back);
                setMicOn(back);
            }
            micRepairs.current = 0;
            void repairMic();
        }
    }, [meeting, participantId, repairMic, say, setVoiceEnabled, stopSharing]);

    const rejoinCall = useCallback(() => {
        const held = room.current;
        // A room that is connected, or still being retried by the client, is
        // left to it: a second join under the same identity closes the first.
        if (held && held.state !== DISCONNECTED) return;
        room.current = null;
        rejoin.current?.();
    }, []);

    // Until this call's roster has been read, the people the page was already
    // drawing in it - in the same render as the reader's own tile. Only what is
    // handed out: the hook's own bookkeeping waits for the real roster.
    const channelId = options?.channelId;
    const viewerId = options?.viewerId;
    const drawnId = meetingId ?? options?.pendingMeetingId ?? null;
    const expected = useMemo(
        () => (drawnId && channelId && viewerId ? knownMeeting(drawnId, channelId, viewerId) : null),
        [drawnId, channelId, viewerId]
    );

    return {
        meeting: meeting && meeting.id === drawnId ? meeting : (expected ?? meeting),
        departed,
        participantId,
        lock,
        localStream,
        localScreen,
        remote,
        screens,
        speaking,
        states,
        cleanMic,
        setCleanMic,
        micFilter,
        licensedFilter,
        background,
        setBackground,
        backgroundImage: backdrop,
        pickBackground,
        chooseBackgroundScene,
        backgroundRunning: cameraMask,
        look,
        setLook,
        backgroundProblem: maskProblem,
        micOn,
        cameraOn,
        hasCamera,
        sharing,
        shareStarting,
        /** Whether what is shared has stopped sending pictures - see `shareStill`
         *  and `shareStalled`. Everybody watching sees it paused. */
        shareStill: sharePausedNow,
        deafened,
        moderation,
        ended,
        // Set just before the `ended` it causes, so the render that says the
        // call is over reads it.
        displaced: ended && displaced.current,
        saidAt,
        error,
        microphones,
        cameras,
        microphoneId,
        cameraId,
        /** Whether your own tile is drawn mirrored, and the way to flip it. */
        mirrored: mirrorsPicture(mirror, cameraFacing),
        flipCamera: () => {
            const next: MirrorChoice = mirrorsPicture(mirror, cameraFacing) ? "off" : "on";
            setMirror(next);
            setMirrorChoice(next);
        },
        cameraQuality: chosen.camera,
        screenQuality: chosen.screen,
        cameraLevel,
        screenLevel,
        /** The ladder `screenLevel` is a rung of: the moving one once the share
         *  has been seen moving on auto. */
        screenLadder: quality.screenLadder(screenMotionShown),
        setCameraQuality,
        setScreenQuality,
        rejoin: rejoinCall,
        toggleMic,
        toggleCamera,
        toggleShare,
        changeShare,
        changingShare,
        shareAudio: sharing ? shareAudio : { has: false, on: true },
        setShareAudio,
        toggleDeafen,
        chooseMicrophone,
        chooseCamera,
        refresh,
        nearby,
        audioRole,
        audioHost,
        audioMembers,
        combineOpen,
        combineAsked,
        combineRequest,
        combineWith,
        askToCombine,
        answerCombine,
        leaveCombine,
        recording,
        setRecording,
        handRaised,
        setHandRaised,
        hands,
        lowerHand,
        hosting,
        reactions,
        react,
        setActivity,
        sendActivity,
        listenActivity,
        setAnnotators,
        sendAnnotate,
        listenAnnotate,
        setControlOffer,
        sendControl,
        listenControl,
        /** The call room's name, which a control code is sealed to. */
        roomName: meeting?.id ?? null,
        audio,
        outgoing: filteredTrack ?? micTrack
    };
}

/** What the camera pipeline was last built for: the background and the look,
 *  as one value, so a change to either is a rebuild and neither is twice. */
function effectsKey(background: CameraBackground, look: CameraLook): string {
    return `${background}|${lookKey(look)}`;
}
