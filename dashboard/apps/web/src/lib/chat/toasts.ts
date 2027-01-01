/**
 * What a message looks like when it is announced rather than read.
 *
 * Chat needed a way to tell somebody a message arrived while they were in Tasks
 * or in Drive, and the notifications table was the wrong place for it: that is a
 * record - a list somebody goes back to and clears - and a chat message is not.
 * Fifty of them in an afternoon would bury the four notifications that mattered.
 * So this writes nothing at all. It is read off the live frame, shown for a few
 * seconds, and gone.
 *
 * Three things are decided here rather than in the browser, because all three
 * are about access or about somebody's settings:
 *
 * - only conversations this reader is actually in;
 * - in a muted one - the conversation, or Chat as a whole - only a message
 *   that names them or replies to them, unless the mute holds mentions too
 *   (`core.chatMuteHolds`), muted being worked out rather than read, since a
 *   mute with an end that has passed is not a mute;
 * - never one they set to nothing, and in one they set to mentions only the
 *   messages that name them or the room - the standing preference beside the
 *   mute, which is the whole of what a toast, a sound and a desktop notice
 *   obey;
 * - never a conversation the reader has open and in front of them, in any
 *   window of any device - the browser showing it silences the desktop app
 *   behind it, and the other way round. Asked of the presence registry
 *   (`notifications/presence`), which only holds tabs that are visible and
 *   focused; the windows cannot ask each other, since the app and a browser
 *   share no storage;
 * - never somebody they have blocked, which is the same rule as the mute and a
 *   stronger one: a mute silences a room, and this silences a person in every
 *   room at once;
 * - the text is the excerpt, not the Markdown, and never the reader's own
 *   message - and when the body has no words, what was sent instead (a photo,
 *   a GIF, a voice message), with a preview of the first attachment beside it.
 */

import { AUTHOR_SELECT, authorNameOf } from "./author-name";
import { prisma } from "@polaris/db";
import { redactAlert } from "./chat-lock";
import * as core from "@polaris/core";
import { blockedBy } from "@/lib/blocks";
import { ageClearedWhere } from "./age-gate";
import { isVoiceFileName } from "./voice-name";
import { plainExcerpt } from "@/components/rich-text/excerpt";
import { reachableChannelIds, type ChatActor } from "./access";
import { isInlineImage, isPlayableMedia } from "./attachments";
import { mentionsReader, muteStates, notifyLevels, readerTeams, repliesToReader, sealedNamesReader } from "./notify";
import * as history from "./history-visibility";
import { showsConversation } from "./message-alert";
import { isViewingWhere } from "@/lib/notifications/presence";

/** How much of a message the toast carries. A line, like every other
 *  notification anywhere. */
const EXCERPT = 90;

/** How many conversations one announcement covers. A burst bigger than this is
 *  somebody catching up, and a stack of toasts is not how they should find out. */
const MOST_CHANNELS = 6;

/** How old a message can be and still be worth announcing. The frame that
 *  triggered this is seconds old; anything older came back with it and has been
 *  waiting, which is the unread badge's job rather than a toast's. */
const RECENT_MS = 60_000;

/** How far down one conversation is read to find its newest message. More than
 *  one because the newest may be from somebody blocked, and then the answer is
 *  nothing rather than whatever they said before it. */
const NEWEST = 4;

/** How far down a conversation followed for mentions is read. Further, and it
 *  has to be: the message that names somebody is usually not the newest one, and
 *  a share of one window across every conversation would lose it behind a burst
 *  in a busier room - which is the room somebody sets this on. */
const SIFTED = 60;

/**
 * The picture a toast can show for what was sent.
 *
 * Only an image, or a video with a still, and never a spoiler: a covered file is
 * covered so nobody sees it without choosing to, and a toast is not a choice.
 */
export interface MessageToastMedia {
    readonly kind: "image" | "video";
    /** Where the picture is served from, through the same access check as the
     *  conversation. */
    readonly src: string;
}

/** One arrival, as the toast draws it. */
export interface MessageToast {
    readonly channelId: string;
    readonly messageId: string;
    /** What the conversation is called, from this reader's side: a channel's
     *  name, or whoever is in the direct message. */
    readonly conversation: string;
    /** Whether it is a channel rather than a direct message, which decides
     *  whether the line reads "Ana" or "Ana in #general". */
    readonly inChannel: boolean;
    /** Whether it is a one-to-one direct message, so the conversation is the
     *  person rather than a channel or a group. */
    readonly direct: boolean;
    readonly authorId: string | null;
    readonly authorName: string;
    /** The words, or what was sent when there are none - never empty. */
    readonly excerpt: string;
    readonly media: MessageToastMedia | null;
    readonly at: string;
    /** Behind the reader's chat lock: every field above that would say what
     *  was sent, or by whom, is empty - see `redactAlert`. */
    readonly locked?: boolean;
    /** A sealed message (docs/chat-e2ee-mls.md): the server holds no words for
     *  it, so `excerpt` is what was sent in general until the device opens it. */
    readonly sealed?: boolean;
}

/** The fields of an attachment a toast is described from. */
interface ToastFile {
    readonly id: string;
    readonly name: string;
    readonly contentType: string;
    readonly posterPath: string | null;
    readonly spoiler: boolean;
    readonly viewOnce?: boolean;
}

function isVideo(contentType: string): boolean {
    return isPlayableMedia(contentType) && contentType.toLowerCase().startsWith("video/");
}

function isAudio(contentType: string): boolean {
    return isPlayableMedia(contentType) && contentType.toLowerCase().startsWith("audio/");
}

/** What one or more files are, in a few words: "a photo", "3 videos", or the
 *  file's own name. Null for none. */
function filesPhrase(files: readonly Pick<ToastFile, "name" | "contentType" | "spoiler">[]): {
    readonly phrase: string;
    readonly named: boolean;
} | null {
    const [first] = files;
    if (!first) return null;
    if (files.length > 1) {
        const count = files.length;
        if (files.every((file) => file.spoiler))
            return { phrase: `${count} spoilers`, named: false };
        if (files.some((file) => file.spoiler)) return { phrase: `${count} files`, named: false };
        if (files.every((file) => isInlineImage(file.contentType)))
            return { phrase: `${count} photos`, named: false };
        if (files.every((file) => isVideo(file.contentType)))
            return { phrase: `${count} videos`, named: false };
        return { phrase: `${count} files`, named: false };
    }
    if (first.spoiler) return { phrase: "a spoiler", named: false };
    if (isInlineImage(first.contentType)) {
        return first.contentType.toLowerCase().startsWith("image/gif")
            ? { phrase: "a GIF", named: false }
            : { phrase: "a photo", named: false };
    }
    if (isVideo(first.contentType)) return { phrase: "a video", named: false };
    if (isAudio(first.contentType) && isVoiceFileName(first.name)) {
        return { phrase: "a voice message", named: false };
    }
    return { phrase: first.name, named: true };
}

/**
 * What a message with no words in it sent, in words.
 *
 * A photo, a GIF or a voice note arrives with an empty body, and a toast that
 * reads nothing under somebody's name says nothing happened.
 */
export function describeFiles(files: readonly ToastFile[]): string {
    const what = filesPhrase(files);
    return what ? `Sent ${what.phrase}` : "Sent a message";
}

/**
 * The files a message carries, as a label to set beside its words: "Photo",
 * "Voice message", "3 files", or the file's name. Null for none. A spoiler is
 * only ever called one, never named or described.
 */
export function filesLabel(
    files: readonly Pick<ToastFile, "name" | "contentType" | "spoiler">[]
): string | null {
    const what = filesPhrase(files);
    if (!what) return null;
    if (what.named) return what.phrase;
    const bare = what.phrase.replace(/^an? /, "");
    return `${bare.charAt(0).toUpperCase()}${bare.slice(1)}`;
}

/** What a conversation is called from one reader's side: a channel's name, or
 *  whoever else is in the direct message or group. */
export function conversationName(
    channel: {
        readonly spaceId: string | null;
        readonly name: string;
        readonly members: readonly {
            readonly userId: string;
            readonly user: { readonly name: string };
        }[];
    },
    readerId: string
): string {
    if (channel.spaceId) return channel.name;
    const others = channel.members
        .filter((member) => member.userId !== readerId)
        .map((member) => member.user.name);
    return channel.name || others.join(", ") || "Direct message";
}

/** The picture to show for these files, when the first one has one to show. */
export function previewOf(files: readonly ToastFile[]): MessageToastMedia | null {
    const [first] = files;
    // Neither a covered file nor one to be seen once on a phone is shown here.
    if (!first || first.spoiler || first.viewOnce) return null;
    const src = `/api/chat/attachments/${first.id}`;
    if (isInlineImage(first.contentType)) return { kind: "image", src };
    if (isVideo(first.contentType) && first.posterPath)
        return { kind: "video", src: `${src}?poster=1` };
    return null;
}

/**
 * The newest message in each of these conversations, for whoever is being told.
 *
 * The channel ids arrive from a browser, so they are intersected with what this
 * reader can reach rather than trusted - the whole answer is somebody else's
 * conversation otherwise.
 */
export async function messageToasts(
    actor: ChatActor,
    channelIds: readonly string[],
    options: {
        /** Keep a conversation the reader is viewing. For looking up what a
         *  notice already on screen announced, not for announcing anything. */
        readonly includeViewed?: boolean;
    } = {}
): Promise<MessageToast[]> {
    const reachable = await reachableChannelIds(actor);
    const now = Date.now();
    const asked = [...new Set(channelIds)]
        .filter((id) => reachable.has(id))
        // Open in front of the reader somewhere: the line is on a screen they
        // are looking at, so no window chimes or raises a notice for it. Read
        // from memory, a handful of entries per account, before any query.
        .filter(
            (id) =>
                options.includeViewed === true ||
                !isViewingWhere(actor.id, (path) => showsConversation(path, id), now)
        )
        .slice(0, MOST_CHANNELS);
    if (asked.length === 0) return [];

    const [memberships, levels, mutes] = await Promise.all([
        prisma.chatChannelMember.findMany({
            where: { userId: actor.id, channelId: { in: asked } },
            select: {
                channelId: true,
                locked: true,
                lastReadAt: true,
                channel: { select: { matchRoom: true } }
            }
        }),
        notifyLevels(actor.id, asked),
        muteStates(asked, [actor.id])
    ]);
    // How far the reader has read in each. Sending a message wakes every other
    // tab and the desktop app with a "posted" frame for that conversation, and
    // the newest message in it that is not the reader's own is then the one
    // they were answering - read already, and announced with a chime as if it
    // had just arrived. Nothing at or before the read mark is news.
    const readUpTo = new Map(
        memberships.flatMap((row) => (row.lastReadAt ? [[row.channelId, row.lastReadAt.getTime()]] : []))
    );
    const locked = new Set(memberships.filter((row) => row.locked).map((row) => row.channelId));
    // A match's conversation is read in the match, and interrupts nowhere else.
    const matches = new Set(
        memberships.filter((row) => row.channel?.matchRoom).map((row) => row.channelId)
    );

    // What each of them is allowed to interrupt with. A conversation set to
    // nothing is dropped here, and so is one whose mute holds even a mention;
    // one set to mentions, or muted - by itself or with Chat as a whole - keeps
    // its place and has its messages sifted below, because the newest message
    // in it is usually not the one that names anybody.
    const mentionsOnly = new Set<string>();
    const wanted: string[] = [];
    for (const id of asked) {
        const state = mutes(id, actor.id);
        if (matches.has(id)) continue;
        if (levels.get(id) === "none" || core.chatMuteHolds(state, true)) continue;
        wanted.push(id);
        if (levels.get(id) === "mentions" || core.chatMuteHolds(state, false)) mentionsOnly.add(id);
    }
    if (wanted.length === 0) return [];

    const since = new Date(Date.now() - RECENT_MS);
    // A conversation followed for mentions is read on its own and read deeper.
    // Sharing one window across all of them looks the same until a busy room is
    // in it, and then that room's traffic pushes everybody else's mention out of
    // the window and the mention is never announced at all - Chat writes no
    // record for one, so it is lost rather than waiting in the bell.
    const sifted = wanted.filter((id) => mentionsOnly.has(id));
    const plain = wanted.filter((id) => !mentionsOnly.has(id));
    const [teams, windows] = await Promise.all([
        // Only where something is being sifted: everywhere else a `@team` is
        // just another message, which is already being announced.
        sifted.length ? readerTeams(actor.id) : Promise.resolve(new Set<string>()),
        Promise.all([
            ...(plain.length ? [recentIn(actor.id, plain, since, plain.length * NEWEST)] : []),
            ...sifted.map((id) => recentIn(actor.id, [id], since, SIFTED))
        ])
    ]);
    // Newest first within each window, which is all the loop below reads, and no
    // conversation is in two of them.
    const rows = windows.flat();
    // A reply to something the reader wrote names them as much as their name
    // does. Only asked where something is being sifted, in one read.
    const replied = await repliesToReader(
        actor.id,
        rows.map((row) =>
            mentionsOnly.has(row.channelId) && !row.forwarded ? row.replyToId : null
        )
    );

    // The author is not a relation - a message outlives the account that wrote
    // it - so the names are a second, small lookup.
    const authorIds = [...new Set(rows.map((row) => row.authorId).filter((id) => id !== null))];
    const authors = authorIds.length
        ? await prisma.user.findMany({
              where: { id: { in: authorIds } },
              select: { id: true, name: true }
          })
        : [];
    const names = new Map(authors.map((author) => [author.id, author.name]));

    // Applied after the read rather than inside it, so one conversation whose
    // newest message is from a blocked account falls through to nothing rather
    // than announcing whatever they said before it.
    const blocked = await blockedBy(
        actor.id,
        rows.map((row) => row.authorId).filter((id): id is string => id !== null)
    );

    const seen = new Set<string>();
    const toasts: MessageToast[] = [];
    for (const row of rows) {
        if (seen.has(row.channelId)) continue;
        // Newest first, so everything after this one in the conversation was
        // read as well.
        if (row.createdAt.getTime() <= (readUpTo.get(row.channelId) ?? -Infinity)) {
            seen.add(row.channelId);
            continue;
        }
        // Not `seen` on the way past: the next message down in the same
        // conversation may be the one that named them, and a channel followed
        // for mentions is announced by the mention rather than by whatever was
        // said after it.
        if (
            mentionsOnly.has(row.channelId) &&
            !mentionsReader(row.body, actor.id, teams) &&
            !sealedNamesReader(row, actor.id) &&
            !(row.replyToId && !row.forwarded && replied.has(row.replyToId))
        ) {
            continue;
        }
        if (row.authorId && blocked.has(row.authorId)) {
            seen.add(row.channelId);
            continue;
        }
        seen.add(row.channelId);

        const toast: MessageToast = {
            channelId: row.channelId,
            messageId: row.id,
            conversation: conversationName(row.channel, actor.id),
            inChannel: row.channel.spaceId !== null,
            direct: row.channel.kind === "dm",
            authorId: row.authorId,
            authorName: authorNameOf(row, names) || "Somebody",
            excerpt: plainExcerpt(row.body, EXCERPT) || describeFiles(row.attachments),
            media: previewOf(row.attachments),
            at: row.createdAt.toISOString(),
            ...(row.e2eeEpoch != null ? { sealed: true } : {})
        };
        toasts.push(locked.has(row.channelId) ? redactAlert(toast) : toast);
    }
    return toasts;
}

/**
 * The recent messages of these conversations, newest first, up to `take`.
 *
 * One shape for both windows so the two reads cannot drift apart in what they
 * select or in what they leave out. Never the reader's own: the tab that sent it
 * is already showing it, and the other tabs of the same person do not need
 * telling.
 */
async function recentIn(userId: string, channelIds: readonly string[], since: Date, take: number) {
    const floors = await history.historyFloors(userId, channelIds);
    return prisma.chatMessage.findMany({
        where: {
            channelId: { in: [...channelIds] },
            deletedAt: null,
            createdAt: { gte: since },
            authorId: { not: userId },
            ...ageClearedWhere(userId),
            AND: [history.readableWhere(floors, userId)]
        },
        orderBy: { createdAt: "desc" },
        take,
        select: {
            id: true,
            channelId: true,
            body: true,
            // Who a sealed one names, said by its device beside the seal (`sealed-mentions.ts`).
            e2eeMentions: true,
            e2eeRoomMention: true,
            e2eeEpoch: true,
            createdAt: true,
            ...AUTHOR_SELECT,
            replyToId: true,
            forwarded: true,
            // In the order they were sent, which is the order the message draws
            // them - the first is the one a toast shows.
            attachments: {
                orderBy: { createdAt: "asc" },
                select: {
                    id: true,
                    name: true,
                    contentType: true,
                    posterPath: true,
                    spoiler: true,
                    viewOnce: true
                }
            },
            channel: {
                select: {
                    name: true,
                    kind: true,
                    spaceId: true,
                    members: { select: { userId: true, user: { select: { name: true } } } }
                }
            }
        }
    });
}
