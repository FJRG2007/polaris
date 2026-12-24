"use client";

/**
 * Where you type.
 *
 * The same editor as every other writing surface in Polaris, so @ mentions a
 * person and # references a task here exactly as it does in a note or a comment,
 * and text pasted between them keeps its chips. Enter sends and shift-Enter
 * breaks the line - the shape people already have in their fingers.
 *
 * Editing reuses this rather than growing a second editor inside the message
 * row. One composer means one set of keys, one set of mention behavior and one
 * place a bug can be; an inline editor means two of each.
 *
 * Typing is announced on an interval rather than per keystroke. The indicator is
 * a courtesy, and paying a request per character for it is not.
 *
 * Files are staged rather than uploaded as they are picked: nothing is written
 * until the message is sent, so changing your mind costs nothing and leaves
 * nothing behind. Dropping a file onto the conversation stages it too, which is
 * how most people expect to send a screenshot.
 */

import Link from "next/link";
import * as core from "@polaris/core";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { EmojiPicker, type PickerCustomEmoji } from "./emoji-picker";
import { AiRewriting } from "@/components/polar/ai-rewriting";
import { FillInBar } from "@/components/polar/fill-in-bar";
import { ImproveButton } from "@/components/polar/improve-button";
import { usePolarAllowed } from "@/components/polar/polar-allowed";
import { sealsSendsIn } from "@/lib/chat/e2ee/sealed-chat";
import type { CustomEmojiEntry } from "@/components/rich-text/custom-emoji";
import { asFiles, type KeptPick } from "@/components/file-picker/as-files";
import type { PickedFile } from "@/components/file-picker/picked-file";
import { FilePickerDialog } from "@/components/file-picker/file-picker-dialog";
import { ClipDialog } from "./clip-dialog";
import { MicSlot } from "./mic-slot";
import { VoiceMicButton } from "./voice-mic-button";
import { MediaEditor, isEditorMedia } from "./media-editor";
import { planMediaSend, type EditedMedia } from "./media-edit";
import { useKeyboardDictates, usePhone } from "@/components/use-phone";
import { AttachSheet } from "./attach-sheet";
import { LocalFileViewer, pendingViewableAs } from "./attachment-viewer";
import { FileDropOverlay, useFileDrop, useFileDropSink } from "@/components/file-drop";
import { ClientMessages } from "@/components/i18n/client-namespaces";
import { watchKeyboard } from "@/lib/chat/keyboard-height";
import { asksAnApp } from "@/lib/chat/chat-command";
import { speechRecognizer, useDictation, usePrivateDictation } from "./use-dictation";
import { VideoPreview } from "@/components/video-preview";
import { ImageViewer } from "@/components/image-viewer";
import * as tile from "@/components/attachment-tile";
import { ScheduleDialog } from "./schedule-dialog";
import { PollDialog, type PollDraft } from "./poll-dialog";
import { canRecordClip } from "./clip-recorder";
import { holdReload, RELOAD_KEEPS_ATTRIBUTE } from "@/lib/reload-safety";
import { isWatchableVideo, typeOfFile } from "@/lib/mime";
import type { ChatMessageView } from "@/lib/chat/messages";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { plainExcerpt } from "@/components/rich-text/excerpt";
import { translateMarkdown } from "@/components/rich-text/translate-markdown";
import { useTextTranslator } from "@/components/text-translation/provider";
import {
    OutgoingLanguageNote,
    OutgoingTranslationStrip,
    fitsLength,
    sentRecord,
    type OutgoingPreview
} from "./outgoing-translation";
import { isBlankMarkdown } from "@/components/rich-text/markdown";
import { RichTextEditor } from "@/components/rich-text/rich-text-editor";
import { dropDraft, keepDraft, readDraft, type SavedDraft } from "./drafts";
import { lastPickSource } from "@/lib/mobile-bridge";
import { viewOnceable, viewOnceTextFile, type ViewOnceChoice } from "@/lib/chat/view-once-choice";
import { useViewOnceTimerLabel, ViewOnceMenu } from "./view-once-menu";
import {
    canRecord,
    MAX_VOICE_SECONDS,
    spokenLength,
    useVoiceRecording,
    type RecordedSound
} from "./voice-recorder";
import {
    BarChart3,
    CornerUpLeft,
    Eye,
    EyeOff,
    MapPin,
    MicOff,
    Paperclip,
    Plus,
    RefreshCw,
    SendHorizontal,
    Square,
    Timer,
    Trash2,
    Video,
    X
} from "lucide-react";
import { ProductMark, Button, cn, isDirty, shortcutPressed, useShortcutHint } from "@polaris/ui";
import {
    dictationEngine,
    privateDictation,
    problemKey,
    setPrivateDictation
} from "./dictation-logic";
import { SendButton } from "./send-button";
import { measureMedia } from "./media-measure";
import { rememberLanded } from "./local-media";
import { outgoingFileId, outgoingRowId } from "./outgoing-message";
import { SavedDraftsBar, useSavedDrafts } from "./saved-drafts";
import { useSpaceModeration } from "@/lib/chat/space-moderation-client";
import { checkMessage, type Verdict } from "@/lib/chat/space-moderation-rules";
import {
    OutgoingList,
    outgoingById,
    outgoingSignals,
    patchOutgoing,
    putOutgoing,
    setOutgoingHandlers,
    useOutgoing,
    withoutFiles,
    type Outgoing,
    type OutgoingItem,
    type SendOutcome,
    type SendProgress,
    type SendTrack
} from "./outgoing";

/** The space's emoji where there are none, as one value rather than a fresh
 *  empty list on every render. */
const NO_CUSTOM_EMOJI: readonly CustomEmojiEntry[] = [];

/** How often, at most, the server is told somebody is typing. */
const TYPING_EVERY_MS = 2500;

/** How close to the length limit the counter appears. Showing it from the first
 *  character would put a number on a field nobody is near the end of. */
const COUNTER_WITHIN = 200;

/** Whatever closes on Escape by itself, which dictation leaves the key to. */
const ESCAPE_OWNERS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

export function Composer({
    channelId,
    draftKey = null,
    roomMentions = true,
    commands,
    rules,
    fixedLimits = false,
    raiseLimitHref = null,
    disabled,
    attachable = true,
    mentionSource = null,
    knownPeople,
    inCall = false,
    placeholder,
    editing,
    replyingTo,
    replyAt = 0,
    replyingFrom,
    insert,
    onCancelReply,
    onTyping,
    onSend,
    canShareFromDrive = false,
    canViewOnce = false,
    polarMentions,
    appsOff,
    onSchedule,
    onPoll,
    onLocation,
    onMedia,
    onSaved,
    onSaveEdit,
    onCancelEdit,
    emoji = null,
    divided = true,
    translateOutgoing = null,
    sealed = false,
    outgoingInConversation = false
}: {
    /**
     * The conversation this box belongs to, or null where it is not one.
     *
     * Null is a task's comment box: nobody is watching for typing dots and there
     * is no room whose people @ should offer, so the editor asks its usual
     * question instead. Everything else this composer does - the editor, the
     * keys, the staged files, the emoji - is the same wherever it is drawn,
     * which is the whole reason there is one of these rather than three.
     */
    channelId: string | null;
    /**
     * Where an unsent message is kept for next time, or null for a box whose
     * conversation does not outlive the sitting.
     *
     * The caller decides, because only the caller knows: a channel, a group and
     * a direct message are all still there tomorrow, and the chat inside a call
     * is not. What is typed into a room that is about to stop existing is a
     * message that was not sent, not a draft - see `drafts`.
     */
    draftKey?: string | null;
    /** The limits are Polaris's own rather than an administrator's - a call's
     *  chat - so a refusal does not send anybody to a setting that is not it. */
    fixedLimits?: boolean;
    /** Where the person may raise the size limit themselves (an administrator),
     *  offered on a refusal for a file over it. Null for everybody else. */
    raiseLimitHref?: string | null;
    /** Whether @ offers `@everyone` and `@here`. Off for somebody the group's
     *  owner has kept them from; the send refuses them either way. */
    roomMentions?: boolean;
    /** Commands this conversation answers - a game server linked to it - for
     *  the "/" list. */
    commands?: React.ComponentProps<typeof RichTextEditor>["slashCommands"];
    /** What this kind of conversation allows: how long a message may be, how
     *  many files it may carry and how big one may be. Enforced again on the
     *  server; here so a limit is met while typing rather than after a
     *  40 MB upload somebody waited for. */
    rules: core.ChatRules;
    disabled: boolean;
    /** Whether this account may put files in a conversation at all - a grant,
     *  where the rules above are the instance's ceiling for everybody. Passed in
     *  rather than read from the chat's own context, because this composer is
     *  also the one under a task, where there is no such context. */
    attachable?: boolean;
    /** Where @ looks, for a surface whose roster is not a conversation's - a
     *  call, where half the room are guests. Left unset everywhere else, and the
     *  editor asks the usual question. */
    mentionSource?: React.ComponentProps<typeof RichTextEditor>["mentionSource"];
    /** The people this screen already has, drawn under "@" before any search
     *  answers - see `RichTextEditor.knownPeople`. */
    knownPeople?: React.ComponentProps<typeof RichTextEditor>["knownPeople"];
    /**
     * Whether this box is inside a call.
     *
     * Everything it changes is the same fact wearing different clothes. The picker
     * offers emoji and nothing else, because the GIF search and the kept pictures
     * belong to an account and half a call has none. A question asked here has no
     * clock of its own, because the call is the clock. Nothing announces that
     * somebody is typing, because there is nowhere in a call that would draw it
     * and no session for a guest to announce under. And neither the microphone
     * nor the screen recorder is offered, because both of those are already on
     * the table - the room is the recording.
     */
    inCall?: boolean;
    /**
     * Say that somebody is writing.
     *
     * Passed in rather than reached for, and for the same reason `attachable` is:
     * this box is also the one under a task, where there is no conversation to
     * announce into and nothing that would draw the answer. Reaching for the
     * chat's own actions here would put the chat's server module in the import
     * graph of every surface that draws this box.
     *
     * `kind` is "recording" while a voice note is being made, which the other
     * side reads differently to typing.
     */
    onTyping?: (kind?: "recording") => void;
    placeholder: string;
    /** The message being rewritten, if any. */
    editing?: ChatMessageView | null;
    /** The message being answered, if any. Shown above the field so nobody
     *  sends a reply having forgotten what it answers. */
    replyingTo?: ChatMessageView | null;
    /** Counted up by whoever asked for the reply, so pressing it twice on one
     *  message still puts the caret in the box. */
    replyAt?: number;
    /**
     * Where the message being answered was said, when that is not here.
     *
     * Only ever set for a private answer: somebody has been brought to a
     * conversation with one person in order to reply to something said in a room
     * of thirty, and without this the bar says a name and a line of text with no
     * hint of which of today's four channels it came out of.
     */
    replyingFrom?: { name: string; channel: boolean } | null;
    /**
     * Something to drop into the box, from outside it.
     *
     * A mention picked off the roster or off a name in the messages, which is how
     * every client does it: press a name and it lands in what you were writing
     * rather than opening something. The token is what says "again" - the same
     * text twice is two mentions, and comparing the text itself would silently
     * swallow the second.
     *
     * Handed straight to the editor rather than spliced into the text here. It
     * used to be appended to the end with the document rebuilt around it, which
     * threw away where somebody was in the middle of a sentence: the name landed
     * after the full stop and the caret went with it. The document is the only
     * thing that knows where the writer left off - see `RichTextEditor`.
     */
    insert?: { token: number; text: string } | null;
    onCancelReply?: () => void;
    /** Files come back alongside the text. Empty for the ordinary case, which is
     *  why the caller can still take the fast optimistic path when it is.
     *  `sounds` carries what the browser measured for each of them, which is
     *  only ever a recording. */
    onSend: (
        body: string,
        files: readonly File[],
        sounds?: readonly RecordedSound[],
        /** Which of those arrive covered, by position in `files` and then in
         *  `fromDrive`. Empty for nearly every message ever sent - see the
         *  `Spoiler` component. */
        spoilers?: readonly number[],
        /** Files that stay where they are: what travels is where to find them.
         *  Only ever set for a caller that said it can carry them. */
        fromDrive?: readonly KeptPick[],
        /** Told how far the files have got, for the line under the message
         *  while it is on its way. */
        report?: (progress: SendProgress) => void,
        /** Set when `body` is a translation of what was typed - see
         *  `translateOutgoing`. */
        translation?: core.ChatSentTranslation,
        /** Which of `files` go to be seen once, with their timer. Only ever set
         *  for a caller that said it can send them (`canViewOnce`). */
        viewOnce?: readonly ViewOnceChoice[],
        /** Each file followed and stoppable on its own - see `SendTrack`. A
         *  caller that ignores it sends the way it always did. */
        track?: SendTrack
    ) => void | Promise<SendOutcome>;
    /**
     * Whether the messages on their way are drawn in the conversation, as
     * bubbles with a ring on each picture (`OutgoingFileState`, on the message row itself), rather than as
     * lines under this box. The conversation says so; a task's box does not.
     */
    outgoingInConversation?: boolean;
    /**
     * The language what is written goes out in, or null to send it as written:
     * this reader's live translation of the conversation, handed in by the
     * chat callers and left off by a task's comment box. Each message is
     * translated when Send is pressed and shown in full before it goes; an
     * edit is never translated.
     */
    translateOutgoing?: string | null;
    /**
     * Whether this conversation seals what is sent into it, as the caller last
     * asked. Its words are then translated on this device only, never on the
     * server; the send asks again at the moment it goes, so a conversation
     * sealed since is covered too.
     */
    sealed?: boolean;
    /**
     * The same message, at an hour that has not happened yet.
     *
     * Absent where sending later makes no sense - a task's comment box, an edit -
     * and then the control is not drawn rather than drawn doing nothing. Answers
     * with a sentence when the server refuses, since the dialog is still open and
     * is the only place the person can read it.
     */
    onSchedule?: (
        sendAt: string,
        body: string,
        files: readonly File[]
    ) => Promise<{ error?: string }>;
    /**
     * Ask a question with answers under it.
     *
     * Absent where a poll makes no sense - a task's comment box, an edit - and
     * then the button is not drawn rather than drawn doing nothing. Answers with
     * a sentence when the server refuses, since the dialog is still open and is
     * the only place the person can read it.
     */
    onPoll?: (draft: PollDraft) => Promise<{ error?: string }>;
    /** Opens the location sheet. Absent where a location has nowhere to go. */
    onLocation?: () => void;
    /**
     * Whether this caller can send a file that stays where it is.
     *
     * A pick out of Drive is a place, not bytes. Where the caller can carry that
     * - the conversation can - it is sent as a place: nothing is downloaded into
     * this browser and uploaded back, which is a round trip of the whole file for
     * nothing and what made a big one impossible to share. Where it cannot - a
     * task's comment box, a meeting's chat - the bytes are fetched as before,
     * because silently dropping the file would be worse than copying it.
     */
    canShareFromDrive?: boolean;
    /** Whether a photo or video here may be sent to be seen once, on a phone. */
    canViewOnce?: boolean;
    /** Offer `@polar` where there is no conversation to mention people of - a
     *  task's thread, where Polar answers as a comment. False hides it. */
    polarMentions?: boolean;
    /** Why Polar and app commands are off in this conversation (sealed, or
     *  advanced chat privacy), shown when a message asks them anyway - the
     *  same rule the server refuses by (`lib/chat/apps-off.ts`). */
    appsOff?: string;
    /** A GIF or sticker chosen from the picker. Its own path rather than a
     *  staged file: it is already somewhere, and it is the whole message. */
    onMedia?: (address: string) => void | Promise<void>;
    /** One the reader kept, by its id. Its own path again, because a picture
     *  already stored here is copied rather than fetched back off Polaris. */
    onSaved?: (savedId: string) => void | Promise<void>;
    onSaveEdit?: (messageId: string, body: string) => void | Promise<void>;
    onCancelEdit?: () => void;
    /**
     * Whether the box draws its own rule and padding along its top edge.
     *
     * Off where the box is not the foot of a column but sits inside something
     * else - a reply under a comment - where a full-width rule cuts the
     * comment from its own answer.
     */
    divided?: boolean;
    /**
     * Emoji for a box that writes into a conversation: `:` opens the list, and
     * `custom` is the space's own - null in a direct message or a group, where
     * none can be used.
     *
     * Handed in by the chat's callers and left null under a task, which is the
     * same box and must never reach into the chat for anything.
     */
    emoji?: { readonly custom: PickerCustomEmoji | null } | null;
}) {
    const t = useTranslations("chat");
    const tFiles = useTranslations("components");
    const [body, setBody] = useState("");
    // "Improve" on the message: whether Polar is this account's, whether it is
    // rewriting the box now, and the field to fill last picked.
    // Off where apps are (sealed, or advanced chat privacy): Improve sends the
    // draft to Polar on the server, which is exactly what those refuse.
    const canImprove = usePolarAllowed() && !appsOff;
    const [rewriting, setRewriting] = useState(false);
    const [reveal, setReveal] = useState<{ token: number; label: string } | null>(null);
    /** What is in the box now, for a send that resolves after an await: the
     *  words typed while it waited are the ones that go. */
    const latestBody = useRef(body);
    useEffect(() => {
        latestBody.current = body;
    }, [body]);
    const translator = useTextTranslator();
    /** Where a message goes out, when it is translated before it goes. */
    const outgoingTo = translator && translateOutgoing && !editing ? translateOutgoing : null;
    const [preview, setPreview] = useState<OutgoingPreview | null>(null);
    const [files, setFiles] = useState<readonly File[]>([]);
    /** Picks that are staying where they are. Held apart from `files` because
     *  there are no bytes to hold: what is sent is where to find them. */
    const [kept, setKept] = useState<readonly KeptPick[]>([]);
    /** Which of the staged files were marked to arrive covered, by index. Kept
     *  beside the list rather than on it, because a `File` is the browser's own
     *  object and not somewhere to write a decision. */
    const [covered, setCovered] = useState<ReadonlySet<number>>(() => new Set());
    /** The same, for the ones staying where they are. A second set rather than
     *  one over both lists: the two are held apart, and an index into a list
     *  that does not hold it is how a mark lands on the wrong file. */
    const [coveredKept, setCoveredKept] = useState<ReadonlySet<number>>(() => new Set());
    /** Which staged files go to be seen once, by index, with their timer (null
     *  is until closed). Beside the list for the same reason as `covered`. */
    const [once, setOnce] = useState<ReadonlyMap<number, number | null>>(() => new Map());
    /** Where the phone app said each picked file came from. */
    const pickedFrom = useRef(new WeakMap<File, "camera" | "gallery">());
    // What the box refused, and whether it was a file over the size limit -
    // which an administrator can raise from right there (`raiseLimitHref`).
    const [refusal, setRefusal] = useState({ text: "", oversize: false });
    const refused = refusal.text;
    const setRefused = (text: string, oversize = false) => setRefusal({ text, oversize });
    const raiseNote = fixedLimits || raiseLimitHref ? "" : t("composer.refused.raise");
    // The space's moderation rules (docs/chat-e2ee-moderation.md), checked here
    // before anything leaves, since the server cannot read a sealed message. A
    // rule that warns or reports holds the message until the writer chooses.
    const moderation = useSpaceModeration();
    const [moderationHold, setModerationHold] = useState<{ text: string; verdict: Verdict } | null>(
        null
    );
    const moderationAccepted = useRef<string | null>(null);
    /** What the editor draws and offers for `:`, kept to one object per list so
     *  the editor is not told the list changed on every keystroke. */
    const customEntries = emoji?.custom?.entries ?? NO_CUSTOM_EMOJI;
    const writesEmoji = emoji !== null;
    const editorEmoji = useMemo(
        () => (writesEmoji ? { custom: customEntries } : null),
        [writesEmoji, customEntries]
    );
    /** Messages with files in them that have left the box and not yet landed,
     *  or that failed and are waiting to be tried again or given up on. Keyed by
     *  the box rather than held in it - see `useOutgoing`. A box with no key of
     *  its own keeps them for as long as it is on screen. */
    const ownScope = useRef(`box:${newOutgoingId()}`);
    const scope = draftKey ?? (channelId ? `channel:${channelId}` : ownScope.current);
    const outgoing = useOutgoing(scope);
    const [picking, setPicking] = useState(false);
    /** The staged file the picker is choosing a replacement for. */
    const [replacing, setReplacing] = useState<number | null>(null);
    /** Photos and videos open in the editor, waiting for its Send. */
    const [inEditor, setInEditor] = useState<readonly File[]>([]);
    /** Whether the "when" dialog is open, and what the server said about the
     *  last moment offered to it. */
    const [scheduling, setScheduling] = useState(false);
    const [scheduleBusy, setScheduleBusy] = useState(false);
    const [scheduleError, setScheduleError] = useState("");
    /** The same three for the poll dialog, which is the other thing this box
     *  sends that is not a line of text. */
    const [polling, setPolling] = useState(false);
    const [pollBusy, setPollBusy] = useState(false);
    const [pollError, setPollError] = useState("");
    // Two different noes with one answer on screen: the instance allows no files
    // in this kind of conversation, or this account may not send them anywhere.
    // Gone rather than disabled either way - a permanently dead button is a
    // promise the room cannot keep.
    const mayAttach = attachable && rules.maxAttachments > 0;
    // Whether this is something held in a hand, which is the only place a camera
    // button belongs: `capture` on a laptop opens the same file dialog as every
    // other picker, so the button would be a second paperclip wearing a camera.
    const [handheld, setHandheld] = useState(false);
    // On a phone the ways to add something sit behind one "+", in a sheet.
    const phone = usePhone();
    // The keyboard's height, remembered so the "+" panel opens at it.
    useEffect(() => (phone ? watchKeyboard() : undefined), [phone]);
    const [attaching, setAttaching] = useState(false);
    // A phone's keyboard has a microphone key of its own, so the box offers no
    // second one for dictating (`useKeyboardDictates`); the voice message stays.
    const keyboardDictates = useKeyboardDictates();
    useEffect(() => {
        setHandheld(typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
    }, []);
    // Bumped to have the editor start over from the body, which is how it is
    // cleared: the editor owns its document, and setting the value prop back to
    // "" does not empty it while it has the caret.
    const [generation, setGeneration] = useState(0);
    const lastAnnounced = useRef(0);

    // Asked in the browser rather than while rendering: the server has no
    // MediaRecorder, and a button that appeared only after hydration would be a
    // button that moves under somebody's finger.
    const [recordable, setRecordable] = useState(false);
    useEffect(() => setRecordable(canRecord()), []);

    // The same question about the screen. Separate from the one above because
    // the answer is different on a phone, which records sound perfectly well and
    // cannot share a screen at all.
    const [clippable, setClippable] = useState(false);
    useEffect(() => setClippable(canRecordClip()), []);
    const [clipping, setClipping] = useState(false);

    /**
     * Dictation: the browser's recognizer where there is one, Polaris's own
     * transcription where the person chose it or the browser has none. Both are
     * asked after mount, like the recorder, and Polaris is only asked when its
     * answer could change what the mic does - see `privateAvailable`.
     */
    const locale = useLocale();
    const [browserSpeech, setBrowserSpeech] = useState(false);
    useEffect(() => setBrowserSpeech(speechRecognizer() !== null), []);
    const [preferPrivate, setPreferPrivate] = useState(false);
    useEffect(() => setPreferPrivate(privateDictation()), []);
    const [micMenu, setMicMenu] = useState(false);
    // Never where apps are off (sealed, advanced chat privacy): dictation sends the audio away, as Improve sends the words.
    const askPrivate =
        !inCall && !appsOff && recordable && (!browserSpeech || preferPrivate || micMenu);
    const canPrivate = usePrivateDictation(askPrivate);
    const engine = inCall
        ? null
        : dictationEngine({
              browser: browserSpeech,
              private: canPrivate,
              preferPrivate,
              appsOff: Boolean(appsOff)
          });
    /** The "Private dictation" switch is in the mic menu: there is a choice. */
    const privateSwitch = browserSpeech && canPrivate;
    const dictation = useDictation({
        engine,
        locale,
        onText: (text) => hand(text),
        // The browser's recognizer cannot be used here (Brave's never answers):
        // the mic stays, on Polaris's own transcription.
        onBrowserUnusable: () => setBrowserSpeech(false)
    });
    const dictationKey = useShortcutHint("chat.dictate");

    /**
     * What was left in this box last time, put back.
     *
     * On the key rather than on mount: one composer serves whichever
     * conversation is on screen, so walking from one to another is this effect
     * running again with a different key - which is exactly when the box should
     * change what it is holding.
     *
     * Never over an edit. Rewriting a message puts that message in the box, and
     * a draft landing on top of it would replace what somebody is correcting
     * with something they wrote yesterday.
     */
    useEffect(() => {
        if (!draftKey || editing) return;
        const kept = readDraft(draftKey);
        if (!kept) return;
        setBody(kept);
        emptyTheBox();
    }, [draftKey]);

    /**
     * Everything that is typed, kept where the tab closing cannot take it.
     *
     * Written from the editor's own change rather than from an effect on the
     * body, and that is the whole of it: the body is also set by sending, by
     * clearing and by opening an edit, and a draft written on those would put
     * back what somebody had just got rid of. Blank throws the draft away - see
     * `keepDraft`.
     */
    const write = useCallback(
        (value: string) => {
            setBody(value);
            if (draftKey && !editing) keepDraft(draftKey, value);
        },
        [draftKey, editing]
    );

    /** The drafts put aside in this conversation, beside the one in the box. */
    const aside = useSavedDrafts(draftKey);

    // What is being written changes when the message being rewritten changes,
    // and not when the same message arrives again: a reload that replaced the
    // object would otherwise wipe what has been typed into it. Backing out of an
    // edit puts back whatever was in the box before it started - the draft, or
    // nothing - rather than leaving the message being corrected sitting there.
    const editingId = editing?.id ?? null;
    useEffect(() => {
        setBody(editing?.body ?? (draftKey ? readDraft(draftKey) : ""));
        emptyTheBox();
    }, [editingId]);

    /**
     * The caret goes where the writing is about to happen.
     *
     * Pressing reply on a message and then having to click the box is a step
     * nobody means to take - the press was the decision to write. The same for
     * an edit, where the text is already there and the cursor was not.
     *
     * Where it lands is the difference between the two. An edit has just replaced
     * what is in the box, so the end of it is the only sensible place. A reply
     * happens to a box somebody may be halfway through a sentence in - the way
     * everybody uses it is to type, decide it should answer something, and press
     * reply - so the caret goes back exactly where they left it.
     *
     * On the ids and nothing else. The objects are replaced whenever the
     * conversation reloads, and focusing on that would put the caret back at the
     * end of the line every time somebody else said something.
     */
    const replyingToId = replyingTo?.id ?? null;

    /**
     * Whatever is being dropped into the box, from wherever.
     *
     * The caller hands in mentions; the emoji picker below is the composer's own.
     * Both go through the editor's `insert`, which puts them where the caret is -
     * appending to the text instead looked like it worked and did not: the editor
     * ignores a value that changed while it has the focus, on purpose, so an
     * emoji picked with the caret in the box went nowhere at all.
     *
     * One counter for both, so the newest wins whichever it came from.
     */
    const [handed, setHanded] = useState<{ token: number; text: string } | null>(null);
    /**
     * Empty the box, and forget what was last put into it.
     *
     * The editor owns its document, so clearing it is asking it to start over
     * from the body - `generation` is its `resetAt`. In place, never a rebuild:
     * a rebuilt editor dropped what was typed while it mounted (BUG-0166).
     * What was handed in goes in the same breath, so an emoji picked before
     * sending is never put back into the box that has just been emptied.
     */
    const emptyTheBox = useCallback(() => {
        setHanded(null);
        setGeneration((current) => current + 1);
    }, []);
    const handedCount = useRef(0);
    const hand = useCallback((text: string) => {
        handedCount.current += 1;
        setHanded({ token: handedCount.current, text });
    }, []);

    const givenToken = insert?.token ?? 0;
    const givenText = insert?.text ?? "";
    useEffect(() => {
        if (!givenToken || !givenText) return;
        hand(givenText);
    }, [givenToken, givenText, hand]);

    const [focusAt, setFocusAt] = useState(0);
    const [focusWhere, setFocusWhere] = useState<"end" | "keep">("end");
    useEffect(() => {
        if (!editingId && !replyingToId) return;
        setFocusWhere(editingId ? "end" : "keep");
        setFocusAt((current) => current + 1);
        // `replyAt` as well as the id: pressing Reply on the message already
        // being answered changes nothing about what is being answered, and the
        // press still means "put me in the box". Without it, anybody who clicked
        // away and pressed Reply on the same message again got no caret.
    }, [editingId, replyingToId, replyAt]);

    /**
     * Opening a conversation puts the caret in the box.
     *
     * On anything with a pointer, where the next thing somebody does is type.
     * Never on a phone: focusing a field there throws the keyboard up over half
     * the conversation before anybody has asked to write anything, and the
     * messages somebody came to read are the half it covers.
     *
     * Asked of the browser here rather than read off state, because state
     * settles a tick later and by then the keyboard is already up.
     */
    useEffect(() => {
        if (disabled || editingId) return;
        if (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) return;
        setFocusWhere("end");
        setFocusAt((current) => current + 1);
    }, [channelId, disabled, editingId]);

    /**
     * Escape backs out.
     *
     * The edit first, then the reply, because that is the order they were
     * entered. Bound to the page rather than to the box so it works wherever the
     * pointer went; a dialog or a menu that is open owns the key first, and
     * closing that is what somebody pressing it meant.
     */
    useEffect(() => {
        if (!editing && !replyingTo) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            if (
                document.querySelector(
                    "[data-state='open'][role='dialog'], [data-state='open'][role='menu']"
                )
            ) {
                return;
            }
            event.preventDefault();
            if (editing) onCancelEdit?.();
            else onCancelReply?.();
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [editing, replyingTo, onCancelEdit, onCancelReply]);

    /**
     * Escape stops dictation, ahead of backing out of an edit or a reply - it is
     * the most recent thing started. Caught on the way down so the other
     * listener never sees it - unless it is meant for a dialog or menu open over
     * the box, or for another box on screen.
     */
    const box = useRef<HTMLDivElement>(null);
    const dictating = dictation.active;
    const stopDictation = dictation.stop;
    const cancelDictation = dictation.cancel;
    useEffect(() => {
        if (!dictating) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            const target = event.target instanceof Element ? event.target : null;
            const owner = target?.closest(ESCAPE_OWNERS);
            if (owner && !owner.contains(box.current)) return;
            const other = target?.closest("[data-chat-composer]");
            if (other && other !== box.current) return;
            event.preventDefault();
            event.stopPropagation();
            stopDictation();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [dictating, stopDictation]);

    // One composer serves whichever conversation is on screen: walking to
    // another one ends what was being said into this one.
    useEffect(() => cancelDictation, [channelId, draftKey, cancelDictation]);

    // Code points rather than length, so the count matches the one the server
    // makes: an emoji is one character to the person typing it and two to
    // JavaScript.
    const typed = [...body.trim()].length;
    const tooLong = typed > rules.maxMessageLength;
    const maxBytes = rules.maxAttachmentMib * 1024 * 1024;

    // Whether there is anything here to send, asked of the written text rather
    // than of the stored source. Spaces and line breaks alone are not a message,
    // and they do not always serialize to an empty string.
    const blank = useMemo(() => isBlankMarkdown(body), [body]);
    const voiceFirst = mayAttach && recordable && !inCall && blank && files.length === 0;

    const staged =
        files.length > 0 || kept.length > 0 || inEditor.length > 0 || scheduleBusy || pollBusy;
    useEffect(() => (staged ? holdReload() : undefined), [staged]);

    /**
     * A recording goes as soon as it is stopped.
     *
     * Not staged like a picked file: somebody who has just said the thing has
     * already decided to send it, and a recording sitting in a tray waiting for
     * a second press is the shape everybody gets wrong. Canceling is the other
     * button, and it is next to it while the recording runs.
     */
    /** The recording being made goes to be heard once. */
    const [voiceOnce, setVoiceOnce] = useState(false);
    const voice = useVoiceRecording((file, sound) => {
        if (disabled) return;
        if (file.size > maxBytes) {
            setRefused(
                [
                    t("composer.refused.recordingTooBig", { limit: rules.maxAttachmentMib }),
                    raiseNote
                ]
                    .filter(Boolean)
                    .join(" "),
                true
            );
            return;
        }
        setRefused("");
        const heardOnce = canViewOnce && voiceOnce;
        setVoiceOnce(false);
        void deliver({
            id: newOutgoingId(),
            scope,
            body: "",
            files: [file],
            kept: [],
            sounds: [sound],
            hidden: [],
            ...(heardOnce ? { viewOnce: [{ index: 0, seconds: null, captured: null }] } : {})
        });
    });
    useEffect(() => {
        if (!voice.recording) setVoiceOnce(false);
    }, [voice.recording]);

    /**
     * Send a message that carries files, and keep it on screen until it lands.
     *
     * What comes back decides what happens to it: nothing means it arrived and it
     * goes; a reason means it did not, and it stays with that reason and a way to
     * try again. Never sent without its files - the caller refuses the whole
     * message when one of them does not make it.
     */
    const deliver = async (one: Omit<Outgoing, "phase" | "error" | "progress">): Promise<void> => {
        const settle = (change: (was: Outgoing) => Outgoing | null) =>
            patchOutgoing(one.id, change);
        // What an earlier try already put on the server is not sent again: a
        // retry after one picture of an album failed sends that picture alone.
        const staged = one.staged ?? one.files.map(() => null);
        const items: OutgoingItem[] = one.files.map((_, at) =>
            staged[at] ? { phase: "sent", fraction: 1 } : { phase: "waiting", fraction: 0 }
        );
        // Drawn in the conversation, it is drawn at the size it lands at - see
        // `outgoingMessage` - so each picture and video is measured first. A
        // moment at most: one that takes longer is drawn as it is and given
        // its size when the measure comes.
        const measuring =
            outgoingInConversation && !one.shapes
                ? Promise.all(one.files.map((file) => measureMedia(file).catch(() => null)))
                : null;
        const shapes =
            one.shapes ??
            (measuring
                ? await Promise.race([
                      measuring,
                      new Promise<undefined>((resolve) => setTimeout(resolve, MEASURE_PATIENCE_MS))
                  ])
                : undefined);
        const at = one.at ?? new Date().toISOString();
        if (!putOutgoing({ ...one, phase: "sending", error: undefined, items, staged, at, shapes }))
            return;
        if (!shapes && measuring) {
            void measuring.then((found) => settle((was) => ({ ...was, shapes: found })));
        }
        setOutgoingHandlers(one.id, {
            retry: () => {
                const now = outgoingById(one.id);
                if (now) void deliver(now);
            },
            remove: () => {
                const now = outgoingById(one.id);
                if (now) abandon(now);
            }
        });
        const track: SendTrack = {
            staged,
            signal: outgoingSignals(one.id, one.files.length),
            onFile: (index, item) =>
                settle((was) => ({
                    ...was,
                    items: (was.items ?? []).map((entry, at) => (at === index ? item : entry))
                })),
            onStaged: (index, id) =>
                settle((was) => ({
                    ...was,
                    staged: (was.staged ?? []).map((entry, at) => (at === index ? id : entry))
                })),
            onPosted: (messageId) => {
                const now = outgoingById(one.id);
                if (!now) return;
                const row = outgoingRowId(one.id);
                rememberLanded(messageId, {
                    key: row,
                    files: now.files.flatMap((file, index) =>
                        now.items?.[index]?.phase === "cancelled"
                            ? []
                            : [{ file, key: outgoingFileId(row, index) }]
                    )
                });
                settle((was) => ({ ...was, posted: messageId }));
            }
        };
        let outcome: SendOutcome;
        try {
            outcome = await onSend(
                one.body,
                one.files,
                one.sounds,
                one.hidden,
                one.kept,
                (progress) =>
                    settle((was) => (was.phase === "sending" ? { ...was, progress } : was)),
                one.translation,
                one.viewOnce,
                track
            );
        } catch {
            outcome = { error: t("composer.outgoing.notSent") };
        }
        const answer = outcome && typeof outcome === "object" ? outcome : undefined;
        if (answer?.cancelled) {
            // Every file was taken out of it: the words go back in the box.
            const now = outgoingById(one.id);
            if (now) abandon(now);
            return;
        }
        if (answer?.error) {
            const error = answer.error;
            settle((was) => {
                // The files the sender stopped are out of the message for good.
                const stopped = new Set(
                    (was.items ?? []).flatMap((item, at) =>
                        item.phase === "cancelled" ? [at] : []
                    )
                );
                const kept = withoutFiles(was, stopped);
                return {
                    ...kept,
                    phase: "failed",
                    error,
                    progress: undefined,
                    staged: answer.keepStaged ? kept.staged : undefined,
                    items: (kept.items ?? []).map((item, at) =>
                        answer.keepStaged && kept.staged?.[at]
                            ? item
                            : { phase: "failed" as const, fraction: 0 }
                    )
                };
            });
        } else settle(() => null);
    };

    /**
     * Give up on a message that did not go.
     *
     * The files go with it - they are what failed - but the words are put back in
     * the box when it is empty, because somebody who wrote a sentence under a
     * picture did not decide to delete the sentence by deciding not to retry.
     */
    const abandon = (one: Outgoing) => {
        patchOutgoing(one.id, () => null);
        // What already went up for it is taken off the storage now rather than
        // waiting for the sweep.
        if (channelId) {
            for (const id of one.staged ?? []) {
                if (!id) continue;
                void fetch(`/api/chat/channels/${channelId}/uploads?id=${encodeURIComponent(id)}`, {
                    method: "DELETE"
                }).catch(() => undefined);
            }
        }
        if (one.body && isBlankMarkdown(body)) {
            setBody(one.body);
            emptyTheBox();
        }
    };

    /**
     * Send what is in the box.
     *
     * With the messages going out in another language, the first press asks
     * for the translation and shows it - nothing leaves until the writer has
     * seen the words the room will read and chosen them, or chosen to send
     * what they wrote. `choice` is that choice; Enter on a translation that
     * is already shown is the same as pressing its button.
     */
    const submit = async (value: string, choice?: "translated" | "original", seenOnce = false) => {
        const text = isBlankMarkdown(value) ? "" : value.trim();
        // A message that is only a file is a message. Making somebody type
        // "here" before they can send a screenshot is a tax on the common case.
        if (disabled || tooLong || (!text && files.length === 0 && kept.length === 0)) return;
        // An edit that puts back the words already there changes nothing.
        if (editing && !isDirty(editing.body, text)) return onCancelEdit?.();
        if (appsOff && asksAnApp(text)) {
            setRefused(appsOff);
            return;
        }
        const verdict = checkMessage(moderation, {
            text,
            fileNames: [...files.map((file) => file.name), ...kept.map((pick) => pick.name)]
        });
        if (verdict?.action === "block") {
            setModerationHold(null);
            setRefused(t("spaceModeration.blocked", { rule: verdict.rule.name }));
            return;
        }
        if (verdict && verdict.action !== "blur" && moderationAccepted.current !== text) {
            setModerationHold({ text, verdict });
            return;
        }
        moderationAccepted.current = null;
        setModerationHold(null);
        let translation: core.ChatSentTranslation | undefined;
        let words = text;
        // Seen once goes as written: a translation shown first would be a second
        // press that sends it the ordinary way.
        if (outgoingTo && translator && text && choice !== "original" && !seenOnce) {
            const shown =
                preview !== null && preview.source === text && preview.to === outgoingTo
                    ? preview
                    : null;
            if (shown?.phase === "working") return;
            if (shown?.phase === "ready") {
                if (!fitsLength(shown.text, rules.maxMessageLength)) return;
                translation = sentRecord(shown, text) ?? undefined;
                if (translation) words = shown.text;
            } else {
                // A translation that failed is not asked again by Enter: the
                // strip is offering to send what was written.
                if (shown?.phase === "failed") return;
                const asked: OutgoingPreview = { source: text, to: outgoingTo, phase: "working" };
                setPreview(asked);
                // A sealed conversation's words never reach the server in the
                // clear, translation included: translated on this device or not
                // at all. Not knowing whether it seals counts as sealed.
                const deviceOnly =
                    sealed ||
                    (channelId !== null && (await sealsSendsIn(channelId).catch(() => true)));
                const outcome = await translateMarkdown(text, (words) =>
                    translator.translate(words, outgoingTo, { deviceOnly })
                );
                setPreview((now) => {
                    if (now !== asked) return now;
                    if (outcome.kind === "translated")
                        return {
                            ...asked,
                            phase: "ready",
                            text: outcome.text,
                            detected: outcome.detected
                        };
                    return outcome.kind === "same" ? null : { ...asked, phase: "failed" };
                });
                // Already in that language: there is nothing to choose between.
                // What goes is what is in the box now - words typed while the
                // answer came back are part of it, and are asked about anew
                // when they changed what was being sent.
                if (outcome.kind === "same") {
                    const now = latestBody.current;
                    return void (now === value ? submit(value, "original") : submit(now));
                }
                return;
            }
        }
        // Sent to be seen once: the words travel as a small text file, so the
        // message itself carries none and every preview, notice and quote of
        // it has nothing to show. Only a message that is words alone.
        const onceText =
            seenOnce && canViewOnce && !editing && files.length === 0 && kept.length === 0
                ? viewOnceTextFile(words)
                : null;
        if (seenOnce && !onceText) {
            setRefused(t("viewOnce.textTooLong"));
            return;
        }
        setPreview(null);
        // Sending is the end of what was being said, and words still on their
        // way would land in the box it just emptied.
        dictation.cancel();
        const sending = files;
        const staying = kept;
        // The marks over both lists, in the order the server reads them: the
        // uploads first and then the ones staying where they are.
        const hidden = [...covered, ...[...coveredKept].map((at) => sending.length + at)].sort(
            (one, other) => one - other
        );
        const viewOnce = [...once]
            .filter(([at]) => sending[at] !== undefined)
            .map(([index, seconds]) => ({
                index,
                seconds,
                captured: pickedFrom.current.get(sending[index]!) ?? null
            }));
        setBody("");
        setFiles([]);
        setKept([]);
        setCovered(new Set());
        setCoveredKept(new Set());
        setOnce(new Map());
        setRefused("");
        emptyTheBox();
        // It is somewhere that is not a browser now.
        if (draftKey && !editing) dropDraft(draftKey);
        if (editing && onSaveEdit) await onSaveEdit(editing.id, text);
        else if (onceText) {
            // Open until it is closed: a timer would take the words away mid-sentence.
            await deliver({
                id: newOutgoingId(),
                scope,
                body: "",
                files: [onceText],
                kept: [],
                hidden: [],
                viewOnce: [{ index: 0, seconds: null, captured: null }]
            });
        } else if (sending.length > 0 || staying.length > 0) {
            await deliver({
                id: newOutgoingId(),
                scope,
                body: words,
                files: sending,
                kept: staying,
                hidden,
                translation,
                ...(viewOnce.length > 0 ? { viewOnce } : {})
            });
        } else {
            const outcome = await onSend(
                words,
                sending,
                undefined,
                hidden,
                staying,
                undefined,
                translation
            );
            // Refused (slow mode, a mute, a sealed send turned down): the words go back in the box with
            // why, never lost with the refusal - unless something new was typed there meanwhile.
            if (outcome && outcome.error !== undefined && !outcome.cancelled) {
                if (!latestBody.current.trim()) {
                    setBody(words);
                    emptyTheBox();
                }
                // Empty when it was said already (the screen's own error line).
                if (outcome.error) setRefused(outcome.error);
            }
        }
    };

    /**
     * The same message, put down for later.
     *
     * Everything is emptied only once the server has taken it, unlike sending -
     * a message that goes now is gone whatever happens next, and one that is
     * refused at the moment it is scheduled has to be left where it was typed.
     */
    const schedule = async (sendAt: string) => {
        if (!onSchedule || disabled || tooLong) return;
        const text = isBlankMarkdown(body) ? "" : body.trim();
        if (!text && files.length === 0) return;
        // A scheduled message is copied when it goes, and a view-once file is
        // not one to keep a copy of: said, rather than sent without it.
        if (once.size > 0) {
            setScheduleError(t("viewOnce.notScheduled"));
            return;
        }
        // Scheduled is sent later by the server on this writer's behalf, so a rule
        // that would stop it now stops it here; one that only warns is not asked.
        const verdict = checkMessage(moderation, {
            text,
            fileNames: files.map((file) => file.name)
        });
        if (verdict?.action === "block") {
            setScheduleError(t("spaceModeration.blocked", { rule: verdict.rule.name }));
            return;
        }
        setScheduleBusy(true);
        setScheduleError("");
        const result = await onSchedule(sendAt, text, files);
        setScheduleBusy(false);
        if (result.error) {
            setScheduleError(result.error);
            return;
        }
        setBody("");
        setFiles([]);
        setRefused("");
        emptyTheBox();
        if (draftKey) dropDraft(draftKey);
        setScheduling(false);
    };

    /**
     * Put what is in the box aside, and give the box back.
     *
     * Text only. A staged file is bytes held in this tab, and a draft lives in
     * this browser's storage, which is no place for a forty-megabyte video - so
     * with files staged the item says so rather than quietly keeping the words
     * and dropping the rest.
     */
    const putAside = () => {
        if (!draftKey || editing || files.length > 0) return;
        if (!aside.save(body)) return;
        setBody("");
        setRefused("");
        emptyTheBox();
        // The box is empty now, and so is its own draft - what was in it is
        // kept in the list instead.
        dropDraft(draftKey);
    };

    /**
     * Bring a put-aside draft back into the box.
     *
     * Whatever is in the box already is not thrown away to make room for it: it
     * is put aside in its place, so bringing one back never costs another.
     */
    const bringBack = (draft: SavedDraft) => {
        if (!draftKey || editing) return;
        if (!isBlankMarkdown(body)) aside.save(body);
        aside.remove(draft.key);
        setBody(draft.body);
        keepDraft(draftKey, draft.body);
        emptyTheBox();
        setFocusWhere("end");
        setFocusAt((current) => current + 1);
    };

    /**
     * Send the poll.
     *
     * Nothing in the box is touched either way. A poll is its own message and
     * carries none of what somebody was halfway through typing, so emptying the
     * field on the way out would throw away a sentence they never asked to send.
     */
    const askPoll = async (draft: PollDraft) => {
        if (!onPoll || disabled) return;
        setPollBusy(true);
        setPollError("");
        const result = await onPoll(draft);
        setPollBusy(false);
        if (result.error) {
            setPollError(result.error);
            return;
        }
        setPolling(false);
    };

    /**
     * Take what fits and say what did not.
     *
     * Silently dropping the eleventh file is how somebody sends ten of the
     * twelve screenshots they meant to and finds out later.
     *
     * Answers how many it took, which is what a paste needs: a clipboard that
     * carries a picture and text at once has to keep the text when the picture is
     * refused - no permission to send files, or a message already holding as many
     * as it may - or the paste is eaten and nothing at all appears.
     */
    /**
     * Files chosen from somewhere other than this machine.
     *
     * The same dialog Mail uses, so "attach a file" means the same thing
     * wherever somebody is in Polaris. What it hands back is where a file is;
     * Polaris fetches it and hands it over as an ordinary file, which is what
     * this composer already knows how to stage.
     */
    const takePicked = async (picked: readonly PickedFile[]): Promise<void> => {
        const {
            files: got,
            kept: staying,
            failed
        } = await asFiles(picked, {
            unreachable: tFiles("files.fetchFailed"),
            keepDrive: canShareFromDrive
        });
        if (failed.length > 0) setRefused(failed[0] ?? "");
        if (got.length > 0) pickMedia(got);
        if (staying.length > 0) keep(staying);
    };

    /**
     * Stage files that are staying where they are.
     *
     * The count is the message's, shared with the uploads - a message carries so
     * many files and it does not matter where each of them lives. The size is
     * deliberately not checked: nothing is being stored, and whether this
     * instance copies these or points at them is its own setting, answered by
     * the server when the message is sent.
     */
    const keep = (staying: readonly KeptPick[]): void => {
        if (!attachable) {
            setRefused(t("composer.refused.notAllowed"));
            return;
        }
        const room = Math.max(0, rules.maxAttachments - files.length - kept.length);
        const accepted = staying.slice(0, room);
        if (accepted.length < staying.length) {
            setRefused(
                rules.maxAttachments === 0
                    ? t("composer.refused.noFiles")
                    : t("composer.refused.tooMany", { count: rules.maxAttachments })
            );
        }
        if (accepted.length > 0) setKept((current) => [...current, ...accepted]);
    };

    const stage = (picked: ArrayLike<File> | null): number => {
        const accepted = admit(picked, rules.maxAttachments - files.length - kept.length);
        if (accepted.length > 0) setFiles((current) => [...current, ...accepted]);
        return accepted.length;
    };

    // Inside a conversation that takes files dropped anywhere over it, the
    // conversation is the target and hands them here; the box takes them on its
    // own only where it stands alone.
    const inDropArea = useFileDropSink((dropped) => void stage(dropped), !disabled);
    const { over: dropping, dropProps } = useFileDrop({
        onFiles: (dropped) => void stage(dropped),
        // Not off where files are not allowed: the drop still lands here, so
        // the composer can say why it took nothing.
        disabled: disabled || inDropArea
    });

    /** Swap one staged file for another, in its place and keeping its marks. */
    const restage = (index: number, replacement: File): void => {
        const [accepted] = admit([replacement], 1);
        if (!accepted) return;
        setFiles((current) => current.map((file, at) => (at === index ? accepted : file)));
        if (!viewOnceable(typeOfFile(accepted.type, accepted.name))) {
            setOnce((current) => {
                if (!current.has(index)) return current;
                const next = new Map(current);
                next.delete(index);
                return next;
            });
        }
    };

    /** Put the first pick in place of the staged file being replaced. */
    const takeReplacement = async (index: number, picked: readonly PickedFile[]): Promise<void> => {
        const { files: got, failed } = await asFiles(picked, {
            unreachable: tFiles("files.fetchFailed")
        });
        if (failed.length > 0) setRefused(failed[0] ?? "");
        const [replacement] = got;
        if (replacement) restage(index, replacement);
    };

    /** Take one staged file off the message. */
    const unstage = (index: number): void => {
        if (index < 0) return;
        setFiles((current) => current.filter((_, at) => at !== index));
        // The marks are by position, so removing one
        // shifts every mark after it.
        setCovered((current) => {
            const next = new Set<number>();
            for (const at of current) {
                if (at < index) next.add(at);
                else if (at > index) next.add(at - 1);
            }
            return next;
        });
        setOnce((current) => {
            const next = new Map<number, number | null>();
            for (const [at, seconds] of current) {
                if (at < index) next.set(at, seconds);
                else if (at > index) next.set(at - 1, seconds);
            }
            return next;
        });
    };

    /**
     * Open picked photos and videos in the editor, and stage everything else.
     * The editor's items are a message of their own, so they have the whole
     * message's room.
     */
    const pickMedia = (picked: readonly File[]): void => {
        const media = picked.filter(isEditorMedia);
        const other = picked.filter((file) => !isEditorMedia(file));
        if (other.length > 0) stage(other);
        if (media.length === 0) return;
        const accepted = admit(media, rules.maxAttachments - inEditor.length);
        if (accepted.length > 0) setInEditor((current) => [...current, ...accepted]);
    };

    /** The editor's Send: one message, or one per captioned item. */
    const sendEdited = (media: readonly EditedMedia[], viewOnce: boolean): void => {
        if (disabled) return;
        // Said in the editor, which stays open: an edited photo can come out
        // heavier than the one picked, and the edits are not thrown away for it.
        const tooBig = media.find((one) => one.file.size > maxBytes);
        if (tooBig) {
            setRefused(
                [
                    t("composer.refused.tooBig", {
                        name: tooBig.file.name,
                        size: (tooBig.file.size / (1024 * 1024)).toFixed(1),
                        limit: rules.maxAttachmentMib
                    }),
                    raiseNote
                ]
                    .filter(Boolean)
                    .join(" "),
                true
            );
            return;
        }
        setInEditor([]);
        setRefused("");
        for (const message of planMediaSend(media, canViewOnce && viewOnce)) {
            void deliver({
                id: newOutgoingId(),
                scope,
                body: message.body,
                files: message.files,
                kept: [],
                hidden: [],
                ...(message.viewOnce.length > 0 ? { viewOnce: message.viewOnce } : {})
            });
        }
    };

    /**
     * The files of a pick that fit: under the size limit and within `room`,
     * with what did not fit said in the composer's notice.
     */
    const admit = (picked: ArrayLike<File> | null, space: number): File[] => {
        if (!picked || picked.length === 0) return [];
        // Said rather than ignored: a file dropped onto a box that quietly does
        // nothing with it reads as a broken composer.
        if (!attachable) {
            setRefused(t("composer.refused.notAllowed"));
            return [];
        }
        const chosen = Array.from(picked);
        const room = Math.max(0, space);
        const small = chosen.filter((file) => file.size <= maxBytes);
        const accepted = small.slice(0, room);

        const notes: string[] = [];
        // Named, with its size: a phone's own recordings are routinely bigger
        // than the limit, and "files can be up to 25 MB" under a gallery pick
        // that put nothing in the box reads as the upload having failed.
        const [large, ...alsoLarge] = chosen.filter((file) => file.size > maxBytes);
        if (large) {
            notes.push(
                t("composer.refused.tooBig", {
                    name: large.name,
                    size: (large.size / (1024 * 1024)).toFixed(1),
                    limit: rules.maxAttachmentMib
                })
            );
            if (alsoLarge.length > 0)
                notes.push(t("composer.refused.tooBigOthers", { count: alsoLarge.length }));
            if (raiseNote) notes.push(raiseNote);
        }
        if (accepted.length < small.length) {
            notes.push(
                rules.maxAttachments === 0
                    ? t("composer.refused.noFiles")
                    : t("composer.refused.tooMany", { count: rules.maxAttachments })
            );
        }
        setRefused(notes.join(" "), Boolean(large));
        // Asked once per pick and forgotten by the app as it answers, so a file
        // pasted afterwards is not taken for one from the camera.
        const source = lastPickSource();
        if (source) for (const file of accepted) pickedFrom.current.set(file, source);
        return accepted;
    };

    const announce = () => {
        // Nobody to tell, and nobody to tell them as. A call has no typing
        // indicator, and half the people in one have no session for an action
        // that starts with `requirePermission` to run under. A comment box has
        // no conversation at all, and hands in no way to announce one.
        if (inCall || !onTyping) return;
        const now = Date.now();
        if (now - lastAnnounced.current < TYPING_EVERY_MS) return;
        lastAnnounced.current = now;
        onTyping();
    };

    /**
     * A recording is announced the way typing is.
     *
     * Without it the other side gets half a minute of nothing - and no dots,
     * because nobody is typing - which is indistinguishable from having been
     * left mid-conversation. Repeated on the same interval because the indicator
     * lapses after a few seconds by design, and a recording runs for minutes.
     */
    useEffect(() => {
        if (!voice.recording || disabled || inCall || !onTyping) return;
        const say = () => {
            lastAnnounced.current = Date.now();
            onTyping("recording");
        };
        say();
        const timer = setInterval(say, TYPING_EVERY_MS);
        return () => clearInterval(timer);
    }, [voice.recording, disabled, inCall, onTyping]);

    /** Dictation on or off, from the mic, its key, or nothing else. */
    const toggleDictation = () => {
        if (dictation.active) return dictation.stop();
        if (disabled || !engine) return;
        dictation.start();
    };

    return (
        <div
            ref={box}
            data-chat-composer=""
            // Every keystroke is already the draft, so a reload for an update
            // costs nothing typed here - except an edit, which has no draft.
            {...(draftKey && !editing ? { [RELOAD_KEEPS_ATTRIBUTE]: "" } : {})}
            // The dictation key, while the focus is in this box: two boxes on
            // screen (a thread beside its channel) must not both start.
            onKeyDown={(event) => {
                if (editing || !engine || !shortcutPressed(event, "chat.dictate")) return;
                event.preventDefault();
                toggleDictation();
            }}
            // Files only: a drag of selected text or a link goes on into the
            // editor as it always did, and a drag that crosses the editor's own
            // children does not flicker the overlay on and off.
            {...dropProps}
            className={cn(
                "relative shrink-0 transition-colors",
                divided && "border-t border-border p-3"
            )}
        >
            <FileDropOverlay over={dropping} label={t("composer.dropToAttach")} />
            {!editing && (
                <SavedDraftsBar
                    drafts={aside.drafts}
                    onRestore={bringBack}
                    onDelete={aside.remove}
                />
            )}

            {replyingTo && !editing && (
                <div className="mb-2 flex items-center gap-2 rounded-md bg-muted px-2 py-1 text-xs">
                    <CornerUpLeft className="size-3 shrink-0 text-muted-foreground" />
                    <span
                        className="min-w-0 max-w-full shrink-0 truncate text-muted-foreground"
                        title={t("composer.replyingTo")}
                    >
                        {t("composer.replyingTo")}
                    </span>
                    {/* A line Polaris wrote has nobody behind it to name. */}
                    {replyingTo.kind !== "system" && (
                        <span className="shrink-0 font-medium">
                            {replyingTo.authorName ?? t("composer.somebodyWhoHasLeft")}
                        </span>
                    )}
                    {replyingFrom && (
                        <span className="shrink-0 text-muted-foreground">
                            in {replyingFrom.channel ? `#${replyingFrom.name}` : replyingFrom.name}
                        </span>
                    )}
                    {/* The words, not the Markdown. Answering a code block used
                        to fill this bar with backticks and a language tag. */}
                    <span
                        className="min-w-0 flex-1 truncate text-muted-foreground"
                        title={plainExcerpt(replyingTo.body, 200)}
                    >
                        {plainExcerpt(replyingTo.body, 200)}
                    </span>
                    <button
                        type="button"
                        aria-label={t("composer.stopReplying")}
                        onClick={onCancelReply}
                        className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <X className="size-3.5" />
                    </button>
                </div>
            )}

            {editing && (
                <div className="mb-2 flex items-center justify-between gap-2 rounded-md bg-muted px-2 py-1 text-xs">
                    <span className="text-muted-foreground">
                        {t("composer.editingAMessage")}
                        <span className="hidden text-foreground-subtle sm:inline">
                            {t("composer.escapeToCancel")}
                        </span>
                    </span>
                    <button
                        type="button"
                        aria-label={t("composer.stopEditing")}
                        onClick={onCancelEdit}
                        className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <X className="size-3.5" />
                    </button>
                </div>
            )}

            {(refused || voice.error) && (
                <div
                    role="alert"
                    className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
                >
                    <span className="min-w-0 flex-[1_1_16rem] text-danger">
                        {refused || voice.error}
                    </span>
                    {refused && refusal.oversize && raiseLimitHref && !fixedLimits ? (
                        <Link
                            href={raiseLimitHref}
                            className="shrink-0 font-medium text-foreground underline-offset-2 hover:underline"
                        >
                            {t("composer.raiseLimit")}
                        </Link>
                    ) : null}
                    <button
                        type="button"
                        aria-label={t("composer.dismissNotice")}
                        onClick={() => {
                            setRefused("");
                            voice.dismissError();
                        }}
                        className="ms-auto -m-2 flex size-11 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:text-foreground sm:size-7 sm:-m-1"
                    >
                        <X className="size-3.5" />
                    </button>
                </div>
            )}

            {moderationHold &&
            moderationHold.text === (isBlankMarkdown(body) ? "" : body.trim()) ? (
                <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-xs">
                    <span className="min-w-0 flex-[1_1_16rem] text-warning">
                        {t(
                            moderationHold.verdict.action === "report"
                                ? "spaceModeration.reportWarn"
                                : "spaceModeration.warn",
                            {
                                rule: moderationHold.verdict.rule.name
                            }
                        )}
                    </span>
                    <Button
                        className="ms-auto"
                        size="sm"
                        variant="ghost"
                        onClick={() => setModerationHold(null)}
                    >
                        {t("spaceModeration.keepEditing")}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            moderationAccepted.current = moderationHold.text;
                            void submit(body);
                        }}
                    >
                        {t("spaceModeration.sendAnyway")}
                    </Button>
                </div>
            ) : null}

            {/* Shown only while it is a translation of what is in the box: a
                word changed after Send was pressed is a different message. */}
            {outgoingTo &&
            preview &&
            preview.to === outgoingTo &&
            preview.source === (isBlankMarkdown(body) ? "" : body.trim()) ? (
                <OutgoingTranslationStrip
                    preview={preview}
                    maxLength={rules.maxMessageLength}
                    onSendTranslation={() => void submit(body, "translated")}
                    onSendOriginal={() => void submit(body, "original")}
                    onCancel={() => setPreview(null)}
                />
            ) : (
                outgoingTo && <OutgoingLanguageNote to={outgoingTo} />
            )}

            {!outgoingInConversation && (
                <OutgoingList
                    outgoing={outgoing}
                    onRetry={(one) => void deliver(one)}
                    onRemove={abandon}
                />
            )}

            {(files.length > 0 || kept.length > 0) && (
                <ul className="mb-2 flex flex-wrap items-end gap-2">
                    {files.map((file, index) => (
                        <StagedFile
                            key={`${file.name}:${file.lastModified}:${index}`}
                            file={file}
                            covered={covered.has(index)}
                            viewOnce={
                                canViewOnce && viewOnceable(typeOfFile(file.type, file.name))
                                    ? { seconds: once.has(index) ? once.get(index)! : undefined }
                                    : null
                            }
                            onViewOnce={(seconds) =>
                                setOnce((current) => {
                                    const next = new Map(current);
                                    if (seconds === undefined) next.delete(index);
                                    else next.set(index, seconds);
                                    return next;
                                })
                            }
                            onCover={() =>
                                setCovered((current) => {
                                    const next = new Set(current);
                                    if (next.has(index)) next.delete(index);
                                    else next.add(index);
                                    return next;
                                })
                            }
                            onRemove={() => unstage(index)}
                            onReplace={() => setReplacing(index)}
                        />
                    ))}
                    {kept.map((one, index) => (
                        <StagedFromDrive
                            key={`${one.connectionId}:${one.path}`}
                            kept={one}
                            covered={coveredKept.has(index)}
                            onCover={() =>
                                setCoveredKept((current) => {
                                    const next = new Set(current);
                                    if (next.has(index)) next.delete(index);
                                    else next.add(index);
                                    return next;
                                })
                            }
                            onRemove={() => {
                                setKept((current) => current.filter((_, at) => at !== index));
                                setCoveredKept((current) => {
                                    const next = new Set<number>();
                                    for (const at of current) {
                                        if (at < index) next.add(at);
                                        else if (at > index) next.add(at - 1);
                                    }
                                    return next;
                                });
                            }}
                        />
                    ))}
                </ul>
            )}

            {voice.recording && (
                <div className="mb-2 flex flex-col gap-1.5 rounded-md border border-border bg-field px-3 py-2">
                    {/* Said while there is still time to do something about it.
                        A recording that turns out to be silence is only ever
                        discovered by the person it was sent to. */}
                    {voice.silent && (
                        <p role="status" className="flex items-center gap-1.5 text-xs text-danger">
                            <MicOff className="size-3.5 shrink-0" />
                            {t("composer.polarisIsNotHearingAnything")}
                        </p>
                    )}
                    <div className="flex items-center gap-2">
                        <span
                            aria-hidden="true"
                            className="size-2 shrink-0 animate-pulse rounded-full bg-danger"
                        />
                        <span className="shrink-0 text-sm font-medium tabular-nums">
                            {spokenLength(voice.seconds)}
                        </span>
                        {/* What the microphone is hearing, now. The one thing
                            that tells somebody it is working without them
                            playing anything back. */}
                        <span
                            aria-hidden="true"
                            className="flex h-6 min-w-0 flex-1 items-center gap-px overflow-hidden"
                        >
                            {voice.levels.map((level, at) => (
                                <span
                                    key={at}
                                    // A fraction of the loudest moment so far, so
                                    // this reads like the waveform the message
                                    // arrives with rather than like a microphone
                                    // that is barely picking anything up.
                                    style={{
                                        height: `${Math.max(8, Math.min(100, level * 100))}%`
                                    }}
                                    className={cn(
                                        "w-1 shrink-0 rounded-full",
                                        voice.silent ? "bg-border" : "bg-primary"
                                    )}
                                />
                            ))}
                        </span>
                        <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
                            {t("composer.timeLeft", {
                                time: spokenLength(MAX_VOICE_SECONDS - voice.seconds)
                            })}
                        </span>
                        {/* Heard once, like a photo seen once: the server takes
                            a recording the same way it takes a staged one. */}
                        {canViewOnce && (
                            <button
                                type="button"
                                aria-pressed={voiceOnce}
                                aria-label={t("composer.voiceViewOnce")}
                                title={
                                    voiceOnce
                                        ? t("composer.voiceViewOnceOn")
                                        : t("composer.voiceViewOnce")
                                }
                                onClick={() => setVoiceOnce((now) => !now)}
                                className={cn(
                                    "flex size-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums transition-colors sm:size-6 sm:text-[0.6875rem]",
                                    voiceOnce
                                        ? "border-primary bg-primary text-primary-foreground"
                                        : "border-border-strong text-muted-foreground hover:text-foreground"
                                )}
                            >
                                1
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={voice.cancel}
                            aria-label={t("composer.throwThisRecordingAway")}
                            title={t("composer.throwItAway")}
                            className="shrink-0 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-danger"
                        >
                            <Trash2 className="size-4" />
                        </button>
                        <button
                            type="button"
                            onClick={voice.stop}
                            aria-label={t("composer.sendThisRecording")}
                            title={t("composer.sendIt")}
                            className="shrink-0 rounded p-1.5 text-primary transition-colors hover:bg-muted"
                        >
                            <SendHorizontal className="size-4" />
                        </button>
                    </div>
                </div>
            )}

            {dictation.active && (
                <div className="mb-2 flex items-center gap-2 rounded-md border border-danger-edge bg-field px-3 py-1.5">
                    <span
                        aria-hidden="true"
                        className="size-2 shrink-0 animate-pulse rounded-full bg-danger"
                    />
                    <span role="status" className="min-w-0 flex-1 truncate text-xs font-medium">
                        {dictation.transcribing
                            ? t("dictation.transcribing")
                            : t("dictation.listening")}
                        <span className="hidden font-normal text-muted-foreground sm:inline">
                            {t("dictation.escToStop")}
                        </span>
                    </span>
                    <button
                        type="button"
                        onClick={dictation.stop}
                        aria-label={t("dictation.stop")}
                        title={t("dictation.stop")}
                        className="shrink-0 rounded p-1.5 text-danger transition-colors hover:bg-muted"
                    >
                        <Square className="size-4 fill-current" />
                    </button>
                </div>
            )}
            {dictation.problem && (
                <p role="alert" className="mb-2 flex items-start gap-2 text-xs text-danger">
                    <span className="min-w-0 flex-1">
                        {t(problemKey(dictation.problem, privateSwitch))}
                    </span>
                    <button
                        type="button"
                        onClick={dictation.clearProblem}
                        aria-label={t("dictation.dismiss")}
                        title={t("dictation.dismiss")}
                        className="shrink-0 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <X className="size-3.5" />
                    </button>
                </p>
            )}

            {/* One box: the text and the controls that act on it are the same
                field, the way every chat client draws it. Buttons in a row
                underneath read as a form somebody has to fill in and submit. */}
            <div
                // The phone's @, #, / and : lists dock on this box.
                data-popup-dock=""
                className="rounded-md border border-border bg-field transition-colors focus-within:border-border-strong"
                // The text field taken again: the keyboard comes back in the
                // panel's place, never on top of it.
                onFocusCapture={(event) => {
                    if (
                        attaching &&
                        event.target instanceof HTMLElement &&
                        event.target.closest("[contenteditable=true]")
                    ) {
                        setAttaching(false);
                    }
                }}
            >
                <AiRewriting active={rewriting} className="px-3 pt-2">
                    <RichTextEditor
                        resetAt={generation}
                        framed
                        // Grows with what is written, up to a part of the screen, and
                        // scrolls after that: a long message on a phone must not push
                        // the conversation it answers out of sight.
                        className="max-h-[min(16rem,40dvh)] overflow-y-auto overflow-x-hidden overscroll-contain"
                        value={body}
                        reveal={reveal}
                        insert={handed}
                        focusAt={focusAt}
                        disabled={disabled || rewriting}
                        placeholder={placeholder}
                        // @ offers the people in this conversation. Not the ones
                        // this account shares a Tasks space with, which is what
                        // it used to offer and is a different question entirely.
                        mentionsIn={channelId}
                        polarMentions={appsOff ? false : polarMentions}
                        roomMentions={roomMentions}
                        slashCommands={commands}
                        mentionSource={mentionSource}
                        knownPeople={knownPeople}
                        focusWhere={focusWhere}
                        // A screenshot on the clipboard is a screenshot somebody
                        // is sending: it is staged like a picked file, with the
                        // same limits and the same preview, and nothing about it
                        // goes into the text.
                        //
                        // Only claimed when something was actually staged. A
                        // clipboard filled by copying out of a page carries the
                        // picture and the words together, so a refused file that
                        // said it took the paste threw the words away too.
                        onPasteFiles={(pasted) => {
                            if (disabled) return false;
                            return stage(pasted) > 0;
                        }}
                        onChange={write}
                        // From the keys and not from the document changing. A
                        // document changes for reasons that are not a person
                        // writing - a chip resolving its name, an extension
                        // settling as the editor mounts - and every one of those
                        // told the other side somebody was typing when they had
                        // only opened the conversation.
                        onTyping={() => {
                            if (!disabled) announce();
                        }}
                        onSubmit={(next) => void submit(next)}
                        emoji={editorEmoji}
                    />
                    {/* What is still being guessed at, grayed until it is final
                        and goes into the text at the caret. */}
                    {dictation.interim && (
                        <p
                            aria-live="polite"
                            className="break-words pb-1 text-sm italic text-muted-foreground"
                        >
                            {dictation.interim}
                        </p>
                    )}
                </AiRewriting>
                {canImprove ? (
                    <div className="px-3 pt-1 empty:hidden">
                        <FillInBar
                            text={body}
                            onReveal={(label) => setReveal({ token: Date.now(), label })}
                        />
                    </div>
                ) : null}

                <div className="flex items-center gap-0.5 px-2 pb-1.5">
                    {!editing && phone && (mayAttach || onPoll || onLocation) && (
                        <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                                if (attaching) {
                                    // Back to the keyboard, the way Discord's "+" turns into one.
                                    setAttaching(false);
                                    setFocusWhere("keep");
                                    setFocusAt((current) => current + 1);
                                    return;
                                }
                                // The keyboard goes down and the panel takes its place.
                                if (document.activeElement instanceof HTMLElement)
                                    document.activeElement.blur();
                                setAttaching(true);
                            }}
                            aria-expanded={attaching}
                            aria-label={t(attaching ? "attachSheet.close" : "attachSheet.title")}
                            title={t(attaching ? "attachSheet.close" : "attachSheet.title")}
                            className="me-1 grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors active:bg-muted active:text-foreground aria-expanded:text-foreground disabled:opacity-50 [-webkit-tap-highlight-color:transparent]"
                        >
                            {/* Turns into an x while the panel is open, the way Discord's does. */}
                            <Plus
                                aria-hidden
                                className={cn(
                                    "size-5 transition-transform duration-200 ease-out motion-reduce:transition-none",
                                    attaching && "rotate-45"
                                )}
                            />
                        </button>
                    )}
                    {!editing && (
                        <>
                            {/* Gone rather than disabled where the instance
                                allows no files at all: a permanently dead
                                button is a promise the room cannot keep. */}
                            {mayAttach && !phone && (
                                <button
                                    type="button"
                                    disabled={disabled || files.length >= rules.maxAttachments}
                                    onClick={() => setPicking(true)}
                                    aria-label={t("composer.attachAFile")}
                                    title={t("composer.attachAFile")}
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                                >
                                    <Paperclip className="size-4" />
                                </button>
                            )}
                            {/* Beside the microphone, because it is the same
                                offer one step further: some things are faster
                                said than typed, and some are faster shown than
                                said. Only where a file may be sent, since what
                                it makes is one, and only in a browser that can
                                share a screen - which is no phone. */}
                            {mayAttach && clippable && !inCall && !phone && (
                                <button
                                    type="button"
                                    disabled={disabled || files.length >= rules.maxAttachments}
                                    onClick={() => setClipping(true)}
                                    aria-label={t("composer.recordAVideoClip")}
                                    title={t("composer.recordAClip")}
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                                >
                                    <Video className="size-4" />
                                </button>
                            )}
                            {/* A question with answers under it, which is a
                                message of its own rather than something that
                                goes with what is in the box - so it opens a
                                dialog and sends from there. Not drawn at all
                                where a poll has nowhere to go. */}
                            {onPoll && !phone && (
                                <button
                                    type="button"
                                    disabled={disabled}
                                    onClick={() => {
                                        setPollError("");
                                        setPolling(true);
                                    }}
                                    aria-label={t("composer.createAPoll")}
                                    title={t("composer.createAPoll")}
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                                >
                                    <BarChart3 className="size-4" />
                                </button>
                            )}
                            {onLocation && !phone && (
                                <button
                                    type="button"
                                    disabled={disabled}
                                    onClick={onLocation}
                                    aria-label={t("location.title")}
                                    title={t("location.title")}
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                                >
                                    <MapPin className="size-4" />
                                </button>
                            )}
                            {canImprove ? (
                                <ImproveButton
                                    purpose="text"
                                    value={body}
                                    onChange={write}
                                    onBusyChange={setRewriting}
                                    disabled={disabled}
                                    className="text-muted-foreground"
                                />
                            ) : null}
                            <EmojiPicker
                                disabled={disabled}
                                custom={emoji?.custom ?? null}
                                // Emoji everywhere; pictures only where there is
                                // somewhere for one to go. A comment box takes no
                                // media, and a picker offering a GIF that lands
                                // nowhere is worse than one that does not offer.
                                media={!inCall && (onMedia !== undefined || onSaved !== undefined)}
                                // Back to the box, caret at the end. Picking an
                                // emoji is part of writing the message, and
                                // leaving the focus on the closed picker means
                                // the next thing typed goes nowhere.
                                onEmoji={(char) => {
                                    hand(char);
                                    setFocusAt((current) => current + 1);
                                }}
                                onMedia={(address) => void onMedia?.(address)}
                                onSaved={(savedId) => void onSaved?.(savedId)}
                            />
                        </>
                    )}

                    <span className="ms-auto flex items-center gap-2">
                        {typed > rules.maxMessageLength - COUNTER_WITHIN && (
                            <span
                                className={cn(
                                    "text-[0.6875rem] tabular-nums",
                                    tooLong ? "text-danger" : "text-muted-foreground"
                                )}
                            >
                                {typed}/{rules.maxMessageLength}
                            </span>
                        )}
                        {editing ? (
                            <>
                                <Button size="xs" variant="ghost" onClick={onCancelEdit}>
                                    {t("composer.cancel")}
                                </Button>
                                <Button
                                    size="xs"
                                    disabled={
                                        tooLong ||
                                        (blank && files.length === 0) ||
                                        !isDirty(editing.body, body)
                                    }
                                    onClick={() => void submit(body)}
                                >
                                    {t("composer.save")}
                                </Button>
                            </>
                        ) : (
                            <>
                                {/* Dictation, beside Send rather than in place of
                                    anything: it types into the box, it sends
                                    nothing. */}
                                {engine && (!keyboardDictates || dictation.active) && (
                                    <MicSlot
                                        disabled={disabled}
                                        engine={engine}
                                        dictating={dictation.active}
                                        level={dictation.level}
                                        handheld={handheld}
                                        shortcut={dictationKey}
                                        menuOpen={micMenu}
                                        onMenuOpenChange={setMicMenu}
                                        onDictate={toggleDictation}
                                        privateChoice={
                                            privateSwitch
                                                ? {
                                                      on: preferPrivate,
                                                      onChange: (on) => {
                                                          dictation.stop();
                                                          setPreferPrivate(on);
                                                          setPrivateDictation(on);
                                                      }
                                                  }
                                                : null
                                        }
                                    />
                                )}
                                {/* The microphone stands where Send does while
                                    there is nothing to send, and Send comes back
                                    with the first character or file - one button
                                    that is always the next thing to do, rather
                                    than two side by side with one of them dead.
                                    Only where a file may be sent at all, since a
                                    recording is one, and only in a browser that
                                    can record. Sending later and putting it aside
                                    are behind Send's chevron - see `SendButton` -
                                    so neither is offered with nothing to send. */}
                                {voiceFirst ? (
                                    <VoiceMicButton
                                        disabled={disabled}
                                        recording={voice.recording}
                                        onStart={() => {
                                            dictation.stop();
                                            voice.start();
                                        }}
                                        onStop={voice.stop}
                                        onCancel={voice.cancel}
                                    />
                                ) : (
                                    <SendButton
                                        disabled={
                                            disabled || tooLong || (blank && files.length === 0)
                                        }
                                        onSend={() => void submit(body)}
                                        onSendOnce={
                                            canViewOnce &&
                                            !editing &&
                                            files.length === 0 &&
                                            kept.length === 0
                                                ? () => void submit(body, undefined, true)
                                                : undefined
                                        }
                                        onSchedule={
                                            onSchedule
                                                ? () => {
                                                      setScheduleError("");
                                                      setScheduling(true);
                                                  }
                                                : undefined
                                        }
                                        onSaveDraft={draftKey ? putAside : undefined}
                                        draftRefusal={
                                            files.length > 0
                                                ? "Drafts keep text only. Send or remove the files first."
                                                : blank
                                                  ? "Write something first."
                                                  : undefined
                                        }
                                    />
                                )}
                            </>
                        )}
                    </span>
                </div>
            </div>

            {/* In the flow under the box, where the keyboard was. */}
            {phone && (mayAttach || onPoll || onLocation) && (
                <AttachSheet
                    open={attaching}
                    onOpenChange={setAttaching}
                    onMedia={mayAttach ? pickMedia : undefined}
                    onAttach={mayAttach ? (picked) => void stage(picked) : undefined}
                    onDetach={(file) => unstage(files.indexOf(file))}
                    attached={files}
                    onFiles={mayAttach ? () => setPicking(true) : undefined}
                    maxBytes={maxBytes}
                    onPoll={
                        onPoll
                            ? () => {
                                  setPollError("");
                                  setPolling(true);
                              }
                            : undefined
                    }
                    onLocation={onLocation}
                />
            )}

            {/* Mounted only while it is open, so the dialog reads the clock at
                the moment it is asked rather than at the moment the composer was
                drawn - "tomorrow at nine" is otherwise yesterday's tomorrow on a
                tab left open overnight. */}
            {/* Mounted only while it is open: it holds a screen share, a camera
                and a recorder, and none of that may outlive the dialog. */}
            {clipping && (
                <ClipDialog
                    open
                    maxBytes={maxBytes}
                    maxMib={rules.maxAttachmentMib}
                    onOpenChange={setClipping}
                    // Staged like any other file, so a clip can go with a line of
                    // text, with other files, or at nine tomorrow morning -
                    // none of which is a special case.
                    // Its view-once timer, when one was chosen there, is the
                    // staged file's like any other's.
                    canViewOnce={canViewOnce}
                    onReady={(clip, seconds) => {
                        const at = files.length;
                        if (stage([clip]) > 0 && seconds !== undefined) {
                            setOnce((current) => new Map(current).set(at, seconds));
                        }
                    }}
                />
            )}

            {inEditor.length > 0 && (
                <MediaEditor
                    files={inEditor}
                    canViewOnce={canViewOnce}
                    refused={refused}
                    captured={(file) => pickedFrom.current.get(file) ?? null}
                    onAdd={pickMedia}
                    onRemove={(file) =>
                        setInEditor((current) => current.filter((one) => one !== file))
                    }
                    onClose={() => setInEditor([])}
                    onSend={sendEdited}
                />
            )}

            {picking && (
                <FilePickerDialog
                    title={t("composer.attachToThisMessage")}
                    onClose={() => setPicking(false)}
                    onPick={(picked) => void takePicked(picked)}
                />
            )}

            {replacing !== null && (
                <FilePickerDialog
                    title={t("composer.replaceNamed", { name: files[replacing]?.name ?? "" })}
                    multiple={false}
                    onClose={() => setReplacing(null)}
                    onPick={(picked) => {
                        const index = replacing;
                        setReplacing(null);
                        void takeReplacement(index, picked);
                    }}
                />
            )}

            {polling && onPoll && (
                <PollDialog
                    open
                    // A call is the clock its own questions run on, so the
                    // dialog does not offer a second one.
                    timed={!inCall}
                    anonymity={!inCall}
                    busy={pollBusy}
                    error={pollError || undefined}
                    onOpenChange={(next) => !next && setPolling(false)}
                    onConfirm={(draft) => void askPoll(draft)}
                />
            )}

            {scheduling && onSchedule && (
                <ScheduleDialog
                    open
                    busy={scheduleBusy}
                    error={scheduleError || undefined}
                    onOpenChange={(next) => !next && setScheduling(false)}
                    onConfirm={(sendAt) => void schedule(sendAt)}
                />
            )}
        </div>
    );
}

/**
 * One file waiting to be sent.
 *
 * A picture is shown as the picture. "screenshot-2026-08-17-at-13-42-08.png" is
 * not a description of anything, and pasting three screenshots in a row is three
 * lines of that - which is how somebody sends the wrong one. A video is shown as
 * the video, and for a stronger version of the same reason: it was very likely
 * just recorded, and the one question anybody has about it is whether it caught
 * the right thing. Everything else is a chip with its name and size, because
 * that is all there is to say about a spreadsheet.
 *
 * The preview is a blob address made here and given back when the file goes.
 * Leaking one holds the whole file in memory for as long as the tab is open.
 */
function StagedFile({
    file,
    covered,
    viewOnce,
    onViewOnce,
    onCover,
    onRemove,
    onReplace
}: {
    file: File;
    /** Whether this one has been marked to arrive covered. */
    covered: boolean;
    /** Null when it cannot be sent to be seen once; otherwise its timer, with
     *  `undefined` for not chosen and null for until closed. */
    viewOnce: { readonly seconds: number | null | undefined } | null;
    onViewOnce: (seconds: number | null | undefined) => void;
    onCover: () => void;
    onRemove: () => void;
    /** Choose another file to put in this one's place. */
    onReplace: () => void;
}) {
    const t = useTranslations("chat");
    const [preview, setPreview] = useState<string | null>(null);
    /** Whether a document, a sheet, a script or a recording is open in the
     *  viewer - the same one it opens in once sent, read from this computer. */
    const [reading, setReading] = useState(false);
    /**
     * Whether this one is open in the viewer.
     *
     * A thumbnail of a screenshot is enough to tell two screenshots apart and not
     * enough to tell whether the right window is in shot, which is the actual
     * question somebody has about a picture they are one press away from sending
     * to other people. The conversation already opens a picture properly, and it
     * is the same picture before and after sending, so it opens the same way.
     */
    const [open, setOpen] = useState(false);
    const thumbnail = useRef<HTMLButtonElement | null>(null);
    // From the name when the browser gave no type, which a phone gallery does.
    const type = typeOfFile(file.type, file.name).split(";")[0]?.trim().toLowerCase() ?? "";
    const watchable = isWatchableVideo(type);

    useEffect(() => {
        // Only what the browser will actually draw. An SVG is an image and is
        // deliberately not on this list - the same rule the conversation itself
        // applies to a picture somebody uploaded.
        if (!tile.isInlinePicture(type) && !watchable) return;
        const address = URL.createObjectURL(file);
        setPreview(address);
        return () => {
            URL.revokeObjectURL(address);
            setPreview(null);
        };
    }, [file, type, watchable]);

    const remove = (
        <tile.AttachmentAction
            aria-label={t("composer.removeNamed", { name: file.name })}
            title={t("composer.remove")}
            onClick={onRemove}
        >
            <X className="size-3" />
        </tile.AttachmentAction>
    );

    /** Swapping a file for the right one, without losing its place or its marks. */
    const replace = (
        <tile.AttachmentAction
            aria-label={t("composer.replaceNamed", { name: file.name })}
            title={t("composer.replace")}
            onClick={onReplace}
        >
            <RefreshCw className="size-3" />
        </tile.AttachmentAction>
    );

    /**
     * Send it covered.
     *
     * Per file rather than per message, because a message is usually one picture
     * worth hiding and a sentence that is not - and the sentence is what tells
     * anybody whether they want to look.
     */
    const cover = (
        <tile.AttachmentAction
            aria-pressed={covered}
            aria-label={t(covered ? "composer.sendUncovered" : "composer.sendSpoiler", {
                name: file.name
            })}
            title={covered ? t("composer.sentAsASpoiler") : t("composer.sendAsASpoiler")}
            onClick={onCover}
            className={covered ? "text-primary" : undefined}
        >
            {covered ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
        </tile.AttachmentAction>
    );

    // The timer each file goes with - see `ViewOnceMenu`.
    const chosen = viewOnce?.seconds;
    const onceOn = chosen !== undefined;
    const timerLabel = useViewOnceTimerLabel();
    const viewOnceControl = viewOnce && (
        <ViewOnceMenu seconds={chosen} audio={type.startsWith("audio/")} onChange={onViewOnce}>
            <button
                type="button"
                aria-pressed={onceOn}
                aria-label={t("viewOnce.chooseNamed", { name: file.name })}
                title={
                    onceOn ? `${t("viewOnce.label")} - ${timerLabel(chosen)}` : t("viewOnce.label")
                }
                className={cn(
                    "flex items-center gap-0.5 rounded p-0.5 transition-colors",
                    onceOn ? "text-primary" : "text-muted-foreground hover:text-foreground"
                )}
            >
                <Timer className="size-3" />
                {onceOn && (
                    <span className="text-[0.625rem] leading-none">
                        {chosen === null ? "∞" : chosen}
                    </span>
                )}
            </button>
        </ViewOnceMenu>
    );

    if (!preview) {
        const readable = pendingViewableAs(file.name, type) !== null;
        const label = (
            <>
                <Paperclip className="size-3 shrink-0 text-muted-foreground" />
                <span className="min-w-0 max-w-[12rem] truncate" title={file.name}>
                    {file.name}
                </span>
                <span className="shrink-0 text-muted-foreground">{readableSize(file.size)}</span>
            </>
        );
        return (
            <li className="flex min-w-0 max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
                {readable ? (
                    <button
                        type="button"
                        onClick={() => setReading(true)}
                        aria-label={t("composer.openNamed", { name: file.name })}
                        className="flex min-w-0 items-center gap-1 rounded hover:text-foreground hover:underline"
                    >
                        {label}
                    </button>
                ) : (
                    label
                )}
                {viewOnceControl}
                {!onceOn && cover}
                {replace}
                {remove}
                {reading && (
                    // The viewer's own words, asked for only once somebody opens
                    // a file: most screens with a composer never draw it.
                    <ClientMessages namespaces={["driveViewer"]} fallback={null}>
                        <LocalFileViewer
                            file={file}
                            locationLabel={t("composer.notSentYet")}
                            onClose={() => setReading(false)}
                        />
                    </ClientMessages>
                )}
            </li>
        );
    }

    return (
        <li className="relative">
            {watchable ? (
                // The same player the conversation will draw around it once it is
                // sent, drawn eagerly here: these bytes are already in this
                // browser, so there is no request to save by waiting, and
                // somebody who has just recorded something wants to watch it
                // back before anybody else does.
                <VideoPreview
                    eager
                    src={preview}
                    name={file.name}
                    size={file.size}
                    className="w-64"
                />
            ) : (
                // Shown as it will arrive. A cover that is only a checkbox is one
                // people press and then wonder about. The blur is clipped by the
                // frame around it, the same way the conversation clips it: left
                // unclipped it throws the picture's color past its own edges as
                // a halo, which reads as a broken thumbnail rather than a covered
                // one.
                <tile.AttachmentThumbnail
                    ref={thumbnail}
                    src={preview}
                    name={file.name}
                    label={t("composer.openNamed", { name: file.name })}
                    onOpen={() => setOpen(true)}
                    imageTitle={`${file.name} - ${readableSize(file.size)}`}
                    imageClassName={covered ? "scale-110 blur-md" : undefined}
                />
            )}
            <tile.AttachmentCorner>
                {viewOnceControl}
                {!onceOn && cover}
                {replace}
                {remove}
            </tile.AttachmentCorner>
            {/* Nothing to forward and nothing to report: it is not on a message
                yet, and the one person who could report it is the one looking at
                it. */}
            <ImageViewer
                image={open && !watchable ? { url: preview, name: file.name } : null}
                onClose={() => setOpen(false)}
                origin={() => thumbnail.current}
            />
        </li>
    );
}

/** A size somebody can read at a glance. Not the display-format helper: that one
 *  writes dates and money, and a file size is neither. */
/**
 * One staged file that is staying where it is.
 *
 * No preview and no player, because there are no bytes here to draw one from -
 * which is the point of it. What it says instead is where the file lives, so
 * nobody wonders why this row looks different from the one beside it: a message
 * carrying one of these carries a way to reach somebody's file rather than a copy
 * of it, and the conversation says the same thing again once it is sent.
 */
function StagedFromDrive({
    kept,
    covered,
    onCover,
    onRemove
}: {
    kept: KeptPick;
    covered: boolean;
    onCover: () => void;
    onRemove: () => void;
}) {
    const t = useTranslations("chat");
    return (
        <li className="flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
            <ProductMark app="drive" size={12} />
            <span
                className="max-w-[12rem] truncate"
                title={t("composer.inYourDrive", { name: kept.name })}
            >
                {kept.name}
            </span>
            <span className="text-muted-foreground">{readableSize(kept.size)}</span>
            <tile.AttachmentAction
                aria-pressed={covered}
                aria-label={t(covered ? "composer.sendUncovered" : "composer.sendSpoiler", {
                    name: kept.name
                })}
                title={covered ? t("composer.sentAsASpoiler") : t("composer.sendAsASpoiler")}
                onClick={onCover}
                className={covered ? "text-primary" : undefined}
            >
                {covered ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
            </tile.AttachmentAction>
            <tile.AttachmentAction
                aria-label={t("composer.removeNamed", { name: kept.name })}
                title={t("composer.remove")}
                onClick={onRemove}
            >
                <X className="size-3" />
            </tile.AttachmentAction>
        </li>
    );
}

function readableSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

let outgoingCount = 0;

/** A key for one message on its way, unique within this tab. */
/** How long a message with pictures waits to be measured before it is drawn. */
const MEASURE_PATIENCE_MS = 400;

function newOutgoingId(): string {
    outgoingCount += 1;
    return `outgoing-${Date.now().toString(36)}-${outgoingCount}`;
}
