/**
 * A Chat message, shown to its reader inside the game they are playing.
 *
 * Somebody on a game server is not looking at Polaris: the toast in the corner
 * of a tab they are not in, and the chime from a laptop across the room, reach
 * nobody. So an account that asks for it gets its messages in the game's own
 * chat as well, where only that player sees them.
 *
 * Who gets one is exactly who the corner note would have been for - the same
 * mute, a mention getting through it the same way, the same "all / mentions / nothing" level, the same blocks, read through
 * the same functions - and then only the accounts whose Minecraft toggle is on
 * for that kind of message (`in-game-choice.ts`): direct messages and groups of
 * up to `SMALL_GROUP_SIZE`, or channels and larger groups; both by default.
 * Which game, which player and whether they are on is
 * the app's business, behind `relayChatMessage`; core knows nothing of any game.
 *
 * A sealed message carries no words the server can read. Where a game shows
 * the conversation to everybody playing, the game bridge - a member the server
 * runs there, `e2ee/sealed-game.ts` - opens it and the game shows its words;
 * everywhere else, a reader's own copy included, it goes in with none, which
 * the game draws as "Sent a message".
 *
 * Never awaited by the send and never able to fail it: a message going out
 * matters more than any echo of it.
 */

import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { blockedBy } from "@/lib/blocks";
import { channelRelayer, chatRelayAccounts, chatRelayer } from "@/lib/app-extensions/registry";
import { conversationName, filesLabel } from "./toasts";
import { plainExcerpt } from "@/components/rich-text/excerpt";
import type { RelayedChannelMessage } from "@/lib/app-extensions/types";
import {
    SMALL_GROUP_SIZE,
    STORED_WITH_ROW,
    messageRowsOf,
    type MessageRow
} from "./in-game-choice";
import { messageable, reachableChannelIds } from "./access";
import { mentionsReader, muteStates, notifyLevels, readerTeams } from "./notify";

/** How much of a message goes into the game: a line of chat, not an essay. */
export const RELAY_EXCERPT = 200;

/** The most of a poll's answers carried into the game; the rest are in Polaris. */
const POLL_OPTIONS = 10;

/** The most readers one message is relayed to. A room of hundreds is a channel
 *  rather than somebody waiting for you, and the game chat is not the place for
 *  a whole server's worth of traffic. */
const MOST_READERS = 50;

/** The most accounts looked at for one channel message, most of whom will not
 *  be reading that channel at all. */
const MOST_CANDIDATES = 200;

/**
 * Show a message that has just been sent to whoever asked to see their messages
 * in a game. Resolves when every relay has been attempted; failures are logged
 * and swallowed.
 */
export async function relayToGames(messageId: string): Promise<void> {
    const [relay, shown] = await Promise.all([chatRelayer(), channelRelayer()]);
    if (!relay && !shown) return;

    const message = await prisma.chatMessage.findUnique({
        where: { id: messageId },
        select: {
            id: true,
            kind: true,
            body: true,
            authorId: true,
            channelId: true,
            deletedAt: true,
            forwarded: true,
            replyToId: true,
            e2eeEpoch: true,
            attachments: {
                orderBy: { createdAt: "asc" },
                select: { name: true, contentType: true, spoiler: true }
            },
            poll: {
                select: { options: { orderBy: { position: "asc" }, select: { text: true } } }
            },
            channel: { select: { spaceId: true, name: true, kind: true } }
        }
    });
    if (!message || message.deletedAt || !message.authorId) return;
    const authorId = message.authorId;
    const { channelId, channel } = message;
    const text = plainExcerpt(message.body, RELAY_EXCERPT);
    const files = filesLabel(message.attachments);
    const poll =
        message.kind === "poll" && message.poll
            ? message.poll.options.slice(0, POLL_OPTIONS).map((option) => option.text)
            : null;

    // A channel a game shows to everybody playing, whoever is reading: the
    // operator who linked it decided that, not each reader. Named by the
    // conversation's own name - a group without one is not called after its
    // members in front of people who are not in it.
    if (shown && channel.kind !== "dm") {
        const opened = message.e2eeEpoch !== null ? await openedForGame(channelId, message.id) : null;
        await shown({
            channelId,
            authorId,
            conversation: channel.name || "Group",
            ...(opened ?? { text, files, poll }),
            forwarded: message.forwarded
        });
    }
    if (!relay) return;

    const readers = await readersOf(channelId, channel.spaceId, authorId);
    if (readers.length === 0) return;
    // The same mutes as the corner note, a mention getting through them, and
    // a reply to somebody naming them as much as their name does.
    const [mutes, quoted] = await Promise.all([
        muteStates([channelId], readers),
        message.replyToId && !message.forwarded
            ? prisma.chatMessage.findUnique({
                  where: { id: message.replyToId },
                  select: { authorId: true }
              })
            : null
    ]);

    // A channel is called by its name; only a direct message or a group needs
    // the people in it, and only once somebody is going to be shown it.
    const [author, members] = await Promise.all([
        prisma.user.findUnique({ where: { id: authorId }, select: { name: true } }),
        channel.spaceId
            ? []
            : prisma.chatChannelMember.findMany({
                  where: { channelId },
                  select: { userId: true, user: { select: { name: true } } }
              })
    ]);

    let relayed = 0;
    for (const reader of readers) {
        if (relayed >= MOST_READERS) break;
        const repliedTo = quoted?.authorId === reader;
        const state = mutes(channelId, reader);
        if (!(await interrupts(reader, state, channelId, authorId, message.body, repliedTo))) {
            continue;
        }
        relayed += 1;
        await relay({
            userId: reader,
            author: author?.name || "Somebody",
            conversation: conversationName({ ...channel, members }, reader),
            inChannel: channel.spaceId !== null,
            text,
            files,
            poll,
            forwarded: message.forwarded,
            channelId
        });
    }
}

/**
 * A sealed message's words, files and poll answers as the game bridge opens
 * them, shaped as a plain message's are; null when it does not open (no game
 * shows the conversation, sealed chat is off, or it was sealed before the
 * bridge joined), so the game shows it without words.
 */
async function openedForGame(
    channelId: string,
    messageId: string
): Promise<Pick<RelayedChannelMessage, "text" | "files" | "poll"> | null> {
    const { openForGame } = await import("./e2ee/sealed-game");
    const content = await openForGame(channelId, messageId).catch((error: unknown) => {
        console.error("polaris: the game bridge could not open a sealed message:", error);
        return null;
    });
    if (!content) return null;
    return {
        text: plainExcerpt(content.body, RELAY_EXCERPT),
        files: filesLabel(
            (content.files ?? []).map((file) => ({
                name: file.name,
                contentType: file.type,
                spoiler: file.spoiler ?? false
            }))
        ),
        poll: content.poll ? content.poll.options.slice(0, POLL_OPTIONS) : null
    };
}

/**
 * The accounts that have it on and can read this conversation now, as the
 * corner note decides that: the same reach, and the same `chat.use`.
 *
 * A direct message or a group is read only by its members, so they are the
 * whole list: each one it is on for, direct messages counting a group of up to
 * `SMALL_GROUP_SIZE` and channels a larger one. A channel in a space is
 * also read by everybody who reaches the space or was handed the room, with no
 * row of their own on it, so it starts from the accounts it is on for channels for
 * - and, since that is everybody who has not chosen, only those an app says are
 * playing right now, so the list is as long as who is on rather than as long as
 * the instance. An older app that cannot say gets the capped scan instead.
 */
async function readersOf(
    channelId: string,
    spaceId: string | null,
    authorId: string
): Promise<string[]> {
    const candidates = spaceId
        ? await everythingReaders(authorId)
        : await groupMembers(channelId, authorId);
    if (candidates.length === 0) return [];

    const allowed = await messageable(candidates);
    const reading: string[] = [];
    for (const userId of candidates) {
        if (allowed.has(userId) && (await reachableChannelIds({ id: userId })).has(channelId)) {
            reading.push(userId);
        }
    }
    return reading;
}

/** The stored values under which a member or an account has `row` on. */
function switchedOn(row: MessageRow) {
    return { OR: [{ inGameMessages: null }, { inGameMessages: { in: [...STORED_WITH_ROW[row]] } }] };
}

/** The row a direct message or a group of `size` people falls under. */
function rowOfGroup(size: number): MessageRow {
    return size <= SMALL_GROUP_SIZE ? "chat.direct" : "chat.rooms";
}

/** The accounts it is on for channels for, among those playing right now when the
 *  apps can say who that is. */
async function everythingReaders(authorId: string): Promise<string[]> {
    const playing = await chatRelayAccounts();
    if (playing) playing.delete(authorId);
    if (playing && playing.size === 0) return [];
    const users = await prisma.user.findMany({
        where: {
            id: playing ? { in: [...playing] } : { not: authorId },
            ...switchedOn("chat.rooms")
        },
        select: { id: true },
        orderBy: { id: "asc" },
        take: MOST_CANDIDATES
    });
    return users.map((user) => user.id);
}

/** The members of a direct message or group it is on for, asked of the
 *  database before the cap so a large group's members it is on for are not cut. */
async function groupMembers(channelId: string, authorId: string): Promise<string[]> {
    const size = await prisma.chatChannelMember.count({ where: { channelId } });
    const members = await prisma.chatChannelMember.findMany({
        where: { channelId, userId: { not: authorId }, user: switchedOn(rowOfGroup(size)) },
        select: { userId: true, user: { select: { inGameMessages: true } } },
        orderBy: { userId: "asc" },
        take: MOST_CANDIDATES
    });
    return groupCandidates(members, authorId, size);
}

/** The members of a direct message or group it is on for, as `readersOf` says. */
export function groupCandidates(
    members: readonly { userId: string; user: { inGameMessages: string | null } }[],
    authorId: string,
    size: number = members.length
): string[] {
    const row = rowOfGroup(size);
    return members
        .filter((member) => member.userId !== authorId)
        .filter((member) => messageRowsOf(member.user.inGameMessages).includes(row))
        .map((member) => member.userId);
}

/**
 * Whether this message is one the corner note would have told this reader
 * about: not a conversation set to nothing, named in it where it is set to
 * mentions or muted - by itself or with Chat as a whole - unless the mute
 * holds mentions too, and not from somebody they blocked.
 */
async function interrupts(
    reader: string,
    mute: core.ChatMuteState,
    channelId: string,
    authorId: string,
    body: string,
    repliedTo: boolean
): Promise<boolean> {
    const level = (await notifyLevels(reader, [channelId])).get(channelId) ?? "all";
    if (level === "none") return false;
    if (level === "mentions" || core.chatMuteHolds(mute, false)) {
        const named = repliedTo || mentionsReader(body, reader, await readerTeams(reader));
        if (!named || core.chatMuteHolds(mute, true)) return false;
    }
    return !(await blockedBy(reader, [authorId])).has(authorId);
}
