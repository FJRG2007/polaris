"use client";

/**
 * One conversation, open.
 *
 * Three things happen here that are worth stating, because each is what
 * separates a chat that feels alive from one that feels like a form.
 *
 * **It sends optimistically.** The message is on screen before the server has
 * answered, with the sender's own name and face, and it is replaced by the real
 * one when the page reloads. A composer that clears and then waits is the single
 * most noticeable lag in a chat client.
 *
 * **It only scrolls you down if you were already at the bottom.** Somebody
 * reading back through yesterday must not be yanked to the newest line because
 * somebody else typed. If they are at the bottom, they are following along, and
 * the new message brings them with it.
 *
 * **It marks read from what is on screen, not from opening.** Opening a channel
 * and immediately leaving does not clear a hundred unread messages, because you
 * did not read them.
 *
 * A file dropped anywhere over the conversation - not only over the composer -
 * stages it there, the way Discord takes a drop over a whole channel.
 */

import { FileDropOverlay, FileDropSinkProvider, useFileDropArea } from "@/components/file-drop";
import dynamic from "next/dynamic";
import { usePolarDrafts } from "./polar-draft";
import { useAppCommands } from "./use-app-commands";
import type { ViewOnceChoice } from "@/lib/chat/view-once-choice";
import * as actions from "./actions";
import { sendPoll } from "./send-poll";
import { TypingLine } from "./typing-line";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { spokenWait } from "@/lib/chat/durations";
import * as core from "@polaris/core";
import { Composer } from "./composer";
import { knownPeopleOf } from "./known-people";
import { SidePane } from "./side-pane";
import { threadRootFor } from "./links";
import { jumpToMessage, type FoundWindow, type JumpOutcome } from "./jump";
import { useChat, CHAT_SETTINGS_HREF } from "./chat-context";
import * as calls from "./meeting-actions";
import * as callRequests from "./call-requests";
import { channelDraftKey } from "./drafts";
import { posterFor } from "./video-poster";
import { ThreadPanel } from "./thread-panel";
import { SearchPanel } from "./search-panel";
import { MessageList } from "./message-list";
import { useComposerEmoji, useSpaceEmojiScope } from "./space-emoji";
import { actionFailureText, runAction } from "@/lib/run-action";
import { useMessageDelete } from "./delete-message";
import { useCallHold, type CallSession } from "./call-session";
import { readActivityCard } from "./activity-card-actions";
import { requestActivityJoin } from "./activity-join";
import { useCallHidden } from "./call-hidden";
import { CallRosterList } from "./call-roster";
import type { PollDraft } from "./poll-dialog";
import { draftMessage, stillPending } from "./draft-message";
import { ScheduledBar, type ScheduledShown } from "./scheduled-bar";
import { GroupKeyChangeBar, KeyChangeBar, KeyLogNotice } from "./key-change-bar";
import { ChatKeyNotice } from "./chat-key-notice";
import { SealedNotice } from "./sealed-notice";
import { watchSealingNotices } from "@/lib/chat/e2ee/sealing-notice-watch";
import { useSealedChatActive } from "./sealed-active";
import {
    forgetSealing,
    handSealed,
    joinSealedOnOpen,
    onSealedOpened,
    onSealingChanged,
    sealedChatActive,
    sealedUnreadHere,
    sealsSendsIn
} from "@/lib/chat/e2ee/sealed-chat";
import { readableUpTo, unreadSealed } from "./sealed-receipts";
import { openedScheduled, resealDue } from "./sealed-scheduled";
import { ChannelHeader, PanelSearch } from "./channel-header";
import { useWideScreen } from "./use-wide-screen";
import { DirectProfile } from "./direct-profile";
import { ForwardDialog } from "./forward-dialog";
import { CALL_CHAT_PANE } from "./use-chat-pane";
import { usePhone } from "@/components/use-phone";
import { useChatStream, type ChatFrame } from "./use-chat-stream";
import { useVoiceSettings } from "./voice-settings";
import { useCloseOnEscape } from "./close-on-escape";
import type { RecordedSound } from "./voice-recorder";
import type * as messagesLib from "@/lib/chat/messages";
import type { VoicePresence } from "@/lib/chat/meetings";
import { useConfirm } from "@/components/confirm-dialog";
import { useAttention } from "@/components/use-attention";
import { closeDesktopNotice } from "@/lib/desktop-notify";
import type { ChatMessageView } from "@/lib/chat/messages";
import { MAX_REREAD } from "@/lib/chat/reread-limit";
import { applyChanged, changedTargets, inBatches } from "./message-changes";
import type { ChatChannelView } from "@/lib/chat/chat-service";
import { sendFile, type Sent } from "@/components/transfers/move-file";
import type { SendOutcome, SendProgress, SendTrack } from "./outgoing";
import { measureMedia } from "./media-measure";
import {
    discardUpload,
    notUploadedSaid,
    sendSealedWithFiles,
    sendWithFiles
} from "./send-with-files";
import { useOutgoing } from "./outgoing";
import { outgoingMessage, unlandedOutgoing, withSending } from "./outgoing-message";
import { writeMediaShape } from "@/lib/chat/media-shape";
import { useRouter, useSearchParams } from "next/navigation";
import { CallPreview, CallPreviewLine } from "./call-preview";
import { CallStage } from "./call-stage";
import { useRingingHere } from "./use-ringing-here";
import { stageMode } from "@/lib/chat/call-stage";
import type { RosterModeration } from "./call-moderation-menu";
import type { ScheduledMessageView } from "@/lib/chat/scheduled";
import type { KeptPick } from "@/components/file-picker/as-files";
import { ChannelMembers, useMembersPanel } from "./members-panel";
import { liveTypists, withTypist, withoutWriters } from "./typing-everywhere";
import { ChatPrivacySection, type ChatRulesChange } from "./chat-privacy-section";
import { unblockPersonAction } from "@/app/(app)/account/privacy/actions";
import { callBandHeight, callBandLimit, callBandSize, type CallPlace } from "./call-band";
import {
    forgetPaneSize,
    onLayoutReset,
    resetPaneLayout,
    savePaneSize,
    storedPaneSize
} from "./pane-preferences";
import {
    AlertCircle,
    ArrowDown,
    Info,
    Loader2,
    MessageCircle,
    Mic,
    ShieldCheck,
    Video,
    Volume2
} from "lucide-react";
import { keepReading, readingPosition, type ReadingPosition } from "./reading-position";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PublishContext } from "./publish-context";
import { LocationDialog } from "./location-dialog";
import * as vanishActions from "./vanish-actions";
import type { VanishDuration } from "@/lib/chat/vanish-rules";
import {
    DeleteChatDialog,
    HideMessage,
    ProposalBar,
    useDirectRules,
    useDropExpired,
    useHide
} from "./vanish-controls";
import {
    Button,
    DropdownMenuItem,
    EmptyState,
    ResizeHandle,
    Switch,
    cn,
    useToast
} from "@polaris/ui";
import { ConversationSkeleton, MessagesSkeleton } from "./messages-skeleton";
import { PersonCardProvider } from "./person-card";
import { PinLengthDialog, PinnedBar, PinsDialog, usePins } from "./pins-ui";
import { AgeGate } from "./age-gate";
import { LockedGate, useChatLock } from "./lock-dialogs";
import { forgetUnlockProof, unlockProofFor } from "./lock-session";
import type { SharedKind } from "./conversation-info";
import { useUnlockKeepAlive } from "./lock-keepalive";
import { placed } from "./ring-back";
import { takeSeat } from "./call-answer";
import { CallRoomFallback } from "./call-room-fallback";
import { fetchLiveCall } from "./chat-polls";
import { liveWithoutDeparted, useDepartures } from "./call-departures";
import { usePolarContext } from "@/components/polar/polar-state";
import * as polls from "./chat-reads";
import * as chatCache from "@/lib/chat/offline/chat-cache";
import * as reads from "./message-reads";
import * as signals from "./chat-signals";
import * as outbox from "./outbox";
import { refusalWords } from "./refusal-words";
import { reactedByMe } from "./sealed-reactions";
import * as readMarks from "@/lib/chat/read-marks";
import { prefetchMedia } from "./media-download";
import { OutdatedAppGate } from "./outdated-app-gate";
import {
    isChatChange,
    newClientKey,
    withChanges,
    withReaction,
    type ChatQueued,
    type OutboxEntry
} from "@/lib/chat/offline/outbox";
import { mayStartThread } from "@/lib/chat/thread-rules";
import {
    SpaceModerationProvider,
    useSpaceModerationState
} from "@/lib/chat/space-moderation-client";
import { SpaceModerationBanner } from "./space-moderation-setting";

/** Loaded only when a forum is opened: most channels never need it, and it
 *  brings the forum's server actions along. */
const ForumView = dynamic(() => import("./forum-view").then((module) => module.ForumView));

/**
 * The call's own screen, which most opens of a conversation never draw. Loaded
 * apart so it is not in the JavaScript a phone parses before the first message
 * (BUG-0238), and fetched while the conversation sits idle - see
 * `usePreloadCallRoom` - so pressing Join does not wait for it.
 */
const loadCallRoom = () => import("./call-room");
// Lazy rather than `dynamic`, so what is drawn while it loads can be told who is
// in the call - see `CallRoomFallback`.
const CallRoom = lazy(() => loadCallRoom().then((module) => ({ default: module.CallRoom })));

/** How long after the conversation is drawn the call screen is fetched anyway,
 *  where the browser never reports an idle moment. */
const CALL_ROOM_PRELOAD_MS = 1500;

/**
 * Fetch the call screen once the conversation has been drawn and the page is
 * quiet, where calls are possible here. Idle rather than at once: it is never
 * worth slowing the first paint for a call nobody has asked for yet.
 */
function usePreloadCallRoom(wanted: boolean): void {
    useEffect(() => {
        if (!wanted) return;
        const load = () => void loadCallRoom().catch(() => undefined);
        if (typeof window.requestIdleCallback === "function") {
            const id = window.requestIdleCallback(load, { timeout: CALL_ROOM_PRELOAD_MS * 2 });
            return () => window.cancelIdleCallback(id);
        }
        const timer = window.setTimeout(load, CALL_ROOM_PRELOAD_MS);
        return () => window.clearTimeout(timer);
    }, [wanted]);
}

/** How close to the bottom still counts as "following along". A few pixels of
 *  slack, because a trackpad rarely lands exactly on zero. */
const AT_BOTTOM_SLACK = 60;

/** How often a call drawn from outside is asked about again. Half the window
 *  the server gives a quiet browser before it lets the seat go, so somebody who
 *  left without hanging up is gone from here within one window and a half. */
const LIVE_CALL_RECHECK_MS = 15_000;

/** How soon a message still drawn as sending reads the conversation again. */
const PENDING_RECHECK_MS = 5_000;

/** The longest wait between two of those reads. Each one that finds nothing
 *  waits twice as long as the last, up to this: a draft that never settles - a
 *  message deleted or expired before it was read back - used to read the
 *  conversation every five seconds for as long as the tab stayed open. */
const PENDING_RECHECK_MAX_MS = 60_000;

/** How long a run of read and delivery frames is gathered before the ticks
 *  under this reader's messages are asked for once for all of them. */
const RECEIPTS_SETTLE_MS = 400;

/** Somebody who is mid-something in the box, and when they last said so. */
interface Typist {
    readonly userId: string;
    readonly name: string;
    readonly activity: core.ChatActivity;
    readonly at: number;
}

/** What the reader is told when a link has no message to land on, by reason. */
const JUMP_MISSING = {
    deleted: "channelView.jumpDeleted",
    unreadable: "channelView.jumpUnreadable",
    missing: "channelView.jumpMissing"
} as const satisfies Record<Extract<JumpOutcome, { kind: "missing" }>["reason"], string>;

/** How long the message a search led to stays lit. */
const HIGHLIGHT_MS = 2500;

/** How long to wait for a frame in a tab that is not drawing any. */
const FRAME_TIMEOUT_MS = 50;

/**
 * One drawn frame.
 *
 * A page added to the window is state until React has put it in the document,
 * and anything that looks for an element it has just fetched has to wait for
 * that or it is searching the list from before. A hidden tab paints nothing, so
 * the timer is what keeps a jump made in a background tab from hanging.
 */
function drawn(): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, FRAME_TIMEOUT_MS);
        requestAnimationFrame(() => {
            clearTimeout(timer);
            resolve();
        });
    });
}

/**
 * The most messages held at once - four pages.
 *
 * A conversation is read by scrolling, and scrolling far enough would otherwise
 * put the whole of it in the browser: every avatar, every preview card, every
 * player, all still mounted a thousand messages later. So the window moves
 * instead of growing. Four pages is enough that the two edges are well off
 * screen and a fetch is never one flick of a trackpad away.
 */
const MAX_WINDOW = 200;

/** How close to an edge starts the next page loading, at the least. Measured in
 *  screens as well (`EDGE_SCREENS`), whichever is further: a page that starts
 *  loading a few screens early is on the page, and laid out, before the reader
 *  reaches it - which is what keeps reading upwards from stalling and jumping. */
const NEAR_EDGE = 1200;
const EDGE_SCREENS = 3;

/** How far above the newest message, in screens, counts as reading older
 *  messages - the point where the way back to the present is offered. */
const AWAY_SCREENS = 1.5;

/** Whether the list is scrolled far enough above the newest message to count
 *  as reading older messages. */
function readingOlder(element: HTMLElement): boolean {
    const below = element.scrollHeight - element.scrollTop - element.clientHeight;
    return below > element.clientHeight * AWAY_SCREENS;
}

/** The list's position and size at one moment. */
interface ListPlace {
    readonly top: number;
    readonly height: number;
    readonly client: number;
}

function listPlace(element: HTMLElement): ListPlace {
    return { top: element.scrollTop, height: element.scrollHeight, client: element.clientHeight };
}

/** Whether the end got further away without the reader moving up: the content
 *  grew or the window shrank under them, and a scroll event reported before the
 *  resize was handled would read as somebody choosing to look further up. */
function movedAway(was: ListPlace | null, element: HTMLElement): boolean {
    if (!was || element.scrollTop < was.top) return false;
    return element.scrollHeight > was.height || element.clientHeight < was.client;
}

/** How long a freshly opened conversation keeps putting itself at the bottom
 *  while everything late finishes arriving. */
const SETTLE_MS = 1200;

/** The conversation's info beside it - a little wider than the profile it
 *  replaces, since its rows carry a value on the right. */
const INFO_PANE = { min: 280, max: 520, fallback: 340 };

export function ChannelView({
    channelId,
    messageId = null,
    embedded = false,
    onSent
}: {
    channelId: string;
    /** Drawn inside another screen (`chat-thread.tsx`): no header, no roster, and
     *  a thread takes the whole box rather than a column of the window. */
    embedded?: boolean;
    onSent?: (body: string) => void;
    /** Arrived at from a link to one message. The conversation opens as it
     *  always does and then walks back to it. */
    messageId?: string | null;
}) {
    const t = useTranslations("chat");
    // Files dropped anywhere over the conversation go to its composer.
    const fileDrop = useFileDropArea();
    const appCommands = useAppCommands();
    const router = useRouter();
    const params = useSearchParams();
    const {
        viewerId,
        viewerName,
        channels,
        spaces,
        loaded,
        refresh,
        rulesFor,
        directThreads,
        may,
        callsOff
    } = useChat();
    usePreloadCallRoom(may.call && !callsOff);
    const [unblocking, setUnblocking] = useState(false);
    // What this page already holds of the conversation, drawn on the first
    // frame of a switch rather than after a database read or a round trip.
    // Never one the rail says is behind the chat lock.
    const [messages, setMessages] = useState<readonly ChatMessageView[] | null>(() =>
        channels.find((entry) => entry.id === channelId)?.locked === true
            ? null
            : chatCache.cachedMessagesNow(channelId)
    );
    // Who @ offers before any search answers: the members this screen was
    // handed and the authors of what it is showing (`knownPeopleOf`).
    const knownPeople = useMemo(
        () =>
            knownPeopleOf({
                viewerId,
                members: channels.find((entry) => entry.id === channelId)?.others ?? [],
                authors: messages ?? []
            }),
        [viewerId, channels, channelId, messages]
    );
    // Polar's answers being written, at the end - see `polar-draft.ts`.
    const { rows: drafting, onFrame: onDraftFrame } = usePolarDrafts(channelId, null, messages);
    const [pending, setPending] = useState<readonly ChatMessageView[]>([]);
    /** What this device could not send here, waiting for a retry or a delete. */
    const [unsent, setUnsent] = useState<readonly OutboxEntry[]>([]);
    // Edits, reactions and deletes kept on this device until the server takes them.
    const changes = outbox.useChatChanges(channelId);
    const [olderThan, setOlderThan] = useState<string | null>(null);
    const [loadingOlder, setLoadingOlder] = useState(false);
    // Whether there is a page below the window too, which there is only after
    // scrolling far enough up that the newest messages were dropped.
    const [newerThan, setNewerThan] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [thread, setThread] = useState<ChatMessageView | null>(null);
    const [searching, setSearching] = useState(false);
    // Whether the profile or the roster opens as a column beside the
    // conversation, the same question they ask themselves: when it does, the
    // search box sits at its top, as in Discord, instead of among the buttons.
    const wide = useWideScreen();
    /** What the header's search box sent, and a count so the same words typed
     *  twice still open a fresh search. */
    const [searchSeed, setSearchSeed] = useState<{
        term: string;
        token: number;
        has?: SharedKind;
    }>({ term: "", token: 0 });
    const members = useMembersPanel();
    // The conversation's info, beside it on a computer - see `ChannelHeader`,
    // which draws the page into `infoSlot`. On a phone it is a page of its own.
    const [infoOpen, setInfoOpen] = useState(false);
    const [infoSlot, setInfoSlot] = useState<HTMLElement | null>(null);
    const phone = usePhone();
    // Another conversation opens with its messages, not the last one's info.
    useEffect(() => setInfoOpen(false), [channelId]);
    const [highlight, setHighlight] = useState<string | null>(null);
    // The same, for a message a link led to that turned out to be a reply: it is
    // pointed at inside the thread panel rather than in the channel.
    const [threadHighlight, setThreadHighlight] = useState<string | null>(null);
    const [editing, setEditing] = useState<ChatMessageView | null>(null);
    const [replyingTo, setReplyingTo] = useState<ChatMessageView | null>(null);
    /** Every press of Reply, counted. The composer puts the caret in the box on
     *  the press rather than on the message changing - see `replyAt` there. */
    const [replyAt, setReplyAt] = useState(0);
    const reply = useCallback((message: ChatMessageView) => {
        setReplyingTo(message);
        setReplyAt((current) => current + 1);
    }, []);
    const [forwarding, setForwarding] = useState<ChatMessageView | null>(null);
    /**
     * A message said somewhere else, brought here to be answered.
     *
     * What "reply privately" leaves behind: the conversation with that person is
     * opened, and this is what the bar above the box is about. It is not a reply
     * in the data sense - a reply belongs to the conversation its parent is in,
     * and this one deliberately is not - so it travels as a quote, which is the
     * same movement forwarding already makes. What changes is only how it reads:
     * a reply bar with the room it came from named on it, rather than a dialog.
     */
    const [carried, setCarried] = useState<messagesLib.CarriedMessage | null>(null);
    /** Something to drop into the box from outside it - a name pressed in the
     *  roster. The token is what says "again", since the same name twice is two
     *  mentions and the text alone cannot tell them apart. */
    const [inserting, setInserting] = useState<{ token: number; text: string } | null>(null);
    const [typists, setTypists] = useState<readonly Typist[]>([]);
    /** When each typist's latest frame came, kept out of state so a repeat
     *  frame does not redraw the conversation. */
    const typedAt = useRef(new Map<string, number>());
    // How much arrived below somebody who is reading further up. They are not
    // dragged to it - that is the one thing a chat must not do to somebody
    // mid-sentence - but they are told, and one press takes them there.
    const [unseen, setUnseen] = useState(0);
    /** Whether the reader is far enough up to be reading older messages. */
    const [away, setAway] = useState(false);
    /** The line the reader is on while they are not following the bottom, kept
     *  so anything that changes height above them - a picture arriving, a page
     *  added - leaves them on it instead of moving the text under their eyes. */
    const readingAt = useRef<ReadingPosition | null>(null);
    const measuring = useRef(false);
    const [heldLive, setLive] = useState<calls.LiveCall | null>(null);
    // The call as the server last said, without the reader once they hang up
    // from here: the preview drawn in the call's place must not show them in
    // it until the leave comes back round - see `call-departures`.
    const gone = useDepartures();
    const live = useMemo(
        () => liveWithoutDeparted(channelId, heldLive, gone),
        [channelId, heldLive, gone]
    );
    // A call running here is one press from being joined: its screen is fetched
    // now, not when the browser next idles, so Join never waits on it.
    const callRunning = Boolean(live && live.people.length > 0) && may.call && !callsOff;
    useEffect(() => {
        if (callRunning) void loadCallRoom().catch(() => undefined);
    }, [callRunning]);
    /**
     * Whether this reader has put the running call away.
     *
     * Kept per call rather than per conversation, and remembered by the browser
     * rather than by this screen: opening another conversation unmounts all of
     * this, so held here it lasted until the next click - see `call-hidden`.
     */
    const [hidden, setHidden] = useCallHidden(live?.meetingId ?? null);
    // The call this browser is sitting in, held above every screen so that
    // walking out of the conversation shrinks it into a bar rather than hanging
    // up. Being in one is not the same question as one running here: somebody
    // can watch a channel with a call in it without joining, and must not have
    // their camera opened for them.
    const { call, session, enter, leave: leaveCall, withVideo } = useCallHold();
    const inCall = session?.channelId === channelId ? session.meetingId : null;
    // The room as last listed, read by the answer that arrives with the address
    // without making that effect run again each time the list changes.
    const liveRef = useRef(live);
    liveRef.current = live;
    const heldSession = useRef(session);
    heldSession.current = session;
    /** Let go of a room drawn ahead of its seat when the seat was refused. Only
     *  that one: a call entered since is somebody else's press. */
    const abandon = useCallback(
        (ahead: CallSession) => {
            const now = heldSession.current;
            if (now?.pending && now.meetingId === ahead.meetingId) leaveCall();
        },
        [leaveCall]
    );
    // Whether the call here is ringing at this reader, for the stage over the
    // messages - see `call-stage`.
    const ringingHere = useRingingHere(channelId, viewerId, inCall);
    // Joining a room while already in a call replaces the call, which is the one
    // thing here nobody can undo. Whether to ask first is this browser's own
    // setting - see `voice-settings`.
    const [voice] = useVoiceSettings();
    const [confirm, confirmElement] = useConfirm();
    /**
     * The voice channel this browser has already walked into.
     *
     * Set before the joining starts, not after, and that is the whole of the
     * bookkeeping: it stops a second attempt while the address is still being
     * rewritten, and it stops somebody who left a room they are still looking at
     * from being put straight back into it.
     */
    const walkedIn = useRef<string | null>(null);
    const [joining, setJoining] = useState(false);
    /** Whoever is being answered privately while their conversation is being
     *  found, or null. The ref is the guard against a second press, the name is
     *  what the line under the list says - see `replyPrivately`. */
    const opening = useRef<string | null>(null);
    const [openingName, setOpeningName] = useState<string | null>(null);
    // Whether a picture in the call has the big place, which the room says
    // rather than this screen guessing: what is being watched depends on what
    // somebody in there asked for. It goes back on its own when they stop.
    const [staged, setStaged] = useState(false);
    // Whether a call in a direct message has been expanded to take the column,
    // with the conversation put away behind it - see `directLayout`. Held per
    // call: the next one starts as a band again.
    const [expandedCall, setExpandedCall] = useState<string | null>(null);
    /**
     * How tall the call is drawn, when somebody has decided for themselves.
     *
     * Null until they have, which is not the same as a number: the sizes in
     * `call-band` are a share of the column and they stay right as the window
     * changes, so a reader who has never touched the divider keeps them rather
     * than being pinned to whatever the pixels came to once.
     *
     * The cap stays either way. The class that carries it is still on the panel,
     * so a height set here is bounded by the same share it always was - dragging
     * decides inside the limit, it does not replace it.
     */
    const [bandHeight, setBandHeight] = useState<number | null>(null);
    // "Reset layout" from any divider puts the call back to its share as well.
    useEffect(() => onLayoutReset(() => setBandHeight(null)), []);

    // Escape backs out one step at a time: the panel open beside the
    // conversation first, then the conversation itself, back to the empty
    // screen. Nothing is left or deleted - see `close-on-escape`.
    useCloseOnEscape(() => {
        if (thread) setThread(null);
        else if (searching) setSearching(false);
        else if (!embedded) router.push("/chat");
    });
    /** What the call is drawn at now, and the column it is drawn in - the two
     *  numbers the divider has to be held to, because the limit on the panel is a
     *  share of the second rather than a count of pixels. */
    const [bandDrawn, setBandDrawn] = useState<{ height: number; column: number } | null>(null);

    /** The call panel itself, held so it and the column around it can be measured
     *  rather than guessed at. */
    const bandBox = useRef<HTMLDivElement>(null);
    const scroller = useRef<HTMLDivElement>(null);
    // The same element as state: it can be drawn after the messages are (the
    // rail's list still on its way, a gate taken down), and whatever places or
    // watches the list has to run again when it is.
    const [listNode, setListNode] = useState<HTMLDivElement | null>(null);
    /** Where the list was, and how big, when last placed or scrolled. */
    const lastPlace = useRef<ListPlace | null>(null);
    const attachList = useCallback((node: HTMLDivElement | null) => {
        scroller.current = node;
        lastPlace.current = null;
        setListNode(node);
    }, []);
    // Messages with files on their way from this conversation's box, drawn at
    // the bottom of it as they go - the same scope the box keeps them under.
    const outgoing = useOutgoing(channelDraftKey(channelId));
    const outgoingCount = outgoing.length;
    useEffect(() => {
        // A message just sent is where the sender is looking.
        if (outgoingCount === 0 || !following.current) return;
        const list = scroller.current;
        if (list) list.scrollTop = list.scrollHeight;
    }, [outgoingCount]);
    // The end of the list, scrolled to rather than computed. `scrollTop =
    // scrollHeight` is arithmetic over a height that is still changing; an
    // element at the bottom is the bottom whatever the height turns out to be,
    // which is what a phone needs - its address bar, its keyboard and its safe
    // areas all resize the viewport after the first paint.
    const foot = useRef<HTMLDivElement>(null);
    const following = useRef(true);
    // The catch-up, held so the hook below can reach it: attention is watched from
    // here and the callback is built hundreds of lines further down, and a stale
    // copy of it would mark the wrong message read.
    const catchUpMarkRef = useRef<((deliberate?: boolean) => void) | null>(null);
    // Whether somebody is actually looking at this tab, and the moment they start
    // again: coming back to a conversation left at the bottom has read whatever
    // arrived while it sat behind another window, and without catching up here the
    // channel would stay bold until the next message turned up.
    const attending = useAttention(() => catchUpMarkRef.current?.(true));
    const dismissToast = useToast().dismiss;
    const showToast = useToast().show;
    // How long the list insists on the bottom after a conversation opens.
    // Everything that lands late - pictures, link cards, players, a font - grows
    // it, and the browser's own scroll anchoring moves the position while that
    // happens. Inside this window a scroll that is not somebody's finger does
    // not count as them choosing to read further up.
    const settling = useRef(0);
    const marked = useRef("");
    // Put back to unread on purpose from this screen: not being read until a new
    // message is, however the reader is sitting at the bottom of it.
    const heldBack = useRef(false);
    // Which message each optimistic draft turned into. Reconciling on the id the
    // server gave back rather than on the text is what keeps two people saying
    // "ok" from canceling each other's draft off the screen.
    const drafts = useRef(0);
    const sent = useRef(new Map<string, string>());
    // The same cursors as `olderThan` and `newerThan`, kept as refs because a
    // jump loads several pages inside one tick and state would still hold the
    // one from before the first of them.
    const olderThanRef = useRef<string | null>(null);
    const newerThanRef = useRef<string | null>(null);
    // What is on screen, as of now rather than as of the last render. The
    // fetches below do arithmetic on the window - what to keep, what to let go
    // of, which id to ask from next - and a state value read inside an awaited
    // function is the one from before the await.
    const held = useRef<readonly ChatMessageView[]>(messages ?? []);
    /** The conversation whose window came from the server rather than from
     *  what this device kept, so a late read of the copy never covers it. */
    const freshFor = useRef<string | null>(null);
    // Set just before a page is added to the window or let go of, so the layout
    // effect below can put the reader back on the line they were reading:
    // prepending changes the height of everything above them, and without this
    // the conversation jumps by exactly one page every time it loads one.
    //
    // A line rather than the list's height. A fetch that adds a page at one end
    // trims the other, and a height difference counts both: putting the reader
    // back by it moved them by exactly the part that was let go of, which is
    // the conversation scrolling up into older messages on its own.
    const anchor = useRef<ReadingPosition | null>(null);
    // One fetch at a time in each direction. A trackpad fires scroll events far
    // faster than a round trip.
    const fetching = useRef(false);
    // Whether something arrived while that fetch was in flight.
    //
    // This is what made a message land late. A wake that turned up while any
    // page was being fetched - the one above, the one below, or a previous wake
    // - was dropped and never asked for again, so the message it was about sat
    // there until something else happened to wake the screen. Which is exactly
    // "it arrives, but not straight away".
    const missed = useRef(false);
    const catchUpAgain = useRef<() => void>(() => undefined);
    // The message a link asked for, once it has been walked back to. Kept so a
    // reload of the list - one arrives with every message anybody sends - does
    // not drag the reader back to it over and over.
    const landed = useRef<string | null>(null);

    // The conversation as the first page described it, held until the rail's
    // list has it. Opening one from a link asks for its messages before the
    // list has arrived, and the page brings the conversation with it so the
    // header can be drawn at once rather than a moment later.
    const [described, setDescribed] = useState<ChatChannelView | null>(null);
    const listed = channels.some((entry) => entry.id === channelId);
    const channel = useMemo(
        () =>
            channels.find((entry) => entry.id === channelId) ??
            (described?.id === channelId ? described : null),
        [channels, channelId, described]
    );
    // For the read on the way out, which runs after this render's values are gone.
    const lastMessageAt = useRef<string | null>(null);
    lastMessageAt.current = channel?.lastMessageAt ?? null;
    const spaceId = channel?.spaceId ?? null;
    // The space's signed moderation rules, checked on this device (docs/chat-e2ee-moderation.md).
    const moderationState = useSpaceModerationState(viewerId, spaceId, channelId);
    const emojiScope = useSpaceEmojiScope(
        spaceId,
        spaces.find((space) => space.id === spaceId)?.name ?? ""
    );
    const composerEmoji = useComposerEmoji(emojiScope);
    // Whichever of the two was read last decides. A list that arrives without
    // the conversation is one this reader has left or been removed from, and a
    // first page read a moment earlier does not overrule that; a page read after
    // the list is a conversation the list has not caught up with yet - a new
    // direct message, a group they were just added to - so the list is asked
    // again rather than the reader being told it is not theirs.
    useEffect(() => {
        if (loaded && !listed) setDescribed(null);
    }, [channels, loaded, listed]);
    useEffect(() => {
        if (loaded && !listed && described?.id === channelId) refresh();
    }, [described, loaded, listed, channelId, refresh]);
    // What the bar calls this call while somebody is elsewhere in Polaris.
    const callTitle = channel
        ? channel.kind === "text"
            ? `#${channel.name}`
            : channel.name
        : "Call";
    usePolarContext(
        channel ? { record: { kind: "chat channel", id: channelId, name: callTitle } } : null
    );
    const canPost = channel ? !channel.archived && channel.maySend : true;

    /**
     * Pick the conversation up again from a message.
     *
     * The rail is asked again straight after, because that is where the outcome
     * is: the badge coming back on the conversation is the only thing on screen
     * that says this worked. Nothing here scrolls or navigates - somebody
     * marking a message unread is saying "later", not "take me away from it" -
     * and the catch-up that would undo it only runs when a new message arrives
     * while the list is at the bottom.
     */
    const markUnread = async (message: ChatMessageView) => {
        heldBack.current = true;
        // "Later" ends the opening: nothing still landing marks it read on the way in.
        firstPass.current = false;
        readMarks.forgetReadMark(channelId);
        const result = await runAction(
            () => actions.markUnreadAction({ channelId, messageId: message.id }),
            setError
        );
        if (!result?.error) refresh();
    };

    /** Let them through again, from the bar that replaced the composer. The rail
     *  is asked again rather than patched: `blocked` is carried on the
     *  conversation, and this screen reads it from there. */
    const letThemThrough = async () => {
        const other = channel?.others[0];
        if (!other) return;
        setUnblocking(true);
        const result = await runAction(() => unblockPersonAction({ userId: other.id }), setError);
        setUnblocking(false);
        if (!result?.error) refresh();
    };
    const canModerate = channel?.mayModerate ?? false;
    // What the instance allows in a conversation of this shape. Until the list
    // has arrived there is no channel to ask about, and the defaults are the
    // permissive ones, so nothing is briefly refused that would be allowed.
    const rules = channel ? rulesFor(channel) : core.DEFAULT_CHAT_RULES;
    // Threads in a direct message or group are the administrator's switch; the
    // send path asks the same question.
    const channelKind = channel?.kind ?? "";
    const channelSpace = channel?.spaceId ?? null;
    const threadAllowed = useCallback(
        (message: ChatMessageView) =>
            mayStartThread(
                { kind: channelKind, spaceId: channelSpace },
                directThreads,
                message.replyCount
            ),
        [channelKind, channelSpace, directThreads]
    );
    // Asked with the message on screen, or straight away with Shift held - the
    // line becomes a tombstone at once and comes back if the server refuses.
    const { request: deleteMessage, dialog: deleteDialog } = useMessageDelete({
        setMessages,
        setError,
        leavesTrace: rules.deleteLeavesTrace,
        emoji: emojiScope,
        onDone: () => router.refresh()
    });

    // Everything about this screen is about one id; a different one is a
    // different conversation and none of the previous state belongs to it.
    useEffect(() => {
        // What this page already holds of it, or the skeleton when nothing.
        const kept = lockedRef.current === true ? null : chatCache.cachedMessagesNow(channelId);
        held.current = kept ?? [];
        setMessages(kept);
        freshFor.current = null;
        setPending([]);
        setThread(null);
        setEditing(null);
        setReplyingTo(null);
        setForwarding(null);
        setError("");
        marked.current = "";
        heldBack.current = false;
        following.current = true;
        settling.current = 0;
        readingAt.current = null;
        setAway(false);
        setUnseen(0);
        olderThanRef.current = null;
        newerThanRef.current = null;
        setOlderThan(null);
        anchor.current = null;
        landed.current = null;
        sent.current.clear();
        setNewerThan(null);
    }, [channelId]);

    // Whether there is a call to join, asked on arrival and again whenever
    // something happens in the channel - starting one posts nothing, so the
    // question has to be asked rather than inferred from the messages.
    const checkCall = useCallback(() => {
        // A failed ask leaves the call drawn as it was: reading it as "no call"
        // took the Join button away from everybody outside it after an update.
        void fetchLiveCall(channelId).then((found) => {
            if (found !== undefined) setLive(found);
        });
    }, [channelId]);

    // A moderator acts on a call from outside it as from inside: right-click a
    // face to mute, deafen or disconnect it. The server asks again either way.
    const rosterModeration: RosterModeration = {
        moderates: canModerate,
        viewerId,
        stage: channel?.stage ?? false,
        onDone: checkCall
    };

    /** Drop everything the server has now confirmed, so a message is never on
     *  screen twice. `echoes` when `arrived` is new to this screen, so a draft
     *  is settled by its own echo even before its send has answered. */
    const settle = useCallback((arrived: readonly ChatMessageView[], echoes = false) => {
        setPending((current) => stillPending(current, arrived, sent.current, echoes));
    }, []);

    /**
     * Let go of the one fetch slot, and answer whatever arrived while it was
     * held.
     *
     * On a timer of zero rather than straight away so the fetch that is
     * finishing gets to run its own tail first - it is still about to write the
     * window it just worked out, and a catch-up that started in the middle of
     * that would be doing arithmetic on a list from a moment ago.
     */
    const release = useCallback(() => {
        fetching.current = false;
        if (!missed.current) return;
        missed.current = false;
        setTimeout(() => catchUpAgain.current(), 0);
    }, []);

    /** The conversation is behind the reader's chat lock and this tab has not
     *  been given the code for it. */
    const [needsCode, setNeedsCode] = useState(false);

    /** The window, written in one place so the fetches below can do their
     *  arithmetic on what is actually on screen without waiting for a render. */
    const show = useCallback((next: readonly ChatMessageView[]) => {
        held.current = next;
        setMessages(next);
    }, []);

    /**
     * The encryption line of a conversation arriving while it is open (turned on
     * or off by somebody, on any device): what every screen drew from the answer
     * read at opening - the lock beside the name, Polar, the pickers - is asked
     * again, so it follows the live change and not the next reload.
     */
    const sealingWatch = useRef<ReturnType<typeof watchSealingNotices> | null>(null);
    useEffect(() => {
        const watch = watchSealingNotices();
        sealingWatch.current = watch;
        return () => void (sealingWatch.current = null);
    }, [channelId]);
    useEffect(() => {
        if (messages && sealingWatch.current?.observe(messages)) forgetSealing(channelId);
    }, [messages, channelId]);

    /** Reads for this conversation, let go of the moment it is left: an answer
     *  for the previous one is of no use to the next. */
    const reading = useRef<AbortController | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        reading.current = controller;
        return () => controller.abort();
    }, [channelId]);

    /** The newest read of the live end, settled or not. A jump waits on it:
     *  until it is in, the window is this device's copy, which predates the
     *  message a notice is about. */
    const newestRead = useRef<Promise<void>>(Promise.resolve());

    /** Back to the live end of the conversation: the newest page and nothing
     *  else. What opening a channel does. */
    const readNewest = useCallback(async () => {
        const result = await reads.readNewestPage(
            channelId,
            unlockProofFor(channelId),
            reading.current?.signal
        );
        if (!result) return;
        if (result.channel) setDescribed(result.channel);
        // Behind the reader's chat lock, and this tab holds no good proof for
        // it: the gate asks for the code instead of showing a refusal.
        if (result.error && result.channel?.locked) {
            forgetUnlockProof(channelId);
            chatCache.forgetCachedMessages(channelId);
            setNeedsCode(true);
            show([]);
            return;
        }
        setNeedsCode(false);
        if (result.error) {
            setError(result.error);
            show([]);
            return;
        }
        const page = result.page?.messages ?? [];
        freshFor.current = channelId;
        following.current = true;
        settling.current = Date.now() + SETTLE_MS;
        setUnseen(0);
        show(page);
        olderThanRef.current = result.page?.olderThan ?? null;
        newerThanRef.current = null;
        setOlderThan(olderThanRef.current);
        setNewerThan(null);
        settle(page);
    }, [channelId, settle, show]);

    const load = useCallback((): Promise<void> => {
        const run = readNewest();
        newestRead.current = run;
        return run;
    }, [readNewest]);

    // What this device kept of the conversation, drawn while the server is
    // asked - and all there is to read when there is no network. Never for one
    // behind the chat lock: those are not kept, and one locked since is dropped.
    const lockedRef = useRef<boolean | null>(null);
    // Held in a ref so the outbox subscription below lives as long as the
    // conversation, not as long as one render's callbacks.
    const onOutboxSent = useRef(() => undefined as void);
    onOutboxSent.current = () => {
        settle(held.current);
        void load();
        refresh();
    };
    // The outbox: what was written here and not yet taken by the server, drawn
    // as waiting after a reload, and settled by its own echo once it is sent.
    useEffect(() => {
        let cancelled = false;
        const reread = (): void => {
            void outbox.readOutbox(channelId).then((entries) => {
                if (cancelled) return;
                const waiting = new Map<string, OutboxEntry>(
                    entries
                        .filter((entry) => entry.state === "pending")
                        .map((entry) => [`outbox:${entry.key}`, entry] as const)
                );
                setPending((current) => {
                    const known = new Set(current.map((entry) => entry.id));
                    const kept = current.filter(
                        (entry) =>
                            !entry.id.startsWith("outbox:") ||
                            waiting.has(entry.id) ||
                            sent.current.has(entry.id)
                    );
                    const added = [...waiting].flatMap(([id, entry]) =>
                        known.has(id)
                            ? []
                            : [
                                  draftMessage({
                                      id,
                                      channelId,
                                      authorId: viewerId,
                                      authorName: viewerName,
                                      body: entry.body,
                                      createdAt: entry.createdAt
                                  })
                              ]
                    );
                    return added.length === 0 && kept.length === current.length
                        ? current
                        : [...kept, ...added];
                });
                const failed = entries.filter((entry) => entry.state === "failed");
                setUnsent((current) =>
                    current.length === 0 && failed.length === 0 ? current : failed
                );
            });
        };
        reread();
        const stop = outbox.subscribeOutbox((event) => {
            if (event && event.channelId !== channelId) return;
            if (event && "sent" in event) {
                sent.current.set(`outbox:${event.key}`, event.sent);
                onOutboxSent.current();
                return;
            }
            reread();
        });
        return () => {
            cancelled = true;
            stop();
        };
    }, [channelId, viewerId, viewerName]);
    lockedRef.current = channel ? channel.locked : null;
    useEffect(() => {
        let cancelled = false;
        void chatCache.readCachedMessages(channelId).then((kept) => {
            if (cancelled || !kept || kept.length === 0) return;
            if (freshFor.current === channelId || lockedRef.current === true) return;
            show(kept);
        });
        return () => {
            cancelled = true;
        };
    }, [channelId, show]);

    useEffect(() => {
        void load();
    }, [load]);

    // The newest window, kept as it changes - a load or a message the stream
    // brought - but only the live end of a conversation the server answered,
    // and never one behind the lock.
    useEffect(() => {
        if (!messages || freshFor.current !== channelId) return;
        if (newerThanRef.current !== null || lockedRef.current !== false) return;
        chatCache.writeCachedMessages(channelId, messages);
        // Their photos (and, by the reader's setting, videos and documents)
        // fetched ahead, so the copy above has its pictures offline too.
        prefetchMedia(chatCache.keptMessages(messages));
    }, [messages, channelId]);

    // Locked while it is open - from the row's menu here, or in another tab and
    // brought in by the list - and this tab was never handed the code for it:
    // the gate goes over it at once rather than at the next reload, and what was
    // on screen, a thread or a search included, goes with it. A lock taken off
    // while the gate is up opens it again.
    const lockedNow = channel ? channel.locked : null;
    useEffect(() => {
        if (lockedNow === true) chatCache.forgetCachedMessages(channelId);
        if (lockedNow === true && !needsCode && !unlockProofFor(channelId)) {
            setNeedsCode(true);
            setThread(null);
            setSearching(false);
            show([]);
        } else if (lockedNow === false && needsCode) {
            void load();
        }
    }, [lockedNow, needsCode, channelId, load, show]);

    // Open behind the code: kept open while the reader uses it, for as long as
    // they chose, and closed behind the gate again once that runs out.
    const unlockMinutes = useChatLock().state.unlockMinutes;
    useUnlockKeepAlive({
        channelId,
        open: lockedNow === true && !needsCode,
        minutes: unlockMinutes,
        onExpired: () => {
            setNeedsCode(true);
            setThread(null);
            setSearching(false);
            show([]);
        }
    });

    // After the messages, on purpose. A browser runs server actions one at a
    // time, in the order they were asked for, so whichever of these two
    // effects is declared first is the one the other waits behind - and the
    // messages are what somebody opening a conversation is waiting to read.
    useEffect(checkCall, [checkCall]);

    // A call drawn from outside is asked about again while it is drawn. Hanging
    // up sends a frame; a browser that went away without hanging up - a closed
    // tab, a dropped network, the last person out of a group - sends nothing,
    // and its seat is only let go of by a request that sweeps the room. Nothing
    // made one, so that person sat in the call, beside a Join button, until the
    // page was reloaded. Only while there is a call to draw and this browser is
    // not in it: inside, the call's own roster is what is on screen.
    const liveMeetingId = live?.meetingId ?? null;
    useEffect(() => {
        if (!liveMeetingId || inCall) return;
        const timer = setInterval(checkCall, LIVE_CALL_RECHECK_MS);
        return () => clearInterval(timer);
    }, [liveMeetingId, inCall, checkCall]);

    /**
     * Pull in the page above the oldest message on screen, and let go of as much
     * from the bottom.
     *
     * The letting go is the point. A conversation somebody reads back through
     * for ten minutes would otherwise hold every message it ever had, each with
     * its avatar, its preview card and its player - which is how a chat tab ends
     * up using a gigabyte on a machine that also has to run everything else.
     * What is dropped is remembered as a cursor, so coming back down brings it
     * straight back.
     *
     * Nothing is trimmed while the reader is at the bottom: dropping what is
     * under somebody's eyes to save memory is the wrong trade in the one place
     * the memory is being spent well.
     *
     * Returns whether there is still more above.
     */
    const loadOlder = useCallback(async (): Promise<boolean> => {
        const cursor = olderThanRef.current;
        if (!cursor || fetching.current) return false;
        fetching.current = true;
        setLoadingOlder(true);

        const result = await reads
            .readOlderPage(channelId, cursor, unlockProofFor(channelId), reading.current?.signal)
            .catch(() => undefined);
        setLoadingOlder(false);
        release();
        if (!result?.page) return false;

        olderThanRef.current = result.page.olderThan;
        setOlderThan(result.page.olderThan);

        // Taken before the list grows above them, so the reader can be put back
        // where they were reading: prepending a page changes the height of
        // everything above, and without this the conversation jumps by exactly
        // one page every time it loads one.
        anchor.current = scroller.current ? readingPosition(scroller.current) : null;

        const window = [...result.page.messages, ...held.current];
        if (window.length > MAX_WINDOW && !following.current) {
            const kept = window.slice(0, MAX_WINDOW);
            // What was let go of, so the way back down is one fetch rather than
            // a reload of the whole conversation.
            newerThanRef.current = kept[kept.length - 1]?.id ?? null;
            setNewerThan(newerThanRef.current);
            show(kept);
        } else {
            show(window);
        }
        return result.page.olderThan !== null;
    }, [channelId, release, show]);

    /**
     * The page below the window, for a reader coming back down out of the
     * history. The mirror of the above, trim included: what falls off the top
     * becomes the cursor for going up again.
     */
    const loadNewer = useCallback(async (): Promise<void> => {
        const cursor = newerThanRef.current;
        if (!cursor || fetching.current) return;
        fetching.current = true;

        const result = await reads
            .readSincePage(channelId, cursor, unlockProofFor(channelId), reading.current?.signal)
            .catch(() => undefined);
        if (result) handSealed(channelId, result.sealed);
        release();
        if (!result?.page) return;

        newerThanRef.current = result.page.newerThan;
        setNewerThan(result.page.newerThan);

        const window = [...held.current, ...result.page.messages];
        if (window.length > MAX_WINDOW) {
            anchor.current = scroller.current ? readingPosition(scroller.current) : null;
            const kept = window.slice(window.length - MAX_WINDOW);
            olderThanRef.current = kept[0]?.id ?? null;
            setOlderThan(olderThanRef.current);
            show(kept);
        } else {
            show(window);
        }
        settle(result.page.messages);
    }, [channelId, release, settle, show]);

    /**
     * What has been said since the newest message on screen.
     *
     * Used when a frame says somebody posted. An append rather than a reload:
     * reloading replaces the window with the newest page alone, which throws
     * away the history a reader had walked up into and moves them somewhere they
     * did not ask to be. A reader who is not at the live end is not caught up at
     * all - what arrived is below their window, and it comes back with the rest
     * when they scroll down.
     */
    const catchUp = useCallback(async () => {
        if (newerThanRef.current) return;
        // Remembered rather than dropped. Whoever holds the slot answers this
        // the moment they let go of it, so a message that arrived during a fetch
        // appears a round trip later instead of whenever the screen next has
        // another reason to ask.
        if (fetching.current) {
            missed.current = true;
            return;
        }
        const newest = held.current[held.current.length - 1]?.id ?? null;
        if (!newest) {
            await load();
            return;
        }

        fetching.current = true;
        const result = await reads
            .readSincePage(channelId, newest, unlockProofFor(channelId), reading.current?.signal)
            .catch(() => undefined);
        if (result) handSealed(channelId, result.sealed);
        release();
        const known = new Set(held.current.map((message) => message.id));
        const arrived = (result?.page?.messages ?? []).filter((message) => !known.has(message.id));
        if (arrived.length === 0) return;

        // Below the fold for somebody reading further up. Counted rather than
        // scrolled to, and shown as a press at the bottom of the list.
        if (!following.current) setUnseen((current) => current + arrived.length);

        setTypists((current) => withoutWriters(current, arrived));
        const window = [...held.current, ...arrived];
        if (window.length > MAX_WINDOW && following.current) {
            // Following along, so the top is what gives: the reader is at the
            // bottom and the oldest of it is far off screen.
            const kept = window.slice(window.length - MAX_WINDOW);
            olderThanRef.current = kept[0]?.id ?? null;
            setOlderThan(olderThanRef.current);
            show(kept);
        } else {
            show(window);
        }
        settle(arrived, true);
    }, [channelId, load, release, settle, show]);

    // How `release` reaches back into the catch-up without the two defining each
    // other. Kept fresh every render so it is never the version from before the
    // conversation changed.
    catchUpAgain.current = () => void catchUp();

    /**
     * A message still drawn as sending is asked about until it is not.
     *
     * It settles on its own echo from the stream or on the send's answer, and a
     * window that was not in front - the desktop app minimized to the tray, a
     * tab behind another - could miss both: the frame arrived while the one
     * fetch slot was held or the connection was being handed between tabs, and
     * the reload after the send answered was the router's to run whenever it
     * got round to it. The draft then sat on "sending" until the conversation
     * was opened again, for a message everybody else had already read. So while
     * any draft is waiting, the newest messages are read again on a timer and
     * the moment the window comes back, and what they hold settles it.
     */
    const waiting = pending.length > 0;
    useEffect(() => {
        if (!waiting) return;
        // Sooner again whenever the reader comes back, later each time a read
        // finds nothing, and never while the tab is hidden: coming back, or
        // focusing the window, reads at once, which is the moment it matters.
        let wait = PENDING_RECHECK_MS;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const schedule = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(tick, wait);
        };
        const recheck = () => {
            settle(held.current);
            void catchUp();
        };
        const tick = () => {
            timer = null;
            if (document.visibilityState === "hidden") return;
            recheck();
            wait = Math.min(wait * 2, PENDING_RECHECK_MAX_MS);
            schedule();
        };
        const onReturn = () => {
            if (document.visibilityState !== "visible") return;
            wait = PENDING_RECHECK_MS;
            recheck();
            schedule();
        };
        schedule();
        document.addEventListener("visibilitychange", onReturn);
        window.addEventListener("focus", onReturn);
        return () => {
            if (timer) clearTimeout(timer);
            document.removeEventListener("visibilitychange", onReturn);
            window.removeEventListener("focus", onReturn);
        };
    }, [waiting, catchUp, settle]);

    /** Scroll to a message that is already drawn, and light it. */
    const landOn = useCallback((messageId: string): boolean => {
        const element = document.getElementById(`message-${messageId}`);
        if (!element) return false;
        // The newest message - what a message notice nearly always points at -
        // is where the conversation opens anyway: at the bottom, following it.
        // Centered instead, the list stopped following, and whatever loaded under
        // it afterwards (a picture, a link's preview) pushed the view up past
        // the bottom it should have stayed at.
        if (!newerThanRef.current && held.current[held.current.length - 1]?.id === messageId) {
            following.current = true;
            const list = scroller.current;
            if (list) list.scrollTop = list.scrollHeight;
            foot.current?.scrollIntoView({ block: "end" });
            setAway(false);
        } else {
            following.current = false;
            // The conversation has stopped settling, whatever the clock says. This
            // is what a link to a message was fighting: the first second after a
            // conversation opens, the list insists on the bottom every frame, so
            // landing on an older message inside that second was undone before
            // anybody saw it - the message was pointed at and the screen was at the
            // newest line.
            settling.current = 0;
            element.scrollIntoView({ block: "center" });
            if (scroller.current) {
                readingAt.current = readingPosition(scroller.current);
                setAway(readingOlder(scroller.current));
            }
        }
        setHighlight(messageId);
        setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
        return true;
    }, []);

    /**
     * A message that was never in the channel's own list, opened where it does
     * live: under the root of its thread.
     *
     * A reply is not in the channel - the list leaves it out on purpose, so its
     * root's reply count is the only thing pointing at it - which means walking
     * backwards for one can only ever end in "not found". A link to a reply is
     * an ordinary thing to be handed, though: a mention inside a thread, a
     * message toast, a reported message. So the last question the jump asks is
     * the server's: is this a reply, or is it really out of reach.
     *
     * Answers whether it opened one.
     */
    const openThreadOf = useCallback(
        async (messageId: string): Promise<boolean> => {
            const result = await actions.readThreadAction(messageId, unlockProofFor(channelId));
            const root = threadRootFor(result.messages ?? [], messageId);
            if (!root) return false;
            setThread(root);
            setThreadHighlight(messageId);
            setTimeout(() => setThreadHighlight(null), HIGHLIGHT_MS);
            return true;
        },
        [channelId]
    );

    /**
     * The window swapped for the one around a message a link points at: the
     * target, half a page either side, and the cursors to carry on from in both
     * directions - the history above it as the reader scrolls up, the rest of
     * the conversation below it as they scroll down, and the jump to the present
     * for as long as there is more below.
     */
    const showAround = useCallback(
        (around: FoundWindow) => {
            following.current = false;
            settling.current = 0;
            anchor.current = null;
            setUnseen(0);
            olderThanRef.current = around.olderThan;
            newerThanRef.current = around.newerThan;
            setOlderThan(around.olderThan);
            setNewerThan(around.newerThan);
            show(around.messages);
            settle(around.messages);
        },
        [settle, show]
    );

    // The sentence a jump last put up, so landing somewhere afterwards takes
    // that one down and leaves any other alone.
    const jumpError = useRef("");

    /**
     * Scroll to a message, however far back it is.
     *
     * Waits for the server's window first: the screen opens on what this device
     * kept, which is older than the message a notice was just about, and looking
     * there told the reader a message was out of reach a moment before it was
     * drawn under the error. A message the window does not hold is read with
     * the page around it in one request - no walk back through every page in
     * between - and the only failure shown is the server's own reason.
     */
    const jumpTo = useCallback(
        async (messageId: string) => {
            const outcome = await jumpToMessage(messageId, {
                fresh: () => newestRead.current,
                drawn,
                landOn,
                readAround: (target) =>
                    actions
                        .readAroundAction({
                            channelId,
                            messageId: target,
                            proof: unlockProofFor(channelId)
                        })
                        .catch(() => ({ error: "" })),
                showWindow: showAround,
                openThread: openThreadOf
            });
            if (outcome.kind === "landed" || outcome.kind === "thread") {
                const shown = jumpError.current;
                jumpError.current = "";
                if (shown) setError((current) => (current === shown ? "" : current));
                return;
            }
            const text =
                outcome.kind === "failed"
                    ? outcome.error || t("channelView.jumpFailed")
                    : t(JUMP_MISSING[outcome.reason]);
            jumpError.current = text;
            setError(text);
        },
        [channelId, landOn, openThreadOf, showAround, t]
    );

    /**
     * Arrived by answering a call.
     *
     * The card outside the conversation carries the answer in the address rather
     * than joining from where it stands: one place opens a microphone, and it is
     * this one. Taken out of the address as soon as it is acted on, or a reload
     * an hour later would put somebody back into a room they had left.
     */
    const answering = params.get("answer");
    const answered = useRef<string | null>(null);
    useEffect(() => {
        // Cleared once the address is: the next call answered on this same
        // screen (the phone app opens it in place now) is acted on too.
        if (!answering) {
            answered.current = null;
            return;
        }
        if (answered.current === answering) return;
        answered.current = answering;
        router.replace(`/chat/c/${channelId}`, { scroll: false });
        // Drawn now - the reader and whoever is known to be there - and joined once
        // the seat exists, so answering never shows an empty room.
        // Only from no call at all: a call somewhere else is kept until this one
        // has its seat, so a refused answer does not cost the reader that one.
        const ahead = heldSession.current
            ? null
            : { meetingId: answering, channelId, title: callTitle, pending: true };
        if (ahead) enter(ahead, false);
        void runAction(() => takeSeat(answering, channelId), setError).then((result) => {
            if (result?.error) setError(result.error);
            if (result?.meetingId) {
                enter(
                    {
                        meetingId: result.meetingId,
                        channelId,
                        title: callTitle,
                        ...placed(result)
                    },
                    false
                );
            } else if (ahead) abandon(ahead);
            checkCall();
        });
    }, [answering, channelId, router, checkCall, enter, abandon, callTitle]);

    /**
     * Arrived to answer somebody privately.
     *
     * The message is named in the address for the same reason a call answer is:
     * getting here is a navigation, and a navigation carries nothing but its
     * address. It is fetched rather than passed, because it was said in a room
     * this screen has never loaded - and it is fetched through the server, which
     * checks that whoever is asking can read that room before it hands over a
     * word of it.
     *
     * Taken out of the address as soon as it is acted on, so a reload tomorrow
     * does not put the bar back over an empty box.
     */
    const quoting = params.get("quote");
    const quotedFrom = params.get("from");
    const quoted = useRef<string | null>(null);
    useEffect(() => {
        if (!quoting || quoted.current === quoting) return;
        quoted.current = quoting;
        router.replace(`/chat/c/${channelId}`, { scroll: false });
        const proof = quotedFrom ? unlockProofFor(quotedFrom) : null;
        void runAction(() => polls.carriedMessage(quoting, proof), setError).then((result) => {
            if (result?.carried) setCarried(result.carried);
        });
    }, [channelId, quoting, quotedFrom, router]);

    // Leaving the conversation drops it. What is on the bar is about this box in
    // this room; carrying it to the next one would offer to answer a stranger's
    // message in a conversation that has nothing to do with it.
    //
    // On a change of conversation and never on arriving at one: the effect above
    // strips the address as soon as it has read it, which re-runs everything
    // here with no quote in it - and a reset that fired then would wipe the
    // message it had just gone and fetched.
    const lastRoom = useRef(channelId);
    useEffect(() => {
        if (lastRoom.current === channelId) return;
        lastRoom.current = channelId;
        setCarried(null);
        quoted.current = null;
    }, [channelId]);

    // The message being answered, taken back while the box was open.
    //
    // The server refuses the reply - answering something that is no longer there
    // would land a quote of a tombstone - so the bar over the composer goes as
    // soon as the deletion arrives, rather than waiting for somebody to finish
    // typing and be told no.
    useEffect(() => {
        if (!replyingTo || !messages) return;
        const still = messages.find((entry) => entry.id === replyingTo.id);
        if (still?.deleted) setReplyingTo(null);
    }, [messages, replyingTo]);

    // A link straight to a message. Waits for the first page rather than racing
    // it: the message may well be on it, and the jump itself waits on the
    // server's page too, since what is drawn first is this device's copy.
    //
    // And waits for the channel, which arrives from the rail's own fetch. Until
    // it does this screen is a skeleton with no list in it, so a jump that
    // started here searched a document the messages were not in yet and gave up
    // on the first pass.
    useEffect(() => {
        if (!channel || !messageId || messages === null || landed.current === messageId) return;
        landed.current = messageId;
        void jumpTo(messageId);
    }, [channel, messageId, messages, jumpTo]);

    /**
     * A link to a message in this same conversation, followed without leaving it.
     *
     * The address of a message is the conversation's with the message on the
     * end, so pressing one quoted here is a navigation to the room already open:
     * it unmounts this screen, fetches the conversation again and redraws every
     * line of it, to arrive where scrolling gets in a frame. The reader sees the
     * room they were reading blink out and come back.
     *
     * So the scroll happens instead, and the address is written rather than
     * navigated to - the line is still what a copied URL or a reload lands on,
     * which is the whole of what the route was giving. Written and not pushed:
     * this is the same page it already was, and a back button that walks through
     * every message somebody glanced at is not a history anybody wants.
     */
    const jumpHere = useCallback(
        (target: string) => {
            window.history.replaceState(null, "", `/chat/c/${channelId}/${target}`);
            // Whatever the address says now has been landed on, so the effect
            // above does not walk back to it a second time.
            landed.current = target;
            void jumpTo(target);
        },
        [channelId, jumpTo]
    );

    /**
     * The ticks, asked for again.
     *
     * The other person read the conversation. Nothing about the messages
     * changed, so reloading is the wrong tool: it replaces every message on
     * screen and takes a reader who had walked up into the history back down to
     * the newest line. Only this reader's own messages that are not already
     * read are asked about, so a group channel - where there are no ticks at
     * all - asks nothing.
     *
     * Capped at what one request may carry, newest first. The window is only
     * trimmed while the reader is at the live end, so somebody reading further up
     * while a conversation runs holds more than that - and a list one over the
     * limit is refused whole, which stopped the ticks moving at all with nothing
     * on screen to say why.
     */
    const freshenReceipts = useCallback(async () => {
        const waiting = held.current
            .filter(
                (entry) =>
                    entry.authorId === viewerId &&
                    entry.receipt !== null &&
                    entry.receipt !== "read"
            )
            .map((entry) => entry.id)
            .slice(-core.MAX_CHAT_RECEIPTS);
        if (waiting.length === 0) return;

        const { receipts } = await polls.receipts({ channelId, messageIds: waiting });
        if (Object.keys(receipts).length === 0) return;
        setMessages(
            (current) =>
                current?.map((entry) =>
                    receipts[entry.id] ? { ...entry, receipt: receipts[entry.id]! } : entry
                ) ?? current
        );
    }, [channelId, viewerId]);

    /**
     * The ticks asked for once per run of frames rather than once per frame.
     *
     * Every member's read and every device's delivery is a frame, and each one
     * asked again while any of this reader's messages was short of "read" - in
     * a group where one member never reads, that was a server action per frame
     * from every open tab, for ever. A run is gathered for a moment, one read is
     * on the wire at a time, and frames that come during it owe one more.
     */
    const receiptsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const receiptsAsking = useRef(false);
    const receiptsOwed = useRef(false);
    const askReceipts = useCallback(() => {
        if (receiptsAsking.current) {
            receiptsOwed.current = true;
            return;
        }
        if (receiptsTimer.current) return;
        receiptsTimer.current = setTimeout(() => {
            receiptsTimer.current = null;
            receiptsOwed.current = false;
            receiptsAsking.current = true;
            void freshenReceipts()
                .catch(() => undefined)
                .finally(() => {
                    receiptsAsking.current = false;
                    if (receiptsOwed.current) askReceiptsAgain.current();
                });
        }, RECEIPTS_SETTLE_MS);
    }, [freshenReceipts]);
    const askReceiptsAgain = useRef(askReceipts);
    askReceiptsAgain.current = askReceipts;
    useEffect(
        () => () => {
            if (receiptsTimer.current) clearTimeout(receiptsTimer.current);
            receiptsTimer.current = null;
            receiptsOwed.current = false;
        },
        [channelId]
    );

    /**
     * Messages already on screen that somebody else edited, reacted to or
     * deleted, read again and swapped in where they are.
     *
     * The catch-up cannot do this: it asks for what is newer than the newest
     * message held, and a changed message is not newer - which is how a
     * deletion stayed on every other screen until it was reloaded. One that
     * does not come back is gone, and leaves; a cursor that pointed at it moves
     * to its neighbor, or the next page would be asked from an id that no
     * longer exists.
     */
    const freshenChanged = useCallback(
        async (named: readonly string[]) => {
            const asked = changedTargets(held.current, named);
            if (asked.length === 0) return;
            const results = await Promise.all(
                inBatches(asked, MAX_REREAD).map((messageIds) =>
                    polls.reread({
                        channelId,
                        messageIds,
                        proof: unlockProofFor(channelId)
                    })
                )
            );
            const fresh: ChatMessageView[] = [];
            for (const result of results) {
                if (!result.messages) return;
                fresh.push(...result.messages);
            }
            // Polar's answer to a "Try again" is its earlier message rewritten;
            // a reaction or an edit to somebody's message says nothing about
            // whether they are typing, so only an agent's change stops it.
            setTypists((current) =>
                withoutWriters(
                    current,
                    fresh.filter((message) => message.fromAgent)
                )
            );
            const next = applyChanged(held.current, asked, fresh);
            if (next === held.current) return;
            if (next.length === 0) {
                void load();
                return;
            }
            const ids = new Set(next.map((message) => message.id));
            if (olderThanRef.current && !ids.has(olderThanRef.current)) {
                olderThanRef.current = next[0]?.id ?? null;
                setOlderThan(olderThanRef.current);
            }
            if (newerThanRef.current && !ids.has(newerThanRef.current)) {
                newerThanRef.current = next[next.length - 1]?.id ?? null;
                setNewerThan(newerThanRef.current);
            }
            show(next);
        },
        [channelId, load, show]
    );

    /** Where the pins hear about this conversation's frames - see `usePins`,
     *  which is set up further down and fills this in. */
    const pinFrames = useRef<(frame: ChatFrame) => void>(() => {});

    useChatStream(
        useCallback(
            (frame) => {
                if (frame.kind === "posted" && frame.channels.includes(channelId)) {
                    const named = frame.changed?.[channelId];
                    if (named)
                        void freshenChanged(named)
                            .catch(() => undefined)
                            .finally(() => void catchUp());
                    else void catchUp();
                    checkCall();
                }
                pinFrames.current(frame);
                // Somebody caught up in here. Their own screens take a count
                // down; this one moves the ticks under its own messages, which
                // used to sit on "sent" until the conversation was reopened.
                // A device of theirs picking the messages up moves them too,
                // from one tick to two.
                if (
                    (frame.kind === "read" || frame.kind === "delivered") &&
                    frame.channelId === channelId &&
                    frame.userId !== viewerId
                ) {
                    askReceipts();
                }
                // The count beside the call button, kept honest. Nothing is
                // posted when somebody joins or leaves a call, so before this
                // frame existed the number was whatever it happened to be when
                // this screen last had another reason to ask - which is how one
                // tab said one, another said two, and neither was right.
                //
                // The frame carries the count and not the faces, so the faces are
                // read again: somebody arriving, leaving or muting is what sent
                // it, and the roster outside the call has to show that.
                if (frame.kind === "call" && frame.channelId === channelId) {
                    if (frame.state === "ended" || frame.count === 0) setLive(null);
                    else {
                        setLive((current) => ({
                            meetingId: frame.meetingId,
                            count: frame.count,
                            people: current?.meetingId === frame.meetingId ? current.people : []
                        }));
                        checkCall();
                    }
                }
                onDraftFrame(frame);
                if (frame.kind === "typing" && frame.channelId === channelId) {
                    // The same list while they keep typing: only the time
                    // moves, and that lives in a ref the expiry reads.
                    setTypists((current) =>
                        withTypist(
                            current,
                            {
                                userId: frame.userId,
                                name: frame.name,
                                activity: frame.activity ?? "typing",
                                at: Date.now()
                            },
                            typedAt.current
                        )
                    );
                }
            },
            [channelId, askReceipts, catchUp, checkCall, freshenChanged, onDraftFrame]
        ),
        undefined,
        // The stream reached this tab after the page read the conversation, or
        // came back after a gap: a message posted in between was published to
        // nobody here and only the server has it. The device that opened the
        // conversation just as another device of the account sent its next
        // message never showed that message (the second-computer scenario in
        // device-trust.e2e.ts). Caught up once the newest read is in.
        useCallback(() => {
            void newestRead.current.then(() => catchUp());
        }, [catchUp])
    );

    // Typists expire on their own rather than on a frame saying they stopped:
    // there is no such frame, because a browser that closes mid-sentence would
    // never send it and the dots would stay up forever.
    useEffect(() => {
        if (typists.length === 0) return;
        const timer = setInterval(() => {
            // The same list when nobody expired: a new one every second would
            // redraw this whole screen for as long as somebody kept typing.
            setTypists((current) => liveTypists(current, typedAt.current, Date.now()));
        }, 1000);
        return () => clearInterval(timer);
    }, [typists.length]);

    // The patches - a star, a reaction, an edit, a delete - change the window
    // without going through `show`, so this is what keeps the two in step.
    useEffect(() => {
        held.current = messages ?? [];
    }, [messages]);

    /**
     * Answer whoever wrote a message, privately.
     *
     * The conversation with them is opened first and the dialog only after, so
     * somebody whose direct messages that person does not accept is told before
     * they have written anything rather than after. It is a find rather than a
     * create where one already exists, which is why there is nothing here about
     * whether they have spoken before.
     *
     * That round trip is the reason for `opening`. Between the menu closing and
     * the dialog appearing there was nothing on screen at all, so on a slow
     * answer the item read as broken and got pressed again - which is a second
     * conversation being asked for. It says who is being answered while it
     * waits, and the second press does nothing until the first has landed.
     */
    const replyPrivately = useCallback(
        async (message: ChatMessageView) => {
            const authorId = message.authorId;
            if (!authorId) return;
            if (opening.current) return;
            opening.current = authorId;
            setOpeningName(message.authorName ?? "them");
            const result = await runAction(
                () => actions.openDirectAction({ userIds: [authorId] }),
                setError
            );
            opening.current = null;
            setOpeningName(null);
            if (!result || result.error || !result.id) return;
            // Straight there, with the message named in the address. That
            // conversation draws its own bar from it - see `carried` - so answering
            // privately ends up looking exactly like answering anything else, which
            // is the whole point: a dialog with a box of its own was a second way to
            // write a message, and people already know the first one.
            router.push(`/chat/c/${result.id}?quote=${message.id}&from=${message.channelId}`);
        },
        [router]
    );

    /**
     * Walk into a voice channel, because somebody pressed it.
     *
     * A voice channel is a room: pressing its name is how somebody says they
     * want to be in it, and asking them to press a second button inside is a
     * step that exists for no reason they can see. It is also what every other
     * client does, so the button was a difference nobody was asking for.
     *
     * The cost is real and worth naming: it opens a microphone on a press. What
     * keeps that from being frightening is that the room remembers whether this
     * browser was muted last time and joins that way - see `call-muted` - so
     * somebody who mutes once stays muted every time after.
     *
     * **The press travels in the address, and is taken out of it once acted on.**
     * The same arrangement the answer above uses, and for the same reason. Read
     * off the screen being open instead, "pressed the room" and "have the room
     * on screen" are one fact, and they are not: reloading the page put somebody
     * straight back into a call they had just left, a link opened in a second tab
     * joined from an address alone, and a browser reopening yesterday's windows
     * opened a microphone in a room nobody had touched that morning. Reading what
     * was said in a room is not the same act as walking into it - and for the
     * times it is, the strip above the conversation is one press.
     *
     * It never happens to somebody already in a call, wherever that call is.
     * `enter` replaces whatever this browser was in, so walking in would mean
     * that opening a voice channel to see who is in it hangs up the conversation
     * you are having - silently. While a call is held, the strip's button is the
     * way in, and moving rooms stays deliberate.
     */
    const pressed = params.get("join");
    useEffect(() => {
        // Waited for rather than guessed: which kind of room this is decides
        // whether there is anything to walk into, and the list arrives a moment
        // after the screen does.
        if (!pressed || !channel || walkedIn.current === channelId) return;
        walkedIn.current = channelId;
        router.replace(`/chat/c/${channelId}`, { scroll: false });
        if (channel.kind !== "voice" || callsOff || session) return;

        setJoining(true);
        void runAction(() => callRequests.startCall(channelId), setError).then((result) => {
            setJoining(false);
            if (!result) return;
            // Said, not swallowed: a full voice room or a person who takes no calls
            // is a refusal the reader has to be able to read.
            if (result.error) {
                setError(result.error);
                return;
            }
            if (!result.meetingId) {
                setError("That room could not be opened. Try again.");
                return;
            }
            // Without a camera, whoever they are: a voice channel is voice, and
            // the camera is one press away inside it.
            enter(
                { meetingId: result.meetingId, channelId, title: callTitle, ...placed(result) },
                false
            );
            checkCall();
        });
    }, [callTitle, callsOff, channel, channelId, checkCall, enter, pressed, router, session]);

    // Joining a game from its card or an invitation: into this conversation's
    // call first, through the call's own checks, then the game is handed to the
    // call to claim a seat in - see `activity-join`. Never walks out of another
    // call: the card says so instead.
    const activityAsked = params.get("activity");
    const activityTaken = useRef<string | null>(null);
    useEffect(() => {
        if (!activityAsked || !channel || activityTaken.current === activityAsked) return;
        activityTaken.current = activityAsked;
        router.replace(`/chat/c/${channelId}`, { scroll: false });
        void readActivityCard(activityAsked)
            .then((found) => {
                if (!found || found.channelId !== channelId || found.refusal) return;
                // A lobby has no call to start: its own page.
                if (found.meetingId === null) {
                    router.push(found.href);
                    return;
                }
                if (callsOff) return;
                const meetingId = found.meetingId;
                if (session) {
                    if (session.meetingId === meetingId) requestActivityJoin(meetingId, found.game);
                    return;
                }
                setJoining(true);
                void runAction(() => callRequests.startCall(channelId), setError).then((result) => {
                    setJoining(false);
                    if (!result) return;
                    if (result.error) {
                        setError(result.error);
                        return;
                    }
                    if (!result.meetingId) return;
                    requestActivityJoin(result.meetingId, found.game);
                    enter(
                        {
                            meetingId: result.meetingId,
                            channelId,
                            title: callTitle,
                            ...placed(result)
                        },
                        false
                    );
                    checkCall();
                });
            })
            .catch(() => undefined);
    }, [activityAsked, callTitle, callsOff, channel, channelId, checkCall, enter, router, session]);

    // Messages with files on their way are rows of the conversation too, in the
    // order they were sent - see `outgoingMessage`.
    const shown = useMemo(() => {
        const stored = messages ?? [];
        const going = unlandedOutgoing(outgoing, stored).map((one) =>
            outgoingMessage(one, { channelId, authorId: viewerId, authorName: viewerName })
        );
        return withSending(withChanges(stored, changes), [...pending, ...going]);
    }, [messages, changes, pending, outgoing, channelId, viewerId, viewerName]);
    const rows = useMemo(
        () => (drafting.length ? [...shown, ...drafting] : shown),
        [shown, drafting]
    );

    /** Put the newest message on screen. */
    const stick = useCallback(() => {
        const element = scroller.current;
        if (!element) return;
        element.scrollTop = element.scrollHeight;
        if (element.scrollHeight > 0) lastPlace.current = listPlace(element);
        // Twice, and the second one is the one that works on a phone: the block
        // above is right for a list that has finished laying itself out, and
        // this is right for one that has not.
        foot.current?.scrollIntoView({ block: "end" });
    }, []);

    /**
     * Where the reader ends up after the list changes shape.
     *
     * Two cases, and they are opposites. A page added above (or dropped from
     * above) moves everything under it by its own height, so the reader is put
     * back on the line they were reading - that is what `anchor` holds. Anything
     * else, for a reader who was at the bottom, means following the bottom.
     *
     * A layout effect rather than an ordinary one: this runs before the browser
     * paints, so nobody sees the list at the wrong offset first.
     */
    useLayoutEffect(() => {
        const element = scroller.current;
        if (!element) return;
        if (following.current) {
            // The end is the end whatever was added above it. A line held from
            // the top of a list not yet scrolled would keep the reader up there.
            anchor.current = null;
            stick();
            readingAt.current = null;
        } else if (anchor.current !== null) {
            keepReading(element, anchor.current);
            anchor.current = null;
            readingAt.current = readingPosition(element);
        } else readingAt.current = keepReading(element, readingAt.current);
        setAway(readingOlder(element));
    }, [rows, listNode, stick]);

    /**
     * Stay at the bottom while the conversation is still settling.
     *
     * The reason a reload did not land at the newest message: the list is
     * scrolled the moment it renders, and then the pictures, the link cards and
     * the players finish loading and push it taller. Every one of those is
     * height that appears after the scroll. So while the reader is at the
     * bottom, the bottom is followed as the content grows.
     */
    useEffect(() => {
        const element = listNode;
        if (!element || typeof ResizeObserver === "undefined") return;
        const watcher = new ResizeObserver(() => {
            if (anchor.current !== null) return;
            if (following.current) stick();
            // Height that arrived above the reader - a picture, a link card, a
            // player - would otherwise push the line they are reading down the
            // screen. The list opts out of the browser's own scroll anchoring
            // because it fights the bottom, so this is that anchoring, done
            // here for a reader who is not at the bottom.
            else readingAt.current = keepReading(element, readingAt.current);
            setAway(readingOlder(element));
        });
        // The list itself too: a keyboard, a reply bar or a banner makes the
        // window shorter without anything in it changing size.
        watcher.observe(element);
        for (const child of element.children) watcher.observe(child);
        const added = new MutationObserver((changes) => {
            for (const change of changes)
                for (const node of change.addedNodes)
                    if (node instanceof Element) watcher.observe(node);
        });
        added.observe(element, { childList: true });
        return () => {
            added.disconnect();
            watcher.disconnect();
        };
    }, [listNode, stick]);

    /**
     * Insist, for the first second of a conversation.
     *
     * A phone lays a conversation out several times before it settles - the
     * address bar retracts, a font swaps, every picture arrives - and each of
     * those is height appearing under a list that was already scrolled. One
     * scroll at render is not enough there, which is why it opened part way up.
     */
    useEffect(() => {
        if (messages === null) return;
        let frame = 0;
        const until = settling.current;
        const again = () => {
            if (Date.now() > until || !following.current) return;
            stick();
            frame = requestAnimationFrame(again);
        };
        frame = requestAnimationFrame(again);
        return () => cancelAnimationFrame(frame);
    }, [messages, stick]);

    /**
     * Catching up on what is actually on screen.
     *
     * Called rather than only watched, because being at the live end is a ref and
     * a ref changes without a render. Pressing "3 new messages" on a whole window
     * scrolls and nothing else - the list it marks is the list it already had - so
     * an effect on the messages alone left the reader looking straight at the
     * newest line with the channel still bold in the rail. Scrolling back down by
     * hand is the same moment.
     *
     * The rail is not refreshed here. The read is announced, and this tab is in
     * that frame's audience like every other screen this person has open, so
     * asking for the list again as well is the same three queries twice.
     */
    const catchUpMark = useCallback(
        (deliberate = false) => {
            if (!following.current) return;
            // Being at the live end is not the same as reading it. A tab in the
            // background, a minimized window, or a browser with something on top of it
            // is a conversation nobody is looking at - and marking those messages read
            // loses them twice over, because the notification that would have said so is
            // suppressed for exactly the same reason. See `components/use-attention`.
            //
            // Except when somebody just did something. Pressing "3 new messages",
            // scrolling back down by hand, or coming back to the tab are all the reader
            // demonstrating they are here, which is better evidence than anything a
            // browser will tell us - and `hasFocus` is false in places a person is
            // plainly reading, so a gesture must not have to argue with it.
            if (!deliberate && !attending.current) return;
            // A tab opened in the background has not been read either, however
            // it was opened: nobody can be reading a page that is not shown.
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            // Never past a sealed message this device has not shown: "seen" means it was read (BUG-0102, BUG-0127).
            const newest = readableUpTo(held.current, unreadSealed(viewerId, sealedUnreadHere));
            if (!newest || marked.current === newest.id) return;
            marked.current = newest.id;
            heldBack.current = false;
            // Read on this tab now - the rail, the badge and the tab icon drop it
            // in the same frame - and on the server in the background, through a
            // plain request rather than an action, which would wait in line behind
            // whatever this screen is loading or sending. See `lib/chat/read-marks`.
            readMarks.markRead(channelId, newest.id, newest.createdAt);
            // What announced these messages while nobody was looking has been
            // answered now, and a notice left behind would send the reader back
            // to something they have just read.
            closeDesktopNotice(`message:${channelId}`);
            dismissToast(`message:${channelId}`);
            // Whether a read actually went out, which is what lets the caller below
            // tell "nothing to mark yet" apart from "marked".
            return true;
        },
        [channelId, dismissToast, viewerId]
    );

    catchUpMarkRef.current = catchUpMark;

    /**
     * Being read right now: at the newest line, in a tab that is shown and in
     * front, and not put back to unread from here. Asked whenever a count is
     * drawn, so a message landing here while it is true is never counted at all
     * - whether the rail's answer or the messages arrive first. The same
     * conditions `catchUpMark` reads by, which is what marks it a moment later.
     */
    useEffect(
        () =>
            readMarks.watchReading(
                channelId,
                () =>
                    !heldBack.current &&
                    following.current &&
                    attending.current === true &&
                    document.visibilityState !== "hidden"
            ),
        [channelId, attending]
    );

    /**
     * The first pass is somebody opening this conversation, and every pass after it
     * is messages arriving on their own.
     *
     * That is the whole difference the attention guard cares about. Navigating here
     * is a person deciding to read, and it must not have to argue with what the
     * browser says about the window - `hasFocus` is false in places somebody is
     * plainly reading, and a conversation that would not clear on being opened is a
     * worse bug than the one being fixed. What has to prove attention is the quiet
     * case: a thread left open while its reader is somewhere else entirely.
     */
    // Not `opening`: that name is taken further up by the round trip that opens a
    // conversation with somebody from their message, and reusing it here resolved
    // against theirs rather than shadowing it.
    const firstPass = useRef(true);
    useEffect(() => {
        firstPass.current = true;
    }, [channelId]);

    /**
     * A pass over what is on screen, still counted as the opening until the
     * server's own window has been marked through (BUG-0310).
     *
     * Not spent on the first mark: a conversation opens on this device's copy of
     * it, and the newer messages the server's window brings a moment later are
     * part of the same opening. Spending it on the copy left those to prove
     * attention - which the WebView of the Android app never did - and the
     * sender's ticks stopped at delivered for a message on the reader's screen.
     * Nor on a pass held back at a sealed row still opening: the row opening
     * calls this again (`onSealedOpened`), and that is still the opening too.
     */
    const passOnOpening = useCallback(() => {
        // Asked before the pass too: a message landing after the window was marked
        // through is not part of the opening, and has to prove attention.
        const spend = () => {
            if (!firstPass.current || freshFor.current !== channelId) return;
            const readable = readableUpTo(held.current, unreadSealed(viewerId, sealedUnreadHere));
            if (readable ? marked.current === readable.id : held.current.length === 0)
                firstPass.current = false;
        };
        spend();
        catchUpMark(firstPass.current);
        spend();
    }, [catchUpMark, channelId, viewerId]);

    useEffect(() => {
        passOnOpening();
    }, [messages, passOnOpening]);

    // A sealed row's words landing changes nothing this screen holds, so the read
    // it held back is sent from here, late rows (a key arriving) included.
    useEffect(
        () =>
            onSealedOpened((opened) => {
                if (opened === channelId) passOnOpening();
            }),
        [channelId, passOnOpening]
    );

    const messagesLoaded = useRef(false);
    useEffect(() => {
        messagesLoaded.current = messages !== null;
    }, [messages]);

    /**
     * Leaving before the opening pass could mark anything.
     *
     * That pass waits for the messages, and opening a conversation and going
     * straight back - to see who it was, or because the preview said it all - is
     * over before they land. The rail kept it bold, and "I opened it and it did
     * not go read" is how that was reported. Opening it was the reader deciding to
     * read it, so leaving still catches the whole conversation up - unless the
     * page was hidden the whole time, which nobody reads.
     */
    useEffect(
        () => () => {
            if (messagesLoaded.current) return;
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            const undo = readMarks.readThrough([
                { id: channelId, lastMessageAt: lastMessageAt.current }
            ]);
            void signals
                .markChannelsRead({ channelIds: [channelId] })
                .then((result) => {
                    if (result.error) undo();
                })
                .catch(undo);
            closeDesktopNotice(`message:${channelId}`);
        },
        [channelId]
    );

    /** The room's pins, the message being given a length, and the list. */
    const pins = usePins(channelId);
    /** The channel whose age gate was answered in this tab - see `gated`. */
    const [ageConfirmedHere, setAgeConfirmedHere] = useState<string | null>(null);
    pinFrames.current = pins.onFrame;
    const [pinning, setPinning] = useState<ChatMessageView | null>(null);
    const [pinsOpen, setPinsOpen] = useState(false);

    /**
     * Pin a message for everybody, or take its pin off.
     *
     * Pinning asks how long first; unpinning does not, the way WhatsApp does it.
     * The unpin is taken off the bar at once and put back if the server refuses.
     */
    const pinOrUnpin = useCallback(
        async (message: ChatMessageView, pinned: boolean) => {
            if (!pinned) {
                setPinning(message);
                return;
            }
            const before = pins.pins;
            pins.setPins(
                (current) => current?.filter((entry) => entry.message.id !== message.id) ?? current
            );
            const result = await runAction(() => actions.unpinAction(message.id), setError);
            if (!result || result.error) {
                pins.setPins(before);
                if (result?.error) setError(result.error);
            }
        },
        [pins.pins, pins.setPins]
    );

    /**
     * Keep a message, or stop keeping it.
     *
     * Changed in place rather than by reloading the conversation. Reloading it
     * replaced every message on screen, and the list follows the bottom when the
     * reader is at it - so pressing the star threw the reader down the page,
     * away from the message they had just kept. A star is one boolean on one
     * row; nothing else about the conversation changed.
     */
    const star = async (message: ChatMessageView) => {
        const mark = (starred: boolean) =>
            setMessages(
                (current) =>
                    current?.map((entry) =>
                        entry.id === message.id ? { ...entry, starred } : entry
                    ) ?? current
            );

        mark(!message.starred);
        const result = await runAction(() => actions.starAction(message.id), setError);
        // Put it back if the server disagreed, or said nothing at all.
        mark(result?.on ?? message.starred);
    };

    /**
     * Send.
     *
     * With no files it stays optimistic: the line is on screen before the server
     * answers, which is the whole feel of a chat. With files it cannot be - the
     * bytes have to be written before the message exists - so it posts to the
     * route and waits, and the composer having shown the staged files all along
     * is what stops that wait from looking like nothing happened.
     */
    /**
     * What this reader has waiting here.
     *
     * Read when the conversation opens and again whenever one is added, sent or
     * taken back - never on a timer. The list only changes because this browser
     * changed it, or because the hour came and the message became an ordinary
     * message, which arrives on the stream like any other.
     */
    const [scheduled, setScheduled] = useState<readonly ScheduledShown[]>([]);
    const loadScheduled = useCallback(async () => {
        const result = await actions.listScheduledAction(channelId);
        let rows: readonly ScheduledMessageView[] = result.scheduled ?? [];
        // A sealed one whose conversation rekeyed waits for a device of its
        // writer to seal it again: this one, now, when it can. Once per read,
        // and the list read again only when something was actually sealed.
        if (sealedChatActive() && (await resealDue(channelId, rows)) > 0) {
            rows = (await actions.listScheduledAction(channelId)).scheduled ?? rows;
        }
        setScheduled(await openedScheduled(channelId, rows));
    }, [channelId]);

    useEffect(() => {
        setScheduled([]);
        void loadScheduled();
    }, [loadScheduled]);

    /**
     * The same message, written down for later.
     *
     * Two doors, exactly as sending has: text goes through the action, and files
     * go through the route that can write bytes - the bytes have to be on storage
     * before the hour comes, since the browser holding them will be closed.
     */
    const scheduleMessage = async (
        sendAt: string,
        body: string,
        files: readonly File[]
    ): Promise<{ error?: string }> => {
        const answering = replyingTo?.id ?? null;
        let seals: boolean;
        try {
            seals = await sealsSendsIn(channelId);
        } catch {
            // Not knowing whether it seals is never a reason to write it in the clear.
            return { error: t("errors.notSent") };
        }
        if (seals) {
            // Sealed here, now, and only the seal waits on the server: the plain
            // action and route are never the door for a conversation that seals.
            const answered = await sendSealedWithFiles({
                channelId,
                body,
                files,
                sendAt,
                fields: answering ? { replyToId: answering } : {},
                notUploaded,
                notSent: t("errors.notSent"),
                cannotSeal: t("sealedHere.insecureNotSent")
            });
            if (answered !== "sent") return { error: answered.error ?? t("errors.notSent") };
        } else if (files.length > 0) {
            // Uploaded first, exactly as a message sent now is: the bytes have to be
            // on the storage before the hour comes, and streaming them is what lets
            // somebody schedule a recording rather than a screenshot.
            const uploaded: string[] = [];
            // The still and the shape of each picture or video, worked out while
            // the bytes go, so the message arrives at its final size when the
            // hour comes, exactly as one sent now does.
            const stills = files.map((file) => posterFor(file).catch(() => null));
            const shapes = files.map((file, at) =>
                stills[at]!.then((still) => measureMedia(file, still)).catch(() => null)
            );
            for (const file of files) {
                const query = new URLSearchParams({ name: file.name });
                const sent = await sendFile(
                    `/api/chat/channels/${channelId}/uploads?${query.toString()}`,
                    file
                );
                if (!sent.ok) {
                    await Promise.all(uploaded.map((id) => discardUpload(channelId, id)));
                    return { error: notUploaded(sent, file.name) };
                }
                const staged: unknown = JSON.parse(sent.body || "{}");
                uploaded.push(String((staged as { id?: unknown }).id ?? ""));
            }

            const form = new FormData();
            form.set("body", body);
            form.set("sendAt", sendAt);
            if (answering) form.set("replyToId", answering);
            form.set("uploads", JSON.stringify(uploaded));
            const measured = await Promise.all(shapes);
            if (measured.some(Boolean))
                form.set("media", JSON.stringify(measured.map(writeMediaShape)));
            for (const pending of stills) {
                const still = await pending;
                form.append("posters", still ?? new Blob([], { type: "image/jpeg" }));
            }
            const response = await fetch(`/api/chat/channels/${channelId}/scheduled`, {
                method: "POST",
                body: form
            });
            if (!response.ok) {
                const answer: unknown = await response.json().catch(() => null);
                const message =
                    typeof answer === "object" && answer !== null && "error" in answer
                        ? String((answer as { error: unknown }).error)
                        : "That could not be scheduled";
                return { error: message };
            }
        } else {
            const result = await actions.scheduleMessageAction({
                channelId,
                body,
                replyToId: answering,
                forwarded: false,
                sendAt
            });
            if (result.error) return { error: result.error };
        }
        // The bar it answers comes down with it, the way it does when a reply is
        // sent: what was written is no longer pending an answer.
        setReplyingTo(null);
        setCarried(null);
        await loadScheduled();
        return {};
    };

    /**
     * Ask a question with answers under it.
     *
     * The bar the composer is showing is honored the same way a scheduled
     * message honors it, and comes down only once the poll has actually gone:
     * the dialog stays open on a refusal, and clearing the reply under it would
     * leave somebody looking at an error with the thing they were answering
     * already forgotten.
     */
    const [locating, setLocating] = useState(false);
    const createPoll = async (draft: PollDraft): Promise<{ error?: string }> => {
        following.current = true;
        const result = await sendPoll(
            { channelId, ...draft, replyToId: replyingTo?.id ?? null },
            t("errors.pollNotSent")
        );
        if (result.error) return { error: result.error };
        setReplyingTo(null);
        setCarried(null);
        await load();
        refresh();
        return {};
    };

    /**
     * Why one file did not go, in the sender's language.
     *
     * The server's own sentence when it wrote one - it names the storage, the
     * limit, the rule - and otherwise what this tab saw happen: the connection
     * dropped, or every byte went and no answer ever came back.
     */
    const notUploaded = (sent: Sent, name: string): string =>
        notUploadedSaid(sent, {
            noAnswer: t("channelView.fileNoAnswer", { name }),
            dropped: t("channelView.fileDropped", { name }),
            notSent: t("channelView.fileNotSent", { name })
        });

    const send = async (
        body: string,
        files: readonly File[] = [],
        sounds: readonly RecordedSound[] = [],
        spoilers: readonly number[] = [],
        fromDrive: readonly KeptPick[] = [],
        report?: (progress: SendProgress) => void,
        translation?: core.ChatSentTranslation,
        viewOnce: readonly ViewOnceChoice[] = [],
        track?: SendTrack
    ): Promise<SendOutcome> => {
        if (files.length > 0 || fromDrive.length > 0) {
            following.current = true;
            catchUpMark(true);

            // The files go first and the message names them - see `sendWithFiles`.
            const answered = await sendWithFiles({
                channelId,
                body,
                files,
                sounds,
                spoilers,
                fromDrive,
                viewOnce,
                translation,
                report,
                track,
                fields: replyingTo ? { replyToId: replyingTo.id } : {},
                notUploaded,
                notSent: t("errors.notSent"),
                cannotSeal: t("sealedHere.insecureNotSent"),
                beforePost: () => setReplyingTo(null)
            });
            if (answered !== "sent") return answered;
            onSent?.(body);
            await load();
            refresh();
            return;
        }
        onSent?.(body);
        return sendText(body, translation);
    };

    /**
     * What the composer's bar is pointing at, taken and put down.
     *
     * The bar means "the next thing sent answers this", and until now only
     * typing honored it: a GIF or a saved picture chosen from the picker sent
     * itself as an unrelated message and left the bar standing, so the note
     * typed after it answered something the reader believed they had already
     * replied to.
     *
     * The two cases the bar can be showing are the two `messages.send` already
     * knows how to quote: a message in this room, which is a reply, and one
     * carried in from another, which is a forward - and a picture is as good a
     * note on a forward as a sentence.
     */
    const takeReply = (): { messageId: string; forwarded: boolean } | null => {
        const answering = replyingTo
            ? { messageId: replyingTo.id, forwarded: false }
            : carried
              ? { messageId: carried.message.id, forwarded: true }
              : null;
        setReplyingTo(null);
        setCarried(null);
        return answering;
    };

    /** Answers `{ error }` when it was refused, so the box puts the words back with why (never lost with it). */
    const sendText = async (
        body: string,
        translation?: core.ChatSentTranslation
    ): Promise<SendOutcome> => {
        const key = newClientKey();
        const draft = draftMessage({
            id: !replyingTo && carried ? `pending:${++drafts.current}` : `outbox:${key}`,
            channelId,
            authorId: viewerId,
            authorName: viewerName,
            body
        });
        setPending((current) => [...current, draft]);
        following.current = true;
        // Answering is having read what was answered: everything on screen is
        // read now, here and on the server, ahead of the message itself. The
        // send moves the server's mark past it too, but says so to nobody.
        catchUpMark(true);

        const answering = replyingTo?.id ?? null;
        // A message said in another room cannot be a reply here - a reply belongs
        // to the conversation its parent is in - so it goes the way forwarding
        // goes: quoted, with what was typed as the note on top. The bar above the
        // box reads as a reply either way, which is the only part anybody sees.
        const elsewhere = !replyingTo && carried ? carried.message : null;
        // Cleared before the round trip: the bar is about what is being written,
        // and the message has left.
        setReplyingTo(null);
        setCarried(null);

        if (!elsewhere) {
            // Kept on this device first: written offline, or with a request that
            // fails, it survives a reload and goes, in order, when it can.
            if (await outbox.enqueue({ key, channelId, body, replyToId: answering, translation })) {
                outbox.flushOutbox();
                return;
            }
            // Nowhere to keep it (a private window, a WebView without IndexedDB,
            // a full disk): sent at once, with the same key, as it always was.
            const direct = await runAction(
                () => outbox.sendNow({ key, channelId, body, replyToId: answering, translation }),
                setError
            );
            if (direct?.error || !direct?.id) {
                setPending((current) => current.filter((entry) => entry.id !== draft.id));
                // A sealed refusal answers an empty sentence: still not sent, and said - by the box,
                // which keeps the words. One that threw was said already by `runAction`.
                return {
                    error: direct ? refusalWords(direct.error || t("errors.notSent"), t) : ""
                };
            }
            sent.current.set(draft.id, direct.id);
            settle(held.current);
            await load();
            refresh();
            return;
        }

        const result = await runAction(
            () =>
                elsewhere
                    ? actions.forwardAction(
                          {
                              messageId: elsewhere.id,
                              channelId,
                              note: body,
                              translation
                          },
                          unlockProofFor(elsewhere.channelId)
                      )
                    : actions.sendAction({ channelId, body, replyToId: answering, translation }),
            setError
        );
        if (result?.error || !result?.id) {
            setPending((current) => current.filter((entry) => entry.id !== draft.id));
            return { error: result?.error ?? "" };
        }
        sent.current.set(draft.id, result.id);
        // The message may be on screen already: the stream brings it the moment
        // it is stored, often before this answer. Settled now rather than after
        // the reload below, which is one more round trip that can be slow.
        settle(held.current);
        await load();
        refresh();
    };

    /**
     * React, in place.
     *
     * Reloading the conversation for one emoji was the same defect the star had:
     * it replaces every message on screen and, now that the screen holds a
     * window rather than the whole channel, it also throws a reader who is up in
     * the history back down to the newest message. The change is one reaction on
     * one row.
     */
    const patchReaction = (messageId: string, emoji: string, mine: boolean) => {
        const apply = (entry: ChatMessageView): ChatMessageView => withReaction(entry, emoji, mine);
        setMessages(
            (current) =>
                current?.map((entry) => (entry.id === messageId ? apply(entry) : entry)) ?? current
        );
    };

    const react = async (messageId: string, emoji: string) => {
        // As drawn: a reaction still waiting on this device counts as pressed, and
        // one in the reader's sealed set (which the plain row does not carry) is theirs.
        const before = reactedByMe(
            withChanges(held.current, changes).find((entry) => entry.id === messageId),
            emoji
        );
        // Said deterministically rather than as a nudge up or down, so putting
        // it back is the same call with the other answer.
        patchReaction(messageId, emoji, !before);
        // Kept on this device when Polaris does not answer, and drawn as pressed
        // with the clock until it is sent.
        const result = await outbox.changeMessage(
            { op: "react", channelId, messageId, emoji, on: !before },
            setError
        );
        if (result && "queued" in result) return;
        if (result && "error" in result) setError(result.error || actionFailureText());
        patchReaction(
            messageId,
            emoji,
            result && "on" in result && result.on !== undefined ? result.on : before
        );
    };

    /** Change one message on screen, for the things that happen to one message
     *  and must not move anybody's place in the conversation. */
    const patchMessage = (messageId: string, patch: Partial<ChatMessageView>) => {
        setMessages(
            (current) =>
                current?.map((entry) =>
                    entry.id === messageId ? { ...entry, ...patch } : entry
                ) ?? current
        );
    };

    /** A voice room this browser is standing in. The call is what the column is
     *  for while that is true, and the conversation moves to the side of it. */
    const voiceRoom = channel?.kind === "voice" && inCall !== null;

    /** A call between people rather than a room somebody walked into. It gets a
     *  band across the top of the conversation instead of most of the column -
     *  see `call-band`, which is where the reasoning lives. */
    const directCall = channel?.kind === "dm" || channel?.kind === "group";

    /** Which of the three this is, worked out once. It decides both how much of
     *  the column the call takes and how the people in it are drawn, and those
     *  two answers must not be able to disagree with each other. */
    const callPlace: CallPlace = voiceRoom ? "room" : directCall ? "direct" : "channel";
    /** Whether this call has been asked to take the whole column, the
     *  conversation put away behind it. Both kinds of band, because the reason
     *  somebody asks is a picture they are trying to read and that happens in a
     *  channel as much as in a group - see `callBandHeight`. A voice room is the
     *  column already. */
    const expanded = callPlace !== "room" && inCall !== null && expandedCall === inCall;
    // Kept per place, because they are different questions: how much of a direct
    // message a call may take is not how much of a channel it may take, and
    // somebody who sized one has said nothing about the other.
    const bandPane = `call.${callPlace}`;
    // A floor low enough to be the bar of controls and the faces, and a ceiling
    // that only exists to stop a drag running away - the share in `call-band` is
    // the real limit, and `bandLimit` below is that share in pixels.
    const BAND = { min: 140, max: 720, fallback: 260 };

    // Read after the first paint and again whenever the place changes. Null when
    // nobody has ever dragged this one, which is what leaves the share in charge.
    useEffect(() => {
        setBandHeight(storedPaneSize(bandPane, BAND));
        // The bounds are a literal and stable; the pane key is what this follows.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [bandPane]);

    /**
     * How tall the call is actually drawn, and how tall the column under it is.
     *
     * Measured rather than assumed, because the limit on the panel is a share of
     * the column and the divider works in pixels. Handed a ceiling of its own the
     * divider would keep counting after the share had stopped the panel, and
     * everything above that point is a drag that moves nothing on the way out and
     * nothing on the way back. The drawn height answers the other half: until
     * somebody has dragged it the panel is whatever its contents come to, so that
     * is where a first drag - or a first arrow press - has to start from.
     */
    useEffect(() => {
        const band = bandBox.current;
        if (!band || typeof ResizeObserver === "undefined") {
            setBandDrawn(null);
            return;
        }
        const column = band.parentElement;
        // The same object while nothing has moved, so a measurement that came
        // back with the numbers it already had is not a render.
        const measure = () => {
            const height = band.clientHeight;
            const held = column?.clientHeight ?? 0;
            setBandDrawn((was) =>
                was && was.height === height && was.column === held ? was : { height, column: held }
            );
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(band);
        if (column) observer.observe(column);
        return () => observer.disconnect();
    }, [inCall, callPlace, !channel && (messages === null || !loaded)]);

    const resizeBand = useCallback(
        (size: number) => {
            setBandHeight(size);
            // Settled rather than written per pixel - see `savePaneSize`.
            savePaneSize(bandPane, size);
        },
        [bandPane]
    );

    const resetBand = useCallback(() => {
        forgetPaneSize(bandPane);
        setBandHeight(null);
    }, [bandPane]);

    /** The ceiling the divider is actually held to: the share `call-band` gives
     *  this call, in the pixels of the column it is being drawn in. */
    const bandLimit = callBandLimit(callPlace, staged, bandDrawn?.column ?? 0, BAND);
    /** What the divider says it is at, which has to be the height on screen: the
     *  drawn one until somebody has decided, and never past the ceiling - a stored
     *  height from a taller window is not the height this one is showing. */
    const bandSize = callBandSize(bandHeight, bandDrawn?.height ?? null, bandLimit, BAND);

    // Disappearing messages, delete for me and deleting the chat - only where
    // the conversation has those rules: a direct message, or a group outside
    // any space.
    const direct = Boolean(
        channel && !channel.spaceId && (channel.kind === "dm" || channel.kind === "group")
    );
    const vanish = useDirectRules(channelId, direct);
    const hideMessage = useHide(setMessages, setError);
    useDropExpired(messages, setMessages);
    const [deletingChat, setDeletingChat] = useState(false);
    // Every change of the rules is announced by a line Polaris writes into
    // the chat, so a new one is when the rules are worth asking again - not
    // every message that arrives.
    const lastNotice = useMemo(() => {
        for (let index = (messages?.length ?? 0) - 1; index >= 0; index--) {
            const message = messages?.[index];
            if (message?.kind === "system") return `${channelId}:${message.id}`;
        }
        return null;
    }, [messages, channelId]);
    const seenNotice = useRef<string | null>(null);
    const reloadRules = vanish.reload;
    useEffect(() => {
        const was = seenNotice.current;
        seenNotice.current = lastNotice;
        // The first look at a conversation is the load the rules already made.
        if (!lastNotice || !was || !was.startsWith(`${channelId}:`) || was === lastNotice) return;
        void reloadRules();
    }, [lastNotice, channelId, reloadRules]);

    const setTimer = (seconds: VanishDuration) => {
        const before = vanish.rules;
        if (!before) return;
        // In the open mode it takes effect at once; in the agreement mode it is
        // a proposal, which the bar under the messages shows once it is made.
        if (!before.mayChange) return;
        if (!before.proposes) vanish.setRules({ ...before, vanishAfter: seconds });
        void runAction(() => vanishActions.setVanishTimerAction(channelId, seconds), setError).then(
            (result) => {
                if (!result || result.error) {
                    if (result?.error) setError(result.error);
                    vanish.setRules(before);
                    return;
                }
                void reloadRules();
            }
        );
    };
    const allowDeleteForAll = (allowed: boolean) => {
        const current = vanish.rules;
        if (!current) return;
        void runAction(
            () =>
                vanishActions.proposeRulesAction(channelId, {
                    vanishAfter: current.vanishAfter,
                    deleteForAll: allowed
                }),
            setError
        ).then((result) => {
            if (result?.error) setError(result.error);
            void reloadRules();
        });
    };
    /** A change from the privacy section. Shown at once where it applies at
     *  once, and put back with the reason on a refusal; a proposal shows once
     *  the server has it. */
    const changeRules = (change: ChatRulesChange) => {
        const before = vanish.rules;
        if (!before || !before.mayChange) return;
        if (!before.proposes) vanish.setRules({ ...before, ...change });
        void runAction(() => vanishActions.changeRulesAction(channelId, change), setError).then(
            (result) => {
                if (!result || result.error) {
                    if (result?.error) setError(result.error);
                    vanish.setRules(before);
                    return;
                }
                void reloadRules();
            }
        );
    };
    /** Link previews for this conversation: shown at once, put back on refusal. */
    const setLinkPreviews = (on: boolean) => {
        const before = vanish.rules;
        if (!before || !before.mayChange) return;
        vanish.setRules({ ...before, linkPreviews: on });
        void runAction(() => vanishActions.setLinkPreviewsAction(channelId, on), setError).then(
            (result) => {
                if (!result || result.error) {
                    if (result?.error) setError(result.error);
                    vanish.setRules(before);
                }
            }
        );
    };
    const withdrawProposal = async (proposalId: string) => {
        const before = vanish.rules;
        if (before) vanish.setRules({ ...before, proposal: null });
        const result = await runAction(
            () => vanishActions.withdrawProposalAction(proposalId),
            setError
        );
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            vanish.setRules(before);
            return;
        }
        void reloadRules();
    };
    const answerProposal = async (proposalId: string, accept: boolean) => {
        const before = vanish.rules;
        // The bar goes at once; it comes back with the reason on a refusal.
        if (before) vanish.setRules({ ...before, proposal: null });
        const result = await runAction(
            () => vanishActions.answerProposalAction(proposalId, accept),
            setError
        );
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            vanish.setRules(before);
            return;
        }
        void reloadRules();
    };
    // Advanced chat privacy, flipped at once and put back on a refusal. The
    // server refuses Polar, downloads and forwards by the stored value; this
    // only draws it.
    const [shieldedPending, setShieldedPending] = useState<boolean | null>(null);
    const shielded = shieldedPending ?? channel?.advancedPrivacy ?? false;
    useEffect(() => setShieldedPending(null), [channel?.advancedPrivacy]);
    // Sealed here: what is said never reaches the server in words, so Polar
    // and app commands are off, as with advanced chat privacy - the rule the
    // server refuses by (`lib/chat/apps-off.ts`). Not knowing counts as sealed.
    // Null until it is asked: what a sealed conversation cannot send (a place, a
    // GIF, a saved picture, a game command) is not offered until the answer is in,
    // so it never shows for a moment and goes again.
    const [sealedAnswer, setSealedHere] = useState<boolean | null>(null);
    const sealedHere = sealedAnswer === true;
    const plainHere = sealedAnswer === false;
    // Read as a store: sealed chat is switched on after this screen first renders (BUG-0295), and asked
    // again once it is: mounted with the chat provider, this effect ran before the provider's and was
    // answered "not sealed" for good, with no missing-key line and no join (BUG-0232).
    const sealedActive = useSealedChatActive();
    useEffect(() => {
        let live = true;
        let asked = 0;
        setSealedHere(null);
        const ask = () => {
            const ticket = ++asked;
            sealsSendsIn(channelId).then(
                (sealed) => {
                    if (live && ticket === asked) setSealedHere(sealed);
                    // A device new to the conversation joins it now, not at its first send (BUG-0232).
                    if (sealed) void joinSealedOnOpen(channelId);
                },
                () => live && ticket === asked && setSealedHere(true)
            );
        };
        ask();
        // Sealed while it is open (the switch here, a send refused as sealed, a
        // sealed message arriving): asked again, so Polar, app commands and the
        // pickers that cannot seal follow it rather than the answer at opening.
        const again = (changed: string) => changed === channelId && ask();
        const stopSealing = onSealingChanged(again);
        const stopOpened = onSealedOpened(again);
        return () => {
            live = false;
            stopSealing();
            stopOpened();
        };
    }, [channelId, sealedActive]);
    const appsOff = sealedHere
        ? t("errors.sealedChatNoApps")
        : shielded
          ? t("errors.privateChatNoApps")
          : undefined;
    const shield = async (on: boolean) => {
        setShieldedPending(on);
        const result = await runAction(
            () => actions.setAdvancedPrivacyAction({ channelId, on }),
            setError
        );
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            setShieldedPending(null);
            return;
        }
        refresh();
    };
    const privacySection =
        direct && vanish.rules ? (
            <>
                <ChatPrivacySection
                    rules={vanish.rules}
                    proposerName={
                        channel?.others.find(
                            (person) => person.id === vanish.rules?.proposal?.proposedById
                        )?.name ?? viewerName
                    }
                    onChange={changeRules}
                    onAnswer={answerProposal}
                    onWithdraw={withdrawProposal}
                />
                <div className="flex items-start gap-3 rounded-lg border border-border px-3 py-3">
                    <ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">{t("channelView.advancedPrivacy")}</p>
                        <p className="text-xs text-muted-foreground">
                            {t("channelView.advancedPrivacyHint")}
                        </p>
                    </div>
                    <Switch
                        checked={shielded}
                        onChange={(checked) => void shield(checked)}
                        aria-label={t("channelView.advancedPrivacy")}
                    />
                </div>
            </>
        ) : null;
    /** Empties the screen at once and puts it back on a refusal, which the
     *  dialog then shows. */
    const deleteChat = async (everybody: boolean): Promise<string | null> => {
        const before = messages;
        let failure: string | null = null;
        setMessages([]);
        const result = await runAction(
            () =>
                everybody
                    ? vanishActions.deleteChatForAllAction(channelId)
                    : vanishActions.clearChatAction(channelId),
            (message) => {
                failure = message;
            }
        );
        const refusal = result ? (result.error ?? null) : (failure ?? "");
        if (refusal !== null) {
            setMessages(before);
            return refusal || t("vanish.deleteFailed");
        }
        void load();
        refresh();
        return null;
    };

    // Waiting rather than refused while the list has not arrived: a first page
    // that lands before it is the ordinary way in from a link, and saying the
    // conversation is not theirs until the list catches up was a refusal that
    // flashed on every such open.
    if (!channel && (messages === null || !loaded)) {
        return <ConversationSkeleton />;
    }

    if (!channel) {
        return (
            <div className="flex flex-1 items-center justify-center p-6">
                <EmptyState
                    icon={<MessageCircle />}
                    title={t("channelView.thisConversationIsNotYours")}
                    description={error || t("channelView.itMayHaveBeenDeleted")}
                />
            </div>
        );
    }

    /**
     * The conversation itself: what has been said, and the box to say more in.
     *
     * Bound rather than written where it is drawn, because it is drawn in two
     * different places. In a voice room the call is what the column is for and
     * this goes down the side of it, which is what every client that has both
     * does - a room and its record are two things to look at, not one above the
     * other with neither of them tall enough to read.
     */
    const conversation = (
        <SpaceModerationProvider value={moderationState}>
            <HideMessage.Provider value={hideMessage}>
                <FileDropSinkProvider value={fileDrop.register}>
                    <div
                        {...fileDrop.dropProps}
                        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
                    >
                        <div
                            ref={attachList}
                            onScroll={(event) => {
                                const element = event.currentTarget;
                                const below =
                                    element.scrollHeight - element.scrollTop - element.clientHeight;
                                const was = lastPlace.current;
                                lastPlace.current = listPlace(element);
                                // At the bottom is always "following along". Away from
                                // it only counts once the list has settled: until then
                                // the movement is the page growing under itself, not
                                // somebody deciding to read further up.
                                if (below < AT_BOTTOM_SLACK) {
                                    following.current = true;
                                    // Nobody is reading a line while following the end. A
                                    // line remembered from before - the list has grown and
                                    // been trimmed under it since - would be put back the
                                    // moment they scroll, and jump them up by the difference.
                                    readingAt.current = null;
                                    // Back at the live end, so nothing is waiting below
                                    // and everything on screen has now been seen.
                                    setUnseen(0);
                                    catchUpMark(true);
                                } else if (
                                    Date.now() > settling.current &&
                                    !movedAway(was, element)
                                )
                                    following.current = false;
                                setAway(readingOlder(element));
                                // Where the reader is, once a frame, for `keepReading`.
                                // Height that grew since the last frame is put right
                                // first, since this runs before the resize observer
                                // would have seen it.
                                if (!following.current && !measuring.current) {
                                    measuring.current = true;
                                    requestAnimationFrame(() => {
                                        measuring.current = false;
                                        const list = scroller.current;
                                        if (!list || anchor.current !== null || following.current)
                                            return;
                                        keepReading(list, readingAt.current);
                                        readingAt.current = readingPosition(list);
                                    });
                                }
                                // Both edges, because the window moves in both
                                // directions: up into the history, and back down out of
                                // it. Each is a no-op when there is no page that way.
                                const edge = Math.max(
                                    NEAR_EDGE,
                                    element.clientHeight * EDGE_SCREENS
                                );
                                // Older pages only for somebody who scrolled up: the
                                // list's own placement is within the edge too.
                                if (element.scrollTop < edge && !following.current)
                                    void loadOlder();
                                else if (below < edge) void loadNewer();
                            }}
                            className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-2 [overflow-anchor:none]"
                        >
                            {olderThan && (
                                // A line rather than a button. Scrolling is what loads
                                // the next page now; this says the conversation goes
                                // further back, and is what somebody sees for the
                                // moment it takes.
                                <p className="py-2 text-center text-xs text-muted-foreground">
                                    {loadingOlder
                                        ? t("channelView.loadingEarlierMessages")
                                        : t("channelView.earlierMessages")}
                                </p>
                            )}

                            {/* The start of the conversation says it is sealed, as WhatsApp's
                    first line does - only once there is nothing older to load. */}
                            {channel && messages !== null && !olderThan && rows.length > 0 ? (
                                <SealedNotice
                                    channelId={channel.id}
                                    peer={
                                        channel.kind === "dm" ? (channel.others[0] ?? null) : null
                                    }
                                />
                            ) : null}
                            {messages === null ? (
                                <MessagesSkeleton className="h-full" />
                            ) : rows.length === 0 ? (
                                <div className="flex h-full flex-col items-center justify-center gap-4 p-6">
                                    {channel ? (
                                        <SealedNotice
                                            channelId={channel.id}
                                            peer={
                                                channel.kind === "dm"
                                                    ? (channel.others[0] ?? null)
                                                    : null
                                            }
                                        />
                                    ) : null}
                                    <EmptyState
                                        title={t("channelView.nothingHereYet")}
                                        description={t("channelView.saySomethingEverybodyInThis")}
                                    />
                                </div>
                            ) : (
                                <PublishContext.Provider
                                    value={Boolean(
                                        channel &&
                                        canModerate &&
                                        core.isAnnouncementChannel(channel)
                                    )}
                                >
                                    <MessageList
                                        emoji={emojiScope}
                                        messages={rows}
                                        outgoing={outgoing}
                                        liveTranslation={channel?.translation}
                                        coverMedia={channel?.contentMode === "spoiler"}
                                        viewerId={viewerId}
                                        canPost={canPost}
                                        canModerate={canModerate}
                                        highlightId={highlight}
                                        onOpenThread={setThread}
                                        threadAllowed={threadAllowed}
                                        onReact={react}
                                        onStar={star}
                                        pinnedIds={pins.ids}
                                        onPin={channel?.mayPin ? pinOrUnpin : undefined}
                                        onMarkUnread={markUnread}
                                        onJumpTo={jumpHere}
                                        onReply={reply}
                                        // Not in a direct message, where every reply is
                                        // already private and the item would do nothing
                                        // anybody could tell apart from Reply.
                                        onReplyPrivately={
                                            channel?.kind === "dm"
                                                ? undefined
                                                : (message) => void replyPrivately(message)
                                        }
                                        onForward={setForwarding}
                                        onEdit={setEditing}
                                        onDelete={deleteMessage}
                                        // The same box the roster's menu writes into, so a name
                                        // mentioned from the messages lands where one mentioned
                                        // from the column does.
                                        onMention={(text) =>
                                            setInserting((current) => ({
                                                token: (current?.token ?? 0) + 1,
                                                text
                                            }))
                                        }
                                    />
                                </PublishContext.Provider>
                            )}

                            {/* The way back, for somebody who has read a long way up.
                            Scrolling down would work and would take a page at a
                            time; this is one press.

                            Also what a message arriving below the fold gets. A reader
                            mid-way up the history is not dragged to the newest line -
                            that is the one thing a conversation must not do to
                            somebody reading - but before this they were not told
                            either, so a message that had arrived was a message they
                            found later by accident. */}
                            {(newerThan || unseen > 0 || away) && (
                                <div className="pointer-events-none sticky bottom-0 z-10 flex justify-center px-3 pb-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            following.current = true;
                                            anchor.current = null;
                                            readingAt.current = null;
                                            setAway(false);
                                            setUnseen(0);
                                            // A window that has been trimmed has to fetch
                                            // its way back; one that is whole only has to
                                            // scroll, and reloading it would throw away
                                            // the history above. Either way the reader is
                                            // now at the newest message, which is a read
                                            // nothing else would report - scrolling does
                                            // not change the list a fetch would.
                                            if (newerThan) void load();
                                            else {
                                                stick();
                                                catchUpMark(true);
                                            }
                                        }}
                                        // A pill in the middle rather than a bar across the
                                        // room: it sits over the last line of the conversation,
                                        // and the wider it is the more of that line it hides.
                                        className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-border bg-elevated px-3 py-1 text-xs shadow-md transition-colors hover:bg-card-hover"
                                    >
                                        <span className="truncate text-muted-foreground">
                                            {unseen === 0
                                                ? t("channelView.youReViewingOlderMessages")
                                                : t("channelView.newMessages", { count: unseen })}
                                        </span>
                                        <span className="flex shrink-0 items-center gap-1 font-medium">
                                            {t("channelView.jumpToPresent")}
                                            <ArrowDown className="size-3.5" />
                                        </span>
                                    </button>
                                </div>
                            )}

                            {/* The end of the list, and what "the bottom" means to
                            everything above. Last, after the sticky button, since a
                            sticky element still takes its place in the flow. */}
                            <div ref={foot} aria-hidden="true" />
                        </div>

                        <TypingLine typists={typists} viewerId={viewerId} />

                        {/* The wait, while there is one. Counted down rather than
                        discovered: a room that refuses a paragraph after it has
                        been written is a room people write paragraphs in twice.
                        Nobody who may moderate sees this, because it does not
                        apply to them. */}
                        {!canModerate && (
                            <SlowmodeLine
                                seconds={channel?.slowmode ?? 0}
                                lastSentAt={
                                    [...shown]
                                        .reverse()
                                        .find((message) => message.authorId === viewerId)
                                        ?.createdAt ?? null
                                }
                            />
                        )}

                        {openingName && (
                            <p className="flex items-center gap-1.5 px-4 pb-1 text-xs text-muted-foreground">
                                <Loader2 className="size-3 shrink-0 animate-spin" />
                                {t("channelView.opening", { name: openingName })}
                            </p>
                        )}

                        {direct && vanish.rules?.proposal && (
                            <ProposalBar
                                onWithdraw={withdrawProposal}
                                rules={vanish.rules}
                                proposerName={
                                    channel.others.find(
                                        (person) =>
                                            person.id === vanish.rules?.proposal?.proposedById
                                    )?.name ?? viewerName
                                }
                                onAnswer={answerProposal}
                            />
                        )}
                        {channel.kind === "dm" && channel.others[0] && sealedActive && (
                            <KeyChangeBar
                                channelId={channel.id}
                                viewerId={viewerId}
                                peer={channel.others[0]}
                            />
                        )}
                        {sealedActive && channel.kind === "group" && channel.others.length > 0 && (
                            <GroupKeyChangeBar
                                channelId={channel.id}
                                viewerId={viewerId}
                                members={channel.others}
                            />
                        )}
                        {sealedActive && <KeyLogNotice viewerId={viewerId} />}
                        {sealedActive && (
                            <ChatKeyNotice channelId={channel.id} sealed={sealedHere} />
                        )}
                        {error && (
                            <p
                                role="alert"
                                className="flex flex-wrap items-center gap-x-2 px-4 pb-1 text-xs text-danger"
                            >
                                <span className="min-w-0">{error}</span>
                                {/* Sealed since this page loaded: the apps have no reload of their own, so the button is here. */}
                                {error === t("errors.sealedOnlyReload") && (
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => window.location.reload()}
                                    >
                                        {t("sealedHere.reload")}
                                    </Button>
                                )}
                            </p>
                        )}

                        {channel.blocked ? (
                            /* A conversation with somebody this reader blocked. The box is
                   replaced rather than disabled: a greyed-out composer says
                   "not now" and leaves them looking for why, and the way out of
                   this one is a decision rather than a wait. */
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
                                <p className="text-xs text-muted-foreground">
                                    {t("channelView.youBlocked", { name: channel.name })}
                                </p>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    disabled={unblocking}
                                    onClick={() => void letThemThrough()}
                                >
                                    {t("channelView.unblock")}
                                </Button>
                            </div>
                        ) : (
                            <OutdatedAppGate>
                                {/* Above the box rather than in the room: what is waiting is
                        not a message yet, and the only person it concerns is the
                        one who wrote it. Nothing at all when nothing is. */}
                                <ScheduledBar
                                    scheduled={scheduled}
                                    onSendNow={async (id) => {
                                        // Sealed again first when its keys moved on, or the server
                                        // would only set it aside again.
                                        if (sealedChatActive())
                                            await resealDue(
                                                channelId,
                                                scheduled.filter((entry) => entry.id === id)
                                            );
                                        const result = await actions.sendScheduledNowAction(id);
                                        if (result.error) setError(result.error);
                                        await loadScheduled();
                                        await load();
                                        refresh();
                                    }}
                                    onCancel={async (id) => {
                                        const result = await actions.cancelScheduledAction(id);
                                        if (result.error) setError(result.error);
                                        await loadScheduled();
                                    }}
                                />
                                {(unsent.length > 0 ||
                                    changes.some((change) => change.state === "failed")) && (
                                    <div
                                        role="status"
                                        className="flex flex-col gap-1 border-t border-border px-4 py-2 text-xs"
                                    >
                                        {[
                                            ...unsent,
                                            ...changes.filter((change) => change.state === "failed")
                                        ].map((entry: ChatQueued) => (
                                            <div
                                                key={entry.key}
                                                className="flex min-w-0 items-center gap-2"
                                            >
                                                <AlertCircle className="size-3.5 shrink-0 text-danger" />
                                                <span className="flex min-w-0 flex-1 flex-col">
                                                    <span
                                                        className="truncate"
                                                        title={
                                                            "body" in entry ? entry.body : undefined
                                                        }
                                                    >
                                                        {!isChatChange(entry)
                                                            ? t("outbox.notSent", {
                                                                  excerpt: entry.body
                                                              })
                                                            : entry.op === "edit"
                                                              ? t("outbox.editNotSent", {
                                                                    excerpt: entry.body
                                                                })
                                                              : entry.op === "react"
                                                                ? t("outbox.reactionNotSent", {
                                                                      emoji: entry.emoji
                                                                  })
                                                                : t("outbox.deleteNotSent")}
                                                    </span>
                                                    {/* Why, in the server's words (slow mode, a mute, a file limit) - or this page's, when it cannot seal. */}
                                                    {entry.reason ? (
                                                        <span
                                                            className="truncate text-muted-foreground"
                                                            title={refusalWords(entry.reason, t)}
                                                        >
                                                            {refusalWords(entry.reason, t)}
                                                        </span>
                                                    ) : null}
                                                </span>
                                                {entry.reason === t("errors.sealedOnlyReload") && (
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        onClick={() => window.location.reload()}
                                                    >
                                                        {t("sealedHere.reload")}
                                                    </Button>
                                                )}
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    onClick={() => void outbox.retry(entry)}
                                                >
                                                    {t("outbox.retry")}
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    onClick={() => void outbox.discard(entry.key)}
                                                >
                                                    {t("outbox.discard")}
                                                </Button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                                <SpaceModerationBanner />
                                <Composer
                                    channelId={channelId}
                                    knownPeople={knownPeople}
                                    emoji={composerEmoji}
                                    outgoingInConversation
                                    // The chat's own announcement, handed in: the box is also
                                    // the one under a task, where there is nobody to tell.
                                    onTyping={(kind) => signals.sendTyping(channelId, kind)}
                                    // Kept for next time. A conversation is still here
                                    // tomorrow, whether it is a channel, a group or one
                                    // person - see `drafts`.
                                    draftKey={channelDraftKey(channelId)}
                                    roomMentions={channel.mayMentionRoom}
                                    // `/polar`, `/task`, and `/online` and the rest where a game server is linked.
                                    // Neither `/polar` nor `/task` nor `@polar` where apps are off.
                                    appsOff={appsOff}
                                    // A game server's commands only where they can be answered: a sealed message
                                    // is never read by the relay (`game-links.ts`), so they are not offered there.
                                    commands={[
                                        ...(appsOff ? [] : appCommands),
                                        ...(plainHere
                                            ? channel.gameLinks.flatMap((link) => link.commands)
                                            : [])
                                    ].filter(
                                        (command, at, all) =>
                                            all.findIndex((one) => one.name === command.name) === at
                                    )}
                                    rules={rules}
                                    disabled={!canPost}
                                    attachable={may.attach}
                                    raiseLimitHref={may.settings ? CHAT_SETTINGS_HREF : null}
                                    placeholder={
                                        canPost
                                            ? t("channelView.messagePlaceholder", {
                                                  name:
                                                      channel.kind === "text"
                                                          ? `#${channel.name}`
                                                          : channel.name
                                              })
                                            : channel.archived
                                              ? t("channelView.thisConversationIsArchived")
                                              : t("channelView.onlyAdminsSend")
                                    }
                                    editing={editing}
                                    replyingTo={replyingTo ?? carried?.message ?? null}
                                    replyAt={replyAt}
                                    replyingFrom={
                                        carried?.from
                                            ? { name: carried.from, channel: carried.channel }
                                            : null
                                    }
                                    insert={inserting}
                                    onCancelReply={() => {
                                        setReplyingTo(null);
                                        setCarried(null);
                                    }}
                                    onCancelEdit={() => setEditing(null)}
                                    onSend={send}
                                    translateOutgoing={channel.translation?.outgoing ?? null}
                                    sealed={sealedHere}
                                    canShareFromDrive
                                    canViewOnce
                                    onSchedule={scheduleMessage}
                                    onPoll={createPoll}
                                    // A place, a GIF, a sticker or a saved picture is stored by the
                                    // server in the clear, which a sealed conversation refuses: none
                                    // of them is offered there.
                                    onLocation={!plainHere ? undefined : () => setLocating(true)}
                                    onMedia={
                                        !plainHere
                                            ? undefined
                                            : async (address) => {
                                                  following.current = true;
                                                  // The picture answers whatever the bar was pointing at, and
                                                  // the bar comes down as it is sent - the same two halves a
                                                  // typed reply gets. Without them a GIF chosen with a reply
                                                  // open landed as an unrelated message and left the bar up,
                                                  // so the next thing typed answered something the reader had
                                                  // already replied to.
                                                  const answering = takeReply();
                                                  const result = await runAction(
                                                      () =>
                                                          actions.sendMediaAction(
                                                              channelId,
                                                              address,
                                                              null,
                                                              answering
                                                          ),
                                                      setError
                                                  );
                                                  if (!result?.error) {
                                                      await load();
                                                      refresh();
                                                  }
                                              }
                                    }
                                    onSaved={
                                        !plainHere
                                            ? undefined
                                            : async (savedId) => {
                                                  following.current = true;
                                                  const answering = takeReply();
                                                  const result = await runAction(
                                                      () =>
                                                          actions.sendSavedMediaAction(
                                                              channelId,
                                                              savedId,
                                                              answering
                                                          ),
                                                      setError
                                                  );
                                                  if (!result?.error) {
                                                      await load();
                                                      refresh();
                                                  }
                                              }
                                    }
                                    onSaveEdit={async (messageId, body) => {
                                        const target =
                                            editing?.id === messageId
                                                ? editing
                                                : messages?.find((entry) => entry.id === messageId);
                                        // Kept on this device when Polaris does not answer, and drawn
                                        // as edited with the clock until it is sent; a sealed one is
                                        // sealed again when it goes, its words sealed here meanwhile.
                                        if (target?.sealed) {
                                            // Shown at once (its opened copy, never the row's stored
                                            // body); put back if refused.
                                            setEditing(null);
                                            const was = target.edited;
                                            patchMessage(messageId, { edited: true });
                                            const result = await outbox.changeMessage(
                                                {
                                                    op: "edit",
                                                    channelId,
                                                    messageId,
                                                    body,
                                                    sealed: true,
                                                    ...(target.sealedEditedAt
                                                        ? { editedAt: target.sealedEditedAt }
                                                        : {})
                                                },
                                                () => setError(t("errors.sealedEditFailed"))
                                            );
                                            if (result && "queued" in result) return;
                                            if (
                                                result &&
                                                "sealedEditedAt" in result &&
                                                result.sealedEditedAt
                                            ) {
                                                patchMessage(messageId, {
                                                    sealedEditedAt: result.sealedEditedAt
                                                });
                                                return;
                                            }
                                            patchMessage(messageId, { edited: was });
                                            if (result && "error" in result)
                                                setError(
                                                    result.error || t("errors.sealedEditFailed")
                                                );
                                            return;
                                        }
                                        const result = await outbox.changeMessage(
                                            { op: "edit", channelId, messageId, body },
                                            setError
                                        );
                                        setEditing(null);
                                        if (result && "error" in result)
                                            setError(result.error || actionFailureText());
                                        else if (result && !("queued" in result))
                                            patchMessage(messageId, { body, edited: true });
                                    }}
                                />
                                {locating ? (
                                    <LocationDialog
                                        open
                                        onOpenChange={setLocating}
                                        channelId={channelId}
                                        replyToId={replyingTo?.id ?? null}
                                        onSent={() => {
                                            following.current = true;
                                            setReplyingTo(null);
                                            setCarried(null);
                                            void load();
                                            refresh();
                                        }}
                                    />
                                ) : null}
                            </OutdatedAppGate>
                        )}
                        <FileDropOverlay over={fileDrop.over} label={t("composer.dropToAttach")} />
                    </div>
                </FileDropSinkProvider>
            </HideMessage.Provider>
        </SpaceModerationProvider>
    );

    /**
     * An age-restricted channel this reader has not said they are old enough
     * for: the gate stands where the conversation would, and the server hands
     * over no message until it is answered. Held locally once answered, so the
     * conversation opens at once rather than when the rail catches up.
     */
    const gated =
        channel !== null &&
        channel.spaceId !== null &&
        channel.contentMode === "age" &&
        !channel.ageConfirmed &&
        ageConfirmedHere !== channelId;
    const shownConversation = needsCode ? (
        <LockedGate
            key={channelId}
            channelId={channelId}
            onUnlocked={() => {
                setNeedsCode(false);
                setError("");
                void load();
                void pins.reload();
            }}
            onReset={() => {
                refresh();
                setError("");
                void load();
                void pins.reload();
            }}
        />
    ) : gated ? (
        <AgeGate
            channelId={channelId}
            channelName={channel.name}
            onConfirmed={() => {
                setAgeConfirmedHere(channelId);
                setError("");
                refresh();
                void load();
                void pins.reload();
            }}
        />
    ) : core.isForumKind(channel.kind) ? (
        // A forum is its list of posts; a post opens in the thread panel.
        <ForumView
            channelId={channelId}
            media={core.isMediaKind(channel.kind)}
            canPost={canPost}
            onOpenPost={setThread}
        />
    ) : (
        conversation
    );

    /** Start the call here, or walk into the one already running. */
    async function startCall(withVideo: boolean): Promise<void> {
        // Joining a call already running draws it now - the reader and the room
        // as this page already knows it - and joins once the seat exists - see
        // `call-known-roster`. Starting one waits: there is nobody to draw yet.
        const ahead =
            live && live.people.length > 0 && !session
                ? { meetingId: live.meetingId, channelId, title: callTitle, pending: true }
                : null;
        if (ahead) enter(ahead, withVideo);
        // Through `runAction`, which is the difference between a button that
        // says what went wrong and one that appears to do nothing: an action
        // that throws rather than returning an error would otherwise reject into
        // nowhere, and pressing Join would be silence.
        const result = await runAction(() => callRequests.startCall(channelId), setError);
        if (!result || result.error || !result.meetingId) {
            if (ahead) abandon(ahead);
        }
        if (!result) return;
        // Said, not swallowed: a full voice room or a person who takes no calls
        // is a refusal the reader has to be able to read.
        if (result.error) {
            setError(result.error);
            return;
        }
        if (result.meetingId) {
            enter(
                {
                    meetingId: result.meetingId,
                    channelId,
                    title: callTitle,
                    ...placed(result)
                },
                withVideo
            );
            // Rung without a sound: they see the call, and the caller is told
            // why it may go unanswered.
            if (result.inDoNotDisturb) {
                showToast({
                    key: `call-dnd:${channelId}`,
                    title: t("callDoNotDisturb", { name: callTitle }),
                    body: t("callDoNotDisturbBody")
                });
            }
        } else setError("That call could not be joined. Try again.");
        checkCall();
    }

    /** Words typed into a search box open the search with them in it; the bare
     *  icon (a phone's) is a switch. */
    function searchFor(term: string) {
        if (!term) {
            setSearchSeed((current) => ({ term: "", token: current.token }));
            setSearching((current) => !current);
            return;
        }
        setSearchSeed((current) => ({ term, token: current.token + 1 }));
        setSearching(true);
    }

    /** What has been shared here, one kind at a time: the search, narrowed. */
    function showShared(has: SharedKind): void {
        setSearchSeed((current) => ({ term: "", has, token: current.token + 1 }));
        setSearching(true);
    }

    /** The profile or the roster is a column on the right, so the box goes on
     *  top of it. A voice room has neither, and a thread or a search takes
     *  that column's place. */
    const panelSearch =
        wide &&
        members.open &&
        !voiceRoom &&
        !thread &&
        !searching &&
        (channel.kind !== "dm" || channel.others[0] != null);
    const besideSearch = panelSearch ? (
        <PanelSearch channelName={channel.name} onSearch={searchFor} />
    ) : undefined;

    const stage = stageMode({
        kind: channel.kind,
        mayCall: may.call,
        inCall: inCall !== null,
        ring: ringingHere.ring,
        live
    });
    // The stage takes the place of the preview. Put away, it is the folded
    // line, ringing or not - and the corner card rings again.
    const stageOwns = stage !== "none" && live !== null && !hidden;

    // Not beside a voice room, whose row already holds the call and its chat.
    const infoBeside = infoOpen && !phone && !thread && !searching && !voiceRoom;
    const view = (
        <div
            className={cn(
                "flex min-h-0 flex-1 overflow-hidden",
                // Beside the room on anything wide enough to read two things at
                // once, underneath it otherwise. A column of eighty pixels of
                // conversation on a phone is not a conversation.
                voiceRoom && "flex-col lg:flex-row"
            )}
        >
            {/* A thread or a search takes the whole of a phone's screen, as a
                conversation does, and closing it brings this back. Side by
                side, the two composers were drawn over each other. */}
            <div
                className={cn(
                    "flex min-h-0 min-w-0 flex-1 flex-col",
                    (thread || searching) && (embedded ? "hidden" : "hidden md:flex")
                )}
            >
                {!embedded && (
                <ChannelHeader
                    channel={channel}
                    viewerId={viewerId}
                    onChanged={refresh}
                    call={live}
                    joinedAt={inCall && call?.meeting?.id === inCall ? call.meeting.startedAt : null}
                    onStartCall={startCall}
                    onSearch={searchFor}
                    onShared={showShared}
                    searchInPanel={panelSearch}
                    onPins={() => setPinsOpen(true)}
                    // In a conversation with a roster this opens it; in a
                    // one-to-one it opens the other person, which is what the
                    // column beside a direct message is for. Not in a voice
                    // room: the call already shows who is in it, and the chat
                    // beside it is too narrow to share with a roster.
                    onMembers={
                        voiceRoom
                            ? undefined
                            : () => {
                                  // The info stands where the roster goes:
                                  // asking for the roster puts it away.
                                  if (infoBeside) {
                                      setInfoOpen(false);
                                      members.setOpen(true);
                                  } else members.toggle();
                              }
                    }
                    membersOpen={members.open && !thread && !searching && !infoBeside}
                    info={
                        voiceRoom
                            ? undefined
                            : { open: infoOpen, onOpenChange: setInfoOpen, slot: infoSlot }
                    }
                    vanish={
                        direct && vanish.rules
                            ? {
                                  rules: vanish.rules,
                                  onTimer: setTimer,
                                  onAllowDelete: allowDeleteForAll,
                                  onLinkPreviews: setLinkPreviews,
                                  onDeleteChat: () => setDeletingChat(true),
                                  privacy: privacySection
                              }
                            : undefined
                    }
                />
                )}
                {direct && vanish.rules && (
                    <DeleteChatDialog
                        open={deletingChat}
                        onOpenChange={setDeletingChat}
                        name={channel.name}
                        rules={vanish.rules}
                        onDelete={deleteChat}
                    />
                )}

                {!needsCode && (
                    <PinnedBar
                        pins={pins.pins}
                        onJump={jumpHere}
                        onShowAll={() => setPinsOpen(true)}
                    />
                )}

                {/* A voice channel is a room AND a record: the one place a
                    group is most likely to want to drop a link used to be the
                    one place it could not.

                    Opening the channel walks in on its own, so this is only
                    what is left when that cannot happen - calls switched off,
                    a room that refused to open, or the moment in between. */}
                {/* A call running in a conversation somebody is only reading:
                    who is in it and who is muted, the way a voice room lists
                    them, with the way in beside it. Nothing of the call itself
                    reaches this browser until it joins. */}
                {/* A one-to-one or a group draws the call as a stage over the
                    messages: the faces, the caller ringing, and the ways in.
                    Hidden, it is the same line as anywhere else. */}
                {stageOwns && live ? (
                    <CallStage
                        meetingId={live.meetingId}
                        people={live.people}
                        count={live.count}
                        caller={
                            stage === "ringing" && ringingHere.ring
                                ? { id: ringingHere.ring.callerId, name: ringingHere.ring.name }
                                : null
                        }
                        canJoin={!callsOff}
                        busy={joining}
                        onJoin={(video) => void startCall(video)}
                        onDecline={() => {
                            ringingHere.decline();
                            // The call goes on without this reader: it folds
                            // into the line, still one press from joining.
                            setHidden(true);
                        }}
                        silenced={ringingHere.silenced}
                        onSilence={ringingHere.silence}
                        onHide={() => setHidden(true)}
                        moderation={rosterModeration}
                    />
                ) : null}
                {may.call &&
                    channel.kind !== "voice" &&
                    !stageOwns &&
                    !inCall &&
                    live &&
                    live.people.length > 0 &&
                    (hidden ? (
                        <CallPreviewLine
                            count={live.count}
                            canJoin={!callsOff}
                            busy={joining}
                            onJoin={(video) => void startCall(video)}
                            onShow={() => setHidden(false)}
                        />
                    ) : (
                        <CallPreview
                            people={live.people}
                            count={live.count}
                            canJoin={!callsOff}
                            busy={joining}
                            onJoin={(video) => void startCall(video)}
                            onHide={() => setHidden(true)}
                            moderation={rosterModeration}
                        />
                    ))}

                {channel.kind === "voice" && !inCall && (
                    <VoiceStrip
                        name={channel.name}
                        count={live?.count ?? 0}
                        people={live?.people ?? []}
                        moderation={rosterModeration}
                        off={callsOff}
                        busy={joining}
                        onJoin={async (video) => {
                            // Joining here while already in a call somewhere else
                            // replaces that call - silently, which is fine when it
                            // is what somebody meant and is the one thing they
                            // cannot undo when it is not. Asked only of readers
                            // who turned the warning on; see `voice-settings`.
                            if (session && voice.switchWarning) {
                                const sure = await confirm({
                                    title: t("channelView.leaveAndJoin", { name: channel.name }),
                                    description: t("channelView.youAreInACall"),
                                    confirmLabel: t("channelView.joinThisRoom")
                                });
                                if (!sure) return;
                            }
                            // Said while it happens, so the button is not pressed twice.
                            // Through `startCall`, which draws the room and the people
                            // already in it at once rather than after the seat is taken.
                            setJoining(true);
                            try {
                                await startCall(video);
                            } finally {
                                setJoining(false);
                            }
                        }}
                    />
                )}

                {inCall && (
                    <div
                        ref={bandBox}
                        // Only once somebody has dragged it. Until then the share
                        // decides, which is what keeps it right as the window
                        // changes rather than pinned to one window's pixels.
                        style={bandHeight === null || expanded ? undefined : { height: bandHeight }}
                        className={cn(
                            "flex min-h-0 shrink-0 flex-col overflow-hidden border-b border-border",
                            // How much of the column this is allowed to take -
                            // see `call-band`, which is where the reasoning
                            // lives.
                            callBandHeight(callPlace, staged, expanded)
                        )}
                    >
                        <Suspense
                            fallback={
                                <CallRoomFallback
                                    call={call}
                                    meetingId={inCall}
                                    channelId={channelId}
                                    viewerId={viewerId}
                                />
                            }
                        >
                        <CallRoom
                            place={callPlace}
                            call={call}
                            meetingId={inCall}
                            viewerId={viewerId}
                            // Bringing somebody into the call adds them to
                            // the conversation, so it answers to the same rule -
                            // except in a one-to-one, which nobody is added to:
                            // the call moves into a new group instead.
                            mayInvite={channel.kind === "dm" || channel.mayInvite}
                            mayRecord={channel.kind === "dm" || channel.kind === "group"}
                            // The conversation's details - its privacy, its
                            // timer, deleting it - from the call's menu too: on
                            // a phone the call covers the header that opens them.
                            moreItems={
                                voiceRoom ? undefined : (
                                    <DropdownMenuItem onSelect={() => setInfoOpen(true)}>
                                        <Info className="size-4" />
                                        {t("info.title")}
                                    </DropdownMenuItem>
                                )
                            }
                            onStage={setStaged}
                            expanded={expanded}
                            onExpand={
                                callPlace === "room"
                                    ? undefined
                                    : (next) => setExpandedCall(next ? inCall : null)
                            }
                            onLeave={() => {
                                leaveCall();
                                checkCall();
                            }}
                            // A one-to-one that took a third person is a group
                            // now, and the call is in it. This browser started
                            // that, so nothing will tell it - it follows on the
                            // answer, with the camera it already had.
                            onMoved={(to) => {
                                enter(
                                    {
                                        meetingId: to.meetingId,
                                        channelId: to.channelId,
                                        title: callTitle
                                    },
                                    withVideo
                                );
                                router.push(`/chat/c/${to.channelId}`);
                            }}
                        />
                        </Suspense>
                    </div>
                )}

                {/* Only where there is something to divide. A voice room is the
                    column - the conversation is beside it, not under it - so
                    there is no line between two things to move. */}
                {inCall && callPlace !== "room" && !expanded && (
                    <ResizeHandle
                        axis="y"
                        size={bandSize}
                        min={BAND.min}
                        max={bandLimit}
                        onChange={resizeBand}
                        onReset={resetBand}
                        onResetAll={resetPaneLayout}
                        label={t("channelView.callHeight")}
                    />
                )}

                {/* Down the side in a voice room - see `conversation`. Put away,
                    not taken down, behind an expanded call: what somebody was
                    typing is still there when it shrinks again. */}
                {!voiceRoom && (
                    <div className={expanded ? "hidden" : "contents"}>{shownConversation}</div>
                )}
            </div>

            {/* The record of a voice room, beside the room rather than under
                it. Narrow on purpose: it is the place a link gets dropped
                while people are talking, not the thing being looked at. */}
            {voiceRoom && (
                <SidePane
                    pane="call-chat"
                    bounds={CALL_CHAT_PANE}
                    beside="lg"
                    label={t("channelView.voiceChannelChatWidth")}
                    className={cn(
                        "border-t border-border lg:border-s lg:border-t-0",
                        (thread || searching) && "hidden md:flex"
                    )}
                >
                    {shownConversation}
                </SidePane>
            )}

            {/* One side panel at a time on the right, and the roster is the one
                that yields: a thread and a search are things somebody is doing,
                the roster is something that is there. */}
            {/* The conversation's info, drawn into this slot by the header.
                It stands where the roster goes, and yields to a thread or a
                search the same way. */}
            {infoBeside && (
                <SidePane pane="info" bounds={INFO_PANE} label={t("info.width")}>
                    <div ref={setInfoSlot} className="flex min-h-0 flex-1 flex-col" />
                </SidePane>
            )}

            {!embedded && channel.kind === "dm" && !thread && !searching && !infoBeside && (
                <DirectProfile
                    person={channel.others[0] ?? null}
                    channel={channel}
                    open={members.open}
                    onOpenChange={members.setOpen}
                    onMention={(text) =>
                        setInserting((current) => ({ token: (current?.token ?? 0) + 1, text }))
                    }
                    search={besideSearch}
                />
            )}

            {!embedded && channel.kind !== "dm" && !voiceRoom && !thread && !searching && !infoBeside && (
                <ChannelMembers
                    channel={channel}
                    open={members.open}
                    onOpenChange={members.setOpen}
                    onMention={(text) =>
                        setInserting((current) => ({ token: (current?.token ?? 0) + 1, text }))
                    }
                    search={besideSearch}
                />
            )}

            {searching && !thread && (
                <SearchPanel
                    key={searchSeed.token}
                    channelId={channelId}
                    channelName={channel.name}
                    initialTerm={searchSeed.term}
                    initialHas={searchSeed.has}
                    onClose={() => setSearching(false)}
                    onOpen={(hit) => {
                        // A hit in another conversation is a navigation; one in
                        // this conversation is already on screen behind the
                        // panel, and scrolling to it is what a reader expects.
                        if (hit.channelId !== channelId) router.push(`/chat/c/${hit.channelId}`);
                        else {
                            if (!window.matchMedia?.("(min-width: 768px)").matches)
                                setSearching(false);
                            void jumpTo(hit.message.id);
                        }
                    }}
                />
            )}

            {thread && (
                <ThreadPanel
                    fill={embedded}
                    root={thread}
                    emoji={emojiScope}
                    rules={rules}
                    viewerId={viewerId}
                    canPost={canPost}
                    canModerate={canModerate}
                    roomMentions={channel.mayMentionRoom}
                    translation={channel.translation}
                    sealed={sealedHere}
                    appsOff={appsOff}
                    highlightId={threadHighlight}
                    onClose={() => setThread(null)}
                    onChanged={() => void catchUp()}
                />
            )}

            <PinLengthDialog
                message={pinning}
                onOpenChange={(open) => !open && setPinning(null)}
                onPinned={() => void pins.reload()}
            />

            <PinsDialog
                open={pinsOpen}
                onOpenChange={setPinsOpen}
                channelId={channelId}
                viewerId={viewerId}
                pins={pins.pins}
                mayPin={channel.mayPin}
                onJump={jumpHere}
                onUnpinned={(messageId) =>
                    pins.setPins(
                        (current) =>
                            current?.filter((entry) => entry.message.id !== messageId) ?? current
                    )
                }
            />

            <ForwardDialog
                message={forwarding}
                onOpenChange={(open) => !open && setForwarding(null)}
                onSent={refresh}
            />

            {deleteDialog}
            {confirmElement}
        </div>
    );

    return (
        // Every person drawn in the conversation, the roster and the thread
        // opens the same card when pressed - see `PersonCardProvider`.
        <PersonCardProvider
            channelId={channelId}
            viewerId={viewerId}
            onMention={(text) =>
                setInserting((current) => ({ token: (current?.token ?? 0) + 1, text }))
            }
        >
            {view}
        </PersonCardProvider>
    );
}

/**
 * The way into a voice room, above the conversation that belongs to it.
 *
 * Joining is deliberately a press rather than a consequence of opening the
 * channel. Reading what was said in a room is not the same act as walking into
 * it, and a room that opened a microphone on arrival is one nobody browses.
 */
function VoiceStrip({
    name,
    count,
    people,
    onJoin,
    off,
    busy = false,
    moderation
}: {
    name: string;
    count: number;
    /** Who is in the room, with their microphone and headphones. */
    people: readonly VoicePresence[];
    onJoin: (withVideo: boolean) => void | Promise<void>;
    /** Why nobody can walk in right now, or null. A voice room whose way in is
     *  a button that fails is a room people press twice and then give up on. */
    off: string | null;
    /** Already on the way in. Said rather than left blank: a room that takes a
     *  second to open, with a Join button still sitting there, is a room people
     *  press twice. */
    busy?: boolean;
    moderation?: RosterModeration;
}) {
    const t = useTranslations("chat");
    return (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-card px-4 py-2">
            <Volume2 className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-[1_1_16rem] truncate text-sm">
                <span className="font-medium">{name}</span>
                <span className="text-muted-foreground">
                    {t("channelView.roomCount", { count })}
                </span>
            </span>
            {off ? (
                <span className="text-xs text-muted-foreground">{off}</span>
            ) : busy ? (
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Loader2 className="size-3.5 shrink-0 animate-spin" />
                    {t("channelView.goingIn")}
                </span>
            ) : (
                <>
                    <Button className="ms-auto" size="xs" onClick={() => void onJoin(false)}>
                        <Mic className="size-3.5" />
                        {t("channelView.join")}
                    </Button>
                    <Button size="xs" variant="secondary" onClick={() => void onJoin(true)}>
                        <Video className="size-3.5" />
                        {t("channelView.withVideo")}
                    </Button>
                </>
            )}
            {people.length > 0 && (
                // Listed rather than lined up: this is the room's own roster,
                // so it is the row the rest of Polaris uses - see
                // `CallRosterList`.
                <div className="basis-full max-h-40 overflow-y-auto overscroll-contain">
                    <CallRosterList
                        people={people}
                        label={t("channelView.inRoom", { name })}
                        moderation={moderation}
                    />
                </div>
            )}
        </div>
    );
}

/**
 * How long this reader still has to wait, counted down.
 *
 * The arithmetic is shared with the server - see `slowmodeWait` - so the number
 * on screen is the number the send path will refuse on, rather than a second
 * guess that disagrees with it by a second and makes a liar of one of them.
 *
 * Drawn from the last message of this reader's that is currently loaded. Somebody
 * who has scrolled far enough up that their own last message fell out of the
 * window sees no countdown and is refused once, which is the honest failure: the
 * alternative is a query per keystroke to tell them something they will know in a
 * moment anyway.
 */
function SlowmodeLine({ seconds, lastSentAt }: { seconds: number; lastSentAt: string | null }) {
    const t = useTranslations("chat");
    const [left, setLeft] = useState(0);

    useEffect(() => {
        if (seconds <= 0 || !lastSentAt) {
            setLeft(0);
            return;
        }
        const sentAt = new Date(lastSentAt);
        const tick = () =>
            setLeft(core.slowmodeWait({ slowmode: seconds, lastSentAt: sentAt, now: new Date() }));
        tick();
        const timer = setInterval(tick, 1000);
        return () => clearInterval(timer);
    }, [lastSentAt, seconds]);

    if (left <= 0) return null;
    const wait = spokenWait(left);
    return (
        <p className="px-4 pb-1 text-xs text-muted-foreground">
            {t("channelView.slowMode", { wait: t(wait.key, wait.params) })}
        </p>
    );
}
