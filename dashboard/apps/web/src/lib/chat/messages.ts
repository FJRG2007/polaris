/**
 * What was said, and everything done to it afterwards.
 *
 * Reads are paged backwards from the newest, because that is the only direction
 * anybody reads a channel: you arrive at the bottom and go up. The page is
 * returned oldest-first anyway, so the caller renders it in order without
 * reversing a list on every frame.
 *
 * Authorization is `access.ts` and nothing else - every entry point resolves the
 * channel before it touches a message, including the ones that take a message id
 * rather than a channel id.
 */

import { AUTHOR_SELECT, authorNameOf } from "./author-name";
import {
    readComponents,
    storedComponents as checkedComponents,
    type MessageComponent,
    type MessageComponentInput
} from "./message-components";
import { viewOnceSpent } from "@/lib/chat/view-once";
import {
    inviteCards,
    groupInviteCards,
    type ChatInviteCard,
    type ChatGroupInviteCard
} from "./invite-cards";
import { prisma, Prisma } from "@polaris/db";
import { z } from "zod";
import { conversationSealed, sealedConversations } from "@/lib/chat/e2ee/sealed-conversation";
import * as core from "@polaris/core";
import { rateLimit } from "@/lib/rate-limit-service";
import { blockedBy } from "@/lib/blocks";
import { rulesForChannel } from "./rules";
import { mayStartThread } from "./thread-rules";
import { checkForumPost } from "./forum-rules";
import { directThreadsAllowed } from "./dm-threads";
import { appCommandIn, asksAnApp, commandIn } from "./chat-command";
import { requireAppsOn } from "./apps-off";
import { publishChatChange } from "./live";
import { nicknamesFor } from "@/lib/contact-names";
import { clearFriendNoticeAbout, clearFriendNoticesAbout } from "@/lib/friends-service";
import { referenceFromUrl } from "@/components/rich-text/references";
import {
    anyAbsolute,
    chatReferencesIn,
    polarisOrigin,
    resolveChatReferences,
    type ChatReferenceView
} from "./references";
import { pollsFor, type ChatPollView } from "./polls";
import { locationsFor, type ChatLocationView } from "./locations";
import { mentionsReader, readerTeams, sealedNamesReader } from "./notify";
import {
    noticeExcerpt,
    noticeParts,
    noticePeople,
    noticeString,
    type NoticePart
} from "./notice-text";
import { activityIdIn } from "./activity-card";
import { gameServerIdIn } from "./game-server-card";
import { forwardBlock } from "./private-invitation";
import { plainExcerpt } from "@/components/rich-text/excerpt";
import { announceRoomMention, refuseRoomMention } from "./room-mentions";
import { requireNotSpam, requireRoomMentionAllowed } from "./spam-guard";
import { allowedBy, maySee, receiptsAmong } from "@/lib/privacy-service";
import * as groupReceipts from "./group-receipts";
import * as delivered from "./delivered";
import * as order from "./search";
import { channelMentions, isBlankMarkdown } from "@/components/rich-text/markdown";
import { discardAttachments, isInlineImage, type StoredAttachment } from "./attachments";
import { confineCustomEmoji, reactionEmoji } from "./custom-emoji";
import { knownPreviews, unfurl, type KnownPreview, type LinkPreviewView } from "./link-preview";
import {
    instancePreviewsAllowed,
    previewAllowed,
    previewsWithheld,
    type PreviewSubject
} from "./link-preview-policy";
import { checkLinksLater, flaggedLinksFor, type FlaggedLink } from "./link-safety";
import {
    ChatAccessError,
    ChatRuleError,
    reachableChannelIds,
    reachableChannels,
    requireChannel,
    requirePostable,
    type ChannelAccess,
    type ChatActor,
    type ChatErrorText,
    type ReachableChannel
} from "./access";
import { spokenEditWindow, spokenWait } from "./durations";
import { ageClearedWhere, requireAgeCleared } from "./age-gate";
import { MAX_REREAD } from "./reread-limit";
import * as history from "./history-visibility";
import { isEphemeral, seenByClause } from "./ephemeral";
import { webhookFace } from "./webhook-face";
import { chatPrivacyIn, chatPrivacyOf, expiryForChannel } from "./vanish";
import { hasDirectRules } from "./vanish-rules";
import { isShielded, shieldedAmong } from "./advanced-privacy";
import { autoLoadAuthors } from "./auto-download";
import { keepStates } from "./keep";
import { concealedFor, requireUnlocked, unhideOnMessage } from "./chat-lock";

/** One message, with everything the list needs to draw it. */
export interface ChatMessageView {
    readonly id: string;
    readonly channelId: string;
    readonly authorId: string | null;
    /** Null when the account is gone. The message stays; the name does not. */
    readonly authorName: string | null;
    /** Posted by something outside Polaris through one of the channel's
     *  webhooks, rather than by a person - drawn with an APP badge, as Discord
     *  does, because the name on it is whatever the sender chose. */
    readonly fromWebhook?: boolean;
    /** A copy published from an announcement channel this one follows. */
    readonly published?: boolean;
    /** Where that copy came from, for its link back to the original. */
    readonly publishedFrom?: { readonly channelId: string; readonly messageId: string };
    /** The picture a webhook message is drawn with - see `webhookFace`. */
    readonly webhookAvatar?: string;
    /** Written by an assistant answering a mention - "polar" - and drawn with
     *  its mark and an AI badge, never as a person. */
    readonly fromAgent?: string;
    /** Buttons and forms under a message Polar or an app wrote. Absent for nearly all. */
    readonly components?: readonly MessageComponent[];
    /** Seen only by the people it was for ("Only you can see this"), never by
     *  the rest of the conversation - see `ephemeral`. */
    readonly ephemeral?: boolean;
    /** Sealed end to end: `body` is empty here and the reader's device opens
     *  the content (`useOpenedSealed`, docs/chat-e2ee-mls.md). */
    readonly sealed?: boolean;
    /** When a sealed row was last edited, so a device that opened the earlier
     *  version opens it again. Absent on a plain row, which carries its text. */
    readonly sealedEditedAt?: string;
    /** A sealed row this device tried and could not open (not one waiting for
     *  its key): set on the device only (`withOpened`), never by the server. */
    readonly sealedUnopened?: boolean;
    /** A sealed row whose seal says it was passed on from another message (a sealed forward):
     *  set by the reader's page from the opened content, never by the server. */
    readonly sealedForwarded?: boolean;
    /** A sealed row whose link may be drawn: previews are on for its conversation and author. */
    readonly sealedPreviews?: boolean;
    /** Drawn with a change this device has not sent yet (an edit, a reaction,
     *  a delete): set on the device only (`withChanges`), never by the server. */
    readonly changeWaiting?: boolean;
    readonly kind: core.ChatMessageKind;
    /** Empty for a deleted message - the tombstone carries no text. */
    readonly body: string;
    /** A line Polaris wrote ("You added Grace"), in pieces, so each person it
     *  names can be pressed like a mention. Only on a system message. */
    readonly notice?: readonly NoticePart[];
    readonly parentId: string | null;
    readonly replyCount: number;
    readonly lastReplyAt: string | null;
    readonly edited: boolean;
    /**
     * Sent through live translation: the language it was typed in and the one
     * it went out in. `original` - the words as typed - only on the author's
     * own copy; everybody else is told it was translated, never what was typed.
     */
    readonly translated?: {
        readonly from: string | null;
        readonly to: string;
        readonly original?: string;
    };
    readonly deleted: boolean;
    /** When it disappears (disappearing messages), absent for never. The screen
     *  takes it out at this moment; the server stops serving it then too. */
    readonly expiresAt?: string;
    /** Keep in chat (`keep.ts`): whether somebody keeps this disappearing
     *  message, whether this reader does, and whether they may. Absent on a
     *  message that never disappears. */
    readonly keep?: {
        readonly kept: boolean;
        readonly keptByMe: boolean;
        readonly mayKeep: boolean;
    };
    /** Whether its author lets it be kept. Absent means yes. */
    readonly keepable?: boolean;
    readonly reactions: readonly ChatReactionView[];
    /**
     * Reacted to with sealed sets (a sealed conversation): `reactions` counts
     * only what was put on in the clear before, and the browser adds the sets
     * it opens (`sealed-reactions.ts`).
     */
    readonly sealedReactions?: boolean;
    readonly attachments: readonly ChatAttachmentView[];
    /**
     * The question under this message, when it is a poll.
     *
     * Null for everything else, which is what the list reads to decide whether
     * to draw a card at all. The question itself is the body above it rather
     * than a field here - see `polls.ts` - so a poll needs no special case in
     * search, in a quote, in a forward or in the rail's preview.
     */
    readonly poll: ChatPollView | null;
    /** The place under this message, when it is a location. Null otherwise. */
    readonly location?: ChatLocationView | null;
    /** The message this one answers or forwards, already resolved to what the
     *  quote line needs. Null when it stands alone, and present-but-gone when
     *  the original was deleted - which is a different thing to say. */
    readonly quote: ChatQuoteView | null;
    /** Whether this reader kept it. Private to them - starring is a bookmark,
     *  not a signal to the room. */
    readonly starred: boolean;
    /**
     * Whether this reader has blocked whoever wrote it.
     *
     * The message is still carried rather than dropped, and the list draws it
     * folded away with a way to look. Two reasons it is not simply left out: a
     * conversation with holes in it reads as a bug rather than as a decision,
     * and the replies underneath one would be answering nothing.
     *
     * Only ever the reader's own decision. A block set by the author against
     * this reader changes nothing here - what they wrote is still what they
     * wrote, and hiding it would tell the reader something they were not told.
     */
    readonly blocked: boolean;
    /**
     * Whether this message names this reader - them, a team of theirs, or the
     * room.
     *
     * Per reader, like `starred` and `blocked` above, and for the same reason:
     * everybody else sees an ordinary message with an ordinary mention in it,
     * because to them that is what it is. The one person named sees it marked, so
     * that scrolling back through a busy room they can find the thing that was
     * actually addressed to them.
     *
     * Decided here rather than in the browser so it agrees with the notification
     * that was - or was not - sent about the same message. Two answers to "does
     * this name me" is how a room ends up highlighting what it did not tell
     * anybody about.
     */
    readonly mentionsYou: boolean;
    /**
     * What this message points at inside Polaris, resolved for this reader.
     *
     * Carried rather than looked up by the screen for the reason every other
     * per-reader field here is: a page of messages is one resolution, and a
     * component asking per chip would be a request per name. Resolved on every
     * read rather than stored on the message, because what a reference is - the
     * conversation's name, whether this reader may see it - is a fact about now
     * and not about when somebody pasted it.
     */
    readonly references: readonly ChatReferenceView[];
    /** The invitation links in it, each drawn as a card under the message. */
    readonly invites: readonly ChatInviteCard[];
    /** The group invitations in it, each drawn as a card with Join and Decline. */
    readonly groupInvites?: readonly ChatGroupInviteCard[];
    /**
     * Whether this reader may send it into another conversation.
     *
     * The author's own setting, resolved for this reader. Carried on the message
     * rather than asked when the menu opens, because a menu that offers Forward
     * and then refuses is worse than one that does not offer it - and the answer
     * is per author, so a page of messages is a page of different answers.
     */
    readonly forwardable: boolean;
    /** Advanced chat privacy is on in its conversation: its files are shown,
     *  never offered as downloads. The attachment route refuses them by the
     *  same stored value. Absent is off. */
    readonly shielded?: boolean;
    /** False when this reader chose not to have its pictures load on their own
     *  (`auto-download.ts`): they wait behind a button. Absent is true. */
    readonly autoLoad?: boolean;
    /** The first web address in it, whatever came of looking it up. The list
     *  needs it even when nothing did: a video Polaris knows how to play still
     *  plays when the site refused to describe itself. */
    readonly link: string | null;
    /** What that link turned out to be, when Polaris has already looked. */
    readonly preview: LinkPreviewView | null;
    /** True when nobody has looked yet, which is the screen's cue to ask. A card
     *  that waited for a background job to finish and then for something else to
     *  wake the screen was a card that never appeared. */
    readonly previewPending: boolean;
    /** The links in it that a reputation service flagged, normalized with
     *  `core.normalizeLink`. Empty when none were, or none were checked: the
     *  screen warns on what is here and never calls a link safe. */
    readonly flaggedLinks: readonly FlaggedLink[];
    /**
     * How far this message got, for the ticks under it.
     *
     * Only on your own messages, only in a one-to-one conversation, and only
     * when both people's settings allow it - null everywhere else, which is what
     * tells the list to draw nothing rather than to draw "sent".
     */
    readonly receipt: core.MessageReceipt | null;
    readonly createdAt: string;
}

/** One file on a message. The bytes are fetched by their own route, which
 *  authorizes the channel before it reads anything. */
export interface ChatAttachmentView {
    readonly id: string;
    readonly name: string;
    readonly size: number;
    readonly contentType: string;
    /** Whether the list may draw it rather than link to it. */
    readonly inline: boolean;
    /** How long it plays for, for the player to say so before a byte of it has
     *  been fetched. Null for anything nobody measured. */
    readonly durationMs: number | null;
    /** Its shape, one digit a bar, drawn under the play button. */
    readonly waveform: string | null;
    /** Whether there is a still to draw before anybody plays it. Not the still
     *  itself: it is fetched by its own route, like the file. */
    readonly hasPoster: boolean;
    /** Sealed in the sender's browser: its name, type and bytes open only with the key in its message's seal (`sealed-files.ts`). */
    readonly sealed?: boolean;
    /** A sealed file opened on this page: the object URL its clear bytes are drawn from (set by the reader's page, never by the server). */
    readonly openedUrl?: string;
    /** A sealed video's still, taken on this page from its opened bytes (never by the server). */
    readonly openedPosterUrl?: string;
    /** Its pixel size and blurred stand-in, measured by the sender, so the
     *  bubble has its final size before the bytes come - see
     *  `lib/chat/media-shape`. Null for files sent before they were kept. */
    readonly width: number | null;
    readonly height: number | null;
    readonly thumbhash: string | null;
    /** Sent covered, to be uncovered by whoever wants to see it. */
    readonly spoiler: boolean;
    /**
     * Whether it lives in the sender's own Drive rather than in this
     * conversation.
     *
     * Said out loud on the file, because it is a different promise: the owner can
     * change it or take it away, and then the message is pointing at something
     * else or at nothing. A copy cannot do either, and somebody reading a
     * conversation is entitled to know which of the two they are looking at.
     */
    readonly borrowed: boolean;
    /**
     * Sent to be seen once, on a phone (`lib/chat/view-once`). Absent for every
     * ordinary file. A browser draws a closed card and never the file: the
     * bytes and the still are refused to it.
     */
    readonly viewOnce?: {
        /** Seconds on screen; null is until it is closed. */
        readonly seconds: number | null;
        /** Where the sender's phone said it came from; null when not said. */
        readonly captured: "camera" | "gallery" | null;
        /** Whether this reader has opened it. */
        readonly opened: boolean;
        /** How many people have, for the sender. */
        readonly openedCount: number;
        /** Whether its bytes are gone: everyone had their look, or it waited too long. */
        readonly gone: boolean;
    };
}

/** The message a reply or a forward stands on, as the quote line draws it. */
export interface ChatQuoteView {
    readonly id: string;
    /** Where the quoted message lives. A reply's is always this conversation; a
     *  forward's is usually another, which is what pressing the quote travels to.
     *  Null when the message is gone and nothing is known about it, or when it
     *  lives in a conversation the reader cannot open. */
    readonly channelId: string | null;
    readonly authorName: string | null;
    /**
     * Who wrote the quoted message, so pressing their name opens their card -
     * only for a reply, whose author was in this conversation, about a message
     * still here and written by a person. Absent for a forward: its author may
     * never have been in this conversation, and the card is asked through it.
     */
    readonly authorId?: string;
    /** Trimmed to a line: a quote that repeats a paragraph is the paragraph
     *  twice. */
    readonly excerpt: string;
    readonly deleted: boolean;
    /** True for a forward, false for a reply. The two read differently and are
     *  placed differently, and this is what decides which. */
    readonly forwarded: boolean;
    /** The quoted message is sealed: its words are not in `excerpt` (the server
     *  cannot read them) and the reader's page fills them from what it opened. */
    readonly sealed?: true;
    /** The quoted message is a line Polaris wrote - a call ended, somebody
     *  joined. It has no author to name, and the excerpt is the sentence as this
     *  reader reads it. Absent on anything a person wrote. */
    readonly notice?: true;
}

/** How much of the quoted message the line carries. */
const QUOTE_LENGTH = 160;

/** Said when somebody answers a message that has been taken back. One sentence
 *  for the reply, the thread and the forward, because it is one situation. */
const GONE: ChatErrorText = { key: "errors.messageDeleted" };

/** One emoji on a message, already counted. */
export interface ChatReactionView {
    readonly emoji: string;
    readonly count: number;
    /** Whether the reader is one of them, which is what the pressed state is. */
    readonly mine: boolean;
}

/** A page of a conversation. */
export interface ChatPage {
    readonly messages: readonly ChatMessageView[];
    /** The cursor for the page above this one, or null at the top of the
     *  channel. An id rather than a timestamp: two messages can share a
     *  millisecond, and a timestamp cursor would skip one of them. */
    readonly olderThan: string | null;
}

/** A page of what was said after something, for reading downwards. */
export interface ChatNewerPage {
    readonly messages: readonly ChatMessageView[];
    /** The cursor for the page below this one, or null when this reaches the
     *  live end of the conversation. */
    readonly newerThan: string | null;
}

/** How many messages one page holds. A screenful and a bit, so scrolling up
 *  fetches before it runs out rather than after. */
const PAGE = 50;

/**
 * The age gate and the chat lock, both checked, and both before anything is
 * answered: run side by side, but a refusal is the one the age gate gives when
 * both refuse, as it was when they ran one after the other.
 */
async function mayRead(actor: ChatActor, channelId: string, proof?: string | null): Promise<void> {
    const [age, lock] = await Promise.allSettled([
        requireAgeCleared(actor, channelId),
        requireUnlocked(actor, channelId, proof)
    ]);
    if (age.status === "rejected") throw age.reason;
    if (lock.status === "rejected") throw lock.reason;
}

/**
 * A page of a channel, newest last.
 *
 * `before` walks upwards: pass the id of the oldest message currently drawn.
 * Thread replies are left out of the channel - they belong under their root,
 * which the root's own reply count points at.
 */
export async function readChannel(
    actor: ChatActor,
    channelId: string,
    before?: string,
    /** The unlock proof, for a conversation behind the reader's chat lock. */
    proof?: string | null
): Promise<ChatPage> {
    const access = await requireChannel(actor, channelId);
    // The rest of what a read needs, asked at once rather than one round trip
    // after another: each was its own wait in front of every page, and loading
    // the page above stacked all of them on every scroll.
    const [, floor, cursor] = await Promise.all([
        mayRead(actor, channelId, proof),
        history.readableSince(actor, channelId),
        before
            ? prisma.chatMessage.findFirst({
                  where: { id: before, channelId },
                  select: { createdAt: true, id: true }
              })
            : Promise.resolve(null)
    ]);
    // Only the newest page moves the delivery mark - an older one is somebody
    // scrolling a conversation whose newest page this client already has -
    // and only once every check above has passed.
    if (!before) await markDelivered(actor, access);

    // Ordered by the id after the instant, and walked past both, so two
    // messages sent in one millisecond on either side of a page edge are each
    // drawn once rather than one of them skipped.
    const rows = await prisma.chatMessage.findMany({
        where: {
            channelId,
            parentId: null,
            AND: [
                history.sinceClause(floor, actor.id),
                ...(cursor ? [order.olderThan(cursor)] : [])
            ]
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: PAGE + 1,
        select: MESSAGE_SELECT
    });

    const page = rows.slice(0, PAGE).reverse();
    return {
        messages: await decorateMessages(actor, page),
        olderThan: rows.length > PAGE ? (page[0]?.id ?? null) : null
    };
}

/**
 * A thread: its root and every reply, oldest first.
 *
 * Not paged. A thread that needs paging is a channel somebody started in the
 * wrong place, and the honest fix for that is moving it rather than teaching
 * this to scroll.
 */
export async function readThread(
    actor: ChatActor,
    messageId: string,
    proof?: string | null
): Promise<readonly ChatMessageView[]> {
    const root = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: { id: true, channelId: true, parentId: true }
    });
    if (!root) return [];
    await requireChannel(actor, root.channelId);
    await requireAgeCleared(actor, root.channelId);
    await requireUnlocked(actor, root.channelId, proof);
    const floor = await history.readableSince(actor, root.channelId);

    // A reply passed in place of the root opens the thread it is in, which is
    // what somebody clicking a reply in a search result means.
    // The head is checked whether or not there is a floor: a root that expired
    // or that this reader deleted for themselves takes its thread with it.
    const rootId = root.parentId ?? root.id;
    const head = await prisma.chatMessage.findFirst({
        where: { id: rootId, AND: [history.notHiddenClause(actor.id)] },
        select: { createdAt: true, expiresAt: true }
    });
    if (!head || !history.isReadable(floor, head.createdAt, head.expiresAt)) return [];
    const rows = await prisma.chatMessage.findMany({
        where: {
            OR: [{ id: rootId }, { parentId: rootId }],
            AND: [history.sinceClause(floor, actor.id)]
        },
        orderBy: { createdAt: "asc" },
        select: MESSAGE_SELECT
    });
    return decorateMessages(actor, rows);
}

/**
 * The page below the newest message on screen: what has been said since, for a
 * screen catching up after a frame - and for one scrolling back down out of the
 * history it walked up into.
 *
 * `newerThan` is the mirror of `olderThan`: the id to ask from next when there
 * is more below, null once the reader is holding the live end of the
 * conversation. Both exist so a screen can keep a window over a long channel
 * rather than the whole of it.
 */
export async function readSince(
    actor: ChatActor,
    channelId: string,
    afterId: string | null,
    proof?: string | null
): Promise<ChatNewerPage> {
    const access = await requireChannel(actor, channelId);
    await requireAgeCleared(actor, channelId);
    await requireUnlocked(actor, channelId, proof);
    await markDelivered(actor, access);
    const cursor = afterId
        ? await prisma.chatMessage.findFirst({
              where: { id: afterId, channelId },
              select: { createdAt: true, id: true }
          })
        : null;
    if (afterId && !cursor) return { messages: [], newerThan: afterId };
    const floor = await history.readableSince(actor, channelId);

    const rows = await prisma.chatMessage.findMany({
        where: {
            channelId,
            parentId: null,
            AND: [
                history.sinceClause(floor, actor.id),
                ...(cursor ? [order.newerThan(cursor)] : [])
            ]
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: PAGE + 1,
        select: MESSAGE_SELECT
    });

    const page = rows.slice(0, PAGE);
    return {
        messages: await decorateMessages(actor, page),
        newerThan: rows.length > PAGE ? (page[page.length - 1]?.id ?? null) : null
    };
}

/** Why a link to a message has nothing to land on. `reply` is not a refusal:
 *  the message lives under the root of a thread, which is where it opens. */
export type ChatMissingReason = "reply" | "deleted" | "unreadable" | "missing";

/** The window around one message, or why there is none. */
export type ChatAroundPage =
    | {
          readonly found: true;
          readonly messages: readonly ChatMessageView[];
          /** The same cursors as `ChatPage.olderThan` and `ChatNewerPage.newerThan`. */
          readonly olderThan: string | null;
          readonly newerThan: string | null;
      }
    | { readonly found: false; readonly reason: ChatMissingReason };

/** How many messages either side of the target the window around it holds. */
const AROUND = PAGE / 2;

/**
 * The page of a channel centered on one message, for a link that points at it.
 *
 * However old the message is, this is one bounded read either side of it rather
 * than a walk back through every page in between - which is what made a link to
 * last year's message answer that it could not be reached. The cursors it hands
 * back are the ones the list already scrolls by, so the screen carries on in
 * both directions from wherever it landed.
 *
 * The same checks as the page read, asked first: nothing about a message is
 * told to somebody who cannot open the conversation it would be in. After that
 * the answer says why there is no message to land on, so the screen can say it
 * in words: deleted, from before this reader could read along, or not there.
 */
export async function readAround(
    actor: ChatActor,
    channelId: string,
    messageId: string,
    proof?: string | null
): Promise<ChatAroundPage> {
    try {
        await requireChannel(actor, channelId);
    } catch (error) {
        if (error instanceof ChatAccessError) return { found: false, reason: "unreadable" };
        throw error;
    }
    await requireAgeCleared(actor, channelId);
    await requireUnlocked(actor, channelId, proof);

    // Asked inside this conversation only, so an id from elsewhere says nothing
    // about where it does live.
    const target = await prisma.chatMessage.findFirst({
        where: { id: messageId, channelId, AND: [seenByClause(actor.id)] },
        select: { id: true, parentId: true, createdAt: true, expiresAt: true }
    });
    if (!target) return { found: false, reason: "missing" };
    const floor = await history.readableSince(actor, channelId);
    if (floor && target.createdAt.getTime() < floor.getTime())
        return { found: false, reason: "unreadable" };
    if (target.expiresAt && target.expiresAt.getTime() <= Date.now())
        return { found: false, reason: "deleted" };
    const hidden = await prisma.chatMessage.findFirst({
        where: { id: messageId, hiddenFor: { some: { userId: actor.id } } },
        select: { id: true }
    });
    if (hidden) return { found: false, reason: "deleted" };
    if (target.parentId) return { found: false, reason: "reply" };

    const readable = history.sinceClause(floor, actor.id);
    const [above, below, own] = await Promise.all([
        prisma.chatMessage.findMany({
            where: { channelId, parentId: null, AND: [readable, order.olderThan(target)] },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: AROUND + 1,
            select: MESSAGE_SELECT
        }),
        prisma.chatMessage.findMany({
            where: { channelId, parentId: null, AND: [readable, order.newerThan(target)] },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: AROUND + 1,
            select: MESSAGE_SELECT
        }),
        prisma.chatMessage.findUnique({ where: { id: messageId }, select: MESSAGE_SELECT })
    ]);
    if (!own) return { found: false, reason: "deleted" };
    const older = above.slice(0, AROUND).reverse();
    const newer = below.slice(0, AROUND);
    return {
        found: true,
        messages: await decorateMessages(actor, [...older, own, ...newer]),
        olderThan: above.length > AROUND ? (older[0]?.id ?? null) : null,
        newerThan: below.length > AROUND ? (newer[newer.length - 1]?.id ?? null) : null
    };
}

/**
 * The messages a screen already holds, read again after the live channel said
 * they changed in place - an edit, a reaction, a deletion.
 *
 * Only the ones still in the conversation's own list come back; an id that is
 * not returned is a message that is gone, which is how a screen learns to take
 * one out without trace. Same access and age checks as the page that drew
 * them, and the ids are asked for inside this conversation only, so naming one
 * from elsewhere returns nothing.
 */
export async function readChanged(
    actor: ChatActor,
    channelId: string,
    messageIds: readonly string[],
    proof?: string | null
): Promise<ChatMessageView[]> {
    await requireChannel(actor, channelId);
    await requireAgeCleared(actor, channelId);
    await requireUnlocked(actor, channelId, proof);
    const ids = [...new Set(messageIds)].slice(0, MAX_REREAD);
    if (ids.length === 0) return [];
    const rows = await prisma.chatMessage.findMany({
        where: {
            channelId,
            parentId: null,
            id: { in: ids },
            AND: [history.sinceClause(await history.readableSince(actor, channelId), actor.id)]
        },
        orderBy: { createdAt: "asc" },
        select: MESSAGE_SELECT
    });
    return decorateMessages(actor, rows);
}

/**
 * Say something.
 *
 * The channel's `lastMessageAt` and, for a reply, the root's reply count are
 * written in the same transaction as the message: they are how the rail orders
 * conversations and how a thread announces itself, and a message that landed
 * without them would be a message nobody is shown.
 */
/**
 * Post a message. A send that carries a device key it already sent is answered
 * with the message stored the first time - before any check, and again if two
 * repeats race to the unique index - so a retry after a lost answer never posts
 * twice.
 */
export async function send(...args: Parameters<typeof sendUnguarded>): Promise<string> {
    const [actor, input] = args;
    const earlier = (): Promise<string | null> =>
        input.clientKey
            ? prisma.chatMessage
                  .findFirst({
                      where: { authorId: actor.id, clientKey: input.clientKey },
                      select: { id: true }
                  })
                  .then((row) => row?.id ?? null)
            : Promise.resolve(null);
    const already = await earlier();
    if (already) return already;
    try {
        return await sendUnguarded(...args);
    } catch (error) {
        // By its code rather than its class, which a mocked client does not carry.
        const duplicate = (error as { code?: unknown } | null)?.code === "P2002";
        if (input.clientKey && duplicate) {
            const raced = await earlier();
            if (raced) return raced;
        }
        throw error;
    }
}

/** The `ChatMessage` columns of a sealed message (see the schema). */
export interface SealedColumns {
    readonly e2eeCiphertext: Uint8Array<ArrayBuffer>;
    readonly e2eeEpoch: bigint;
    readonly e2eeSenderLeaf: number;
    readonly e2eeDevice: string;
    readonly e2eeSignature: Uint8Array<ArrayBuffer>;
    readonly e2eeSignatureKey: Uint8Array<ArrayBuffer>;
}

async function sendUnguarded(
    actor: ChatActor,
    input: core.ChatSendInput,
    /** Files already written to storage, to be tied to the message in the same
     *  transaction. A message that landed without its attachments would be a
     *  message nobody could make sense of. */
    attachments: readonly StoredAttachment[] = [],
    /** The message this one answers, or the one being forwarded. */
    quote: { readonly messageId: string; readonly forwarded: boolean } | null = null,
    /**
     * The answers, when what is being sent is a poll.
     *
     * Written in the same transaction as the message, for the same reason the
     * attachments are: a poll that landed without its answers would be a
     * question nobody in the room could do anything with. The question itself is
     * the body, so nothing else here has to know a poll from a line of text.
     */
    poll: {
        readonly options: readonly string[];
        readonly multiple: boolean;
        readonly hideResults: boolean;
        /** Absent means anonymous, the choice that publishes nothing. */
        readonly anonymous?: boolean;
        readonly closesAt: Date | null;
    } | null = null,
    /**
     * The place, when what is being sent is a location. Written in the same
     * transaction as the message, like a poll's answers. The body is the note
     * that goes with it, and may be empty.
     */
    location: {
        readonly mode: core.ChatLocationMode;
        readonly latitude: number | null;
        readonly longitude: number | null;
        readonly accuracy: number | null;
        readonly placeName: string | null;
        readonly address: string | null;
        readonly liveUntil: Date | null;
    } | null = null,
    /**
     * The title and tags, when this message opens a post in a forum. The post
     * row is written in the same transaction as its first message, so a post
     * never exists without the thread it heads.
     */
    forumPost: core.ChatForumPostFields | null = null,
    /**
     * The sealed content, when the message is end to end encrypted
     * (`lib/chat/e2ee/sealed-messages`): stored beside an empty body, which
     * is all the server ever sees of it.
     */
    sealed: SealedColumns | null = null,
    /**
     * What is drawn under the message (see `message-components`), written in the
     * same transaction so a reader never gets the message without it. A sealed
     * conversation takes none: the server would be holding its content in clear.
     */
    components: readonly MessageComponentInput[] = []
): Promise<string> {
    const access = await requirePostable(actor, input.channelId);
    const withComponents = checkedComponents(components);
    if (sealed && withComponents.length) throw new ChatRuleError({ key: "errors.sealedOnly" });
    if (!sealed) await refusePlainIfSealed(input.channelId);
    // A space's emoji only inside that space: anything else the text names is
    // written down as its name - see `confineCustomEmoji`.
    input = { ...input, body: await confineCustomEmoji(input.body, access.spaceId) };
    await requireSendable(actor, access, input.body);
    await refuseRoomMention(actor, access, input.body);
    // `/polar`, `/task` or `@polar` where apps are off (sealed, advanced chat
    // privacy): refused rather than stored for nobody to answer.
    if (asksAnApp(input.body)) await requireAppsOn(input.channelId);
    await refuseIfBlocked(actor, access);

    // Nothing but whitespace, whatever punctuation it serialized into. The
    // schema refuses an empty string and the composer refuses a blank one, and
    // this is the same question asked of the written text: a few spaces and some
    // shift-enters come out of the editor as a lone backslash, which is a
    // message that passes both and reads as a mistake to the whole room.
    //
    // A forward is the exception, and it was a bug: the message being passed on
    // is the content, the note on top is optional and says so on the dialog -
    // and this refused every forward somebody sent without typing one.
    if (
        attachments.length === 0 &&
        !quote?.forwarded &&
        !location &&
        !sealed &&
        isBlankMarkdown(input.body)
    ) {
        throw new ChatRuleError({ key: "errors.bodyRequired" });
    }

    if (input.parentId) {
        const parent = await prisma.chatMessage.findUnique({
            where: { id: input.parentId },
            select: {
                channelId: true,
                parentId: true,
                deletedAt: true,
                audience: true,
                replyCount: true
            }
        });
        // An ephemeral answer is one reader's: nobody starts a thread under it.
        if (!parent || parent.channelId !== input.channelId || isEphemeral(parent.audience)) {
            throw new ChatAccessError({ key: "errors.messageNotInConversation" });
        }
        if (parent.deletedAt) throw new ChatRuleError(GONE);
        // A reply inside a thread, or under a message that already has replies,
        // joins a thread that exists; only starting one is the switch's to refuse.
        // The setting is read only where it can matter: a channel in a space
        // always may.
        if (
            !parent.parentId &&
            hasDirectRules(access) &&
            !mayStartThread(access, await directThreadsAllowed(), parent.replyCount)
        ) {
            throw new ChatRuleError({ key: "errors.directThreadsOff" });
        }
        // Threads are one level. A reply to a reply joins the same thread rather
        // than starting a second one nobody would find.
        input = { ...input, parentId: parent.parentId ?? input.parentId };
    }

    // Resolved before the write and only when it is real: a reply pointing at a
    // message in another conversation would let somebody quote a room they
    // cannot read into one they can.
    let quoted: string | null = null;
    if (quote) {
        const original = await prisma.chatMessage.findUnique({
            where: { id: quote.messageId },
            select: { channelId: true, deletedAt: true, audience: true }
        });
        // Nor quotes it into the room, or forwards it out of it.
        if (original && isEphemeral(original.audience)) throw new ChatRuleError(GONE);
        // Answering something that is no longer there. The menus already hide
        // both actions on a deleted message, so this is the case they cannot
        // cover: the message was taken back while somebody had the reply box
        // open, or the forward dialog, and what would land is a quote of a
        // tombstone - a line reading "message deleted" above a reply to nothing.
        //
        // Only for a NEW one. A reply written before the original was deleted
        // keeps its quote and keeps saying "message deleted", which is what makes
        // the rest of the conversation readable.
        if (original?.deletedAt) throw new ChatRuleError(GONE);
        if (original) {
            // A forward is the one case where the two differ on purpose: it
            // carries a message out of where it was said. The reader is proved
            // against the source before it moves.
            if (original.channelId === input.channelId) {
                await history.requireReadable(actor, original.channelId, quote.messageId);
                quoted = quote.messageId;
            } else if (quote.forwarded) {
                await requireChannel(actor, original.channelId);
                await history.requireReadable(actor, original.channelId, quote.messageId);
                // Advanced chat privacy: nothing leaves the conversation.
                if (await isShielded(original.channelId)) {
                    throw new ChatRuleError({ key: "errors.privateChatNoForward" });
                }
                quoted = quote.messageId;
            }
        }
    }

    // A forum is a list of posts: everything said in it opens a post or
    // answers inside one.
    if (forumPost) {
        // A sealed file's type is inside the seal: the sender's browser held it to the media rule.
        const contentTypes = sealed ? [] : attachments.map((file) => file.contentType);
        await checkForumPost(
            input.channelId,
            access.kind,
            input.parentId,
            forumPost,
            contentTypes,
            sealed ? attachments.length : 0
        );
    } else if (core.isForumKind(access.kind) && !input.parentId) {
        throw new ChatRuleError({ key: "errors.forum.postsOnly" });
    }

    // Stamped once, from the timer in force now: changing it later never moves
    // a message already sent.
    const expiresAt = hasDirectRules(access)
        ? await expiryForChannel(input.channelId, new Date())
        : null;
    const id = await prisma.$transaction(async (tx) => {
        const message = await tx.chatMessage.create({
            data: {
                channelId: input.channelId,
                authorId: actor.id,
                ...(input.clientKey ? { clientKey: input.clientKey } : {}),
                ...(expiresAt ? { expiresAt } : {}),
                kind: poll ? "poll" : location ? "location" : "text",
                body: input.body,
                parentId: input.parentId ?? null,
                replyToId: quoted,
                forwarded: quoted !== null && (quote?.forwarded ?? false),
                ...(input.translation ? { translation: input.translation } : {}),
                ...(attachments.length
                    ? {
                          attachments: {
                              createMany: { data: attachments.map((file) => ({ ...file })) }
                          }
                      }
                    : {}),
                ...(poll
                    ? {
                          poll: {
                              create: {
                                  multiple: poll.multiple,
                                  hideResults: poll.hideResults,
                                  anonymous: poll.anonymous ?? true,
                                  closesAt: poll.closesAt,
                                  options: {
                                      createMany: {
                                          data: poll.options.map((text, position) => ({
                                              text,
                                              position
                                          }))
                                      }
                                  }
                              }
                          }
                      }
                    : {}),
                ...(location ? { location: { create: { ...location } } } : {}),
                ...(withComponents.length ? { components: withComponents } : {}),
                ...(sealed ?? {})
            },
            select: { id: true, createdAt: true }
        });
        await tx.chatChannel.update({
            where: { id: input.channelId },
            data: { lastMessageAt: message.createdAt }
        });
        if (input.parentId) {
            await tx.chatMessage.update({
                where: { id: input.parentId },
                data: { replyCount: { increment: 1 }, lastReplyAt: message.createdAt }
            });
            // What sorts a forum's list by latest activity.
            if (core.isForumKind(access.kind)) {
                await tx.chatForumPost.updateMany({
                    where: { rootMessageId: input.parentId },
                    data: { lastActivityAt: message.createdAt }
                });
            }
        }
        if (forumPost) {
            await tx.chatForumPost.create({
                data: {
                    channelId: input.channelId,
                    rootMessageId: message.id,
                    title: forumPost.title,
                    tagIds: [...new Set(forumPost.tagIds)],
                    createdAt: message.createdAt,
                    lastActivityAt: message.createdAt
                }
            });
        }
        // A hidden conversation comes back with a new message, unless muted.
        await unhideOnMessage(tx, input.channelId, actor.id, message.createdAt);
        // Answering a message request is accepting it (row 17): it joins the
        // rail and rings like any other conversation from here on.
        await tx.chatChannelMember.updateMany({
            where: { channelId: input.channelId, userId: actor.id, requestedAt: { not: null } },
            data: { requestedAt: null, muted: false }
        });
        // Posting is reading: the sender is caught up by definition, and without
        // this their own message would light their own badge.
        await tx.chatChannelMember.upsert({
            where: { channelId_userId: { channelId: input.channelId, userId: actor.id } },
            update: {
                lastReadMessageId: message.id,
                lastReadAt: message.createdAt,
                lastSeenAt: message.createdAt
            },
            create: {
                channelId: input.channelId,
                userId: actor.id,
                lastReadMessageId: message.id,
                lastReadAt: message.createdAt,
                lastSeenAt: message.createdAt
            }
        });
        return message.id;
    });

    publishChatChange({ channelId: input.channelId, kind: "posted", actorId: actor.id });

    unfurlLater(input.body, { id, channelId: input.channelId, authorId: actor.id });
    checkLinksLater(id);
    // Not awaited, and never allowed to fail the send: a message going out
    // matters more than the notification about it.
    void announceRoomMention(input.channelId, actor.id, input.body, id).catch(() => undefined);
    // `@polar`, or a reply to one of Polar's messages, asks Polar, which answers
    // in the conversation - see `polar-mention`. Loaded only for a message that
    // may ask it.
    // `@<agent name>` asks an always-on agent the same way.
    if (input.body.includes("@") || quoted) {
        void import("./polar-mention")
            .then((polar) =>
                polar.answerPolarLater({
                    channelId: input.channelId,
                    messageId: id,
                    authorId: actor.id,
                    parentId: input.parentId ?? null,
                    body: input.body,
                    replyToId: quoted
                })
            )
            .catch((error: unknown) => console.error("chat: Polar could not be asked:", error));
    }
    // Into the game, for whoever is playing and asked for it - see `game-relay`.
    // Loaded when it runs, so a Polaris with no game running pays nothing for it.
    void import("./game-relay")
        .then((relay) => relay.relayToGames(id))
        .catch((error: unknown) =>
            console.error("polaris: a message could not be relayed:", error)
        );
    // `/online` in a conversation a game server is linked to - see `game-links`.
    // Only a body that is a command costs anything past the pattern.
    if (!input.parentId && commandIn(input.body)) {
        void import("./game-links")
            .then((links) => links.answerCommand(id, actor.id))
            .catch(() => undefined);
    }
    // `/polar` and `/task`, which Polaris's own apps answer anywhere - see
    // `app-commands`. Not `/polar` with an `@polar` in it too: that one is
    // answered as a mention above, and once is enough.
    const appCommand = appCommandIn(input.body);
    if (appCommand && !(appCommand.name === "polar" && /@polar/i.test(input.body))) {
        void import("./app-commands")
            .then((commands) => commands.runAppCommand(id, actor.id))
            .catch(() => undefined);
    }
    // Automations listening for messages, each only if the account it runs as
    // can read this channel. Loaded when it runs, like the relay above.
    void Promise.all([import("@/lib/automations/app-events"), import("./access")])
        .then(([events, access]) =>
            events.emitAppEvent(
                "chat.message",
                {
                    messageId: id,
                    channelId: input.channelId,
                    authorId: actor.id,
                    body: input.body.slice(0, 4000),
                    threadId: input.parentId ?? null
                },
                {
                    key: id,
                    mayReceive: async (runner) =>
                        (await access.channelAccess(runner, input.channelId)) !== null
                }
            )
        )
        .catch(() => undefined);

    return id;
}

/**
 * Writing to somebody this account has blocked.
 *
 * Only that direction, and only in a one-to-one conversation. Blocking somebody
 * is a decision about being reached, not a promise to stay silent, but a
 * messenger that lets you write into a room you have shut is a messenger that
 * will let you have a conversation with somebody who is not receiving it. So it
 * is refused, and the sentence says exactly what to do about it - there is
 * nothing to hide from the person who set the block.
 *
 * The other direction is deliberately not refused here. Somebody who has been
 * blocked writes, and it is stored, and it reaches nobody: no toast, no unread,
 * collapsed where it lands. That is the only shape that does not announce the
 * block - an error appearing where messages used to send is the announcement,
 * however carefully it is worded.
 */
async function refuseIfBlocked(actor: ChatActor, access: ChannelAccess): Promise<void> {
    if (access.kind !== "dm") return;
    const others = await prisma.chatChannelMember.findMany({
        where: { channelId: access.channelId, userId: { not: actor.id } },
        select: { userId: true, user: { select: { name: true } } }
    });
    if (others.length === 0) return;

    const blocked = await blockedBy(
        actor.id,
        others.map((row) => row.userId)
    );
    if (blocked.size === 0) return;

    const name = others.find((row) => blocked.has(row.userId))?.user.name;
    throw new ChatRuleError(
        name
            ? { key: "errors.blockedRecipient", params: { name } }
            : { key: "errors.blockedRecipientUnnamed" }
    );
}

/**
 * What this conversation's rules allow, applied to something about to be said.
 *
 * The length ceiling in the schema is what Polaris can store; this is what the
 * instance allows, and it can only be tighter. The rate is per person per
 * conversation, which is where flooding actually happens - a limit across the
 * whole instance would punish a busy afternoon in one channel by silencing
 * everybody's direct messages.
 */
/**
 * Refuse a write in the clear into a sealed conversation
 * (`lib/chat/e2ee/sealed-conversation`): a sealed one carries its own content
 * and never comes through here without it. Off, and so never refusing, while
 * sealed chat is.
 */
export async function refusePlainIfSealed(channelId: string): Promise<void> {
    if (await conversationSealed(channelId)) throw new ChatRuleError({ key: "errors.sealedOnly" });
}

/**
 * The sealed-only refusal, told to the page that caused it.
 *
 * A page with sealed chat open seals every text send and every edit of a sealed
 * message, so a refusal it still meets is a kind with no sealed form yet, and
 * `errors.sealedOnly` says so. A page that does not seal was loaded before
 * sealed chat was on here (an open tab across the update, a desktop window that
 * has not reloaded); the one thing that fixes it is loading it again, so that is
 * what it is told (`errors.sealedOnlyReload`). The API and the server's own
 * paths never come through here and keep the plain sentence.
 */
/** Whether a write was refused because its conversation takes only sealed writes now (`refusalForPage`). */
export function isSealedOnlyRefusal(caught: unknown): boolean {
    return (
        caught instanceof ChatRuleError &&
        (caught.text.key === "errors.sealedOnly" || caught.text.key === "errors.sealedOnlyReload")
    );
}

export async function refusalForPage<T>(pageSeals: boolean, run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (caught) {
        if (
            !pageSeals &&
            caught instanceof ChatRuleError &&
            caught.text.key === "errors.sealedOnly"
        )
            throw new ChatRuleError({ key: "errors.sealedOnlyReload" });
        throw caught;
    }
}

async function requireSendable(
    actor: ChatActor,
    access: ChannelAccess,
    body: string,
    options: { wait?: boolean } = {}
): Promise<void> {
    const channelId = access.channelId;
    const rules = await rulesForChannel(channelId);

    // Code points rather than UTF-16 units: a limit that counted the latter
    // would refuse a message of emoji at half its stated length.
    if ([...body].length > rules.maxMessageLength) {
        throw new ChatRuleError({
            key: "errors.messageTooLong",
            params: { count: rules.maxMessageLength }
        });
    }

    if (rules.maxPerMinute !== core.CHAT_NO_LIMIT && options.wait !== false) {
        const recent = await prisma.chatMessage.count({
            where: {
                channelId,
                authorId: actor.id,
                createdAt: { gte: new Date(Date.now() - 60_000) }
            }
        });
        if (recent >= rules.maxPerMinute) {
            throw new ChatRuleError({ key: "errors.tooFast" });
        }
    }

    await requireNotSpam({
        rules,
        channelId,
        authorId: actor.id,
        body,
        moderator: access.mayModerate,
        editing: options.wait === false
    });

    if (options.wait === false) return;

    /**
     * Slow mode: how long this room makes somebody wait between messages.
     *
     * A different thing from the limit above, which is the instance stopping a
     * script. This one is a room stopping a hundred people talking over each
     * other, it is set by whoever runs the room, and it is measured from the
     * last thing this person said rather than counted over a window - which is
     * what makes it predictable enough to wait out.
     *
     * Whoever may moderate the room is not held by it. A moderator who cannot
     * answer for ten minutes cannot moderate, and every client that has this
     * exempts them.
     */
    if (access.mayModerate) return;
    const channel = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: { slowmode: true }
    });
    if (!channel || channel.slowmode <= 0) return;
    // Deleted messages count. Otherwise the way round slow mode is to send and
    // delete, which is the same room full of noise plus a trail of tombstones.
    const last = await prisma.chatMessage.findFirst({
        where: { channelId, authorId: actor.id },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true }
    });
    const wait = core.slowmodeWait({
        slowmode: channel.slowmode,
        lastSentAt: last?.createdAt ?? null,
        now: new Date()
    });
    if (wait > 0) {
        throw new ChatRuleError({ key: "errors.slowMode", params: { wait: spokenWait(wait) } });
    }
}

/**
 * What every edit of a message asks, plain or sealed: it is there, in a
 * conversation the actor may post in and may read this far back, theirs, not
 * deleted, not a poll, and still inside the scope's edit window. Answers the
 * row and what the edit goes on to need.
 */
export async function requireRewritable(actor: ChatActor, messageId: string) {
    const message = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: {
            kind: true,
            channelId: true,
            authorId: true,
            body: true,
            deletedAt: true,
            createdAt: true,
            e2eeEpoch: true
        }
    });
    if (!message) throw new ChatAccessError({ key: "errors.messageGone" });
    const editable = await requirePostable(actor, message.channelId);
    await history.requireReadable(actor, message.channelId, messageId);
    if (message.authorId !== actor.id) throw new ChatAccessError({ key: "errors.editOwnOnly" });
    if (message.deletedAt) throw new ChatAccessError({ key: "errors.messageDeleted" });
    // A poll's body is the question people answered. Changing it after the fact
    // would leave every vote already cast standing behind something nobody
    // agreed to - so it is taken back and asked again instead.
    if (message.kind === "poll") {
        throw new ChatRuleError({ key: "errors.pollNotEditable" });
    }
    const rules = await rulesForChannel(message.channelId);
    if (!core.withinEditWindow(rules, message.createdAt)) {
        throw new ChatRuleError({
            key: "errors.editWindowPassed",
            params: { window: spokenEditWindow(rules.editWindowMinutes) }
        });
    }
    return { message, editable, rules };
}

/**
 * Rewrite one of your own.
 *
 * Nobody edits somebody else's, an admin included: a channel where what you said
 * can change under you is not a record of anything.
 *
 * How long it stays editable is the instance's decision and defaults to forever,
 * which is what people expect and what every messenger does. When the scope keeps
 * history, the text being replaced is written in the same transaction as the
 * replacement - a version recorded outside it could be lost while the edit
 * landed, and a history with a hole is worse than none.
 */
export async function edit(actor: ChatActor, input: core.ChatEditInput): Promise<void> {
    const { message, editable, rules } = await requireRewritable(actor, input.messageId);
    // A sealed message's text is not the server's to rewrite: a plain edit would
    // put the new words in the clear beside the ciphertext. Its edit is sealed
    // too (`editSealed` in lib/chat/e2ee/sealed-messages, docs/chat-e2ee-mls.md).
    if (message.e2eeEpoch != null) throw new ChatRuleError({ key: "errors.sealedNotEditable" });
    // Nor a plain message's, once its conversation is sealed: the new words
    // would be in the clear in a conversation that takes only sealed ones.
    await refusePlainIfSealed(message.channelId);
    // Held to the space's emoji like a send is, or an edit would be the way in.
    input = { ...input, body: await confineCustomEmoji(input.body, editable.spaceId) };
    // The length and the instance's own limit, but never the wait: slow mode is
    // about how often somebody speaks, and rewriting what you already said is
    // not speaking again.
    await requireSendable(actor, editable, input.body, { wait: false });
    // Asked of an edit too, or rewriting a message to add `@everyone` would light
    // the mark and the toast the send refused. Not of one that already named the
    // room when it went: it was allowed then, it has already been announced, and
    // fixing a typo in it is not saying it again.
    if (channelMentions(message.body).size === 0) {
        await refuseRoomMention(actor, editable, input.body);
        // And held to the same hourly limit a send is, or adding it by an edit
        // would be the way around it.
        if (!editable.mayModerate && channelMentions(input.body).size > 0) {
            await requireRoomMentionAllowed({
                rules,
                channelId: message.channelId,
                authorId: actor.id
            });
        }
    }
    // Emptying a message is deleting it, and there is a delete for that.
    if (isBlankMarkdown(input.body)) throw new ChatRuleError({ key: "errors.bodyRequired" });

    const editedAt = new Date();
    await prisma.$transaction(async (tx) => {
        if (rules.keepEditHistory) {
            await tx.chatMessageEdit.create({
                data: { messageId: input.messageId, body: message.body, replacedAt: editedAt }
            });
        }
        await tx.chatMessage.update({
            where: { id: input.messageId },
            // Edited words are no longer a translation of what was typed.
            data: { body: input.body, editedAt, translation: Prisma.DbNull }
        });
    });
    publishChatChange({
        channelId: message.channelId,
        kind: "posted",
        actorId: actor.id,
        messageIds: [input.messageId]
    });

    // An edit can put a link in a message that did not have one.
    unfurlLater(input.body, {
        id: input.messageId,
        channelId: message.channelId,
        authorId: actor.id
    });
    checkLinksLater(input.messageId);
}

/**
 * Start looking the link up, without the message waiting for it.
 *
 * A warm-up, not the mechanism: by the time the conversation reloads the answer
 * is usually already stored, so the card is there on the first draw. What
 * guarantees it appears at all is `linkPreviewFor` below, which the list asks
 * for any link nobody has looked at yet.
 *
 * Leaving this to a background job alone is what kept cards from ever showing:
 * it finishes a second or two after the reload that followed the send, and
 * nothing was going to reload again until somebody else said something - so the
 * last message in a conversation, which is the one being read, never got one.
 */
export function unfurlLater(body: string, subject?: PreviewSubject): void {
    const link = core.firstLink(body);
    if (!link) return;
    // Nothing is fetched where previews are off - instance, conversation or
    // author (`link-preview-policy.ts`). A caller that names no message is
    // still held to the instance switch.
    const allowed = subject ? previewAllowed(subject) : instancePreviewsAllowed();
    void allowed.then((ok) => (ok ? unfurl(link) : undefined)).catch(() => undefined);
}

/**
 * Look up the link in one message and answer with the card, for a reader who is
 * looking at it now.
 *
 * Addressed by message rather than by URL on purpose. An action that took an
 * address would let anybody signed in point this server at anything it can
 * reach; taking a message id means the only addresses ever fetched are ones
 * somebody already posted into a conversation this reader is in.
 *
 * Awaited, unlike the warm-up: the caller is a card with nothing in it yet.
 */
export async function linkPreviewFor(
    actor: ChatActor,
    messageId: string,
    proof?: string | null
): Promise<LinkPreviewView | null> {
    const message = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: { channelId: true, body: true, deletedAt: true, authorId: true, e2eeEpoch: true }
    });
    // A sealed message's card travels inside its seal (`sealedLinkCard`); the
    // server never attaches one, even when the stored body has a link in it.
    if (!message || message.deletedAt || message.e2eeEpoch !== null) return null;
    await requireChannel(actor, message.channelId);
    await history.requireReadable(actor, message.channelId, messageId);
    await requireAgeCleared(actor, message.channelId);
    await requireUnlocked(actor, message.channelId, proof);

    const link = core.firstLink(message.body);
    if (!link) return null;
    if (
        !(await previewAllowed({
            id: messageId,
            channelId: message.channelId,
            authorId: message.authorId
        }))
    )
        return null;

    await unfurl(link);
    return (await knownPreviews([link])).get(link)?.view ?? null;
}

/** How many cards one person may ask for, a minute, for sealed messages they write. */
const SEALED_CARDS_PER_MINUTE = 20;

/**
 * The card for a link somebody is about to send sealed into `channelId`
 * (docs/chat-e2ee-mls.md, "Sealed link cards"): looked up by this server, as for
 * any message, then sealed by the sender's page inside the message, so readers
 * draw it from the seal and the server never ties it to the message.
 *
 * It takes an address, which `linkPreviewFor` deliberately does not, so it is
 * held to more: only somebody who may post in a conversation that really is
 * sealed, only where previews are allowed for that conversation and this
 * author, at most `SEALED_CARDS_PER_MINUTE` a minute, and only through
 * `safe-fetch` (public addresses, bounded reads). Null for anything else.
 */
export async function sealedLinkCard(
    actor: ChatActor,
    channelId: string,
    address: string
): Promise<LinkPreviewView | null> {
    await requirePostable(actor, channelId);
    if (!(await conversationSealed(channelId))) return null;
    const link = core.firstLink(address);
    if (!link) return null;
    if (!(await previewAllowed({ id: channelId, channelId, authorId: actor.id }))) return null;
    if (!(await rateLimit(`chat-sealed-card:${actor.id}`, SEALED_CARDS_PER_MINUTE, 60_000)).ok)
        return null;
    await unfurl(link);
    return (await knownPreviews([link])).get(link)?.view ?? null;
}

/** One version of a message, as the history dialog draws it. */
export interface ChatMessageVersion {
    /** The stored row, so a list can key on it: two edits can share a
     *  millisecond, and `replacedAt` alone would not tell them apart. */
    readonly id: string;
    readonly body: string;
    /** When this text stopped being the current one. */
    readonly replacedAt: string;
    /** A sealed message's earlier version: `body` is empty and the reader's
     *  device opens this (`openSealedVersions`, docs/chat-e2ee-mls.md). */
    readonly sealed?: SealedVersion;
}

/** A sealed version as it was stored, its bytes in base64url. */
export interface SealedVersion {
    /** The message id the content is bound to (the message's `clientKey`). */
    readonly clientKey: string;
    readonly device: string;
    readonly epoch: string;
    readonly senderLeaf: number;
    /** Which version of the message it was: 0 as sent, one more per edit. */
    readonly revision: number;
    readonly ciphertext: string;
    readonly signature: string;
    readonly signatureKey: string;
}

export interface ChatEditHistory {
    /** Whether this conversation keeps history at all. False is a different
     *  answer to an empty list, and the dialog says so rather than implying the
     *  message was never edited. */
    readonly kept: boolean;
    /** Newest replacement first, so the version above the current text is at the
     *  top where somebody comparing the two is already looking. */
    readonly versions: readonly ChatMessageVersion[];
    /** Where the next, older page starts; absent once this one reached the
     *  first version. A message can be edited without limit, so the history is
     *  read a page at a time and never whole. */
    readonly nextCursor?: string;
}

/** How many versions one page of a history holds. */
export const EDIT_HISTORY_PAGE = 30;

/** A position in a history: the last version a page ended on. */
export interface EditHistoryCursor {
    readonly replacedAt: Date;
    readonly id: string;
}

/**
 * The cursor as it travels: `<replacedAt ISO>_<id>`. Both halves, because two
 * edits in the same millisecond would otherwise be one position and a page
 * boundary between them would skip or repeat one. Opaque to the screen.
 */
export const editHistoryCursorSchema = z
    .string()
    .trim()
    .max(80)
    .transform((value, ctx): EditHistoryCursor => {
        const at = value.indexOf("_");
        const replacedAt = z.string().datetime().safeParse(value.slice(0, at));
        const id = z
            .string()
            .uuid()
            .safeParse(value.slice(at + 1));
        if (at < 0 || !replacedAt.success || !id.success) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: "errors.historyPageInvalid" });
            return z.NEVER;
        }
        return { replacedAt: new Date(replacedAt.data), id: id.data };
    });

function editHistoryCursor(row: { replacedAt: Date; id: string }): string {
    return `${row.replacedAt.toISOString()}_${row.id}`;
}

/**
 * What a message used to say.
 *
 * Anybody who can read the message can read its history: the point of recording
 * it is that "(edited)" without it asks the room to take the change on trust,
 * and a history only the author could open would not answer that.
 */
/** One message, with the conversation it came out of named. */
export interface CarriedMessage {
    readonly message: ChatMessageView;
    /** What to call the room it came from, for the line above the box: a person
     *  answering privately needs to know which of the four channels they are in
     *  today this was said in. Null for a conversation with no name of its own,
     *  where "in" would have nothing to follow it. */
    readonly from: string | null;
    /** Whether that name is a channel, so the screen can write the hash in front
     *  of it without guessing from the shape of the name. */
    readonly channel: boolean;
}

/**
 * Read one message, wherever it is, for carrying it somewhere else.
 *
 * What answering somebody privately needs: the message is quoted in a
 * conversation it was not said in, so it has to be fetched on its own rather
 * than found in the page already on screen - the two conversations are different
 * screens and the second one has never loaded the first.
 *
 * Authorized the way everything else here is: the channel it sits in, asked
 * before a word of it is returned. Somebody who cannot read the room cannot
 * carry a line out of it by holding onto an id.
 */
export async function readMessage(
    actor: ChatActor,
    messageId: string,
    proof?: string | null
): Promise<CarriedMessage> {
    const found = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: { channelId: true }
    });
    if (!found) throw new ChatAccessError({ key: "errors.messageGone" });
    await requireChannel(actor, found.channelId);
    await history.requireReadable(actor, found.channelId, messageId);
    await requireAgeCleared(actor, found.channelId);
    await requireUnlocked(actor, found.channelId, proof);

    const [row, channel] = await Promise.all([
        prisma.chatMessage.findUnique({ where: { id: messageId }, select: MESSAGE_SELECT }),
        prisma.chatChannel.findUnique({
            where: { id: found.channelId },
            select: { name: true, spaceId: true, kind: true }
        })
    ]);
    if (!row) throw new ChatAccessError({ key: "errors.messageGone" });
    const [message] = await decorateMessages(actor, [row]);
    if (!message) throw new ChatAccessError({ key: "errors.messageGone" });
    return {
        message,
        // A direct message is named after whoever is in it, which from here is
        // the person being answered - saying "in Grace" above a box addressed to
        // Grace is noise, so it is left off.
        from: channel && channel.kind !== "dm" ? channel.name : null,
        channel: channel?.spaceId !== null && channel?.spaceId !== undefined
    };
}

export async function editHistory(
    actor: ChatActor,
    messageId: string,
    proof?: string | null,
    /** Where to carry on from; none for the newest page. */
    cursor?: EditHistoryCursor | null
): Promise<ChatEditHistory> {
    // Every page is authorized on its own: a cursor is only a position, and
    // holding one from yesterday is no proof of being able to read the room
    // today.
    const message = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: { channelId: true, deletedAt: true, clientKey: true }
    });
    if (!message) throw new ChatAccessError({ key: "errors.messageGone" });
    await requireChannel(actor, message.channelId);
    await history.requireReadable(actor, message.channelId, messageId);
    await requireAgeCleared(actor, message.channelId);
    await requireUnlocked(actor, message.channelId, proof);

    const rules = await rulesForChannel(message.channelId);
    // A deleted message has no text to compare against, and handing back what it
    // used to say would undo the deletion for anybody who asked.
    if (!rules.keepEditHistory || message.deletedAt) return { kept: false, versions: [] };

    // Newest first, a page at a time, keyed on (replacedAt, id) so equal
    // timestamps neither repeat nor drop across a boundary. The `lte` half lets
    // the (messageId, replacedAt, id) index bound the scan; the OR settles ties.
    const rows = await prisma.chatMessageEdit.findMany({
        where: {
            messageId,
            ...(cursor
                ? {
                      replacedAt: { lte: cursor.replacedAt },
                      OR: [{ replacedAt: { lt: cursor.replacedAt } }, { id: { lt: cursor.id } }]
                  }
                : {})
        },
        orderBy: [{ replacedAt: "desc" }, { id: "desc" }],
        take: EDIT_HISTORY_PAGE + 1,
        select: {
            id: true,
            body: true,
            replacedAt: true,
            e2eeCiphertext: true,
            e2eeEpoch: true,
            e2eeSenderLeaf: true,
            e2eeDevice: true,
            e2eeSignature: true,
            e2eeSignatureKey: true,
            e2eeRevision: true
        }
    });
    const page = rows.slice(0, EDIT_HISTORY_PAGE);
    const last = page.at(-1);
    const text = (value: Uint8Array) => Buffer.from(value).toString("base64url");
    const clientKey = message.clientKey;
    return {
        kept: true,
        ...(rows.length > EDIT_HISTORY_PAGE && last ? { nextCursor: editHistoryCursor(last) } : {}),
        versions: page.map((row) => {
            const {
                e2eeCiphertext,
                e2eeEpoch,
                e2eeSenderLeaf,
                e2eeDevice,
                e2eeSignature,
                e2eeSignatureKey
            } = row;
            const opens =
                clientKey &&
                e2eeCiphertext &&
                e2eeEpoch != null &&
                e2eeSenderLeaf != null &&
                e2eeDevice &&
                e2eeSignature &&
                e2eeSignatureKey;
            return {
                id: row.id,
                body: row.body,
                replacedAt: row.replacedAt.toISOString(),
                ...(opens
                    ? {
                          sealed: {
                              clientKey,
                              device: e2eeDevice,
                              epoch: e2eeEpoch.toString(),
                              senderLeaf: e2eeSenderLeaf,
                              revision: row.e2eeRevision ?? 0,
                              ciphertext: text(e2eeCiphertext),
                              signature: text(e2eeSignature),
                              signatureKey: text(e2eeSignatureKey)
                          }
                      }
                    : {})
            };
        })
    };
}

/**
 * Take one back.
 *
 * The author does it, or somebody who administers the channel - moderating a
 * room is exactly the case where removing somebody else's words is the point.
 *
 * What is left behind is the instance's decision. A tombstone by default: the
 * replies under a message stay findable and the message above it does not
 * silently inherit the meaning of the one that went. An operator can choose no
 * trace instead, and then the row goes and so do its files - "no trace" that
 * left the bytes on the NAS would be a claim the storage does not back.
 */
export async function remove(
    actor: ChatActor,
    messageId: string,
    /** Answering a report, where the authority is the instance's rather than the
     *  conversation's. It skips the two checks that ask about *this* room - being
     *  the author, and the window an author may take their own words back in -
     *  and nothing else. Only ever passed from behind an administrator gate: it
     *  is the whole check, so the caller is the whole check. */
    options?: { readonly asModerator?: boolean }
): Promise<void> {
    const message = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: {
            channelId: true,
            authorId: true,
            parentId: true,
            replyCount: true,
            createdAt: true
        }
    });
    if (!message) return;
    // The conversation is not asked at all when the instance has decided:
    // somebody answering a report is acting on a room they are not in, which is
    // the whole point of an instance-wide queue.
    const moderating = options?.asModerator === true;
    // Moderation rather than administration: the person whose group it is may
    // take a message out of it without that making them an administrator of a
    // conversation which has none.
    const mayAdminister = moderating
        ? true
        : (await requireChannel(actor, message.channelId)).mayModerate;
    const mine = message.authorId === actor.id;
    if (!mine && !mayAdminister) {
        throw new ChatAccessError({ key: "errors.messageDeleteNotAllowed" });
    }

    const rules = await rulesForChannel(message.channelId);
    // The window binds the author, not a moderator. Somebody removing a message
    // from a room they run is not taking back their own words, and a rule that
    // stopped them would turn moderation into a race against a clock.
    if (mine && !mayAdminister && !core.withinEditWindow(rules, message.createdAt)) {
        throw new ChatRuleError({
            key: "errors.deleteWindowPassed",
            params: { window: spokenEditWindow(rules.editWindowMinutes) }
        });
    }

    // A thread root is the one message that cannot leave without trace: the
    // replies hang off it by foreign key and would cascade away with it, so
    // choosing "no trace" would delete other people's messages. The tombstone is
    // the honest outcome there, and it is what keeps the thread reachable.
    const wouldTakeOthers = message.replyCount > 0;

    if (rules.deleteLeavesTrace || wouldTakeOthers) {
        // The line stays and says so; nothing else does. A tombstone carries no
        // text, no files, no reactions and no poll - which is how it is already
        // drawn - so leaving the bytes on the NAS would be keeping a photograph
        // nothing can reach and nobody can find, on somebody else's disk,
        // forever. The same goes for a question nobody can answer and the votes
        // people had already cast in it.
        await discardAttachments(messageId);
        await prisma.$transaction(async (tx) => {
            await tx.chatAttachment.deleteMany({ where: { messageId } });
            await tx.chatReaction.deleteMany({ where: { messageId } });
            // The answers and their votes cascade from this one row.
            await tx.chatPoll.deleteMany({ where: { messageId } });
            // The rollback copy of a migrated message's words goes with them.
            await tx.chatMigrationRollback.deleteMany({ where: { messageId } });
            await tx.chatMessage.update({
                where: { id: messageId },
                // A pin on a line that no longer says anything is a bar above
                // the conversation pointing at nothing.
                data: {
                    deletedAt: new Date(),
                    body: "",
                    translation: Prisma.DbNull,
                    pinnedAt: null,
                    pinnedById: null,
                    pinExpiresAt: null
                }
            });
        });
    } else {
        // Bytes first: the rows cascade with the message, and an attachment row
        // deleted before its file would leave a file nothing points at.
        await discardAttachments(messageId);
        await prisma.$transaction(async (tx) => {
            await tx.chatMessage.delete({ where: { id: messageId } });
            if (message.parentId) {
                await tx.chatMessage.update({
                    where: { id: message.parentId },
                    data: { replyCount: { decrement: 1 } }
                });
            }
        });
    }
    // The root of a reply is named too: its count of replies just went down,
    // and it is the one of the two the conversation's own list is drawing.
    publishChatChange({
        channelId: message.channelId,
        kind: "posted",
        actorId: actor.id,
        messageIds: message.parentId ? [messageId, message.parentId] : [messageId]
    });
}

/** Put an emoji on a message, or take yours back off. Returns whether it is on
 *  now, so an optimistic caller can settle without asking again. */
export async function react(actor: ChatActor, input: core.ChatReactInput): Promise<boolean> {
    const message = await prisma.chatMessage.findUnique({
        where: { id: input.messageId },
        select: { channelId: true, audience: true }
    });
    if (!message || isEphemeral(message.audience))
        throw new ChatAccessError({ key: "errors.messageGone" });
    // A sealed conversation takes sealed reaction sets only (`sealed-reactions.ts`):
    // an emoji in the clear would tell the server what the set keeps from it.
    if (await conversationSealed(message.channelId))
        throw new ChatRuleError({ key: "errors.sealedOnlyReload" });
    const access = await requirePostable(actor, message.channelId, { reacting: true });
    await history.requireReadable(actor, message.channelId, input.messageId);

    // A space's own emoji is one reaction whatever it was called when it was
    // pressed, so a custom one is found by its id rather than by its text - a
    // rename between two presses must take the reaction back, not add a second.
    const custom = core.parseCustomEmojiToken(input.emoji);
    const existing = custom
        ? await prisma.chatReaction.findFirst({
              where: {
                  messageId: input.messageId,
                  userId: actor.id,
                  emoji: { endsWith: `:${custom.id}>` }
              },
              select: { id: true }
          })
        : await prisma.chatReaction.findUnique({
              where: {
                  messageId_userId_emoji: {
                      messageId: input.messageId,
                      userId: actor.id,
                      emoji: input.emoji
                  }
              },
              select: { id: true }
          });
    // Only one of this space's, and checked here rather than trusted from the
    // picker that offered it. Taking one back is allowed even once the emoji is
    // gone: it is the one thing still worth doing with it.
    // Asked for a state rather than a press (an outbox sending it again): one
    // already in that state is answered as it is, and changes nothing.
    if (input.on !== undefined && input.on === (existing !== null)) return input.on;
    const { stored } = await reactionEmoji(access.spaceId, input.emoji, existing !== null);

    if (existing) await prisma.chatReaction.delete({ where: { id: existing.id } });
    else {
        try {
            await prisma.chatReaction.create({
                data: { messageId: input.messageId, userId: actor.id, emoji: stored }
            });
        } catch (caught) {
            // The same state asked twice at once: the other one made it.
            if (input.on === true && (caught as { code?: unknown } | null)?.code === "P2002")
                return true;
            throw caught;
        }
    }

    publishChatChange({
        channelId: message.channelId,
        kind: "posted",
        actorId: actor.id,
        messageIds: [input.messageId]
    });
    return !existing;
}

/**
 * Say that this browser now has the messages.
 *
 * The second tick, and a different claim to the third: this is the device
 * holding them, and reading is the person. Fetching them *is* the event - a
 * client that has the messages has had them delivered, whatever it does next -
 * though it is no longer the only one: a screen told over the live channel that
 * something arrived says so too (`delivered.ts`), which is what lets the sender
 * see the gray pair before the color.
 *
 * Only in a conversation of people, where there are ticks to move, and only for
 * a member: a membership row is what carries the mark, and somebody reading a
 * public channel through the space has none.
 */
async function markDelivered(actor: ChatActor, channel: ChannelAccess): Promise<void> {
    if (!channel.member || channel.spaceId) return;
    if (channel.kind !== "dm" && channel.kind !== "group") return;
    await delivered.markDelivered(actor.id, [channel.channelId]);
}

/**
 * Mark a channel read up to a message.
 *
 * Never moves the mark backwards. Two tabs open on the same channel disagree
 * about what has been seen, and the one scrolled further up must not un-read
 * what the other already read.
 *
 * Announced, because nothing else says somebody caught up: the count on the
 * desktop they left open stayed until the page was reloaded, and the second tick
 * under the other person's message stayed gray for the same reason. Only
 * announced when the mark actually moved - every early return above this is a
 * read that changed nothing - and only to the screens `readAudience` names.
 */
/**
 * Catch up on whole conversations from the list, up to the newest message each
 * holds in the channel itself - a thread reply is unread inside its thread and
 * is left there, the same line the badge draws.
 *
 * One the reader cannot open is skipped rather than refused: a heading can hold
 * a private channel they are not in, and "mark all read" is not a question
 * about it.
 */
export async function markChannelsRead(
    actor: ChatActor,
    input: core.ChatMarkChannelsReadInput
): Promise<void> {
    // `markRead` for each, set-based: a heading holds up to `MAX_CHAT_RECEIPTS`
    // conversations, and one at a time it was about ten round trips each.
    const reached = await reachableChannels(actor, input.channelIds);
    if (reached.size === 0) return;
    const ids = [...reached.keys()];
    const [newest, marks] = await Promise.all([
        // The newest top-level message of each, one index probe per channel.
        prisma.$queryRaw<{ channelId: string; id: string; createdAt: Date }[]>`
            SELECT c."id" AS "channelId", m."id", m."createdAt"
            FROM unnest(${ids}::uuid[]) AS c("id")
            CROSS JOIN LATERAL (
                SELECT "id", "createdAt" FROM "ChatMessage"
                WHERE "channelId" = c."id" AND "parentId" IS NULL AND cardinality("audience") = 0
                ORDER BY "createdAt" DESC
                LIMIT 1
            ) AS m`,
        prisma.chatChannelMember.findMany({
            where: { userId: actor.id, channelId: { in: ids } },
            select: { channelId: true, lastReadAt: true, requestedAt: true }
        })
    ]);
    const held = new Map(marks.map((row) => [row.channelId, row]));
    // Never backwards, as `markRead`: only where the mark is behind. And never
    // on a message request, which sends no read receipt until accepted.
    const moves = newest.flatMap((row) => {
        const current = held.get(row.channelId);
        if (current?.requestedAt) return [];
        if (current?.lastReadAt && current.lastReadAt >= row.createdAt) return [];
        return [{ ...row, before: current?.lastReadAt ?? null, exists: Boolean(current) }];
    });
    if (moves.length === 0) return;
    const dms = moves.filter((move) => reached.get(move.channelId)?.kind === "dm");

    await prisma.$transaction([
        // A public room read for the first time has no row yet.
        prisma.chatChannelMember.createMany({
            data: moves
                .filter((move) => !move.exists)
                .map((move) => ({
                    channelId: move.channelId,
                    userId: actor.id,
                    lastReadMessageId: move.id,
                    lastReadAt: move.createdAt,
                    lastSeenAt: move.createdAt
                })),
            skipDuplicates: true
        }),
        // Every other row moved forward in one statement, guarded as `markRead`
        // is so a tab that read further in the meantime is never un-read, and
        // `lastSeenAt` only ever moving forward. The moments travel as ISO text:
        // the columns are UTC timestamps without a zone, which is what the cast
        // of a `Z` string gives.
        prisma.$executeRaw`
            UPDATE "ChatChannelMember" AS m
            SET "lastReadMessageId" = v."messageId",
                "lastReadAt" = v."at",
                "lastSeenAt" = GREATEST(m."lastSeenAt", v."at")
            FROM unnest(
                ${moves.map((move) => move.channelId)}::uuid[],
                ${moves.map((move) => move.id)}::uuid[],
                ${moves.map((move) => move.createdAt.toISOString())}::timestamp(3)[]
            ) AS v("channelId", "messageId", "at")
            WHERE m."channelId" = v."channelId"
              AND m."userId" = ${actor.id}::uuid
              AND (m."lastReadAt" IS NULL OR m."lastReadAt" < v."at")`,
        // The second tick, on everything each one-to-one crossed since its last mark.
        ...(dms.length > 0
            ? [
                  prisma.chatMessage.updateMany({
                      where: {
                          authorId: { not: actor.id },
                          readAt: null,
                          OR: dms.map((move) => ({
                              channelId: move.channelId,
                              createdAt: {
                                  lte: move.createdAt,
                                  ...(move.before ? { gt: move.before } : {})
                              }
                          }))
                      },
                      data: { readAt: new Date() }
                  })
              ]
            : [])
    ]);

    const channels = moves.flatMap((move) => {
        const channel = reached.get(move.channelId);
        return channel ? [channel] : [];
    });
    const audiences = await readAudiences(actor, channels);
    // A one-to-one is proof you know who the other person is (see `markRead`).
    await clearFriendNoticesAbout(
        actor.id,
        dms.flatMap((move) => audiences.others.get(move.channelId)?.slice(0, 1) ?? [])
    );
    for (const channel of channels) {
        publishChatChange({
            channelId: channel.channelId,
            kind: "read",
            actorId: actor.id,
            audience: audiences.audience.get(channel.channelId) ?? [actor.id]
        });
    }
}

export async function markRead(actor: ChatActor, input: core.ChatMarkReadInput): Promise<void> {
    const channel = await requireChannel(actor, input.channelId);
    const message = await prisma.chatMessage.findFirst({
        where: { id: input.messageId, channelId: input.channelId },
        select: { createdAt: true }
    });
    if (!message) return;

    const current = await prisma.chatChannelMember.findUnique({
        where: { channelId_userId: { channelId: input.channelId, userId: actor.id } },
        select: { lastReadAt: true, lastSeenAt: true, requestedAt: true }
    });
    // A message request sends no read receipt until it is accepted (row 17).
    if (current?.requestedAt) return;
    if (current?.lastReadAt && current.lastReadAt >= message.createdAt) return;

    const seen = current?.lastSeenAt;
    await prisma.chatChannelMember.upsert({
        where: { channelId_userId: { channelId: input.channelId, userId: actor.id } },
        update: {
            lastReadMessageId: input.messageId,
            lastReadAt: message.createdAt,
            ...(seen && seen >= message.createdAt ? {} : { lastSeenAt: message.createdAt })
        },
        create: {
            channelId: input.channelId,
            userId: actor.id,
            lastReadMessageId: input.messageId,
            lastReadAt: message.createdAt,
            lastSeenAt: message.createdAt
        }
    });

    // A one-to-one is proof you know who the other person is, so the bell stops
    // holding "so-and-so added you" for them. See `clearFriendNoticeAbout`: it
    // is the same reasoning that already marks an alert read because the page it
    // points at is open, one step further out.
    if (channel.kind === "dm") {
        const other = await prisma.chatChannelMember.findFirst({
            where: { channelId: input.channelId, userId: { not: actor.id } },
            select: { userId: true }
        });
        if (other) await clearFriendNoticeAbout(actor.id, other.userId);
    }

    // The moment, on everything this crossed. Bounded by the mark it replaces,
    // so a conversation opened for the tenth time stamps whatever arrived since
    // the ninth and nothing else.
    if (channel.kind === "dm") {
        await prisma.chatMessage.updateMany({
            where: {
                channelId: input.channelId,
                authorId: { not: actor.id },
                readAt: null,
                createdAt: {
                    lte: message.createdAt,
                    ...(current?.lastReadAt ? { gt: current.lastReadAt } : {})
                }
            },
            data: { readAt: new Date() }
        });
    }

    publishChatChange({
        channelId: input.channelId,
        kind: "read",
        actorId: actor.id,
        audience: await readAudience(actor, channel)
    });
}

/**
 * Put a conversation back to unread.
 *
 * The one write that moves the read mark backwards, and the only reason it may:
 * `markRead` refuses to, because two tabs disagreeing about how far somebody
 * has scrolled must never un-read what one of them already read. This is not
 * that - it is somebody saying so on purpose, and it is the whole feature.
 *
 * Where the mark lands is the message immediately **before** the one to pick up
 * from, so that message is the first thing waiting rather than the last thing
 * read. From the conversation list there is no message under the pointer, and
 * the answer is the newest one somebody else said - which leaves exactly one
 * message waiting, the number every client shows for this.
 *
 * "Newest one somebody else said" means the same thing the badge means, and the
 * filters below are the ones `unreadCounts` applies: not a line Polaris wrote
 * itself, not a reply inside a thread, and not the reader's own. A boundary
 * picked from a wider set would mark a conversation unread and then show a
 * count of zero, which reads as a menu item that did nothing.
 *
 * Marking a conversation unread that has nothing in it to read is not an error;
 * it writes nothing and says so by leaving the badge alone.
 *
 * The ticks are deliberately left alone. `readAt` on a message and the
 * member's `lastSeenAt` record that somebody actually saw it, and they did; retracting that would tell the
 * other person their message went back to unseen, which is not true and is not
 * this reader's to say. What changes is only where this reader is picking the
 * conversation up.
 */
export async function markUnread(actor: ChatActor, input: core.ChatMarkUnreadInput): Promise<void> {
    await requireChannel(actor, input.channelId);

    /** What is countable here, and therefore what a boundary may be picked from. */
    const countable = {
        channelId: input.channelId,
        deletedAt: null,
        parentId: null,
        kind: { not: "system" },
        authorId: { not: actor.id }
    };

    const from = input.messageId
        ? await prisma.chatMessage.findFirst({
              where: { id: input.messageId, channelId: input.channelId },
              select: { createdAt: true }
          })
        : await prisma.chatMessage.findFirst({
              where: countable,
              orderBy: { createdAt: "desc" },
              select: { createdAt: true }
          });
    // A message in another conversation, or a conversation nobody has said
    // anything in. Neither is worth an error: the menu offering this can be a
    // moment out of date, and the outcome asked for is already the case.
    if (!from) return;

    // Deliberately not `countable` - the new mark only has to sit before the
    // message being picked up from, and the message that happens to be there
    // may well be a system line or the reader's own. What must not happen is a
    // mark landing on or after it.
    const previous = await prisma.chatMessage.findFirst({
        where: { channelId: input.channelId, createdAt: { lt: from.createdAt } },
        orderBy: { createdAt: "desc" },
        select: { id: true, createdAt: true }
    });

    const current = await prisma.chatChannelMember.findUnique({
        where: { channelId_userId: { channelId: input.channelId, userId: actor.id } },
        select: { lastReadAt: true }
    });
    // Already unread from at least this far back. Writing anyway would move the
    // mark forwards, which is the one thing this must never do - somebody
    // marking a conversation unread twice would end up having read more of it.
    if (!current?.lastReadAt) return;
    if (previous && current.lastReadAt <= previous.createdAt) return;

    await prisma.chatChannelMember.update({
        where: { channelId_userId: { channelId: input.channelId, userId: actor.id } },
        data: {
            lastReadMessageId: previous?.id ?? null,
            lastReadAt: previous?.createdAt ?? null
        }
    });

    // The same frame a read sends, because it is the same fact changing: the
    // rail on the desktop they left open, and this tab's own badge. Said to be
    // the backwards one, because a conversation somebody has just put back to
    // unread must not have its notice withdrawn as though they had read it.
    // Theirs alone: `lastSeenAt` stays put, so nobody else's ticks move.
    publishChatChange({
        channelId: input.channelId,
        kind: "read",
        unread: true,
        actorId: actor.id,
        audience: [actor.id]
    });
}

/**
 * Whose screens a read is for.
 *
 * Always the reader's own, which is the count coming down on the desktop they
 * left open. The others as well, but only in a conversation that has ticks - a
 * one-to-one, or a group within `GROUP_RECEIPT_MAX_MEMBERS` - and only those
 * whose ticks are theirs to see: the frame arrives at the instant somebody
 * opened the message, which is the fact the setting withholds - a receipt
 * nothing draws is still a receipt if it is on the wire.
 *
 * One person everywhere else. No screen consumes somebody else's read in a room
 * of a space, and telling fifty members about each other's reading is a frame
 * per pair per message for nothing.
 */
async function readAudience(actor: ChatActor, channel: ChannelAccess): Promise<string[]> {
    return (await readAudiences(actor, [channel])).audience.get(channel.channelId) ?? [actor.id];
}

/**
 * `readAudience` for several channels at once, in two queries whatever their
 * number: the other people of every direct message and group, then whose
 * receipts the reader may show, asked once for all of them. Also answers who
 * the others are, which a one-to-one's friend notice needs.
 */
async function readAudiences(
    actor: ChatActor,
    channels: readonly ReachableChannel[]
): Promise<{ audience: Map<string, string[]>; others: Map<string, string[]> }> {
    const audience = new Map<string, string[]>();
    const others = new Map<string, string[]>();
    const max = groupReceipts.GROUP_RECEIPT_MAX_MEMBERS;
    for (const channel of channels) audience.set(channel.channelId, [actor.id]);
    const conversations = channels.filter(
        (channel) => !channel.spaceId && (channel.kind === "dm" || channel.kind === "group")
    );
    if (conversations.length === 0) return { audience, others };

    const rows = await prisma.chatChannelMember.findMany({
        where: {
            channelId: { in: conversations.map((channel) => channel.channelId) },
            userId: { not: actor.id }
        },
        select: { channelId: true, userId: true },
        // Up to the receipt limit for each, as one channel alone was read.
        take: conversations.length * max
    });
    for (const row of rows) {
        const list = others.get(row.channelId) ?? [];
        list.push(row.userId);
        others.set(row.channelId, list);
    }
    const within = [...others].filter(([, list]) => list.length <= max - 1);
    if (within.length === 0) return { audience, others };
    // A conversation's own receipts rule wins inside it, so only the ones that
    // follow each person's setting are asked about it.
    const chatRules = await chatPrivacyIn(within.map(([channelId]) => channelId));
    const ruleOf = (channelId: string) => chatRules.get(channelId)?.receipts ?? "follow";
    const shown = within
        .filter(([channelId]) => ruleOf(channelId) === "follow")
        .flatMap(([, list]) => list);
    // Not resolved as an administrator, for the same reason `receiptStateIn` is
    // not: these are the ticks under somebody's own messages, and the admin
    // exception is about reading somebody else's.
    const allowed =
        shown.length > 0
            ? await receiptsAmong({ id: actor.id, isAdmin: false }, shown)
            : new Set<string>();
    for (const [channelId, list] of within) {
        const rule = ruleOf(channelId);
        const told =
            rule === "follow" ? list.filter((id) => allowed.has(id)) : rule === "on" ? list : [];
        audience.set(channelId, [actor.id, ...told]);
    }
    return { audience, others };
}

/**
 * The ticks for messages that are already on screen.
 *
 * Sending is not the only thing that moves them: the other person reading is,
 * and that happens to a message nothing is going to fetch again. So a screen
 * that has been told somebody caught up asks for the marks by themselves rather
 * than reloading the conversation - which would replace every message on it and
 * take the reader back to the bottom.
 *
 * Computed by the same path the page uses, privacy included, so a reader cannot
 * be shown a receipt the other person's settings withhold.
 */
export async function receiptsFor(
    actor: ChatActor,
    channelId: string,
    messageIds: readonly string[]
): Promise<Record<string, core.MessageReceipt>> {
    await requireChannel(actor, channelId);
    const wanted = [...new Set(messageIds)].slice(0, core.MAX_CHAT_RECEIPTS);
    if (wanted.length === 0) return {};

    const state = await receiptStateIn(actor, channelId);
    if (!state) return {};

    const rows = await prisma.chatMessage.findMany({
        where: { id: { in: wanted }, channelId, authorId: actor.id, deletedAt: null },
        select: { id: true, createdAt: true }
    });
    return Object.fromEntries(rows.map((row) => [row.id, receiptAt(state, row.createdAt)]));
}

/** When one message got where it was going. */
export interface MessageDelivery {
    readonly sentAt: string;
    /**
     * When the other person's device picked it up, and when they saw it.
     *
     * Null for a step that has not happened - and also for one that happened
     * before Polaris recorded the moment, which is why `state` is here too: it
     * is worked out from the marks that have always existed, so an old message
     * can say it was read without inventing an hour for it.
     */
    readonly deliveredAt: string | null;
    readonly readAt: string | null;
    readonly state: core.MessageReceipt;
    /**
     * Where each of the other members stands, in a group. Null in a one-to-one,
     * where the three moments above already are that one person.
     *
     * "unknown" is a member whose ticks are withheld by either side's setting:
     * shown as such, never as having read it.
     */
    readonly readers: readonly MessageReader[] | null;
    /** True in a one-to-one where either side's read-receipt setting withholds
     *  the read: the panel says so instead of "not opened yet", which would be a
     *  claim about something it does not know. */
    readonly readHidden: boolean;
}

/** One member of a group, and how far one message has got with them. */
export type MessageReader = groupReceipts.NamedReceipt;

/**
 * When a message was sent, arrived and was read.
 *
 * Only for the reader's own message where the ticks are drawn - a one-to-one
 * both settings allow, or a group within the receipt cap - which in a group also
 * lists each member and how far they have got.
 * Null when there is nothing to say, which is the panel's cue not to be offered.
 */
export async function deliveryOf(
    actor: ChatActor,
    messageId: string
): Promise<MessageDelivery | null> {
    const row = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: {
            channelId: true,
            authorId: true,
            createdAt: true,
            deletedAt: true,
            deliveredAt: true,
            readAt: true
        }
    });
    if (!row) return null;
    await requireChannel(actor, row.channelId);
    await history.requireReadable(actor, row.channelId, messageId);
    if (row.authorId !== actor.id || row.deletedAt) return null;

    const state = await receiptStateIn(actor, row.channelId);
    if (!state) return null;
    // When the other person read it is exactly what a withheld receipt keeps
    // back, even though the moment is stamped on the message.
    const readShown = state.group || state.marks[0]!.allowed;

    return {
        sentAt: row.createdAt.toISOString(),
        deliveredAt: row.deliveredAt?.toISOString() ?? null,
        readAt: readShown ? (row.readAt?.toISOString() ?? null) : null,
        state: receiptAt(state, row.createdAt),
        readers: state.group ? await readersOf(actor, state, row.createdAt) : null,
        readHidden: !readShown
    };
}

/** Each other member of a group by the name this reader knows them by, read
 *  ones first. Bounded by the marks, which are bounded by the receipt cap. */
async function readersOf(
    actor: ChatActor,
    state: ReceiptState,
    createdAt: Date
): Promise<MessageReader[]> {
    const ids = state.marks.map((mark) => mark.userId);
    const [users, called] = await Promise.all([
        prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
        nicknamesFor(actor.id, ids)
    ]);
    const names = new Map(users.map((user) => [user.id, called.get(user.id) ?? user.name]));
    return groupReceipts.readersAt(
        state.marks.map((mark) => ({ ...mark, name: names.get(mark.userId) ?? "" })),
        createdAt
    );
}

/**
 * Send somebody else's message on to another conversation.
 *
 * Both ends are proved: the reader has to be able to read where it came from -
 * checked inside `send` - and to post where it is going. Without the first, a
 * forward is a way to lift a message out of a room you were never in.
 *
 * The body is the forwarder's own note, and the original travels as the quote
 * rather than as copied text. Copying would strip who said it and when, which is
 * most of what makes a forwarded message worth anything.
 *
 * The author's own setting is the third thing proved. The screen already hides
 * the action for a message that does not allow it, which is where somebody finds
 * out; this is where it is true, because a hidden button is a decoration and an
 * action anybody can call is the actual interface.
 */
export async function forward(
    actor: ChatActor,
    input: core.ChatForwardInput,
    /** The unlock proof for the conversation the original is in. */
    proof?: string | null
): Promise<string> {
    await requireForwardable(actor, input.messageId, proof);

    // The note as written, empty included: a space was here to get past the
    // blank-body rule, and it left a message whose text was one space.
    // A note sent translated carries its record like any other message would.
    const translation = input.note && input.translation ? { translation: input.translation } : {};
    return send(
        actor,
        { channelId: input.channelId, body: input.note, parentId: null, ...translation },
        [],
        {
            messageId: input.messageId,
            forwarded: true
        }
    );
}

/**
 * Whether this message may be passed on into `channelId` as a new sealed
 * message (docs/chat-e2ee-mls.md, "Sealed forwards"): every rule `forward`
 * holds a forward to, asked before the forwarder's page seals its content
 * into a new message of its own. That message goes through the ordinary
 * sealed send, which proves the forwarder may write where it is going; this
 * is the half only the source can answer - readable here, not view once, not
 * an invitation or a live location, the author allows it, and the
 * conversation it was said in lets nothing out under advanced privacy.
 *
 * Binding on honest pages only, as everything about sealed content is: the
 * server never sees what is carried, so a page that skips this could paste
 * it anyway. What it does settle is that the app never offers the move.
 */
export async function requireSealedForward(
    actor: ChatActor,
    input: { readonly messageId: string; readonly channelId: string },
    /** The unlock proof for the conversation the original is in. */
    proof?: string | null
): Promise<void> {
    const source = await requireForwardable(actor, input.messageId, proof);
    await requireChannel(actor, input.channelId);
    // Within the same conversation nothing leaves it, as a plain forward there.
    if (source !== input.channelId && (await isShielded(source))) {
        throw new ChatRuleError({ key: "errors.privateChatNoForward" });
    }
}

/**
 * The checks on the original that every forward makes, plain or sealed.
 * Answers the conversation it was said in.
 */
async function requireForwardable(
    actor: ChatActor,
    messageId: string,
    proof?: string | null
): Promise<string> {
    const original = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: {
            id: true,
            channelId: true,
            authorId: true,
            deletedAt: true,
            body: true,
            kind: true,
            components: true,
            // A file meant to be seen once is not passed on, here any more than
            // from the menu that no longer offers it.
            attachments: { where: { viewOnce: true }, select: { id: true }, take: 1 },
            // A live location is the sender's moving position, never passed on.
            location: { select: { mode: true } },
            audience: true
        }
    });
    if (!original || original.deletedAt || isEphemeral(original.audience)) {
        throw new ChatAccessError({ key: "errors.messageGone" });
    }
    if (original.attachments.length > 0)
        throw new ChatAccessError({ key: "errors.viewOnceNotForwarded" });
    // An invitation is for the person it was sent to, and a live location for
    // the people its sender chose; the menu does not offer passing either on,
    // and neither does a request made without the menu.
    const blocked = forwardBlock({
        ...original,
        components: storedComponents(original.components)
    });
    if (blocked) throw new ChatAccessError({ key: `errors.${blocked}NotForwarded` });
    await requireAgeCleared(actor, original.channelId);
    await history.requireReadable(actor, original.channelId, messageId);
    await requireUnlocked(actor, original.channelId, proof);
    if (
        original.authorId &&
        !(await maySee(original.authorId, "forwarding", { id: actor.id, isAdmin: false }))
    ) {
        throw new ChatAccessError({ key: "errors.forwardingRefused" });
    }
    return original.channelId;
}

/** The buttons or form an app stored on a message, as stored: even ones no longer readable count against a forward. */
function storedComponents(raw: unknown): readonly unknown[] | null {
    return Array.isArray(raw) ? raw : null;
}

/**
 * Keep a message, or stop keeping it. Returns whether it is kept now.
 *
 * Anybody who can read the message can keep it, including in a channel they
 * reach through the space rather than by membership: a bookmark is about the
 * reader, and nothing about it is visible to anybody else.
 */
export async function star(actor: ChatActor, messageId: string): Promise<boolean> {
    const message = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: { channelId: true, audience: true }
    });
    if (!message || isEphemeral(message.audience))
        throw new ChatAccessError({ key: "errors.messageGone" });
    await requireChannel(actor, message.channelId);
    await history.requireReadable(actor, message.channelId, messageId);

    const existing = await prisma.chatStar.findUnique({
        where: { messageId_userId: { messageId, userId: actor.id } },
        select: { id: true }
    });
    if (existing) {
        await prisma.chatStar.delete({ where: { id: existing.id } });
        return false;
    }
    await prisma.chatStar.create({ data: { messageId, userId: actor.id } });
    return true;
}

/**
 * Everything this reader kept, newest first.
 *
 * Re-checked against the channel on the way out rather than trusted from the
 * star: somebody removed from a private channel keeps their bookmarks as rows,
 * and this is where they stop being readable.
 */
export async function starred(
    actor: ChatActor,
    limit = 100,
    /** Only the ones from this conversation - WhatsApp's starred list for one
     *  chat, reached from that chat. */
    channelId: string | null = null,
    /** The unlock proof for that conversation, when it is behind the chat lock. */
    proof?: string | null
): Promise<ChatMessageView[]> {
    if (channelId) await requireUnlocked(actor, channelId, proof);
    const stars = await prisma.chatStar.findMany({
        where: {
            userId: actor.id,
            message: {
                ...(channelId ? { channelId } : {}),
                ...ageClearedWhere(actor.id),
                AND: [history.notExpiredClause(), history.notHiddenClause(actor.id)]
            }
        },
        orderBy: { createdAt: "desc" },
        take: limit,
        select: { message: { select: MESSAGE_SELECT } }
    });
    if (stars.length === 0) return [];

    // A star outlives what it points at being deleted for this reader - by the
    // timer, by them, or by clearing the chat - so each is checked against the
    // floor of its conversation like any other read.
    const [reachable, concealed, floors] = await Promise.all([
        reachableChannelIds(actor),
        channelId ? null : concealedFor(actor.id),
        history.historyFloors(actor.id, [...new Set(stars.map((entry) => entry.message.channelId))])
    ]);
    const rows = stars
        .map((entry) => entry.message)
        .filter(
            (row) =>
                reachable.has(row.channelId) &&
                row.deletedAt === null &&
                !concealed?.locked.has(row.channelId) &&
                history.isReadable(floors.get(row.channelId), row.createdAt, row.expiresAt)
        );
    return decorateMessages(actor, rows);
}

/**
 * Take every star this reader set off, or every one in one conversation. Only
 * their own rows: nothing about it is visible to anybody else, so nothing else
 * needs checking. Returns how many went.
 */
export async function unstarAll(
    actor: ChatActor,
    channelId: string | null = null
): Promise<number> {
    const result = await prisma.chatStar.deleteMany({
        where: { userId: actor.id, ...(channelId ? { message: { channelId } } : {}) }
    });
    return result.count;
}

/** Say that somebody is composing, and which way. Nothing is stored: it is true
 *  for a few seconds and then it is not, and a table would only ever hold stale
 *  rows. */
export async function announceTyping(
    actor: ChatActor & { name: string },
    channelId: string,
    activity: core.ChatActivity = "typing"
): Promise<void> {
    await requireChannel(actor, channelId);
    publishChatChange({
        channelId,
        kind: "typing",
        actorId: actor.id,
        actorName: actor.name,
        activity
    });
}

export const MESSAGE_SELECT = {
    id: true,
    channelId: true,
    authorId: true,
    kind: true,
    body: true,
    parentId: true,
    replyToId: true,
    forwarded: true,
    replyCount: true,
    lastReplyAt: true,
    editedAt: true,
    deletedAt: true,
    expiresAt: true,
    keptExpiresAt: true,
    keepable: true,
    createdAt: true,
    webhookId: true,
    authorLabel: true,
    authorAvatarUrl: true,
    agent: true,
    publishedFromId: true,
    publishedFromChannelId: true,
    translation: true,
    components: true,
    audience: true,
    // Whether the row is sealed (docs/chat-e2ee-mls.md); the sealed bytes are read apart, by `read-sealed`.
    e2eeEpoch: true,
    // Who a sealed one names, said by its device beside the seal (`sealed-mentions.ts`): for the reader's mark.
    e2eeMentions: true,
    e2eeRoomMention: true
} as const;

interface Row {
    id: string;
    channelId: string;
    authorId: string | null;
    kind: string;
    body: string;
    parentId: string | null;
    replyToId: string | null;
    forwarded: boolean;
    replyCount: number;
    lastReplyAt: Date | null;
    editedAt: Date | null;
    deletedAt: Date | null;
    /** When it disappears. Optional so a read that selected its own columns
     *  still decorates. */
    expiresAt?: Date | null;
    /** Set while somebody keeps it (`keep.ts`), and whether its author lets
     *  it be kept. Optional for the same reason. */
    keptExpiresAt?: Date | null;
    keepable?: boolean;
    createdAt: Date;
    /** Posted through a webhook, and the name it posted under. Optional so a
     *  read that selected its own columns (search) still decorates. */
    webhookId?: string | null;
    authorLabel?: string | null;
    authorAvatarUrl?: string | null;
    /** The assistant that wrote it, for one answering a mention. */
    agent?: string | null;
    /** Copied from an announcement channel it follows - see `follows.ts`. */
    publishedFromId?: string | null;
    publishedFromChannelId?: string | null;
    /** `{ from, to, original }` when it was sent translated - see
     *  `core.readSentTranslation`. Optional for the same reason as above. */
    translation?: unknown;
    /** Buttons and forms under it - see `message-components`. */
    components?: unknown;
    /** Who an ephemeral answer is for - see `ephemeral`. Empty is everybody. */
    audience?: readonly string[];
    /** Set on a sealed message (the epoch it was sealed in). */
    e2eeEpoch?: bigint | null;
    /** Who a sealed message names, and the room mention - see `sealed-mentions.ts`. Optional as above. */
    e2eeMentions?: readonly string[];
    e2eeRoomMention?: string | null;
}

/** The buttons and forms a message carries; none once it is deleted. */
function componentsView(row: Pick<Row, "deletedAt" | "components">): {
    components?: MessageComponent[];
} {
    if (row.deletedAt || row.components == null) return {};
    const components = readComponents(row.components);
    return components.length ? { components } : {};
}

/** The translation note on a message, as one reader may see it. */
export function translatedView(
    row: Pick<Row, "authorId" | "deletedAt" | "translation">,
    viewerId: string
): { translated?: NonNullable<ChatMessageView["translated"]> } {
    if (row.deletedAt) return {};
    const record = core.readSentTranslation(row.translation);
    if (!record) return {};
    return {
        translated: {
            from: record.from,
            to: record.to,
            ...(row.authorId === viewerId ? { original: record.original } : {})
        }
    };
}

/**
 * The reactions on a page of messages, already counted by the database.
 *
 * One row per emoji per message plus the reader's own presses, never one row per
 * person: a message a million people reacted to costs what one with a single
 * reaction does.
 */
async function reactionTallies(
    readerId: string,
    messageIds: readonly string[]
): Promise<{
    tallies: { messageId: string; emoji: string; count: number; lastAt: Date | null }[];
    mine: Set<string>;
}> {
    if (messageIds.length === 0) return { tallies: [], mine: new Set() };
    const where = { messageId: { in: [...messageIds] } };
    const [groups, own] = await Promise.all([
        prisma.chatReaction.groupBy({
            by: ["messageId", "emoji"],
            where,
            _count: { _all: true },
            _max: { createdAt: true }
        }),
        prisma.chatReaction.findMany({
            where: { ...where, userId: readerId },
            select: { messageId: true, emoji: true }
        })
    ]);
    return {
        tallies: groups.map((group) => ({
            messageId: group.messageId,
            emoji: group.emoji,
            count: group._count._all,
            lastAt: group._max.createdAt
        })),
        mine: new Set(own.map((row) => `${row.messageId}/${row.emoji}`))
    };
}

/**
 * Fill in the two things a message row does not carry: who wrote it and what is
 * on it.
 *
 * Exported because search builds the same views from rows it selected itself,
 * and a second copy of this would be a second place for a message to be drawn
 * without its reactions.
 *
 * Both in one query for the whole page rather than per message. Author names are
 * looked up rather than joined - `authorId` is deliberately not a foreign key,
 * so a join would drop every message written by somebody who has since deleted
 * their account, which is the opposite of what a record of a conversation is
 * for.
 */
export async function decorateMessages(
    actor: ChatActor,
    rows: readonly Row[]
): Promise<ChatMessageView[]> {
    if (rows.length === 0) return [];

    const authorIds = [
        ...new Set(rows.map((row) => row.authorId).filter((id): id is string => id !== null))
    ];
    const quotedIds = [
        ...new Set(rows.map((row) => row.replyToId).filter((id): id is string => id !== null))
    ];
    // The people a line Polaris wrote itself names - "Ada added Grace". They
    // have no author row to be found through, so they join the same lookup and
    // are resolved the same way, which is what keeps a notice calling somebody
    // what they are called now rather than what they were called in March.
    const noticeIds = [
        ...new Set(
            rows.filter((row) => row.kind === "system").flatMap((row) => noticePeople(row.body))
        )
    ];
    // The links in the page, looked up in one query rather than one per message.
    // Nothing is fetched here: a read path that could reach out to a third party
    // is a read path that hangs when they are slow.
    // The address this deployment answers on, for the bodies that still carry a
    // full `https://` one: anything written in the composer had its links folded
    // to a `polaris:` address when it was pasted, and needs no origin at all. A
    // body written before Chat knew its own links, or sent through the API,
    // does - and a page with no absolute address in it does not ask at all,
    // which is nearly every page.
    //
    // The lookups below that need nothing but the rows are asked together with
    // it: one after another they were a round trip each in front of every page
    // somebody opened or scrolled up into.
    const [origin, receipts, sealedChannels, mayForward, shielded, autoLoads, keeps, shut] =
        await Promise.all([
            polarisOrigin(anyAbsolute(rows.map((row) => row.body))),
            // How far the reader's own messages got, in a one-to-one conversation where
            // both sides allow it. Worked out once for the page rather than per message:
            // it is one other person and two timestamps.
            receiptStateFor(actor, rows),
            // In a sealed conversation the reactions are sealed sets the reader's browser opens and adds in.
            sealedConversations(rows.map((row) => row.channelId)),
            // Who lets this reader pass their messages on. Not an administrator question
            // and deliberately not given one: chat has no instance-wide override, and a
            // setting about your own words is the last place to introduce the first.
            allowedBy({ id: actor.id, isAdmin: false }, "forwarding", authorIds),
            // Conversations with advanced chat privacy on, whose messages go nowhere.
            shieldedAmong(rows.map((row) => row.channelId)),
            // Whose pictures load on their own for this reader (ledger row 5).
            // A lookup that fails draws pictures as before rather than failing the page.
            autoLoadAuthors(actor.id, authorIds).catch((): "all" => "all"),
            // Disappearing messages somebody keeps, and whether this reader may.
            keepStates(
                actor,
                rows.map((row) => ({
                    ...row,
                    expiresAt: row.expiresAt ?? null,
                    audience: row.audience ?? []
                }))
            ),
            // One query for the page, the same shape as the nicknames below: a block is
            // per reader, so it cannot be answered where the messages are.
            blockedBy(actor.id, authorIds)
        ]);

    const links = new Map<string, string>();
    for (const row of rows) {
        if (row.deletedAt) continue;
        const link = core.firstLink(row.body);
        // Never our own. Fetching Polaris's own page to describe it back to
        // somebody already inside it is what this used to do, and the card it
        // drew said less than the address it replaced - the reference below is
        // what that link becomes instead.
        if (link && !referenceFromUrl(link, origin)) links.set(row.id, link);
    }
    // Where previews are off, the link is not one: no card, no player, nothing
    // asked of the site. The address stays in the text (`link-preview-policy.ts`).
    // A sealed row's link is inside its seal, so the reader's page is told whether it may draw one.
    const linked = rows.filter(
        (row) => links.has(row.id) || (row.e2eeEpoch != null && !row.deletedAt)
    );
    const withheld = linked.length > 0 ? await previewsWithheld(linked) : new Set<string>();
    for (const id of withheld) links.delete(id);

    // The polls on this page, with their answers and their tallies. Only the
    // rows that are one and are still there: a deleted poll is a tombstone like
    // any other deleted message, and drawing a card under it would be offering a
    // vote on something that has been taken back.
    const pollIds = rows
        .filter((row) => row.kind === "poll" && row.deletedAt === null)
        .map((row) => row.id);

    const locationIds = rows
        .filter((row) => row.kind === "location" && row.deletedAt === null)
        .map((row) => row.id);

    // Only the messages with an address in them can have a flagged link, which
    // on most pages is none - and then this asks nothing.
    const linkedIds = rows
        .filter((row) => row.deletedAt === null && row.body.includes("://"))
        .map((row) => row.id);

    const [authors, reactions, files, stars, quoted, previews, polls, flags, places] =
        await Promise.all([
            authorIds.length || noticeIds.length
                ? prisma.user.findMany({
                      where: { id: { in: [...new Set([...authorIds, ...noticeIds])] } },
                      select: { id: true, name: true }
                  })
                : Promise.resolve([]),
            reactionTallies(
                actor.id,
                rows.map((row) => row.id)
            ),
            prisma.chatAttachment.findMany({
                where: { messageId: { in: rows.map((row) => row.id) } },
                orderBy: { createdAt: "asc" },
                select: {
                    id: true,
                    name: true,
                    size: true,
                    waveform: true,
                    posterPath: true,
                    spoiler: true,
                    borrowed: true,
                    width: true,
                    height: true,
                    thumbhash: true,
                    sealed: true,
                    messageId: true,
                    durationMs: true,
                    contentType: true,
                    viewOnce: true,
                    viewSeconds: true,
                    captured: true,
                    path: true,
                    // Whether this reader has had their one look, and how many have.
                    opens: { where: { userId: actor.id }, select: { userId: true }, take: 1 },
                    _count: { select: { opens: true } }
                }
            }),
            prisma.chatStar.findMany({
                where: { userId: actor.id, messageId: { in: rows.map((row) => row.id) } },
                select: { messageId: true }
            }),
            quotedIds.length
                ? prisma.chatMessage.findMany({
                      where: { id: { in: quotedIds } },
                      select: {
                          id: true,
                          channelId: true,
                          ...AUTHOR_SELECT,
                          kind: true,
                          body: true,
                          // A sealed one's words are on the reader's device only (`withOpened` fills the quote).
                          e2eeEpoch: true,
                          deletedAt: true,
                          createdAt: true,
                          expiresAt: true
                      }
                  })
                : Promise.resolve([]),
            knownPreviews([...links.values()]),
            pollsFor(actor.id, pollIds),
            flaggedLinksFor(linkedIds),
            locationsFor(locationIds)
        ]);

    // The quoted messages have authors of their own, and they are usually
    // already in the page - but not always, which is why they join the lookup
    // rather than being read out of it.
    // A line Polaris wrote has nobody behind it but names people of its own,
    // which the quote line reads out the way the line itself does.
    const quoteAuthorIds = [
        ...quoted.map((row) => row.authorId),
        ...quoted.filter((row) => row.kind === "system").flatMap((row) => noticePeople(row.body))
    ].filter(
        (id): id is string => id !== null && !authorIds.includes(id) && !noticeIds.includes(id)
    );
    const quoteAuthors = quoteAuthorIds.length
        ? await prisma.user.findMany({
              where: { id: { in: [...new Set(quoteAuthorIds)] } },
              select: { id: true, name: true }
          })
        : [];

    // What this reader calls people, laid over what those people are called.
    // One query for the page: a nickname is per reader, so it cannot be resolved
    // where the names are, and a lookup per message would be fifty of them.
    const called = await nicknamesFor(actor.id, [...authorIds, ...quoteAuthorIds, ...noticeIds]);

    const pointedAt = new Map<string, string[]>();
    for (const row of rows) {
        const keys = chatReferencesIn(row.body, origin);
        if (keys.length > 0) pointedAt.set(row.id, keys);
    }
    const references = await resolveChatReferences(actor, [...pointedAt.values()].flat());
    const invitedTo = new Map<string, string[]>();
    for (const row of rows) {
        if (row.deletedAt) continue;
        const codes = core.inviteCodesIn(row.body, origin);
        if (codes.length > 0) invitedTo.set(row.id, codes);
    }
    const groupInvitedTo = new Map<string, string[]>();
    for (const row of rows) {
        if (row.deletedAt) continue;
        const ids = core.groupInviteIdsIn(row.body, origin);
        if (ids.length > 0) groupInvitedTo.set(row.id, ids);
    }
    const [inviteCardsFound, groupInviteCardsFound] = await Promise.all([
        inviteCards(actor, [...invitedTo.values()].flat()),
        groupInviteCards(actor, [...groupInvitedTo.values()].flat())
    ]);
    // The webhooks on this page that have a picture of their own - asked only
    // for messages that did not name one, and not at all on most pages.
    const facelessHooks = [
        ...new Set(
            rows.filter((row) => row.webhookId && !row.authorAvatarUrl).map((row) => row.webhookId!)
        )
    ];
    const hookFaces = new Map(
        facelessHooks.length
            ? (
                  await prisma.chatWebhookAvatar.findMany({
                      where: { webhookId: { in: facelessHooks } },
                      select: { webhookId: true, updatedAt: true }
                  })
              ).map((face) => [face.webhookId, face.updatedAt] as const)
            : []
    );
    const names = new Map(
        [...authors, ...quoteAuthors].map((author) => [
            author.id,
            called.get(author.id) ?? author.name
        ])
    );
    const quoteFloors = await history.historyFloors(
        actor.id,
        quoted.map((row) => row.channelId)
    );
    const quoteHidden = new Set(
        quoted
            .filter(
                (row) =>
                    !history.isReadable(
                        quoteFloors.get(row.channelId),
                        row.createdAt,
                        row.expiresAt
                    )
            )
            .map((row) => row.id)
    );
    const quotes = new Map(quoted.map((row) => [row.id, row]));
    const quotedElsewhere = rows.some((row) => {
        const original = row.replyToId ? quotes.get(row.replyToId) : undefined;
        return original !== undefined && original.channelId !== row.channelId;
    });
    const quoteReachable = quotedElsewhere ? await reachableChannelIds(actor) : new Set<string>();
    const kept = new Set(stars.map((row) => row.messageId));
    /**
     * The messages on this page that name the reader.
     *
     * Worked out once for the page rather than once per message: the teams behind
     * a `@team` are a query, and the parse behind the rest is the expensive part
     * of answering at all. A page where nothing carries an `@` or an address pays
     * for neither, which is nearly every page.
     *
     * The same function the notifications are decided with, deliberately: two
     * answers to "does this name me" is how a room ends up telling somebody
     * about a message it then draws like every other one.
     *
     * What is deliberately not carried over is the gating around that function.
     * A notification is held back by a mute, by a block, by being away when an
     * `@here` went out; the mark is not. A mark is not an interruption - it is
     * what makes the message findable once somebody does scroll back to it, and
     * the reader who muted the room is exactly who will be scrolling.
     *
     * The reader's own messages only for what reaches everybody it names -
     * `@everyone`, `@here`, a team they are on - since the one who sent it is in
     * that room too; naming yourself is not being named. A deleted one has no
     * body left to be named in.
     */
    const worthParsing = rows.some(
        (row) => row.body.includes("@") || row.body.includes("polaris:")
    );
    const teams = worthParsing ? await readerTeams(actor.id) : new Set<string>();
    const mentioned = new Set(
        rows
            .filter(
                (row) =>
                    row.deletedAt === null &&
                    (mentionsReader(row.body, actor.id, teams, row.authorId === actor.id) ||
                        sealedNamesReader(row, actor.id, row.authorId === actor.id))
            )
            .map((row) => row.id)
    );
    const onMessageFiles = new Map<string, ChatAttachmentView[]>();
    for (const file of files) {
        const bucket = onMessageFiles.get(file.messageId) ?? [];
        bucket.push({
            id: file.id,
            name: file.name,
            size: Number(file.size),
            waveform: file.waveform,
            hasPoster: file.posterPath !== null && !file.viewOnce,
            // A view-once file is a closed card: nothing about it is drawn.
            width: file.viewOnce ? null : file.width,
            height: file.viewOnce ? null : file.height,
            thumbhash: file.viewOnce ? null : file.thumbhash,
            spoiler: file.spoiler,
            durationMs: file.durationMs,
            contentType: file.contentType,
            inline: isInlineImage(file.contentType) && !file.viewOnce,
            borrowed: file.borrowed,
            ...(file.sealed ? { sealed: true } : {}),
            ...(file.viewOnce
                ? {
                      viewOnce: {
                          seconds: file.viewSeconds,
                          captured:
                              file.captured === "camera" || file.captured === "gallery"
                                  ? file.captured
                                  : null,
                          opened: file.opens.length > 0,
                          openedCount: file._count.opens,
                          gone: viewOnceSpent(file.path)
                      }
                  }
                : {})
        });
        onMessageFiles.set(file.messageId, bucket);
    }
    const onMessage = new Map<
        string,
        Map<string, { emoji: string; count: number; mine: boolean }>
    >();
    const newest = new Map<string, number>();
    for (const reaction of reactions.tallies) {
        const bucket = onMessage.get(reaction.messageId) ?? new Map();
        // A space's emoji is counted by its id, so two presses either side of a
        // rename are one reaction. The text kept is the newest one pressed.
        const key = core.parseCustomEmojiToken(reaction.emoji)?.id ?? reaction.emoji;
        const tally = bucket.get(key) ?? { emoji: reaction.emoji, count: 0, mine: false };
        tally.count += reaction.count;
        const at = reaction.lastAt?.getTime() ?? 0;
        if (at >= (newest.get(`${reaction.messageId}/${key}`) ?? -1)) {
            newest.set(`${reaction.messageId}/${key}`, at);
            tally.emoji = reaction.emoji;
        }
        if (reactions.mine.has(`${reaction.messageId}/${reaction.emoji}`)) tally.mine = true;
        bucket.set(key, tally);
        onMessage.set(reaction.messageId, bucket);
    }

    return rows.map((row) => {
        const notice =
            row.kind === "system" && !row.deletedAt ? noticeParts(row.body, names, actor.id) : null;
        return {
            id: row.id,
            channelId: row.channelId,
            authorId: row.authorId,
            // A webhook's message has no account behind it; the name it posted
            // under is the whole of who wrote it.
            authorName: authorNameOf(row, names),
            ...(row.webhookId ? { fromWebhook: true } : {}),
            ...(row.publishedFromId
                ? {
                      published: true,
                      ...(row.publishedFromChannelId
                          ? {
                                publishedFrom: {
                                    channelId: row.publishedFromChannelId,
                                    messageId: row.publishedFromId
                                }
                            }
                          : {})
                  }
                : {}),
            ...faceOf(webhookFace(row, hookFaces)),
            ...(row.agent ? { fromAgent: row.agent } : {}),
            ...componentsView(row),
            ...(isEphemeral(row.audience) ? { ephemeral: true } : {}),
            ...(row.e2eeEpoch != null && !row.deletedAt
                ? {
                      sealed: true,
                      ...(row.editedAt ? { sealedEditedAt: row.editedAt.toISOString() } : {})
                  }
                : {}),
            kind: row.kind as core.ChatMessageKind,
            body: row.deletedAt ? "" : notice ? noticeString(notice) : row.body,
            ...(notice ? { notice } : {}),
            parentId: row.parentId,
            replyCount: row.replyCount,
            lastReplyAt: row.lastReplyAt?.toISOString() ?? null,
            edited: row.editedAt !== null,
            deleted: row.deletedAt !== null,
            ...(row.expiresAt ? { expiresAt: row.expiresAt.toISOString() } : {}),
            ...(keeps.has(row.id) ? { keep: keeps.get(row.id) } : {}),
            ...(row.keepable === false ? { keepable: false } : {}),
            ...translatedView(row, actor.id),
            reactions: [...(onMessage.get(row.id) ?? new Map())]
                .map(([, tally]) => ({ emoji: tally.emoji, count: tally.count, mine: tally.mine }))
                // Most-reacted first, then by emoji so the order is stable between
                // renders when two have the same count.
                .sort(
                    (left, right) =>
                        right.count - left.count || left.emoji.localeCompare(right.emoji)
                ),
            ...(sealedChannels.has(row.channelId) ? { sealedReactions: true } : {}),
            attachments: onMessageFiles.get(row.id) ?? [],
            poll: polls.get(row.id) ?? null,
            location: places.get(row.id) ?? null,
            quote: quoteViewOf(row, quotes, names, quoteReachable, quoteHidden, actor.id),
            starred: kept.has(row.id),
            blocked: row.authorId !== null && shut.has(row.authorId),
            mentionsYou: mentioned.has(row.id),
            references: (pointedAt.get(row.id) ?? [])
                .map((key) => references.get(key))
                .filter((found): found is ChatReferenceView => found !== undefined),
            invites: (invitedTo.get(row.id) ?? [])
                .map((code) => inviteCardsFound.get(code))
                .filter((card): card is ChatInviteCard => card !== undefined),
            groupInvites: (groupInvitedTo.get(row.id) ?? [])
                .map((id) => groupInviteCardsFound.get(id))
                .filter((card): card is ChatGroupInviteCard => card !== undefined),
            // A message whose author has since deleted their account carries no
            // setting to honor, and a deleted one has nothing left to send.
            // Nor one carrying a file meant to be seen once: a forward would be a
            // second copy of exactly what was not to be kept.
            shielded: shielded.has(row.channelId),
            ...(autoLoads === "all" || (row.authorId !== null && autoLoads.has(row.authorId))
                ? {}
                : { autoLoad: false }),
            forwardable:
                row.deletedAt === null &&
                !shielded.has(row.channelId) &&
                // Shown to one reader only; the server refuses passing it on too.
                !isEphemeral(row.audience) &&
                (row.authorId === null || mayForward.has(row.authorId)) &&
                !(onMessageFiles.get(row.id) ?? []).some((file) => file.viewOnce) &&
                // Nor an invitation meant for one person, nor a live location
                // (`private-invitation.ts`).
                forwardBlock({
                    body: row.body,
                    kind: row.kind,
                    location: places.get(row.id),
                    components: storedComponents(row.components)
                }) === null,
            link: links.get(row.id) ?? null,
            ...(row.e2eeEpoch != null && !row.deletedAt && !withheld.has(row.id)
                ? { sealedPreviews: true }
                : {}),
            preview: previewOf(row, links, previews),
            previewPending: pendingOf(row, links, previews),
            flaggedLinks: flags.get(row.id) ?? [],
            receipt: receiptFor(row, actor, receipts),
            createdAt: row.createdAt.toISOString()
        };
    });
}

/** How far the other people in a conversation have got. Null when there is
 *  nobody whose ticks are the reader's to see. */
interface ReceiptState {
    /** A group rather than a one-to-one, which is what decides whether there is
     *  a list of people to show. */
    readonly group: boolean;
    /** One per other member: a single one in a one-to-one. */
    readonly marks: readonly groupReceipts.MemberMark[];
}

/**
 * The other side's marks, if this is a conversation that has ticks at all.
 *
 * Deliberately narrow. Only a conversation of people rather than a room in a
 * space: a one-to-one, or a group no larger than `GROUP_RECEIPT_MAX_MEMBERS`.
 * Only where the settings allow it, asked of each member in both directions,
 * because a receipt you can see and they cannot is a mirror rather than a
 * setting. In a group, a member whose ticks are withheld stays in the list as
 * unknown, so the message never reads as seen by everybody on their behalf.
 * And nothing at all in a page with none of the reader's own messages in it,
 * which costs the lookup nothing.
 */
async function receiptStateFor(
    actor: ChatActor,
    rows: readonly Row[]
): Promise<ReceiptState | null> {
    const mine = rows.filter((row) => row.authorId === actor.id && !row.deletedAt);
    if (mine.length === 0) return null;
    return receiptStateIn(actor, mine[0]!.channelId);
}

/** The same question asked of a conversation rather than of a page of it, for the
 *  screen that only wants the marks. */
async function receiptStateIn(actor: ChatActor, channelId: string): Promise<ReceiptState | null> {
    const [channel, chatRules] = await Promise.all([
        prisma.chatChannel.findUnique({
            where: { id: channelId },
            select: { kind: true, spaceId: true }
        }),
        chatPrivacyOf(channelId)
    ]);
    if (!channel || channel.spaceId) return null;
    if (channel.kind !== "dm" && channel.kind !== "group") return null;
    // The conversation's own rule wins inside it: "off" draws no ticks for
    // anybody, "on" draws everybody's whatever their accounts say.
    if (chatRules.receipts === "off") return null;

    // One past the cap, so a conversation over it is recognized without reading
    // all of it.
    const others = await prisma.chatChannelMember.findMany({
        where: { channelId, userId: { not: actor.id } },
        select: { userId: true, lastReadAt: true, lastSeenAt: true, lastDeliveredAt: true },
        orderBy: { userId: "asc" },
        take: groupReceipts.GROUP_RECEIPT_MAX_MEMBERS
    });
    if (others.length === 0) return null;

    // The reader is not resolved as an administrator here: these are their own
    // messages in their own conversation, and the admin exception is about
    // reading somebody else's.
    const allowed = await receiptsAmong(
        { id: actor.id, isAdmin: false },
        others.map((other) => other.userId),
        chatRules.receipts
    );

    const marks = others.map((other) => ({
        userId: other.userId,
        readAt: groupReceipts.seenAt(other),
        deliveredAt: other.lastDeliveredAt,
        allowed: allowed.has(other.userId)
    }));
    // Withheld read receipts still draw one tick and then two, never the color
    // (see `ticksShown`): a one-to-one where either side turned them off reads
    // as delivered at most, which is what WhatsApp shows in the same case.
    return groupReceipts.ticksShown(marks) ? { group: channel.kind === "group", marks } : null;
}

/** The ticks for one message. */
function receiptFor(
    row: Row,
    actor: ChatActor,
    state: ReceiptState | null
): core.MessageReceipt | null {
    if (!state || row.authorId !== actor.id || row.deletedAt) return null;
    return receiptAt(state, row.createdAt);
}

/** Which tick one of the reader's own messages has earned, given how far the
 *  others have got. */
function receiptAt(state: ReceiptState, createdAt: Date): core.MessageReceipt {
    return groupReceipts.receiptAmong(state.marks, createdAt);
}

/** The card under one message, or null when there is no link or nothing is yet
 *  known about it. */
function previewOf(
    row: Row,
    links: ReadonlyMap<string, string>,
    previews: ReadonlyMap<string, KnownPreview>
): LinkPreviewView | null {
    const link = links.get(row.id);
    return link ? (previews.get(link)?.view ?? null) : null;
}

/**
 * Whether this message's link is one worth asking about.
 *
 * Either nobody has looked yet, or what was found has gone stale - a page that
 * said nothing an hour ago is worth one more try, since "nothing" is as often
 * about a slow site or a network that was down as about the page. What is not
 * done is asking on every render: that would be a request per drawn card for a
 * page that has already answered.
 */
function pendingOf(
    row: Row,
    links: ReadonlyMap<string, string>,
    previews: ReadonlyMap<string, KnownPreview>
): boolean {
    const link = links.get(row.id);
    if (link === undefined) return false;
    const known = previews.get(link);
    return known === undefined || known.askAgain;
}

/** The quote line for one message, or null when it stands alone. */
function quoteViewOf(
    row: Row,
    quotes: ReadonlyMap<
        string,
        {
            id: string;
            channelId: string;
            authorId: string | null;
            authorLabel?: string | null;
            webhookId?: string | null;
            agent?: string | null;
            kind: string;
            body: string;
            e2eeEpoch?: bigint | number | null;
            deletedAt: Date | null;
        }
    >,
    names: ReadonlyMap<string, string>,
    reachable: ReadonlySet<string>,
    hidden: ReadonlySet<string>,
    viewerId: string
): ChatQuoteView | null {
    if (!row.replyToId) return null;
    const original =
        row.forwarded || !hidden.has(row.replyToId) ? quotes.get(row.replyToId) : undefined;
    // The column survives the message it pointed at being deleted, so the
    // absence is said rather than swallowed: an answer with no visible question
    // is worse than one that admits the question is gone.
    if (!original) {
        return {
            id: row.replyToId,
            channelId: null,
            authorName: null,
            excerpt: "",
            deleted: true,
            forwarded: row.forwarded
        };
    }
    return {
        id: original.id,
        channelId:
            (original.channelId === row.channelId || reachable.has(original.channelId)) &&
            !hidden.has(original.id)
                ? original.channelId
                : null,
        authorName: authorNameOf(original, names),
        ...(!row.forwarded &&
        original.channelId === row.channelId &&
        !hidden.has(original.id) &&
        !original.deletedAt &&
        original.kind !== "system" &&
        original.authorId &&
        !original.webhookId &&
        !original.agent
            ? { authorId: original.authorId }
            : {}),
        // The words, not the Markdown they were written in. A quote that read
        // "```py print(1) ```" showed the reader the fence rather than the code.
        excerpt: original.deletedAt ? "" : quotedWords(original, names, viewerId),
        deleted: original.deletedAt !== null,
        forwarded: row.forwarded,
        ...(original.kind === "system" ? { notice: true as const } : {}),
        ...(original.e2eeEpoch != null && !original.deletedAt && !hidden.has(original.id)
            ? { sealed: true as const }
            : {})
    };
}

/**
 * What a quote line says the quoted message said.
 *
 * A line Polaris wrote is read the way the line itself is drawn - current
 * names, "You" for the reader - rather than as the mentions it is stored as.
 * One drawn as a card (a game, a server) carries a marker rather than words,
 * so it quotes as nothing and the line says what kind of message it was.
 */
function quotedWords(
    original: { kind: string; body: string },
    names: ReadonlyMap<string, string>,
    viewerId: string
): string {
    if (original.kind !== "system") return plainExcerpt(original.body, QUOTE_LENGTH);
    if (activityIdIn(original.body) || gameServerIdIn(original.body)) return "";
    return noticeExcerpt(original.body, names, viewerId, QUOTE_LENGTH);
}

function faceOf(face: string | null): { webhookAvatar?: string } {
    return face ? { webhookAvatar: face } : {};
}
