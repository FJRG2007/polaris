"use client";

/**
 * The call you are in, wherever you are in Polaris.
 *
 * A call used to belong to the conversation's screen: leaving that screen tore
 * down the microphone, the connections and the room. Which is fine right up
 * until somebody has to look something up mid-call - a task, a deploy, the
 * thing they are talking about - and finds that the price of looking is hanging
 * up. Every messenger people already use keeps the call and shrinks it into a
 * bar; this is that.
 *
 * So the call lives here, above every screen, and the room is only a view onto
 * it. The conversation it belongs to draws it in full; everywhere else in the
 * dashboard gets the bar, which is the same call with fewer controls and a way
 * back.
 *
 * Nothing is opened for somebody who is not in a call: with no session,
 * `useCall` holds no microphone, opens no connection and beats no heart.
 */

import Link from "next/link";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCall } from "./use-call";
import { CallAudio } from "./call-audio";
import { Button, cn, useShortcutHint, useToast } from "@polaris/ui";
import { useCallHotkeys } from "./call-hotkeys";
import { useDesktopVoiceWidget } from "./desktop-voice-widget";
import { useCallRecorder } from "./call-recorder";
import { useCallRemote } from "./call-remote-hook";
import { useChatStream } from "./use-chat-stream";
import { playCue } from "@/lib/call-cues";
import { RecordingPanel } from "./recording-panel";
import { usePresenceRefresh } from "@/components/presence-store";
import { holdCallForRestart, rememberCall, takeCallNote, takeRelaunchedCall } from "./call-resume";
import { setCallLive, useCallLinkGuard } from "@/lib/keep-call";
import { handsQueueSummary, type HandInQueue } from "./call-signals";
import { ControlHint } from "./control-hint";
import { useRingBack } from "./ring-back";
import { noteCallPeople } from "./call-known-roster";
import { useMutedSpeech } from "./muted-speech";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CallHoldContext, useCallHold, type CallHold, type CallSession } from "./call-hold";
import { clearLeft, markLeft } from "./call-departures";
import { useShareAsked } from "./call-share-ask";
import { useSoundboardSync } from "./soundboard-sync";
import {
    AlertTriangle,
    Hand,
    Headphones,
    HeadphoneOff,
    Mic,
    MicOff,
    MonitorUp,
    MonitorX,
    PhoneOff
} from "lucide-react";

// The context and the two hooks that read it live in `call-hold`, which has no
// runtime dependency of its own - see the note there. Passed on from here so
// every screen that already reads them goes on doing it from one place.
export { useCallHold, useHeldCall, type CallHold, type CallSession } from "./call-hold";

export function CallProvider({ viewerId, children }: { viewerId: string; children: ReactNode }) {
    const [session, setSession] = useState<CallSession | null>(null);
    const [withVideo, setWithVideo] = useState(false);
    // A session still being joined draws the room and opens nothing: the call
    // starts once the seat it follows exists - see `CallSession.pending`.
    const call = useCall(session && !session.pending ? session.meetingId : null, {
        video: withVideo,
        channelId: session?.channelId,
        viewerId,
        pendingMeetingId: session?.pending ? session.meetingId : null
    });
    // Wherever the reader is in Polaris, for as long as they are in a call.
    useCallHotkeys(call, session !== null);
    const recording = useCallRecorder(call);
    /** The recorder as it is now, for the callbacks that have to reach it
     *  without being rebuilt every time it counts a second. */
    const recorder = useRef(recording);
    recorder.current = recording;
    // What the caller hears while the other side is rung.
    useRingBack(call, session, viewerId);
    // How the soundboard plays for this account, kept in step across its
    // devices - mounted here because this is beside every screen.
    useSoundboardSync(viewerId);

    /**
     * The session as it is now, for the callbacks below to say which call is
     * being walked out of.
     *
     * Leaving is written down in the same handler that ends the session, so the
     * render that takes the call view away is the render that takes the reader
     * out of every list of who is in that room - the rail, the members column,
     * the preview drawn in the call's place. Waiting on the server's own word
     * drew their face back in the call they had just left - see
     * `call-departures`.
     */
    const held = useRef(session);
    held.current = session;

    const enter = useCallback(
        (next: CallSession, video: boolean) => {
            const was = held.current;
            // Switching rooms is leaving the first one, and neither room may
            // show the reader in the wrong place on the way across.
            if (was && was.meetingId !== next.meetingId) markLeft(was, viewerId);
            clearLeft(next.channelId, viewerId);
            held.current = next;
            setWithVideo(video);
            setSession(next);
        },
        [viewerId]
    );

    /**
     * Leaving stops a recording rather than losing it.
     *
     * Everything the recording is being drawn from goes away with the call, so
     * what would carry on being written is a black rectangle and silence.
     * Stopping keeps what was made, and the panel that offers it is drawn from
     * here - which is why it survives the room unmounting.
     *
     * Every way of hanging up comes through here - the room's button, the bar
     * over other screens, ending a meeting, a deck key - so the hang-up sound
     * is played here, once, and the reader hears they left whichever they
     * pressed.
     */
    const inSession = useRef(false);
    inSession.current = session !== null;
    // Whether a link or a screen leaving the page should keep this call: a
    // screen outside the shell opens in a new tab, a plain link is routed.
    useEffect(() => {
        setCallLive(session !== null);
    }, [session]);
    useEffect(() => () => setCallLive(false), []);
    useCallLinkGuard(session !== null);
    const leave = useCallback(() => {
        if (recorder.current.running) recorder.current.stop();
        if (inSession.current) playCue("hangUp");
        inSession.current = false;
        if (held.current) markLeft(held.current, viewerId);
        held.current = null;
        setSession(null);
    }, [viewerId]);
    // A deck key's mute, camera, record or hang-up, done in this tab.
    useCallRemote(session?.meetingId ?? null, call, recording, leave);
    // The desktop app's voice widget, over every window while the call is on.
    useDesktopVoiceWidget(call, session !== null, leave);

    /**
     * Everybody's face, asked again, the moment this browser joins or leaves.
     *
     * The badge that says somebody is on a call is presence, and presence is
     * refreshed on a timer of its own - so hanging up left the reader looking at
     * their own face still marked as being in a call for the best part of a
     * minute. Nothing was wrong with it; it was simply the answer to a question
     * asked before they pressed the button, and a reload was the only thing that
     * looked like it fixed it.
     *
     * Both directions, on the meeting rather than on the session object: joining
     * puts the badge up and leaving takes it down, and they are the same event
     * seen from either end.
     */
    const refreshPresence = usePresenceRefresh();
    useEffect(() => {
        refreshPresence();
    }, [refreshPresence, session?.meetingId]);

    /**
     * The call this tab was on before it reloaded.
     *
     * Read once, on the way in, and removed as it is read. Written by the update
     * banner, and by the page itself as it is left mid-call - which `call-resume`
     * only honors when the page was reloaded, so walking away and back is still
     * leaving.
     *
     * Whether the room is still there is not asked: entering it answers that,
     * and a room that has since ended is a state the provider already knows how
     * to let go of.
     */
    const tl = useTranslations("chat");
    const toast = useToast();
    useEffect(() => {
        const back = takeCallNote(viewerId);
        // Asked either way, so the app's note is spent on this page: a reload of
        // the same tab has its own note, and a restart of the desktop app has
        // only the app's.
        const relaunch = takeRelaunchedCall(viewerId);
        if (!back) {
            let gone = false;
            void relaunch.then((carried) => {
                // Joined meanwhile, or the page went: nothing to walk back into.
                if (!carried || gone || current.current.session) return;
                enter({ ...carried.session, placedAt: undefined }, carried.video);
            });
            return () => {
                gone = true;
            };
        }
        // Brought back, never rung again: whoever was being rung may have
        // answered while this page was loading.
        const session = { ...back.session, placedAt: undefined };
        if (back.kind === "resume") {
            enter(session, back.video);
            return;
        }
        // Lost to a page that was replaced rather than reloaded: said, and one
        // press away, never rejoined by itself.
        toast.show({
            key: `call-lost:${session.meetingId}`,
            title: tl("callLost.title"),
            body: tl("callLost.body"),
            actions: [
                {
                    label: tl("callLost.rejoin"),
                    run: async () => {
                        enter(session, false);
                        return null;
                    }
                }
            ]
        });
        // Once per page: the note is gone as soon as it is read.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enter, viewerId]);

    /**
     * A reload in the middle of a call is a refresh, not a hang-up.
     *
     * Written as the page is left, from whatever the call is at that moment;
     * whether it is acted on is decided when the next page loads.
     */
    const current = useRef({ session, withVideo });
    current.current = { session, withVideo };

    /**
     * The desktop app restarting itself is not a reload: a new process, and this
     * tab's note gone with the old one. So the app is told which call this page
     * is on, as it changes, and none once it ends.
     */
    useEffect(() => {
        holdCallForRestart(session?.pending ? null : session, withVideo, viewerId);
    }, [session, withVideo, viewerId]);
    useEffect(() => {
        const note = (event: PageTransitionEvent) => {
            if (event.persisted) return;
            const { session: on, withVideo: video } = current.current;
            if (on && !on.pending) rememberCall(on, video, viewerId, "leaving");
        };
        window.addEventListener("pagehide", note);
        return () => window.removeEventListener("pagehide", note);
    }, [viewerId]);

    /**
     * The call ended, so this browser is no longer in one.
     *
     * The host closed it, the last other person left a one-to-one, or it was
     * swept for being abandoned. Whatever the reason, nothing was letting go of
     * the session: the bar went on floating over every screen in Polaris,
     * offering to mute and hang up a call that had been over for an hour, and it
     * only went away on a reload. Somebody standing in the conversation at least
     * got a panel to press; everybody else got a lie.
     *
     * Sounded here rather than by the room, and that is the point of doing it
     * here: the reader is usually looking at something else, which is the whole
     * reason a call survives navigation in the first place.
     */
    useEffect(() => {
        // A session still being joined has no call yet, so the last call's end
        // is not about it.
        if (!session || session.pending || !call.ended) return;
        playCue("hangUp");
        // Shown out by a moderator, or the call closed: out of its room on
        // this screen too. Not when another device of the same account took
        // the seat - the reader is still in the room, on that device.
        if (!call.displaced) markLeft(session, viewerId);
        held.current = null;
        setSession(null);
    }, [call.ended, call.displaced, session, viewerId]);

    /**
     * The call moved, so this browser moves with it.
     *
     * Somebody brought a third person into a one-to-one, which a direct message
     * cannot hold - it is keyed by the pair - so the call became a group. The
     * person who was on the line is told where it went rather than left in a
     * room that quietly empties around them.
     *
     * The new room is entered with the microphone and camera settings this
     * browser was already using: it is the same conversation to the person in
     * it, and turning somebody's camera on because their call moved would be a
     * surprise of the worst kind.
     */
    useChatStream(
        useCallback((frame) => {
            // A call that emptied leaves nobody to draw on the way into the next.
            if (frame.kind === "call" && (frame.state === "ended" || frame.count === 0)) {
                noteCallPeople(frame.channelId, []);
            }
            if (frame.kind !== "call" || !frame.movedTo) return;
            const was = held.current;
            if (was && was.channelId === frame.channelId) {
                markLeft(was, viewerId);
                clearLeft(frame.movedTo.channelId, viewerId);
            }
            setSession((current) => {
                if (!current || current.channelId !== frame.channelId) return current;
                return {
                    meetingId: frame.movedTo!.meetingId,
                    channelId: frame.movedTo!.channelId,
                    title: current.title
                };
            });
        }, [viewerId])
    );

    const hold = useMemo<CallHold>(
        () => ({ call, recording, session, viewerId, enter, leave, withVideo }),
        [call, recording, session, viewerId, enter, leave, withVideo]
    );

    return (
        <CallHoldContext.Provider value={hold}>
            {/* Beside the call rather than beside the grid. This is what makes
                walking out of the conversation shrink a call instead of
                silencing it: the tiles unmount, the sound does not. */}
            <CallAudio call={call} />
            {/* What was recorded, once it is stopped. Beside the call for the
                same reason the sound is: whoever pressed stop may be anywhere
                in Polaris by then, and a file that only appears on the screen
                the recording was started from is a file people lose. */}
            <RecordingPanel recording={recording} channelId={session?.channelId ?? ""} />
            {children}
        </CallHoldContext.Provider>
    );
}

/**
 * The call, made small.
 *
 * Drawn by the shell wherever the conversation itself is not on screen. It
 * carries the two controls somebody actually reaches for while doing something
 * else - the microphone and hanging up - and a way back to the room. Everything
 * finer is over there.
 */
export function CallBar({ onScreen }: { onScreen: string | null }) {
    const t = useTranslations("chat");
    const ts = useTranslations("shortcuts");
    // The keys in force for the two call controls, named in their titles.
    const micKey = useShortcutHint("chat.toggleMic");
    const deafenKey = useShortcutHint("chat.toggleDeafen");
    const withKey = (label: string, keys: string) =>
        keys ? ts("withKey", { action: label, keys }) : label;
    const { call, session, leave } = useCallHold();
    // The room this bar is about, wherever it is drawn in full: a conversation
    // for a call, the meeting itself for a meeting. Either way the bar is a way
    // back to a place the reader is already standing in, so it stays away.
    const shown =
        session !== null && session.channelId !== onScreen && session.meetingId !== onScreen;
    // Talking into a muted microphone, said here too: the bar is where somebody
    // is while they look something up, and the room - which says it as well -
    // is not drawn while the bar is. See `muted-speech`.
    const talkingMuted = useMutedSpeech(
        call.localStream?.getAudioTracks()[0] ?? null,
        shown && !call.micOn && call.audioRole !== "companion"
    );
    const micButton = useRef<HTMLButtonElement>(null);
    const shareButton = useRef<HTMLButtonElement>(null);
    // A deck key asked to share, which only a press here can start.
    const shareAsked = useShareAsked() && !call.sharing;
    if (!session || !shown) return null;

    const others = (call.meeting?.participants ?? []).filter(
        (person) => person.admission === "admitted" && person.id !== call.participantId
    );
    /**
     * Whether anybody in the call is writing it down.
     *
     * Drawn here as well as in the room, and this is the copy that matters: a
     * call being recorded is exactly the thing somebody must not be able to
     * forget by walking to another screen.
     */
    const recorded = call.recording || [...call.states.values()].some((state) => state.recording);
    /**
     * What the bar says about the hands that are up, in one sentence.
     *
     * The bar is where somebody is standing when a hand goes up: the whole point
     * of keeping the call while you look something up is that you are looking at
     * something else, and a gesture that only exists on the screen you walked
     * away from is a gesture nobody answers. The chair hears the chime; this is
     * what they see when they look up.
     *
     * Written by `call-signals` rather than here, from a name and whether it is
     * the reader's own, because a pronoun dropped into a sentence built for a
     * name is how a bar came to read "You has a hand up" to the one person it
     * was about.
     */
    const hands: HandInQueue[] = call.hands.map((id) => ({
        id,
        name:
            (call.meeting?.participants ?? []).find((person) => person.id === id)?.name ??
            t("callRoom.somebody"),
        own: id === call.participantId
    }));
    const waiting = handsQueueSummary(hands);

    return (
        <div className="pointer-events-none fixed inset-x-0 top-[calc(0.5rem+var(--safe-top))] z-50 flex justify-center px-2">
            <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-border-strong bg-elevated py-1 ps-3 pe-1.5 shadow-modal">
                <span
                    aria-hidden="true"
                    className={cn(
                        "size-2 shrink-0 rounded-full",
                        call.micOn ? "animate-pulse bg-success" : "bg-danger"
                    )}
                />
                <Link
                    href={session.href ?? `/chat/c/${session.channelId}`}
                    className="min-w-0 max-w-[12rem] truncate text-xs font-medium no-underline hover:underline"
                    title={t("callSession.backToTheCall")}
                >
                    {session.title}
                </Link>
                <span className="shrink-0 text-[0.6875rem] text-muted-foreground">
                    {others.length + 1}
                </span>
                {/* The call has no sound and the reader is not on the screen
                    that says why. Said here too, because walking away from the
                    room is exactly what somebody does while wondering whether
                    the other person can hear them - and a bar that looks
                    perfectly healthy is what made this take twenty minutes to
                    notice. The way back is the link beside it.

                    Only for a fault in this call. Somebody else closing their
                    tab, or never letting their browser share a microphone, put a
                    yellow NO SOUND on a bar that had nothing wrong with it - and
                    a warning that cries about other people's browsers is one
                    nobody reads by the third time. The room itself says what
                    happened, in the calmer of its two tones. */}
                {!call.audio.ok && call.audio.blame === "fault" && (
                    <span
                        title={call.audio.headline}
                        className="flex shrink-0 items-center gap-1 rounded-full bg-warning-soft px-1.5 py-0.5 text-[0.625rem] font-semibold uppercase text-warning-ink"
                    >
                        <AlertTriangle className="size-2.5 shrink-0" />
                        {t("callSession.noSound")}
                    </span>
                )}
                {hands.length > 0 && (
                    <span
                        title={waiting}
                        className="flex shrink-0 items-center gap-1 rounded-full bg-warning px-1.5 py-0.5 text-[0.625rem] font-semibold text-warning-foreground"
                    >
                        <Hand className="size-2.5 shrink-0" />
                        {call.hands.length}
                    </span>
                )}
                {recorded && (
                    <span
                        title={t("callSession.thisCallIsBeingRecorded")}
                        className="flex shrink-0 items-center gap-1 rounded-full bg-danger-soft px-1.5 py-0.5 text-[0.625rem] font-semibold uppercase text-danger-ink"
                    >
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-danger" />
                        {t("callSession.rec")}
                    </span>
                )}

                <ControlHint
                    anchor={micButton}
                    hint={
                        talkingMuted
                            ? { text: t("callRoom.hints.talkingMuted"), tone: "speaking" }
                            : null
                    }
                />
                <button
                    ref={micButton}
                    type="button"
                    onClick={call.toggleMic}
                    aria-label={call.micOn ? t("callSession.mute") : t("callSession.unmute")}
                    title={
                        call.moderation.serverMuted || call.moderation.serverDeafened
                            ? t("callSession.aModeratorMutedYou")
                            : call.micOn
                              ? withKey(t("callSession.mute"), micKey)
                              : withKey(t("callSession.unmute"), micKey)
                    }
                    className={cn(
                        "rounded-full p-1.5 transition-colors hover:bg-muted",
                        call.micOn ? "text-foreground" : "text-danger"
                    )}
                >
                    {call.micOn ? <Mic className="size-4" /> : <MicOff className="size-4" />}
                </button>
                <button
                    type="button"
                    onClick={call.toggleDeafen}
                    aria-label={call.deafened ? t("callSession.undeafen") : t("callSession.deafen")}
                    title={
                        call.moderation.serverDeafened
                            ? t("callSession.aModeratorDeafenedYou")
                            : call.deafened
                              ? withKey(t("callSession.undeafen"), deafenKey)
                              : withKey(t("callSession.deafen"), deafenKey)
                    }
                    className={cn(
                        "rounded-full p-1.5 transition-colors hover:bg-muted",
                        call.deafened ? "text-danger" : "text-foreground"
                    )}
                >
                    {call.deafened ? (
                        <HeadphoneOff className="size-4" />
                    ) : (
                        <Headphones className="size-4" />
                    )}
                </button>
                {(shareAsked || call.sharing) && (
                    <>
                        <ControlHint
                            anchor={shareButton}
                            hint={
                                shareAsked
                                    ? { text: t("callRoom.hints.shareAsked"), tone: "warn" }
                                    : null
                            }
                        />
                        <button
                            ref={shareButton}
                            type="button"
                            onClick={call.toggleShare}
                            aria-pressed={call.sharing}
                            aria-label={
                                call.sharing
                                    ? t("callRoom.stopSharing")
                                    : call.shareStarting
                                      ? t("callRoom.shareStarting")
                                      : t("callSession.shareScreen")
                            }
                            title={
                                call.sharing
                                    ? t("callRoom.stopSharing")
                                    : call.shareStarting
                                      ? t("callRoom.shareStarting")
                                      : t("callSession.shareScreen")
                            }
                            className={cn(
                                "rounded-full p-1.5 transition-colors hover:bg-muted",
                                call.sharing ? "text-primary" : "text-warning"
                            )}
                        >
                            {call.sharing ? (
                                <MonitorX className="size-4" />
                            ) : (
                                <MonitorUp className="size-4" />
                            )}
                        </button>
                    </>
                )}
                <Button
                    size="icon"
                    variant="hangUp"
                    aria-label={t("callSession.leaveTheCall")}
                    onClick={leave}
                >
                    <PhoneOff className="size-4" />
                </Button>
            </div>
        </div>
    );
}
