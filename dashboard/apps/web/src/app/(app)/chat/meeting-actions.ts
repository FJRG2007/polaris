"use server";

/**
 * Everything a call screen calls.
 *
 * Split from the chat actions because half of these are reachable by somebody
 * with no account at all - the guest joining on a link - and mixing those into
 * a file whose every other export starts with `requirePermission` is how one
 * eventually gets written without it.
 *
 * The rule that separates them: an action that takes a meeting id proves a seat
 * (a session, or the guest cookie); an action that takes a channel id proves the
 * conversation. There is no third way in.
 */

import { guardChat } from "@/lib/chat/chat-guard";
import { z } from "zod";
import { can } from "@polaris/auth";
import * as core from "@polaris/core";
import { cookies } from "next/headers";
import * as chat from "@/lib/chat/chat-service";
import * as meetings from "@/lib/chat/meetings";
import * as meetingLink from "@/lib/chat/meeting-link-access";
import { linkDenialMessage } from "@/lib/link-denial";
import * as room from "@/lib/chat/meeting-chat";
import * as calls from "@/lib/chat/call-server";
import { callsOutsideNow } from "@/lib/backup-access/service";
import { mayRing } from "@/lib/privacy-service";
import { postNotice } from "@/lib/chat/notices";
import { silencedCallDue } from "@/lib/chat/missed-call";
import { presenceFor } from "@/lib/presence-service";
import { requirePermission } from "@/lib/session";
import { publishChatChange } from "@/lib/chat/live";
import { getTranslations } from "@/lib/i18n/request";
import { translatorFor } from "@/lib/i18n/translate";
import { getUserLocale } from "@/lib/i18n/locale-service";
import * as moderation from "@/lib/chat/call-moderation";
import { createNotification } from "@/lib/notification-service";
import { callModerationSchema } from "@/lib/chat/voice-moderation";
import type { MeetingView, VoicePresence } from "@/lib/chat/meetings";
import { MAX_MEETING_LINE, MAX_MEETING_TITLE } from "@/lib/chat/meeting-limits";
import { meetingListQuerySchema } from "@/lib/chat/meeting-list";
import {
    MOST_EMAILS,
    MOST_INVITED,
    inviteEmailSchema,
    meetingInvitesSchema
} from "@/lib/chat/meeting-invites";
import { GUEST_COOKIE, GUEST_COOKIE_MAX_AGE, resolveSeat } from "@/lib/chat/meeting-seat";
import { rememberDecline } from "@/lib/chat/declined-calls";
import { callE2eeRefusal, callEncrypted } from "@/lib/chat/call-e2ee";

/**
 * Whether this account may be in a call at all.
 *
 * Its own grant rather than part of holding the chat: a call is the one thing in
 * here that takes somebody's microphone and everybody else's attention, and an
 * instance that wants text and no voice had no way to say so. Guests are not
 * asked - they arrive on a link somebody with the grant created, which is the
 * decision.
 */
const NO_CALLS = "You are not allowed to be in calls here";

/** Run one write and turn a refusal into a sentence - see `guardChat`. */
const guard = guardChat;

/**
 * Why a call cannot be started here, or null when one can.
 *
 * Read by every screen with a call button on it, so a button that is drawn as
 * available is one this will accept. It is about the instance rather than about
 * the reader - what it can say is "there is nowhere for a call to run", which is
 * not a fact about anybody - so holding the chat is gate enough.
 */
export async function callsUnavailableAction(): Promise<string | null> {
    await requirePermission("chat.use");
    return calls.callsUnavailable();
}

/**
 * Why somebody outside the house could not be reached by a call started here,
 * or null when they could. Calls still start: people in the house hear each
 * other either way, so this is a note beside the buttons, not a refusal.
 */
export async function callsOutsideAction(): Promise<"cgnat" | "backup" | null> {
    await requirePermission("chat.use");
    return callsOutsideNow().catch(() => null);
}

/**
 * Start the call in a conversation, or step into the one already running.
 *
 * Refused outright when there is no working call server. Every call goes through
 * one, so starting without it is a room that opens microphones and carries
 * nothing - two people watching each other's names, which is the state nobody
 * can diagnose from inside.
 */
export async function startCallAction(
    channelId: string
): Promise<{ meetingId?: string; rang?: boolean; inDoNotDisturb?: boolean; error?: string }> {
    const user = await requirePermission("chat.use");
    if (!(await can(user.id, "chat.call"))) return { error: NO_CALLS };
    const off = await calls.callsUnavailable();
    if (off) return { error: off };
    /**
     * Their answer about being rung, asked before anybody's telephone does.
     *
     * Only in a one-to-one, and that is the whole distinction: ringing a person
     * is something done TO them, while a call in a group or a channel is a room
     * being opened - who may be in that room is the room's question, and making
     * it depend on the settings of whoever happens to be in it would mean one
     * member could close a channel to everybody else.
     *
     * Said as a refusal here rather than only by hiding the button, because a
     * button hidden on one screen is not a rule.
     *
     * Not asked when they are already on the call here: answering the person
     * who rang, or walking back into the call they are in, rings nobody.
     */
    const other = await chat.directCounterpart(user.id, channelId);
    if (
        other &&
        !(await meetings.onLiveCall(channelId, other)) &&
        !(await mayRing({ id: user.id, isAdmin: user.isAdmin }, other))
    ) {
        // Silenced rather than lost (ledger row 10): no ring, but a line in the
        // conversation says they tried. At most one per caller and conversation
        // in a window, so pressing the button repeatedly cannot fill it.
        if (silencedCallDue(user.id, channelId)) {
            await postNotice(channelId, "silencedCall", { subjectId: user.id });
        }
        return { error: (await getTranslations("chat"))("errors.noCallsFromYou") };
    }
    const result = await guard(() =>
        meetings.startOrJoin({ id: user.id, name: user.name }, channelId)
    );
    if (result.error) return { error: result.error };
    const rang = result.value!.rang ?? false;
    // The person rung is told without a sound in do not disturb, so the caller
    // is told why nobody may pick up. Only in a one-to-one, where the call was
    // placed to one person, and read as this caller may see them: somebody whose
    // presence is hidden from them reads as offline here too, so nothing leaks.
    // A failed read says nothing rather than guess.
    const inDoNotDisturb =
        rang && other
            ? await presenceFor({ id: user.id, isAdmin: Boolean(user.isAdmin) }, [other]).then(
                  (found) => found.get(other)?.status === "busy",
                  () => false
              )
            : false;
    return { meetingId: result.value!.meetingId, rang, inDoNotDisturb };
}

/**
 * Bring somebody into the call.
 *
 * Answers where the call is now, because it may not be where it was: a
 * one-to-one that takes a third person becomes a group, and the browser that
 * asked has to follow it there.
 */
const inviteSchema = z.object({
    meetingId: z.string().uuid(),
    userIds: z.array(z.string().uuid()).min(1).max(core.MAX_GROUP_MEMBERS)
});

export async function inviteToCallAction(
    input: unknown
): Promise<{ meetingId?: string; channelId?: string; moved?: boolean; error?: string }> {
    const user = await requirePermission("chat.use");
    if (!(await can(user.id, "chat.call"))) return { error: NO_CALLS };
    const parsed = inviteSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.pickToBringIn") };

    const result = await guard(() =>
        meetings.inviteToCall(
            { id: user.id, name: user.name },
            parsed.data.meetingId,
            parsed.data.userIds,
            async (channelId, userIds) => {
                await chat.addChannelMembers({ id: user.id }, channelId, userIds);
            },
            (userIds, kept) => chat.openDirect({ id: user.id }, userIds, "", kept)
        )
    );
    return result.error ? { error: result.error } : { ...result.value! };
}

/** Join a call by id, as an account. */
export async function joinCallAction(meetingId: string): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    if (!(await can(user.id, "chat.call"))) return { error: NO_CALLS };
    const off = await calls.callsUnavailable();
    if (off) return { error: off };
    const result = await guard(() => meetings.join({ id: user.id, name: user.name }, meetingId));
    return result.error ? { error: result.error } : {};
}

/**
 * Join on a guest link.
 *
 * No permission and no session, which is the whole point - and so the only two
 * things it trusts are the token, which an account holder created deliberately,
 * and a name, which is a label rather than a claim. What it hands back is a
 * cookie that means "this participant row", nothing more.
 */
const guestJoinSchema = z.object({
    token: z.string().min(1).max(200),
    // Long enough for a real name, short enough that nobody writes an essay in
    // the roster.
    name: z.string().trim().min(1, "Say who you are").max(60)
});

/**
 * Join on the link as yourself, for a meeting that asked for accounts.
 *
 * The link is the invitation either way; what differs is what it opens. Here it
 * opens a seat under the name on the account, which is exactly what the host
 * asked for when they closed the door to guests - so the link goes on working
 * for the people it was sent to, instead of refusing them at it.
 */
/** The guest link's own limits, checked before any seat is made on it. A
 *  sentence when they refuse, otherwise null. */
async function linkRefusal(token: string): Promise<string | null> {
    const gate = await meetingLink.gateMeetingLink(token);
    if (gate.ok) return null;
    if (gate.reason === "not_found" || gate.reason === "password_required") {
        return (await getTranslations("chat"))("guestCall.unavailable");
    }
    return linkDenialMessage(gate.reason);
}

export async function joinOnLinkAction(
    token: string
): Promise<{ meetingId?: string; admission?: string; error?: string }> {
    const user = await requirePermission("chat.use");
    if (!(await can(user.id, "chat.call"))) return { error: NO_CALLS };
    const refused = await linkRefusal(String(token ?? ""));
    if (refused) return { error: refused };
    const result = await guard(() =>
        meetings.joinOnLink({ id: user.id, name: user.name }, String(token ?? ""))
    );
    return result.error
        ? { error: result.error }
        : { meetingId: result.value!.meetingId, admission: result.value!.admission };
}

export async function joinAsGuestAction(
    input: unknown
): Promise<{ meetingId?: string; admission?: string; error?: string }> {
    const parsed = guestJoinSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.didNotWork")
        };

    const refused = await linkRefusal(parsed.data.token);
    if (refused) return { error: refused };

    const result = await guard(() => meetings.joinAsGuest(parsed.data.token, parsed.data.name));
    if (result.error || !result.value)
        return { error: result.error ?? (await getTranslations("chat"))("errors.didNotWork") };

    const seat = result.value;
    if (seat.guestKey) {
        (await cookies()).set(GUEST_COOKIE, seat.guestKey, {
            httpOnly: true,
            sameSite: "lax",
            path: "/",
            maxAge: GUEST_COOKIE_MAX_AGE
        });
    }
    return { meetingId: seat.meetingId, admission: seat.admission };
}

/**
 * The call as the screen draws it, for whoever holds a seat in it.
 *
 * `gone` is the answer that matters and it is separate from `error` on purpose.
 * Not holding a seat is not a failure to read the call - it is this browser not
 * being in it, which is what happens when the call ended, when the seat was
 * swept, or when another device took it over. Reported as an error it drew a
 * sentence on a screen that went on showing the call bar for a room nobody was
 * in; reported as itself, the screen lets go.
 */
export async function readCallAction(meetingId: string): Promise<{
    meeting?: MeetingView | null;
    participantId?: string;
    gone?: boolean;
    error?: string;
}> {
    const seat = await resolveSeat(meetingId);
    if (!seat) return { gone: true };
    const result = await guard(() => meetings.readMeeting(seat));
    return result.error
        ? { error: result.error }
        : { meeting: result.value, participantId: seat.participantId };
}

/**
 * The voice this account's seat in the call was left with, read before the
 * browser opens its microphone - see `call-voice-resume`. Null for no seat.
 */
export async function ownVoiceAction(
    meetingId: string
): Promise<{ deafened: boolean; serverDeafened: boolean } | null> {
    const seat = await resolveSeat(meetingId);
    if (!seat) return null;
    return await meetings.ownVoice(seat);
}

/**
 * The ticket for the server a call runs through.
 *
 * The signing key never leaves the server. What comes back is good for one room,
 * for a few minutes, under the identity of the seat this request already holds -
 * so a browser cannot ask for a ticket to a call it was not admitted to, and the
 * waiting room is enforced exactly once, here.
 *
 * Waiting in the lobby is answered as waiting rather than as an error, and that
 * distinction is the whole reason this returns three things instead of two. A
 * browser at the door is told "not yet" and asks again on the next roster
 * change, silently; anything else has gone wrong and belongs on screen. Reported
 * as one shape, an instance whose media server had died looked exactly like a
 * guest waiting to be let in, and said nothing to either of them.
 */
export async function callTokenAction(
    meetingId: string,
    /** The call-encryption version the browser speaks; absent from every client older than it. */
    e2eeVersion?: number
): Promise<{
    url?: string;
    token?: string;
    waiting?: boolean;
    error?: string;
    /** Whether this call is end-to-end encrypted: every call but a stage's. */
    e2ee?: boolean;
    /** The conversation the call is in, whose MLS group the call key is bound to. */
    channelId?: string | null;
}> {
    const seat = await resolveSeat(meetingId);
    if (!seat) return { error: (await getTranslations("chat"))("errors.notInCall") };
    if (seat.admission !== "admitted") return { waiting: true };

    const endpoint = await calls.callServer();
    if (!endpoint) return { error: calls.NO_CALL_SERVER };

    // A voice channel's limit, asked again where the ticket is signed: the
    // ticket is the only thing the media server believes.
    const within = await guard(() => meetings.requireWithinLimit(seat));
    if (within.error) return { error: within.error };

    // An encrypted call is never handed to a browser that would send into it
    // in the clear: every client from before call encryption asks without a
    // version, and is told to update instead of being let in unencrypted.
    const facts = await meetings.callEncryptionFacts(meetingId);
    if (callE2eeRefusal(facts.stage, e2eeVersion)) {
        return { error: (await getTranslations("chat"))("errors.callNeedsUpdate") };
    }

    const token = await calls.joinToken(endpoint, meetingId, seat.participantId);
    return {
        url: endpoint.url,
        token,
        e2ee: callEncrypted(facts.stage),
        channelId: facts.channelId
    };
}

/**
 * Take the call over on this device.
 *
 * The seat is already this account's - joining reuses it - so this says nothing
 * about who may be in the room. What it does is tell the browser that had it
 * that it no longer does, which is the half that was missing: two devices held
 * one seat and neither knew.
 */
export async function claimCallAction(meetingId: string, deviceId: string): Promise<void> {
    const seat = await resolveSeat(meetingId);
    if (!seat || seat.admission !== "admitted") return;
    // The seat comes from the request rather than from the browser: which chair
    // a claim is about is exactly the thing a browser must not be able to name.
    meetings.claimCall(meetingId, seat.participantId, String(deviceId).slice(0, 100));
}

/**
 * Decline a ringing call on every device of this account.
 *
 * Declining on one telephone has to stop the others: the desk, the phone and
 * every tab ring for the same person. The caller is not told - a refused call
 * and a missed one look the same from the other end - so this goes to the
 * account that declined and nobody else, and names nothing but the meeting id
 * the browser already had.
 */
export async function declineCallAction(meetingId: string): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    const id = String(meetingId).slice(0, 100);
    // Remembered as well as announced: a device whose stream was reconnecting
    // when the frame went out hears it on its next ask instead - see
    // `declined-calls`.
    rememberDecline(user.id, id);
    publishChatChange({
        kind: "call-settled",
        actorId: user.id,
        audience: [user.id],
        meetingId: id
    });
    return {};
}

// Keeping and giving back a seat are a route (`api/chat/meetings/[id]/seat`),
// not actions here: an action's id changes with every build, and a heartbeat
// that fails after an update ends the call for everybody on it.

export async function admitAction(
    meetingId: string,
    participantId: string,
    admitted: boolean
): Promise<{ error?: string }> {
    const seat = await resolveSeat(meetingId);
    if (!seat) return { error: (await getTranslations("chat"))("errors.notInCall") };
    return guard(() => meetings.decideAdmission(seat, participantId, admitted));
}

/**
 * Mute, deafen or disconnect somebody in a conversation's call, or undo it.
 *
 * Proved by the conversation rather than by a seat: a moderator does not have to
 * be in the call to act on it - the rail lists who is in a voice channel to
 * everybody who can see the channel, and that is where most of this is done
 * from. Whether they moderate the conversation is asked by the service.
 */
export async function moderateCallAction(
    input: unknown
): Promise<{ warning?: string; error?: string }> {
    const user = await requirePermission("chat.use");
    const parsed = callModerationSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notDone") };

    const result = await guard(() =>
        moderation.moderateSeat({ id: user.id }, parsed.data.participantId, parsed.data.action)
    );
    if (result.error) return { error: result.error };
    return result.value?.unconfirmed ? { warning: moderation.NOT_ENFORCED_YET } : {};
}

export async function endCallAction(meetingId: string): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    return guard(() => meetings.end({ id: user.id }, meetingId));
}

export async function setGuestLinkAction(
    meetingId: string,
    open: boolean,
    approveGuests: boolean
): Promise<{ token?: string | null; error?: string }> {
    const user = await requirePermission("chat.use");
    const result = await guard(() =>
        meetings.setGuestLink({ id: user.id }, meetingId, open, approveGuests)
    );
    return result.error ? { error: result.error } : { token: result.value ?? null };
}

/** The guest link's password and address rules, for its host. */
export async function getGuestLinkLimitsAction(
    meetingId: string
): Promise<{ limits?: meetingLink.MeetingLinkLimitsView; error?: string }> {
    const user = await requirePermission("chat.use");
    const result = await guard(() =>
        meetingLink.getMeetingLinkLimits(user.id, String(meetingId ?? ""))
    );
    return result.error ? { error: result.error } : { limits: result.value };
}

export async function setGuestLinkLimitsAction(
    meetingId: string,
    input: unknown
): Promise<{ limits?: meetingLink.MeetingLinkLimitsView; error?: string }> {
    const user = await requirePermission("chat.use");
    const parsed = meetingLink.meetingLinkLimitsSchema.safeParse(input);
    if (!parsed.success)
        return { error: (await getTranslations("chat"))("meetingLink.checkLimits") };
    const result = await guard(() =>
        meetingLink.setMeetingLinkLimits(user.id, String(meetingId ?? ""), parsed.data)
    );
    return result.error ? { error: result.error } : { limits: result.value };
}

/** A call running in a conversation, and who is sitting in it - with their
 *  microphone and headphones as they last reported them. */
export interface LiveCall {
    readonly meetingId: string;
    readonly count: number;
    readonly people: readonly VoicePresence[];
}

/**
 * The licensed noise filter an administrator connected, if there is one.
 *
 * Both halves of it reach the browser, because that is where a filter on a
 * microphone runs - there is no arrangement in which the page does not hold
 * them. So the gate is the same one the join ticket has: a seat in this call,
 * admitted. That is the most that can be true of something a browser has to be
 * given, and the dialog that stores it says so.
 */
export async function licensedFilterAction(
    meetingId: string
): Promise<{ moduleUrl: string; token: string } | null> {
    const seat = await resolveSeat(meetingId);
    if (!seat || seat.admission !== "admitted") return null;
    return await meetings.licensedFilter();
}
// ---------------------------------------------------------------------------
// Meetings of their own
// ---------------------------------------------------------------------------

/**
 * Whether this account may hand out an address anybody at all can open.
 *
 * Its own grant, held by nobody until an operator says so. Every other thing in
 * Chat is done with people who are already inside Polaris; this one reaches
 * past it, and "who may invite the outside world in" is a decision about the
 * instance rather than about a conversation.
 */
const NO_MEETINGS = "You are not allowed to create meeting links here";

/** What the meeting screens are allowed to do, so the buttons that cannot work
 *  are never drawn. */
export async function meetingsAllowedAction(): Promise<{ create: boolean }> {
    const user = await requirePermission("chat.use");
    return { create: await can(user.id, "chat.meetings") };
}

const newMeetingSchema = z
    .object({
        title: z.string().trim().min(1, "Give the meeting a name").max(MAX_MEETING_TITLE),
        // The browser sends a moment, not a local time: what "half past two" means
        // depends on where the reader is sitting, and the server is nowhere.
        scheduledAt: z.string().datetime().nullish(),
        approveGuests: z.boolean(),
        requireAccount: z.boolean()
    })
    .merge(meetingInvitesSchema);

/**
 * Create a meeting, and convene whoever the host named while making it.
 *
 * People with accounts get the same bell alert an invitation made later does.
 * Addresses are recorded and nothing is sent: Polaris has no mail of its own,
 * so the host copies the invitation text and sends it themselves.
 */
export async function createMeetingAction(
    input: unknown
): Promise<{ meetingId?: string; error?: string }> {
    const user = await requirePermission("chat.use");
    if (!(await can(user.id, "chat.meetings"))) return { error: NO_MEETINGS };
    const off = await calls.callsUnavailable();
    if (off) return { error: off };

    const parsed = newMeetingSchema.safeParse(input);
    if (!parsed.success) {
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notCreated")
        };
    }

    const result = await guard(() =>
        meetings.createMeeting(
            { id: user.id },
            {
                title: parsed.data.title,
                scheduledAt: parsed.data.scheduledAt ? new Date(parsed.data.scheduledAt) : null,
                approveGuests: parsed.data.approveGuests,
                requireAccount: parsed.data.requireAccount,
                userIds: parsed.data.userIds,
                emails: parsed.data.emails,
                joinCode: parsed.data.joinCode
            }
        )
    );
    if (result.error || !result.value) return { error: result.error };
    const made = result.value;
    await tellInvited(user.name, made.meetingId, made.title, made.invited);
    return { meetingId: made.meetingId };
}

/** The bell alert somebody convened by name gets, in their own language. */
async function tellInvited(
    hostName: string,
    meetingId: string,
    title: string,
    userIds: readonly string[]
): Promise<void> {
    for (const userId of userIds) {
        // Written for whoever is invited, who reads it later, in their language.
        const words = translatorFor(await getUserLocale(userId), "chat");
        await createNotification({
            userId,
            type: "chat.meeting.invited",
            // Somebody's own act: two alike are two messages, never folded.
            dedupKey: null,
            title: words("meetingNotice.invitedTitle", { name: hostName, meeting: title }),
            body: words("meetingNotice.invitedBody"),
            href: `/chat/meetings/${meetingId}`
        });
    }
}

/** The meetings this account is hosting or has been asked to. */
export async function listMeetingsAction(
    input: unknown = {}
): Promise<{ meetings: meetings.MeetingSummary[] }> {
    const user = await requirePermission("chat.use");
    // A query that does not parse reads as no query, rather than as an error a
    // list on a timer would have nowhere to show.
    const query = meetingListQuerySchema.safeParse(input);
    return {
        meetings: await meetings.listMeetings({ id: user.id }, query.success ? query.data : {})
    };
}

/**
 * Walk into a meeting as an account.
 *
 * The lobby is an answer rather than a failure: somebody who was never invited
 * to a meeting that approves people is at the door, which is a state their
 * screen draws rather than an error it reports.
 */
export async function joinMeetingAction(
    meetingId: string
): Promise<{ admission?: string; error?: string }> {
    const user = await requirePermission("chat.use");
    if (!(await can(user.id, "chat.call"))) return { error: NO_CALLS };
    const off = await calls.callsUnavailable();
    if (off) return { error: off };

    const result = await guard(() =>
        meetings.joinMeeting({ id: user.id, name: user.name }, String(meetingId))
    );
    return result.error ? { error: result.error } : { admission: result.value!.admission };
}

const inviteMeetingSchema = z
    .object({
        meetingId: z.string().uuid(),
        userIds: z.array(z.string().uuid()).max(MOST_INVITED).default([]),
        emails: z.array(inviteEmailSchema).max(MOST_EMAILS).default([])
    })
    .refine((input) => input.userIds.length + input.emails.length > 0);

/**
 * Convene people who have accounts.
 *
 * They are told through the bell rather than by their telephone ringing. A
 * meeting is usually for later - that is what distinguishes it from a call - and
 * ringing somebody about a room at four o'clock is the wrong instrument. What
 * they get is an alert that names the meeting and leads to it, and a row on
 * their own list.
 */
export async function inviteToMeetingAction(
    input: unknown
): Promise<{ invited?: number; error?: string }> {
    const user = await requirePermission("chat.use");
    const parsed = inviteMeetingSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.pickToInvite") };

    const { meetingId, userIds, emails } = parsed.data;
    // Addresses first: a meeting for accounts only refuses them, and that
    // refusal should come before anybody has been alerted.
    if (emails.length > 0) {
        const recorded = await guard(() =>
            meetings.inviteEmailsToMeeting({ id: user.id }, meetingId, emails)
        );
        if (recorded.error) return { error: recorded.error };
    }
    if (userIds.length === 0) return { invited: 0 };

    const result = await guard(() => meetings.inviteToMeeting({ id: user.id }, meetingId, userIds));
    if (result.error || !result.value)
        return { error: result.error ?? (await getTranslations("chat"))("errors.didNotWork") };

    await tellInvited(user.name, meetingId, result.value.title, result.value.invited);
    return { invited: result.value.invited.length };
}

const uninviteMeetingSchema = z.object({
    meetingId: z.string().uuid(),
    userId: z.string().uuid()
});

/** Take back somebody's invitation: off their list, and the meeting's page stops
 *  letting them in. The link, if they hold it, is the host's to shut. */
export async function uninviteFromMeetingAction(
    meetingId: string,
    userId: string
): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    const parsed = uninviteMeetingSchema.safeParse({ meetingId, userId });
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.didNotWork") };
    return guard(() =>
        meetings.uninviteFromMeeting({ id: user.id }, parsed.data.meetingId, parsed.data.userId)
    );
}

const uninviteEmailSchema = z.object({
    meetingId: z.string().uuid(),
    email: inviteEmailSchema
});

/** Take an address off a meeting's list. */
export async function uninviteEmailFromMeetingAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    const parsed = uninviteEmailSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.didNotWork") };
    return guard(() =>
        meetings.uninviteEmailFromMeeting({ id: user.id }, parsed.data.meetingId, parsed.data.email)
    );
}

const joinCodeSchema = z.object({
    meetingId: z.string().uuid(),
    /** True draws a new code, replacing any there was; false takes it away. */
    on: z.boolean()
});

/** Draw a new join code for a meeting, or remove its code. The old code stops
 *  working the moment this answers. */
export async function setJoinCodeAction(
    input: unknown
): Promise<{ joinCode?: string | null; error?: string }> {
    const user = await requirePermission("chat.use");
    const parsed = joinCodeSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.didNotWork") };
    const result = await guard(() =>
        meetings.setJoinCode({ id: user.id }, parsed.data.meetingId, parsed.data.on)
    );
    return result.error ? { error: result.error } : { joinCode: result.value ?? null };
}

const meetingOptionsSchema = z.object({
    meetingId: z.string().uuid(),
    title: z.string().trim().min(1).max(MAX_MEETING_TITLE).optional(),
    scheduledAt: z.string().datetime().nullish(),
    approveGuests: z.boolean().optional(),
    requireAccount: z.boolean().optional()
});

export async function setMeetingOptionsAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    const parsed = meetingOptionsSchema.safeParse(input);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notSaved") };

    const { meetingId, scheduledAt, ...rest } = parsed.data;
    return guard(() =>
        meetings.setMeetingOptions({ id: user.id }, meetingId, {
            ...rest,
            // Undefined means "leave it alone" and null means "take the time
            // off it", which are different things and both have to be sayable.
            ...(scheduledAt === undefined
                ? {}
                : { scheduledAt: scheduledAt === null ? null : new Date(scheduledAt) })
        })
    );
}

/** Hand the meeting to somebody else in it. */
export async function transferHostAction(
    meetingId: string,
    participantId: string
): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    return guard(() =>
        meetings.transferHost({ id: user.id }, String(meetingId), String(participantId))
    );
}

/**
 * Show somebody out of a meeting.
 *
 * The seat is refused here, and the media server is told to drop the
 * connection too: the seat is only what Polaris believes, and a browser that
 * ignores the roster would otherwise keep hearing and sending (VULN-0039). When
 * the media server does not confirm it, the host is told so rather than shown a
 * removal that has not happened yet.
 */
export async function removeFromMeetingAction(
    meetingId: string,
    participantId: string
): Promise<{ error?: string; warning?: string }> {
    const user = await requirePermission("chat.use");
    const removed = await guard(() =>
        meetings.removeFromMeeting({ id: user.id }, String(meetingId), String(participantId))
    );
    if (removed.error) return { error: removed.error };
    const enforced = await calls.applyToSeat(String(meetingId), String(participantId), {
        kind: "remove"
    });
    return enforced ? {} : { warning: moderation.REMOVAL_NOT_ENFORCED };
}

/** End a meeting for everybody, and shut its link. */
export async function endMeetingAction(meetingId: string): Promise<{ error?: string }> {
    const user = await requirePermission("chat.use");
    return guard(() => meetings.endMeeting({ id: user.id }, String(meetingId)));
}

// ---------------------------------------------------------------------------
// The room's own chat
// ---------------------------------------------------------------------------

/**
 * Say something to the room, and read what it has said.
 *
 * Both are proved by a seat rather than by a session, like everything else on
 * this side of the file: half the people in a meeting have no account, and the
 * chat inside a call is exactly the place they need to be able to drop a link.
 */
export async function sayInMeetingAction(
    meetingId: string,
    body: string
): Promise<{ error?: string }> {
    const seat = await resolveSeat(String(meetingId));
    if (!seat) return { error: (await getTranslations("chat"))("errors.youAreNotInMeeting") };
    return guard(() => room.sayInMeeting(seat, String(body ?? "")));
}

export async function saidInMeetingAction(
    meetingId: string
): Promise<{ lines?: readonly room.MeetingLine[]; error?: string }> {
    const seat = await resolveSeat(String(meetingId));
    if (!seat) return { lines: [] };
    const result = await guard(() => room.saidInMeeting(seat));
    return result.error ? { error: result.error } : { lines: result.value ?? [] };
}

const pollSchema = z.object({
    meetingId: z.string().uuid(),
    question: z.string().trim().min(1).max(MAX_MEETING_LINE),
    options: z.array(z.string()).min(2).max(room.MAX_POLL_OPTIONS),
    multiple: z.boolean().optional(),
    hideResults: z.boolean().optional()
});

/** Ask the room a question. Anybody in it, not only the host: a call is a
 *  conversation, and whoever needs to know which of three dates suits everybody
 *  is whoever is asking. */
export async function pollInMeetingAction(input: unknown): Promise<{ error?: string }> {
    const parsed = pollSchema.safeParse(input);
    if (!parsed.success)
        return {
            error:
                parsed.error.issues[0]?.message ??
                (await getTranslations("chat"))("errors.notAsked")
        };

    const seat = await resolveSeat(parsed.data.meetingId);
    if (!seat) return { error: (await getTranslations("chat"))("errors.youAreNotInMeeting") };
    const { question, options, multiple, hideResults } = parsed.data;
    return guard(() => room.pollInMeeting(seat, { question, options, multiple, hideResults }));
}

/** Pick an answer, or take the pick back by pressing it again. */
export async function voteInMeetingAction(
    meetingId: string,
    optionId: string
): Promise<{ error?: string }> {
    const seat = await resolveSeat(String(meetingId));
    if (!seat) return { error: (await getTranslations("chat"))("errors.youAreNotInMeeting") };
    return guard(() => room.voteInMeeting(seat, String(optionId ?? "")));
}

/** Stop taking answers. */
export async function closePollInMeetingAction(
    meetingId: string,
    messageId: string
): Promise<{ error?: string }> {
    const seat = await resolveSeat(String(meetingId));
    if (!seat) return { error: (await getTranslations("chat"))("errors.youAreNotInMeeting") };
    return guard(() => room.closePollInMeeting(seat, String(messageId ?? "")));
}

/**
 * Who @ offers inside a call.
 *
 * The people in the room, and only them. The editor's usual source asks who this
 * account shares work with, which is the wrong question here twice over: half a
 * meeting is guests who share nothing, and a guest doing the asking has no
 * account for it to ask about. Proved by a seat like everything else on this
 * side of the file.
 *
 * A guest is offered by name and cannot be addressed - there is no account
 * behind them to point a chip at - so only the seats with an account come back.
 */
export async function mentionsInMeetingAction(
    meetingId: string,
    query: string
): Promise<{ results: { kind: "user"; id: string; label: string }[] }> {
    const seat = await resolveSeat(String(meetingId));
    if (!seat || seat.admission !== "admitted") return { results: [] };

    const wanted = String(query ?? "")
        .trim()
        .toLowerCase();
    const people = await meetings.readMeeting(seat);
    const results = (people?.participants ?? [])
        .filter((person) => person.admission === "admitted" && person.userId !== null)
        .filter((person) => !wanted || person.name.toLowerCase().includes(wanted))
        .slice(0, 10)
        .map((person) => ({ kind: "user" as const, id: person.userId!, label: person.name }));
    // One seat per person in a call, but a rejoin makes a second row, so the
    // same account can appear twice in a roster that has not been swept yet.
    const seen = new Set<string>();
    return {
        results: results.filter((entry) =>
            seen.has(entry.id) ? false : (seen.add(entry.id), true)
        )
    };
}
