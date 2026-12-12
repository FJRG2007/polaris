"use server";

/**
 * Everything the Chat screens call.
 *
 * Two gates on every one of them, in this order: `chat.use` says the app exists
 * for this account at all, and the service says whether this particular
 * conversation is theirs. Neither substitutes for the other - holding the
 * permission puts nobody in a room.
 *
 * Failures come back as `{ error }` rather than thrown, because every caller is
 * a form or a button that has somewhere to put the sentence. The one exception
 * is a refusal from the access layer, which is caught here and turned into the
 * same shape so a screen never has to know the difference.
 */

import { unlessThrottled } from "@/lib/people/lookup-refusal";
import { guardChat } from "@/lib/chat/chat-guard";
import { z } from "zod";
import { can } from "@polaris/auth";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import * as invites from "@/lib/chat/invites";
import * as reports from "@/lib/chat/reports";
import * as advancedPrivacy from "@/lib/chat/advanced-privacy";
import * as joinRequests from "@/lib/chat/join-requests";
import * as saved from "@/lib/chat/saved-media";
import * as chat from "@/lib/chat/chat-service";
import * as messages from "@/lib/chat/messages";
import * as sealedMessages from "@/lib/chat/e2ee/sealed-messages";
import * as polls from "@/lib/chat/polls";
import * as pollBallots from "@/lib/chat/poll-ballots";
import * as sealedReactions from "@/lib/chat/sealed-reactions";
import * as locations from "@/lib/chat/locations";
import * as pins from "@/lib/chat/pins";
import * as reminders from "@/lib/chat/reminders";
import * as webhooks from "@/lib/chat/webhooks";
import * as follows from "@/lib/chat/follows";
import * as polarMember from "@/lib/chat/polar-member";
import { sealedChatServed } from "@/lib/chat/e2ee/flag";
import { SEARCH_CANDIDATES } from "@/lib/chat/e2ee/sealed-search-index";
import { DISCLOSURE_PATTERN } from "@/lib/chat/e2ee/sealed-report";
import { REPORT_CONTEXT } from "@/lib/chat/report-context";
import { channelGroupCandidates, grantChannelGroups } from "@/lib/chat/channel-groups";
import { confirmAge } from "@/lib/chat/age-gate";
import { rereadSchema } from "@/lib/chat/reread-limit";
import { allChatRules } from "@/lib/chat/rules";
import { directThreadsAllowed } from "@/lib/chat/dm-threads";
import { requirePermission } from "@/lib/session";
import { withTransferProof } from "@/lib/transfer/second-factor";
import { pressComponent } from "@/lib/chat/component-actions";
import { dismissEphemeral } from "@/lib/chat/ephemeral";
import { publishChatChange } from "@/lib/chat/live";
import { MOST_CHOICES, MOST_COMPONENTS } from "@/lib/chat/message-components";
import { appCommandsFor, type AppCommandView } from "@/lib/chat/app-commands";
import { getLocale, getTranslations } from "@/lib/i18n/request";
import { rateLimit } from "@/lib/rate-limit-service";
import { storeAttachment } from "@/lib/chat/attachments";
import type { SavedMediaView } from "@/lib/chat/saved-media";
import type { LinkPreviewView } from "@/lib/chat/link-preview";
import { listChannelRoster } from "@/lib/chat/roster";
import type { ChatRosterMember } from "@/lib/chat/roster-groups";
import { allowedBy } from "@/lib/privacy-service";
import { FriendError, requestFriend } from "@/lib/friends-service";
import { groupAddable, groupStandings, mayJoinGroup } from "@/lib/chat/group-reach";
import * as groupInvites from "@/lib/chat/group-invites";
import * as messageRequests from "@/lib/chat/message-requests";
import type { GroupInviteView } from "@/lib/chat/group-invites";
import { MAX_NICKNAME, setNickname } from "@/lib/contact-names";
import { messageToasts, type MessageToast } from "@/lib/chat/toasts";
import { chatProfile, type ChatProfile } from "@/lib/chat/profiles";
import {
    cancelScheduled,
    listScheduled,
    scheduleMessage,
    sendScheduledNow,
    type ScheduledMessageView
} from "@/lib/chat/scheduled";
import {
    decodeSharedCursor,
    encodeSharedCursor,
    searchMessages,
    searchSealedHits,
    type ChatSearchHit,
    type SealedSearchAnswer
} from "@/lib/chat/search";
import { callConversationMembers } from "@/lib/chat/meetings";
import type { ChatInviteOffer, ChatInviteView } from "@/lib/chat/invites";
import { fetchRemoteMedia, searchTenor, tenorConfigured, type TenorResult } from "@/lib/chat/tenor";
import type {
    ChatAroundPage,
    ChatMessageView,
    ChatNewerPage,
    ChatPage,
    MessageDelivery
} from "@/lib/chat/messages";
import type { ChatChannelView, ChatElsewhere, ChatMemberView } from "@/lib/chat/chat-service";
import {
    ChatRuleError,
    reachableChannelIds,
    requirePostable,
    searchForConversation,
    selfMatching
} from "@/lib/chat/access";
import { sealedConversations } from "@/lib/chat/e2ee/sealed-conversation";
import { mayChangeChatPicture } from "@/lib/chat/picture-access";
import { MAX_AVATAR_BYTES, sniffImageMime, storeAvatar } from "@/lib/avatar-service";
import { chimingKind, type LiveClientKind } from "@/lib/notifications/live-clients";

const CHAT_PATH = "/chat";

/** The caller, or a refusal. Every action starts here. */
async function actor(): Promise<{ id: string; name: string }> {
    const user = await requirePermission("chat.use");
    return { id: user.id, name: user.name };
}

/** Run one write and turn a refusal into a sentence - see `guardChat`. */
const guard = guardChat;

/** An unlock proof as a tab hands it back: anything else reads as none. */
const proofSchema = z.string().max(200).nullish();

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export async function listChannelsAction(): Promise<{ channels: ChatChannelView[] }> {
    const me = await actor();
    return { channels: await chat.listChannels(me) };
}

/** The conversations this reader has in a chat that is not the one open. Empty
 *  for everybody but a member of an organization that keeps its own. */
export async function conversationsElsewhereAction(): Promise<{ chats: ChatElsewhere[] }> {
    const me = await actor();
    return { chats: await chat.conversationsElsewhere(me) };
}

/**
 * A page of one conversation - and, with the newest page, the conversation
 * itself as the rail describes it.
 *
 * The screen draws its header from the rail's list, and opening a conversation
 * straight from a link asks for this before the list has arrived. Answering both
 * here is what lets the header paint with the first page instead of a moment
 * after it. Read side by side, and by the same rules the rail applies, so a
 * conversation this could not describe is one the rail would not list either.
 */
export async function readChannelAction(
    channelId: string,
    before?: string,
    /** The unlock proof for a conversation behind the reader's chat lock. */
    proof?: string | null
): Promise<{ page?: ChatPage; channel?: ChatChannelView | null; error?: string }> {
    const me = await actor();
    const unlock = proofSchema.safeParse(proof);
    const [result, described] = await Promise.all([
        guard(() =>
            messages.readChannel(me, channelId, before, unlock.success ? unlock.data : null)
        ),
        // Only for the newest page: an older one is somebody scrolling a
        // conversation whose header is already drawn.
        before === undefined
            ? chat.listChannels(me, channelId).then(
                  (found) => found[0] ?? null,
                  // A header that could not be described is drawn from the
                  // rail's list when it lands, as it always was.
                  () => undefined
              )
            : Promise.resolve(undefined)
    ]);
    // The conversation still comes back with a refusal, so the screen can say
    // what the refusal is about - an age-restricted channel's gate needs its
    // name and its setting to draw.
    if (result.error)
        return described ? { error: result.error, channel: described } : { error: result.error };
    return described === undefined
        ? { page: result.value }
        : { page: result.value, channel: described };
}

export async function readSinceAction(
    channelId: string,
    afterId: string | null,
    proof?: string | null
): Promise<{
    page?: ChatNewerPage;
    sealed?: readonly sealedMessages.SealedWireJson[];
    error?: string;
}> {
    const me = await actor();
    const unlock = proofSchema.safeParse(proof);
    const result = await guard(() =>
        messages.readSince(me, channelId, afterId, unlock.success ? unlock.data : null)
    );
    const page = result.value;
    if (result.error || !page) return result.error ? { error: result.error } : {};
    // The sealed content rides with the page: the device opens a new message
    // without asking for it again (`read-sealed`), which was a second round
    // trip on every sealed message that arrived. A failure leaves it to ask.
    const ids = page.messages.filter((message) => message.sealed).map((message) => message.id);
    const sealed = ids.length
        ? await sealedMessages
              .readSealed(me.id, channelId, ids)
              .then((rows) => rows.map(sealedMessages.sealedWire))
              .catch(() => [])
        : [];
    return sealed.length ? { page, sealed } : { page };
}

const aroundSchema = z.object({
    channelId: z.string().trim().min(1).max(64),
    messageId: z.string().trim().min(1).max(64),
    proof: proofSchema
});

/** The window centered on one message, for a link to it - or why there is none. */
export async function readAroundAction(
    input: unknown
): Promise<{ page?: ChatAroundPage; error?: string }> {
    const me = await actor();
    const parsed = aroundSchema.safeParse(input);
    if (!parsed.success) return { page: { found: false, reason: "missing" } };
    const result = await guard(() =>
        messages.readAround(
            me,
            parsed.data.channelId,
            parsed.data.messageId,
            parsed.data.proof ?? null
        )
    );
    return result.error ? { error: result.error } : { page: result.value };
}

/** Messages already on screen, read again because the live channel said they
 *  changed in place. An id missing from the answer is a message that is gone. */
export async function rereadAction(
    input: unknown
): Promise<{ messages?: readonly ChatMessageView[]; error?: string }> {
    const me = await actor();
    const parsed = rereadSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notSaved") };
    const result = await guard(() =>
        messages.readChanged(
            me,
            parsed.data.channelId,
            parsed.data.messageIds,
            parsed.data.proof ?? null
        )
    );
    return result.error ? { error: result.error } : { messages: result.value };
}

export async function readThreadAction(
    messageId: string,
    /** The unlock proof for a conversation behind the reader's chat lock. */
    proof?: string | null
): Promise<{ messages?: readonly ChatMessageView[]; error?: string }> {
    const me = await actor();
    const unlock = proofSchema.safeParse(proof);
    const result = await guard(() =>
        messages.readThread(me, messageId, unlock.success ? unlock.data : null)
    );
    return result.error ? { error: result.error } : { messages: result.value };
}

/**
 * The people this picker may offer.
 *
 * The instance-wide account search, narrowed to those who actually have the
 * chat. Offering somebody who would then be refused is the worst version of
 * this: the refusal arrives after the group has been assembled and named, and
 * it does not say which of the six is the problem.
 *
 * Asked wider than it answers, so filtering a few out still fills the popup.
 */
export async function searchPeopleAction(
    query: string
): Promise<{ results?: { id: string; name: string }[]; withheld?: number; error?: string }> {
    const me = await actor();
    return unlessThrottled(async () => {
        const found = await searchForConversation(me, String(query ?? ""));
        // The count of who was left out travels with the results: "no results" for
        // somebody whose name has just been typed reads as a broken search rather
        // than as an account that cannot receive a message. A number and nothing
        // else - naming them would say more than the search was asked.
        return { results: found.people, withheld: found.withheld };
    });
}

/**
 * The new-conversation picker's search: the same people, and the searcher
 * themself first when what they typed names them - picking yourself opens the
 * conversation with yourself, which has no fixed place on the rail.
 */
export async function searchDirectPeopleAction(
    query: string
): Promise<{ results?: { id: string; name: string }[]; withheld?: number; error?: string }> {
    const me = await actor();
    return unlessThrottled(async () => {
        const term = String(query ?? "");
        const [found, self] = await Promise.all([
            searchForConversation(me, term),
            selfMatching(me, term)
        ]);
        if (!self) return { results: found.people, withheld: found.withheld };
        const name = (await getTranslations("chat"))("sidebar.selfName", { name: self.name });
        return { results: [{ id: self.id, name }, ...found.people], withheld: found.withheld };
    });
}

/** Somebody the group picker found, and why they cannot be added when they
 *  cannot. `requestable` is whether a friend request to them would be taken -
 *  asked of their own setting, so the button is never offered and then refused. */
export interface GroupCandidate {
    readonly id: string;
    readonly name: string;
    readonly unavailable?: string;
    readonly requestable?: boolean;
}

/**
 * The people a group picker may offer - the same search, with the group rule
 * applied to every result (`group-reach.ts`): friends and colleagues can be
 * picked, anybody else is shown grayed out with the reason, and the server
 * refuses them again however the request arrives.
 *
 * Who may be picked first, so the names that can be used are not pushed below
 * the fold by the ones that cannot.
 */
export async function searchGroupPeopleAction(
    query: string,
    meetingId?: string,
    // Adding to a group that already exists: anybody whose own setting refuses
    // the add is asked instead (ledger row 16), so they can be picked.
    invitesInstead?: boolean
): Promise<{ results?: GroupCandidate[]; withheld?: number; error?: string }> {
    const me = await actor();
    return unlessThrottled(async () => {
        const call = z.string().uuid().optional().safeParse(meetingId);
        const [found, inside] = await Promise.all([
            searchForConversation(me, String(query ?? "")),
            call.success && call.data
                ? callConversationMembers(me, call.data).catch(() => new Set<string>())
                : new Set<string>()
        ]);
        const ids = found.people.map((person) => person.id);
        const standings = await groupStandings(
            me.id,
            ids.filter((id) => !inside.has(id))
        );
        const strangers = ids.filter((id) => standings.get(id) === "stranger");
        // Each person's own "who can add me to groups" decides, the same check the
        // add itself runs - so the picker never offers somebody the server refuses.
        const [askable, addable] = await Promise.all([
            strangers.length > 0
                ? allowedBy({ id: me.id, isAdmin: false }, "friendRequests", strangers)
                : new Set<string>(),
            groupAddable(me.id, standings)
        ]);
        const t = await getTranslations("chat");
        const reason = {
            pending: t("groupPicker.pending"),
            stranger: t("groupPicker.stranger"),
            blocked: t("groupPicker.blocked")
        } as const;

        const results: GroupCandidate[] = found.people.map((person) => {
            const standing = standings.get(person.id) ?? "stranger";
            if (inside.has(person.id) || addable.has(person.id)) return person;
            if (invitesInstead === true && standing !== "blocked") return person;
            return {
                ...person,
                // A friend or colleague who shut their group adds reads as
                // somebody who cannot be added, never as which setting it was.
                unavailable: mayJoinGroup(standing)
                    ? t("groupPicker.closed")
                    : reason[standing as keyof typeof reason],
                requestable: standing === "stranger" && askable.has(person.id)
            };
        });
        results.sort((left, right) => Number(!!left.unavailable) - Number(!!right.unavailable));
        return { results, withheld: found.withheld };
    });
}

/**
 * Ask somebody the group picker grayed out to be friends.
 *
 * A way in, not a second implementation: every refusal - a block, their own
 * setting - belongs to the friends service and is said by it. Anything else is
 * logged and replaced, because those messages name internals.
 */
export async function askFriendAction(personId: string): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(personId);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("groupPicker.requestFailed") };
    try {
        await requestFriend(me.id, parsed.data);
        revalidatePath("/account/friends");
        return {};
    } catch (caught) {
        if (caught instanceof FriendError) {
            return { error: (await getTranslations("chat"))("groupPicker.cannotAsk") };
        }
        console.error("polaris: a friend request from the group picker failed:", caught);
        return { error: (await getTranslations("chat"))("groupPicker.requestFailed") };
    }
}

/**
 * Look for something somebody said.
 *
 * The filters narrow; what they narrow is the set of conversations this reader
 * can reach, which the service resolves for itself. A malformed filter comes
 * back as no results rather than an error: a search box that refuses to search
 * is worse than one that finds nothing.
 */
export async function searchMessagesAction(
    input: unknown,
    /** The unlock proof for the conversation the search is narrowed to. */
    proof?: string | null
): Promise<{ hits: readonly ChatSearchHit[] }> {
    const me = await actor();
    const parsed = core.chatSearchSchema.safeParse(input);
    if (!parsed.success) return { hits: [] };
    const unlock = proofSchema.safeParse(proof);
    return { hits: await searchMessages(me, parsed.data, unlock.success ? unlock.data : null) };
}

/** As many sealed messages as one search names: what a device's index found, past the filters the server still applies. */
const sealedSearchIds = z.array(z.string().uuid()).max(SEARCH_CANDIDATES);

/**
 * The sealed messages this device's own index found for a search's words,
 * through every rule a search answers to (docs/chat-e2ee-mls.md, Search).
 * Nothing while sealed chat is off.
 */
export async function searchSealedAction(
    input: unknown,
    ids: unknown,
    proof?: string | null
): Promise<SealedSearchAnswer> {
    const me = await actor();
    if (!(await sealedChatServed())) return { hits: [], gone: [] };
    const parsed = core.chatSearchSchema.safeParse(input);
    const named = sealedSearchIds.safeParse(ids);
    if (!parsed.success || !named.success || !parsed.data.term) return { hits: [], gone: [] };
    const unlock = proofSchema.safeParse(proof);
    return searchSealedHits(
        me,
        parsed.data,
        [...new Set(named.data)],
        unlock.success ? unlock.data : null
    );
}

/** One tile of the info page's gallery: a picture or a video someone sent here. */
export interface SharedMediaItem {
    readonly id: string;
    readonly messageId: string;
    readonly forwardable: boolean;
    readonly name: string;
    readonly video: boolean;
    readonly durationMs: number | null;
    readonly hasPoster: boolean;
    readonly thumbhash: string | null;
    readonly sentAt: string;
    /** A sealed file: what it is, and the bytes, come from its message in `sealed` once the page opens it. */
    readonly sealed?: true;
}

/** Messages per page of the gallery: a few screens of tiles three abreast. */
const SHARED_MEDIA_PAGE = 60;

const sharedMediaSchema = z.object({
    channelId: z.string().uuid(),
    before: z.string().max(80).nullable().default(null)
});

/**
 * The pictures and videos sent in one conversation, newest first, a page at a
 * time. A covered one is left out: a tile would uncover it without anybody
 * choosing to. `next` is where the following page starts, null at the end.
 */
export async function listSharedMediaAction(
    input: unknown,
    proof?: string | null
): Promise<{
    items: readonly SharedMediaItem[];
    sealed?: readonly ChatMessageView[];
    next: string | null;
}> {
    const me = await actor();
    const parsed = sharedMediaSchema.safeParse(input);
    if (!parsed.success) return { items: [], next: null };
    const before = decodeSharedCursor(parsed.data.before);
    // A cursor that is not one would start again from the newest page.
    if (parsed.data.before && !before) return { items: [], next: null };
    const unlock = proofSchema.safeParse(proof);
    const query = core.chatSearchSchema.parse({ channelId: parsed.data.channelId });
    const hits = await searchMessages(me, query, unlock.success ? unlock.data : null, {
        media: true,
        before,
        take: SHARED_MEDIA_PAGE
    });
    const items = hits.flatMap(({ message }) =>
        message.attachments
            .filter((file) => file.sealed || (file.inline && !file.spoiler))
            .filter((file) => file.sealed || /^(image|video)\//.test(file.contentType))
            .map((file) => ({
                id: file.id,
                messageId: message.id,
                forwardable: message.forwardable,
                name: file.name,
                video: file.contentType.startsWith("video/"),
                durationMs: file.durationMs,
                hasPoster: file.hasPoster,
                thumbhash: file.thumbhash,
                sentAt: message.createdAt,
                ...(file.sealed ? { sealed: true as const } : {})
            }))
    );
    const sealed = hits.flatMap(({ message }) =>
        message.attachments.some((file) => file.sealed) ? [message] : []
    );
    const last = hits.at(-1);
    return {
        items,
        ...(sealed.length ? { sealed } : {}),
        next:
            hits.length === SHARED_MEDIA_PAGE && last
                ? encodeSharedCursor({ createdAt: last.message.createdAt, id: last.message.id })
                : null
    };
}

export async function listMembersAction(
    channelId: string
): Promise<{ members?: ChatMemberView[]; error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.listChannelMembers(me, channelId));
    return result.error ? { error: result.error } : { members: result.value };
}

/** The members list beside a conversation, with who is around - see `roster`. */
export async function listRosterAction(
    channelId: unknown,
    after?: unknown
): Promise<{
    members?: ChatRosterMember[];
    next?: string | null;
    total?: number;
    totalCapped?: boolean;
    error?: string;
}> {
    const user = await requirePermission("chat.use");
    const parsed = z.string().uuid().safeParse(channelId);
    const cursor = z.string().uuid().nullish().safeParse(after);
    if (!parsed.success || !cursor.success)
        return { error: (await getTranslations("chat"))("errors.notInConversation") };
    const result = await guard(() =>
        listChannelRoster(
            { id: user.id, isAdmin: Boolean(user.isAdmin) },
            parsed.data,
            cursor.data ?? null
        )
    );
    return result.error ? { error: result.error } : { ...result.value };
}

// ---------------------------------------------------------------------------
// Talking
// ---------------------------------------------------------------------------

export async function sendAction(
    input: unknown
): Promise<{ id?: string; error?: string; sealedOnly?: true }> {
    const me = await actor();
    const parsed = core.chatSendSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ?? (await getTranslations("chat"))("errors.notSent")
        };

    // A page that seals never sends text through here: it is one that does not.
    // Said apart (`sealedOnly`) when the conversation was sealed after the page asked:
    // a page with sealed chat open seals the same message again instead of failing it.
    let sealedOnly = false;
    const result = await guard(() =>
        messages
            .refusalForPage(false, () =>
                messages.send(
                    me,
                    parsed.data,
                    [],
                    parsed.data.replyToId
                        ? { messageId: parsed.data.replyToId, forwarded: false }
                        : null
                )
            )
            .catch((caught: unknown) => {
                sealedOnly = messages.isSealedOnlyRefusal(caught);
                throw caught;
            })
    );
    if (result.error)
        return sealedOnly ? { error: result.error, sealedOnly: true } : { error: result.error };
    return { id: result.value };
}

/**
 * Answer a message from its notice, without opening the conversation: the
 * conversation is read up to the message the notice announced, and the answer is
 * sent - somebody who answered has seen what they were answering, and the
 * notice, the card and the unread count go with it, as they do on every
 * messenger.
 *
 * Read first, because sending moves the sender's own mark past everything
 * without stamping or announcing it, which would leave nothing to read after.
 * Without the announced message there is nothing to read up to, and the answer
 * is only sent.
 */
export async function replyFromNoticeAction(
    input: unknown
): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatSendSchema
        .pick({ channelId: true, body: true })
        .extend({ messageId: core.chatMarkReadSchema.shape.messageId.optional() })
        .safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ?? (await getTranslations("chat"))("errors.notSent")
        };

    const { channelId, body, messageId } = parsed.data;
    // Not a reason to hold the answer back: the next visit reads it.
    if (messageId) {
        await messages
            .markRead(me, { channelId, messageId })
            .catch((caught: unknown) =>
                console.error(
                    "polaris: a conversation answered from a notice was not read:",
                    caught
                )
            );
    }
    // A page that seals answers a notice sealed (`sendSealedMessage`), never here.
    const sent = await guard(() =>
        messages.refusalForPage(false, () => messages.send(me, { channelId, body }, [], null))
    );
    if (sent.error || !sent.value)
        return { error: sent.error ?? (await getTranslations("chat"))("errors.notSent") };
    return { id: sent.value };
}

/** Send a message on to another conversation. */
export async function forwardAction(
    input: unknown,
    /** The unlock proof for the conversation the original is in. */
    proof?: string | null
): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const unlock = proofSchema.safeParse(proof);
    const parsed = core.chatForwardSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notForwarded")
        };

    const result = await guard(() =>
        messages.forward(me, parsed.data, unlock.success ? unlock.data : null)
    );
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error ? { error: result.error } : { id: result.value };
}

const sealedForwardSchema = z.object({
    messageId: z.string().trim().min(1).max(64),
    channelId: z.string().trim().min(1).max(64)
});

/**
 * Whether the page may seal this message's content into a new message in
 * `channelId` (`messages.requireSealedForward`): asked right before a sealed
 * forward, since the server never sees what that new message carries.
 */
export async function sealedForwardCheckAction(
    input: unknown,
    proof?: string | null
): Promise<{ error?: string }> {
    const me = await actor();
    const unlock = proofSchema.safeParse(proof);
    const parsed = sealedForwardSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notForwarded") };
    return guard(() =>
        messages.requireSealedForward(me, parsed.data, unlock.success ? unlock.data : null)
    );
}

/** The most conversations one ask about sealing covers; the forward dialog asks for what it lists. */
const MAX_SEALED_TARGETS = 500;
const sealedTargetsSchema = z.array(z.string().trim().min(1).max(64)).max(MAX_SEALED_TARGETS);

/**
 * Which of these conversations take only sealed writes, among the ones this
 * account reaches: the forward dialog's question, so a destination a page
 * cannot seal into is shown disabled with its reason rather than offered and
 * then refused. Two queries for the lot (`sealedConversations`).
 */
export async function sealedTargetsAction(
    channelIds: unknown
): Promise<{ sealed?: string[]; error?: string }> {
    const me = await actor();
    const parsed = sealedTargetsSchema.safeParse(channelIds);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notForwarded") };
    const reachable = await reachableChannelIds(me);
    const asked = parsed.data.filter((id) => reachable.has(id));
    return { sealed: [...(await sealedConversations(asked))] };
}

export async function editAction(
    input: unknown,
    /** Whether the page has sealed chat open; a build from before this sends nothing. */
    pageSeals?: unknown
): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatEditSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notSaved")
        };
    return guard(() =>
        messages.refusalForPage(pageSeals === true, () => messages.edit(me, parsed.data))
    );
}

export async function deleteMessageAction(messageId: string): Promise<{ error?: string }> {
    const me = await actor();
    return guard(() => messages.remove(me, messageId));
}

/** What a message said before it was edited, for the panel behind "(edited)". */
/**
 * One message, fetched on its own so it can be answered somewhere else.
 *
 * What "reply privately" needs after it has opened the conversation: the message
 * being answered was said in a different room, on a different screen, which this
 * one has never loaded.
 */
export async function carriedMessageAction(
    messageId: string,
    /** The unlock proof for the conversation the message is in. */
    proof?: string | null
): Promise<{ carried?: messages.CarriedMessage; error?: string }> {
    const me = await actor();
    const unlock = proofSchema.safeParse(proof);
    const result = await guard(() =>
        messages.readMessage(me, messageId, unlock.success ? unlock.data : null)
    );
    return result.error ? { error: result.error } : { carried: result.value };
}

export async function editHistoryAction(
    messageId: string,
    /** The unlock proof for the conversation the message is in. */
    proof?: string | null,
    /** Where the previous page ended (`nextCursor`); none for the newest page.
     *  An older screen never sends one and gets that first page. */
    cursor?: string | null
): Promise<{ history?: messages.ChatEditHistory; error?: string }> {
    const me = await actor();
    const unlock = proofSchema.safeParse(proof);
    const after = cursor ? messages.editHistoryCursorSchema.safeParse(cursor) : null;
    const result = await guard(async () => {
        // A cursor that is not one is refused rather than read as "from the
        // top", which would hand a scrolling list the first page again.
        if (after && !after.success) throw new ChatRuleError({ key: "errors.historyPageInvalid" });
        return messages.editHistory(
            me,
            messageId,
            unlock.success ? unlock.data : null,
            after?.data ?? null
        );
    });
    return result.error ? { error: result.error } : { history: result.value };
}

/**
 * The instance's rules, all three scopes at once.
 *
 * Read by the composer so a limit is met while typing rather than after
 * uploading: a 40 MB video refused by the server was still a 40 MB upload, and
 * the person who sent it waited for it. Three small objects, fetched once when
 * the app opens.
 */
export async function chatRulesAction(): Promise<{
    rules: Record<core.ChatRuleScope, core.ChatRules>;
    directThreads: boolean;
}> {
    await actor();
    const [rules, directThreads] = await Promise.all([allChatRules(), directThreadsAllowed()]);
    return { rules, directThreads };
}

export async function reactAction(input: unknown): Promise<{ on?: boolean; error?: string }> {
    const me = await actor();
    const parsed = core.chatReactSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notAnEmoji")
        };

    const result = await guard(() => messages.react(me, parsed.data));
    return result.error ? { error: result.error } : { on: result.value };
}

/**
 * Ask a question with answers under it.
 *
 * The poll goes out as a message, which is why this is `messages.send` with the
 * answers handed to it rather than a path of its own: the room's rules, slow
 * mode, blocks, the read mark and the notification are the ones every message
 * gets, and a second way in would be a second set of all of them.
 */
export async function createPollAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatPollCreateSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.pollNotSent")
        };

    const { channelId, question, options, multiple, hideResults, anonymous, hours } = parsed.data;
    const result = await guard(() =>
        messages.send(
            me,
            { channelId, body: question, parentId: parsed.data.parentId ?? null },
            [],
            parsed.data.replyToId ? { messageId: parsed.data.replyToId, forwarded: false } : null,
            { options, multiple, hideResults, anonymous, closesAt: core.pollClosesAt(hours) }
        )
    );
    return result.error ? { error: result.error } : { id: result.value };
}

/** Pick answers, or take a vote back with an empty list. */
export async function votePollAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatPollVoteSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.voteNotCounted")
        };
    return guard(() => polls.vote(me, parsed.data));
}

/**
 * One poll, read again.
 *
 * What a card asks for when the live frame says something happened in this
 * conversation. The channel's own catch-up only fetches what was said after the
 * newest line it holds, so a vote on a poll further up would never reach anybody
 * else's screen without this.
 */
export async function pollAction(
    messageId: string
): Promise<{ poll?: polls.ChatPollView | null; error?: string }> {
    const me = await actor();
    const result = await guard(() => polls.readPoll(me, messageId));
    return result.error ? { error: result.error } : { poll: result.value ?? null };
}

/** Who picked each answer of a public poll. Refused for an anonymous one. */
export async function pollVotersAction(
    messageId: unknown
): Promise<{ answers?: readonly polls.ChatPollVotersView[]; error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(messageId);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.pollGone") };
    const result = await guard(() => polls.readPollVoters(me, parsed.data));
    return result.error ? { error: result.error } : { answers: result.value };
}

/**
 * Cast, replace or take back a sealed ballot on a poll in a sealed
 * conversation; the server stores it without being able to read it.
 */
export async function castBallotAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = pollBallots.castBallotSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.voteNotCounted") };
    return guard(() => pollBallots.castBallot(me, parsed.data));
}

/** One page of a sealed poll's ballots, which this browser opens and counts. */
export async function pollBallotsAction(
    input: unknown
): Promise<{ page?: pollBallots.BallotsPage; error?: string }> {
    const me = await actor();
    const parsed = pollBallots.readBallotsSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.pollGone") };
    const result = await guard(() => pollBallots.readBallots(me, parsed.data));
    return result.error ? { error: result.error } : { page: result.value };
}

/**
 * Replace, or take back, this person's sealed set of reactions on a message
 * of a sealed conversation; the server stores it without being able to read it.
 */
export async function putSealedReactionsAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = sealedReactions.putReactionsSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.sealedOnlyReload") };
    return guard(() => sealedReactions.putReactions(me, parsed.data));
}

/** One page of the sealed reaction sets on a page of messages, which this browser opens and counts. */
export async function sealedReactionsAction(
    input: unknown
): Promise<{ page?: sealedReactions.SealedReactionsPage; error?: string }> {
    const me = await actor();
    const parsed = sealedReactions.readReactionsSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.messageGone") };
    const result = await guard(() => sealedReactions.readReactions(me, parsed.data));
    return result.error ? { error: result.error } : { page: result.value };
}

/** Close a poll early. Whoever asked it, and whoever moderates the room. */
export async function endPollAction(messageId: string): Promise<{ error?: string }> {
    const me = await actor();
    return guard(() => polls.endPoll(me, messageId));
}

/**
 * What the link in one message is, looked up now if nobody has yet.
 *
 * The list asks for this the moment it draws a message whose link has never been
 * looked at, which is what makes a card appear under a link that was just sent.
 * A failure is null rather than a sentence: a card that says a page could not be
 * described is worse than no card.
 */
export async function linkPreviewAction(
    messageId: string,
    /** The unlock proof for the conversation the message is in. */
    proof?: string | null
): Promise<{ preview: LinkPreviewView | null }> {
    const me = await actor();
    const unlock = proofSchema.safeParse(proof);
    const result = await guard(() =>
        messages.linkPreviewFor(me, messageId, unlock.success ? unlock.data : null)
    );
    return { preview: result.value ?? null };
}

/**
 * The card for a link about to be sent sealed into a conversation; the page
 * seals it inside the message (`messages.sealedLinkCard`). Null when there is
 * none or none may be made.
 */
const sealedCardInput = z.object({
    channelId: z.string().uuid(),
    url: z.string().trim().min(1).max(2048)
});

export async function sealedLinkCardAction(
    channelId: string,
    url: string
): Promise<{ preview: LinkPreviewView | null }> {
    const me = await actor();
    const input = sealedCardInput.safeParse({ channelId, url });
    if (!input.success) return { preview: null };
    const result = await guard(() =>
        messages.sealedLinkCard(me, input.data.channelId, input.data.url)
    );
    return { preview: result.value ?? null };
}

/**
 * What just arrived in these conversations, for the note that appears in the
 * corner.
 *
 * Deliberately not written anywhere: a message is not a notification. The bell
 * is a list somebody comes back to and clears, and fifty messages an afternoon
 * would bury the four things in it that mattered.
 */
export async function messageToastsAction(
    channelIds: string[],
    lookup?: boolean
): Promise<{ toasts: MessageToast[]; sounder: LiveClientKind | null }> {
    const me = await actor();
    const asked = Array.isArray(channelIds) ? channelIds.map(String) : [];
    // A lookup is for a notice already drawn (answering it, marking it read),
    // and finds its message even in a conversation open somewhere right now.
    if (lookup === true)
        return { toasts: await messageToasts(me, asked, { includeViewed: true }), sounder: null };
    // Which kind of client makes the sound, as of now rather than as of the
    // stream's last frame: the person may have switched windows in between, and
    // the answer rides a request the client was making anyway.
    return { toasts: await messageToasts(me, asked), sounder: chimingKind(me.id) };
}

/** Whether the GIF and sticker tabs have anything behind them. */
export async function tenorReadyAction(): Promise<boolean> {
    await actor();
    return await tenorConfigured();
}

/** What the GIF or sticker tab shows. */
export async function searchTenorAction(
    query: string,
    kind: "gif" | "sticker"
): Promise<{ results: TenorResult[] }> {
    await actor();
    return {
        results: await searchTenor(String(query ?? ""), kind === "sticker" ? "sticker" : "gif")
    };
}

/**
 * Send one of them.
 *
 * The file is pulled down here and stored like any other attachment rather than
 * linked. A message whose GIF is an address at Tenor tells Tenor who read it and
 * when, every time somebody scrolls past - and it stops being a message at all
 * the day they take the file down. The cost is the disk it takes, which is the
 * same disk the same GIF would have taken if somebody had uploaded it.
 */
export async function sendMediaAction(
    channelId: string,
    address: string,
    parentId?: string | null,
    /** What this one answers, or the message it carries out of another room. A
     *  GIF is a message, so it replies and forwards as readily as any other -
     *  and the composer's bar sits directly above the picker it was chosen
     *  from, which is what makes leaving this out read as the answer being
     *  dropped. */
    answers?: unknown
): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const answering = quotedSchema.safeParse(answers);

    const access = await guard(() => requirePostable(me, channelId));
    if (access.error) return { error: access.error };

    const media = await fetchRemoteMedia(String(address ?? ""));
    if (!media) return { error: (await getTranslations("chat"))("errors.notFetched") };

    const stored = await storeAttachment(channelId, media);
    const sent = await guard(() =>
        // A body of one space: the schema refuses an empty one, and what this
        // message says is said by the picture under it.
        messages.send(
            me,
            { channelId, body: " ", parentId: parentId ?? null },
            [stored],
            answering.success ? (answering.data ?? null) : null
        )
    );
    // Refused after it was stored (a conversation that takes only sealed
    // writes, say): the copy goes too, since no message holds it.
    if (sent.error) await saved.discardStored(stored);
    return sent.error ? { error: sent.error } : { id: sent.value };
}

/**
 * What a picture is answering, as it arrives from a browser.
 *
 * Anything malformed is read as answering nothing rather than as an error: the
 * picture is what was asked for, and refusing to send it over an id that did not
 * parse would lose the thing somebody actually pressed. The service decides
 * whether the quote is allowed at all - a message from a room the sender cannot
 * read is dropped there, not here.
 */
const quotedSchema = z.object({ messageId: z.string().uuid(), forwarded: z.boolean() }).nullish();

/** Keep a message, or stop keeping it. Returns whether it is kept now, so an
 *  optimistic star settles without asking again. */
export async function starAction(messageId: string): Promise<{ on?: boolean; error?: string }> {
    const me = await actor();
    const result = await guard(() => messages.star(me, messageId));
    return result.error ? { error: result.error } : { on: result.value };
}

/** Pin a message for everybody in its conversation, for as long as was asked.
 *  The shape is checked here; who may pin is the service's question. */
export async function pinAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = pins.pinInputSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.pinNotAllowed") };
    return guard(() => pins.pin(me, parsed.data));
}

/** Take a pin off a message. */
export async function unpinAction(messageId: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(messageId);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.messageGone") };
    return guard(() => pins.unpin(me, parsed.data));
}

/** Every pin in a conversation, newest first, for the bar and the list. */
export async function pinsAction(
    channelId: unknown,
    /** The unlock proof for a conversation behind the reader's chat lock. */
    proof?: string | null
): Promise<{ pins?: readonly pins.ChatPinView[]; error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(channelId);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.notInConversation") };
    const unlock = proofSchema.safeParse(proof);
    const result = await guard(() =>
        pins.pinsIn(me, parsed.data, unlock.success ? unlock.data : null)
    );
    return result.error ? { error: result.error } : { pins: result.value };
}

/** Everything this reader kept, for the Starred screen - all of it, or one
 *  conversation's. */
export async function starredAction(
    channelId?: unknown,
    /** The unlock proof for that conversation, when it is behind the chat lock. */
    proof?: string | null
): Promise<{ messages?: readonly ChatMessageView[]; error?: string }> {
    const me = await actor();
    const only = z.string().uuid().safeParse(channelId);
    const unlock = proofSchema.safeParse(proof);
    const result = await guard(() =>
        messages.starred(
            me,
            100,
            only.success ? only.data : null,
            unlock.success ? unlock.data : null
        )
    );
    return result.error ? { error: result.error } : { messages: result.value };
}

/** Take every star off, or every one in one conversation. */
export async function unstarAllAction(channelId?: unknown): Promise<{ count: number }> {
    const me = await actor();
    const only = z.string().uuid().safeParse(channelId);
    return { count: await messages.unstarAll(me, only.success ? only.data : null) };
}

export async function markReadAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatMarkReadSchema.safeParse(input);
    // Silently ignored rather than reported: catching up is a side effect of
    // scrolling, and there is nowhere on the screen a failure would belong.
    if (!parsed.success) return {};
    return guard(() => messages.markRead(me, parsed.data));
}

/**
 * Catch up on whole conversations from the list: one row, or every channel under
 * a heading. Reported, unlike the scroll above, because it is a menu item.
 */
export async function markChannelsReadAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatMarkChannelsReadSchema.safeParse(input);
    if (!parsed.success) {
        const t = await getTranslations("chat");
        return { error: t("errors.channelMenu.markReadFailed") };
    }
    return guard(() => messages.markChannelsRead(me, parsed.data));
}

/**
 * Put one back to unread.
 *
 * Reported rather than swallowed, unlike the read above it: catching up is a
 * side effect of scrolling and has nowhere to put a failure, while this is a
 * menu item somebody pressed and expects something to happen.
 */
export async function markUnreadAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatMarkUnreadSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.notMarkedUnread") };
    return guard(() => messages.markUnread(me, parsed.data));
}

/**
 * The ticks under messages already on screen, asked for again.
 *
 * What a screen does when it is told the other person caught up: reloading the
 * conversation for two ticks would replace every message on it and move the
 * reader. An unreadable answer is an empty one - the marks are decoration on a
 * conversation that is already drawn.
 */
export async function receiptsAction(
    input: unknown
): Promise<{ receipts: Record<string, core.MessageReceipt> }> {
    const me = await actor();
    const parsed = core.chatReceiptsSchema.safeParse(input);
    if (!parsed.success) return { receipts: {} };
    const result = await guard(() =>
        messages.receiptsFor(me, parsed.data.channelId, parsed.data.messageIds)
    );
    return { receipts: result.error ? {} : (result.value ?? {}) };
}

/**
 * When one of the reader's own messages arrived and was read.
 *
 * Only ever answered where the ticks are already shown - a one-to-one, or a
 * group, where it also says who has read it. The panel is the same fact, spelled
 * out.
 */
export async function messageDeliveryAction(
    messageId: string
): Promise<{ delivery?: MessageDelivery; error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(messageId);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.noSuchMessage") };
    const result = await guard(() => messages.deliveryOf(me, parsed.data));
    if (result.error) return { error: result.error };
    return result.value ? { delivery: result.value } : {};
}

/** A report, and for a sealed message the reader's disclosure of it (lib/chat/e2ee/sealed-report). */
const sealedReportSchema = core.chatReportSchema.extend({
    disclosure: z.string().regex(DISCLOSURE_PATTERN).optional()
});

/**
 * Report a message.
 *
 * No permission of its own: being able to see something is being able to say
 * something is wrong with it, and a report that had to be unlocked is a report
 * nobody makes. The service proves the conversation, which is the same check
 * that let them read it.
 */
export async function reportMessageAction(
    input: unknown
): Promise<{ already?: boolean; error?: string }> {
    const me = await actor();
    const parsed = sealedReportSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.sayWhatIsWrong") };
    const result = await guard(() => reports.reportMessage(me, parsed.data));
    return result.error ? { error: result.error } : { already: result.value?.already };
}

/**
 * What the owner of a group has decided about it.
 *
 * The service refuses anybody else; this only shapes the input. A boolean from a
 * browser is still a value from outside.
 */
const groupOptionsSchema = z
    .object({
        membersMayEdit: z.boolean().optional(),
        membersMayInvite: z.boolean().optional(),
        membersMayMention: z.boolean().optional(),
        membersMaySend: z.boolean().optional(),
        membersMayKeep: z.boolean().optional(),
        newcomersReadHistory: z.boolean().optional()
    })
    .strict();

/** Whether people who join later read earlier history, for a space or a channel. */
const newcomerHistorySchema = z.discriminatedUnion("scope", [
    z
        .object({ scope: z.literal("space"), spaceId: z.string().uuid(), value: z.boolean() })
        .strict(),
    z
        .object({
            scope: z.literal("channel"),
            channelId: z.string().uuid(),
            value: z.enum(["inherit", "on", "off"])
        })
        .strict()
]);

export async function setNewcomerHistoryAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = newcomerHistorySchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notSaved") };
    const result = await guard(() => chat.setNewcomerHistory(me, parsed.data));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error ? { error: result.error } : {};
}

const spaceRoomMentionsSchema = z
    .object({ spaceId: z.string().uuid(), value: z.boolean() })
    .strict();

/** Whether members who do not run a space may use @everyone and @here in it. */
export async function setSpaceRoomMentionsAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = spaceRoomMentionsSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notSaved") };
    const result = await guard(() =>
        chat.setSpaceRoomMentions(me, parsed.data.spaceId, parsed.data.value)
    );
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error ? { error: result.error } : {};
}

export async function setGroupOptionsAction(
    channelId: string,
    options: unknown
): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = groupOptionsSchema.safeParse(options);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.notAGroupSetting") };
    const result = await guard(() => chat.setGroupOptions(me, channelId, parsed.data));
    return result.error ? { error: result.error } : {};
}

/**
 * A whole-conversation report with the keys of the sealed messages it carries,
 * by message id: as many as `REPORT_CONTEXT`, each a `messageDisclosure`.
 */
const sealedConversationReportSchema = core.chatConversationReportSchema.extend({
    disclosures: z
        .record(z.string().uuid(), z.string().regex(DISCLOSURE_PATTERN))
        .refine((value) => Object.keys(value).length <= REPORT_CONTEXT)
        .optional()
});

/** The sealed messages a report of this conversation would carry, so the browser can hand over their keys. */
export async function conversationReportSealedAction(
    channelId: unknown
): Promise<{ ids?: string[]; error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(channelId);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notAllowedHere") };
    const result = await guard(() => reports.conversationReportSealed(me, parsed.data));
    return result.error ? { error: result.error } : { ids: result.value ?? [] };
}

/** Report a whole conversation. The service decides what travels with it. */
export async function reportConversationAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = sealedConversationReportSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notAllowedHere") };
    const result = await guard(() => reports.reportConversation(me, parsed.data));
    return result.error ? { error: result.error } : {};
}

/** Advanced chat privacy, on or off. The service decides who may. */
const advancedPrivacySchema = z.object({ channelId: z.string().uuid(), on: z.boolean() }).strict();

export async function setAdvancedPrivacyAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = advancedPrivacySchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notAllowedHere") };
    const result = await guard(() =>
        advancedPrivacy.setAdvancedPrivacy(me, parsed.data.channelId, parsed.data.on)
    );
    return result.error ? { error: result.error } : {};
}

/** Transfer a group to somebody already in it, with a fresh second factor
 *  (`lib/transfer/second-factor`) like every other transfer. */
export async function transferGroupAction(
    channelId: string,
    toUserId: string
): Promise<{ error?: string; stepUp?: true; code?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(toUserId);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.pickInGroup") };
    const proven = await withTransferProof(
        await requirePermission("chat.use"),
        () => guard(() => chat.transferGroup(me, channelId, parsed.data)),
        (result) => Boolean(result.error)
    );
    if ("refused" in proven) return proven.refused;
    return proven.done.error ? { error: proven.done.error } : {};
}

/**
 * What you call somebody.
 *
 * Yours alone: nothing is announced, nobody is told, and the person named goes
 * on being called what they call themselves everywhere except your screen. An
 * empty value takes the nickname back off.
 */
export async function setNicknameAction(
    subjectId: string,
    nickname: unknown
): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = z
        .object({ subjectId: z.string().uuid(), nickname: z.string().max(MAX_NICKNAME) })
        .safeParse({ subjectId, nickname: typeof nickname === "string" ? nickname : "" });
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.badName") };

    await setNickname(me.id, parsed.data.subjectId, parsed.data.nickname);
    revalidatePath(CHAT_PATH);
    return {};
}

/**
 * Somebody's profile, for the panel beside a conversation.
 *
 * Asked inside the conversation they are being looked at in, and that is what
 * keeps it from being a directory: an action that resolved any id into a name
 * would hand over everybody on the instance, and this one only answers about
 * somebody the reader is already in a room with.
 *
 * Deliberately no address and no number. Both are settings on that person's own
 * privacy screen, both default to nobody, and being in a conversation with
 * somebody is not consent to hand either over.
 */
export async function profileAction(
    channelId: string,
    userId: string,
    recent = false,
    /** A meeting with no conversation of its own, asked through in place of
     *  one: `channelId` is then empty. */
    meetingId?: string
): Promise<{ profile?: ChatProfile }> {
    const me = await actor();
    const parsed = z
        .object({
            channelId: z.string().uuid().or(z.literal("")),
            meetingId: z.string().uuid().optional(),
            userId: z.string().uuid(),
            recent: z.boolean()
        })
        // Exactly one place: a conversation, or a meeting without one.
        .refine((input) => (input.channelId === "") === (input.meetingId !== undefined))
        .safeParse({ channelId, meetingId, userId, recent });
    if (!parsed.success) return {};

    const place = parsed.data.meetingId
        ? { meetingId: parsed.data.meetingId }
        : parsed.data.channelId;
    const profile = await chatProfile(me, place, parsed.data.userId, {
        recent: parsed.data.recent
    });
    return profile ? { profile } : {};
}

// ---------------------------------------------------------------------------
// Sending it later
// ---------------------------------------------------------------------------

/**
 * Write one down for an hour that has not happened yet.
 *
 * Text only. A scheduled message that carries files goes through the route
 * beside the one a live message with files uses, because the bytes have to be
 * written before there is anything to attach them to - see
 * `/api/chat/channels/[id]/scheduled`.
 */
export async function scheduleMessageAction(
    input: unknown
): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatScheduleSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notScheduled")
        };
    }
    const result = await guard(() => scheduleMessage(me, parsed.data));
    return result.error ? { error: result.error } : { id: result.value };
}

/** What this reader has waiting here. Theirs only - see `listScheduled`. */
export async function listScheduledAction(
    channelId: string
): Promise<{ scheduled?: ScheduledMessageView[]; error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(channelId);
    if (!parsed.success) return { scheduled: [] };
    const result = await guard(() => listScheduled(me, parsed.data));
    return result.error ? { error: result.error } : { scheduled: result.value };
}

export async function cancelScheduledAction(id: string): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(id);
    if (!parsed.success) return {};
    const result = await guard(() => cancelScheduled(me, parsed.data));
    return result.error ? { error: result.error } : {};
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

/** Bring a message back to this reader at a time they chose. Returns the moment
 *  it is set for. */
export async function setReminderAction(
    input: unknown
): Promise<{ dueAt?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatReminderSchema.safeParse(input);
    if (!parsed.success) {
        return { error: (await getTranslations("chat"))("errors.schedule.noDate") };
    }
    const result = await guard(() => reminders.setReminder(me, parsed.data));
    return result.error ? { error: result.error } : { dueAt: result.value };
}

/** What this reader has waiting. Theirs only. */
export async function remindersAction(): Promise<{
    reminders?: reminders.ChatReminderView[];
    error?: string;
}> {
    const me = await actor();
    const result = await guard(() => reminders.listReminders(me));
    return result.error ? { error: result.error } : { reminders: result.value };
}

export async function cancelReminderAction(id: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(id);
    if (!parsed.success) return {};
    return guard(() => reminders.cancelReminder(me, parsed.data));
}

export async function sendScheduledNowAction(id: string): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(id);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.nothingWaiting") };
    const result = await guard(() => sendScheduledNow(me, parsed.data));
    return result.error ? { error: result.error } : {};
}

export async function typingAction(channelId: string, activity?: unknown): Promise<void> {
    const me = await actor();
    // Checked rather than taken: it is a string from a browser that decides what
    // a room full of people is told somebody is doing.
    const doing = core.chatActivitySchema.parse(activity ?? undefined);
    await guard(() => messages.announceTyping(me, channelId, doing));
}

// ---------------------------------------------------------------------------
// Arranging
// ---------------------------------------------------------------------------

export async function createSpaceAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    // Holding the chat is not being allowed to start servers in it. Answered
    // with a sentence rather than a redirect: this is a dialog with somewhere to
    // put it, and the screen already hides the button.
    if (!(await can(me.id, "chat.spaces"))) {
        return { error: (await getTranslations("chat"))("errors.noServers") };
    }
    const parsed = core.chatSpaceCreateSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.spaceNotMade")
        };

    const result = await guard(() => chat.createSpace(me, parsed.data));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error ? { error: result.error } : { id: result.value };
}

export async function updateSpaceAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatSpaceUpdateSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notSaved")
        };

    const result = await guard(() => chat.updateSpace(me, parsed.data));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

export async function deleteSpaceAction(spaceId: string): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.deleteSpace(me, spaceId));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

export async function createChannelAction(
    input: unknown
): Promise<{ id?: string; error?: string; membersError?: string }> {
    const me = await actor();
    const parsed = core.chatChannelCreateSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.channelNotMade")
        };

    const result = await guard(() => chat.createChannel(me, parsed.data));
    if (result.error || !result.value) return { error: result.error };
    const id = result.value;
    // The channel stands either way: a refusal here is said on the screen,
    // never a reason to undo what was made.
    const memberIds = parsed.data.private ? parsed.data.memberIds : [];
    const added = memberIds.length
        ? await guard(() => chat.addChannelMembers(me, id, memberIds))
        : null;
    const groups = parsed.data.private ? parsed.data.groups : [];
    const opened = groups.length ? await guard(() => grantChannelGroups(me, id, groups)) : null;
    revalidatePath(CHAT_PATH);
    const membersError = added?.error || opened?.error;
    return membersError ? { id, membersError } : { id };
}

/** A team or role the Create dialog offers for a private channel. */
export interface ChannelGroupCandidate {
    readonly type: "team" | "role";
    readonly id: string;
    readonly name: string;
    readonly orgName: string;
}

/** The teams and roles a private channel in this space can be opened to. */
export async function channelGroupCandidatesAction(
    spaceId: string
): Promise<{ groups?: ChannelGroupCandidate[]; error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(spaceId);
    if (!parsed.success) return { groups: [] };
    const result = await guard(() => channelGroupCandidates(me, parsed.data));
    if (result.error) return { error: result.error };
    return {
        groups: (result.value ?? []).map((group) => ({
            type: group.type as ChannelGroupCandidate["type"],
            id: group.id,
            name: group.name,
            orgName: group.orgName
        }))
    };
}

/** A copy of a channel under a new name - see `duplicateChannel` for what comes along. */
export async function duplicateChannelAction(
    input: unknown
): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatChannelDuplicateSchema.safeParse(input);
    if (!parsed.success) {
        const t = await getTranslations("chat");
        return {
            error: parsed.error.issues[0]?.message ?? t("errors.channelMenu.duplicateFailed")
        };
    }

    const result = await guard(() => chat.duplicateChannel(me, parsed.data));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error ? { error: result.error } : { id: result.value };
}

export async function updateChannelAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatChannelUpdateSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notSaved")
        };

    const result = await guard(() => chat.updateChannel(me, parsed.data));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

export async function createCategoryAction(
    input: unknown
): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatCategoryCreateSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.categoryNotMade")
        };

    const result = await guard(() => chat.createCategory(me, parsed.data));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error ? { error: result.error } : { id: result.value };
}

export async function renameCategoryAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatCategoryUpdateSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notSaved")
        };

    const result = await guard(() => chat.renameCategory(me, parsed.data));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

export async function deleteCategoryAction(categoryId: string): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.deleteCategory(me, categoryId));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

export async function deleteChannelAction(channelId: string): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.deleteChannel(me, channelId));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** The conversation with yourself, made the first time it is asked for. */
export async function openSelfAction(): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.openDirect(me, [me.id]));
    if (result.error) return { error: result.error };
    revalidatePath(CHAT_PATH);
    return { id: result.value };
}

export async function openDirectAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatDirectOpenSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.pickFirst")
        };

    const result = await guard(() =>
        chat.openDirect(me, parsed.data.userIds, parsed.data.name ?? "")
    );
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error ? { error: result.error } : { id: result.value };
}

/**
 * Add people to a one-to-one conversation: a new group of the two of you and
 * them, or the one that already holds exactly those people. The conversation it
 * was asked from is left as it was. Answers the group to open.
 */
export async function groupFromDirectAction(
    input: unknown
): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatGroupFromDirectSchema.safeParse(input);
    if (!parsed.success) {
        const t = await getTranslations("chat");
        const tooMany = parsed.error.issues.some(
            (issue) => issue.code === "too_big" && issue.path[0] === "userIds"
        );
        return {
            error: tooMany
                ? t("errors.groupFull", { count: core.MAX_GROUP_MEMBERS })
                : t("errors.pickSomebodyToMessage")
        };
    }

    const result = await guard(() =>
        chat.groupFromDirect(me, parsed.data.channelId, parsed.data.userIds)
    );
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error ? { error: result.error } : { id: result.value };
}

export async function addSpaceMembersAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatMembersSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.pickFirst")
        };

    const result = await guard(() => chat.addSpaceMembers(me, parsed.data.id, parsed.data.userIds));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** Keep somebody out of a space: taken out, and written down so the next
 *  invitation does not let them back in. */
export async function banFromSpaceAction(
    spaceId: string,
    userId: string,
    reason = ""
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.banFromSpace(me, spaceId, userId, reason));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** Let somebody back in. It does not put them in the space - being allowed in
 *  and being in are different things, and only they decide the second. */
export async function liftSpaceBanAction(
    spaceId: string,
    userId: string
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.liftSpaceBan(me, spaceId, userId));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** Who is kept out of a space, for the screen that lifts them. */
export async function spaceBansAction(
    spaceId: string
): Promise<{ bans?: readonly chat.ChatBanView[]; error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.listSpaceBans(me, spaceId));
    return result.error ? { error: result.error } : { bans: result.value };
}

/** Stop somebody talking for a while. Zero minutes lifts it. */
export async function timeOutMemberAction(
    where: { spaceId?: string; channelId?: string },
    userId: string,
    minutes: number
): Promise<{ error?: string }> {
    const me = await actor();
    const wanted = z
        .number()
        .int()
        .min(0)
        .max(60 * 24 * 28)
        .safeParse(minutes);
    if (!wanted.success) return { error: (await getTranslations("chat"))("errors.notADuration") };
    const result = await guard(() => chat.timeOutMember(me, where, userId, wanted.data));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

export async function removeSpaceMemberAction(
    spaceId: string,
    userId: string
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.removeSpaceMember(me, spaceId, userId));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/**
 * Walk out of a space.
 *
 * @param quietly - Skip the line in the space saying so. Only ever the leaver's
 *   own choice, which is why this is a separate action from removing somebody:
 *   the flag cannot be reached for anybody but yourself.
 */
export async function leaveSpaceAction(
    spaceId: string,
    quietly = false
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.removeSpaceMember(me, spaceId, me.id, quietly === true));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

export async function addChannelMembersAction(
    input: unknown
): Promise<{ error?: string; invited?: number }> {
    const me = await actor();
    const parsed = core.chatMembersSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.pickFirst")
        };

    const result = await guard(() =>
        chat.addChannelMembers(me, parsed.data.id, parsed.data.userIds)
    );
    if (result.error) return { error: result.error };
    revalidatePath(CHAT_PATH);
    // How many were asked rather than added, so the screen can say so.
    return { invited: result.value?.invited.length ?? 0 };
}

/** The group invitations waiting on the caller (/chat/invites). */
export async function listGroupInvitesAction(): Promise<{ invites: GroupInviteView[] }> {
    const me = await actor();
    return { invites: await groupInvites.pendingGroupInvites(me) };
}

/** Accept a group invitation; answers with the conversation to open. */
export async function acceptGroupInviteAction(
    inviteId: unknown
): Promise<{ error?: string; channelId?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(inviteId);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.groupInviteGone") };
    const result = await guard(() => groupInvites.acceptGroupInvite(me, parsed.data));
    if (result.error) return { error: result.error };
    revalidatePath(CHAT_PATH);
    return { channelId: result.value };
}

/** Decline a group invitation. */
export async function declineGroupInviteAction(inviteId: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(inviteId);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.groupInviteGone") };
    const result = await guard(() => groupInvites.declineGroupInvite(me, parsed.data));
    return result.error ? { error: result.error } : {};
}

/** The message requests waiting on the caller (/chat/requests). */
export async function listMessageRequestsAction(): Promise<{
    requests: messageRequests.MessageRequestView[];
}> {
    const me = await actor();
    return { requests: await messageRequests.pendingMessageRequests(me) };
}

/**
 * How many message requests wait, for the link on the rail - read whenever the
 * rail is up. Also where a group invitation from before invitations arrived as
 * a direct message gets its card, once: before counting, since a card from
 * somebody outside "who can message me" is itself a new request.
 */
export async function messageRequestCountAction(): Promise<{ count: number }> {
    const me = await actor();
    await groupInvites.postWaitingInviteCards(me).catch((caught: unknown) => {
        console.error("[chat] could not post waiting group invitation cards", caught);
    });
    return { count: await messageRequests.messageRequestCount(me) };
}

const messageRequestAnswerSchema = z.object({
    channelId: z.string().uuid(),
    answer: z.enum(["accept", "delete", "block"])
});

/** Accept, delete or block a message request; accepting answers with the
 *  conversation to open. */
export async function answerMessageRequestAction(
    input: unknown
): Promise<{ error?: string; channelId?: string }> {
    const me = await actor();
    const parsed = messageRequestAnswerSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.messageRequestGone") };
    const { channelId, answer } = parsed.data;
    const result = await guard(() =>
        answer === "accept"
            ? messageRequests.acceptMessageRequest(me, channelId)
            : messageRequests
                  .declineMessageRequest(me, channelId, answer === "block")
                  .then(() => undefined)
    );
    if (result.error) return { error: result.error };
    revalidatePath(CHAT_PATH);
    return result.value ? { channelId: result.value } : {};
}

/** Name a group, or take the name off again. Anybody in it may. */
export async function renameGroupAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatGroupNameSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notSaved")
        };

    const result = await guard(() => chat.renameGroup(me, parsed.data.channelId, parsed.data.name));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** A GIF from the picker as a group's picture. */
const groupGifSchema = z.object({
    channelId: z.string().trim().min(1).max(64),
    address: z.string().trim().url().max(2048)
});

/**
 * Put a GIF from the picker on a group.
 *
 * The file is pulled down and stored like an uploaded picture rather than
 * linked, for the reason `sendMediaAction` gives, and through the same
 * permission the upload route checks.
 */
export async function setGroupGifAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const t = await getTranslations("chat");
    const parsed = groupGifSchema.safeParse(input);
    if (!parsed.success) return { error: t("errors.notSaved") };

    const { channelId, address } = parsed.data;
    if (!(await mayChangeChatPicture(me.id, "channel", channelId))) {
        return { error: t("editGroup.notYours") };
    }

    const media = await fetchRemoteMedia(address);
    if (!media) return { error: t("errors.notFetched") };
    if (media.bytes.length > MAX_AVATAR_BYTES) return { error: t("editGroup.tooBig") };
    const mime = sniffImageMime(media.bytes);
    if (!mime) return { error: t("editGroup.notAnImage") };

    try {
        await storeAvatar({ kind: "channel", id: channelId }, media.bytes, mime);
    } catch (error) {
        console.error("chat: could not store the group GIF:", error);
        return { error: t("errors.notSaved") };
    }
    revalidatePath(CHAT_PATH);
    return {};
}

/**
 * Walk out of a group. Nobody needs to be told which member they are.
 *
 * @param quietly - Leave without the group being told, which is the leaver's to
 *   decide and nobody else's.
 */
export async function leaveChannelAction(
    channelId: string,
    quietly = false
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() =>
        chat.removeChannelMember(me, channelId, me.id, quietly === true)
    );
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

export async function removeChannelMemberAction(
    channelId: string,
    userId: string
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.removeChannelMember(me, channelId, userId));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** @param minutes - How long, `MUTE_FOREVER` for no end, or null to unmute. */
export async function setMutedAction(
    channelId: string,
    minutes: number | null
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.setMuted(me, channelId, minutes));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** @param on - Whether the mute holds back a mention of the reader too. */
export async function setMuteMentionsAction(
    channelId: string,
    on: boolean
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.setMuteMentions(me, channelId, on));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/**
 * What one conversation is allowed to interrupt with: every message, only the
 * ones that name you or the room, or nothing. Separate from the mute above it,
 * which is a silence with an end and takes the unread badge with it.
 *
 * @param level - One of the three, or `inherit` to follow the space.
 */
export async function setChannelNotifyAction(
    channelId: string,
    level: string
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.setChannelNotify(me, channelId, level));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** This reader's live translation of one conversation - see
 *  `chat.setChannelTranslation`. */
export async function setChannelTranslationAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.setChannelTranslation(me, input));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** The same answer for a whole space, which every channel in it follows unless
 *  it was given one of its own. */
export async function setSpaceNotifyAction(
    spaceId: string,
    level: string
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.setSpaceNotify(me, spaceId, level));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/** Keep a conversation at the top of your own list, or stop. Yours alone: the
 *  other people in it are told nothing and their rail does not move. */
export async function setPinnedAction(
    channelId: string,
    pinned: boolean
): Promise<{ error?: string }> {
    const me = await actor();
    const result = await guard(() => chat.setPinned(me, channelId, pinned));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result;
}

/**
 * Put the channels under one heading in the order they were dragged into.
 *
 * The whole list rather than one move, so the stored order is the order that was
 * on screen. Nothing is revalidated: the rail is client state and asks again
 * when it is told the channels moved.
 */
export async function reorderChannelsAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatChannelReorderSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.channelsNotReordered") };
    return guard(() => chat.reorderChannels(me, parsed.data));
}

export async function reorderCategoriesAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatCategoryReorderSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.categoriesNotReordered") };
    return guard(() => chat.reorderCategories(me, parsed.data));
}

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------

export async function createInviteAction(
    input: unknown
): Promise<{ invite?: ChatInviteView; error?: string }> {
    const me = await actor();
    const parsed = core.chatInviteCreateSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.inviteNotMade")
        };
    }
    const result = await guard(() => invites.createInvite(me, parsed.data));
    return result.error ? { error: result.error } : { invite: result.value };
}

export async function listInvitesAction(
    spaceId: string,
    channelId?: string
): Promise<{ invites?: readonly ChatInviteView[]; error?: string }> {
    const me = await actor();
    const channel = channelId === undefined ? undefined : z.string().uuid().safeParse(channelId);
    if (channel && !channel.success) return { invites: [] };
    const result = await guard(() =>
        invites.listInvites(me, String(spaceId), channel?.success ? channel.data : undefined)
    );
    return result.error ? { error: result.error } : { invites: result.value };
}

export async function revokeInviteAction(inviteId: string): Promise<{ error?: string }> {
    const me = await actor();
    return guard(() => invites.revokeInvite(me, String(inviteId)));
}

/** Withdraw the invitation an invite card shows, from the card its sender sees. */
export async function revokeInviteCardAction(code: string): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.inviteCodeSchema.safeParse(code);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.invitationGone") };
    return guard(() => invites.revokeInviteByCode(me, parsed.data));
}

/** What a link says it leads to, for the screen that asks somebody to accept. */
export async function readInviteAction(
    code: string
): Promise<{ offer?: ChatInviteOffer | null; error?: string }> {
    const me = await actor();
    const parsed = core.inviteCodeSchema.safeParse(code);
    if (!parsed.success) return { offer: null };
    const result = await guard(() => invites.readInvite(me, parsed.data));
    return result.error ? { error: result.error } : { offer: result.value };
}

export async function acceptInviteAction(
    code: string
): Promise<{ spaceId?: string; channelId?: string | null; pending?: boolean; error?: string }> {
    const me = await actor();
    const parsed = core.inviteCodeSchema.safeParse(code);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notAnInvite") };
    const result = await guard(() => invites.acceptInvite(me, parsed.data));
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error
        ? { error: result.error }
        : {
              spaceId: result.value!.spaceId,
              channelId: result.value!.channelId,
              ...(result.value!.pending ? { pending: true } : {})
          };
}

// ---------------------------------------------------------------------------
// Requests to join a space that asks first
// ---------------------------------------------------------------------------

/** The queue and the switch, for whoever runs the space. */
export async function joinRequestsAction(spaceId: unknown): Promise<{
    queue?: { requireApproval: boolean; requests: joinRequests.JoinRequestView[] };
    error?: string;
}> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(spaceId);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notAllowedHere") };
    const result = await guard(() => joinRequests.joinRequestsFor(me, parsed.data));
    return result.error ? { error: result.error } : { queue: result.value };
}

const requireApprovalSchema = z.object({ spaceId: z.string().uuid(), on: z.boolean() }).strict();

export async function setRequireApprovalAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = requireApprovalSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notAllowedHere") };
    const result = await guard(() =>
        joinRequests.setRequireApproval(me, parsed.data.spaceId, parsed.data.on)
    );
    return result.error ? { error: result.error } : {};
}

const answerJoinRequestSchema = z
    .object({ requestId: z.string().uuid(), accept: z.boolean() })
    .strict();

export async function answerJoinRequestAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = answerJoinRequestSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notAllowedHere") };
    const result = await guard(() =>
        joinRequests.answerJoinRequest(me, parsed.data.requestId, parsed.data.accept)
    );
    if (!result.error) revalidatePath(CHAT_PATH);
    return result.error ? { error: result.error } : {};
}

// ---------------------------------------------------------------------------
// Channel settings: the age gate and webhooks
// ---------------------------------------------------------------------------

/** Say yes at an age-restricted channel's gate. Remembered for this channel. */
export async function confirmAgeAction(channelId: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(channelId);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.notInConversation") };
    return guard(() => confirmAge(me, parsed.data));
}

/** The webhooks on one channel, for its settings. Whoever runs the channel. */
export async function listWebhooksAction(
    channelId: unknown
): Promise<{ webhooks?: readonly webhooks.ChatWebhookView[]; error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(channelId);
    if (!parsed.success) return { webhooks: [] };
    const result = await guard(() => webhooks.listWebhooks(me, parsed.data));
    return result.error ? { error: result.error } : { webhooks: result.value };
}

/** Make a webhook. The answer carries its secret, which is never shown again. */
export async function createWebhookAction(
    input: unknown
): Promise<{ created?: webhooks.ChatWebhookSecret; error?: string }> {
    const me = await actor();
    const parsed = core.chatWebhookCreateSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.webhookName") };
    const result = await guard(() => webhooks.createWebhook(me, parsed.data));
    return result.error ? { error: result.error } : { created: result.value };
}

export async function renameWebhookAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatWebhookRenameSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.webhookName") };
    return guard(() => webhooks.renameWebhook(me, parsed.data));
}

/** A new secret for a webhook; the old address stops working at once. */
export async function resetWebhookAction(
    webhookId: unknown
): Promise<{ created?: webhooks.ChatWebhookSecret; error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(webhookId);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.webhookGone") };
    const result = await guard(() => webhooks.resetWebhook(me, parsed.data));
    return result.error ? { error: result.error } : { created: result.value };
}

export async function deleteWebhookAction(webhookId: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(webhookId);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.webhookGone") };
    return guard(() => webhooks.deleteWebhook(me, parsed.data));
}

/**
 * Send an invitation straight to somebody, as a message.
 *
 * The link is posted into the direct conversation with them, which is the same
 * conversation they would have had anyway - not a notification of its own, and
 * not a request they have to accept before they can read it. Every check that
 * makes a direct message possible still applies, so this can never open a
 * conversation with somebody who does not accept them.
 */
export async function inviteToDirectAction(
    input: unknown
): Promise<{ channelId?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatInviteSendSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.inviteNotSent") };
    const result = await guard(() => invites.sendInvite(me, parsed.data));
    return result.error ? { error: result.error } : { channelId: result.value!.channelId };
}

/** The link the invite dialog opens on: an existing one reused, or a new one
 *  with the defaults. There is no step before it. */
export async function inviteLinkAction(
    input: unknown
): Promise<{ invite?: ChatInviteView; error?: string }> {
    const me = await actor();
    const parsed = core.chatInviteLinkSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.inviteNotMade") };
    const result = await guard(() => invites.inviteLink(me, parsed.data));
    return result.error ? { error: result.error } : { invite: result.value };
}

/** Who the invite dialog lists: friends, or whoever the search reaches. */
export async function inviteCandidatesAction(
    input: unknown
): Promise<{ people?: readonly invites.ChatInviteCandidate[]; error?: string }> {
    const me = await actor();
    const parsed = core.chatInviteCandidatesSchema.safeParse(input);
    if (!parsed.success) return { people: [] };
    const result = await guard(() =>
        invites.inviteCandidates(me, parsed.data.spaceId, parsed.data.query)
    );
    return result.error ? { error: result.error } : { people: result.value };
}

// ---------------------------------------------------------------------------
// Pictures somebody kept
// ---------------------------------------------------------------------------

/** Keep a picture, so it turns up in the picker rather than having to be found
 *  again by scrolling. `source` is `attachment:<id>` or an http address. */
export async function saveMediaAction(
    source: string,
    name?: string
): Promise<{ saved?: SavedMediaView; error?: string }> {
    const me = await actor();
    const result = await guard(() => saved.saveMedia(me, String(source ?? ""), String(name ?? "")));
    return result.error ? { error: result.error } : { saved: result.value };
}

export async function unsaveMediaAction(source: string): Promise<{ error?: string }> {
    const me = await actor();
    return guard(() => saved.unsaveMedia(me, String(source ?? "")));
}

export async function listSavedMediaAction(): Promise<{ saved: readonly SavedMediaView[] }> {
    const me = await actor();
    return { saved: await saved.listSavedMedia(me) };
}

/** Which of these the reader has kept, so the star on each picture is drawn
 *  right without one request per picture. */
export async function savedSourcesAction(sources: string[]): Promise<{ sources: string[] }> {
    const me = await actor();
    const asked = Array.isArray(sources) ? sources.map(String) : [];
    return { sources: [...(await saved.savedSources(me, asked))] };
}

/**
 * Send a kept picture.
 *
 * A stored one is copied into the conversation; a remote one goes back through
 * the ordinary fetch, so its address is checked at the moment it is used rather
 * than trusted because it was once in a message.
 */
export async function sendSavedMediaAction(
    channelId: string,
    savedId: string,
    answers?: unknown
): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const answering = quotedSchema.safeParse(answers);
    const quoted = answering.success ? (answering.data ?? null) : null;
    const result = await guard(() =>
        saved.sendSavedMedia(me, String(channelId), String(savedId), quoted)
    );
    if (result.error || !result.value)
        return { error: result.error ?? (await getTranslations("chat"))("errors.notSent") };
    if ("messageId" in result.value) return { id: result.value.messageId };
    return sendMediaAction(channelId, result.value.remote, null, quoted);
}

// ---------------------------------------------------------------------------
// Apps: their slash commands, and the buttons and forms under their messages
// ---------------------------------------------------------------------------

/** The app commands this person may run, for the composer's "/" list. */
export async function appCommandsAction(): Promise<AppCommandView[]> {
    const me = await actor();
    return appCommandsFor(me.id);
}

const componentPressSchema = z.object({
    messageId: z.string().uuid(),
    index: z
        .number()
        .int()
        .min(0)
        .max(MOST_COMPONENTS - 1),
    fields: z.record(z.string().max(32), z.string().max(4000)).optional(),
    values: z.array(z.string().max(100)).max(MOST_CHOICES).optional()
});

/** A button or a form under a message, pressed. */
export async function pressComponentAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    const parsed = componentPressSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.componentGone") };
    const result = await guard(() =>
        pressComponent({ id: user.id, isAdmin: user.isAdmin }, parsed.data)
    );
    return result.error ? { error: result.error } : {};
}

/** "Only you can see this", dismissed: gone from this reader's screens, nobody else's. */
export async function dismissEphemeralAction(messageId: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    const parsed = z.string().uuid().safeParse(messageId);
    if (!parsed.success) return {};
    const dismissed = await dismissEphemeral(user.id, parsed.data);
    if (dismissed) {
        publishChatChange({
            channelId: dismissed.channelId,
            kind: "posted",
            actorId: user.id,
            messageIds: [parsed.data],
            audience: dismissed.audience
        });
    }
    return {};
}

// ---------------------------------------------------------------------------
// Location
// ---------------------------------------------------------------------------

/**
 * Send where you are, a place nearby, a live share, or a request for somebody
 * else's. Like a poll, this is `messages.send` with the place handed to it, so
 * every rule a message obeys holds here too.
 */
export async function sendLocationAction(input: unknown): Promise<{ id?: string; error?: string }> {
    const me = await actor();
    const t = await getTranslations("chat");
    const parsed = core.chatLocationSendSchema.safeParse(input);
    if (!parsed.success) return { error: t("errors.locationNotSent") };
    const data = parsed.data;
    if (data.mode === "live" && !(await locations.mayStartLive(me))) {
        return { error: t("errors.liveLocationLimit") };
    }
    const point = data.mode === "request" ? null : data.point;
    const result = await guard(() =>
        messages.send(
            me,
            {
                channelId: data.channelId,
                body: data.mode === "live" ? data.comment : "",
                parentId: data.parentId ?? null
            },
            [],
            data.replyToId ? { messageId: data.replyToId, forwarded: false } : null,
            null,
            {
                mode: data.mode,
                latitude: point?.latitude ?? null,
                longitude: point?.longitude ?? null,
                accuracy: point?.accuracy ?? null,
                placeName: data.mode === "place" ? data.name : null,
                address: data.mode === "place" ? (data.address ?? null) : null,
                liveUntil:
                    data.mode === "live" ? new Date(Date.now() + data.minutes * 60_000) : null
            }
        )
    );
    return result.error ? { error: result.error } : { id: result.value };
}

/** One location read again, for a card the live frame says has moved. */
export async function locationAction(
    messageId: string
): Promise<{ location?: locations.ChatLocationView | null; error?: string }> {
    const me = await actor();
    if (!z.string().uuid().safeParse(messageId).success) return { location: null };
    const result = await guard(() => locations.readLocation(me, messageId));
    return result.error ? { error: result.error } : { location: result.value ?? null };
}

/**
 * The street address of a location message, for its full map. Named by the
 * message only - never by a point or a URL - so the server reads the spot after
 * the conversation check. Null when it cannot be said; the map shows the
 * coordinates instead.
 */
export async function locationAddressAction(
    messageId: string
): Promise<{ address: locations.PlaceAddress | null }> {
    const me = await actor();
    if (!z.string().uuid().safeParse(messageId).success) return { address: null };
    if (!(await rateLimit(`chat-address:${me.id}`, 30, 60_000)).ok) return { address: null };
    const language = (await getLocale()).slice(0, 2);
    const result = await guard(() => locations.addressOf(me, messageId, language));
    return { address: result.error ? null : (result.value ?? null) };
}

/** Stop one live share early, or every one of them when no message is named. */
export async function stopLiveLocationAction(
    messageId: string | null
): Promise<{ error?: string }> {
    const me = await actor();
    if (messageId !== null && !z.string().uuid().safeParse(messageId).success) return {};
    return guard(() => locations.stopLive(me, messageId));
}

/** What the reader is sharing live right now. */
export async function liveSharesAction(): Promise<{ shares: locations.LiveShareView[] }> {
    const me = await actor();
    return { shares: await locations.liveShares(me) };
}

/** Places near a point matching what was typed. */
export async function nearbyPlacesAction(
    input: unknown
): Promise<{ places?: locations.NearbyPlace[]; error?: string }> {
    const me = await actor();
    const t = await getTranslations("chat");
    const parsed = core.nearbyPlacesSchema.safeParse(input);
    if (!parsed.success) return { places: [] };
    if (!(await rateLimit(`chat-places:${me.id}`, 20, 60_000)).ok)
        return { error: t("errors.placesBusy") };
    const found = await locations.nearbyPlaces(parsed.data, (await getLocale()).slice(0, 2));
    return found ? { places: found } : { error: t("errors.placesUnavailable") };
}

/** Copy one announcement to every channel that follows its own. */
export async function publishMessageAction(
    input: unknown
): Promise<{ result?: follows.ChatPublishResult; error?: string }> {
    const me = await actor();
    const parsed = core.chatPublishSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("errors.follow.notPublishable") };
    const result = await guardChat(() => follows.publish(me, parsed.data));
    return result.error ? { error: result.error } : { result: result.value };
}

/** The channels this announcement channel may be followed into, and following or unfollowing one. */
async function followRefused(): Promise<{ error: string }> {
    return { error: (await getTranslations("chat"))("errors.follow.badTarget") };
}

export async function followTargetsAction(
    sourceChannelId: unknown
): Promise<{ targets?: follows.ChatFollowTarget[]; error?: string }> {
    const me = await actor();
    const id = z.string().uuid().safeParse(sourceChannelId);
    if (!id.success) return followRefused();
    const result = await guardChat(() => follows.followTargets(me, id.data));
    return result.error ? { error: result.error } : { targets: result.value };
}

export async function followChannelAction(
    input: unknown
): Promise<{ followId?: string; error?: string }> {
    const me = await actor();
    const parsed = core.chatChannelFollowSchema.safeParse(input);
    if (!parsed.success) return followRefused();
    const result = await guardChat(() => follows.follow(me, parsed.data));
    return result.error ? { error: result.error } : { followId: result.value };
}

export async function unfollowChannelAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = core.chatChannelFollowSchema.safeParse(input);
    if (!parsed.success) return followRefused();
    const result = await guardChat(() => follows.unfollow(me, parsed.data));
    return result.error ? { error: result.error } : {};
}

// ---------------------------------------------------------------------------
// Polar as a member of a sealed conversation
// ---------------------------------------------------------------------------

const polarMemberSchema = z.object({ channelId: z.string().uuid(), on: z.boolean() });

/** Whether Polar is in a conversation and whether this reader may change that; null while sealed chat is off. */
export async function polarMembershipAction(
    channelId: unknown
): Promise<{ membership: polarMember.PolarMembership | null; error?: string }> {
    const me = await actor();
    const parsed = z.string().uuid().safeParse(channelId);
    if (!parsed.success || !(await sealedChatServed())) return { membership: null };
    const result = await guard(() => polarMember.polarMembership(me, parsed.data));
    return result.error
        ? { membership: null, error: result.error }
        : { membership: result.value ?? null };
}

/** Add Polar to a sealed conversation, or take it out. */
export async function setPolarMemberAction(input: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const parsed = polarMemberSchema.safeParse(input);
    if (!parsed.success || !(await sealedChatServed()))
        return { error: (await getTranslations("chat"))("info.notSaved") };
    const result = await guard(() =>
        polarMember.setPolarMember(me, parsed.data.channelId, parsed.data.on)
    );
    return result.error ? { error: result.error } : {};
}
