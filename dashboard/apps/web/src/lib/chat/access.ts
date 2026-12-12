/**
 * Who may reach which conversation.
 *
 * One rule decides everything downstream: **a conversation is reached by being
 * in it.** There is no administrator override and no instance-wide read. An
 * operator who runs the machine can read the database, and that is a different
 * and visible act; what they cannot do is open somebody's direct messages from a
 * screen Polaris drew for them. Chat is the one app here where the interesting
 * failure is not "somebody could not get in" but "somebody got in", so the
 * asymmetry is deliberate and stated rather than left for a reader to notice.
 *
 * The one softening is a space set to `internal`, which is the "everybody here"
 * room: whoever can see the owner is a member without being added. On an
 * organization's space that means the roster; on somebody's own space it means
 * anybody signed in holding `chat.use`.
 *
 * The other way in is a **grant**, and it is still the same rule rather than an
 * exception to it: a grant is a membership written once for a group instead of a
 * row per person, so an organization can hand a space to its support team or to
 * everybody holding a role and have that stay true as people join and leave. It
 * is consulted last, after every ordinary standing has come back with nothing,
 * which is what keeps it from quietly becoming how anybody reaches anything. See
 * `lib/access/grants.ts`.
 *
 * The instance permission (`chat.use`) says whether the app exists for this
 * account at all and is checked by the action layer. Everything below assumes it
 * passed and answers the narrower question.
 */

import { can } from "@polaris/auth";
import { prisma, type Prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { groupOwnerId } from "./ownership";
import { serviceKind, serviceReaches, type ServiceKind } from "./service-members";
import { memberOrgIds } from "@/lib/orgs/org-service";
import { currentChatOrgId, orgChatPeople } from "./isolation";
import { findPeople, SHORTEST_SEARCH, type FoundPeople } from "@/lib/people-search";
import { blockedBetween } from "@/lib/blocks";
import { spokenWait } from "./durations";
import { chatText, type ChatText } from "./text";
import type { NamespaceKey } from "@/lib/i18n/types";
import {
    grantHolders,
    grantedCapabilities,
    grantedCapability,
    grantedSubjects,
    type HeldOrgRole
} from "@/lib/access/grants";

/** The caller, as the action layer resolved them. */
export interface ChatActor {
    readonly id: string;
}

/** What somebody may do in a space. `owner` outranks both stored roles. */
export type ChatSpaceAccess = "member" | "admin" | "owner";

/** A refusal: a message under `errors` in the `chat` catalog, and its values. */
export type ChatErrorText = ChatText<Extract<NamespaceKey<"chat">, `errors.${string}`>>;

/**
 * A refusal the person who asked is shown.
 *
 * Thrown with a key from the `chat` catalog rather than a sentence, because it
 * is read by whoever pressed the button, in their language, and only the layer
 * that answers them knows which that is: `textIn(locale)` is what an action or a
 * route hands back. `message` stays the English sentence, for logs and for any
 * caller that has no reader to ask.
 */
export class ChatAccessError extends Error {
    readonly text: ChatErrorText;

    constructor(text: ChatErrorText = { key: "errors.notInConversation" }) {
        super(chatText(core.DEFAULT_LOCALE, text));
        this.text = text;
        this.name = "ChatAccessError";
    }

    /** The refusal in one reader's language. */
    textIn(locale: core.Locale): string {
        return chatText(locale, this.text);
    }
}

/**
 * Refused by the instance's rules rather than by who the caller is: a message
 * longer than this kind of conversation allows, an edit past its window, a
 * file bigger than the ceiling.
 *
 * A subclass because every caller does the same thing with both - shows the
 * sentence - and one catch that missed this would turn a limit into a 500. The
 * name is what tells the two apart in a log.
 */
export class ChatRuleError extends ChatAccessError {
    constructor(text: ChatErrorText) {
        super(text);
        this.name = "ChatRuleError";
    }
}

/** The space as the standing rule reads it. */
interface StandingSpace {
    readonly ownerId: string;
    readonly orgId: string | null;
    readonly visibility: string;
}

/** What is known about one person when their standing is decided. */
interface StandingFacts {
    /** Their role on the member list, or null when they are not on it. */
    readonly memberRole: string | null;
    /** Whether they read the organization that owns the space. */
    readonly inOrg: boolean;
    /** The strongest grant over the space they hold, or "". */
    readonly granted: string;
}

/**
 * The one rule for a person's standing in a space, in the order it is asked:
 * the owner, the member list, an internal space's organization, a grant. Both
 * `spaceAccess` and `spaceStandings` decide through it, so one person asked
 * about alone and in a batch cannot come back different.
 */
function standingIn(
    space: StandingSpace,
    userId: string,
    facts: StandingFacts
): ChatSpaceAccess | null {
    if (space.ownerId === userId) return "owner";
    if (facts.memberRole) return facts.memberRole === "admin" ? "admin" : "member";
    if (space.visibility === "internal" && (!space.orgId || facts.inOrg)) return "member";
    if (facts.granted === "admin") return "admin";
    return facts.granted === "member" ? "member" : null;
}

/**
 * What this actor may do in this space, or null when it is not theirs to reach.
 *
 * An archived space still resolves: reading what was said in one is exactly what
 * archiving is for. Writing to it is refused by the write path, not here.
 */
export async function spaceAccess(
    actor: ChatActor,
    spaceId: string
): Promise<ChatSpaceAccess | null> {
    const space = await prisma.chatSpace.findUnique({
        where: { id: spaceId },
        select: { ownerId: true, orgId: true, visibility: true }
    });
    if (!space) return null;
    if (space.ownerId === actor.id) return "owner";

    const membership = await prisma.chatSpaceMember.findUnique({
        where: { spaceId_userId: { spaceId, userId: actor.id } },
        select: { role: true }
    });
    const facts = { memberRole: membership?.role ?? null, inOrg: false, granted: "" };
    if (!facts.memberRole && space.visibility === "internal" && space.orgId) {
        facts.inOrg = (await memberOrgIds(actor.id)).includes(space.orgId);
    }
    const ordinary = standingIn(space, actor.id, facts);
    if (ordinary) return ordinary;

    // Handed to a team or to a role rather than to a person. Asked last: it is
    // one more query, and everybody who reaches a space the ordinary way has
    // already been answered above.
    facts.granted = await grantedCapability(actor.id, "chat.space", spaceId);
    return standingIn(space, actor.id, facts);
}

/**
 * `spaceAccess` for many people at once, by the same rule: the member list,
 * the organization's roster and the grants are each read once for the batch
 * rather than once per person, and only for whoever is still unanswered. A
 * person the space does not reach maps to null; an unknown space maps everyone
 * to null.
 */
export async function spaceStandings(
    spaceId: string,
    userIds: readonly string[]
): Promise<Map<string, ChatSpaceAccess | null>> {
    const ids = [...new Set(userIds)];
    const standings = new Map<string, ChatSpaceAccess | null>(ids.map((id) => [id, null]));
    if (ids.length === 0) return standings;
    const space = await prisma.chatSpace.findUnique({
        where: { id: spaceId },
        select: { ownerId: true, orgId: true, visibility: true, org: { select: { ownerId: true } } }
    });
    if (!space) return standings;

    const members = await prisma.chatSpaceMember.findMany({
        where: { spaceId, userId: { in: ids.filter((id) => id !== space.ownerId) } },
        select: { userId: true, role: true }
    });
    const memberRole = new Map(members.map((row) => [row.userId, row.role]));

    let held: Promise<(HeldOrgRole & { readonly restricted: boolean })[]> | null = null;
    const memberships = () =>
        (held ??= prisma.organizationMember.findMany({
            where: { userId: { in: ids } },
            select: { userId: true, orgId: true, role: true, restricted: true, suspendedAt: true }
        }));
    const needsOrg = space.visibility === "internal" && Boolean(space.orgId);
    const inOrg = new Set<string>();
    if (needsOrg && ids.some((id) => id !== space.ownerId && !memberRole.has(id))) {
        if (space.org?.ownerId) inOrg.add(space.org.ownerId);
        for (const row of await memberships()) {
            if (row.orgId === space.orgId && !row.restricted) inOrg.add(row.userId);
        }
    }

    const facts = (id: string, granted = ""): StandingFacts => ({
        memberRole: memberRole.get(id) ?? null,
        inOrg: inOrg.has(id),
        granted
    });
    const unanswered: string[] = [];
    for (const id of ids) {
        const standing = standingIn(space, id, facts(id));
        standings.set(id, standing);
        if (!standing) unanswered.push(id);
    }
    if (unanswered.length === 0) return standings;

    // The grants last, as `spaceAccess` asks them: one query for the space's,
    // and the teams and roles of the unanswered only when there are any.
    const granted = await grantedCapabilities(unanswered, "chat.space", spaceId, memberships);
    for (const id of unanswered)
        standings.set(id, standingIn(space, id, facts(id, granted.get(id))));
    return standings;
}

/**
 * Everybody who runs this space besides its owner: the administrators on the
 * member list and whoever a grant makes one, judged by `spaceStandings` so a
 * grant out of its hours does not count. Bounded.
 */
export async function spaceAdminIds(spaceId: string, limit = 1_000): Promise<string[]> {
    const [listed, granted] = await Promise.all([
        prisma.chatSpaceMember.findMany({
            where: { spaceId, role: "admin" },
            take: limit,
            select: { userId: true }
        }),
        grantHolders("chat.space", spaceId, "admin", limit)
    ]);
    const standings = await spaceStandings(spaceId, [
        ...listed.map((row) => row.userId),
        ...granted
    ]);
    return [...standings].filter(([, standing]) => standing === "admin").map(([id]) => id);
}

/** The same, refused loudly. */
export async function requireSpace(
    actor: ChatActor,
    spaceId: string,
    minimum: ChatSpaceAccess = "member"
): Promise<ChatSpaceAccess> {
    const access = await spaceAccess(actor, spaceId);
    if (!access) throw new ChatAccessError({ key: "errors.notInSpace" });
    if (minimum === "admin" && access === "member") {
        throw new ChatAccessError({ key: "errors.spaceAdminOnly" });
    }
    return access;
}

/** What a reader may do in one channel. */
export interface ChannelAccess {
    readonly channelId: string;
    readonly spaceId: string | null;
    readonly kind: string;
    readonly archived: boolean;
    /** Whether they are a row in the channel rather than reaching it through the
     *  space. Only a member has a read mark, so this decides whether catching up
     *  writes anything. */
    readonly member: boolean;
    /** Whether they may post. False in an archived channel and in an archived
     *  space, which is what archiving means. */
    readonly mayPost: boolean;
    /**
     * When a timeout on this person ends, or null when there is none.
     *
     * Carried beside `mayPost` rather than folded into it, because the two are
     * refused with different sentences and one of them has a moment in it.
     * "This conversation is archived" said to somebody who has been timed out
     * for ten minutes is a lie that makes them go and ask somebody about it.
     */
    readonly mutedUntil: Date | null;
    /**
     * Whether posting here is closed to them because only whoever runs it may
     * post: a group whose owner turned sending off, or an announcement channel
     * in a space. Kept apart from `mayPost` because reacting and voting stay
     * open, and because it is refused with its own sentence.
     */
    readonly adminsOnly: boolean;
    /** Whether they may rename it, set the topic, or add people. */
    readonly mayAdminister: boolean;
    /**
     * Whether they may take down somebody else's message here.
     *
     * Wider than `mayAdminister` by exactly one case: the person whose group it
     * is. A group has no administrators - there is no roster of roles to be on -
     * so without this the only thing anybody could do about a message posted
     * into a group they started was leave it there. It is deliberately not the
     * same flag: running a channel in a space is a standing that comes with
     * renaming it, deleting it and removing people, and none of that follows
     * from being the one who started a group chat.
     */
    readonly mayModerate: boolean;
}

/**
 * A member the server runs (`service-members.ts`), in a conversation that put it
 * there. It reads and posts like a member and administers nothing; an archived
 * conversation is closed to it as to anybody.
 */
async function serviceAccess(
    service: ServiceKind,
    channelId: string
): Promise<ChannelAccess | null> {
    const channel = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: {
            id: true,
            kind: true,
            spaceId: true,
            archived: true,
            space: { select: { archived: true } }
        }
    });
    if (!channel || !(await serviceReaches(service, channelId))) return null;
    return {
        channelId: channel.id,
        spaceId: channel.spaceId,
        kind: channel.kind,
        archived: channel.archived,
        member: false,
        // The game bridge only reads what a game shows; it never writes here.
        mayPost: service !== "game" && !channel.archived && !(channel.space?.archived ?? false),
        mutedUntil: null,
        adminsOnly: false,
        mayAdminister: false,
        mayModerate: false
    };
}

/**
 * Resolve one channel for one reader, or null when they cannot reach it.
 *
 * A direct message and a private channel are reached one way only: a membership
 * row. A public channel in a space is reached by reaching the space, which is
 * what makes an `internal` space usable without adding everybody to every
 * channel in it.
 */
export async function channelAccess(
    actor: ChatActor,
    channelId: string
): Promise<ChannelAccess | null> {
    const service = serviceKind(actor.id);
    if (service) return serviceAccess(service, channelId);
    const channel = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: {
            id: true,
            kind: true,
            spaceId: true,
            ownerId: true,
            createdById: true,
            private: true,
            archived: true,
            membersMaySend: true,
            space: { select: { archived: true } }
        }
    });
    if (!channel) return null;

    const membership = await prisma.chatChannelMember.findUnique({
        where: { channelId_userId: { channelId, userId: actor.id } },
        select: { role: true, timeoutUntil: true }
    });
    // A timeout in a space is a timeout everywhere in it - that is what makes it
    // a moderation tool rather than a per-room nuisance - so the space's row is
    // read as well as this room's, and the later of the two is the one in force.
    const spaceTimeout = channel.spaceId
        ? ((
              await prisma.chatSpaceMember.findUnique({
                  where: { spaceId_userId: { spaceId: channel.spaceId, userId: actor.id } },
                  select: { timeoutUntil: true }
              })
          )?.timeoutUntil ?? null)
        : null;
    const mutedUntil = latest(membership?.timeoutUntil ?? null, spaceTimeout);
    // Expired is the same as never: it ends on its own, which is the whole
    // reason it is a moment rather than a flag.
    const quiet = mutedUntil !== null && mutedUntil.getTime() > Date.now();

    const spaceArchived = channel.space?.archived ?? false;
    const live = !channel.archived && !spaceArchived;

    if (!channel.spaceId) {
        // A direct message or a group. There is no space to fall back on, so the
        // row is the whole answer, and everybody in a two-person conversation is
        // equal in it - a group is the one exception, and only over messages.
        if (!membership) return null;
        return {
            channelId: channel.id,
            spaceId: null,
            kind: channel.kind,
            archived: channel.archived,
            member: true,
            mayPost: live && !quiet,
            mutedUntil: quiet ? mutedUntil : null,
            adminsOnly: sendClosed(channel, actor.id, false),
            mayAdminister: false,
            mayModerate: channel.kind === "group" && groupOwnerId(channel) === actor.id
        };
    }

    const space = await spaceAccess(actor, channel.spaceId);
    // A channel is reached by a grant naming the channel itself - which is how
    // one room of a space goes to one team without the rest of the space going
    // with it, and so it has to stand on its own: somebody handed the room and
    // nothing else does not reach the space, and asking the space first would
    // refuse them a room they were given. A grant on the SPACE is the other
    // direction and does not open its private rooms: private means chosen, and a
    // grant on the space is not a choice about this room.
    //
    // Asked only once every ordinary standing has come back short, so the common
    // case still pays for no extra query.
    const granted =
        !space || (channel.private && !membership)
            ? await grantedCapability(actor.id, "chat.channel", channel.id)
            : "";
    if (!space && !granted) return null;
    if (channel.private && !membership && !granted) return null;

    const admin =
        space === "owner" ||
        space === "admin" ||
        membership?.role === "admin" ||
        granted === "admin";
    return {
        channelId: channel.id,
        spaceId: channel.spaceId,
        kind: channel.kind,
        archived: channel.archived,
        member: Boolean(membership),
        // Nobody who may moderate the room is held by a timeout in it. One put on
        // an administrator by another is a decision about a role, not a gag, and
        // a moderator who cannot answer cannot moderate.
        mayPost: live && (!quiet || admin),
        mutedUntil: quiet && !admin ? mutedUntil : null,
        adminsOnly: sendClosed(channel, actor.id, admin),
        mayAdminister: admin,
        mayModerate: admin
    };
}

/** A channel somebody can open, as much of it as a read mark needs. */
export interface ReachableChannel {
    readonly channelId: string;
    readonly spaceId: string | null;
    readonly kind: string;
}

/**
 * Which of these channels the actor can open: the answer `channelAccess` gives
 * each one, for a batch ("mark all read" on a heading of up to
 * `MAX_CHAT_RECEIPTS` conversations) in a bounded number of queries instead of
 * three or more per channel.
 *
 * The channels and the actor's rows on them are read once, and each distinct
 * space's standing once (`spaceAccess`). A direct message or group is reached by
 * its row; a channel in a space the actor reaches, by the space unless it is
 * private and they have no row. Only what is left - an answer that turns on a
 * grant naming the channel itself - is asked about alone, through
 * `channelAccess`, so the rule stays in one place.
 */
export async function reachableChannels(
    actor: ChatActor,
    channelIds: readonly string[]
): Promise<Map<string, ReachableChannel>> {
    const ids = [...new Set(channelIds)];
    const reached = new Map<string, ReachableChannel>();
    if (ids.length === 0) return reached;
    const [channels, rows] = await Promise.all([
        prisma.chatChannel.findMany({
            where: { id: { in: ids } },
            select: { id: true, kind: true, spaceId: true, private: true }
        }),
        prisma.chatChannelMember.findMany({
            where: { userId: actor.id, channelId: { in: ids } },
            select: { channelId: true }
        })
    ]);
    const member = new Set(rows.map((row) => row.channelId));
    const spaceIds = [
        ...new Set(channels.flatMap((channel) => (channel.spaceId ? [channel.spaceId] : [])))
    ];
    const standings = new Map(
        await Promise.all(
            spaceIds.map(async (spaceId) => [spaceId, await spaceAccess(actor, spaceId)] as const)
        )
    );
    for (const channel of channels) {
        const view = { channelId: channel.id, spaceId: channel.spaceId, kind: channel.kind };
        const reachedOrdinarily = channel.spaceId
            ? Boolean(standings.get(channel.spaceId)) &&
              (!channel.private || member.has(channel.id))
            : member.has(channel.id);
        // A direct message or group has nothing past its row to ask about.
        if (reachedOrdinarily || (channel.spaceId && (await channelAccess(actor, channel.id))))
            reached.set(channel.id, view);
    }
    return reached;
}

/**
 * Whether only whoever runs a conversation may post in it and this actor is
 * not them. A group is run by its owner; a space channel by its administrators.
 * A direct message has nobody over it, so it is never closed.
 *
 * Asked by the send path and by the screen that draws the composer, so the two
 * cannot disagree.
 */
export function sendClosed(
    channel: {
        readonly kind: string;
        readonly spaceId: string | null;
        readonly ownerId: string | null;
        readonly createdById?: string | null;
        readonly membersMaySend: boolean;
    },
    actorId: string,
    administers: boolean
): boolean {
    if (channel.membersMaySend !== false) return false;
    if (channel.spaceId) return !administers;
    if (channel.kind !== "group") return false;
    return groupOwnerId(channel) !== actorId;
}

/** The later of two moments, either of which may be absent. */
function latest(one: Date | null, two: Date | null): Date | null {
    if (!one) return two;
    if (!two) return one;
    return one.getTime() >= two.getTime() ? one : two;
}

/** The same, refused loudly. */
export async function requireChannel(actor: ChatActor, channelId: string): Promise<ChannelAccess> {
    const access = await channelAccess(actor, channelId);
    if (!access) throw new ChatAccessError();
    return access;
}

/** The same again, for a write. Says which of the reasons refused it, since
 *  "you are not in it" and "it is archived" call for different next steps.
 *
 *  `reacting` is a reaction or a poll vote: those stay open where only whoever
 *  runs the conversation may post, the same as WhatsApp's announcement groups. */
export async function requirePostable(
    actor: ChatActor,
    channelId: string,
    options: { readonly reacting?: boolean } = {}
): Promise<ChannelAccess> {
    const access = await requireChannel(actor, channelId);
    if (access.mutedUntil) {
        // Said as a wait rather than as a timestamp. Somebody who has just been
        // stopped mid-sentence needs to know how long for, and a moment in ISO
        // is a thing to be decoded rather than read.
        const left = Math.max(1, Math.ceil((access.mutedUntil.getTime() - Date.now()) / 1000));
        throw new ChatAccessError({ key: "errors.timedOut", params: { wait: spokenWait(left) } });
    }
    if (!access.mayPost) throw new ChatAccessError({ key: "errors.conversationArchived" });
    if (access.adminsOnly && !options.reacting) {
        throw new ChatAccessError({ key: "errors.onlyAdminsSend" });
    }
    return access;
}

/**
 * Every channel this actor can currently reach.
 *
 * Used by the rail to list conversations and by the live stream to decide which
 * frames are theirs to be told about. One query per source rather than a join
 * across four tables: the sets are small (a person is in tens of channels, not
 * thousands) and each source is a different question, which a single clever
 * query would make unreadable without making it faster.
 */
export async function reachableChannelIds(actor: ChatActor): Promise<Set<string>> {
    const [direct, spaces, granted] = await Promise.all([
        prisma.chatChannelMember.findMany({
            where: { userId: actor.id },
            select: { channelId: true, channel: { select: { spaceId: true } } }
        }),
        reachableSpaceIds(actor),
        // One room handed to a team, without the space it is in going with it.
        grantedSubjects(actor.id, "chat.channel")
    ]);

    const open = spaces.size
        ? await prisma.chatChannel.findMany({
              where: { spaceId: { in: [...spaces] }, private: false },
              select: { id: true }
          })
        : [];

    // A row in a space's channel is not access on its own: reading one leaves a
    // row behind, and it outlives leaving the organization or the space turning
    // private. `channelAccess` asks the space first, so this does too - or search,
    // toasts and the live stream would go on serving a room that refuses to open.
    const member = direct.filter((row) => !row.channel.spaceId || spaces.has(row.channel.spaceId));

    return new Set([
        ...member.map((row) => row.channelId),
        ...open.map((row) => row.id),
        ...granted.keys()
    ]);
}

/**
 * The channels a membership row still opens, as a where clause.
 *
 * A row on its own is the whole answer only for a direct message or a group.
 * In a space it is not: reading a public channel leaves one behind, and it
 * outlives the space turning private or its organization being left - so a row
 * in a space counts only while the space is reachable or the room itself was
 * granted, the same two ways `channelAccess` lets it through. Asked in the
 * query, so a room that refuses to open is never read, listed or counted.
 */
export function membershipReach(
    channelIds: readonly string[],
    spaces: ReadonlySet<string>,
    granted: Iterable<string>
): Prisma.ChatChannelWhereInput {
    const rooms = [...granted];
    return {
        id: { in: [...channelIds] },
        OR: [
            { spaceId: null },
            ...(spaces.size ? [{ spaceId: { in: [...spaces] } }] : []),
            ...(rooms.length ? [{ id: { in: rooms } }] : [])
        ]
    };
}

/**
 * Which of these accounts can be talked to at all.
 *
 * Somebody whose `chat.use` has been taken away does not have the app: no rail,
 * no conversations, nothing that would show them a message. Putting them in one
 * anyway would be a room where somebody is spoken to and never hears it, and the
 * person doing the speaking would have no way to know. So they are not offered
 * in a picker and they are refused at the write.
 *
 * One resolution per account rather than a single query, because whether
 * somebody holds a capability is a policy evaluation and not a column - roles,
 * policies, groups and the override on the account all get a say. The sets here
 * are a popup's worth or a group's worth, so the cost is bounded by the shape of
 * the thing asking.
 */
/**
 * Who this account may start a conversation with.
 *
 * The instance-wide person search, narrowed to accounts that can actually
 * receive a message: an account without `chat.use` has no screen one could
 * arrive on, and that is the same capability the write enforces, so what is
 * offered and what is allowed are one set.
 *
 * Everything else about who may be found - that nothing is listed, and that
 * somebody who has hidden themselves is not there at all - is `findPeople`,
 * because it is a privacy rule and must not have a second copy here.
 *
 * In an organization that keeps its own chat, its people and nobody else. That
 * is what makes it the organization's chat rather than the same directory with
 * a different name on it, and the write refuses the same set.
 */
export async function searchForConversation(
    actor: ChatActor,
    query: string,
    limit = 8
): Promise<FoundPeople> {
    const reachable = await conversationReach(actor);
    return findPeople(actor, query, { reachableOnly: true, reachable, limit });
}

/**
 * The searcher themself, when what they typed names them - every people search
 * leaves its own searcher out, and this is the way back to the conversation
 * with yourself, which no longer holds a fixed place on the rail.
 */
export async function selfMatching(
    actor: ChatActor,
    query: string
): Promise<{ id: string; name: string } | null> {
    const term = query.trim().replace(/^@/, "").toLowerCase();
    if (term.length < SHORTEST_SEARCH) return null;
    const me = await prisma.user.findUnique({
        where: { id: actor.id },
        select: { name: true, username: true }
    });
    if (!me) return null;
    const named = [me.name, me.username].some((text) => text?.toLowerCase().includes(term));
    if (!named) return null;
    return { id: actor.id, name: me.name || (me.username ? `@${me.username}` : "") };
}

/**
 * Which of these accounts this one could open a direct message with, for a
 * list that is not a search: the same reach `searchForConversation` applies,
 * and no block in either direction - what `findPeople` leaves out of a search.
 */
export async function directReachable(
    actor: ChatActor,
    userIds: readonly string[]
): Promise<Set<string>> {
    const [reachable, blocked] = await Promise.all([
        conversationReach(actor),
        blockedBetween(actor.id, userIds)
    ]);
    return reachable(userIds.filter((id) => id !== actor.id && !blocked.has(id)));
}

/** `chat.use`, narrowed to the organization's own people while its chat is the
 *  one in use. */
async function conversationReach(
    actor: ChatActor
): Promise<(userIds: readonly string[]) => Promise<Set<string>>> {
    const orgId = await currentChatOrgId(actor.id);
    const roster = orgId ? await orgChatPeople(orgId) : null;
    return roster
        ? async (userIds: readonly string[]) => {
              const allowed = await messageable(userIds);
              return new Set([...allowed].filter((id) => roster.has(id)));
          }
        : messageable;
}

/**
 * Who can be named with an @ in one conversation.
 *
 * The people in the room, and only them. Which is both what everybody expects -
 * Discord and WhatsApp offer the room, not a directory - and the privacy answer:
 * being in a conversation together is the fact that makes somebody nameable,
 * rather than sharing a space in another app entirely.
 *
 * That was the bug. The @ picker had one reach for the whole dashboard, worked
 * out from shared work - Tasks spaces and organization rosters - so two people
 * whose only connection was the conversation they were sitting in could not name
 * each other in it. Nothing was refused; the list simply came back empty.
 *
 * Null when this account cannot reach the conversation at all, which the caller
 * answers by falling back rather than by refusing: a caret typing @ is not a
 * request worth failing.
 */
export async function conversationAudience(
    actor: ChatActor,
    channelId: string
): Promise<string[] | null> {
    const access = await channelAccess(actor, channelId);
    if (!access) return null;

    // A channel in a space is read by the space's people, whether or not they
    // have a row on the channel: a public channel has member rows only for the
    // people who joined it, and everybody in the space can see what is said.
    // A private one is its own list, which is what makes it private.
    const open = access.spaceId ? !(await isPrivate(channelId)) : false;
    const [space, inSpace, inChannel] = await Promise.all([
        // The owner, who has no membership row of their own - the space is
        // theirs - and would otherwise be the one person nobody could name.
        open && access.spaceId
            ? prisma.chatSpace.findUnique({
                  where: { id: access.spaceId },
                  select: { ownerId: true }
              })
            : null,
        open && access.spaceId
            ? prisma.chatSpaceMember.findMany({
                  where: { spaceId: access.spaceId },
                  select: { userId: true }
              })
            : [],
        prisma.chatChannelMember.findMany({ where: { channelId }, select: { userId: true } })
    ]);

    const ids = [...inSpace, ...inChannel].map((row) => row.userId);
    if (space?.ownerId) ids.push(space.ownerId);
    return [...new Set(ids)];
}

/** Who a conversation reaches, as the pieces its audience is made of - the
 *  space when the channel is open to all of it, the space's owner, and the
 *  channel's own rows - rather than as the list of every one of them. */
interface AudienceParts {
    readonly spaceId: string | null;
    readonly ownerId: string | null;
    readonly channelId: string;
}

async function audienceParts(actor: ChatActor, channelId: string): Promise<AudienceParts | null> {
    const access = await channelAccess(actor, channelId);
    if (!access) return null;
    const open = access.spaceId ? !(await isPrivate(channelId)) : false;
    const space =
        open && access.spaceId
            ? await prisma.chatSpace.findUnique({
                  where: { id: access.spaceId },
                  select: { ownerId: true }
              })
            : null;
    return { spaceId: open ? access.spaceId : null, ownerId: space?.ownerId ?? null, channelId };
}

/**
 * `conversationAudience` as a filter on people instead of a list of them, for
 * a query that also has its own `take`: membership becomes an EXISTS the
 * database answers with the (spaceId, userId) and (channelId, userId) indexes,
 * so naming somebody in a room of a million never loads the million. Null when
 * this account cannot reach the conversation, as `conversationAudience`.
 */
export async function conversationAudienceWhere(
    actor: ChatActor,
    channelId: string
): Promise<Prisma.UserWhereInput | null> {
    const parts = await audienceParts(actor, channelId);
    if (!parts) return null;
    return {
        OR: [
            ...(parts.spaceId
                ? [{ chatSpaceMemberships: { some: { spaceId: parts.spaceId } } }]
                : []),
            ...(parts.ownerId ? [{ id: parts.ownerId }] : []),
            { chatChannelMemberships: { some: { channelId: parts.channelId } } }
        ]
    };
}

/**
 * One page of `conversationAudience`, in id order after `after`, read with a
 * keyset in the database rather than by loading the whole list and slicing it
 * - which made walking a large room page by page quadratic. The space's rows
 * and the channel's rows are each read up to `take` past the cursor and merged,
 * which is exactly the first `take` of their union.
 */
export async function conversationAudiencePage(
    actor: ChatActor,
    channelId: string,
    after: string | null | undefined,
    take: number
): Promise<string[] | null> {
    const parts = await audienceParts(actor, channelId);
    if (!parts) return null;
    const past = after ? { userId: { gt: after } } : {};
    const [inSpace, inChannel] = await Promise.all([
        parts.spaceId
            ? prisma.chatSpaceMember.findMany({
                  where: { spaceId: parts.spaceId, ...past },
                  orderBy: { userId: "asc" },
                  select: { userId: true },
                  take
              })
            : [],
        prisma.chatChannelMember.findMany({
            where: { channelId, ...past },
            orderBy: { userId: "asc" },
            select: { userId: true },
            take
        })
    ]);
    const ids = new Set([...inSpace, ...inChannel].map((row) => row.userId));
    if (parts.ownerId && (!after || parts.ownerId > after)) ids.add(parts.ownerId);
    return [...ids].sort().slice(0, take);
}

async function isPrivate(channelId: string): Promise<boolean> {
    const channel = await prisma.chatChannel.findUnique({
        where: { id: channelId },
        select: { private: true }
    });
    return channel?.private ?? false;
}

/**
 * Whether this account may change how one conversation looks - its name and its
 * picture, which are the same decision.
 *
 * A predicate over facts rather than a query, because it is asked in three
 * places that already hold them - the route that stores the bytes, the action
 * that renames, and the list that decides whether to offer either - and a rule
 * with three implementations is a rule that will disagree with itself the first
 * time any of them is edited.
 *
 * Somebody who administers the space runs its channels. A group has no
 * administrators, so it has an owner: whoever started it, until they hand it
 * over. Everybody else in the group only if the owner has said so, because a
 * group photo anybody can change is a group photo that changes.
 */
export function picturesAllowed(
    channel: {
        readonly kind: string;
        readonly ownerId: string | null;
        readonly createdById?: string | null;
        readonly membersMayEdit: boolean;
        readonly mayAdminister: boolean;
    },
    actorId: string
): boolean {
    if (channel.mayAdminister) return true;
    if (channel.kind !== "group") return false;
    // The owner always, and everybody else only if the owner said so. Both the
    // name and the picture answer to this: they are the two things a group looks
    // like, and splitting them would be two switches for one decision.
    return groupOwnerId(channel) === actorId || channel.membersMayEdit;
}

/**
 * Whether this reader may pin a message for everybody in a conversation.
 *
 * WhatsApp's rule for the conversations it has, Discord's for the ones it has:
 * either person in a direct message; in a group, the owner, and everybody else
 * when the owner lets the group change how it looks (the same switch WhatsApp's
 * "Edit group settings" is); in a space's channel, whoever runs it - Discord
 * keeps pinning to the people who manage messages.
 *
 * One function, asked by the screen to decide what to offer and by the service
 * to decide what to allow, so the two cannot drift apart.
 */
export function pinsAllowed(
    channel: {
        readonly kind: string;
        readonly ownerId: string | null;
        readonly createdById?: string | null;
        readonly membersMayEdit: boolean;
        readonly mayModerate: boolean;
    },
    actorId: string
): boolean {
    if (channel.kind === "dm") return true;
    if (channel.kind === "group") {
        return groupOwnerId(channel) === actorId || channel.membersMayEdit;
    }
    return channel.mayModerate;
}

/**
 * Whether this reader may add people to a conversation.
 *
 * A channel is run by whoever administers its space. A group by its owner, and by
 * everybody else in it unless the owner has closed that - which is the one way
 * to keep a group to the people who started it. A direct message takes nobody:
 * a third person makes it a group, which is its own action.
 *
 * Same shape as `picturesAllowed`, for the same reason: the list that decides
 * whether to offer the button and the service that adds must not disagree.
 */
export function invitesAllowed(
    channel: {
        readonly kind: string;
        readonly spaceId: string | null;
        readonly ownerId: string | null;
        readonly createdById?: string | null;
        readonly membersMayInvite: boolean;
        readonly mayAdminister: boolean;
    },
    actorId: string
): boolean {
    if (channel.spaceId) return channel.mayAdminister;
    if (channel.kind !== "group") return false;
    return groupOwnerId(channel) === actorId || channel.membersMayInvite;
}

/**
 * Whether this reader may use `@everyone` and `@here` in a conversation.
 *
 * Only a group has a say in it: its owner always, and everybody else unless the
 * owner has closed it - one person in a group of forty pinging all of them is
 * the thing an owner wants to be able to stop. Everywhere else it is allowed,
 * which is how it has always been.
 *
 * Same shape as `invitesAllowed`, so the composer that offers the words and the
 * send that refuses them ask one question.
 */
export function roomMentionsAllowed(
    channel: {
        readonly kind: string;
        readonly ownerId: string | null;
        readonly createdById?: string | null;
        readonly membersMayMention: boolean;
        readonly spaceId?: string | null;
        readonly space?: { readonly membersMayMentionEveryone: boolean } | null;
    },
    actorId: string,
    /** Whether the actor runs the space the channel is in. Only read for a
     *  channel in a space. */
    spaceAdmin = false
): boolean {
    if (channel.kind === "group")
        return groupOwnerId(channel) === actorId || channel.membersMayMention;
    // A channel in a space tells the whole space, so it is the space's admins'
    // to use unless they handed it out - Discord's "Mention @everyone".
    if (channel.spaceId && channel.space)
        return spaceAdmin || channel.space.membersMayMentionEveryone;
    return true;
}

/** Whether a space standing runs the space, for `roomMentionsAllowed`. */
export function runsSpace(standing: ChatSpaceAccess | null): boolean {
    return standing === "owner" || standing === "admin";
}

export async function messageable(userIds: readonly string[]): Promise<Set<string>> {
    const unique = [...new Set(userIds)];
    if (unique.length === 0) return new Set();
    const verdicts = await Promise.all(
        unique.map(async (userId) => [userId, await can(userId, "chat.use")] as const)
    );
    return new Set(verdicts.filter(([, allowed]) => allowed).map(([userId]) => userId));
}

/** Every space this actor can reach, by the four ways in. */
export async function reachableSpaceIds(actor: ChatActor): Promise<Set<string>> {
    const [orgs, granted] = await Promise.all([
        memberOrgIds(actor.id),
        grantedSubjects(actor.id, "chat.space")
    ]);
    return spacesReachedBy(actor, orgs, granted);
}

/** `reachableSpaceIds` with the organizations and space grants already read. */
async function spacesReachedBy(
    actor: ChatActor,
    orgs: readonly string[],
    granted: ReadonlyMap<string, string>
): Promise<Set<string>> {
    const spaces = await prisma.chatSpace.findMany({
        where: {
            OR: [
                { ownerId: actor.id },
                { members: { some: { userId: actor.id } } },
                { visibility: "internal", orgId: null },
                ...(orgs.length ? [{ visibility: "internal", orgId: { in: [...orgs] } }] : []),
                // Handed to a team or a role. The ids are resolved rather than
                // joined, because a grant names its principal by kind and id and
                // there is no relation for the database to walk.
                ...(granted.size ? [{ id: { in: [...granted.keys()] } }] : [])
            ]
        },
        select: { id: true }
    });
    return new Set(spaces.map((space) => space.id));
}

/** What decides which space channels somebody runs, read once for all of them. */
export interface AdministeredFacts {
    /** Every space they reach at all. */
    readonly reachable: ReadonlySet<string>;
    /** The spaces they own or administer. */
    readonly adminSpaces: readonly string[];
    /** The space channels they have a membership row in, and its role. */
    readonly rooms: ReadonlyMap<string, string>;
    /** The channels handed to them by a grant, and its strongest capability. */
    readonly grantedRooms: ReadonlyMap<string, string>;
}

/**
 * The space channels somebody runs, as a where clause: the same answer
 * `channelAccess` gives as `mayAdminister`, for every channel at once.
 *
 * Three ways, each with the condition `channelAccess` puts on it: running the
 * space runs its open rooms and the private ones they were let into; an
 * administrator's row in a room counts while the room is still reachable; and a
 * grant of the room counts where it is asked - when the space is out of reach
 * or the room is private and they have no row in it. Null when there are none.
 */
export function administeredChannelsWhere(
    facts: AdministeredFacts
): Prisma.ChatChannelWhereInput | null {
    const reachable = [...facts.reachable];
    const member = [...facts.rooms.keys()];
    const granted = [...facts.grantedRooms.keys()];
    const adminRooms = [...facts.rooms].filter(([, role]) => role === "admin").map(([id]) => id);
    const adminGranted = [...facts.grantedRooms]
        .filter(([, capability]) => capability === "admin")
        .map(([id]) => id);
    const entered = [...member, ...granted];
    const ways: Prisma.ChatChannelWhereInput[] = [
        ...(facts.adminSpaces.length
            ? [
                  {
                      spaceId: { in: [...facts.adminSpaces] },
                      OR: [{ private: false }, ...(entered.length ? [{ id: { in: entered } }] : [])]
                  }
              ]
            : []),
        ...(adminRooms.length && (reachable.length || granted.length)
            ? [
                  {
                      id: { in: adminRooms },
                      OR: [
                          ...(reachable.length ? [{ spaceId: { in: reachable } }] : []),
                          ...(granted.length ? [{ id: { in: granted } }] : [])
                      ]
                  }
              ]
            : []),
        ...(adminGranted.length
            ? [
                  {
                      id: { in: adminGranted },
                      OR: [
                          { spaceId: { notIn: reachable } },
                          { private: true, id: { notIn: member } }
                      ]
                  }
              ]
            : [])
    ];
    return ways.length ? { spaceId: { not: null }, OR: ways } : null;
}

/**
 * The space channels this actor runs, as a where clause, read in a fixed number
 * of queries however many there are. Null when they run none.
 */
export async function administeredChannels(
    actor: ChatActor
): Promise<Prisma.ChatChannelWhereInput | null> {
    const [orgs, spaceGrants, grantedRooms, rows] = await Promise.all([
        memberOrgIds(actor.id),
        grantedSubjects(actor.id, "chat.space"),
        grantedSubjects(actor.id, "chat.channel"),
        prisma.chatChannelMember.findMany({
            where: { userId: actor.id, channel: { spaceId: { not: null } } },
            select: { channelId: true, role: true }
        })
    ]);
    const adminGranted = [...spaceGrants]
        .filter(([, capability]) => capability === "admin")
        .map(([id]) => id);
    const [reachable, candidates] = await Promise.all([
        spacesReachedBy(actor, orgs, spaceGrants),
        prisma.chatSpace.findMany({
            where: {
                OR: [
                    { ownerId: actor.id },
                    { members: { some: { userId: actor.id, role: "admin" } } },
                    ...(adminGranted.length ? [{ id: { in: adminGranted } }] : [])
                ]
            },
            select: {
                id: true,
                ownerId: true,
                orgId: true,
                visibility: true,
                members: { where: { userId: actor.id }, select: { role: true }, take: 1 }
            }
        })
    ]);
    const adminSpaces = candidates
        .filter((space) => {
            const standing = standingIn(space, actor.id, {
                memberRole: space.members[0]?.role ?? null,
                inOrg: space.orgId !== null && orgs.includes(space.orgId),
                granted: spaceGrants.get(space.id) ?? ""
            });
            return standing === "owner" || standing === "admin";
        })
        .map((space) => space.id);
    return administeredChannelsWhere({
        reachable,
        adminSpaces,
        rooms: new Map(rows.map((row) => [row.channelId, row.role])),
        grantedRooms
    });
}
