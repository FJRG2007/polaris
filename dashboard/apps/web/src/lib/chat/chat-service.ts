/**
 * Spaces, channels and who is in them.
 *
 * Everything here takes an actor and answers through `access.ts` first, without
 * exception: there is no "internal" entry point that skips the check because the
 * caller already knows. Messages live next door in `messages.ts` - the split is
 * where the rail ends and the conversation begins, which is also where the read
 * volume changes by two orders of magnitude.
 */

import * as policy from "./e2ee/encryption-policy";
import { requireUnrestricted } from "./spam-restriction";
import { can } from "@polaris/auth";
import * as core from "@polaris/core";
import type { ChatGameLinkView } from "./game-links";
import { publishChatChange } from "./live";
import { groupOwnerId } from "./ownership";
import { z } from "zod";
import { prisma, type Prisma } from "@polaris/db";
import { receiptsAmong } from "@/lib/privacy-service";
import * as groupReceipts from "./group-receipts";
import { lastMessages, withReceipt, type ChatLastMessage } from "@/lib/chat/last-messages";
import { nicknamesFor } from "@/lib/contact-names";
import { dropGrantsFor, grantedSubjects } from "@/lib/access/grants";
import { discardChannelFiles } from "./attachments";
import { discardAvatars } from "@/lib/avatar-service";
import { readsOrgWhere } from "@/lib/orgs/org-service";
import { postNotice, postSpaceNotice } from "./notices";
import { groupRefusals, refuseGroupStrangers } from "./group-reach";
import { landsInRequests } from "./message-requests";
import { inviteToGroup } from "./group-invites";
import { selfConversationName } from "./self-name";
import { blockedBetween, blockedBy } from "@/lib/blocks";
import { discardSpaceEmoji } from "./custom-emoji";
import { currentChatOrgId, orgChatPeople, readableChatScopes } from "./isolation";
import {
    // enigma: predates the namespace-import rule; converting its call sites is its own change.
    ChatAccessError,
    ChatRuleError,
    channelAccess,
    messageable,
    picturesAllowed,
    pinsAllowed,
    invitesAllowed,
    roomMentionsAllowed,
    sendClosed,
    membershipReach,
    reachableSpaceIds,
    requireChannel,
    requireSpace,
    spaceAccess,
    type ChatActor,
    type ChatErrorText
} from "./access";
import * as history from "./history-visibility";
import { inBatches } from "./bounded";
import { concealedFrom, listedFor } from "./chat-lock";
import { badgeClearedAt, laterMark } from "@/lib/badge-seen";
import { applyDefaultTimer, chatPrivacyIn, type ChatPrivacyRules } from "./vanish";
import { forgetSpaceModeration } from "./space-moderation";
import { conversationSealed } from "./e2ee/sealed-conversation";

/** A space as the rail draws it. */
export interface ChatSpaceView {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly color: string;
    readonly visibility: core.ChatSpaceVisibility;
    readonly orgId: string | null;
    readonly orgName: string | null;
    readonly archived: boolean;
    /** What this reader may do in it, so the UI hides what it would refuse. */
    readonly access: "member" | "admin" | "owner";
    /** How much of it may interrupt this reader, and what every channel in it
     *  means by "follow the server". Nothing to do with the mute on a
     *  conversation, which is a silence with an end. */
    readonly notifyLevel: core.ChatNotifyLevel;
}

/** A heading inside a space. */
export interface ChatCategoryView {
    readonly id: string;
    readonly spaceId: string;
    readonly name: string;
}

/** A conversation in the rail: a channel, or a direct message. */
export interface ChatChannelView {
    readonly id: string;
    readonly spaceId: string | null;
    /** The heading it sits under, or null for the ones above the first one. */
    readonly categoryId: string | null;
    readonly kind: core.ChatChannelKind;
    /** Whether this is the conversation with yourself, pinned at the top. */
    readonly self?: boolean;
    /** For a channel, its name. For a direct message, who is in it - resolved
     *  here because "who is in it" is the name, and the client has no roster. */
    readonly name: string;
    readonly topic: string;
    readonly private: boolean;
    readonly archived: boolean;
    readonly lastMessageAt: string | null;
    /** The newest message, for a direct message or a group. Null in a space. */
    readonly last: ChatLastMessage | null;
    /** How many messages this reader has not seen. Zero for a channel they have
     *  never opened and nothing has happened in. */
    readonly unread: number;
    readonly muted: boolean;
    /** How much of this conversation is worth interrupting for. `inherit` is
     *  whatever its space says, and is what a channel says until somebody has
     *  chosen otherwise. Separate from the mute below it, and it leaves the
     *  unread count alone: it decides what interrupts, not what is counted. */
    readonly notifyLevel: core.ChatChannelNotifyLevel;
    /** This reader's live translation here - theirs alone, and off until they
     *  turn it on. */
    readonly translation: core.ChatTranslationPrefs;
    /** Whether this reader keeps it at the top of their list. Theirs alone -
     *  pinning a conversation says nothing to the other people in it. */
    readonly pinned: boolean;
    /** Behind this reader's chat lock code - theirs alone. Its last message is
     *  left out of the list while it is. */
    readonly locked: boolean;
    /** Out of this reader's list until a message arrives, unless muted. */
    readonly hidden: boolean;
    /** When the quiet ends, or null when it does not - either because the
     *  conversation is not muted or because it was muted with no end. */
    readonly mutedUntil: string | null;
    /** Whether this reader's mute holds back a mention of them too. Theirs
     *  alone, and kept across mutes. */
    readonly muteMentions: boolean;
    /** Whether this reader administers the conversation, which is what decides
     *  whether the screen offers them anything only a moderator may do. Always
     *  false in a direct message, where everybody in one is equal in it. */
    readonly mayAdminister: boolean;
    /** Whether this reader may open or close the channel - the space's people,
     *  not the channel's, since it decides who in the space reaches it. Only
     *  decides what the screen offers; saving asks the same question again. */
    readonly mayChangePrivacy: boolean;
    /** Whether this reader may take somebody else's message out of it. The same
     *  as administering it, plus the person whose group it is - a group has no
     *  administrators, so without this nobody could do anything about what is
     *  posted into one. */
    readonly mayModerate: boolean;
    /** Whether this reader may put a picture on it - the space's people for a
     *  channel, whoever started it for a group. Only decides what the screen
     *  offers; the route that stores the bytes asks the same question again. */
    readonly mayPicture: boolean;
    /** Whether this reader may pin a message here for everybody - see
     *  `pinsAllowed`. Only decides what the screen offers; pinning asks the same
     *  question again. */
    readonly mayPin: boolean;
    /** Who runs a group, so the screen can offer them the things only they may
     *  do. Null for everything that is not a group. */
    readonly ownerId: string | null;
    /** Whether the owner has let the rest of the group change how it looks. */
    readonly membersMayEdit: boolean;
    /** Whether the owner has let the rest of the group add people to it. */
    readonly membersMayInvite: boolean;
    /** Whether people who join later read earlier history: "inherit", "on" or
     *  "off" as stored, and the space default an "inherit" follows (null
     *  outside a space). */
    readonly newcomerHistory: string;
    readonly spaceNewcomerHistory: boolean | null;
    /** Whether this reader may change that default for the whole space. */
    readonly mayManageSpaceDefault: boolean;
    /** Whether this reader may add people here. Only decides what the screen
     *  offers; adding asks the same question again. */
    readonly mayInvite: boolean;
    /** Whether the owner has let the rest of the group use `@everyone` and
     *  `@here`. */
    readonly membersMayMention: boolean;
    /** Whether this reader may use `@everyone` and `@here` here. Only decides
     *  what the composer offers; sending asks the same question again. */
    readonly mayMentionRoom: boolean;
    /** Whether the space lets members who do not run it use @everyone and
     *  @here. False outside a space. */
    readonly membersMayMentionEveryone: boolean;
    /** Whether anybody may post here, or only whoever runs it (the group's
     *  owner, a space channel's administrators). */
    readonly membersMaySend: boolean;
    /** A voice channel run as a stage: newcomers listen until invited to
     *  speak. Absent is an ordinary room. */
    readonly stage?: boolean;
    /** Whether anybody in this group may keep a disappearing message, or only
     *  its owner (`keep.ts`). Absent is yes. */
    readonly membersMayKeep?: boolean;
    /** Whether this reader may post here as far as that switch goes. Only
     *  decides what the composer draws; sending asks `requirePostable`. */
    readonly maySend: boolean;
    /** Advanced chat privacy: no Polar, downloads or forwarding here. */
    readonly advancedPrivacy: boolean;
    /** How long somebody waits between messages here, in seconds. Zero is off.
     *  Read by the composer so the wait is shown while it applies rather than
     *  discovered by being refused. */
    readonly slowmode: number;
    /** How many people a voice channel holds at once. Zero is no limit, and is
     *  what every other kind of conversation reads. */
    readonly userLimit: number;
    /** What its pictures are before anybody looks - see `CHAT_CONTENT_MODES`.
     *  Always `default` for a direct message or a group. */
    readonly contentMode: core.ChatContentMode;
    /** Whether this reader has said they are an adult here. Only read when the
     *  channel is age-restricted; true everywhere else, so nothing gates. */
    readonly ageConfirmed: boolean;
    /** The other people in a direct message, for the avatars beside it. Empty
     *  for a named channel, where the name is the whole label. */
    readonly others: readonly { id: string; name: string }[];
    /**
     * Whether this reader has blocked the person on the other end of a
     * one-to-one conversation. Always false anywhere else.
     *
     * Carried so the composer can say so and offer to lift it, rather than
     * taking a message and refusing it. Only the reader's own decision: a block
     * held against them is not theirs to be told about, and this field never
     * says anything about one.
     */
    readonly blocked: boolean;
    /** What an app has linked this conversation to - a game server whose call
     *  or channel it is - for the badge beside its name. Usually empty. */
    readonly gameLinks: readonly ChatGameLinkView[];
}

export interface ChatMemberView {
    readonly userId: string;
    readonly name: string;
    readonly role: string;
}

/** How many unread messages a badge counts up to before it says "more". Reading
 *  past this is somebody scrolling, not somebody catching up on a number. */
const UNREAD_CAP = 99;

/** The most rows one channel's unread read may return: one past the cap, so the
 *  badge can tell 99 from "more", and never the channel's whole history. */
export const UNREAD_LIMIT = UNREAD_CAP + 1;

/** How many channels' unread reads run at once. A rail of hundreds is read a few
 *  at a time instead of holding the pool. */
export const UNREAD_CONCURRENCY = 8;

/** Said the same way wherever it is refused, because it is one situation and the
 *  next step is the same: an administrator switches the chat on for them. */
const NO_CHAT: ChatErrorText = { key: "errors.chatOff" };

/**
 * Said wherever a block is what refuses, and deliberately vague.
 *
 * One sentence for both directions and no name in it. Which of the two people
 * decided, and which person it was, are the two things this must not give away:
 * a refusal that says "they have blocked you" is the block telling the person
 * it was set against, and one that names who in a group of five is the same
 * leak with an extra step.
 */
const NO_REACH: ChatErrorText = { key: "errors.cannotStartConversation" };

// ---------------------------------------------------------------------------
// Spaces
// ---------------------------------------------------------------------------

/** Every space this person can reach, ordered as the rail shows them. */
export async function listSpaces(actor: ChatActor): Promise<ChatSpaceView[]> {
    const ids = await reachableSpaceIds(actor);
    if (ids.size === 0) return [];

    const [spaces, memberships, preferences] = await Promise.all([
        prisma.chatSpace.findMany({
            where: { id: { in: [...ids] } },
            orderBy: [{ order: "asc" }, { createdAt: "asc" }],
            select: {
                id: true,
                name: true,
                description: true,
                color: true,
                visibility: true,
                orgId: true,
                archived: true,
                ownerId: true,
                org: { select: { name: true } }
            }
        }),
        prisma.chatSpaceMember.findMany({
            where: { userId: actor.id, spaceId: { in: [...ids] } },
            select: { spaceId: true, role: true }
        }),
        prisma.chatSpacePreference.findMany({
            where: { userId: actor.id, spaceId: { in: [...ids] } },
            select: { spaceId: true, notifyLevel: true }
        })
    ]);

    const roles = new Map(memberships.map((row) => [row.spaceId, row.role]));
    const levels = new Map(preferences.map((row) => [row.spaceId, row.notifyLevel]));
    // An organization keeping its own chat keeps its spaces there too. Listing
    // only - what somebody may open is still what they may open, and a link to
    // one of these opens it whichever shelf they are on.
    const scopes = await readableChatScopes(actor.id);
    const shown = spaces.filter((space) => scopes.has(space.orgId));
    return shown.map((space) => ({
        id: space.id,
        name: space.name,
        description: space.description,
        color: space.color,
        visibility: space.visibility as core.ChatSpaceVisibility,
        orgId: space.orgId,
        orgName: space.org?.name ?? null,
        archived: space.archived,
        access:
            space.ownerId === actor.id
                ? "owner"
                : roles.get(space.id) === "admin"
                  ? "admin"
                  : "member",
        // Nothing stored is "all", which is also what a stored word this
        // version does not know means: the column is free text.
        notifyLevel: core.resolveChatNotify(null, levels.get(space.id))
    }));
}

/**
 * Start a space, with a general channel already in it.
 *
 * The channel is not a convenience: a space with no channel is a room with no
 * doors, and the first thing anybody does with an empty one is create exactly
 * this. Making them do it by hand is asking them to guess what Polaris wanted.
 */
export async function createSpace(
    actor: ChatActor,
    input: core.ChatSpaceCreateInput
): Promise<string> {
    if (input.orgId) {
        // Reading the organization, not merely being on its roster: a restricted
        // member holds nothing there that was not granted to them, and a space on
        // the organization's shelf is the organization's.
        const reads = await prisma.organization.findFirst({
            where: { id: input.orgId, ...readsOrgWhere(actor.id) },
            select: { id: true }
        });
        if (!reads) throw new ChatAccessError({ key: "errors.notInYourOrganization" });
    }

    return prisma.$transaction(async (tx) => {
        const space = await tx.chatSpace.create({
            data: {
                ownerId: actor.id,
                orgId: input.orgId ?? null,
                name: input.name,
                description: input.description,
                visibility: input.visibility
            },
            select: { id: true }
        });
        await tx.chatChannel.create({
            data: { spaceId: space.id, name: "general", kind: "text", createdById: actor.id }
        });
        return space.id;
    });
}

export async function updateSpace(
    actor: ChatActor,
    input: core.ChatSpaceUpdateInput
): Promise<void> {
    await requireSpace(actor, input.spaceId, "admin");
    await prisma.chatSpace.update({
        where: { id: input.spaceId },
        data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
            ...(input.archived !== undefined ? { archived: input.archived } : {})
        }
    });
    // Whether its channels are public (not end-to-end encrypted) follows who may join the space.
    if (input.visibility !== undefined) {
        const channels = await prisma.chatChannel.findMany({
            where: { spaceId: input.spaceId },
            select: { id: true }
        });
        await policy.applyEncryptionModes(
            channels.map((row) => row.id),
            actor.id
        );
    }
}

/**
 * Whether members who do not run the space may use @everyone and @here in it.
 * Only a space admin decides; the send asks the same rule (`refuseRoomMention`).
 */
export async function setSpaceRoomMentions(
    actor: ChatActor,
    spaceId: string,
    value: boolean
): Promise<void> {
    await requireSpace(actor, spaceId, "admin");
    await prisma.chatSpace.update({
        where: { id: spaceId },
        data: { membersMayMentionEveryone: value }
    });
}

/**
 * Whether people who join later read earlier history: a space's default, or one
 * channel's choice. Only whoever runs that scope - a space admin for the
 * default, a channel admin for a channel. A group is its owner's, through
 * `setGroupOptions`; a 1:1 conversation has nobody who joins later.
 */
export async function setNewcomerHistory(
    actor: ChatActor,
    input:
        | { readonly scope: "space"; readonly spaceId: string; readonly value: boolean }
        | {
              readonly scope: "channel";
              readonly channelId: string;
              readonly value: history.NewcomerHistory;
          }
): Promise<void> {
    if (input.scope === "space") {
        await requireSpace(actor, input.spaceId, "admin");
        await prisma.chatSpace.update({
            where: { id: input.spaceId },
            data: { newcomerHistory: input.value }
        });
        publishChatChange({ channelId: input.spaceId, kind: "channels", actorId: actor.id });
        return;
    }
    const access = await requireChannel(actor, input.channelId);
    if (!access.spaceId || !access.mayAdminister) throw new ChatAccessError();
    await prisma.chatChannel.update({
        where: { id: input.channelId },
        data: { newcomerHistory: input.value }
    });
    publishChatChange({ channelId: input.channelId, kind: "channels", actorId: actor.id });
}

/** Only the owner. An admin can run a space; ending it is a different question,
 *  and the same answer Polaris gives everywhere else. */
export async function deleteSpace(actor: ChatActor, spaceId: string): Promise<void> {
    const space = await prisma.chatSpace.findUnique({
        where: { id: spaceId },
        select: { ownerId: true }
    });
    if (!space || space.ownerId !== actor.id) {
        throw new ChatAccessError({ key: "errors.spaceDeleteOwnerOnly" });
    }
    // Every channel's files, before the rows that say where they are cascade
    // away with the space.
    const channels = await prisma.chatChannel.findMany({
        where: { spaceId },
        select: { id: true }
    });
    await discardChannelFiles(channels.map((channel) => channel.id));
    // The pictures go the same way and for the same reason: the rows naming them
    // cascade with the space, and a cascade takes rows, not bytes.
    for (const channel of channels) await discardAvatars("channel", channel.id);
    await discardAvatars("space", spaceId);
    // Its emoji's files too: the rows cascade, the bytes would not.
    await discardSpaceEmoji(spaceId);
    // And the shares, for the same reason as the bytes: a grant addresses its
    // subject by kind and id rather than by foreign key, so nothing takes them
    // away on the space's behalf.
    for (const channel of channels) await dropGrantsFor("chat.channel", channel.id);
    await dropGrantsFor("chat.space", spaceId);
    await prisma.chatSpace.delete({ where: { id: spaceId } });
    // Its moderation rules sit in the settings table, keyed by the space.
    await forgetSpaceModeration(spaceId);
}

/** How many people one page of a member list holds. */
export const MEMBER_PAGE = 200;

/** Past this many, a member list says "10,000+" rather than counting a space of
 *  a million to print one number. */
export const MEMBER_COUNT_CAP = 10_000;

/** One page of a member list, the cursor for the next, and how many there are
 *  in all - up to `MEMBER_COUNT_CAP`, past which `total` is that cap and
 *  `more` is true. */
export interface ChatMemberPage {
    readonly members: ChatMemberView[];
    readonly next: string | null;
    readonly total: number;
    readonly totalCapped: boolean;
}

/** The opaque cursor a page hands back: the id of the last row it drew. */
const memberCursor = z.string().uuid();

export async function listSpaceMembers(
    actor: ChatActor,
    spaceId: string
): Promise<ChatMemberView[]> {
    return (await listSpaceMembersPage(actor, spaceId)).members;
}

/**
 * A space's people a page at a time, in the order they joined, with the owner
 * first. Never the whole roster: a space can hold a million people.
 */
export async function listSpaceMembersPage(
    actor: ChatActor,
    spaceId: string,
    after?: string | null
): Promise<ChatMemberPage> {
    await requireSpace(actor, spaceId);
    const cursor = after && memberCursor.safeParse(after).success ? after : null;
    const [space, rows, counted] = await Promise.all([
        cursor
            ? null
            : prisma.chatSpace.findUnique({
                  where: { id: spaceId },
                  select: { ownerId: true, owner: { select: { name: true } } }
              }),
        prisma.chatSpaceMember.findMany({
            where: { spaceId },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
            select: { id: true, userId: true, role: true, user: { select: { name: true } } },
            take: MEMBER_PAGE
        }),
        prisma.chatSpaceMember.count({ where: { spaceId }, take: MEMBER_COUNT_CAP })
    ]);
    const members = rows.map((row) => ({
        userId: row.userId,
        name: row.user.name,
        role: row.role
    }));
    return {
        members: space
            ? [{ userId: space.ownerId, name: space.owner.name, role: "owner" }, ...members]
            : members,
        next: rows.length === MEMBER_PAGE ? rows[rows.length - 1]!.id : null,
        // The owner has no row of their own.
        total: Math.min(counted + 1, MEMBER_COUNT_CAP),
        totalCapped: counted >= MEMBER_COUNT_CAP
    };
}

export async function addSpaceMembers(
    actor: ChatActor,
    spaceId: string,
    userIds: readonly string[]
): Promise<void> {
    await requireSpace(actor, spaceId, "admin");
    await requireUnrestricted(actor.id, async () => ({
        orgId:
            (await prisma.chatSpace.findUnique({ where: { id: spaceId }, select: { orgId: true } }))
                ?.orgId ?? null,
        targets: userIds
    }));
    const space = await prisma.chatSpace.findUnique({
        where: { id: spaceId },
        select: { ownerId: true }
    });
    // The owner is never a member row, so adding them would create a second
    // answer to what they may do.
    const asked = [...new Set(userIds)].filter((id) => id !== space?.ownerId);
    // A ban is only a ban if it is checked where people are let in. Skipped
    // rather than refused: adding five people of whom one is barred should add
    // the four, not fail and leave whoever pressed it guessing which.
    const barred = await bannedFrom(spaceId, asked);
    const wanted = asked.filter((id) => !barred.has(id));
    if (wanted.length === 0) return;

    // Who is actually new, worked out before the write rather than counted
    // after it: `createMany` skips the duplicates silently, and a notice saying
    // somebody joined a space they have been in for a month is worse than none.
    const already = new Set(
        (
            await prisma.chatSpaceMember.findMany({
                where: { spaceId, userId: { in: wanted } },
                select: { userId: true }
            })
        ).map((row) => row.userId)
    );
    const fresh = wanted.filter((userId) => !already.has(userId));
    // A space joined by invitation seals its channels, and a sealed conversation holds at most so many.
    const filling = await policy.refuseSealedPastCap({ spaceId }, fresh.length);

    await prisma.chatSpaceMember.createMany({
        data: wanted.map((userId) => ({ spaceId, userId })),
        skipDuplicates: true
    });
    if (filling) await policy.warnFillingUp({ spaceId }, actor.id);
    for (const userId of fresh) {
        await postSpaceNotice(spaceId, "added", { subjectId: userId, byId: actor.id });
    }
    publishChatChange({
        channelId: spaceId,
        kind: "channels",
        actorId: actor.id,
        audience: wanted
    });
}

/**
 * Leaving a space, or being turned out of one.
 *
 * @param quietly - Leave without the space being told. Only honored for
 *   somebody leaving of their own accord: an administrator removing somebody
 *   cannot also decide that the room does not get to know, because the people
 *   left behind are the ones who need the line.
 */
export async function removeSpaceMember(
    actor: ChatActor,
    spaceId: string,
    userId: string,
    quietly = false
): Promise<void> {
    // Leaving is always allowed; removing somebody else takes an admin.
    if (userId !== actor.id) {
        await requireSpace(actor, spaceId, "admin");
        // Never the owner, for the reason a ban refuses it: an admin does not
        // get to decide about whoever made the space.
        await refuseSpaceOwner(spaceId, userId);
    } else await requireSpace(actor, spaceId);

    await prisma.$transaction(async (tx) => {
        await tx.chatSpaceMember.deleteMany({ where: { spaceId, userId } });
        // Their private-channel rows in this space go too, or they would keep
        // reaching a room inside a space they are no longer in.
        const channels = await tx.chatChannel.findMany({
            where: { spaceId },
            select: { id: true }
        });
        await tx.chatChannelMember.deleteMany({
            where: { userId, channelId: { in: channels.map((row) => row.id) } }
        });
    });
    const own = userId === actor.id;
    if (!own || !quietly) {
        await postSpaceNotice(spaceId, own ? "left" : "removed", {
            subjectId: userId,
            byId: actor.id
        });
    }
    publishChatChange({
        channelId: spaceId,
        kind: "channels",
        actorId: actor.id,
        audience: [userId]
    });
}

/** Refuses when the person being acted on owns the space. */
async function refuseSpaceOwner(spaceId: string, userId: string): Promise<void> {
    const space = await prisma.chatSpace.findUnique({
        where: { id: spaceId },
        select: { ownerId: true }
    });
    if (space?.ownerId === userId) throw new ChatRuleError({ key: "errors.spaceOwnerProtected" });
}

/** A ban, as the list that lifts them draws it. */
export interface ChatBanView {
    readonly userId: string;
    readonly name: string;
    readonly reason: string;
    /** Who decided, or null once that account is gone. */
    readonly byName: string | null;
    readonly at: string;
}

/**
 * Keep somebody out of a space.
 *
 * Removing them is only half of it - without the row they walk back in through
 * the next invitation, and whoever removed them finds out by seeing them talking
 * again. So this takes them out and writes down that they may not come back, in
 * one transaction: a ban that half-applied would be either a removal nobody
 * recorded or a record of somebody still in the room.
 *
 * Only a space. A group is people who got there by invitation from somebody
 * already in it - there is no door to stand at, so taking somebody out of one is
 * all there is to do.
 *
 * Announced in the space, like a removal is. A room where people quietly
 * disappear is a room nobody trusts, and the alternative to saying so is
 * everybody working it out from an absence.
 */
export async function banFromSpace(
    actor: ChatActor,
    spaceId: string,
    userId: string,
    reason = ""
): Promise<void> {
    await requireSpace(actor, spaceId, "admin");
    if (userId === actor.id) throw new ChatRuleError({ key: "errors.banSelf" });
    const space = await prisma.chatSpace.findUnique({
        where: { id: spaceId },
        select: { ownerId: true }
    });
    // The owner is not somebody an administrator gets to decide about. Without
    // this, any admin could take the space from whoever made it.
    if (space?.ownerId === userId) throw new ChatRuleError({ key: "errors.spaceOwnerProtected" });

    await prisma.$transaction(async (tx) => {
        await tx.chatSpaceBan.upsert({
            where: { spaceId_userId: { spaceId, userId } },
            create: { spaceId, userId, byId: actor.id, reason: reason.trim().slice(0, 300) },
            update: { byId: actor.id, reason: reason.trim().slice(0, 300) }
        });
        await tx.chatSpaceMember.deleteMany({ where: { spaceId, userId } });
        const channels = await tx.chatChannel.findMany({
            where: { spaceId },
            select: { id: true }
        });
        await tx.chatChannelMember.deleteMany({
            where: { userId, channelId: { in: channels.map((row) => row.id) } }
        });
    });

    await postSpaceNotice(spaceId, "banned", { subjectId: userId, byId: actor.id });
    publishChatChange({
        channelId: spaceId,
        kind: "channels",
        actorId: actor.id,
        audience: [userId]
    });
}

/** Let somebody back in. Deleting the row is the whole of it - they are not put
 *  back in the space, because being allowed in and being in are different things
 *  and only they can decide the second. */
export async function liftSpaceBan(
    actor: ChatActor,
    spaceId: string,
    userId: string
): Promise<void> {
    await requireSpace(actor, spaceId, "admin");
    await prisma.chatSpaceBan.deleteMany({ where: { spaceId, userId } });
}

/** Who is kept out of a space, for the screen that lifts them. */
export async function listSpaceBans(actor: ChatActor, spaceId: string): Promise<ChatBanView[]> {
    await requireSpace(actor, spaceId, "admin");
    const rows = await prisma.chatSpaceBan.findMany({
        where: { spaceId },
        orderBy: { createdAt: "desc" },
        select: {
            userId: true,
            reason: true,
            createdAt: true,
            user: { select: { name: true } },
            by: { select: { name: true } }
        }
    });
    return rows.map((row) => ({
        userId: row.userId,
        name: row.user.name,
        reason: row.reason,
        byName: row.by?.name ?? null,
        at: row.createdAt.toISOString()
    }));
}

/** Whether somebody is barred from a space. Asked wherever anybody is let in,
 *  which is what makes a ban survive being forgotten about. */
export async function bannedFrom(
    spaceId: string,
    userIds: readonly string[]
): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await prisma.chatSpaceBan.findMany({
        where: { spaceId, userId: { in: [...userIds] } },
        select: { userId: true }
    });
    return new Set(rows.map((row) => row.userId));
}

/**
 * Stop somebody talking for a while, without taking them out of the room.
 *
 * A moment rather than a flag, so it ends on its own. A timeout somebody has to
 * remember to lift is a timeout that becomes a ban by accident, which is a thing
 * everybody who has ever run a room has done at least once.
 *
 * In a space it holds everywhere in that space, which is what separates it from
 * a per-room annoyance; in a group it holds in the group. Nobody who may
 * moderate the room is held by one - see `channelAccess`.
 *
 * @param minutes - How long, or zero to lift it.
 */
export async function timeOutMember(
    actor: ChatActor,
    where: { spaceId?: string; channelId?: string },
    userId: string,
    minutes: number
): Promise<void> {
    if (userId === actor.id) throw new ChatRuleError({ key: "errors.timeoutSelf" });
    const until = minutes > 0 ? new Date(Date.now() + minutes * 60_000) : null;

    if (where.spaceId) {
        await requireSpace(actor, where.spaceId, "admin");
        const space = await prisma.chatSpace.findUnique({
            where: { id: where.spaceId },
            select: { ownerId: true }
        });
        if (space?.ownerId === userId)
            throw new ChatRuleError({ key: "errors.spaceOwnerProtected" });
        await prisma.chatSpaceMember.updateMany({
            where: { spaceId: where.spaceId, userId },
            data: { timeoutUntil: until }
        });
        if (until) {
            await postSpaceNotice(where.spaceId, "timedOut", { subjectId: userId, byId: actor.id });
        }
        publishChatChange({ channelId: where.spaceId, kind: "channels", actorId: actor.id });
        return;
    }

    const channelId = where.channelId;
    if (!channelId) throw new ChatRuleError({ key: "errors.nowhereToDoThat" });
    const access = await requireChannel(actor, channelId);
    if (!access.mayModerate) throw new ChatAccessError({ key: "errors.notAllowedHere" });
    await prisma.chatChannelMember.updateMany({
        where: { channelId, userId },
        data: { timeoutUntil: until }
    });
    publishChatChange({ channelId, kind: "channels", actorId: actor.id });
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

/**
 * Every conversation this person can reach, newest activity first.
 *
 * Direct messages and channels come back in one list because they are one list
 * in the rail, and the caller groups them by `kind` and `spaceId` rather than
 * asking twice for two halves of the same answer.
 */
/** Which organization each of these spaces belongs to, for deciding which chat
 *  the rooms inside them are part of. One query, nulls dropped. */
async function spaceOrgIds(
    spaceIds: readonly (string | null)[]
): Promise<Map<string, string | null>> {
    const ids = [...new Set(spaceIds.filter((id): id is string => id !== null))];
    if (ids.length === 0) return new Map();
    const spaces = await prisma.chatSpace.findMany({
        where: { id: { in: ids } },
        select: { id: true, orgId: true }
    });
    return new Map(spaces.map((space) => [space.id, space.orgId]));
}

/**
 * The channels of these that the open shelf's chat shows.
 *
 * A room in a space is filed by its space, so its chat is the space's; anything
 * else by its own organization. Shared by the rail and the badge, so the number
 * on the app switcher is never a count of rooms opening Chat would not list.
 */
async function onOpenShelf<T extends { spaceId: string | null; orgId: string | null }>(
    actor: ChatActor,
    channels: readonly T[]
): Promise<T[]> {
    const [scopes, spaceOrgs] = await Promise.all([
        readableChatScopes(actor.id),
        spaceOrgIds(channels.map((channel) => channel.spaceId))
    ]);
    return channels.filter((channel) =>
        scopes.has(channel.spaceId ? (spaceOrgs.get(channel.spaceId) ?? null) : channel.orgId)
    );
}

export async function listChannels(
    actor: ChatActor,
    /** One conversation rather than the whole rail - what opening one asks for,
     *  so its header can be drawn with its first page instead of waiting for
     *  the list - or a few named ones. Answered by exactly the same rules:
     *  absent from the answer is absent from the rail. */
    only?: string | readonly string[]
): Promise<ChatChannelView[]> {
    // Three independent reads, asked together: the spaces decide which public
    // channels are listed, and neither the memberships nor the administered
    // spaces depend on them.
    const [spaces, memberships, administered, granted] = await Promise.all([
        reachableSpaceIds(actor),
        prisma.chatChannelMember.findMany({
            // A message request waiting on this person is not on their rail
            // until they accept it: it lives under Message requests (row 17).
            where: { userId: actor.id, requestedAt: null },
            select: {
                channelId: true,
                lastReadAt: true,
                muted: true,
                mutedUntil: true,
                muteMentions: true,
                notifyLevel: true,
                pinnedAt: true,
                locked: true,
                hiddenAt: true,
                translation: true,
                role: true,
                timeoutUntil: true
            }
        }),
        administeredSpaceIds(actor),
        grantedSubjects(actor.id, "chat.channel")
    ]);
    const mine = new Map(memberships.map((row) => [row.channelId, row]));

    const found = await prisma.chatChannel.findMany({
        where: {
            ...(typeof only === "string" ? { id: only } : only ? { id: { in: [...only] } } : {}),
            OR: [
                membershipReach(
                    memberships.map((row) => row.channelId),
                    spaces,
                    granted.keys()
                ),
                ...(spaces.size ? [{ spaceId: { in: [...spaces] }, private: false }] : [])
            ]
        },
        orderBy: [{ order: "asc" }, { createdAt: "asc" }],
        select: {
            id: true,
            spaceId: true,
            orgId: true,
            dmKey: true,
            categoryId: true,
            kind: true,
            name: true,
            topic: true,
            private: true,
            archived: true,
            space: {
                select: { archived: true, newcomerHistory: true, membersMayMentionEveryone: true }
            },
            lastMessageAt: true,
            newcomerHistory: true,
            ownerId: true,
            createdById: true,
            membersMayEdit: true,
            membersMayInvite: true,
            membersMayMention: true,
            membersMaySend: true,
            stage: true,
            advancedPrivacy: true,
            membersMayKeep: true,
            slowmode: true,
            userLimit: true,
            contentMode: true,
            // Only where somebody reads them: a direct message or a group is
            // named after, and drawn with, the people in it. A channel in a
            // space is neither - its `others` is always empty - and a public
            // one there can hold everybody on the instance, which was every
            // one of them loaded, with their name, on every refresh of the
            // rail.
            members: {
                where: { channel: { spaceId: null } },
                // The marks as well: a group's last-message tick is how far
                // its members have got, and these rows are already here.
                select: {
                    userId: true,
                    lastReadAt: true,
                    lastSeenAt: true,
                    lastDeliveredAt: true,
                    user: { select: { name: true } }
                }
            }
        }
    });
    // Which chat this shelf is: an organization keeping its own shows that one
    // and nothing else, and everywhere else shows the shared chat plus anything
    // an organization filed while it was keeping its own and no longer is.
    //
    // Applied to the rows rather than in the query because a room in a space is
    // filed by its space, so its chat is the space's - and a space somebody is
    // in but can no longer reach still has to be answered for, which a query
    // over reachable spaces would not do.
    const channels = await onOpenShelf(actor, found);
    if (channels.length === 0) return [];

    // Which age-restricted rooms this reader has already said yes to. Asked only
    // when the rail has one, which is nearly never.
    const gated = channels
        .filter((channel) => channel.spaceId && channel.contentMode === "age")
        .map((channel) => channel.id);
    const confirmed = new Set(
        gated.length
            ? (
                  await prisma.chatAgeConfirmation.findMany({
                      where: { userId: actor.id, channelId: { in: gated } },
                      select: { channelId: true }
                  })
              ).map((row) => row.channelId)
            : []
    );

    // Four reads that depend on nothing but the rows above, asked together
    // rather than one after another.
    const [unread, called, shut, linked, last] = await Promise.all([
        unreadCounts(actor, channels, mine),
        // What this reader calls people, over what those people are called. A
        // direct message is named after who is in it, so a nickname has to
        // reach the list itself and not only the messages inside it.
        nicknamesFor(
            actor.id,
            channels.flatMap((channel) => channel.members.map((member) => member.userId))
        ),
        // One read for the whole rail, and only over the people in one-to-one
        // conversations: a block does not close a group or a channel, so asking
        // about their members would be asking a question nothing here answers.
        blockedBy(
            actor.id,
            channels
                .filter((channel) => channel.kind === "dm")
                .flatMap((channel) => channel.members.map((member) => member.userId))
        ),
        // Loaded when asked: it reaches the app registry, which a rail with no
        // app installed has no reason to load. A badge is never worth the rail.
        import("./game-links")
            .then((links) =>
                links.gameLinksFor(
                    actor,
                    channels.filter((channel) => channel.kind !== "dm").map((channel) => channel.id)
                )
            )
            .catch(() => new Map<string, ChatGameLinkView[]>()),
        // What each conversation last said, for the detailed list rows. Rooms in
        // a space are drawn that way only on the hidden shelf, so only those are
        // asked about (a locked one shows nothing). A read that fails costs the
        // previews, not the list - and is logged, because a failure here is
        // otherwise only a list that quietly says nothing under every name.
        lastMessages(
            actor.id,
            channels
                .filter((channel) => !channel.spaceId || Boolean(mine.get(channel.id)?.hiddenAt))
                .map((channel) => channel.id)
        ).catch((caught: unknown) => {
            console.error("[chat] could not read the last messages for the list", caught);
            return new Map<string, ChatLastMessage>();
        })
    ]);

    // The ticks under the reader's own last message, only where the
    // conversation itself would draw them: a one-to-one whose two sides both
    // allow read receipts, or a group within the receipt cap where at least one
    // member's are visible. Asked about every such person in one go.
    const ticked = new Map<
        string,
        { kind: string; others: (typeof channels)[number]["members"] }
    >();
    for (const channel of channels) {
        if (channel.spaceId || last.get(channel.id)?.authorId !== actor.id) continue;
        if (channel.kind !== "dm" && channel.kind !== "group") continue;
        const others = channel.members.filter((member) => member.userId !== actor.id);
        if (others.length > 0) ticked.set(channel.id, { kind: channel.kind, others });
    }
    // A conversation's own receipts rule wins inside it; only the ones that
    // follow each person's setting are asked about the people in them.
    const chatRules = await chatPrivacyIn([...ticked.keys()]).catch(
        () => new Map<string, ChatPrivacyRules>()
    );
    const ruleOf = (channelId: string) => chatRules.get(channelId)?.receipts ?? "follow";
    for (const channelId of [...ticked.keys()]) {
        if (ruleOf(channelId) === "off") ticked.delete(channelId);
    }
    const allowed = await receiptsAmong(
        { id: actor.id, isAdmin: false },
        [...ticked]
            .filter(([channelId]) => ruleOf(channelId) === "follow")
            .flatMap(([, { others }]) => others.map((member) => member.userId))
    ).catch(() => new Set<string>());
    // A one-to-one keeps the marks its message carries; a group's are worked
    // out from the members', because nothing on a group message is stamped.
    const receipts = new Map<string, core.MessageReceipt | true>();
    for (const [channelId, { kind, others }] of ticked) {
        const marks = others.map((member) => ({
            userId: member.userId,
            readAt: groupReceipts.seenAt(member),
            deliveredAt: member.lastDeliveredAt,
            allowed: ruleOf(channelId) === "on" || allowed.has(member.userId)
        }));
        if (kind === "dm") {
            // Withheld read receipts still show the message arriving, never
            // being read: the stamp on the message, capped at delivered.
            if (marks[0]!.allowed) receipts.set(channelId, true);
            else {
                // Read implies it arrived, even where only the read was stamped.
                const message = last.get(channelId)!;
                receipts.set(channelId, message.delivered || message.read ? "delivered" : "sent");
            }
        } else if (groupReceipts.ticksShown(marks)) {
            const at = new Date(last.get(channelId)!.at);
            receipts.set(channelId, groupReceipts.receiptAmong(marks, at));
        }
    }

    // The conversation with yourself is named for you, in your language - read
    // only when the list holds one, or a room nobody else is left in.
    const lonely = channels.some(
        (channel) =>
            !channel.spaceId &&
            !channel.name &&
            channel.members.every((member) => member.userId === actor.id)
    );
    const selfName = lonely ? await selfConversationName(actor.id) : "";

    return channels.map((channel) => {
        const others = channel.members
            .filter((member) => member.userId !== actor.id)
            .map((member) => ({
                id: member.userId,
                name: called.get(member.userId) ?? member.user.name
            }));
        const membership = mine.get(channel.id);
        const mayAdminister = Boolean(
            channel.spaceId &&
            (administered.has(channel.spaceId) || mine.get(channel.id)?.role === "admin")
        );
        const mayModerate =
            mayAdminister || (channel.kind === "group" && groupOwnerId(channel) === actor.id);
        // The same rule `channelAccess` posts by: a live room, and no timeout in
        // force unless this reader runs it. Pinning asks it first.
        const timedOut =
            !mayAdminister &&
            membership?.timeoutUntil !== null &&
            membership?.timeoutUntil !== undefined &&
            membership.timeoutUntil.getTime() > Date.now();
        const mayPost = !channel.archived && !channel.space?.archived && !timedOut;
        return {
            id: channel.id,
            spaceId: channel.spaceId,
            categoryId: channel.categoryId,
            kind: channel.kind as core.ChatChannelKind,
            // The conversation with yourself (ledger row 19): its key names only
            // you, which a one-to-one somebody else left never does.
            self:
                channel.kind === "dm" && channel.dmKey === core.dmKeyFor([actor.id], channel.orgId),
            // A group that has been named keeps it; one that has not is called
            // after the people in it, which is what it is.
            name: channel.spaceId ? channel.name : channel.name || directName(others, selfName),
            topic: channel.topic,
            private: channel.private,
            archived: channel.archived,
            lastMessageAt: channel.lastMessageAt?.toISOString() ?? null,
            unread: unread.get(channel.id) ?? 0,
            last: membership?.locked
                ? null
                : withReceipt(last.get(channel.id) ?? null, receipts.get(channel.id) ?? false),
            // Worked out rather than read: a mute with an end that has passed is
            // not a mute, and nothing runs to clear the flag.
            muted: membership ? core.muteInForce(membership) : false,
            mutedUntil: membership?.mutedUntil?.toISOString() ?? null,
            muteMentions: membership?.muteMentions ?? false,
            notifyLevel: channelNotifyOf(membership?.notifyLevel),
            translation: core.readChatTranslation(membership?.translation),
            pinned: membership?.pinnedAt !== null && membership?.pinnedAt !== undefined,
            locked: membership?.locked ?? false,
            hidden: membership?.hiddenAt !== null && membership?.hiddenAt !== undefined,
            mayAdminister,
            mayChangePrivacy: Boolean(channel.spaceId && administered.has(channel.spaceId)),
            // The one standing a group confers: its owner may take a message
            // out of it. Not `mayAdminister`, which would also hand them the
            // channel controls a group does not have.
            mayModerate,
            // Whether the screen offers this reader the picture control. The
            // same predicate the route enforces with, asked here so the rule
            // has one implementation rather than two that drift.
            mayPicture: picturesAllowed({ ...channel, mayAdminister }, actor.id),
            mayPin: mayPost && pinsAllowed({ ...channel, mayModerate }, actor.id),
            ownerId: groupOwnerId(channel),
            membersMayEdit: channel.membersMayEdit,
            membersMayInvite: channel.membersMayInvite,
            newcomerHistory: channel.newcomerHistory,
            spaceNewcomerHistory: channel.space?.newcomerHistory ?? null,
            mayManageSpaceDefault: Boolean(channel.spaceId && administered.has(channel.spaceId)),
            mayInvite: invitesAllowed({ ...channel, mayAdminister }, actor.id),
            membersMayMention: channel.membersMayMention,
            mayMentionRoom: roomMentionsAllowed(
                channel,
                actor.id,
                Boolean(channel.spaceId && administered.has(channel.spaceId))
            ),
            membersMayMentionEveryone: channel.space?.membersMayMentionEveryone ?? false,
            membersMaySend: channel.membersMaySend,
            stage: channel.stage,
            membersMayKeep: channel.membersMayKeep,
            maySend: !sendClosed(channel, actor.id, mayAdminister),
            advancedPrivacy: channel.advancedPrivacy,
            slowmode: channel.slowmode,
            userLimit: channel.kind === "voice" ? channel.userLimit : 0,
            contentMode: channel.spaceId ? contentModeOf(channel.contentMode) : "default",
            ageConfirmed:
                !channel.spaceId || channel.contentMode !== "age" || confirmed.has(channel.id),
            others: channel.spaceId ? [] : others,
            blocked: channel.kind === "dm" && others.some((other) => shut.has(other.id)),
            gameLinks: linked.get(channel.id) ?? []
        };
    });
}

/** A stored content mode, or `default` for anything this version does not
 *  know - a row is older than the screen reading it, and newer ones exist. */
function contentModeOf(stored: string | null | undefined): core.ChatContentMode {
    return (core.CHAT_CONTENT_MODES as readonly string[]).includes(stored ?? "")
        ? (stored as core.ChatContentMode)
        : "default";
}

/** A stored channel level, or `inherit` for anything the column holds that this
 *  version does not know - including the row not existing at all. */
function channelNotifyOf(stored: string | null | undefined): core.ChatChannelNotifyLevel {
    return core.isChatNotifyLevel(stored) ? stored : core.CHAT_NOTIFY_INHERIT;
}

/** The spaces this actor administers, by either of the two ways of doing so.
 *  The same rule `channelAccess` applies one channel at a time, asked once for
 *  a whole rail. */
async function administeredSpaceIds(actor: ChatActor): Promise<Set<string>> {
    const [owned, admin] = await Promise.all([
        prisma.chatSpace.findMany({ where: { ownerId: actor.id }, select: { id: true } }),
        prisma.chatSpaceMember.findMany({
            where: { userId: actor.id, role: "admin" },
            select: { spaceId: true }
        })
    ]);
    return new Set([...owned.map((row) => row.id), ...admin.map((row) => row.spaceId)]);
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

/**
 * The headings in every space this person can reach.
 *
 * Asked once for the whole rail rather than per space: a category is three
 * columns, an instance has tens of them, and one query is one round trip.
 */
export async function listCategories(actor: ChatActor): Promise<ChatCategoryView[]> {
    const spaces = await reachableSpaceIds(actor);
    if (spaces.size === 0) return [];

    const rows = await prisma.chatCategory.findMany({
        where: { spaceId: { in: [...spaces] } },
        orderBy: [{ order: "asc" }, { createdAt: "asc" }],
        select: { id: true, spaceId: true, name: true }
    });
    return rows;
}

/** Add a heading. An administrator of the space, like adding a channel: it
 *  changes the shape of the room for everybody in it. */
export async function createCategory(
    actor: ChatActor,
    input: core.ChatCategoryCreateInput
): Promise<string> {
    await requireSpace(actor, input.spaceId, "admin");
    const category = await prisma.chatCategory.create({
        data: { spaceId: input.spaceId, name: input.name },
        select: { id: true }
    });
    publishChatChange({ channelId: category.id, kind: "channels", actorId: actor.id });
    return category.id;
}

export async function renameCategory(
    actor: ChatActor,
    input: core.ChatCategoryUpdateInput
): Promise<void> {
    const category = await prisma.chatCategory.findUnique({
        where: { id: input.categoryId },
        select: { spaceId: true }
    });
    if (!category) throw new ChatAccessError({ key: "errors.categoryGone" });
    await requireSpace(actor, category.spaceId, "admin");

    await prisma.chatCategory.update({
        where: { id: input.categoryId },
        data: { name: input.name }
    });
    publishChatChange({ channelId: input.categoryId, kind: "channels", actorId: actor.id });
}

/**
 * Remove a heading.
 *
 * The channels under it stay and move above the first heading - the foreign key
 * is `ON DELETE SET NULL` for exactly this reason. Deleting a grouping must not
 * delete what was grouped, and somebody tidying the rail is not asking to lose
 * four rooms.
 */
export async function deleteCategory(actor: ChatActor, categoryId: string): Promise<void> {
    const category = await prisma.chatCategory.findUnique({
        where: { id: categoryId },
        select: { spaceId: true }
    });
    if (!category) return;
    await requireSpace(actor, category.spaceId, "admin");

    await prisma.chatCategory.delete({ where: { id: categoryId } });
    publishChatChange({ channelId: categoryId, kind: "channels", actorId: actor.id });
}

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

export async function createChannel(
    actor: ChatActor,
    input: core.ChatChannelCreateInput
): Promise<string> {
    await requireSpace(actor, input.spaceId, "admin");

    const clash = await prisma.chatChannel.findFirst({
        where: { spaceId: input.spaceId, name: input.name },
        select: { id: true }
    });
    if (clash) throw new ChatAccessError({ key: "errors.channelNameTaken" });

    // A heading from another space would put the channel somewhere nobody in
    // this one can see it.
    if (input.categoryId) {
        const category = await prisma.chatCategory.findFirst({
            where: { id: input.categoryId, spaceId: input.spaceId },
            select: { id: true }
        });
        if (!category) throw new ChatAccessError({ key: "errors.categoryNotInSpace" });
    }

    const channel = await prisma.chatChannel.create({
        data: {
            spaceId: input.spaceId,
            name: input.name,
            topic: input.topic,
            private: input.private,
            kind: input.kind,
            // An announcement channel is the "Announcement channel" switch
            // already on: only the space's administrators post in it.
            ...(input.announcement && input.kind === "text" ? { membersMaySend: false } : {}),
            // A stage is a voice channel whose newcomers start in the audience.
            ...(input.stage && input.kind === "voice" ? { stage: true } : {}),
            categoryId: input.categoryId,
            createdById: actor.id,
            // A private channel with nobody in it is a channel its creator
            // cannot reopen, so they are put in it on the way through.
            ...(input.private ? { members: { create: { userId: actor.id, role: "admin" } } } : {})
        },
        select: { id: true }
    });
    publishChatChange({ channelId: channel.id, kind: "channels", actorId: actor.id });
    return channel.id;
}

/**
 * A copy of a channel, placed straight under it.
 *
 * What makes it the same room is copied: kind, topic, heading, private flag,
 * slow mode, voice limit, and who may reach it - the people of a private one
 * and the access rules on it. What happened in it is not: no messages, no
 * pins, no read marks, and nobody's mute or notification choice.
 */
export async function duplicateChannel(
    actor: ChatActor,
    input: core.ChatChannelDuplicateInput
): Promise<string> {
    const access = await requireChannel(actor, input.channelId);
    if (!access.spaceId) throw new ChatAccessError({ key: "errors.channelMenu.notAChannel" });
    await requireSpace(actor, access.spaceId, "admin");

    const source = await prisma.chatChannel.findUniqueOrThrow({
        where: { id: input.channelId },
        select: {
            spaceId: true,
            categoryId: true,
            kind: true,
            topic: true,
            private: true,
            slowmode: true,
            membersMaySend: true,
            stage: true,
            userLimit: true,
            contentMode: true,
            order: true,
            members: { select: { userId: true, role: true } }
        }
    });
    const spaceId = access.spaceId;
    const clash = await prisma.chatChannel.findFirst({
        where: { spaceId, name: input.name },
        select: { id: true }
    });
    if (clash) throw new ChatAccessError({ key: "errors.channelMenu.nameTaken" });

    // Between the original and whatever follows it under the same heading, so
    // the copy appears where it was asked for rather than at the bottom.
    const next = await prisma.chatChannel.findFirst({
        where: { spaceId, categoryId: source.categoryId, order: { gt: source.order } },
        orderBy: { order: "asc" },
        select: { order: true }
    });
    const order = next ? (source.order + next.order) / 2 : source.order + 1024;

    // The members of a private channel are who may see it, so they come along.
    // In an open one a member row is only somebody's read mark and settings,
    // which belong to the old room.
    const members = source.private
        ? source.members.some((member) => member.userId === actor.id)
            ? source.members
            : [...source.members, { userId: actor.id, role: "admin" }]
        : [];

    const id = await prisma.$transaction(async (tx) => {
        const channel = await tx.chatChannel.create({
            data: {
                spaceId,
                categoryId: source.categoryId,
                name: input.name,
                topic: source.topic,
                private: source.private,
                kind: source.kind,
                slowmode: source.slowmode,
                membersMaySend: source.membersMaySend,
                stage: source.stage,
                userLimit: source.userLimit,
                contentMode: source.contentMode,
                order,
                createdById: actor.id,
                ...(members.length > 0
                    ? {
                          members: {
                              create: members.map((member) => ({
                                  userId: member.userId,
                                  role: member.role
                              }))
                          }
                      }
                    : {})
            },
            select: { id: true }
        });
        const grants = await tx.accessGrant.findMany({
            where: { subjectType: "chat.channel", subjectId: input.channelId }
        });
        if (grants.length > 0) {
            await tx.accessGrant.createMany({
                data: grants.map(
                    ({
                        id: _id,
                        createdAt: _at,
                        updatedAt: _up,
                        uses: _uses,
                        lastUsedAt: _last,
                        ...grant
                    }) => ({
                        ...grant,
                        subjectId: channel.id,
                        grantedById: actor.id
                    })
                )
            });
        }
        return channel.id;
    });
    publishChatChange({ channelId: id, kind: "channels", actorId: actor.id });
    return id;
}

/**
 * Put the channels under one heading in the order somebody dragged them into.
 *
 * The whole list is rewritten rather than the one that moved. It is a handful of
 * rows, it is one transaction, and it means the stored order is exactly the
 * order that was on screen - which a "shift everything after it" would only be
 * as long as nothing else was moving at the same time.
 *
 * Anything not in the list is left where it is. A channel somebody else made
 * while this drag was in flight does not vanish from the rail because it was not
 * in a list drawn before it existed.
 */
export async function reorderChannels(
    actor: ChatActor,
    input: core.ChatChannelReorderInput
): Promise<void> {
    await requireSpace(actor, input.spaceId, "admin");

    if (input.categoryId) {
        const category = await prisma.chatCategory.findFirst({
            where: { id: input.categoryId, spaceId: input.spaceId },
            select: { id: true }
        });
        if (!category) throw new ChatAccessError({ key: "errors.categoryNotInSpace" });
    }

    // Every id is checked against the space rather than trusted from the client:
    // an unchecked id here would move a channel out of a space this actor
    // administers into one they do not, or the other way about.
    const mine = await prisma.chatChannel.findMany({
        where: { id: { in: input.channelIds }, spaceId: input.spaceId },
        select: { id: true }
    });
    const allowed = new Set(mine.map((row) => row.id));

    await prisma.$transaction(
        input.channelIds
            .filter((channelId) => allowed.has(channelId))
            .map((channelId, index) =>
                prisma.chatChannel.update({
                    where: { id: channelId },
                    data: { categoryId: input.categoryId, order: index * core.CHAT_ORDER_STEP }
                })
            )
    );
    publishChatChange({ channelId: input.channelIds[0] ?? "", kind: "channels", actorId: "" });
}

/** The same, for the headings themselves. */
export async function reorderCategories(
    actor: ChatActor,
    input: core.ChatCategoryReorderInput
): Promise<void> {
    await requireSpace(actor, input.spaceId, "admin");

    const mine = await prisma.chatCategory.findMany({
        where: { id: { in: input.categoryIds }, spaceId: input.spaceId },
        select: { id: true }
    });
    const allowed = new Set(mine.map((row) => row.id));

    await prisma.$transaction(
        input.categoryIds
            .filter((categoryId) => allowed.has(categoryId))
            .map((categoryId, index) =>
                prisma.chatCategory.update({
                    where: { id: categoryId },
                    data: { order: index * core.CHAT_ORDER_STEP }
                })
            )
    );
    publishChatChange({ channelId: "", kind: "channels", actorId: "" });
}

export async function updateChannel(
    actor: ChatActor,
    input: core.ChatChannelUpdateInput
): Promise<void> {
    const access = await requireChannel(actor, input.channelId);
    if (!access.mayAdminister) throw new ChatAccessError({ key: "errors.channelChangeNotAllowed" });
    if (!access.spaceId) throw new ChatAccessError({ key: "errors.directHasNoName" });
    if (input.userLimit !== undefined && access.kind !== "voice") {
        throw new ChatAccessError({ key: "errors.limitVoiceOnly" });
    }
    // Opening a private room shows its history to the whole space, and closing
    // one decides who in the space may reach it - both the space's call, the
    // same standing creating a private channel asks for. Running the room alone
    // is not enough.
    const current =
        input.private !== undefined
            ? await prisma.chatChannel.findUnique({
                  where: { id: input.channelId },
                  select: { private: true }
              })
            : null;
    const privacyChanges = current !== null && current.private !== input.private;
    if (privacyChanges) await requireSpace(actor, access.spaceId, "admin");

    await prisma.$transaction(async (tx) => {
        await tx.chatChannel.update({
            where: { id: input.channelId },
            data: {
                ...(input.name !== undefined ? { name: input.name } : {}),
                ...(input.topic !== undefined ? { topic: input.topic } : {}),
                ...(input.archived !== undefined ? { archived: input.archived } : {}),
                ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
                ...(input.slowmode !== undefined ? { slowmode: input.slowmode } : {}),
                ...(input.membersMaySend !== undefined
                    ? { membersMaySend: input.membersMaySend }
                    : {}),
                ...(input.userLimit !== undefined ? { userLimit: input.userLimit } : {}),
                ...(input.private !== undefined ? { private: input.private } : {}),
                ...(input.contentMode !== undefined ? { contentMode: input.contentMode } : {})
            }
        });
        // A private channel is reached by its member rows alone, so whoever
        // closes it keeps a row of their own - the same as creating one private.
        // Without it, an administrator of the space who had never posted here
        // would lock themselves out of the room they just closed.
        if (input.private && privacyChanges) {
            await tx.chatChannelMember.upsert({
                where: { channelId_userId: { channelId: input.channelId, userId: actor.id } },
                update: { role: "admin" },
                create: { channelId: input.channelId, userId: actor.id, role: "admin" }
            });
        }
    });
    // Opening or closing the room decides whether what is sent next is end-to-end encrypted.
    if (privacyChanges) await policy.applyEncryptionModes([input.channelId], actor.id);
    publishChatChange({ channelId: input.channelId, kind: "channels", actorId: actor.id });
}

/**
 * Name a group, or take its name off again.
 *
 * Its own entry point rather than `updateChannel`, because the two are not the
 * same kind of name. A channel's is a slug - lowercased and dashed, so a room
 * capitalized differently is the same room - and a group's is a label somebody
 * wrote: "Weekend plans" is what they meant, not "weekend-plans".
 *
 * The owner does it, and everybody else only if the owner has said so - the same
 * switch the picture answers to, because the name and the picture are the two
 * things a group looks like and splitting them would be two settings for one
 * decision. Emptying the name puts it back to being called after the people in
 * it.
 */
export async function renameGroup(
    actor: ChatActor,
    channelId: string,
    name: string
): Promise<void> {
    const access = await requireChannel(actor, channelId);
    if (access.kind !== "group") throw new ChatAccessError({ key: "errors.conversationHasNoName" });
    const group = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: { kind: true, ownerId: true, createdById: true, membersMayEdit: true }
    });
    if (!group || !picturesAllowed({ ...group, mayAdminister: access.mayAdminister }, actor.id)) {
        throw new ChatAccessError({ key: "errors.groupRenameOwnerOnly" });
    }

    await prisma.chatChannel.update({ where: { id: channelId }, data: { name } });
    publishChatChange({ channelId, kind: "channels", actorId: actor.id });
}

/**
 * What the owner of a group has decided about it.
 *
 * Three switches. Whether the rest of the group may change its name and its
 * picture - off to begin with, because a group photo anybody can change is a
 * group photo that changes. Whether they may add people, and whether they may
 * use `@everyone` and `@here` - both on to begin with, because that is how every
 * group worked before the owner could close them. Any may be sent alone; the
 * others are left as they were.
 */
export async function setGroupOptions(
    actor: ChatActor,
    channelId: string,
    options: {
        membersMayEdit?: boolean;
        membersMayInvite?: boolean;
        membersMayMention?: boolean;
        membersMaySend?: boolean;
        membersMayKeep?: boolean;
        newcomersReadHistory?: boolean;
    }
): Promise<void> {
    await requireGroupOwner(actor, channelId);
    if (
        options.membersMaySend === undefined &&
        options.membersMayKeep === undefined &&
        options.newcomersReadHistory === undefined &&
        options.membersMayEdit === undefined &&
        options.membersMayInvite === undefined &&
        options.membersMayMention === undefined
    ) {
        return;
    }
    await prisma.chatChannel.update({
        where: { id: channelId },
        data: {
            ...(options.membersMayEdit !== undefined
                ? { membersMayEdit: options.membersMayEdit }
                : {}),
            ...(options.membersMayInvite !== undefined
                ? { membersMayInvite: options.membersMayInvite }
                : {}),
            ...(options.membersMayMention !== undefined
                ? { membersMayMention: options.membersMayMention }
                : {}),
            ...(options.membersMayKeep !== undefined
                ? { membersMayKeep: options.membersMayKeep }
                : {}),
            ...(options.membersMaySend !== undefined
                ? { membersMaySend: options.membersMaySend }
                : {}),
            ...(options.newcomersReadHistory !== undefined
                ? { newcomerHistory: options.newcomersReadHistory ? "on" : "off" }
                : {})
        }
    });
    publishChatChange({ channelId, kind: "channels", actorId: actor.id });
}

/**
 * Hand a group over.
 *
 * To somebody already in it, because handing a group to a stranger is two acts
 * and only one of them was asked for. The old owner stays a member: leaving is a
 * separate decision, and doing it for them would be a surprise.
 */
export async function transferGroup(
    actor: ChatActor,
    channelId: string,
    toUserId: string
): Promise<void> {
    await requireGroupOwner(actor, channelId);
    if (toUserId === actor.id) return;

    const member = await prisma.chatChannelMember.findUnique({
        where: { channelId_userId: { channelId, userId: toUserId } },
        select: { id: true }
    });
    if (!member) throw new ChatAccessError({ key: "errors.personNotInGroup" });

    await prisma.chatChannel.update({ where: { id: channelId }, data: { ownerId: toUserId } });
    publishChatChange({ channelId, kind: "channels", actorId: actor.id });
}

/** The owner of a group, refused loudly. Not "an administrator": a group has
 *  none, which is why it has an owner at all. */
async function requireGroupOwner(actor: ChatActor, channelId: string): Promise<void> {
    await requireChannel(actor, channelId);
    const group = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: { kind: true, ownerId: true, createdById: true }
    });
    if (!group || group.kind !== "group") throw new ChatAccessError({ key: "errors.notAGroup" });
    if (groupOwnerId(group) !== actor.id) {
        throw new ChatAccessError({ key: "errors.groupOwnerOnly" });
    }
}

export async function deleteChannel(actor: ChatActor, channelId: string): Promise<void> {
    const access = await requireChannel(actor, channelId);
    if (!access.mayAdminister) throw new ChatAccessError({ key: "errors.channelDeleteNotAllowed" });
    await discardChannel(channelId);
    publishChatChange({ channelId, kind: "channels", actorId: actor.id });
}

/**
 * A channel and everything stored for it, gone.
 *
 * Bytes first: the attachment rows cascade with the channel, and they are the
 * only record of where the files were written. Deleted after them, the files
 * would be unreachable and unfindable, and would sit on the NAS for the life of
 * the instance.
 */
async function discardChannel(channelId: string): Promise<void> {
    await discardChannelFiles([channelId]);
    await discardAvatars("channel", channelId);
    await dropGrantsFor("chat.channel", channelId);
    await prisma.chatChannel.deleteMany({ where: { id: channelId } });
}

/**
 * A group nobody is in any more, gone.
 *
 * A group is its people: with none left there is nobody who can open it, read
 * it or be asked about it, and keeping it would be keeping every message and
 * file in it for no one. Asked again right before the delete, so somebody added
 * in the same moment keeps the group.
 */
async function discardIfEmpty(channelId: string): Promise<boolean> {
    const left = await prisma.chatChannelMember.count({ where: { channelId } });
    if (left > 0) return false;
    await discardChannel(channelId);
    return true;
}

/**
 * Every group (or one-to-one conversation) left with nobody in it, gone.
 *
 * Leaving takes a group with its last member (`removeChannelMember`); this is
 * for the other ways a group empties - an account deleted or closed takes its
 * memberships with it and never passes through the leave - and for groups left
 * empty before that rule existed.
 */
export async function sweepEmptyGroups(): Promise<{ removed: number }> {
    const empty = await prisma.chatChannel.findMany({
        // A one-to-one conversation too, once both accounts are gone: nobody
        // can reach it either.
        where: { kind: { in: ["group", "dm"] }, members: { none: {} } },
        select: { id: true },
        take: 200
    });
    let removed = 0;
    for (const group of empty) {
        if (await discardIfEmpty(group.id)) removed += 1;
    }
    return { removed };
}

export async function addChannelMembers(
    actor: ChatActor,
    channelId: string,
    userIds: readonly string[]
): Promise<{ invited: string[] } | void> {
    const access = await requireChannel(actor, channelId);
    await requireUnrestricted(actor.id, async () => {
        const channel = await prisma.chatChannel.findUnique({
            where: { id: channelId },
            select: { orgId: true, space: { select: { orgId: true } } }
        });
        return { orgId: channel?.orgId ?? channel?.space?.orgId ?? null, targets: userIds };
    });
    const group = access.kind === "group";
    /** Whoever was asked rather than added, for the caller to say so. */
    let invited: string[] = [];
    if (!access.mayAdminister && !group) {
        throw new ChatAccessError({ key: "errors.channelAddNotAllowed" });
    }
    let groupOrgId: string | null = null;
    if (group) {
        // Asked of the row, not of the screen: a button hidden from somebody is
        // not a rule, and the call's "add people" reaches here as well.
        const room = await prisma.chatChannel.findUnique({
            where: { id: channelId },
            select: {
                kind: true,
                spaceId: true,
                ownerId: true,
                createdById: true,
                membersMayInvite: true,
                orgId: true
            }
        });
        if (!room || !invitesAllowed({ ...room, mayAdminister: access.mayAdminister }, actor.id)) {
            throw new ChatAccessError({ key: "errors.groupAddOwnerOnly" });
        }
        groupOrgId = room.orgId ?? null;
    }

    const wanted = [...new Set(userIds)];
    if (wanted.length === 0) return;

    if (group) {
        // Past this it is a channel, and saying so is more useful than growing a
        // list nobody can read the header of.
        const already = await prisma.chatChannelMember.count({ where: { channelId } });
        const newcomers = await prisma.chatChannelMember.count({
            where: { channelId, userId: { in: wanted } }
        });
        if (already + wanted.length - newcomers > core.MAX_GROUP_MEMBERS) {
            throw new ChatAccessError({
                key: "errors.groupFull",
                params: { count: core.MAX_GROUP_MEMBERS }
            });
        }
    }
    // Somebody without the chat has no screen this channel could appear on, so
    // putting them in it would be adding a member who can never hear anybody.
    const reachable = await messageable(wanted);
    const missing = wanted.filter((userId) => !reachable.has(userId));
    if (missing.length > 0) throw new ChatAccessError(NO_CHAT);

    // A block stops a group and leaves a channel alone, which is the difference
    // between the two rooms rather than an inconsistency. A group is a personal
    // room somebody assembles out of people they choose, and putting a blocked
    // account in one is the block being walked around. A channel belongs to a
    // space and its roster is an administrative decision - somebody's own
    // decision about their own attention does not get to keep a colleague out
    // of the room they work in. What the block does there is collapse what they
    // say, which is where it belongs.
    if (group) {
        const blocked = await blockedBetween(actor.id, wanted);
        if (blocked.size > 0) throw new ChatAccessError(NO_REACH);
    }

    const already = new Set(
        (
            await prisma.chatChannelMember.findMany({
                where: { channelId, userId: { in: wanted } },
                select: { userId: true }
            })
        ).map((row) => row.userId)
    );

    if (group) {
        const newcomers = wanted.filter((userId) => !already.has(userId));
        // A group filed under an organization holds its people and nobody
        // else, which `openDirect` already insists on when the group is made.
        // Adding somebody afterwards is the same question asked later.
        if (groupOrgId && newcomers.length > 0) {
            const roster = await orgChatPeople(groupOrgId);
            if (newcomers.some((userId) => !roster.has(userId)))
                throw new ChatAccessError({ key: "errors.notInOrganization" });
        }
        // Each newcomer's own "who can add me to groups" - see `group-reach.ts`.
        // Only the newcomers: whoever is already in the group stays, whatever
        // their standing with the person adding the next one. Anybody it
        // refuses is asked instead of added (ledger row 16): an invitation they
        // accept or ignore, never a room they were put in front of.
        invited = await groupRefusals(actor, newcomers);
        if (invited.length > 0) {
            await inviteToGroup(actor, channelId, invited);
            const asked = new Set(invited);
            wanted.splice(0, wanted.length, ...wanted.filter((userId) => !asked.has(userId)));
        }
    }
    if (wanted.length === 0) return { invited };
    // A group or a private channel is its member rows; one open to its space is counted where the space is joined.
    const sealedRoom =
        group ||
        access.kind === "dm" ||
        Boolean(
            (
                await prisma.chatChannel.findUnique({
                    where: { id: channelId },
                    select: { private: true }
                })
            )?.private
        );
    const filling = sealedRoom
        ? await policy.refuseSealedPastCap(
              { channelId },
              wanted.filter((id) => !already.has(id)).length
          )
        : false;

    await prisma.chatChannelMember.createMany({
        data: wanted.map((userId) => ({ channelId, userId })),
        skipDuplicates: true
    });
    if (filling) await policy.warnFillingUp({ channelId }, actor.id);
    // Said in a group and nowhere else. A channel in a space announces its
    // arrivals where the space does; adding somebody to a room the whole space
    // could already read is a change to their list rather than to the room, and
    // a line about it would be a line about nothing.
    if (group) {
        for (const userId of wanted.filter((id) => !already.has(id))) {
            await postNotice(channelId, "added", { subjectId: userId, byId: actor.id });
        }
    }
    publishChatChange({ channelId, kind: "channels", actorId: actor.id, audience: wanted });
    return { invited };
}

/**
 * Leaving, or being removed.
 *
 * A one-to-one conversation cannot be left: it is between the people in it, and
 * one of them walking out would leave the other talking to a room that still
 * says two names. A group can, by whoever is leaving and by nobody else -
 * turning somebody out of a group is a thing groups do not do, and a member with
 * the power to do it would change what a group is.
 *
 * @param quietly - Walk out without the group being told. Theirs to choose, and
 *   only when it is their own seat: see `removeSpaceMember`.
 */
export async function removeChannelMember(
    actor: ChatActor,
    channelId: string,
    userId: string,
    quietly = false
): Promise<void> {
    const access = await requireChannel(actor, channelId);
    const group = access.kind === "group";
    if (!access.spaceId && !group) throw new ChatAccessError({ key: "errors.directCannotBeLeft" });
    // A group has no roles, so its owner (`mayModerate`) is the only one who may take somebody out of
    // it, and only a sealed one: its keys then move on, so the person removed cannot read what is said
    // next (docs/chat-e2ee-mls.md, "Removing a member"). Anything else in a group is leaving it yourself.
    if (
        group &&
        userId !== actor.id &&
        !(access.mayModerate && (await conversationSealed(channelId)))
    ) {
        throw new ChatAccessError({ key: "errors.groupLeaveSelfOnly" });
    }
    if (userId !== actor.id && !access.mayAdminister && !(group && access.mayModerate)) {
        throw new ChatAccessError({ key: "errors.channelRemoveNotAllowed" });
    }
    if (userId !== actor.id && access.spaceId) await refuseSpaceOwner(access.spaceId, userId);
    const removed = await prisma.chatChannelMember.deleteMany({ where: { channelId, userId } });
    // The last one out takes the group with them: a group with nobody in it is
    // messages and files kept for no one. There is nobody left to tell.
    if (group && removed.count > 0 && (await discardIfEmpty(channelId))) {
        publishChatChange({ channelId, kind: "channels", actorId: actor.id, audience: [userId] });
        return;
    }
    if (group) await passOnOwnership(channelId, userId);
    // A group only, because in a group the membership is the room: the people
    // in it are who it is. Leaving a channel is leaving the space around it,
    // and that is announced where the space announces everything else.
    const own = userId === actor.id;
    if (group && removed.count > 0 && (!own || !quietly)) {
        await postNotice(channelId, own ? "left" : "removed", {
            subjectId: userId,
            byId: actor.id
        });
    }
    publishChatChange({ channelId, kind: "channels", actorId: actor.id, audience: [userId] });
}

/**
 * The owner walked out.
 *
 * A group with an owner who has left is a group nobody can rename, hand over or
 * settle a setting on - and the person who would notice is whoever is still in
 * it. So it passes to whoever has been in it longest, which is the one rule
 * nobody has to be told and nobody can dispute.
 *
 * The last person out leaves it ownerless, which is correct: there is nobody to
 * own it, and the row goes when the conversation does.
 */
async function passOnOwnership(channelId: string, leftId: string): Promise<void> {
    const channel = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: { ownerId: true, createdById: true }
    });
    if (!channel || groupOwnerId(channel) !== leftId) return;

    const eldest = await prisma.chatChannelMember.findFirst({
        where: { channelId },
        orderBy: { createdAt: "asc" },
        select: { userId: true }
    });
    await prisma.chatChannel.update({
        where: { id: channelId },
        data: { ownerId: eldest?.userId ?? null }
    });
}

/**
 * Go quiet, for a while or until told otherwise.
 *
 * @param minutes - How long, `MUTE_FOREVER` for no end, or null to unmute.
 *   Validated against the offered set rather than taken as a number: an
 *   arbitrary one is not a thing any screen can say afterwards, and "muted for
 *   527 minutes" is not a state anybody chose.
 */
export async function setMuted(
    actor: ChatActor,
    channelId: string,
    minutes: number | null
): Promise<void> {
    await requireChannel(actor, channelId);
    const parsed = core.muteSchema.safeParse({ channelId, minutes });
    if (!parsed.success) throw new ChatAccessError({ key: "errors.muteLengthInvalid" });

    const muted = parsed.data.minutes !== null;
    const mutedUntil = muted ? core.muteEndsAt(parsed.data.minutes!) : null;
    await prisma.chatChannelMember.upsert({
        where: { channelId_userId: { channelId, userId: actor.id } },
        update: { muted, mutedUntil },
        create: { channelId, userId: actor.id, muted, mutedUntil }
    });
    // The rail draws the bell, and the tab that pressed it is not the only one
    // showing this conversation.
    publishChatChange({ channelId, kind: "channels", actorId: actor.id, audience: [actor.id] });
}

/**
 * Whether this reader's mute here holds back a mention of them too. Off, a
 * message that names them or replies to them gets through the mute.
 */
export async function setMuteMentions(
    actor: ChatActor,
    channelId: string,
    on: boolean
): Promise<void> {
    await requireChannel(actor, channelId);
    const parsed = core.muteMentionsSchema.safeParse({ channelId, on });
    if (!parsed.success) throw new ChatAccessError({ key: "errors.muteMentionsInvalid" });
    await prisma.chatChannelMember.upsert({
        where: { channelId_userId: { channelId, userId: actor.id } },
        update: { muteMentions: parsed.data.on },
        create: { channelId, userId: actor.id, muteMentions: parsed.data.on }
    });
    publishChatChange({ channelId, kind: "channels", actorId: actor.id, audience: [actor.id] });
}

/**
 * How much of one conversation is worth being interrupted for.
 *
 * Not a mute, and the difference is the whole point of it existing. A mute is a
 * silence with an end and takes the unread badge with it, which is the right
 * answer to "leave me alone about this" and the wrong one to "tell me when
 * somebody needs me, and let me find the rest later" - the second is what
 * anybody following a busy channel actually wants, and using a mute for it costs
 * them the marks that are how they find the room again.
 *
 * So the two sit side by side and neither replaces the other: this decides what
 * interrupts, the mute decides whether the conversation makes any sign at all.
 *
 * Upserted like the mute beside it, so somebody reading a channel of an open
 * space they were never added to can still say how loudly it may reach them.
 */
export async function setChannelNotify(
    actor: ChatActor,
    channelId: string,
    level: string
): Promise<void> {
    await requireChannel(actor, channelId);
    const parsed = core.chatChannelNotifySchema.safeParse({ channelId, level });
    if (!parsed.success) throw new ChatAccessError({ key: "errors.notifySettingInvalid" });

    const notifyLevel = parsed.data.level;
    await prisma.chatChannelMember.upsert({
        where: { channelId_userId: { channelId, userId: actor.id } },
        update: { notifyLevel },
        create: { channelId, userId: actor.id, notifyLevel }
    });
    publishChatChange({ channelId, kind: "channels", actorId: actor.id, audience: [actor.id] });
}

/**
 * This reader's live translation of one conversation: whether what the others
 * write is shown in their language, and which language what they write goes
 * out in. Upserted like the mute, for the same reason, and told only to the
 * reader's own tabs - nobody else's screen changes.
 */
export async function setChannelTranslation(actor: ChatActor, input: unknown): Promise<void> {
    const parsed = core.chatTranslationSettingSchema.safeParse(input);
    if (!parsed.success) throw new ChatAccessError({ key: "errors.translationSettingInvalid" });
    const { channelId, incoming, outgoing } = parsed.data;
    await requireChannel(actor, channelId);
    const translation = { incoming, outgoing };
    await prisma.chatChannelMember.upsert({
        where: { channelId_userId: { channelId, userId: actor.id } },
        update: { translation },
        create: { channelId, userId: actor.id, translation }
    });
    publishChatChange({ channelId, kind: "channels", actorId: actor.id, audience: [actor.id] });
}

/**
 * The same answer for a whole space, which is what every channel in it means
 * until one of them says otherwise.
 *
 * Its own row rather than a column on the membership, because the owner of a
 * space is deliberately not a member of it - a preference kept beside the
 * roster would be one the person who started the space could not set.
 */
export async function setSpaceNotify(
    actor: ChatActor,
    spaceId: string,
    level: string
): Promise<void> {
    await requireSpace(actor, spaceId);
    const parsed = core.chatSpaceNotifySchema.safeParse({ spaceId, level });
    if (!parsed.success) throw new ChatAccessError({ key: "errors.notifySettingInvalid" });

    const notifyLevel = parsed.data.level;
    await prisma.chatSpacePreference.upsert({
        where: { spaceId_userId: { spaceId, userId: actor.id } },
        update: { notifyLevel },
        create: { spaceId, userId: actor.id, notifyLevel }
    });
    // Every conversation in the space follows this unless it was given an answer
    // of its own, so the whole rail is what changed.
    publishChatChange({ kind: "channels", actorId: actor.id, audience: [actor.id] });
}

/**
 * Keep a conversation at the top of your own list, or stop.
 *
 * A membership row, like the mute beside it: it is one person's ordering of
 * their own rail and is invisible to everybody else in the room. The upsert is
 * what lets somebody pin a channel in a space they can reach but have never been
 * added to - reading it is enough to want it near the top.
 */
export async function setPinned(
    actor: ChatActor,
    channelId: string,
    pinned: boolean
): Promise<void> {
    await requireChannel(actor, channelId);
    const pinnedAt = pinned ? new Date() : null;
    await prisma.chatChannelMember.upsert({
        where: { channelId_userId: { channelId, userId: actor.id } },
        update: { pinnedAt },
        create: { channelId, userId: actor.id, pinnedAt }
    });
    // Their other tabs are showing the same rail in the old order.
    publishChatChange({ channelId, kind: "channels", actorId: actor.id, audience: [actor.id] });
}

/**
 * The other person in a one-to-one, or null when this is not one.
 *
 * Asked by anything that has to treat "doing something to a person" differently
 * from "doing something in a room" - ringing somebody is the first of those, and
 * a group is the second however few people are in it.
 */
export async function directCounterpart(
    viewerId: string,
    channelId: string
): Promise<string | null> {
    const channel = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: { kind: true, members: { select: { userId: true } } }
    });
    if (!channel || channel.kind !== "dm") return null;
    const others = channel.members.map((member) => member.userId).filter((id) => id !== viewerId);
    return others.length === 1 ? (others[0] ?? null) : null;
}

/**
 * Everything `openDirect` refuses for, asked before it writes anything, and the
 * chat the conversation belongs to when nothing refuses.
 *
 * Its own function so that finding an existing conversation - which writes
 * nothing, and is what the page for "the conversation with this person" does
 * while it renders - applies exactly the rules opening one does. A lookup that
 * skipped one of them would be a way into a conversation the action refuses.
 */
async function directAllowed(
    actor: ChatActor,
    userIds: readonly string[],
    kept: readonly string[] = []
): Promise<{ others: string[]; orgId: string | null }> {
    const others = [...new Set(userIds)].filter((id) => id !== actor.id);
    // Naming only yourself is the conversation with yourself (ledger row 19):
    // notes, files and voice memos across your own devices. Nobody else is in
    // it, so none of the rules below - which are all about other people - ask
    // anything. An empty list still names nobody.
    if (others.length === 0) {
        if (!userIds.includes(actor.id))
            throw new ChatAccessError({ key: "errors.pickSomebodyToMessage" });
        return { others, orgId: await currentChatOrgId(actor.id) };
    }

    const present = await prisma.user.findMany({
        where: { id: { in: others } },
        select: { id: true, name: true }
    });
    if (present.length !== others.length)
        throw new ChatAccessError({ key: "errors.memberAccountGone" });

    // The same rule the picker applies, applied again here: a picker is a
    // convenience and this is the check.
    const reachable = await messageable(others);
    if (reachable.size !== others.length) throw new ChatAccessError(NO_CHAT);

    // A block, in either direction, and the same sentence for both. Which of
    // the two set it is not something this answer may give away: a message
    // reading "they have blocked you" is the block announcing itself, and a
    // different one for each case is the same thing said more slowly.
    const blocked = await blockedBetween(actor.id, others);
    if (blocked.size > 0) throw new ChatAccessError(NO_REACH);

    // Two people is a conversation and three is a group, which is a thing an
    // instance may withhold. Checked here rather than at the action, because a
    // group is also made on the way out of a call taking a third person - and a
    // rule with two implementations is a rule with one hole in it.
    if (others.length > 1 && !(await can(actor.id, "chat.groups"))) {
        throw new ChatAccessError({ key: "errors.groupStartNotAllowed" });
    }

    // A group holds the actor's friends and colleagues and nobody else (see
    // `group-reach.ts`). A one-to-one conversation does not ask: writing to one
    // person is open to anybody with the chat, and the block above is the
    // answer to an unwanted one. `kept` is whoever the group grows out of - the
    // person a one-to-one call was already with - who is not being added.
    if (others.length > 1) {
        const keep = new Set(kept);
        await refuseGroupStrangers(
            actor,
            others.filter((id) => !keep.has(id))
        );
    }

    // The chat this is being started in, which is also what it is filed under.
    const orgId = await currentChatOrgId(actor.id);
    if (orgId) {
        const roster = await orgChatPeople(orgId);
        if (others.some((id) => !roster.has(id)))
            throw new ChatAccessError({ key: "errors.notInOrganization" });
    }

    return { others, orgId };
}

/**
 * The one-to-one conversation with this person when it already exists, or null
 * when opening it would have to create it.
 *
 * Never writes, so it is safe where a write is not: a page render, which a
 * prefetch or a crawler can cause. Refuses exactly as `openDirect` does, by
 * throwing the same `ChatAccessError`.
 */
export async function existingDirect(actor: ChatActor, userId: string): Promise<string | null> {
    const { others, orgId } = await directAllowed(actor, [userId]);
    // Nobody else is the conversation with yourself, keyed by you alone.
    if (others.length > 1) return null;
    const existing = await prisma.chatChannel.findUnique({
        where: { dmKey: core.dmKeyFor([actor.id, ...others], orgId) },
        select: { id: true }
    });
    return existing?.id ?? null;
}

/**
 * The direct message with these people, opening it if it is the first time.
 *
 * A one-to-one conversation is keyed by the pair itself, so two tabs asking at
 * the same moment end up in the same room rather than in two rooms with half the
 * history each. A group has no such key - three people can genuinely want two
 * different group conversations - so asking twice makes two.
 *
 * Which chat it lands in is the shelf: an organization keeping its own gets a
 * conversation filed under it, and the key carries the organization too, so the
 * same two people hold one conversation in each without either being able to
 * collide with the other. In an organization's own chat the people have to be
 * on its roster - a conversation with somebody outside it filed under it would
 * be the isolation not holding.
 */
export async function openDirect(
    actor: ChatActor,
    userIds: readonly string[],
    /** What to call it, for a group whose starter typed something. A one-to-one
     *  conversation ignores it: it is named after the person in it. */
    name = "",
    /** People already in the conversation this group grows out of, who are not
     *  being added by anybody - see `directAllowed`. Server-side callers only:
     *  no action passes anything a browser sent here. */
    kept: readonly string[] = []
): Promise<string> {
    const { others, orgId } = await directAllowed(actor, userIds, kept);

    const everyone = [actor.id, ...others];
    // One other person, or nobody but you: a one-to-one, found by its key.
    if (others.length <= 1) {
        const key = core.dmKeyFor(everyone, orgId);
        const existing = await prisma.chatChannel.findUnique({
            where: { dmKey: key },
            select: { id: true }
        });
        if (existing) return existing.id;
        // A new conversation reaches somebody new: refused while the account
        // is restricted for spam. The existing one above was not.
        await requireUnrestricted(actor.id, async () => ({ orgId, targets: others }));

        // Somebody whose "who can message me" leaves the actor out is not
        // refused: the conversation opens as a request on their side, silent
        // and off their list until they accept it (ledger row 17). Only a new
        // conversation - one that already exists stays exactly as it was.
        const held = others.length === 1 && (await landsInRequests(actor.id, others[0]!));
        const requestedAt = held ? new Date() : null;

        try {
            const channel = await prisma.chatChannel.create({
                data: {
                    kind: "dm",
                    name: "",
                    private: true,
                    orgId,
                    dmKey: key,
                    // Starting a conversation is activity in it, exactly as
                    // starting a group is - the rails order on this and fall back
                    // to an empty string, which sorts before every timestamp, so
                    // a conversation opened seconds ago sat below ones nobody had
                    // touched in months.
                    //
                    // Only on the way in. Asking for this conversation again
                    // REOPENS it - the two returns above, on `existing` and on
                    // `raced`, are that path - and neither passes through here,
                    // which is the point: merely opening a conversation to read
                    // it must not reorder somebody's list.
                    lastMessageAt: new Date(),
                    createdById: actor.id,
                    members: {
                        createMany: {
                            data: everyone.map((userId) =>
                                // Muted as well, so nothing about the request
                                // rings, badges or pushes before it is accepted.
                                requestedAt && userId !== actor.id
                                    ? { userId, requestedAt, muted: true }
                                    : { userId }
                            )
                        }
                    }
                },
                select: { id: true }
            });
            publishChatChange({
                channelId: channel.id,
                kind: "channels",
                actorId: actor.id,
                audience: everyone
            });
            await applyDefaultTimer(actor, channel.id);
            return channel.id;
        } catch (caught) {
            // The other tab won the race. The unique key is what makes that
            // recoverable rather than a second conversation.
            if (!isUniqueViolation(caught)) throw caught;
            const raced = await prisma.chatChannel.findUnique({
                where: { dmKey: key },
                select: { id: true }
            });
            if (!raced) throw caught;
            return raced.id;
        }
    }

    // A new group reaches new people: refused while restricted for spam.
    await requireUnrestricted(actor.id, async () => ({ orgId, targets: others }));

    return createGroup(actor, others, orgId, name);
}

/**
 * A new group, owned by whoever started it, holding them and `others`.
 *
 * Only reached once `directAllowed` has said yes to exactly these people: it is
 * the write, not the check.
 */
async function createGroup(
    actor: ChatActor,
    others: readonly string[],
    orgId: string | null,
    name: string
): Promise<string> {
    const everyone = [actor.id, ...others];
    const channel = await prisma.chatChannel.create({
        data: {
            kind: "group",
            name: name.trim().slice(0, core.MAX_CHAT_CHANNEL_NAME),
            private: true,
            orgId,
            // Starting a group is activity in it, so it opens at the top of the list
            // rather than at the bottom. The rail orders by this and falls back to an
            // empty string, which sorts before every timestamp - so a group created
            // seconds ago appeared below conversations nobody had touched in months,
            // and the one thing everybody does next is look for it.
            //
            // Nothing reads this as "somebody has spoken here": its readers are the
            // two rails that order by it, the send that moves it, and a notice in
            // a DM or a group, which moves it too - see `notices.ts`.
            lastMessageAt: new Date(),
            createdById: actor.id,
            // Whoever starts a group runs it. Left unset, a group had no owner at
            // all: its creator was told they were not the owner when they tried to
            // name it, no crown showed against anybody, and nobody could hand it
            // over - it could only be abandoned.
            ownerId: actor.id,
            members: { createMany: { data: everyone.map((userId) => ({ userId })) } }
        },
        select: { id: true }
    });
    publishChatChange({
        channelId: channel.id,
        kind: "channels",
        actorId: actor.id,
        audience: everyone
    });
    // A group starts with its starter's default timer, as a one-to-one does.
    await applyDefaultTimer(actor, channel.id);
    return channel.id;
}

/**
 * Discord's "add people" in a one-to-one conversation: a new group holding the
 * two of you and whoever was picked, with the conversation it started from left
 * exactly as it was.
 *
 * Growing the one-to-one itself would hand everybody added the whole of a
 * private history neither person agreed to share, and turn a conversation that
 * is keyed by the pair into something that no longer is one.
 *
 * Asking twice for the same people opens the group already holding exactly them
 * rather than a second one. Groups are otherwise unkeyed on purpose (see
 * `openDirect`), but this button is pressed from one conversation with one set
 * of people in mind, and a second identical group is the button misfiring.
 *
 * The person the conversation is with is not being added by anybody, so the
 * friends-and-colleagues rule is asked only of the newcomers - the same
 * arrangement a call taking a third person uses.
 */
export async function groupFromDirect(
    actor: ChatActor,
    channelId: string,
    userIds: readonly string[]
): Promise<string> {
    const access = await requireChannel(actor, channelId);
    if (access.kind !== "dm") throw new ChatAccessError({ key: "errors.channelAddNotAllowed" });

    const partner = await prisma.chatChannelMember.findFirst({
        where: { channelId, userId: { not: actor.id } },
        select: { userId: true }
    });
    if (!partner) throw new ChatAccessError({ key: "errors.memberAccountGone" });

    const newcomers = [...new Set(userIds)].filter(
        (id) => id !== actor.id && id !== partner.userId
    );
    if (newcomers.length === 0) throw new ChatAccessError({ key: "errors.pickSomebodyToMessage" });
    if (newcomers.length + 2 > core.MAX_GROUP_MEMBERS) {
        throw new ChatAccessError({
            key: "errors.groupFull",
            params: { count: core.MAX_GROUP_MEMBERS }
        });
    }

    const { others, orgId } = await directAllowed(
        actor,
        [partner.userId, ...newcomers],
        [partner.userId]
    );
    const everyone = [actor.id, ...others];

    // Exactly these people: nobody else in it, and every one of them present.
    // One read, bounded by the size a group can be.
    const existing = await prisma.chatChannel.findFirst({
        where: {
            kind: "group",
            orgId,
            members: { every: { userId: { in: everyone } } },
            AND: everyone.map((userId) => ({ members: { some: { userId } } }))
        },
        orderBy: { lastMessageAt: "desc" },
        select: { id: true }
    });
    if (existing) return existing.id;

    return createGroup(actor, others, orgId, "");
}

export async function listChannelMembers(
    actor: ChatActor,
    channelId: string
): Promise<ChatMemberView[]> {
    return (await listChannelMembersPage(actor, channelId)).members;
}

/** A conversation's people a page at a time - see `listSpaceMembersPage`. */
export async function listChannelMembersPage(
    actor: ChatActor,
    channelId: string,
    after?: string | null
): Promise<ChatMemberPage> {
    const access = await requireChannel(actor, channelId);
    if (!access.spaceId || (await isPrivate(channelId))) {
        const cursor = after && memberCursor.safeParse(after).success ? after : null;
        const [rows, channel, counted] = await Promise.all([
            prisma.chatChannelMember.findMany({
                where: { channelId },
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
                select: { id: true, userId: true, role: true, user: { select: { name: true } } },
                take: MEMBER_PAGE
            }),
            prisma.chatChannel.findUnique({
                where: { id: channelId },
                select: { ownerId: true, createdById: true }
            }),
            prisma.chatChannelMember.count({ where: { channelId }, take: MEMBER_COUNT_CAP })
        ]);
        // Worked out rather than stored. A member row is a member or an admin -
        // owning the group is a fact about the group, not about the row - and
        // reading it off the channel is also what puts a crown against the owner
        // of a group made before the column was being filled in.
        const owner = channel ? groupOwnerId(channel) : null;
        return {
            members: rows.map((row) => ({
                userId: row.userId,
                name: row.user.name,
                role: row.userId === owner ? "owner" : row.role
            })),
            next: rows.length === MEMBER_PAGE ? rows[rows.length - 1]!.id : null,
            total: Math.min(counted, MEMBER_COUNT_CAP),
            totalCapped: counted >= MEMBER_COUNT_CAP
        };
    }
    // An open channel in a space is everybody in the space, and saying so is
    // more truthful than listing the handful who happen to have a row.
    return listSpaceMembersPage(actor, access.spaceId, after);
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

async function isPrivate(channelId: string): Promise<boolean> {
    const channel = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: { private: true }
    });
    return channel?.private ?? false;
}

/**
 * How much is waiting for one person across the whole of Chat.
 *
 * For the badge on the tab icon and on the Chat entry in the rail. Somebody
 * using the rest of Polaris never opens Chat, and until this existed nothing
 * anywhere told them a message had arrived - the count lived inside the app
 * that already had their attention.
 *
 * Counts every chat, not the one open. An organization keeping its own is a
 * second place a message can arrive, and a badge that went quiet because
 * somebody was on the other shelf would be Polaris deciding they did not need to
 * know - `conversationsElsewhere` is how the rail accounts for the difference.
 *
 * Counts only conversations they are a MEMBER of, which is narrower than the
 * rail: a public channel in a space they can reach but never joined has no
 * membership row, so every message in it would read as unread and the tab icon
 * would carry a number nobody can ever take down. Muted and archived ones are
 * left out too - a mute is somebody asking not to be told, and a badge is being
 * told.
 */
export interface ChatUnread {
    /** Messages waiting, for the number on the badge. */
    readonly messages: number;
    /** How many conversations they are in, for a screen that would rather say
     *  "two conversations" than "seventeen messages". */
    readonly conversations: number;
    /**
     * The conversations behind the totals, newest first and at most
     * `MOST_WAITING_LISTED` of them, each with what is waiting and when its
     * newest message was written (milliseconds). What lets a tab drop the one it
     * is reading, or has just read, without waiting for the count to be asked
     * again - see `lib/chat/read-marks`. The totals stay whole however many are
     * left off. Absent from a server before it.
     */
    readonly waiting?: readonly { id: string; unread: number; at: number | null }[];
}

/** The most conversations `ChatUnread.waiting` names. The one somebody is in
 *  has nearly always just moved, so it is among the newest. */
export const MOST_WAITING_LISTED = 200;

/**
 * The conversations this reader has in a chat that is not the one open.
 *
 * The badge counts every message waiting anywhere, because a message that
 * arrives and says nothing is worse than one in the wrong place. So the rail has
 * to be able to account for a number that is larger than what it is showing, and
 * this is what it accounts for it with: one line per other chat, named, with
 * what is waiting in it, and switching shelf when it is pressed.
 *
 * Empty for almost everybody. Only an account in an organization that keeps its
 * own chat has a second one at all.
 */
export interface ChatElsewhere {
    /** The organization whose chat it is, or null for the one everybody shares. */
    readonly orgId: string | null;
    readonly name: string;
    /** Conversations there, however quiet. */
    readonly conversations: number;
    /** Messages waiting in them, mutes and archived rooms left out exactly as
     *  the badge leaves them out. */
    readonly unread: number;
}

export async function conversationsElsewhere(actor: ChatActor): Promise<ChatElsewhere[]> {
    const scopes = await readableChatScopes(actor.id);
    const rows = await prisma.chatChannelMember.findMany({
        where: { userId: actor.id, requestedAt: null },
        select: {
            channelId: true,
            lastReadAt: true,
            muted: true,
            mutedUntil: true,
            locked: true,
            hiddenAt: true
        }
    });
    // What the reader keeps off their list is not counted here either, the way
    // the badge leaves it out (see `unreadConversations`).
    const concealed = await concealedFrom(actor.id, rows);
    const memberships = rows.filter((row) => listedFor(concealed, row.channelId));
    if (memberships.length === 0) return [];

    const channels = await prisma.chatChannel.findMany({
        where: {
            id: { in: memberships.map((row) => row.channelId) },
            spaceId: null,
            archived: false
        },
        select: { id: true, orgId: true, org: { select: { name: true } } }
    });
    const away = channels.filter((channel) => !scopes.has(channel.orgId));
    if (away.length === 0) return [];

    const heard = memberships.filter((row) => !core.muteInForce(row));
    const counts = await unreadCounts(
        actor,
        away.filter((channel) => heard.some((row) => row.channelId === channel.id)),
        new Map(heard.map((row) => [row.channelId, row]))
    );

    const grouped = new Map<
        string | null,
        { name: string; conversations: number; unread: number }
    >();
    for (const channel of away) {
        const entry = grouped.get(channel.orgId) ?? {
            // A conversation filed under an organization that is gone cannot
            // happen - the row goes with it - so the only nameless chat is the
            // shared one.
            name: channel.org?.name ?? "Everyone",
            conversations: 0,
            unread: 0
        };
        entry.conversations += 1;
        entry.unread += Math.max(0, counts.get(channel.id) ?? 0);
        grouped.set(channel.orgId, entry);
    }

    return [...grouped.entries()]
        .map(([orgId, entry]) => ({ orgId, ...entry }))
        .sort((left, right) => right.unread - left.unread || left.name.localeCompare(right.name));
}

export async function unreadTotal(actor: ChatActor): Promise<ChatUnread> {
    const { messages, conversations } = await unreadTotalNamed(actor);
    return { messages, conversations };
}

/** `unreadTotal` with the conversations behind it named, for the badge a tab
 *  draws (`ChatUnread.waiting`). The bare totals stay what every other caller -
 *  a Stream Deck key, the launcher - reads. */
export async function unreadTotalNamed(actor: ChatActor): Promise<ChatUnread> {
    const waiting = await unreadConversations(actor);
    return {
        messages: waiting.reduce((sum, channel) => sum + channel.unread, 0),
        conversations: waiting.length,
        waiting: waiting
            .map((channel) => ({
                id: channel.id,
                unread: channel.unread,
                at: channel.lastMessageAt?.getTime() ?? null
            }))
            .sort((left, right) => (right.at ?? 0) - (left.at ?? 0))
            .slice(0, MOST_WAITING_LISTED)
    };
}

/** One conversation the badge counts, with what is waiting in it. */
export interface ChatUnreadConversation {
    readonly id: string;
    readonly unread: number;
    readonly lastMessageAt: Date | null;
}

/** The conversations the badge counts - see `ChatUnread` - each with
 *  something waiting, without anything the rail needs to draw them.
 *
 *  Counted from the later of each conversation's own read mark and the moment
 *  the reader last cleared Chat's badge from the app list (`badge-seen`). That
 *  clears the number on the icon and nothing else: the rail inside Chat counts
 *  from the read marks alone, so the conversations are still unread there. */
export async function unreadConversations(actor: ChatActor): Promise<ChatUnreadConversation[]> {
    const [memberships, cleared] = await Promise.all([
        prisma.chatChannelMember.findMany({
            where: { userId: actor.id, requestedAt: null },
            select: {
                channelId: true,
                lastReadAt: true,
                muted: true,
                mutedUntil: true,
                locked: true,
                hiddenAt: true
            }
        }),
        badgeClearedAt(actor.id, "chat")
    ]);
    const concealed = await concealedFrom(actor.id, memberships);
    // Worked out rather than read, for the reason the rail works it out: a mute
    // with an end that has passed is not a mute, and nothing runs to clear it.
    // Nor anything off the reader's usual list - hidden, or locked and kept out
    // of sight: a number for a conversation the list does not show is the list
    // saying it is there.
    const heard = memberships.filter(
        (row) => !core.muteInForce(row) && listedFor(concealed, row.channelId)
    );
    if (heard.length === 0) return [];
    const [spaces, granted] = await Promise.all([
        reachableSpaceIds(actor),
        grantedSubjects(actor.id, "chat.channel")
    ]);

    // The open shelf's chat only, as the rail lists it: an organization keeping
    // its own chat is a count on its shelf, not on every shelf the reader has.
    const live = await onOpenShelf(
        actor,
        await prisma.chatChannel.findMany({
            // Only rooms the badge's reader can still open: a row left in a space
            // they no longer reach must not light a number for it.
            where: {
                ...membershipReach(
                    heard.map((row) => row.channelId),
                    spaces,
                    granted.keys()
                ),
                archived: false
            },
            select: { id: true, spaceId: true, orgId: true, lastMessageAt: true }
        })
    );
    if (live.length === 0) return [];

    const counts = await unreadCounts(
        actor,
        live,
        new Map(
            heard.map((row) => [row.channelId, { lastReadAt: laterMark(row.lastReadAt, cleared) }])
        )
    );
    return live.flatMap((channel) => {
        const unread = counts.get(channel.id) ?? 0;
        return unread > 0 ? [{ id: channel.id, unread, lastMessageAt: channel.lastMessageAt }] : [];
    });
}

/**
 * How much each channel has moved since this reader last looked.
 *
 * Counted from the read mark rather than stored as a number, because a stored
 * counter has to be decremented by every path that could have been read and one
 * of them always forgets. Own messages are excluded: sending one is having read
 * it, and a badge that counted them would never reach zero.
 *
 * Read per channel, a few channels at a time (`UNREAD_CONCURRENCY`), and each
 * read stops at `UNREAD_LIMIT` rows: what a badge shows is capped at 99, so
 * anything past the cap is work nobody sees. It used to be one grouped COUNT
 * across every channel with no upper bound, which for a public channel the
 * reader never opened meant counting its entire history on every message.
 * The index that serves each read is the partial one on unread messages,
 * `(channelId, createdAt)` where not deleted, not a reply and not a system line.
 */
export async function unreadCounts(
    actor: ChatActor,
    channels: readonly { id: string }[],
    mine: ReadonlyMap<string, { lastReadAt: Date | null }>
): Promise<Map<string, number>> {
    const counted = new Map<string, number>();
    if (channels.length === 0) return counted;
    // Read once and applied to every branch below. A blocked account writing
    // into a room this reader is in must not light their badge: the whole of
    // blocking somebody is not being made to look, and a number that says three
    // messages are waiting is Polaris asking them to look.
    const [blocked, floors] = await Promise.all([
        blockedIds(actor.id),
        // History from before this reader joined is not theirs to catch up on.
        history.historyFloors(
            actor.id,
            channels.map((channel) => channel.id)
        )
    ]);
    const ignored = [actor.id, ...blocked];

    // One bounded read per channel rather than one COUNT over all of them: a
    // public channel nobody here ever opened has no mark, so its threshold is
    // the beginning, and counting a million-message history to then show 99+
    // was a full scan per reader per message. Asking for one row past the cap
    // is all the badge can say anyway - Slack and Discord both stop at a
    // ceiling rather than count - and the partial index on unread messages
    // (`ChatMessage_unread_channelId_createdAt_idx`) answers each one by
    // walking at most that many entries.
    const reads = await inBatches(channels, UNREAD_CONCURRENCY, (channel) => {
        const mark = mine.get(channel.id)?.lastReadAt;
        const floor = floors.get(channel.id);
        return prisma.chatMessage.findMany({
            where: {
                channelId: channel.id,
                ...(mark ? { createdAt: { gt: mark } } : {}),
                deletedAt: null,
                authorId: { notIn: ignored },
                // Somebody joining is not somebody talking. A room that lit up
                // because a person walked into it is a badge that gets ignored,
                // which costs the messages that really are waiting.
                kind: { not: "system" },
                // A thread reply is unread inside the thread, not in the
                // channel: counting both would double every conversation that
                // has one.
                parentId: null,
                AND: [
                    history.readableWhere(
                        floor ? new Map([[channel.id, floor]]) : new Map(),
                        actor.id
                    )
                ]
            },
            select: { id: true },
            take: UNREAD_LIMIT
        });
    });

    channels.forEach((channel, index) => {
        counted.set(channel.id, Math.min(reads[index]?.length ?? 0, UNREAD_CAP));
    });
    return counted;
}

/** Everybody this account has blocked, as a plain list of ids. Its own helper
 *  because the counts above need it as an array to sit inside a `notIn`, and a
 *  set would only be turned back into one. */
async function blockedIds(userId: string): Promise<string[]> {
    const rows = await prisma.userBlock.findMany({
        where: { blockerId: userId },
        select: { blockedId: true }
    });
    return rows.map((row) => row.blockedId);
}

/** What a direct message is called: the people in it. Empty when the only other
 *  person deleted their account, which leaves a real conversation with a real
 *  history and nobody at the other end - so it says that rather than nothing. */
function directName(others: readonly { name: string }[], selfName: string): string {
    if (others.length === 0) return selfName;
    return others.map((other) => other.name).join(", ");
}

function isUniqueViolation(caught: unknown): boolean {
    return (
        typeof caught === "object" &&
        caught !== null &&
        (caught as Prisma.PrismaClientKnownRequestError).code === "P2002"
    );
}

/** Re-exported so callers need one import for the guard and the work. */
export { ChatAccessError, spaceAccess, channelAccess, type ChatActor };
