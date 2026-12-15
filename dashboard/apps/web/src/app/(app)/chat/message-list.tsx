"use client";

/**
 * The messages themselves.
 *
 * Grouped the way every chat client groups them: three messages from the same
 * person a minute apart are one block with one name and one face, not three
 * headers. That is not decoration - the repeated header is what makes a busy
 * channel unreadable, because the eye has to skip past the same name to reach
 * each new line.
 *
 * A day separator sits between days. Timestamps are the clock time ("14:05",
 * "Yesterday at 14:05", a date before that), which is how somebody reading back
 * places a line; the full date and time is on the hover. See `message-time`.
 *
 * Deleted messages leave a line saying so rather than vanishing. A conversation
 * where replies suddenly answer nothing is worse than one that admits something
 * was taken back.
 */

import { autoOpens, useOpenedSealed } from "./opened-sealed";
import {
    onSealedKeyHere,
    onSealedStuck,
    openedContent,
    sealedChatActive,
    sealedKeyMissingHere,
    sealedStuckHere
} from "@/lib/chat/e2ee/sealed-chat";
import { sealedCryptoAvailable } from "@/lib/chat/e2ee/secure-origin";
import { sealedRowShell } from "./sealed-receipts";
import { prefetchMedia } from "./media-download";
import { rewritable } from "./rewritable";
import { fittedSize, placeholderUrl } from "@/lib/chat/media-shape";
import { VanishMark } from "./vanish-controls";
import { GroupInviteCards, InviteCards } from "./invite-card";
import Link from "next/link";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as actions from "./actions";
import { fetchVoicePresence } from "./chat-polls";
import { useDepartures, withoutDeparted } from "./call-departures";
import { VoiceNote } from "./voice-note";
import { useChat } from "./chat-context";
import { useHeldCall } from "./call-hold";
import { Avatar } from "@/components/avatar";
import { WebhookFace } from "./webhook-face";
import { AppAgentFace, AuthorTag } from "./author-face";
import { PersonName } from "@/components/person-name";
import { PolarBotCard, PolarFace, POLAR_NAME } from "@/components/polar/polar-bot";
import { Spoiler } from "./spoiler";
import { ViewOnceCard } from "./view-once-card";
import { MessageMenu } from "./message-menu";
import { useTouchScreen } from "@/components/use-phone";
import { deleteKeyWithShift, type DeleteMessage } from "./delete-message";
import { copyText } from "./links";
import { plainText } from "@/components/rich-text/excerpt";
import { PollCard } from "./poll-card";
import { LocationCard } from "./location-card";
import { EphemeralNote, MessageComponents } from "./message-components-view";
import { hasCard, referenced } from "./message-references";
import { ReportDialog } from "./report-dialog";
import { useModerationVerdict } from "@/lib/chat/space-moderation-client";
import { foldsOnReceive } from "@/lib/chat/space-moderation-rules";
import { NicknameDialog } from "./nickname-dialog";
import { useAppUrl } from "@/components/app-url";
import { useOpenDirect } from "./use-open-direct";
import { MemberMenu, type MemberMenuPeople, type MenuPerson } from "./member-menu";
import type { MemberRoom } from "./member-actions";
import { previewUrl, wantsPreview } from "@/lib/chat/picture-preview";
import {
    createContext,
    memo,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
    type ReactNode
} from "react";
import { recentEmoji, rememberEmoji } from "./recents";
import * as core from "@polaris/core";
import { EmojiPicker } from "./emoji-picker";
import type { SpaceEmojiScope } from "./space-emoji";
import { EmojiFace } from "@/components/rich-text/custom-emoji";
import { embedFor } from "@/lib/chat/embeds";
import { isWatchableVideo } from "@/lib/mime";
import * as droppedItems from "@/lib/polar/dropped-items";
import { LinkCard, type OpenedLinkImage } from "./link-card";
import { EditHistoryDialog } from "./edit-history-dialog";
import { RelativeTime } from "@/components/relative-time";
import { MessageTime } from "@/components/message-time";
import { ActivityCard } from "./activity-card";
import { activityIdIn } from "@/lib/chat/activity-card";
import { GameInviteCard, GameServerAccessCard, GameServerCard } from "./game-server-card";
import { gameInviteIn, gameServerIdIn } from "@/lib/chat/game-server-card";
import { MessageInfoDialog } from "./message-info-dialog";
import type { VoicePresence } from "@/lib/chat/meetings";
import type { ChatMessageView, ChatQuoteView } from "@/lib/chat/messages";
import type { ChatReferenceView } from "@/lib/chat/references";
import { RichText } from "@/components/rich-text/rich-text";
import type { ChatTranslationPrefs } from "@polaris/core";
import { translatesIncoming } from "@/lib/text-translation/logic";
import { useTextTranslator } from "@/components/text-translation/provider";
import { TranslateButton, TranslatableText, TranslationNote } from "./translated-body";
import { VideoPreview } from "@/components/video-preview";
import { isPlayable, isVoiceMessage } from "./voice-recorder";
import { AttachmentViewer, previewableAs, type ViewedFile } from "./attachment-viewer";
import { attachmentFileUrl, attachmentImageUrl, messageGallery } from "./message-gallery";
import { useChatPreferences } from "./chat-preferences";
import { captionGoesBelow } from "@/lib/chat/preference-schema";
import { usePersonPress } from "@/components/person-press";
import { NoticeText } from "./notice-line";
import { useSwipeReply } from "./swipe-reply";
import { stopOutgoing, type Outgoing } from "./outgoing";
import { isGoing, OutgoingFailure, OutgoingFileState } from "./outgoing-bubbles";
import { isOutgoingRow, outgoingFileIndex, outgoingRowId } from "./outgoing-message";
import { draftKeyOf, isDraftRow } from "./polar-draft";
import { heldLocalUrl, landedAs, localUrl, releaseLocal, type Landed } from "./local-media";

/**
 * A file on a message that is not a picture, a recording or a clip.
 *
 * Two things can be done with one and they are not the same thing: read it, and
 * keep it. Reading is the common one by a distance - an invoice, a form, a
 * report, a spreadsheet somebody wants an answer about - and until now it was
 * the one that took four steps and left a copy in a downloads folder.
 *
 * So the chip opens it. Downloading is still one click, as its own control with
 * its own label, because a chip whose only action is "save" and a chip whose
 * only action is "open" cannot both be one click on the same rectangle.
 *
 * A file with no view worth offering - an archive, an installer - stays exactly
 * what it was: a link that saves it.
 */
function SentFile({
    file,
    at,
    onOpen,
    pending = false,
    shielded = false,
    fetchable = false
}: {
    file: ChatMessageView["attachments"][number];
    at: string;
    onOpen: (file: ViewedFile) => void;
    /** Still on its way: the same chip, with nothing to open or save yet. */
    pending?: boolean;
    /** A sealed file that did not open by itself (too big, or held by the media settings): a tap opens it here. */
    fetchable?: boolean;
    /** Advanced chat privacy is on: it may be opened, never saved. The route
     *  refuses the download too; this only stops offering it. */
    shielded?: boolean;
}) {
    const t = useTranslations("chat");
    // A sealed file is read and saved from what this page opened (the route holds only the sealed blob).
    const readable =
        file.sealed && !file.openedUrl ? null : previewableAs(file.name, file.contentType);
    const chip =
        "inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-start text-xs transition-colors hover:bg-card-hover";

    // Sealed and not opened by itself: pressing it fetches and opens it on this page, and the row draws it.
    if (pending && fetchable && !sealedFiles.fileFailed(file.id)) {
        return (
            <button
                type="button"
                className={chip}
                title={t("sealedHere.openFile", { name: file.name })}
                onClick={() => void sealedFiles.openNotedFile(file.id)}
            >
                <Download className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="max-w-[16rem] truncate">{file.name}</span>
                <span className="shrink-0 text-muted-foreground">{readableSize(file.size)}</span>
            </button>
        );
    }

    // Nothing to open and saving is refused: a label rather than a link.
    if (pending || (shielded && !readable)) {
        return (
            <span className={cn(chip, "hover:bg-card")}>
                {file.borrowed ? (
                    <HardDrive className="size-3.5 shrink-0 text-muted-foreground" />
                ) : readable ? (
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                    <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="max-w-[16rem] truncate" title={file.name}>
                    {file.name}
                </span>
                <span className="shrink-0 text-muted-foreground">{readableSize(file.size)}</span>
                {file.borrowed && <DriveMark />}
            </span>
        );
    }

    if (!readable) {
        return (
            <a href={attachmentFileUrl(file, "download")} download={file.name} className={chip}>
                {file.borrowed ? (
                    <HardDrive className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                    <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="max-w-[16rem] truncate" title={file.name}>
                    {file.name}
                </span>
                <span className="shrink-0 text-muted-foreground">{readableSize(file.size)}</span>
                {file.borrowed && <DriveMark />}
            </a>
        );
    }

    return (
        <span className="inline-flex items-center gap-1">
            <button
                type="button"
                className={chip}
                title={t("messageList.openNamed", { name: file.name })}
                onClick={() =>
                    onOpen({
                        id: file.id,
                        name: file.name,
                        size: file.size,
                        sentAt: at,
                        ...(file.openedUrl ? { openedUrl: file.openedUrl } : {})
                    })
                }
            >
                {file.borrowed ? (
                    <HardDrive className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="max-w-[16rem] truncate">{file.name}</span>
                <span className="shrink-0 text-muted-foreground">{readableSize(file.size)}</span>
                {file.borrowed && <DriveMark />}
            </button>
            {!shielded && (
                <a
                    href={attachmentFileUrl(file, "download")}
                    download={file.name}
                    aria-label={t("messageList.downloadNamed", { name: file.name })}
                    title={t("messageList.download")}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
                >
                    <Download className="size-3.5 shrink-0" />
                </a>
            )}
        </span>
    );
}

import { useDisplayFormat } from "@/components/display-format";
import { ImageViewer, thumbnailOf, type ViewedImage } from "@/components/image-viewer";
import { ImageFailedMark } from "@/components/reserved-image";
import { linkProviderName } from "@/components/rich-text/link-providers";
import {
    ProductMark,
    cn,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    keepFocusOnClose,
    useToast,
    matchShortcut
} from "@polaris/ui";
import {
    Check,
    CheckCheck,
    CornerUpLeft,
    Download,
    FileText,
    HardDrive,
    MessageSquare,
    MoreHorizontal,
    Paperclip,
    Pencil,
    Pin,
    ShieldAlert,
    SmilePlus,
    Star,
    Trash2,
    Volume2
} from "lucide-react";
import { Clock as WaitingClock, Forward as ForwardedMark, LockKeyhole } from "lucide-react";
import * as polls from "./chat-reads";
import { unlockProofFor } from "./lock-session";
import * as sealedFiles from "@/lib/chat/e2ee/sealed-files";

/**
 * Whether every picture, video and link card in this conversation starts
 * covered - a channel whose settings say its content is spoilers. A context
 * rather than a prop down every message, because only the attachment and the
 * card read it.
 */
const CoverMedia = createContext(false);

/** How close together two messages have to be to share a header. Long enough
 *  that a paused sentence stays one block, short enough that coming back an hour
 *  later starts a new one. */
const GROUP_WINDOW_MS = 5 * 60 * 1000;

/**
 * The emoji the hover offers without opening anything.
 *
 * Three, and the three this person last reached for. Nine emoji out of two
 * thousand are most of what anybody sends and they are not the same nine for any
 * two people - so a fixed row is a row that is right for whoever chose it, and a
 * row of six of them is most of the width of the bar spent on guesses.
 *
 * The defaults below fill in behind: a browser that has never reacted still
 * offers something, and it stops offering it as soon as there is a habit to show
 * instead.
 */
const DEFAULT_QUICK_EMOJI = ["👍", "❤️", "😄", "🎉"] as const;

/** How many the bar shows. Discord shows three and so does everything else that
 *  put them on the hover rather than behind a picker. */
const QUICK_COUNT = 3;

/** How many the right-click menu shows, which has the width for one more. */
const MENU_QUICK_COUNT = 4;

/**
 * The last few, padded from the defaults so there are always three.
 *
 * A space's own emoji is one of them only inside that space while it still
 * exists: anywhere else it cannot be reacted with, and the server would refuse
 * the press.
 */
function quickEmoji(
    recent: readonly string[],
    scope: SpaceEmojiScope | null,
    count: number = QUICK_COUNT
): string[] {
    const usable = recent.filter((emoji) => {
        const ref = core.parseCustomEmojiToken(emoji);
        return ref === null || (scope?.set.entries.has(ref.id) ?? false);
    });
    const chosen = [...usable.slice(0, count)];
    for (const fallback of DEFAULT_QUICK_EMOJI) {
        if (chosen.length >= count) break;
        if (!chosen.includes(fallback)) chosen.push(fallback);
    }
    return chosen;
}

/**
 * A handler that keeps one identity for as long as it is given at all.
 *
 * The screen that owns the list makes most of its callbacks anew on every
 * render, and it renders on every typing frame and presence change. Handed
 * straight down, each of those made every message a changed row, and two hundred
 * messages drawn again each second is what froze the conversation on a slow
 * phone. Read through a ref, the latest handler is always the one called, and a
 * row only redraws when what it shows changed. Absent stays absent: a missing
 * handler is what leaves its control undrawn.
 */
function useSteady<Args extends unknown[], Result>(
    handler: ((...args: Args) => Result) | undefined
): ((...args: Args) => Result) | undefined {
    const latest = useRef(handler);
    latest.current = handler;
    const steady = useCallback((...args: Args) => latest.current!(...args), []);
    return handler ? steady : undefined;
}

/** The same value as last time when it says the same thing, so a fresh copy of
 *  an unchanged setting does not count as a change to every row. */
function useSame<Value>(value: Value): Value {
    const kept = useRef(value);
    if (kept.current !== value && JSON.stringify(kept.current) !== JSON.stringify(value)) {
        kept.current = value;
    }
    return kept.current;
}

/**
 * The conversations as a line of this list reads them - what a name's menu and
 * the cards under a message need, and nothing that moves when a message lands.
 *
 * Kept by identity while those fields hold, so the memoized lines see the same
 * object across every change to the rail that is not about them: a new message
 * anywhere, a read, a count. Each line used to read the whole chat state for
 * itself, and every one of those redrew every name of the open conversation
 * (BUG-0235). Pure.
 */
export function stableRooms(
    channels: readonly MemberRoom[],
    previous: ReadonlyMap<string, MemberRoom>
): ReadonlyMap<string, MemberRoom> {
    const next = new Map<string, MemberRoom>();
    for (const channel of channels) {
        const held = previous.get(channel.id);
        const same =
            held !== undefined &&
            held.kind === channel.kind &&
            held.spaceId === channel.spaceId &&
            held.ownerId === channel.ownerId &&
            held.mayModerate === channel.mayModerate;
        next.set(
            channel.id,
            same
                ? held
                : {
                      id: channel.id,
                      kind: channel.kind,
                      spaceId: channel.spaceId,
                      ownerId: channel.ownerId,
                      mayModerate: channel.mayModerate
                  }
        );
    }
    return next;
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length && left.every((entry, index) => entry === right[index]);
}

export interface MessageListProps {
    messages: readonly ChatMessageView[];
    /** Cover every picture, video and link card until it is pressed - the
     *  channel's content setting, not the sender's. */
    coverMedia?: boolean;
    viewerId: string;
    /** False in an archived conversation: everything is still readable, nothing
     *  is actionable. */
    canPost: boolean;
    /** True for somebody who moderates the channel, who may delete anybody's. */
    canModerate: boolean;
    /** Absent inside a thread, where a reply has nowhere further to go. */
    onOpenThread?: (message: ChatMessageView) => void;
    /** Whether a thread may be opened under this message (`mayStartThread`).
     *  Absent is everywhere. */
    threadAllowed?: (message: ChatMessageView) => boolean;
    onReact: (messageId: string, emoji: string) => void;
    onStar: (message: ChatMessageView) => void;
    /** The messages pinned for everybody here, to mark them and to offer Unpin
     *  rather than Pin. Absent inside a thread, where nothing is pinned. */
    pinnedIds?: ReadonlySet<string>;
    /** Pin or unpin for everybody. Absent where this reader may not, and then
     *  the item is not drawn. */
    onPin?: (message: ChatMessageView, pinned: boolean) => void;
    /** Pick the conversation up again from a message. Absent inside a thread,
     *  whose unread is counted separately from the channel's. */
    onMarkUnread?: (message: ChatMessageView) => void;
    /**
     * Absent inside a thread, which is already the reply.
     *
     * Optional for the same reason `onOpenThread` is: a control that is drawn and
     * does nothing is worse than one that is not there. These three used to be
     * passed as empty functions by the thread panel, so it carried a Reply
     * button, a Forward item and an Edit item that all quietly did nothing.
     */
    onReply?: (message: ChatMessageView) => void;
    /** Answer the author where the room cannot read it. Absent inside a thread
     *  and inside a direct message, for the reasons `MessageActions` gives. */
    onReplyPrivately?: (message: ChatMessageView) => void;
    onForward?: (message: ChatMessageView) => void;
    onEdit?: (message: ChatMessageView) => void;
    onDelete: DeleteMessage;
    /** Put somebody into what is being written, for the mention a name offers.
     *  Absent where there is no composer under the list, and then that one item
     *  is not drawn rather than drawn doing nothing. */
    onMention?: (text: string) => void;
    /** A message to point at, after arriving from a search result. It fades on
     *  its own: a highlight that stays is a highlight somebody has to dismiss. */
    highlightId?: string | null;
    /**
     * Walk to a message in this same conversation, rather than navigating to it.
     *
     * A link to a message is an address, and following an address is a page
     * load: the conversation it names is the one already open, so the route
     * change fetches and redraws every line of it to end up where scrolling gets
     * in one frame - and the reader watches the room they were reading blink
     * away and come back. Given by the screen that owns the list and can scroll
     * it; absent inside a thread, where the link still navigates.
     */
    onJumpTo?: (messageId: string) => void;
    /** The space's own emoji, to draw in the text and offer for reactions.
     *  Null outside a space, where every token reads as its name. */
    emoji?: SpaceEmojiScope | null;
    /** This reader's live translation here: with `incoming` on, what the
     *  others write is shown in the reader's language as it comes into view.
     *  Absent is off. */
    liveTranslation?: ChatTranslationPrefs;
    /** The messages with files on their way from this box, whose rows are in
     *  `messages` already - see `outgoingMessage`. */
    outgoing?: readonly Outgoing[];
}

export function MessageList({
    messages: listed,
    viewerId,
    canPost,
    canModerate,
    highlightId,
    threadAllowed,
    pinnedIds,
    onDelete,
    emoji = null,
    coverMedia = false,
    outgoing,
    ...given
}: MessageListProps) {
    // Sealed rows drawn with what this device opened them to (none while sealed chat is off).
    // Only what this device's media settings take opens by itself; the rest waits for a tap on its chip.
    const messages = useOpenedSealed(listed, autoOpens);
    // A sealed file's kind is known once its message opened here: the sealed blob
    // is then kept ahead by the reader's media setting, as a plain file is.
    useEffect(() => prefetchMedia(messages.filter((message) => message.sealed)), [messages]);
    // Every handler a row receives, held to one identity - see `useSteady`.
    const onOpenThread = useSteady(given.onOpenThread);
    const onReact = useSteady(given.onReact)!;
    const onStar = useSteady(given.onStar)!;
    const onPin = useSteady(given.onPin);
    const onMarkUnread = useSteady(given.onMarkUnread);
    const onJumpTo = useSteady(given.onJumpTo);
    const onReply = useSteady(given.onReply);
    const onReplyPrivately = useSteady(given.onReplyPrivately);
    const onForward = useSteady(given.onForward);
    const onEdit = useSteady(given.onEdit);
    const onMention = useSteady(given.onMention);
    const liveTranslation = useSame(given.liveTranslation);
    // A message still on its way is nothing a key can reply to, edit or delete.
    const keyed = useMemo(
        () => messages.filter((message) => !isOutgoingRow(message.id) && !isDraftRow(message.id)),
        [messages]
    );
    useMessageKeys({ messages: keyed, viewerId, canPost, canModerate, onReply, onEdit, onDelete });
    const sendingById = useMemo(
        () => new Map((outgoing ?? []).map((one) => [outgoingRowId(one.id), one])),
        [outgoing]
    );
    const { refresh, channels, spaces, blocked, friends } = useChat();
    /** What a name's menu reads, handed to each line rather than read by it -
     *  see `stableRooms`. */
    const people = useMemo<MemberMenuPeople>(
        () => ({ spaces, blocked, friends, refresh }),
        [spaces, blocked, friends, refresh]
    );
    const roomCache = useRef<ReadonlyMap<string, MemberRoom>>(new Map());
    const rooms = useMemo(() => {
        roomCache.current = stableRooms(channels, roomCache.current);
        return roomCache.current;
    }, [channels]);
    /** The direct messages among the conversations, read here once rather than
     *  by every row: a row reading the whole rail redrew whenever any
     *  conversation anywhere had something new. */
    const directIds = useMemo(
        () => new Set(channels.filter((entry) => entry.kind === "dm").map((entry) => entry.id)),
        [channels]
    );
    /** Delete, or stop a message still on its way, or nothing for Polar's answer
     *  while it is written - one handler for every row, so a row in flight does
     *  not hand its neighbors a new one on each render. */
    const remove = useSteady<Parameters<DeleteMessage>, void>((message, immediately) => {
        const going = sendingById.get(message.id);
        if (going) stopOutgoing(going.id);
        else if (!isDraftRow(message.id)) onDelete(message, immediately);
    })!;

    // The picture being looked at, held here rather than in each message: one
    // viewer is open at a time, and it is drawn over the whole conversation.
    const [viewing, setViewing] = useState<ViewedImage | null>(null);
    /** The file being read, held here for the same reason as the picture: one is
     *  open at a time and it covers the whole conversation. */
    const [reading, setReading] = useState<ViewedFile | null>(null);
    /** The other pictures on the message whose picture is open, so the arrows
     *  step through a message sent with several. */
    const gallery = useMemo(() => {
        const found = viewing?.messageId
            ? messages.find((entry) => entry.id === viewing.messageId)
            : undefined;
        return found && viewing ? messageGallery(found, coverMedia, viewing.url) : undefined;
    }, [messages, viewing, coverMedia]);
    const [reporting, setReporting] = useState<string | null>(null);
    const [explaining, setExplaining] = useState<ChatMessageView | null>(null);
    /** Whose nickname is being changed. Up here with the other dialogs, and for
     *  the same reason: the menu that asks for it is unmounted the moment an
     *  item is chosen, and a dialog opened by something that is about to
     *  disappear never appears. */
    const [naming, setNaming] = useState<MenuPerson | null>(null);

    /**
     * The three the hover offers.
     *
     * Read on mount rather than at render: the habit lives in this browser's
     * storage, which the server has no copy of, so reading it while the markup is
     * being built server-side would hand back the defaults and then change them
     * under the reader on the first frame. Re-read on every press, so a reaction
     * sent from the picker is at the front of the row on the next message.
     */
    const [recent, setRecent] = useState<readonly string[]>([]);
    // Kept when it says the same thing: a new list of the same faces would
    // otherwise redraw every message for nothing.
    const reread = useCallback(() => {
        const next = recentEmoji();
        setRecent((current) => (sameList(current, next) ? current : next));
    }, []);
    useEffect(reread, [reread]);
    // Four, for the menu; the hover bar shows the first three of them.
    const quick = useMemo(() => quickEmoji(recent, emoji, MENU_QUICK_COUNT), [recent, emoji]);

    /** React, and remember it. The picker records what is chosen through it; the
     *  hover row did not, so pressing the same emoji forty times never made it
     *  one of the three on offer. */
    const react = useCallback(
        (messageId: string, emoji: string) => {
            rememberEmoji(emoji);
            reread();
            onReact(messageId, emoji);
        },
        [onReact, reread]
    );

    const toast = useToast();
    /** A refusal from a name's menu has nowhere in the stream to sit, so it is
     *  said over the conversation. The empty string is the hook clearing a
     *  previous failure and has nothing to say. */
    const say = useSteady((message: string) => {
        if (message) toast.show({ title: message });
    })!;
    const report = useCallback((target: ChatMessageView) => setReporting(target.id), []);

    /**
     * Who is sitting in each voice room this conversation points at.
     *
     * Asked when the page of messages is read, which is the whole point: a
     * message pasting a voice room is worth nothing if it lists whoever was in
     * there when it was sent. Asked once for the page rather than once per card,
     * and only while a card exists to want it - a conversation naming no voice
     * room asks nothing at all.
     */
    const voiceIds = useMemo(
        () =>
            [
                ...new Set(
                    messages.flatMap((message) =>
                        message.references
                            .filter(
                                (found) =>
                                    found.reachable &&
                                    found.kind === "channel" &&
                                    found.channelKind === "voice"
                            )
                            .map((found) => found.id)
                    )
                )
            ].sort(),
        [messages]
    );
    const asked = voiceIds.join(",");
    const [heldVoice, setInVoice] = useState<ReadonlyMap<string, readonly VoicePresence[]>>(
        new Map()
    );
    // Without whoever just hung up from here - see `call-departures`.
    const gone = useDepartures();
    const inVoice = useMemo<ReadonlyMap<string, readonly VoicePresence[]>>(
        () =>
            gone.length === 0
                ? heldVoice
                : new Map(
                      [...heldVoice].map(([id, people]) => [id, withoutDeparted(id, people, gone)])
                  ),
        [heldVoice, gone]
    );

    useEffect(() => {
        if (!asked) {
            setInVoice(new Map());
            return;
        }
        let live = true;
        void fetchVoicePresence(asked.split(",")).then((found) => {
            if (live && found) setInVoice(new Map(Object.entries(found)));
        });
        return () => {
            live = false;
        };
    }, [asked]);

    return (
        <CoverMedia.Provider value={coverMedia}>
            <ol className="flex flex-col">
                {messages.map((message, index) => {
                    const previous = index > 0 ? messages[index - 1] : undefined;
                    const newDay = !previous || !sameDay(previous.createdAt, message.createdAt);
                    const grouped = sharesBlock(previous, message);
                    // The next message joins this one's block and draws the
                    // block's tick, so this one does not.
                    const next = messages[index + 1];
                    const continued =
                        next !== undefined && sharesBlock(message, next) && drawsTicks(next);
                    // A message with files on its way, drawn as a row of its own
                    // until it lands - and then the landed one, under the same
                    // key, so React keeps every element it drew rather than
                    // drawing the message a second time.
                    const sending = sendingById.get(message.id);
                    const landed = sending ? undefined : landedAs(message.id);
                    // Polar's answer still being written: drawn as the message it
                    // will be, with nothing to press until it is one.
                    const drafting = isDraftRow(message.id);
                    const inert = Boolean(sending) || drafting;

                    return (
                        <li
                            key={landed?.key ?? draftKeyOf(message.id) ?? message.id}
                            aria-busy={drafting || undefined}
                            // Addressable, so a search result can be scrolled to.
                            id={`message-${message.id}`}
                            className={cn(
                                "transition-colors duration-500",
                                // Only the person named sees this. To everybody else
                                // it is an ordinary message with an ordinary mention
                                // in it, which is exactly what it is to them - and a
                                // room where every mention of anybody was highlighted
                                // for everybody would be a room of highlights.
                                message.mentionsYou && "border-s-2 border-warning bg-warning-soft",
                                message.id === highlightId && "bg-primary/10"
                            )}
                        >
                            {newDay && <DaySeparator iso={message.createdAt} />}
                            <Message
                                quick={quick}
                                emoji={emoji}
                                message={message}
                                liveTranslation={liveTranslation}
                                grouped={grouped}
                                continued={continued}
                                mine={message.authorId === viewerId}
                                inDirect={directIds.has(message.channelId)}
                                room={rooms.get(message.channelId) ?? null}
                                people={people}
                                viewerId={viewerId}
                                onMention={onMention}
                                onNickname={setNaming}
                                onError={say}
                                onOpenImage={setViewing}
                                onOpenFile={setReading}
                                onReport={report}
                                onExplain={setExplaining}
                                sending={sending}
                                landed={landed}
                                // Nothing is built on a message the server has
                                // not stored yet: no reply, reaction, pin or
                                // edit. Deleting it takes it back.
                                canPost={canPost && !inert}
                                canModerate={canModerate && !inert}
                                onOpenThread={
                                    inert || threadAllowed?.(message) === false
                                        ? undefined
                                        : onOpenThread
                                }
                                onReact={react}
                                onStar={onStar}
                                pinned={pinnedIds?.has(message.id) ?? false}
                                onPin={inert ? undefined : onPin}
                                onMarkUnread={inert ? undefined : onMarkUnread}
                                inVoice={inVoice}
                                onJumpTo={onJumpTo}
                                onReply={inert ? undefined : onReply}
                                onReplyPrivately={inert ? undefined : onReplyPrivately}
                                onForward={inert ? undefined : onForward}
                                onEdit={inert ? undefined : onEdit}
                                onDelete={remove}
                            />
                        </li>
                    );
                })}

                <AttachmentViewer file={reading} onClose={() => setReading(null)} />

                <ImageViewer
                    image={viewing}
                    gallery={gallery}
                    onNavigate={setViewing}
                    onClose={() => setViewing(null)}
                    origin={thumbnailOf}
                    // Absent inside a thread, where forwarding is left to the
                    // channel: the viewer draws no Forward item rather than one
                    // that does nothing.
                    onForward={
                        onForward &&
                        ((messageId) => {
                            const found = messages.find((entry) => entry.id === messageId);
                            if (!found) return;
                            setViewing(null);
                            onForward(found);
                        })
                    }
                    onReport={(messageId) => {
                        setViewing(null);
                        setReporting(messageId);
                    }}
                />
                <ReportDialog
                    messageId={reporting}
                    body={messages.find((entry) => entry.id === reporting)?.body ?? ""}
                    // Whoever wrote it, so blocking them is one press once the
                    // report has gone. Null for a message whose author has left,
                    // and then the offer is not made rather than made and refused.
                    author={(() => {
                        const said = messages.find((entry) => entry.id === reporting);
                        return said?.authorId && said.authorName
                            ? { id: said.authorId, name: said.authorName }
                            : null;
                    })()}
                    sealedIn={(() => {
                        const said = messages.find((entry) => entry.id === reporting);
                        return said?.sealed ? said.channelId : null;
                    })()}
                    open={reporting !== null}
                    onOpenChange={(next) => !next && setReporting(null)}
                />
                <MessageInfoDialog
                    message={explaining}
                    onOpenChange={(next) => !next && setExplaining(null)}
                />
                <NicknameDialog
                    open={naming !== null}
                    person={naming ? { id: naming.userId, name: naming.name } : null}
                    onOpenChange={(open) => !open && setNaming(null)}
                    onSaved={refresh}
                />
            </ol>
        </CoverMedia.Provider>
    );
}

/**
 * Whether the second of two messages joins the first's block.
 *
 * The same question in both directions: the header and the face are dropped from
 * a message that joins the one above it, and the ticks are dropped from one the
 * next message joins. Neither a tombstone nor a line Polaris wrote itself joins
 * anything - a deleted message ends the block it was in.
 */
function sharesBlock(
    previous: ChatMessageView | undefined,
    next: ChatMessageView | undefined
): boolean {
    if (!previous || !next) return false;
    if (previous.authorId === null || previous.authorId !== next.authorId) return false;
    if (previous.deleted || next.deleted) return false;
    return (
        sameDay(previous.createdAt, next.createdAt) &&
        withinWindow(previous.createdAt, next.createdAt)
    );
}

/**
 * Whether a message has a place for ticks at all. A game invite draws a card and
 * a notice draws a line, neither with ticks under it, so one that ends a block
 * must not take the tick away from the message above it.
 */
function drawsTicks(message: ChatMessageView): boolean {
    return (
        message.kind !== "system" &&
        !message.deleted &&
        !gameInviteIn(message.body) &&
        !gameServerIdIn(message.body)
    );
}

/**
 * The keys that act on the message being pointed at.
 *
 * F2 rewrites it, Delete takes it back, R answers it and Ctrl+C copies what it
 * says - the four things the hover row and the menu already offer. The row lights
 * up on hover and carries a pencil, a bin and an arrow, so what is being aimed at
 * is never in doubt: these are shortcuts to controls that are visibly there, not
 * hidden gestures. Focus counts as well as hover, so the same keys reach the same
 * message from a keyboard.
 *
 * Delete opens the confirmation rather than doing it, exactly as the menu item
 * does. A key that removed a message on a single press would be the one gesture
 * in a conversation with no undo, reachable by leaning on a keyboard.
 *
 * Copy is the one that is not about writing, and it behaves differently in two
 * ways that both matter. It works for a reader who cannot post - reading a
 * conversation and copying a line out of it is the same act - and it stands aside
 * the moment there is a selection on the page, because Ctrl+C over highlighted
 * text means that text, always. A shortcut that quietly replaced what somebody
 * had just selected with something else would be worse than not having one.
 *
 * All of them are ignored while a field has focus. R is a letter, and somebody
 * typing "r" in the composer means the letter every time - which is also why
 * this only ever fires with the pointer or the focus on a message.
 */
function useMessageKeys({
    messages,
    viewerId,
    canPost,
    canModerate,
    onReply,
    onEdit,
    onDelete
}: {
    messages: readonly ChatMessageView[];
    viewerId: string;
    canPost: boolean;
    canModerate: boolean;
    onReply?: (message: ChatMessageView) => void;
    onEdit?: (message: ChatMessageView) => void;
    onDelete: DeleteMessage;
}) {
    // Held in a ref so the listener is bound once rather than rebuilt on every
    // message that arrives.
    const latest = useRef({ messages, viewerId, canPost, canModerate, onReply, onEdit, onDelete });
    latest.current = { messages, viewerId, canPost, canModerate, onReply, onEdit, onDelete };

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            // Which key is which is the shared table's `chat.*`. A press matches
            // only with exactly its modifiers, which is what keeps AltGr+C (Ctrl+Alt
            // on Windows) typing its character and Ctrl+Shift+C opening the
            // developer tools instead of copying a message.
            // Shift with the delete key is the same delete with the question
            // skipped - only when no action of its own is bound to that press.
            const exact = matchShortcut(event, [
                "chat.copy",
                "chat.edit",
                "chat.delete",
                "chat.reply"
            ]);
            const immediately = !exact && deleteKeyWithShift(event);
            const matched = exact ?? (immediately ? "chat.delete" : null);
            const wanted = matched
                ? (matched.slice("chat.".length) as "copy" | "edit" | "delete" | "reply")
                : null;
            if (!wanted) return;
            // Highlighted text is what Ctrl+C is for. The browser's own copy is
            // left to do exactly what the person asked for.
            if (wanted === "copy" && !window.getSelection()?.isCollapsed) return;
            const active = document.activeElement;
            if (
                active instanceof HTMLElement &&
                (active.isContentEditable ||
                    ["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName))
            ) {
                return;
            }

            const shown = latest.current;
            // Everything except copying is a way of writing, and a reader who
            // cannot post is offered none of them. Copying a line out of a
            // conversation is reading it.
            if (!shown.canPost && wanted !== "copy") return;
            const row =
                document.querySelector("li[id^='message-']:hover") ??
                active?.closest("li[id^='message-']");
            const id = row?.id.replace(/^message-/, "");
            const message = shown.messages.find((entry) => entry.id === id);
            if (!message || message.deleted) return;
            // A line Polaris wrote itself - somebody joined, a call started - is
            // answered and copied like any message, but nobody wrote it to
            // rewrite or take down. The same items the menu leaves out.
            if (message.kind === "system" && (wanted === "edit" || wanted === "delete")) return;

            if (wanted === "copy") {
                // The same text the menu's "Copy text" hands over: what the
                // message says, not the markup it is stored as.
                const text = plainText(message.body);
                // A message can be a picture and nothing else - the composer
                // allows it - and its body is then empty. Writing that to the
                // clipboard destroys whatever was on it, which is the worst
                // thing a shortcut can do: silent, and it takes something that
                // was not ours. The press is left to the browser instead.
                if (!text) return;
                event.preventDefault();
                void copyText(text);
                return;
            }

            const mine = message.authorId === shown.viewerId;
            // The same rules the pencil, the bin and the arrow are drawn under,
            // so a key can never do something the screen does not offer: your own
            // to rewrite, your own or anybody's here to take down, and anything
            // at all to answer - wherever answering is offered.
            // A poll, or a sealed row where sealed chat is off, is not rewritten - see `rewritable`. The key
            // follows the pencil rather than reaching past it.
            if (wanted === "edit" && (!rewritable(message) || !mine || !shown.onEdit)) return;
            if (wanted === "delete" && !mine && !shown.canModerate) return;
            if (wanted === "reply" && !shown.onReply) return;
            event.preventDefault();
            if (wanted === "edit") shown.onEdit?.(message);
            else if (wanted === "reply") shown.onReply?.(message);
            else shown.onDelete(message, immediately);
        };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, []);
}

/**
 * One line of the conversation, drawn again only when something it shows
 * changed. The list renders on every typing frame and presence change; this is
 * what keeps those from redrawing every message - see `useSteady`.
 */
const Message = memo(function Message({
    message,
    grouped,
    continued,
    mine,
    inDirect,
    room,
    people,
    canPost,
    canModerate,
    onOpenThread,
    onReact,
    onStar,
    pinned,
    onPin,
    onMarkUnread,
    inVoice,
    onJumpTo,
    onReply,
    onReplyPrivately,
    onForward,
    onEdit,
    onDelete,
    onOpenImage,
    onOpenFile,
    onReport,
    onExplain,
    viewerId,
    onMention,
    onNickname,
    onError,
    quick,
    emoji,
    liveTranslation,
    sending,
    landed
}: {
    message: ChatMessageView;
    /** Set while this is a message with files on its way - see `outgoingMessage`. */
    sending?: Outgoing;
    /** What this message was drawn as while it went, when it was sent from here. */
    landed?: Landed;
    grouped: boolean;
    /** The next message joins this one's block: its tick is drawn there. */
    continued: boolean;
    mine: boolean;
    /** In a direct message, where "opened" on a view-once file can only mean
     *  the one other person. */
    inDirect: boolean;
    /** The conversation this line is in, as a name's menu and the cards under
     *  it read it; null when the rail does not hold it. */
    room: MemberRoom | null;
    people: MemberMenuPeople;
    canPost: boolean;
    canModerate: boolean;
    onOpenThread?: (message: ChatMessageView) => void;
    onReact: (messageId: string, emoji: string) => void;
    onStar: (message: ChatMessageView) => void;
    pinned: boolean;
    onPin?: (message: ChatMessageView, pinned: boolean) => void;
    onMarkUnread?: (message: ChatMessageView) => void;
    /** Who is in each voice room this page of messages points at, gathered once
     *  by the list. Empty until the answer arrives, which draws a card saying
     *  the room is empty for a moment rather than no card at all. */
    inVoice: ReadonlyMap<string, readonly VoicePresence[]>;
    /** Scroll to a message quoted in this one instead of navigating to it - see
     *  `MessageListProps`. */
    onJumpTo?: (messageId: string) => void;
    onReply?: (message: ChatMessageView) => void;
    onReplyPrivately?: (message: ChatMessageView) => void;
    onForward?: (message: ChatMessageView) => void;
    onEdit?: (message: ChatMessageView) => void;
    onDelete: DeleteMessage;
    /** A picture on this message was pressed. Opened over the conversation
     *  rather than in a tab: a tab is the browser's viewer, with no way back and
     *  nothing to do with the picture but look at it. */
    onOpenImage: (image: ViewedImage) => void;
    /** Open a sent file in the reader rather than saving it. */
    onOpenFile: (file: ViewedFile) => void;
    onReport: (message: ChatMessageView) => void;
    /** Open the three moments behind the ticks. */
    onExplain: (message: ChatMessageView) => void;
    /** Who is reading, which is what decides that their own name is a name
     *  rather than somebody to act on - see `Writer`. */
    viewerId: string;
    onMention?: (text: string) => void;
    onNickname: (person: MenuPerson) => void;
    onError: (message: string) => void;
    /** The faces on offer, decided once by the list so every row shows the
     *  same ones and they all change together. The hover bar shows the first
     *  three, the right-click menu all four. */
    quick: readonly string[];
    /** The space's own emoji - see `MessageListProps`. */
    emoji: SpaceEmojiScope | null;
    liveTranslation?: ChatTranslationPrefs;
}) {
    const t = useTranslations("chat");
    const format = useDisplayFormat();
    // Whether this device lacks the account's chat key, so a waiting sealed row says so (BUG-0232).
    const keyMissingHere = useSyncExternalStore(onSealedKeyHere, sealedKeyMissingHere, () => false);
    // Whether this row waited here past the bound, so it says why instead of waiting in silence (BUG-0232).
    const stuckHere = useSyncExternalStore(
        onSealedStuck,
        () => sealedStuckHere(message.id, message.sealedEditedAt),
        () => false
    );
    const emojiSet = emoji?.set ?? null;
    const baseUrl = useAppUrl();
    const [showingHistory, setShowingHistory] = useState(false);
    // Per message and not remembered. Looking at one thing somebody blocked said
    // is not a decision to start reading them again, and a reveal that outlived
    // the scroll would quietly undo the block one line at a time.
    const [revealed, setRevealed] = useState(false);
    /** The hover bar's picker, opened from the menu's "Add reaction" too. */
    const [picking, setPicking] = useState(false);
    /** A finger rather than a mouse: no hover bar, and a long press opens the
     *  message's actions from the bottom (`MessageMenu`). */
    const touch = useTouchScreen();
    const direct = useOpenDirect(onError);
    const author = message.authorName ?? "Somebody who has left";
    /** What pressing a name or a face does here: their card, where the screen
     *  draws cards - see `PersonCardProvider`. Where it does not, a name still
     *  opens the conversation with them and a face still opens its photo. */
    const press = usePersonPress();
    /**
     * Rewriting this one, when it is a thing that can be rewritten.
     *
     * A poll's body is the question people answered, and changing it would leave
     * every vote already cast standing behind something nobody agreed to - so
     * the service refuses it and the pencil is not offered. Taking it down and
     * asking again is the way to change a poll.
     */
    // A poll and a game invite are cards, and a sealed row is rewritten only sealed - see `rewritable`.
    const rewrite = rewritable(message) ? onEdit : undefined;
    /** Who wrote it, when that is somebody other than the reader. Read out here
     *  so the name and the face can both ask about them without narrowing it
     *  again in two places. */
    const writer = message.authorId && !mine ? message.authorId : null;
    /** Swiping the line to the right answers it, on a phone - the same reply the
     *  menu and the hover bar offer, so only where those offer it. */
    const swipe = useSwipeReply(
        onReply && canPost && !message.deleted ? () => onReply(message) : undefined
    );
    const coverAll = useContext(CoverMedia);
    const translator = useTextTranslator();
    const live = Boolean(
        translator &&
        liveTranslation &&
        translatesIncoming(message, viewerId, liveTranslation, translator.target)
    );
    const { captionPosition } = useChatPreferences(viewerId);
    // The space's moderation rules, run on the words this device opened: the
    // server cannot, for a sealed message. A writer's own lines are never folded.
    const moderationVerdict = useModerationVerdict(
        message.kind === "system" || message.deleted || mine ? "" : message.body,
        mine ? [] : message.attachments.map((file) => file.name)
    );
    const [moderationShown, setModerationShown] = useState(false);

    // Something Polaris said rather than somebody: joined, left, was added, a
    // call ended. Drawn in the same row as a message - the hover, the bar, the
    // menu, reactions and replies - the way Discord draws these, but as one
    // quiet sentence with no face or name: the gutter is for faces, and this
    // line has none.
    const notice = message.kind === "system";
    if (notice) {
        // A game played in this conversation's call: drawn as its card.
        const activity = activityIdIn(message.body);
        if (activity) return <ActivityCard sessionId={activity} message={message} />;
        // A game server somebody was let onto: its address and how to join.
        const server = gameServerIdIn(message.body);
        if (server) return <GameServerCard serverId={server} message={message} />;
    }
    // An invite to a game server, sent by whoever added this player: drawn as
    // the server's card in that person's own row, in place of its words.
    const invite = notice || message.deleted ? null : gameInviteIn(message.body);
    // A game server the reader was let onto, sent by whoever did it: the same
    // card, in that person's row.
    const access = notice || message.deleted || invite ? null : gameServerIdIn(message.body);
    const captionBelow =
        !notice &&
        !invite &&
        !access &&
        !message.deleted &&
        captionGoesBelow(captionPosition, message);

    // Somebody this reader has blocked. Folded away rather than dropped: a
    // conversation with gaps in it reads as messages that failed to load, and
    // the replies underneath one would be answering nothing. Drawn at the same
    // indent as a line Polaris wrote, because that is what it now is - a note
    // saying something happened here, not the thing itself.
    if (message.blocked && !revealed) {
        return (
            <p className="flex items-baseline gap-2 py-1 ps-14 pe-4 text-xs text-muted-foreground">
                <span>{t("messageList.blockedMessage")}</span>
                <button
                    type="button"
                    onClick={() => setRevealed(true)}
                    className="rounded underline-offset-2 hover:underline focus-visible:underline"
                >
                    {t("messageList.show")}
                </button>
                <MessageTime iso={message.createdAt} />
            </p>
        );
    }

    // Folded by a space rule: said why, opened on request, and - for a rule
    // that reports - the report one press away. Never reported on its own:
    // that would hand moderators whatever a rule matched without anybody
    // choosing to (docs/chat-e2ee-moderation.md, "Why no silent auto-report").
    if (foldsOnReceive(moderationVerdict) && !moderationShown && moderationVerdict) {
        return (
            <p className="flex min-w-0 flex-wrap items-baseline gap-2 py-1 ps-14 pe-4 text-xs text-muted-foreground">
                <span className="min-w-0">
                    {t("spaceModeration.hidden", { rule: moderationVerdict.rule.name })}
                </span>
                <button
                    type="button"
                    onClick={() => setModerationShown(true)}
                    className="rounded underline-offset-2 hover:underline focus-visible:underline"
                >
                    {t("spaceModeration.show")}
                </button>
                {moderationVerdict.action === "report" ? (
                    <button
                        type="button"
                        onClick={() => onReport(message)}
                        className="rounded text-danger underline-offset-2 hover:underline focus-visible:underline"
                    >
                        {t("spaceModeration.report")}
                    </button>
                ) : null}
                <MessageTime iso={message.createdAt} />
            </p>
        );
    }

    // The words of the message, drawn above its pictures or, for a reader who
    // chose WhatsApp's way in Chat settings, under them.
    // The clock of a message or a change to it still on this device.
    const waitingMark = (
        <span
            role="img"
            title={t("messageList.receipt.pending")}
            aria-label={t("messageList.receipt.pending")}
            className="ms-1 inline-flex align-middle text-foreground-subtle"
        >
            <WaitingClock className="size-3" />
        </span>
    );
    // A sealed row with nothing opened yet is never an empty bubble (BUG-0103, BUG-0126): still opening or
    // waiting for its key it reads as WhatsApp's "Waiting for this message"; tried and not opened, it says so.
    // On a device without the account's chat key it says that instead (BUG-0232): no wait would ever open it there.
    const sealedShell = sealedRowShell(
        message,
        openedContent(message.id, message.sealedEditedAt),
        sealedChatActive(),
        keyMissingHere,
        stuckHere,
        !sealedCryptoAvailable()
    );
    const sealedWords = {
        waiting: "messageList.sealedWaiting",
        unopened: "messageList.sealedUnopened",
        noKey: "messageList.sealedNoKey",
        stuck: "messageList.sealedStuck",
        insecure: "sealedHere.insecureRow"
    } as const;
    const bodyText = sealedShell ? (
        <p
            className={cn(
                "flex items-center gap-1.5 text-sm italic text-muted-foreground",
                captionBelow && "mt-1"
            )}
        >
            {sealedShell === "waiting" ? (
                <WaitingClock className="size-3.5 shrink-0" aria-hidden />
            ) : (
                <LockKeyhole className="size-3.5 shrink-0" aria-hidden />
            )}
            <span className="min-w-0">{t(sealedWords[sealedShell])}</span>
        </p>
    ) : (
        <div className={cn("text-sm", captionBelow && "mt-1")}>
            {/* A sealed forward is a copy and names nobody, as Signal's and WhatsApp's: the mark is all it carries. */}
            {message.sealedForwarded && (
                <p className="flex min-w-0 items-center gap-1 text-xs italic text-muted-foreground">
                    <ForwardedMark className="size-3 shrink-0" aria-hidden />
                    <span className="min-w-0 truncate">{t("messageList.forwarded")}</span>
                </p>
            )}
            <TranslatableText
                id={message.id}
                body={message.body}
                live={live}
                sealed={message.sealed === true}
            >
                <RichText
                    value={message.body}
                    origin={baseUrl}
                    references={referenced(message)}
                    customEmoji={emojiSet}
                    jumboEmoji
                    flaggedLinks={message.flaggedLinks}
                />
            </TranslatableText>
            {/* Once per block, under its last message, as Instagram
        draws them: the newest one read means the ones above
        it were read too, so a tick under each line repeats
        the same news. Each message's own stage stays one
        press away in its information dialog, and the clock
        of one still going is drawn wherever it is. */}
            {message.receipt && !continued && (
                <Ticks receipt={message.receipt} onOpen={() => onExplain(message)} />
            )}
            {(message.id.startsWith("outbox:") || message.changeWaiting) && waitingMark}
            {message.edited && (
                // A button, not a label: "(edited)" that cannot be
                // opened asks the room to take the change on trust.
                <button
                    type="button"
                    onClick={() => setShowingHistory(true)}
                    title={t("messageList.seeWhatItSaidBefore")}
                    className="ms-1 rounded text-[0.6875rem] text-foreground-subtle underline decoration-dotted underline-offset-2 transition-colors hover:text-foreground"
                >
                    (edited)
                </button>
            )}
            <TranslationNote id={message.id} body={message.body} translated={message.translated} />
        </div>
    );

    return (
        // Clipped sideways only, so a line pulled to the right never gives the
        // conversation a horizontal scrollbar while the hover bar, which sits
        // half above the row, is still drawn whole.
        <div className="relative overflow-x-clip">
            {swipe.enabled && (
                <span
                    ref={swipe.cue}
                    aria-hidden
                    data-armed="false"
                    className="pointer-events-none absolute start-4 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full bg-muted text-muted-foreground opacity-0 data-[armed=true]:bg-primary data-[armed=true]:text-primary-foreground"
                >
                    <CornerUpLeft className="size-4" />
                </span>
            )}
            <MessageMenu
                actions={{
                    message,
                    mine,
                    // Nothing is built on an ephemeral answer: no reply,
                    // reaction, pin or forward (the server refuses them too).
                    canPost: canPost && !message.ephemeral,
                    canModerate: canModerate && !message.ephemeral,
                    onReply,
                    onReplyPrivately,
                    onForward,
                    onOpenThread,
                    onStar,
                    pinned,
                    onPin,
                    onMarkUnread,
                    onEdit: rewrite,
                    onDelete,
                    onReport,
                    onExplain,
                    onReact,
                    quick,
                    emoji,
                    onAddReaction: () => setPicking(true)
                }}
            >
                {/* `data-state` arrives from the right-click menu's trigger, which this
            is. A menu opened over a dense list has to say which line it is about
            - the pointer has left the row to reach the menu, so the hover that
            told you is gone by the time you are reading the options. It is lit
            harder than a hover for the same reason: one row is picked out, and
            the pointer is somewhere else. */}
                <div
                    ref={swipe.line}
                    className={cn(
                        "group relative flex gap-2 px-4 transition-colors hover:bg-card-hover/60 data-[state=open]:bg-card-hover",
                        notice ? "py-1" : grouped ? "py-0.5" : "pb-0.5 pt-3",
                        swipe.enabled && "touch-pan-y touch-pinch-zoom",
                        // A hold is the actions, not a selection or the
                        // browser's own callout; Copy text is in the sheet.
                        touch && "select-none [-webkit-touch-callout:none]"
                    )}
                >
                    <span className="w-8 shrink-0">
                        {notice ? null : grouped ? (
                            <>
                                <span
                                    className="hidden pt-1 text-[0.625rem] leading-4 text-foreground-subtle group-hover:block group-data-[state=open]:block"
                                    title={format.dateTime(message.createdAt)}
                                >
                                    {format.time(message.createdAt)}
                                </span>
                                {/* Without a header there is nowhere else to say it, so
                                the marks sit in the gutter until the hover takes
                                it for the time. */}
                                {(pinned ||
                                    message.starred ||
                                    message.expiresAt ||
                                    message.keep?.kept) && (
                                    <span className="flex items-center gap-0.5 pt-1 group-hover:hidden group-data-[state=open]:hidden">
                                        <Marks pinned={pinned} starred={message.starred} />
                                        <VanishMark
                                            expiresAt={message.expiresAt}
                                            kept={message.keep?.kept}
                                        />
                                    </span>
                                )}
                            </>
                        ) : message.authorId ? (
                            // Right-clicking a face asks about the person, the way it
                            // does in the roster. Pressing it still opens their photo,
                            // which is what a face has always done here.
                            <Writer
                                person={{ userId: message.authorId, name: author }}
                                room={room}
                                people={people}
                                viewerId={viewerId}
                                onMention={onMention}
                                onNickname={onNickname}
                                onError={onError}
                            >
                                {press ? (
                                    // The face opens the card, like the name beside
                                    // it. The photo is one press further, on the
                                    // card's own face.
                                    <button
                                        type="button"
                                        aria-label={t("messageList.viewProfile", { name: author })}
                                        title={author}
                                        onClick={(event) =>
                                            press(
                                                { id: message.authorId!, name: author },
                                                event.currentTarget
                                            )
                                        }
                                        className="inline-flex rounded-full"
                                    >
                                        <Avatar
                                            decorated
                                            person={{ id: message.authorId, name: author }}
                                            size={28}
                                        />
                                    </button>
                                ) : (
                                    <span className="inline-flex">
                                        <Avatar
                                            openable
                                            decorated
                                            person={{ id: message.authorId, name: author }}
                                            size={28}
                                        />
                                    </span>
                                )}
                            </Writer>
                        ) : message.fromAgent && message.fromAgent !== "polar" ? (
                            <AppAgentFace agent={message.fromAgent} />
                        ) : message.fromAgent ? (
                            <PolarBotCard>
                                <button
                                    type="button"
                                    aria-label={POLAR_NAME}
                                    className="rounded-full focus-visible:outline-2 focus-visible:outline-ring"
                                >
                                    <PolarFace size={28} />
                                </button>
                            </PolarBotCard>
                        ) : message.fromWebhook ? (
                            <WebhookFace src={message.webhookAvatar} />
                        ) : (
                            <span className="inline-flex size-7 items-center justify-center rounded-full bg-muted text-[0.625rem] text-muted-foreground">
                                ?
                            </span>
                        )}
                    </span>

                    <div className="min-w-0 flex-1 pb-0.5">
                        {notice && !message.deleted && (
                            <p className="text-xs text-muted-foreground">
                                <NoticeText message={message} />{" "}
                                <MessageTime iso={message.createdAt} inline />{" "}
                                <Marks pinned={pinned} starred={message.starred} />
                            </p>
                        )}

                        {!grouped && !notice && (
                            <p className="flex items-baseline gap-2">
                                {press && message.authorId ? (
                                    <Writer
                                        person={{ userId: message.authorId, name: author }}
                                        room={room}
                                        people={people}
                                        viewerId={viewerId}
                                        onMention={onMention}
                                        onNickname={onNickname}
                                        onError={onError}
                                    >
                                        {/* Your own name too: the card is how anybody
                                        sees what they look like to everybody else. */}
                                        <button
                                            type="button"
                                            title={t("messageList.viewProfile", { name: author })}
                                            onClick={(event) =>
                                                press(
                                                    { id: message.authorId!, name: author },
                                                    event.currentTarget
                                                )
                                            }
                                            className="rounded text-start text-sm font-medium underline-offset-2 hover:underline focus-visible:underline"
                                        >
                                            <PersonName id={message.authorId} name={author} />
                                        </button>
                                    </Writer>
                                ) : writer ? (
                                    <Writer
                                        person={{ userId: writer, name: author }}
                                        room={room}
                                        people={people}
                                        viewerId={viewerId}
                                        onMention={onMention}
                                        onNickname={onNickname}
                                        onError={onError}
                                    >
                                        {/* Underlined on the hover and nothing else:
                                        a name that grows a background or a border
                                        moves every line under it by a pixel, and a
                                        conversation that shifts as the pointer
                                        crosses it is unreadable. */}
                                        <button
                                            type="button"
                                            disabled={direct.busy}
                                            title={t("messageList.messageNamed", { name: author })}
                                            onClick={() => void direct.open(writer)}
                                            className="rounded text-start text-sm font-medium underline-offset-2 hover:underline focus-visible:underline"
                                        >
                                            <PersonName id={message.authorId} name={author} />
                                        </button>
                                    </Writer>
                                ) : message.fromAgent && message.fromAgent !== "polar" ? (
                                    <span className="min-w-0 truncate text-sm font-medium">
                                        {author}
                                    </span>
                                ) : message.fromAgent ? (
                                    <PolarBotCard>
                                        <button
                                            type="button"
                                            className="rounded text-start text-sm font-medium underline-offset-2 hover:underline focus-visible:underline"
                                        >
                                            {author}
                                        </button>
                                    </PolarBotCard>
                                ) : (
                                    <span className="text-sm font-medium">
                                        <PersonName id={message.authorId} name={author} />
                                    </span>
                                )}
                                {/* Not a person: Polar, answering a mention. Its
                                tag says so, as a bot's does on any platform. */}
                                {/* Or something outside Polaris posting through one
                                of the channel's webhooks, under a name it chose:
                                Discord's APP tag says the same. */}
                                <AuthorTag message={message} />
                                <MessageTime
                                    iso={message.createdAt}
                                    className="whitespace-nowrap text-[0.6875rem] text-foreground-subtle"
                                />
                                <Marks pinned={pinned} starred={message.starred} />
                                <VanishMark
                                    expiresAt={message.expiresAt}
                                    kept={message.keep?.kept}
                                />
                            </p>
                        )}

                        {message.quote && (
                            // Marked, with no box of its own, so what the quote says is told apart from what the message says.
                            <div className="contents" data-message-quote="">
                                <QuoteLine
                                    quote={message.quote}
                                    here={message.channelId}
                                    onJumpTo={onJumpTo}
                                />
                            </div>
                        )}

                        {message.deleted ? (
                            <p className="text-sm italic text-foreground-subtle">
                                {t("messageList.thisMessageWasDeleted")}
                                {/* A delete made offline: deleted here, not yet on the server. */}
                                {message.changeWaiting && waitingMark}
                            </p>
                        ) : notice ? null : invite ? (
                            <GameInviteCard
                                invite={invite}
                                message={message}
                                mine={message.authorId === viewerId}
                            />
                        ) : access ? (
                            <GameServerAccessCard serverId={access} message={message} />
                        ) : captionBelow ? null : (
                            bodyText
                        )}

                        {/* Under the question rather than in place of it: the
                        message body IS the question, so the card carries only
                        the answers and what has become of them. */}
                        {message.poll && !message.deleted && (
                            <PollCard
                                message={message}
                                poll={message.poll}
                                canPost={canPost}
                                // Whoever asked it, and whoever moderates the room.
                                // The two reasons to stop one early are different:
                                // the asker has their answer, and the moderator has
                                // a poll that should not be running.
                                canEnd={mine || canModerate}
                                onError={onError}
                            />
                        )}

                        {message.location && !message.deleted && (
                            <LocationCard
                                message={message}
                                location={message.location}
                                mine={mine}
                                canPost={canPost}
                                onError={onError}
                            />
                        )}

                        {/* What Polar or an app put under its message: a way
                        to fix what it said, or a form it asked for. */}
                        {message.components && message.components.length > 0 && (
                            <MessageComponents
                                messageId={message.id}
                                components={message.components}
                                onError={onError}
                            />
                        )}
                        {message.ephemeral && (
                            <EphemeralNote messageId={message.id} onError={onError} />
                        )}

                        {/* A notice's mentions are its people, already drawn as
                        names - not links, references or invites to card. */}
                        {!notice && (
                            <>
                                {!message.deleted && (mine || canModerate) && (
                                    <FlaggedNotice message={message} mine={mine} />
                                )}

                                <Spoiler kind="link" covered={coverAll}>
                                    <LinkArea message={message} onOpenImage={onOpenImage} />
                                </Spoiler>
                                <ReferenceCards
                                    message={message}
                                    room={room}
                                    inRoom={inVoice}
                                    onJumpTo={onJumpTo}
                                />
                                <InviteCards invites={message.invites ?? []} mine={mine} />
                                <GroupInviteCards invites={message.groupInvites ?? []} />
                            </>
                        )}

                        {message.attachments.length > 0 && (
                            <ul className="mt-1 flex flex-col gap-1">
                                {message.attachments.map((file, at) => {
                                    // The sender's own copy, while it goes and
                                    // until the server's has arrived - see
                                    // `local-media`.
                                    const index = sending ? outgoingFileIndex(file.id) : null;
                                    const local =
                                        index !== null
                                            ? sending?.files[index]
                                            : landed?.files[at]?.file;
                                    const going =
                                        sending !== undefined &&
                                        (sending.phase === "failed" ||
                                            (index !== null && isGoing(sending, index)));
                                    const state =
                                        sending && index !== null ? (
                                            <OutgoingFileState
                                                one={sending}
                                                index={index}
                                                name={file.name}
                                            />
                                        ) : null;
                                    const smallState =
                                        sending && index !== null ? (
                                            <OutgoingFileState
                                                one={sending}
                                                index={index}
                                                name={file.name}
                                                small
                                            />
                                        ) : null;
                                    const pendingUrl =
                                        sending && local ? localUrl(local) : undefined;
                                    return (
                                        // Named for the message menu, which offers
                                        // this one file's download only when the
                                        // right-click was on it - see `messageTarget`.
                                        <li
                                            key={landed?.files[at]?.key ?? file.id}
                                            // Not a seen-once file: it has no download to offer.
                                            data-attachment={
                                                sending || file.viewOnce ? undefined : file.id
                                            }
                                        >
                                            {file.viewOnce ? (
                                                sending ? (
                                                    // Nothing to open until it is stored.
                                                    <span className="flex items-center gap-2">
                                                        <span className="pointer-events-none">
                                                            <ViewOnceCard
                                                                file={{
                                                                    ...file,
                                                                    viewOnce: file.viewOnce
                                                                }}
                                                                mine={mine}
                                                                direct={inDirect}
                                                            />
                                                        </span>
                                                        {smallState}
                                                    </span>
                                                ) : (
                                                    <ViewOnceCard
                                                        file={{ ...file, viewOnce: file.viewOnce }}
                                                        mine={mine}
                                                        direct={inDirect}
                                                    />
                                                )
                                            ) : (
                                                <>
                                                    {/* Covered where the sender said so. The
                                        file is drawn underneath either way, so
                                        uncovering it is the cover coming off
                                        rather than a second load. */}
                                                    <Spoiler
                                                        kind={
                                                            file.inline
                                                                ? "picture"
                                                                : isWatchableVideo(file.contentType)
                                                                  ? "video"
                                                                  : "file"
                                                        }
                                                        className={
                                                            file.spoiler || coverAll
                                                                ? undefined
                                                                : "contents"
                                                        }
                                                        covered={file.spoiler || coverAll}
                                                    >
                                                        {file.sealed &&
                                                        !file.openedUrl &&
                                                        !sending ? (
                                                            // Sealed, and not opened on this page yet (or not
                                                            // openable here): its name, opened on a tap when it
                                                            // did not open by itself.
                                                            <SentFile
                                                                file={file}
                                                                at={message.createdAt}
                                                                onOpen={onOpenFile}
                                                                pending
                                                                fetchable={!file.viewOnce}
                                                            />
                                                        ) : file.inline && sending ? (
                                                            <KeepableImage
                                                                href={pendingUrl ?? ""}
                                                                shape={file}
                                                                alt={file.name}
                                                                source=""
                                                                name={file.name}
                                                                going={going}
                                                                state={state}
                                                            />
                                                        ) : file.inline ? (
                                                            <HeldPictureIf
                                                                held={
                                                                    message.autoLoad === false &&
                                                                    !local
                                                                }
                                                                file={file}
                                                            >
                                                                <KeepableImage
                                                                    href={
                                                                        wantsPreview(file)
                                                                            ? previewUrl(file.id)
                                                                            : attachmentImageUrl(
                                                                                  file
                                                                              )
                                                                    }
                                                                    shape={file}
                                                                    alt={file.name}
                                                                    source={`attachment:${file.id}`}
                                                                    name={file.name}
                                                                    local={
                                                                        local
                                                                            ? heldLocalUrl(local)
                                                                            : undefined
                                                                    }
                                                                    onLocalDone={
                                                                        local
                                                                            ? () =>
                                                                                  releaseLocal(
                                                                                      local
                                                                                  )
                                                                            : undefined
                                                                    }
                                                                    onOpen={() =>
                                                                        onOpenImage({
                                                                            url: attachmentImageUrl(
                                                                                file
                                                                            ),
                                                                            name: file.name,
                                                                            messageId: message.id,
                                                                            forwardable:
                                                                                message.forwardable,
                                                                            placeholder:
                                                                                placeholderUrl(
                                                                                    file.thumbhash
                                                                                )
                                                                        })
                                                                    }
                                                                />
                                                            </HeldPictureIf>
                                                        ) : sending &&
                                                          pendingUrl &&
                                                          isPlayable(file.contentType) ? (
                                                            <span className="flex min-w-0 max-w-full items-center gap-2">
                                                                <VoiceNote
                                                                    href={pendingUrl}
                                                                    name={file.name}
                                                                    recorded={isVoiceMessage(
                                                                        file.name,
                                                                        file.contentType
                                                                    )}
                                                                    waveform={file.waveform}
                                                                    durationMs={file.durationMs}
                                                                />
                                                                {smallState}
                                                            </span>
                                                        ) : sending &&
                                                          pendingUrl &&
                                                          isWatchableVideo(file.contentType) ? (
                                                            <span className="relative block w-fit max-w-full">
                                                                <span
                                                                    className={cn(
                                                                        "block transition-[filter] duration-300 motion-reduce:transition-none",
                                                                        going &&
                                                                            "brightness-75 blur-[2px]"
                                                                    )}
                                                                >
                                                                    <VideoPreview
                                                                        name={file.name}
                                                                        size={file.size}
                                                                        src={pendingUrl}
                                                                        aspect={
                                                                            file.width &&
                                                                            file.height
                                                                                ? file.width /
                                                                                  file.height
                                                                                : undefined
                                                                        }
                                                                    />
                                                                </span>
                                                                {state && (
                                                                    <span className="absolute inset-0 grid place-items-center">
                                                                        {state}
                                                                    </span>
                                                                )}
                                                            </span>
                                                        ) : sending ? (
                                                            <span className="flex items-center gap-2">
                                                                <SentFile
                                                                    file={file}
                                                                    at={message.createdAt}
                                                                    onOpen={onOpenFile}
                                                                    pending
                                                                />
                                                                {smallState}
                                                            </span>
                                                        ) : isPlayable(file.contentType) ? (
                                                            <VoiceNote
                                                                href={attachmentFileUrl(file)}
                                                                name={file.name}
                                                                recorded={isVoiceMessage(
                                                                    file.name,
                                                                    file.contentType
                                                                )}
                                                                waveform={file.waveform}
                                                                durationMs={file.durationMs}
                                                            />
                                                        ) : isWatchableVideo(file.contentType) ? (
                                                            // Watched where it was sent, and not a
                                                            // byte of it fetched until somebody
                                                            // presses play: a room with four clips
                                                            // in it would otherwise pull four files
                                                            // off the disk to draw the text above
                                                            // them. See `VideoPreview`.
                                                            <VideoPreview
                                                                name={file.name}
                                                                size={file.size}
                                                                src={attachmentFileUrl(file)}
                                                                // A frame of the video itself, taken
                                                                // by the browser that sent it. A few
                                                                // kilobytes, and the difference
                                                                // between a list of black rectangles
                                                                // and a list somebody can read.
                                                                // Not even the still for a reader who
                                                                // chose not to have media load on its
                                                                // own (`auto-download`): play is the ask.
                                                                poster={
                                                                    file.sealed
                                                                        ? file.openedPosterUrl
                                                                        : file.hasPoster &&
                                                                            message.autoLoad !==
                                                                                false
                                                                          ? `/api/chat/attachments/${file.id}?poster=1`
                                                                          : undefined
                                                                }
                                                                // Its blur under the still, and its own
                                                                // shape rather than 16:9, so the frame
                                                                // is right before the still has come.
                                                                placeholder={placeholderUrl(
                                                                    file.thumbhash
                                                                )}
                                                                aspect={
                                                                    file.width && file.height
                                                                        ? file.width / file.height
                                                                        : undefined
                                                                }
                                                                download={
                                                                    message.shielded
                                                                        ? undefined
                                                                        : attachmentFileUrl(
                                                                              file,
                                                                              "download"
                                                                          )
                                                                }
                                                            />
                                                        ) : (
                                                            <SentFile
                                                                file={file}
                                                                at={message.createdAt}
                                                                onOpen={onOpenFile}
                                                                shielded={message.shielded}
                                                            />
                                                        )}
                                                    </Spoiler>
                                                </>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                        {captionBelow && bodyText}
                        {sending && <OutgoingFailure one={sending} />}

                        {message.reactions.length > 0 && (
                            <ul className="mt-1 flex flex-wrap gap-1">
                                {message.reactions.map((reaction) => (
                                    <li key={reaction.emoji}>
                                        <button
                                            type="button"
                                            disabled={!canPost}
                                            onClick={() => onReact(message.id, reaction.emoji)}
                                            aria-pressed={reaction.mine}
                                            className={cn(
                                                "flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs transition-colors disabled:opacity-60",
                                                reaction.mine
                                                    ? "border-primary/60 bg-primary/15 text-foreground"
                                                    : "border-border bg-muted text-muted-foreground hover:border-border-strong"
                                            )}
                                        >
                                            <EmojiFace value={reaction.emoji} set={emojiSet} />
                                            <span>{reaction.count}</span>
                                        </button>
                                    </li>
                                ))}
                                {/* One more, beside the ones already there, as every
                                    chat has it: adding a reaction to a message that
                                    has some is where the eye already is, rather than
                                    up in the toolbar. Shown while the message is
                                    hovered or focused, so a column of reacted
                                    messages is not a column of empty faces. */}
                                {canPost && !message.deleted && (
                                    <li className="hidden group-focus-within:block group-hover:block group-data-[state=open]:block has-[[aria-expanded=true]]:block">
                                        <EmojiPicker
                                            disabled={false}
                                            media={false}
                                            custom={
                                                emoji
                                                    ? {
                                                          spaceName: emoji.spaceName,
                                                          entries: emoji.entries,
                                                          manageHref: null
                                                      }
                                                    : null
                                            }
                                            label={t("messageList.addReaction")}
                                            icon={<SmilePlus className="size-3.5" />}
                                            triggerClassName="flex h-full items-center rounded-full border border-border bg-muted px-1.5 py-0.5 text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
                                            onEmoji={(choice) => onReact(message.id, choice)}
                                        />
                                    </li>
                                )}
                            </ul>
                        )}

                        {message.replyCount > 0 && onOpenThread && (
                            <button
                                type="button"
                                onClick={() => onOpenThread(message)}
                                className="mt-1 flex items-center gap-1.5 rounded px-1 py-0.5 text-xs font-medium text-primary transition-colors hover:bg-muted"
                            >
                                <MessageSquare className="size-3" />
                                {t("messageList.replies", { count: message.replyCount })}
                                {message.lastReplyAt && (
                                    <span className="font-normal text-muted-foreground">
                                        <RelativeTime iso={message.lastReplyAt} />
                                    </span>
                                )}
                            </button>
                        )}
                    </div>

                    {/* On a touch screen there is no hover to show the bar on, and one
                        that appeared on a tap covered the next message. The faces
                        and everything else are in the long-press sheet; only its
                        full picker opens from here, placed over this row. */}
                    {canPost && !message.deleted && touch && picking && (
                        <div className="pointer-events-none absolute end-3 top-0 size-px opacity-0">
                            <EmojiPicker
                                disabled={false}
                                media={false}
                                custom={
                                    emoji
                                        ? {
                                              spaceName: emoji.spaceName,
                                              entries: emoji.entries,
                                              manageHref: null
                                          }
                                        : null
                                }
                                label={t("messageList.addReaction")}
                                icon={<SmilePlus className="size-3.5" />}
                                open={picking}
                                onOpenChange={setPicking}
                                onEmoji={(choice) => onReact(message.id, choice)}
                            />
                        </div>
                    )}
                    {canPost && !message.deleted && !touch && (
                        <div className="absolute end-3 top-0 hidden -translate-y-1/2 items-center gap-0.5 rounded-md border border-border bg-elevated p-0.5 shadow-popover group-focus-within:flex group-hover:flex group-data-[state=open]:flex has-[[aria-expanded=true]]:flex">
                            {quick.slice(0, QUICK_COUNT).map((choice) => {
                                const ref = core.parseCustomEmojiToken(choice);
                                const named = ref ? core.customEmojiFallback(ref) : choice;
                                return (
                                    <button
                                        key={choice}
                                        type="button"
                                        aria-label={t("messageList.reactWith", { emoji: named })}
                                        title={t("messageList.reactWith", { emoji: named })}
                                        onClick={() => onReact(message.id, choice)}
                                        className="flex items-center rounded px-1 py-0.5 text-sm transition-colors hover:bg-muted"
                                    >
                                        <EmojiFace value={choice} set={emojiSet} />
                                    </button>
                                );
                            })}
                            <EmojiPicker
                                disabled={false}
                                media={false}
                                custom={
                                    emoji
                                        ? {
                                              spaceName: emoji.spaceName,
                                              entries: emoji.entries,
                                              manageHref: null
                                          }
                                        : null
                                }
                                label={t("messageList.addReaction")}
                                icon={<SmilePlus className="size-3.5" />}
                                open={picking}
                                onOpenChange={setPicking}
                                onEmoji={(choice) => onReact(message.id, choice)}
                            />
                            {/* The reactions are one kind of thing and everything to
                            the right of this is another. Without the rule they
                            read as one row of seven controls where three of them
                            happen to be pictures. */}
                            <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
                            <button
                                type="button"
                                aria-label={
                                    message.starred
                                        ? t("messageList.removeFromSaved")
                                        : t("messageList.saveThisMessage")
                                }
                                title={
                                    message.starred
                                        ? t("messageList.removeFromSaved")
                                        : t("messageList.save")
                                }
                                onClick={() => onStar(message)}
                                className={cn(
                                    "rounded p-1 transition-colors hover:bg-muted",
                                    message.starred
                                        ? "text-primary"
                                        : "text-muted-foreground hover:text-foreground"
                                )}
                            >
                                <Star
                                    className={cn("size-3.5", message.starred && "fill-current")}
                                />
                            </button>
                            {onReply && (
                                <button
                                    type="button"
                                    aria-label={t("messageList.reply")}
                                    title={t("messageList.replyOrPressR")}
                                    onClick={() => onReply(message)}
                                    className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    <CornerUpLeft className="size-3.5" />
                                </button>
                            )}
                            <TranslateButton message={message} />
                            {onOpenThread && !notice && (
                                <button
                                    type="button"
                                    aria-label={t("messageList.replyInAThread")}
                                    title={t("messageList.replyInAThread")}
                                    onClick={() => onOpenThread(message)}
                                    className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    <MessageSquare className="size-3.5" />
                                </button>
                            )}
                            {(mine || canModerate) && !notice && (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button
                                            type="button"
                                            aria-label={t("messageList.moreForThisMessage")}
                                            className="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                        >
                                            {/* Three dots, as "more" is drawn everywhere else. It was a
                                                sideways smiley, which read as a second
                                                emoji button. */}
                                            <MoreHorizontal className="size-3.5" />
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent
                                        align="end"
                                        onCloseAutoFocus={keepFocusOnClose}
                                    >
                                        {mine && rewrite && (
                                            <DropdownMenuItem onSelect={() => rewrite(message)}>
                                                <Pencil className="size-3.5" />
                                                {t("messageList.edit")}
                                            </DropdownMenuItem>
                                        )}
                                        {/* The click rather than the select: only the
                                            click knows Shift was held, which skips
                                            the question. A key press on the item
                                            arrives as a click too. */}
                                        <DropdownMenuItem
                                            variant="danger"
                                            onClick={(event) => onDelete(message, event.shiftKey)}
                                        >
                                            <Trash2 className="size-3.5" />
                                            {t("messageList.delete")}
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            )}
                        </div>
                    )}

                    <EditHistoryDialog
                        emoji={emojiSet}
                        message={showingHistory ? message : null}
                        onOpenChange={(open) => setShowingHistory(open)}
                    />
                </div>
            </MessageMenu>
        </div>
    );
});

/**
 * Whether a message is pinned for the room and whether this reader starred it:
 * the two small marks WhatsApp draws beside a message's time. The pin is
 * everybody's; the star only ever shows to the reader who set it.
 */
function Marks({ pinned, starred }: { pinned: boolean; starred: boolean }) {
    const t = useTranslations("chat");
    if (!pinned && !starred) return null;
    return (
        <span className="inline-flex shrink-0 items-center gap-0.5 self-center text-foreground-subtle">
            {pinned && (
                <span title={t("messageList.pinnedHere")} className="inline-flex">
                    <Pin className="size-3" aria-hidden />
                    <span className="sr-only">{t("messageList.pinnedHere")}</span>
                </span>
            )}
            {starred && (
                <span title={t("messageList.starred")} className="inline-flex">
                    <Star className="size-3 fill-current" aria-hidden />
                    <span className="sr-only">{t("messageList.starred")}</span>
                </span>
            )}
        </span>
    );
}

/**
 * A picture, with a star in the corner for keeping it.
 *
 * The star appears on hover and on focus, in the corner, where every client that
 * has this puts it - and pressing it puts the picture in the emoji picker beside
 * the search that would otherwise have to find it again.
 *
 * Whether it is already kept is asked once when the star is first pressed rather
 * than for every picture on screen: a channel of forty GIFs would otherwise be
 * forty questions on every render, to draw a control nobody has looked at.
 */
/** The largest a picture is drawn inside a message, before it is opened. */
const PICTURE_BOX = { width: 320, height: 288 } as const;

/** Pictures this tab was asked to load, so one stays loaded when its row is
 *  drawn again after scrolling away. */
const loadedHere = new Set<string>();

/**
 * A picture this reader chose not to have load on its own (ledger row 5,
 * `lib/chat/auto-download`): its blur at its own size and a button naming its
 * type and size. Pressing it draws `children`, the picture itself; nothing of
 * it is fetched before that.
 */
function HeldPicture({
    file,
    children
}: {
    file: {
        readonly id: string;
        readonly name: string;
        readonly size: number;
        readonly contentType: string;
        readonly width: number | null;
        readonly height: number | null;
        readonly thumbhash: string | null;
    };
    children: ReactNode;
}) {
    const t = useTranslations("chat");
    const [loaded, setLoaded] = useState(() => loadedHere.has(file.id));
    if (loaded) return <>{children}</>;
    const fitted = fittedSize(file.width, file.height, PICTURE_BOX);
    const blur = placeholderUrl(file.thumbhash);
    const kind = (file.contentType.split("/")[1] ?? "").split(/[+;]/)[0]?.toUpperCase() || "";
    return (
        <span
            className={cn(
                "relative grid max-w-full place-items-center overflow-hidden rounded-md bg-muted",
                !fitted && "h-40 w-56"
            )}
            style={
                fitted
                    ? {
                          width: fitted.width,
                          aspectRatio: `${file.width} / ${file.height}`,
                          ...(blur
                              ? { backgroundImage: `url(${blur})`, backgroundSize: "cover" }
                              : {})
                      }
                    : undefined
            }
        >
            <button
                type="button"
                onClick={() => {
                    loadedHere.add(file.id);
                    setLoaded(true);
                }}
                aria-label={t("messageList.loadPictureNamed", { name: file.name })}
                className="flex min-w-0 max-w-[90%] items-center gap-1.5 rounded-full bg-background/85 px-3 py-1 text-xs shadow-sm backdrop-blur hover:bg-background"
            >
                <Download className="size-3.5 shrink-0" />
                <span className="truncate">
                    {t("messageList.loadPicture", { size: readableSize(file.size), kind })}
                </span>
            </button>
        </span>
    );
}

/** `HeldPicture` when `held`, the picture as it is otherwise. */
function HeldPictureIf({
    held,
    file,
    children
}: {
    held: boolean;
    file: Parameters<typeof HeldPicture>[0]["file"];
    children: ReactNode;
}) {
    return held ? <HeldPicture file={file}>{children}</HeldPicture> : <>{children}</>;
}

function KeepableImage({
    href,
    alt,
    source,
    name,
    onOpen,
    shape,
    local,
    onLocalDone,
    going = false,
    state
}: {
    href: string;
    alt: string;
    /** The sender's own copy, drawn until `href` has been fetched and decoded,
     *  so a picture that has just landed goes sharp where it is - see
     *  `local-media`. */
    local?: string;
    /** `local` is no longer drawn and can be let go. */
    onLocalDone?: () => void;
    /** Still on its way: blurred and dimmed, with `state` over it, and nothing
     *  to open or keep yet. */
    going?: boolean;
    state?: ReactNode;
    /**
     * Its pixel size and blur, measured by the sender - see
     * `lib/chat/media-shape`. With it the picture is drawn at its final size,
     * blurred, and faded in over the blur once it arrives; without it (a file
     * sent before they were kept) a neutral box holds the place.
     */
    shape?: {
        readonly width: number | null;
        readonly height: number | null;
        readonly thumbhash: string | null;
    };
    /** What is stored: `attachment:<id>`, or the address for a remote one. */
    source: string;
    name: string;
    /** Pressed. Absent for a picture that has nowhere to open - a link preview's
     *  thumbnail, whose whole job is the link under it. */
    onOpen?: () => void;
}) {
    const t = useTranslations("chat");
    const [kept, setKept] = useState<boolean | null>(null);
    const [busy, setBusy] = useState(false);
    const [arrived, setArrived] = useState(false);
    const [failed, setFailed] = useState(false);
    const fitted = fittedSize(shape?.width, shape?.height, PICTURE_BOX);
    const blur = placeholderUrl(shape?.thumbhash);
    // Which address has been decoded, so the swap from the local copy to the
    // server's never shows an empty frame.
    const [decoded, setDecoded] = useState<string | null>(null);
    const swapping = Boolean(local) && local !== href;
    useEffect(() => {
        if (!swapping) return;
        let live = true;
        const probe = new Image();
        probe.src = href;
        void probe
            .decode()
            .catch(() => undefined)
            .then(() => {
                if (live) setDecoded(href);
            });
        return () => {
            live = false;
        };
    }, [href, swapping]);
    const shown = swapping && decoded !== href ? local! : href;
    const releasing = useRef(onLocalDone);
    releasing.current = onLocalDone;
    useEffect(() => {
        // Let go after the frame that stopped drawing it.
        if (swapping && decoded === href) releasing.current?.();
    }, [decoded, href, swapping]);
    const pending = Boolean(state) || going;
    // A picture that never came is not one to open: the frame stays, marked.
    const openable = !pending && !failed;

    const toggle = async () => {
        setBusy(true);
        // Unknown means it has not been asked about. Pressing the star is the
        // moment somebody wants it kept, so that is what it does; pressing it
        // again takes it back off.
        const next = kept !== true;
        const result = next
            ? await actions.saveMediaAction(source, name)
            : await actions.unsaveMediaAction(source);
        setBusy(false);
        if (!("error" in result) || !result.error) setKept(next);
    };

    return (
        <span className="group/pic relative inline-block max-w-full">
            <button
                type="button"
                onClick={openable ? onOpen : undefined}
                aria-label={t("messageList.openNamed", { name })}
                aria-disabled={!openable || undefined}
                className={cn(
                    "relative block max-w-full overflow-hidden rounded-md",
                    openable ? "cursor-zoom-in" : "cursor-default",
                    // Its place is held before a byte of it has come: at its own
                    // size when the sender measured it, a neutral box otherwise -
                    // and kept after, so nothing under it moves when it lands.
                    !arrived && "animate-pulse bg-muted",
                    failed && "bg-muted",
                    !fitted && "h-40 w-56"
                )}
                style={
                    fitted
                        ? {
                              width: fitted.width,
                              aspectRatio: `${shape!.width} / ${shape!.height}`,
                              ...(blur && !arrived
                                  ? { backgroundImage: `url(${blur})`, backgroundSize: "cover" }
                                  : {})
                          }
                        : undefined
                }
            >
                {/* eslint-disable-next-line @next/next/no-img-element -- one image per attachment, no loader wanted */}
                <img
                    src={shown}
                    alt={alt}
                    decoding="async"
                    // Fetched as it nears the screen, never all at once on
                    // opening a conversation. Its box is already drawn at its
                    // final size - measured, or the neutral one - so arriving
                    // late moves nothing under it.
                    loading="lazy"
                    // A picture the browser already had is complete before
                    // `onLoad` could be listened for.
                    ref={(node) => {
                        if (node?.complete && node.naturalWidth > 0) setArrived(true);
                    }}
                    onLoad={() => setArrived(true)}
                    onError={() => {
                        setArrived(true);
                        setFailed(true);
                    }}
                    // Dragged onto Polar, it is attached there - read again on
                    // the server through this conversation's own access.
                    onDragStart={(event) => {
                        const id = source.startsWith("attachment:")
                            ? source.slice("attachment:".length)
                            : null;
                        if (!id) return;
                        event.dataTransfer.effectAllowed = "copyLink";
                        droppedItems.writeDraggedItems(event.dataTransfer, [
                            { kind: "chat-attachment", id, title: name.slice(0, 255) || undefined }
                        ]);
                    }}
                    className={cn(
                        "rounded-md border border-border transition-[opacity,filter] duration-300 motion-reduce:transition-none",
                        fitted ? "size-full object-cover" : "size-full object-contain",
                        // While it goes: the sender's own copy, dimmed and
                        // blurred, going sharp in place once it is stored.
                        going && "brightness-75 blur-[2px]",
                        arrived && !failed ? "opacity-100" : "opacity-0"
                    )}
                />
                {failed && <ImageFailedMark />}
            </button>
            {state && <span className="absolute inset-0 grid place-items-center">{state}</span>}
            {openable && (
                <button
                    type="button"
                    disabled={busy}
                    aria-pressed={kept === true}
                    aria-label={
                        kept
                            ? t("messageList.stopKeepingThisPicture")
                            : t("messageList.keepThisPicture")
                    }
                    title={kept ? t("messageList.keptItIsInYour") : t("messageList.keepThis")}
                    onClick={() => void toggle()}
                    className={cn(
                        "absolute end-1 top-1 rounded-md border border-border bg-background/80 p-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/pic:opacity-100",
                        kept === true && "text-primary opacity-100"
                    )}
                >
                    <Star className={cn("size-3.5", kept === true && "fill-current")} />
                </button>
            )}
        </span>
    );
}

/**
 * Somebody's name or face, in the middle of what they said.
 *
 * The same menu the roster opens, in the place people actually reach for it:
 * every client with rooms in it answers a right-click on a name with what can be
 * done about that person, and a reader looking at a message is already pointing
 * at the name they mean. The roster is a column somebody has to open first, and
 * in a busy channel the person who needs muting is the one on screen, not the
 * one being scrolled to in a list of two hundred.
 *
 * Nothing about yourself, and nothing when the conversation is not one this
 * reader has open - who may do what to whom is decided from the room, and a room
 * that cannot be found is not one to guess about.
 */
function Writer({
    person,
    room,
    people,
    viewerId,
    onMention,
    onNickname,
    onError,
    children
}: {
    person: MenuPerson;
    /** The conversation the name was read in. The room decides the menu. */
    room: MemberRoom | null;
    people: MemberMenuPeople;
    viewerId: string;
    onMention?: (text: string) => void;
    onNickname: (person: MenuPerson) => void;
    onError: (message: string) => void;
    children: React.ReactNode;
}) {
    if (person.userId === viewerId || !room) return <>{children}</>;
    return (
        <MemberMenu
            member={person}
            channel={room}
            people={people}
            viewerId={viewerId}
            onMention={onMention}
            onNickname={onNickname}
            onChanged={people.refresh}
            onError={onError}
        >
            {children}
        </MemberMenu>
    );
}

/**
 * How far a message got.
 *
 * One tick for sent, two for delivered, two in color for read - the shape
 * everybody already reads without being taught. It only ever appears on your own
 * messages in a one-to-one conversation or a group, and only where the settings
 * allow it, so its absence is not a state to be explained. In a group it is read
 * once everybody has read it, and pressing it lists who has.
 *
 * Pressable, because "did they actually see this, and when" is a real question
 * and the glyph is where somebody asks it. The same three moments are in the
 * right-click menu, for anybody who does not think to press a tick.
 */
function Ticks({
    receipt,
    onOpen
}: {
    receipt: NonNullable<ChatMessageView["receipt"]>;
    onOpen: () => void;
}) {
    const t = useTranslations("chat");
    const label = t(`messageList.receipt.${receipt}`);

    return (
        <button
            type="button"
            title={t("messageList.stateHint", { label })}
            aria-label={t("messageList.stateInfo", { label })}
            onClick={onOpen}
            className={cn(
                "ms-1 inline-flex rounded align-middle transition-colors hover:text-foreground",
                receipt === "read" ? "text-primary" : "text-foreground-subtle"
            )}
        >
            {receipt === "sent" ? <Check className="size-3" /> : <CheckCheck className="size-3" />}
        </button>
    );
}

/** How many cards one message may draw. A message that pastes six rooms is a
 *  message, not six cards: the rest stay the chips they already are in the
 *  sentence. */
const MOST_CARDS = 2;

/**
 * The things a message pointed at that are worth more than a name in the line.
 *
 * Two of them are. A voice room is somewhere to go, and the useful question
 * about one is never its name but who is in it - which is why the card carries
 * the people who are in it **now**, at the moment somebody reads the message,
 * rather than whoever happened to be there when it was pasted. A message
 * somewhere else is worth quoting, for the same reason a reply is: the point of
 * pasting one is what it said.
 *
 * Everything else stays inline. A text channel is a name in a sentence, and a
 * card repeating that name under it would be the sentence twice.
 */
function ReferenceCards({
    message,
    room,
    inRoom,
    onJumpTo
}: {
    message: ChatMessageView;
    room: MemberRoom | null;
    /** Who is sitting in each voice room right now, gathered once for the whole
     *  conversation by the list above. */
    inRoom: ReadonlyMap<string, readonly VoicePresence[]>;
    /** Scroll to a quoted message rather than navigating to it - see
     *  `MessageListProps`. */
    onJumpTo?: (messageId: string) => void;
}) {
    const cards = message.references.filter(hasCard).slice(0, MOST_CARDS);
    const here = room ? { channelId: room.id, spaceId: room.spaceId } : null;
    if (cards.length === 0) return null;

    return (
        <ul className="mt-1 flex flex-col gap-1">
            {cards.map((found) => (
                <li key={`${found.kind}/${found.id}`}>
                    {found.kind === "channel" ? (
                        <VoiceCard reference={found} inRoom={inRoom.get(found.id) ?? []} />
                    ) : (
                        <QuotedMessageCard reference={found} here={here} onJumpTo={onJumpTo} />
                    )}
                </li>
            ))}
        </ul>
    );
}

/**
 * A voice room somebody pasted: what it is called, who is in it, and the way in.
 *
 * Pressing it walks into the room, which is what opening a voice channel does
 * everywhere else in Chat.
 *
 * Except when the reader is already standing in it, and then there is nothing to
 * press: the card says so and the button is spent. A green Join on the room
 * whose call is on screen behind it is an invitation to do the thing that has
 * already happened, and pressing it looked to everybody like nothing at all.
 */
function VoiceCard({
    reference,
    inRoom
}: {
    reference: ChatReferenceView;
    inRoom: readonly VoicePresence[];
}) {
    const t = useTranslations("chat");
    // The nullable one: a card can be drawn on the guest page, which has no
    // dashboard around it and so no hold above it.
    const held = useHeldCall();
    const joined = held?.session?.channelId === reference.id;

    return (
        <div className="flex max-w-md flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border bg-surface px-3 py-2">
            <Volume2 className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-[1_1_16rem]">
                <span className="block truncate text-sm font-medium" title={reference.name}>
                    {reference.name}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                    {inRoom.length === 0
                        ? t("messageList.nobodyInHere")
                        : inRoom.map((person) => person.name).join(", ")}
                </span>
            </span>
            {joined ? (
                <span
                    aria-disabled="true"
                    className="pointer-events-none min-w-0 max-w-full shrink-0 truncate rounded-md bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground"
                    title={t("messageList.joined")}
                >
                    {t("messageList.joined")}
                </span>
            ) : (
                <Link
                    href={`/chat/c/${reference.id}?join=1`}
                    className="ms-auto shrink-0 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground no-underline hover:bg-primary/90"
                >
                    {t("messageList.join")}
                </Link>
            )}
        </div>
    );
}

/**
 * A link to one message that scrolls when the message is in the conversation
 * on screen, and travels when it is not.
 *
 * Scrolling only for this conversation: one somewhere else is a real journey,
 * which is also what keeps this from rewriting the address to a room the reader
 * is not in. A list with nowhere to scroll - the thread panel - keeps the plain
 * link, whose page opens the message wherever it is.
 */
function MessageLink({
    messageId,
    channelId,
    here,
    onJumpTo,
    className,
    title,
    children
}: {
    messageId: string;
    channelId: string;
    /** The conversation this link is drawn in. */
    here: string | null;
    onJumpTo?: (messageId: string) => void;
    className: string;
    title?: string;
    children: React.ReactNode;
}) {
    const jump = onJumpTo && here === channelId ? onJumpTo : null;

    return (
        <Link
            href={`/chat/c/${channelId}/${messageId}`}
            title={title}
            onClick={
                jump
                    ? (event) => {
                          // A click held with a modifier is somebody asking for
                          // a tab or a window. That is the browser's to answer,
                          // and it needs the address left alone.
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                              return;
                          event.preventDefault();
                          jump(messageId);
                      }
                    : undefined
            }
            className={className}
        >
            {children}
        </Link>
    );
}

/**
 * The line over a reply or a forward naming what it answers.
 *
 * Pressing it lands on the original, the way a quoted message card does. A
 * deleted original has nowhere to land, so its line stays text.
 */
function QuoteLine({
    quote,
    here,
    onJumpTo
}: {
    quote: ChatQuoteView;
    here: string;
    onJumpTo?: (messageId: string) => void;
}) {
    const t = useTranslations("chat");
    // Their name opens their card, as it does on the message itself - a button
    // of its own beside the way to the original rather than inside it.
    const press = usePersonPress();
    const author = quote.authorName ?? t("messageList.somebodyWhoHasLeft");
    const pressable = press && quote.authorId ? quote.authorId : null;
    const excerpt = (
        <span className="min-w-0 truncate" title={quote.excerpt}>
            {quote.deleted
                ? t("messageList.messageDeleted")
                : quote.excerpt || (quote.notice ? t("messageList.systemMessage") : "attachment")}
        </span>
    );
    const shape = "mb-0.5 flex items-center gap-1.5 text-xs text-muted-foreground";
    if (pressable && press) {
        return (
            <p className={cn(shape, "max-w-full")}>
                <CornerUpLeft className="size-3 shrink-0" />
                <button
                    type="button"
                    title={t("messageList.viewProfile", { name: author })}
                    onClick={(event) => {
                        event.stopPropagation();
                        press({ id: pressable, name: author }, event.currentTarget);
                    }}
                    className="shrink-0 rounded font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline"
                >
                    <PersonName id={pressable} name={author} />
                </button>
                {quote.channelId ? (
                    <MessageLink
                        messageId={quote.id}
                        channelId={quote.channelId}
                        here={here}
                        onJumpTo={onJumpTo}
                        title={t("messageList.goToTheOriginalMessage")}
                        className="flex min-w-0 rounded no-underline transition-colors hover:text-foreground focus-visible:text-foreground"
                    >
                        {excerpt}
                    </MessageLink>
                ) : (
                    excerpt
                )}
            </p>
        );
    }
    const body = (
        <>
            <CornerUpLeft className="size-3 shrink-0" />
            {quote.forwarded && (
                <span
                    className="min-w-0 max-w-full shrink-0 truncate font-medium"
                    title={t("messageList.forwardedFrom")}
                >
                    {t("messageList.forwardedFrom")}
                </span>
            )}
            {/* A line Polaris wrote has nobody to name: the sentence is the
                whole of it. */}
            {!quote.notice && (
                <span className="shrink-0 font-medium text-foreground">{author}</span>
            )}
            {excerpt}
        </>
    );
    if (quote.deleted || !quote.channelId) return <p className={shape}>{body}</p>;

    return (
        <MessageLink
            messageId={quote.id}
            channelId={quote.channelId}
            here={here}
            onJumpTo={onJumpTo}
            title={t("messageList.goToTheOriginalMessage")}
            className={cn(
                shape,
                "w-fit max-w-full rounded no-underline transition-colors hover:text-foreground focus-visible:text-foreground"
            )}
        >
            {body}
        </MessageLink>
    );
}

/**
 * Where a quoted message is, said only where it is not obvious.
 *
 * Every part that matches where the reader already is comes out. Somebody
 * reading a quote of a message from the same conversation does not need to be
 * told the name of the conversation they are looking at, and being told the
 * server they are already in is a breadcrumb that says nothing. What is left is
 * exactly the part that is news: the channel, when it is another one; the
 * server, when it is another server; nothing at all, when it is right here.
 */
function whereFrom(
    reference: ChatReferenceView,
    here: { channelId: string; spaceId: string | null } | null
): string {
    if (here && reference.channelId === here.channelId) return "";
    const parts: string[] = [];
    if (reference.spaceName && reference.spaceId !== (here?.spaceId ?? "")) {
        parts.push(reference.spaceName);
    }
    if (reference.name) {
        parts.push(reference.channelKind === "text" ? `#${reference.name}` : reference.name);
    }
    return parts.join(" / ");
}

/** What a message with no words in it is. A picture is a message, and "No text"
 *  under somebody's name describes nothing anybody wanted to know. */
function saidWhat(reference: ChatReferenceView): string {
    if (reference.excerpt) return reference.excerpt;
    if (reference.attachments === 1) return "1 attachment";
    if (reference.attachments > 1) return `${reference.attachments} attachments`;
    return "No text";
}

/**
 * A message from somewhere else, quoted where it was pasted.
 *
 * Drawn as the message rather than as a link to it, which is the whole point:
 * the address said nothing, and this says what was said. It stays a link, so
 * pressing it lands on the line itself - by scrolling when the line is in the
 * conversation on screen, and by traveling when it is not.
 *
 * What it shows is resolved every time it is read, never stored - so a message
 * edited after somebody pasted it reads as it is now, not as it was when the
 * link was made.
 */
function QuotedMessageCard({
    reference,
    here,
    onJumpTo
}: {
    reference: ChatReferenceView;
    /** The conversation this card is being drawn in, which is what decides how
     *  much of the breadcrumb is worth saying. */
    here: { channelId: string; spaceId: string | null } | null;
    /** Scroll to it rather than navigating - see `MessageListProps`. */
    onJumpTo?: (messageId: string) => void;
}) {
    const t = useTranslations("chat");
    const from = whereFrom(reference, here);

    return (
        <MessageLink
            messageId={reference.id}
            channelId={reference.channelId}
            here={here?.channelId ?? null}
            onJumpTo={onJumpTo}
            className="block max-w-md rounded-md border-s-2 border-primary bg-primary/5 px-3 py-2 no-underline transition-colors hover:bg-primary/10"
        >
            {from && (
                <span className="mb-0.5 block truncate text-[0.6875rem] text-foreground-subtle">
                    {from}
                </span>
            )}
            <span className="flex items-baseline gap-2">
                <span className="truncate text-xs font-medium">
                    {reference.authorName || t("messageList.somebodyWhoHasLeft2")}
                </span>
                {reference.at && (
                    <span className="shrink-0 text-[0.6875rem] text-foreground-subtle">
                        <MessageTime iso={reference.at} />
                    </span>
                )}
            </span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {saidWhat(reference)}
            </span>
        </MessageLink>
    );
}

/**
 * A quiet line under a message with a flagged link, for the two people who can
 * do something about it: the one who sent it, who may not know, and whoever
 * moderates the room, who can take it down from the message's menu. Everybody
 * else meets the warning on the link itself.
 */
function FlaggedNotice({ message, mine }: { message: ChatMessageView; mine: boolean }) {
    const t = useTranslations("chat");
    // Optional on read: a message view held from before this field existed (a
    // cached page, a test fixture) has none, and none is what it means.
    const first = message.flaggedLinks?.[0];
    if (!first) return null;
    const provider = linkProviderName(first.provider);
    return (
        <p className="mt-1 flex min-w-0 items-start gap-1.5 text-xs text-warning-ink">
            <ShieldAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            <span className="min-w-0">
                {mine
                    ? t("messageList.linkFlagged.yours", { provider })
                    : t("messageList.linkFlagged.moderator", { provider })}
            </span>
        </p>
    );
}

/** Whether a link is one of the message's flagged ones. */
function isFlagged(message: ChatMessageView, url: string): boolean {
    const flags = message.flaggedLinks ?? [];
    if (flags.length === 0) return false;
    const normalized = core.normalizeLink(url);
    return normalized !== null && flags.some((flag) => flag.url === normalized);
}

/**
 * The card under a message with a link in it, once there is one to draw.
 *
 * Three states, and the middle one is the reason this exists. Polaris may
 * already know what the link is; it may never have looked, in which case this
 * asks and the card appears a moment later; or the site may have refused to
 * describe itself, which for most links means no card - but not for a video
 * Polaris knows how to play, which plays regardless of what the page said.
 *
 * Asking from here rather than waiting to be told is deliberate. A background
 * look-up finishes just after the conversation has reloaded, and nothing reloads
 * it again until somebody speaks - so the last message in a conversation, the
 * one actually being read, never got its card.
 */
function LinkArea({
    message,
    onOpenImage
}: {
    message: ChatMessageView;
    /** The conversation's viewer, which a card's picture opens in full size. */
    onOpenImage: (image: ViewedImage) => void;
}) {
    // The picture belongs to the message, so forwarding and reporting it from
    // the viewer act on the message, as they do for an attachment.
    const open = (image: OpenedLinkImage) =>
        onOpenImage({ ...image, messageId: message.id, forwardable: message.forwardable });
    const [found, setFound] = useState(message.preview);

    useEffect(() => {
        setFound(message.preview);
        if (!message.previewPending) return;

        // The card already on screen stays on screen while this runs. A stale
        // one is asked about too - a look that came back with nothing, or one
        // taken before Polaris knew to read the channel and the color - and
        // blanking it first would make a refresh look like a failure.
        let live = true;
        void polls.linkPreview(message.id, unlockProofFor(message.channelId)).then((result) => {
            if (live && result.preview) setFound(result.preview);
        });
        return () => {
            live = false;
        };
    }, [message.id, message.preview, message.previewPending]);

    // A flagged link is not given a card. The card opens the page in one press
    // and would be the way round the warning the link in the text carries.
    if (found)
        return isFlagged(message, found.url) ? null : (
            <LinkCard preview={found} onOpenImage={open} />
        );

    // Nothing came back, but this is something with a player. YouTube and its
    // like routinely refuse to describe themselves to anything that is not a
    // browser, and "the site said nothing" is no reason not to offer the video
    // somebody posted.
    if (message.link && embedFor(message.link) && !isFlagged(message, message.link)) {
        return (
            <LinkCard
                preview={{
                    id: "",
                    url: message.link,
                    target: null,
                    title: "",
                    author: "",
                    accent: null,
                    siteName: hostOf(message.link),
                    hasImage: false,
                    description: "",
                    steam: null
                }}
            />
        );
    }
    return null;
}

/** The site a link is on, for a card that has nothing else to say about it. */
function hostOf(address: string): string {
    try {
        return new URL(address).hostname.replace(/^www\./, "");
    } catch {
        return "";
    }
}

function DaySeparator({ iso }: { iso: string }) {
    const format = useDisplayFormat();
    return (
        <div className="flex items-center gap-3 px-4 pt-4">
            <span className="h-px flex-1 bg-border" />
            <span className="text-[0.6875rem] font-medium text-foreground-subtle">
                {format.date(iso)}
            </span>
            <span className="h-px flex-1 bg-border" />
        </div>
    );
}

function sameDay(left: string, right: string): boolean {
    return new Date(left).toDateString() === new Date(right).toDateString();
}

function withinWindow(left: string, right: string): boolean {
    return new Date(right).getTime() - new Date(left).getTime() < GROUP_WINDOW_MS;
}

/** A size somebody can read at a glance. */
/**
 * That this file is not the conversation's own.
 *
 * It lives in whoever sent it's Drive, so it is one thing a copy never is:
 * changeable. The owner can edit it and everybody then reads the new one under
 * the old sentence, or delete it and leave the message pointing at nothing. Two
 * words on the chip, because the alternative is a reader discovering it from a
 * download that fails.
 */
function DriveMark() {
    const t = useTranslations("chat");
    return (
        <span
            className="inline-flex shrink-0 items-center gap-1 text-muted-foreground"
            title={t("messageList.thisFileLivesInThe")}
        >
            <ProductMark app="drive" size={12} />
            {t("messageList.inDrive")}
        </span>
    );
}

function readableSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
