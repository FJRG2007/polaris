"use server";

/**
 * Saving what this account is willing to show, answering friend requests, and
 * deciding who it does not want to hear from.
 *
 * Every one of these is about the caller's own account. There is no id in any
 * signature for whose account it is, and that is deliberate: an action that took
 * one would be an action that could be pointed at somebody else. The ids that do
 * appear name the other person - who to ask, who to block - which is a different
 * thing.
 *
 * Blocking lives here rather than with the chat actions even though the roster
 * is where it is usually reached from, for one reason that matters: these run
 * behind `requireUser` and the chat's run behind `chat.use`. An account whose
 * chat has been switched off can still be written to by mail, still turns up in
 * a picker, and still has a block list - putting it behind the chat permission
 * would take the setting away from exactly the people who cannot answer back.
 */

import { refuseThrottled, unlessThrottled } from "@/lib/people/lookup-refusal";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { isVanishDuration } from "@/lib/chat/vanish-rules";
import { AUTO_DOWNLOAD_CHOICES } from "@/lib/chat/moderation-policy-rules";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { findPeople } from "@/lib/people-search";
import { FRIEND_NOTE_MAX, friendNoteSchema } from "@/lib/friend-note";
import { publishChatChange } from "@/lib/chat/live";
import { announceActivity } from "@/lib/presence-activity/live";
import { saveActivitySettings } from "@/lib/presence-activity/settings";
import { BlockError, block, listBlocked, unblock, type BlockedPerson } from "@/lib/blocks";
import {
    PrivacyError,
    createList,
    deleteList,
    setPrivacy,
    updateList
} from "@/lib/privacy-service";
import {
    FriendError,
    listFriendsPage,
    listRequests,
    removeFriend,
    requestFriend,
    requestFriendByUsername,
    respondToRequest,
    FRIEND_QUERY_MAX,
    type FriendsPage,
    type FriendRequestView
} from "@/lib/friends-service";

const PRIVACY_PATH = "/account/privacy";

/** Blocking changes what the chat screens draw - a collapsed message, a composer
 *  that says why - so they are told as well as this one. */
const CHAT_PATH = "/chat";

/** Where the Chat-only choices kept on the privacy row are drawn. */
const CHAT_SETTINGS_PATH = "/chat/settings";

async function guard(run: () => Promise<void>): Promise<{ error?: string }> {
    try {
        await run();
        revalidatePath(PRIVACY_PATH);
        return {};
    } catch (caught) {
        if (caught instanceof FriendError || caught instanceof PrivacyError) {
            return { error: caught.message };
        }
        if (caught instanceof BlockError) return { error: caught.message };
        return refuseThrottled(caught);
    }
}

export async function savePrivacyAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = core.privacySettingsSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("accountPrivacy"))("errors.notSaved") };

    return guard(() => setPrivacy(user.id, parsed.data));
}

// ---------------------------------------------------------------------------
// The lists a setting names
// ---------------------------------------------------------------------------

export async function createPrivacyListAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = core.privacyListSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("accountPrivacy"))("errors.checkList")
        };
    }

    return guard(async () => {
        await createList(user.id, parsed.data);
    });
}

export async function updatePrivacyListAction(
    listId: string,
    input: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = core.privacyListSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("accountPrivacy"))("errors.checkList")
        };
    }

    return guard(() => updateList(user.id, String(listId), parsed.data));
}

export async function deletePrivacyListAction(listId: string): Promise<{ error?: string }> {
    const user = await requireUser();
    return guard(() => deleteList(user.id, String(listId)));
}

/**
 * Who this account may name: ask to be friends with, or put on one of its lists.
 *
 * Its own search rather than the chat one, and the reason is a bug this fixed:
 * the friends card borrowed Chat's, whose first act is to check `chat.use` - so
 * an account without the chat was sent away from its own privacy screen the
 * moment the picker mounted, by a redirect it never asked for. Neither being
 * friends nor naming an exception is a chat feature; both decide what the
 * settings on this screen mean.
 */
export async function searchPeopleAction(
    query: string
): Promise<{ results?: { id: string; name: string }[]; withheld?: number; error?: string }> {
    const user = await requireUser();
    return unlessThrottled(async () => {
        const found = await findPeople(user, String(query ?? ""), { reachableOnly: false });
        return { results: found.people, withheld: 0 };
    });
}

/** The note, or the sentence that says it is too long. */
async function readNote(raw: unknown): Promise<{ note: string | null } | { error: string }> {
    const parsed = friendNoteSchema.safeParse(raw);
    if (parsed.success) return { note: parsed.data };
    return {
        error: (await getTranslations("account"))("friends.noteTooLong", { max: FRIEND_NOTE_MAX })
    };
}

export async function requestFriendAction(
    userId: string,
    note?: unknown
): Promise<{ error?: string }> {
    const user = await requireUser();
    const read = await readNote(note);
    if ("error" in read) return read;
    return guard(() => requestFriend(user.id, String(userId), read.note));
}

/**
 * Ask somebody by the username they gave you.
 *
 * Answers the same way whether or not there was anybody there. A reply that
 * distinguished the two would let anybody find out which usernames exist by
 * typing them one at a time, which is the exact thing "nobody can find me" is
 * for.
 */
export async function requestFriendByUsernameAction(
    username: string,
    note?: unknown
): Promise<{ said: string; error?: string }> {
    const user = await requireUser();
    const read = await readNote(note);
    if ("error" in read) return { said: "", error: read.error };
    const result = await guard(() =>
        requestFriendByUsername(user.id, String(username ?? ""), read.note)
    );
    if (result.error) return { said: "", error: result.error };
    return { said: (await getTranslations("accountPrivacy"))("friends.asked") };
}

export async function respondToRequestAction(
    requestId: string,
    accept: boolean
): Promise<{ error?: string }> {
    const user = await requireUser();
    return guard(() => respondToRequest(user.id, String(requestId), Boolean(accept)));
}

export async function removeFriendAction(userId: string): Promise<{ error?: string }> {
    const user = await requireUser();
    return guard(() => removeFriend(user.id, String(userId)));
}

/** The cursor a page ended on, as it comes back from a browser. */
const friendCursorSchema = z
    .object({ name: z.string().max(255), id: z.string().uuid() })
    .nullable()
    .optional();

/** What the friends list is searched for: trimmed, and empty for everybody. */
const friendQuerySchema = z.string().trim().max(FRIEND_QUERY_MAX);

/**
 * The next page of friends.
 *
 * A list that can be anything from empty to thousands is not something to send
 * whole on every page load, so the screen asks for more as it is scrolled. The
 * cursor is the last person shown rather than an offset: somebody added or
 * removed while the list is open shifts every offset behind them, and the
 * symptom of that is a name appearing twice or not at all.
 */
export async function loadFriendsAction(after: unknown, query?: unknown): Promise<FriendsPage> {
    const user = await requireUser();
    const parsed = friendCursorSchema.safeParse(after);
    const search = friendQuerySchema.safeParse(query ?? "");
    if (!parsed.success || !search.success) return { items: [], cursor: null };
    return listFriendsPage(user.id, { after: parsed.data ?? null, query: search.data });
}

/**
 * Everything waiting, in both directions.
 *
 * Read again rather than pushed, because the screen asks for this when it is
 * told something happened - somebody accepted, somebody asked - and what it
 * needs then is the current answer rather than a description of the change.
 */
export async function loadFriendRequestsAction(): Promise<{ requests: FriendRequestView[] }> {
    const user = await requireUser();
    return { requests: await listRequests(user.id) };
}

// ---------------------------------------------------------------------------
// Who this account does not want to hear from
// ---------------------------------------------------------------------------

/** Every screen this account has open offers Block or Unblock from its own
 *  copy of the list, so each is told to read it again. */
function blockMoved(userId: string): void {
    revalidatePath(CHAT_PATH);
    publishChatChange({ kind: "channels", actorId: userId, audience: [userId] });
}

/**
 * Block somebody.
 *
 * Nothing is sent to them and nothing about their screen changes - see
 * `lib/blocks`, where the rule and its reasons live. This only decides it.
 */
export async function blockPersonAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = core.blockSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("accountPrivacy"))("errors.cannotBlock") };

    const result = await guard(() => block(user.id, parsed.data.userId));
    if (!result.error) blockMoved(user.id);
    return result;
}

/** Let them through again. */
export async function unblockPersonAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = core.blockSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("accountPrivacy"))("errors.cannotUnblock") };

    const result = await guard(() => unblock(user.id, parsed.data.userId));
    if (!result.error) blockMoved(user.id);
    return result;
}

/** Everybody this account has blocked. Read by the screen that lifts one and by
 *  the chat roster, which needs to know whether to offer Block or Unblock. */
export async function listBlockedAction(): Promise<{ people: BlockedPerson[] }> {
    const user = await requireUser();
    return { people: await listBlocked(user.id) };
}

// ---------------------------------------------------------------------------
// Sharing what you are doing
// ---------------------------------------------------------------------------

/**
 * Save whether this account shares its activity, from where, and which games
 * never. The whole set at once, so two switches flipped in quick succession
 * cannot interleave into a state neither of them asked for.
 *
 * The screens drawing this person are told straight away: switching it off has
 * to take the card down now, not at somebody else's next refresh.
 */
export async function saveActivitySettingsAction(input: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = core.activitySettingsSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("accountPrivacy"))("errors.notSaved")
        };
    }
    await saveActivitySettings(user.id, parsed.data);
    await announceActivity([user.id]);
    revalidatePath(PRIVACY_PATH);
    return {};
}

// ---------------------------------------------------------------------------
// The timer a new direct message starts with
// ---------------------------------------------------------------------------

const chatTimerSchema = z
    .number()
    .int()
    .refine((value) => isVanishDuration(value));

/** The disappearing timer every direct message this account starts begins
 *  with - off, or one of the offered durations. */
export async function saveChatTimerAction(seconds: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = chatTimerSchema.safeParse(seconds);
    if (!parsed.success) {
        return { error: (await getTranslations("accountPrivacy"))("errors.notSaved") };
    }
    await prisma.userPrivacy.upsert({
        where: { userId: user.id },
        create: { userId: user.id, chatVanishAfter: parsed.data },
        update: { chatVanishAfter: parsed.data },
        select: { userId: true }
    });
    revalidatePath(CHAT_SETTINGS_PATH);
    return {};
}

// ---------------------------------------------------------------------------
// The watermark on what this account sends to be seen once
// ---------------------------------------------------------------------------

/** On or off. Applies to what is sent from now on: every file keeps the
 *  watermark it was sent with (`ChatAttachment.watermark`). */
/** Whether links this account sends are looked up and drawn (ledger row 4). */
export async function saveLinkPreviewsAction(on: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = z.boolean().safeParse(on);
    if (!parsed.success) {
        return { error: (await getTranslations("accountPrivacy"))("errors.notSaved") };
    }
    await prisma.userPrivacy.upsert({
        where: { userId: user.id },
        create: { userId: user.id, linkPreviews: parsed.data },
        update: { linkPreviews: parsed.data },
        select: { userId: true }
    });
    revalidatePath(CHAT_SETTINGS_PATH);
    return {};
}

/** Which pictures load on their own in Chat (ledger row 5); null goes back to
 *  the instance's choice. */
export async function saveAutoDownloadAction(choice: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = z.enum(AUTO_DOWNLOAD_CHOICES).nullable().safeParse(choice);
    if (!parsed.success) {
        return { error: (await getTranslations("accountPrivacy"))("errors.notSaved") };
    }
    await prisma.userPrivacy.upsert({
        where: { userId: user.id },
        create: { userId: user.id, chatAutoDownload: parsed.data },
        update: { chatAutoDownload: parsed.data },
        select: { userId: true }
    });
    revalidatePath(CHAT_SETTINGS_PATH);
    return {};
}

export async function saveViewOnceWatermarkAction(on: unknown): Promise<{ error?: string }> {
    const user = await requireUser();
    const parsed = z.boolean().safeParse(on);
    if (!parsed.success) {
        return { error: (await getTranslations("accountPrivacy"))("errors.notSaved") };
    }
    await prisma.userPrivacy.upsert({
        where: { userId: user.id },
        create: { userId: user.id, viewOnceWatermark: parsed.data },
        update: { viewOnceWatermark: parsed.data },
        select: { userId: true }
    });
    revalidatePath(CHAT_SETTINGS_PATH);
    return {};
}
