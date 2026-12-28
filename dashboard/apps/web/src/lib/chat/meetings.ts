/**
 * Calls.
 *
 * The media never touches this process. It goes to the call server the stack
 * runs beside it, which is the piece that makes a call between two houses
 * possible at all; what this module does is hold the list of who is in the room
 * and decide who is allowed in. Where that server is and how a browser is let
 * through its door is `call-server.ts`.
 *
 * Two ways in, and they are deliberately different:
 *
 *   - An account, which reaches a call the same way it reaches the conversation
 *     the call is in. There is no separate call permission: if you can read the
 *     channel, you can join the call in it.
 *   - A guest link, which is a per-meeting token that an account holder chose to
 *     create. It grants exactly one room and only while that room is running,
 *     and by default it puts the holder in a lobby until somebody inside admits
 *     them - a link that can be forwarded is a link that will be.
 */

import * as core from "@polaris/core";
import { randomBytes, randomInt } from "node:crypto";
import { blockersOf } from "@/lib/blocks";
import { MOST_SEATED_NAMED, callersMet, missedCallerOf, whoMissedTheCall } from "./missed-call";
import { prisma, type Prisma } from "@polaris/db";
import { discardMeetingChat } from "./meeting-files";
import { notify } from "@/lib/notifications/dispatch";
import { postNotice, postNoticeBody } from "./notices";
import { publishMeetingEvent } from "./meeting-events";
import { publishChatChange, type CallState, type CallGroup } from "./live";
import { announcesCalls, callEndedBody } from "./notice-text";
import { UNRESTRICTED, type SeatRestriction } from "./voice-moderation";
import { MAX_MEETING_TITLE, MAX_SCHEDULE_AHEAD_MS } from "./meeting-limits";
import {
    mayManageMeeting,
    meetingListOrder,
    meetingListWhere,
    type MeetingListQuery
} from "./meeting-list";
import {
    JOIN_CODE_ALPHABET,
    JOIN_CODE_LENGTH,
    MOST_EMAILS,
    inviteRefusal
} from "./meeting-invites";
import { getIntegrationSecret, getIntegrationState } from "@/lib/integration-service";
import { chatAlertShelf } from "./isolation";
import { chatWordsFor } from "./text";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import {
    ChatAccessError,
    channelAccess,
    requireChannel,
    type ChatActor,
    type ChatErrorText
} from "./access";

/** How many browsers one call holds.
 *
 *  It was eight while every browser sent its video straight to every other
 *  one - eight people was fifty-six streams. Calls go through the media server
 *  now, which takes one stream from each browser and hands each one only what it
 *  is showing, so the room is no longer what runs out first. This is the same
 *  ceiling a voice channel's own limit goes up to, so a limit somebody sets can
 *  always be filled. */
export const MAX_IN_CALL = core.MAX_VOICE_USER_LIMIT;

/** How long a participant may go quiet before they are treated as gone. Their
 *  browser refreshes this while the call is on screen; a closed laptop stops. */
export const PARTICIPANT_TTL_MS = 30_000;

/**
 * How long a browser may go quiet before its seat is closed for good.
 *
 * Longer than `PARTICIPANT_TTL_MS` on purpose. That one only hides a quiet seat
 * from the rail and the lists, and the seat comes back by itself with the next
 * beat. Closing it is what ends a call for the person in it, and a dashboard
 * that is away for a while - an update rolling over, a backup holding the
 * process for twenty seconds, the database restarting - makes every browser
 * quiet at once without anybody having left. 120 s rides out a minute and a
 * half of that, with the beat every 10 s still landing well inside it.
 */
export const SWEEP_AFTER_MS = 120_000;

/**
 * How long somebody may sit in a one-to-one call on their own before it ends
 * itself.
 *
 * A call nobody answered, or one the other person walked out of, otherwise runs
 * until the tab is closed - holding a camera light on, a connection open and a
 * guest link live. Two minutes: long enough that stepping away to answer the
 * door does not end it, and short enough that being left alone on a line reads
 * as the call being over rather than as a room to keep sitting in.
 *
 * Only in a direct message. A channel call is a room people drop into, and the
 * first person to arrive being thrown out for being early is exactly wrong.
 */
export const ALONE_TTL_MS = 2 * 60_000;

export interface MeetingParticipantView {
    readonly id: string;
    readonly userId: string | null;
    readonly name: string;
    readonly admission: "admitted" | "waiting" | "denied";
    readonly guest: boolean;
    readonly joinedAt: string;
    /** Whether a moderator muted them. Enforced by the media server; this is
     *  what the screens draw it from. */
    readonly serverMuted: boolean;
    /** Whether a moderator deafened them. */
    readonly serverDeafened: boolean;
    /** In a stage's audience: listening, and speaking only once invited. */
    readonly audience?: boolean;
}

export interface MeetingView {
    readonly id: string;
    readonly channelId: string | null;
    readonly hostId: string;
    readonly title: string;
    readonly startedAt: string;
    readonly ended: boolean;
    /** The link for people with no account, or null when the host did not open
     *  one. Only ever handed to somebody who is already in the call. */
    readonly guestToken: string | null;
    readonly approveGuests: boolean;
    /** Whether the link only lets somebody in once they have signed in. */
    readonly requireAccount: boolean;
    /** When it was meant to happen, for a meeting somebody put in the diary.
     *  Null for a call that started when a button was pressed. */
    readonly scheduledAt: string | null;
    /** Whether this is a room of its own rather than a conversation's call.
     *  What can be done to it differs - a conversation's call has no host to
     *  hand over and no door to lock. */
    readonly standalone: boolean;
    /** A stage's call: speakers and an audience, moved between by a moderator. */
    readonly stage?: boolean;
    /** Whether the reader may mute, deafen and disconnect the people in it:
     *  whoever may moderate the conversation the call belongs to. Never true of
     *  a meeting of its own, whose host has their own ways to show somebody
     *  out, nor of anybody who has not been let in. */
    readonly mayModerate: boolean;
    readonly participants: readonly MeetingParticipantView[];
}

/** A meeting on somebody's list, before they are in it. */
export interface MeetingSummary {
    readonly id: string;
    readonly title: string;
    readonly hostId: string;
    readonly hostName: string;
    readonly scheduledAt: string | null;
    readonly startedAt: string;
    /** How many people are in the room right now. Zero for one that has not
     *  started, which is most of a list of things happening later. */
    readonly present: number;
    /** Who those are, with their microphone and headphones, in the order they
     *  arrived. A guest who came on the link has a name and no account. */
    readonly people: readonly VoicePresence[];
    /** The link to hand out, and only ever to the host: it is the credential,
     *  and everybody else on this list was invited by name. */
    readonly guestToken: string | null;
    readonly requireAccount: boolean;
    readonly approveGuests: boolean;
    readonly mine: boolean;
    /** Who has been convened, so the host can see who they asked. */
    readonly invited: readonly { readonly id: string; readonly name: string }[];
    /** The addresses the host asked, and only ever to the host, like the link. */
    readonly invitedEmails: readonly string[];
    /** The code typed at /m, to the host alone for the same reason as the link. */
    readonly joinCode: string | null;
}

/** Who this browser is in a call: its own participant row. */
export interface MeetingSeat {
    readonly meetingId: string;
    readonly participantId: string;
    /** Set only for a guest, and only on the join that minted it. */
    readonly guestKey?: string;
    readonly admission: "admitted" | "waiting" | "denied";
    /** Whether taking this seat rang somebody: a one-to-one or a group whose
     *  call it started. Drives the tone the caller hears while it rings. */
    readonly rang?: boolean;
}

/**
 * The licensed noise filter this instance was given, if any.
 *
 * Polaris ships two free models and neither costs anybody anything. This is for
 * the operator who has paid for a better one - Krisp being the one people ask
 * for, because it is what Discord runs - and it is a URL and a token rather than
 * an integration with that vendor: their build is theirs to host, and nothing
 * here knows or cares whose model it is.
 *
 * Both halves end up in a browser, which is unavoidable for something that
 * filters a microphone, so this is only ever answered to somebody sitting in a
 * call.
 */
export async function licensedFilter(): Promise<{ moduleUrl: string; token: string } | null> {
    const state = await getIntegrationState(LICENSED_FILTER).catch(() => null);
    if (!state?.enabled) return null;

    const moduleUrl = typeof state.config.moduleUrl === "string" ? state.config.moduleUrl : "";
    if (!moduleUrl) return null;

    const token = (await getIntegrationSecret(LICENSED_FILTER).catch(() => null)) ?? "";
    return { moduleUrl, token };
}

/** The integration slug behind `licensedFilter`. */
export const LICENSED_FILTER = "krisp";

/**
 * Start a call in a conversation, or join the one already running in it.
 *
 * One live call per conversation, always. Two people pressing the button at the
 * same moment mean one call with both of them in it, not two rooms with one
 * person each staring at nothing - which a check followed by a create cannot
 * promise on its own, so `liveKey` carries the conversation while the call runs
 * and the database refuses the second one.
 */
export async function startOrJoin(
    actor: ChatActor & { name: string },
    channelId: string
): Promise<MeetingSeat> {
    const access = await requireChannel(actor, channelId);
    let { meetingId, created } = await liveMeetingId(actor, channelId);
    // Swept first, and this is the line the whole thing turned on: a browser
    // that was closed mid-call leaves its seat behind, and a room with a seat
    // in it is not empty. So the next call into that conversation announced
    // itself as somebody *joining* an existing call - and nobody's telephone
    // rang, once, ever again, for as long as the abandoned seat sat there.
    await sweep(meetingId);
    // Asked before the seat is taken, so "was anybody already here" is a
    // question about the room rather than about the room plus the person now
    // walking into it. An empty room is a call starting, which is what makes
    // everybody else's browser ring; an occupied one is somebody joining.
    let wasEmpty = (await admittedCount(meetingId)) === 0;
    // A call nobody is really in any more is over, not one to walk back into:
    // reused, it would ring with no start line, and its ending would be timed
    // from, and credited to, whoever rang the abandoned one.
    if (wasEmpty && !created) {
        await closeMeeting(meetingId);
        ({ meetingId, created } = await liveMeetingId(actor, channelId));
        wasEmpty = (await admittedCount(meetingId)) === 0;
    }
    const seat = await seatFor(meetingId, actor.id, actor.name, {
        admission: "admitted",
        pastLimit: access.mayModerate
    });
    await answerMissedCalls(actor.id, channelId);
    await announceCall(meetingId, wasEmpty ? "ringing" : "moved", actor.id, actor.name);
    // Written by whoever created the call and nobody else: two people pressing
    // call at the same moment make one call, and must make one line.
    if (created && announcesCalls(access.kind)) {
        await postNotice(channelId, "callStarted", { subjectId: actor.id });
    }
    return { ...seat, rang: wasEmpty && announcesCalls(access.kind) };
}

/**
 * Who is in the conversation a call lives in, for somebody who is in it too.
 *
 * The people `inviteToCall` rings without adding anybody - they are already
 * there - so a picker can offer them on the same terms the server takes them.
 */
export async function callConversationMembers(
    actor: ChatActor,
    meetingId: string
): Promise<Set<string>> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { channelId: true }
    });
    if (!meeting?.channelId) return new Set();
    await requireChannel(actor, meeting.channelId);
    const rows = await prisma.chatChannelMember.findMany({
        where: { channelId: meeting.channelId },
        select: { userId: true }
    });
    return new Set(rows.map((row) => row.userId));
}

/**
 * Bring somebody else into a call that is already running.
 *
 * In a group or a channel this is what it sounds like: they are added to the
 * conversation if they are not in it, and their telephone rings. Only theirs -
 * a group of ten whose members already decided not to join this call must not
 * ring again every time somebody is invited.
 *
 * In a one-to-one it cannot stay where it is. A direct message is between the
 * two people it is keyed by; a third person in it is a different conversation,
 * which is why every messenger answers this the same way. So a group is made
 * with the people who were talking and the people being brought in, the call
 * moves into it, and the person who was already on the line follows - their
 * browser is told where it went rather than left in a room that quietly empties.
 *
 * @returns the call to be in now, which is the same one unless it moved.
 */
export async function inviteToCall(
    actor: ChatActor & { name: string },
    meetingId: string,
    userIds: readonly string[],
    /** Adding people to a conversation, which this needs and which lives next
     *  door. Passed in rather than imported: `chat-service` already imports this
     *  module's neighbors, and a cycle between the two is the one thing that
     *  would make either untestable. */
    addMembers: (channelId: string, userIds: readonly string[]) => Promise<void>,
    /** Opening the group the call moves into. Same reason. `kept` is who was
     *  already in the conversation, who are not being added by anybody. */
    openGroup: (userIds: readonly string[], kept: readonly string[]) => Promise<string>
): Promise<{ meetingId: string; channelId: string; moved: boolean }> {
    const wanted = [...new Set(userIds)].filter((id) => id !== actor.id);
    if (wanted.length === 0) throw new ChatAccessError({ key: "errors.pickSomebodyToAdd" });

    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { channelId: true, endedAt: true }
    });
    if (!meeting?.channelId || meeting.endedAt)
        throw new ChatAccessError({ key: "errors.callEnded" });
    const from = meeting.channelId;
    await requireChannel(actor, from);

    const channel = await prisma.chatChannel.findUnique({
        where: { id: from },
        select: { kind: true, members: { select: { userId: true } } }
    });
    if (!channel) throw new ChatAccessError({ key: "errors.callEnded" });

    if (channel.kind !== "dm") {
        // Only the people who are not in the conversation already. Everybody
        // picked here is being brought into the CALL, and most of them are
        // usually in the room it belongs to - asking to add those would be
        // refused in a group whose owner keeps adding people to themselves, and
        // then the telephone would never ring for anybody.
        const inside = new Set(channel.members.map((row) => row.userId));
        const newcomers = wanted.filter((userId) => !inside.has(userId));
        if (newcomers.length > 0) await addMembers(from, newcomers);
        // Rung, and rung at the people being brought in. `startOrJoin` decides
        // between ringing and moving from whether the room was empty, which is
        // the right question for somebody walking in and the wrong one here:
        // the room is not empty, and these are exactly the people who should
        // hear a telephone.
        await ring(meetingId, from, actor, wanted);
        return { meetingId, channelId: from, moved: false };
    }

    // The two who were talking, plus whoever is being brought in. Taken from the
    // conversation rather than from the call: somebody who stepped out a minute
    // ago is still part of it, and a group that left them behind would be a
    // second conversation nobody asked for.
    const talking = channel.members.map((row) => row.userId);
    const everyone = [...new Set([...talking, ...wanted])];
    const groupId = await openGroup(
        everyone.filter((id) => id !== actor.id),
        talking
    );

    const seat = await startOrJoin(actor, groupId);
    // The person still sitting in the old room, told where it went. Their own
    // browser does the moving; nothing here can take a microphone from them.
    publishChatChange({
        channelId: from,
        kind: "call",
        actorId: actor.id,
        actorName: actor.name,
        call: { meetingId, state: "moved", count: await admittedCount(meetingId) },
        movedTo: { meetingId: seat.meetingId, channelId: groupId }
    });
    await ring(seat.meetingId, groupId, actor, wanted);
    return { meetingId: seat.meetingId, channelId: groupId, moved: true };
}

/**
 * Ring exactly these people about this call.
 *
 * Anybody who has blocked the caller is left out, and a ring with nobody left to
 * hear it is not published at all. A telephone is the loudest thing one account
 * can do to another, so it is the last place a block may be walked around - and
 * this is where being brought into a call by a third person is caught, which
 * every other check on the way here would have missed.
 */
async function ring(
    meetingId: string,
    channelId: string,
    actor: ChatActor & { name: string },
    audience: readonly string[]
): Promise<void> {
    const shut = await blockersOf(actor.id, audience);
    const heard = audience.filter((userId) => !shut.has(userId));
    if (heard.length === 0) return;

    const group = await callGroupOf(channelId);
    publishChatChange({
        channelId,
        kind: "call",
        actorId: actor.id,
        actorName: actor.name,
        audience: heard,
        call: {
            meetingId,
            state: "ringing",
            count: await admittedCount(meetingId),
            ...(group ? { group } : {})
        }
    });
    // An iPhone with the app closed hears it only through Apple; fired and
    // left, so a slow push never holds up the ring everybody else sees.
    void import("@/lib/mobile/voip-push").then((push) =>
        push.ringIphones(heard, { channelId, meetingId, caller: actor.name })
    );
}

/**
 * The group a call rings in, for the card that says who is calling.
 *
 * "Ana is calling" is a complete sentence for a one-to-one and half of one for a
 * group: answering puts you in front of everybody in it, and which everybody is
 * the other thing somebody decides on. Null for anything that is not a group.
 */
async function callGroupOf(channelId: string): Promise<CallGroup | null> {
    let channel: { kind: string; name: string | null; _count: { members: number } } | null;
    try {
        channel = await prisma.chatChannel.findUnique({
            where: { id: channelId },
            select: { kind: true, name: true, _count: { select: { members: true } } }
        });
    } catch {
        // A ring without a place is still a ring; never lose it over this.
        return null;
    }
    if (channel?.kind !== "group") return null;
    return { name: channel.name?.trim() || null, size: channel._count?.members ?? 0 };
}

/** Join a call by id, as an account. The conversation it is in decides. */
export async function join(
    actor: ChatActor & { name: string },
    meetingId: string
): Promise<MeetingSeat> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { channelId: true, endedAt: true }
    });
    if (!meeting || meeting.endedAt) throw new ChatAccessError({ key: "errors.callEnded" });
    if (!meeting.channelId) throw new ChatAccessError({ key: "errors.callEnded" });
    const access = await requireChannel(actor, meeting.channelId);

    const seat = await seatFor(meetingId, actor.id, actor.name, {
        admission: "admitted",
        pastLimit: access.mayModerate
    });
    await answerMissedCalls(actor.id, meeting.channelId);
    await announceCall(meetingId, "moved", actor.id, actor.name);
    return seat;
}

/**
 * Take back the seat a browser still in the call had closed under it - a
 * reload whose departure landed after the new page joined, a sweep while the
 * machine slept - or null when it may not.
 *
 * The same row is reopened rather than a new one added: the browser is still on
 * the media server under that row's id, and a second id would leave a
 * moderator's mute or disconnect aimed at nobody. Never a seat a moderator
 * showed out, or one a host removed, and every rule a join asks about who may be
 * in the room is asked again.
 */
export async function retakeSeat(
    actor: ChatActor & { name: string },
    meetingId: string
): Promise<MeetingSeat | null> {
    const open = await seatForUser(actor.id, meetingId);
    if (open) return open;
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { channelId: true, endedAt: true }
    });
    if (!meeting || meeting.endedAt) return null;
    const last = await prisma.meetingParticipant.findFirst({
        where: { meetingId, userId: actor.id },
        orderBy: { joinedAt: "desc" },
        select: { id: true, admission: true, shownOut: true }
    });
    if (!last || last.admission !== "admitted" || last.shownOut) return null;

    let pastLimit = false;
    if (meeting.channelId) {
        pastLimit = (await requireChannel(actor, meeting.channelId)).mayModerate;
    } else {
        const removed = await prisma.meetingParticipant.findFirst({
            where: { meetingId, userId: actor.id, admission: "denied" },
            select: { id: true }
        });
        if (removed) return null;
    }
    await requireRoom(meetingId, pastLimit);

    const reopened = await prisma.meetingParticipant.updateMany({
        where: {
            id: last.id,
            leftAt: { not: null },
            admission: "admitted",
            shownOut: false,
            meeting: { endedAt: null }
        },
        data: { leftAt: null, lastSeenAt: new Date() }
    });
    if (!reopened.count) return seatForUser(actor.id, meetingId);
    publishMeetingEvent({ meetingId, kind: "roster" });
    if (meeting.channelId) await announceCall(meetingId, "moved", actor.id, actor.name);
    return { meetingId, participantId: last.id, admission: "admitted" };
}

/** Where a missed-call alert about a conversation leads. */
export function missedCallHref(channelId: string): string {
    return `/chat/c/${channelId}`;
}

/**
 * Take a person's missed-call alerts about a conversation off the bell once they
 * are in a call there - calling back, joining, or picking up a later call.
 *
 * Read on every device from the bell's own feed, so the phone that missed the
 * call agrees with the desk that returned it. Never fails the join it rides on.
 */
export async function answerMissedCalls(userId: string, channelId: string): Promise<void> {
    try {
        await prisma.notification.updateMany({
            where: {
                userId,
                type: "chat.callMissed",
                href: missedCallHref(channelId),
                readAt: null
            },
            data: { readAt: new Date() }
        });
    } catch (error) {
        console.error("polaris: could not clear a missed call:", error);
    }
}

/** The most unread missed-call alerts one seating reads. A handful is the real
 *  case; the bound is what keeps a strange account from making it a scan. */
const MOST_MISSED_READ = 200;

/**
 * Take missed-call alerts off the bell for everybody seated in a call whose
 * caller is seated with them: two people talking have answered each other's
 * missed calls, in whichever conversation the call happens to be.
 *
 * Rows written before the caller was recorded carry nothing to match and are
 * left to the conversation rule above. Never fails the join it rides on.
 */
async function answerMissedCallsAmong(seated: readonly string[]): Promise<void> {
    if (seated.length < 2) return;
    try {
        const rows = await prisma.notification.findMany({
            where: {
                userId: { in: [...seated] },
                type: "chat.callMissed",
                readAt: null,
                metadata: { not: null }
            },
            select: { id: true, userId: true, metadata: true },
            take: MOST_MISSED_READ
        });
        const answered = rows
            .filter((row) => {
                const callerId = missedCallerOf(row.metadata);
                return callerId !== null && callersMet(seated, row.userId).includes(callerId);
            })
            .map((row) => row.id);
        if (answered.length === 0) return;
        await prisma.notification.updateMany({
            where: { id: { in: answered }, readAt: null },
            data: { readAt: new Date() }
        });
    } catch (error) {
        console.error("polaris: could not clear missed calls between callers:", error);
    }
}

/** The accounts seated in a call, or null once there are too many to name. */
async function seatedAccounts(meetingId: string): Promise<string[] | null> {
    const rows = await prisma.meetingParticipant.findMany({
        where: { meetingId, leftAt: null, admission: "admitted", userId: { not: null } },
        select: { userId: true },
        take: MOST_SEATED_NAMED + 1
    });
    const ids = [
        ...new Set(rows.map((row) => row.userId).filter((id): id is string => Boolean(id)))
    ];
    return ids.length > MOST_SEATED_NAMED ? null : ids;
}

/**
 * Join on a guest link.
 *
 * The token is the whole credential, so what it grants is deliberately small:
 * one room, while it runs, under a name the guest typed. With approval on - the
 * default - the seat starts in the lobby and no signaling reaches it until
 * somebody inside admits them.
 */
/** Said to somebody on a link into a meeting whose host asked for accounts. It
 *  is an instruction rather than a refusal: there is a way in, and this is it. */
export const SIGN_IN_FIRST: ChatErrorText = { key: "errors.meetingSignInFirst" };

export async function joinAsGuest(token: string, name: string): Promise<MeetingSeat> {
    const meeting = await prisma.meeting.findUnique({
        where: { guestToken: token },
        select: { id: true, endedAt: true, approveGuests: true, requireAccount: true }
    });
    if (!meeting || meeting.endedAt) throw new ChatAccessError({ key: "errors.callEnded" });
    // The host asked for people to be signed in. The link still names the
    // meeting - it is how somebody knows what they are signing in for - and this
    // is the only way through it.
    if (meeting.requireAccount) throw new ChatAccessError(SIGN_IN_FIRST);
    await requireRoom(meeting.id);

    const guestKey = randomBytes(32).toString("base64url");
    const participant = await prisma.meetingParticipant.create({
        data: {
            meetingId: meeting.id,
            userId: null,
            name,
            guestKey,
            admission: meeting.approveGuests ? "waiting" : "admitted"
        },
        select: { id: true, admission: true }
    });

    publishMeetingEvent({ meetingId: meeting.id, kind: "roster" });
    return {
        meetingId: meeting.id,
        participantId: participant.id,
        guestKey,
        admission: participant.admission as MeetingSeat["admission"]
    };
}

/** Let somebody in, or turn them away. Anybody already in the call may do it -
 *  a lobby only one person can open is a lobby that strands people whenever that
 *  person is the one who stepped out. Anybody *in* the call: a seat at the door
 *  is not a seat in the room, or the lobby would be a formality a forwarded link
 *  walks straight past. */
export async function decideAdmission(
    seat: { meetingId: string; participantId: string },
    targetId: string,
    admitted: boolean
): Promise<void> {
    const seated = await requireSeated(seat);
    if (seated.admission !== "admitted") {
        throw new ChatAccessError({ key: "errors.stillInLobby" });
    }
    if (admitted) await requireRoom(seat.meetingId);

    await prisma.meetingParticipant.updateMany({
        where: { id: targetId, meetingId: seat.meetingId, admission: "waiting" },
        data: { admission: admitted ? "admitted" : "denied" }
    });
    publishMeetingEvent({ meetingId: seat.meetingId, kind: "roster" });
}

/**
 * Still here. Called on a heartbeat from the browser showing the call.
 *
 * The heartbeat is also where a lone call is closed, and deliberately: the
 * person sitting on their own is the one whose browser is beating, so the room
 * they are alone in is shut by the only party still paying for it. Nowhere that
 * somebody *joins* runs that check, or a call the host has been waiting in would
 * end in the instant the other person arrives.
 */
export async function keepSeat(
    seat: { meetingId: string; participantId: string },
    voice?: VoiceState
): Promise<void> {
    await prisma.meetingParticipant.updateMany({
        where: { id: seat.participantId, meetingId: seat.meetingId, leftAt: null },
        data: { lastSeenAt: new Date() }
    });
    if (voice) await setVoiceState(seat, voice);
    await endIfAlone(seat.meetingId);
}

/** Whether somebody in a call can be heard, whether they can hear, and whether
 *  they are sharing a screen. `streaming` is absent from a tab older than it,
 *  which leaves whatever the seat last said. */
export interface VoiceState {
    readonly muted: boolean;
    readonly deafened: boolean;
    readonly streaming?: boolean;
}

/**
 * Record what somebody's own controls say, and tell the conversation when it
 * changed.
 *
 * The people inside the call learn it from the media server. The people outside
 * are never connected to it, so this row is the only place they can read it from
 * - and a heartbeat that repeats the same answer is written but not announced.
 */
async function setVoiceState(
    seat: { meetingId: string; participantId: string },
    voice: VoiceState
): Promise<void> {
    const said = {
        muted: voice.muted,
        deafened: voice.deafened,
        ...(voice.streaming === undefined ? {} : { streaming: voice.streaming })
    };
    const changed = await prisma.meetingParticipant.updateMany({
        where: {
            id: seat.participantId,
            meetingId: seat.meetingId,
            leftAt: null,
            NOT: said
        },
        data: said
    });
    if (changed.count > 0) await announceCall(seat.meetingId, "moved", "", undefined, true);
}

/**
 * A call this account is in, somewhere that is not here.
 *
 * An account holds one seat in a call - a second device reuses the same
 * participant row, because a person is one person in a room - so signing in on a
 * phone while a call is running on a desk does not put anybody in two rooms. It
 * put two browsers on one seat, silently, both holding a microphone open, and
 * neither with any way to find out about the other. What the reader saw was a
 * phone that said nothing and a call on the computer that behaved strangely.
 *
 * So the phone asks this on the way in, and offers to take the call over.
 *
 * Freshness is the whole of the test. A seat is left behind by any browser that
 * was closed rather than hung up, and offering to move a call that ended
 * yesterday is worse than offering nothing - so a seat that has not checked in
 * within the sweep window is not a call anybody is in.
 */
export interface CallElsewhere {
    readonly meetingId: string;
    readonly channelId: string;
    readonly participantId: string;
    /** What to call it on the card and, once it is moved, in the bar. Named
     *  here because the browser asking has no conversation on screen to read it
     *  off - it may be anywhere in Polaris, or freshly signed in. */
    readonly title: string;
}

export async function callElsewhere(userId: string): Promise<CallElsewhere | null> {
    const seat = await prisma.meetingParticipant.findFirst({
        where: {
            userId,
            admission: "admitted",
            leftAt: null,
            lastSeenAt: { gte: new Date(Date.now() - PARTICIPANT_TTL_MS) },
            meeting: { endedAt: null }
        },
        orderBy: { lastSeenAt: "desc" },
        select: {
            id: true,
            meetingId: true,
            meeting: {
                select: {
                    channelId: true,
                    channel: {
                        select: {
                            kind: true,
                            name: true,
                            spaceId: true,
                            // Everybody but the person asking, which is what a
                            // one-to-one is called: it has no name of its own.
                            members: {
                                where: { userId: { not: userId } },
                                select: { user: { select: { name: true } } },
                                take: MAX_TITLE_NAMES
                            }
                        }
                    }
                }
            }
        }
    });
    const channel = seat?.meeting.channel;
    if (!seat?.meeting.channelId || !channel) return null;

    // Read by the person sitting in the call, in their own language.
    const words = await chatWordsFor(userId);
    const named = channel.spaceId
        ? channel.kind === "text"
            ? `#${channel.name}`
            : channel.name
        : channel.name ||
          channel.members.map((member) => member.user.name).join(", ") ||
          words("notices.justYou");

    return {
        meetingId: seat.meetingId,
        channelId: seat.meeting.channelId,
        participantId: seat.id,
        title: named || words("notices.call")
    };
}

/** How many people to name in a group's title. Past this it is a list nobody
 *  reads on a card the width of a phone. */
const MAX_TITLE_NAMES = 4;

/**
 * Say which browser is on the call now.
 *
 * A claim is about one seat, and it carries which one. That was the missing
 * half: it used to say only "this device has it", which every browser in the
 * room read as being addressed to them, and a device id nobody else could
 * recognize means everybody else concluded they had been replaced. The result
 * was that two people could not hold a call - the second to arrive ended the
 * first, whose rejoin then ended the second - and nothing on either screen
 * explained why the call kept dropping.
 *
 * With the seat on it the claim reaches only the browsers sitting in that seat,
 * which is the set it was always meant for: an account's other devices.
 *
 * Nothing is stored. The claim is only true until the next one, which is the
 * whole of what it has to be - and a column recording "the current device" would
 * be a fact about a browser session living in the call's row, outliving both.
 */
export function claimCall(meetingId: string, participantId: string, deviceId: string): void {
    publishMeetingEvent({ meetingId, kind: "claimed", participantId, deviceId });
}

/** Leave. The last one out ends the call, so a room is never left running with
 *  nobody in it and a live guest link pointing at it. */
export async function leave(seat: { meetingId: string; participantId: string }): Promise<void> {
    await prisma.meetingParticipant.updateMany({
        where: { id: seat.participantId, leftAt: null },
        data: { leftAt: new Date() }
    });
    await endIfEmpty(seat.meetingId);
    publishMeetingEvent({ meetingId: seat.meetingId, kind: "roster" });
    // Whoever is looking at the conversation without being in the call needs
    // the count beside the button to go down, which nothing else would tell
    // them: leaving posts no message either.
    await announceCall(seat.meetingId, "moved", "");
}

/** End it for everybody. Only the host. */
export async function end(actor: ChatActor, meetingId: string): Promise<void> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { hostId: true }
    });
    if (!meeting || meeting.hostId !== actor.id) {
        throw new ChatAccessError({ key: "errors.callEndStarterOnly" });
    }
    await closeMeeting(meetingId);
}

/**
 * Open, or close, the link for people with no account.
 *
 * Closing it mints nothing and revokes what was handed out, because the token is
 * the credential: a guest already in the room stays, and nobody else gets in on
 * that link again.
 */
export async function setGuestLink(
    actor: ChatActor,
    meetingId: string,
    open: boolean,
    approveGuests = true
): Promise<string | null> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { hostId: true, guestToken: true }
    });
    if (!meeting || meeting.hostId !== actor.id) {
        throw new ChatAccessError({ key: "errors.callShareStarterOnly" });
    }

    const token = open ? (meeting.guestToken ?? randomBytes(24).toString("base64url")) : null;
    await prisma.meeting.update({
        where: { id: meetingId },
        data: { guestToken: token, approveGuests }
    });
    return token;
}

/**
 * The call as the screen draws it. `seat` proves the reader is in it.
 *
 * Somebody in the lobby is *at* the call rather than in it, and gets back their
 * own admission and nothing else: not the roster, not the guest link, not who
 * else is here. The stream withholds the same things from the same seat, and a
 * screen that polls must not be the way around it.
 */
export async function readMeeting(seat: {
    meetingId: string;
    participantId: string;
}): Promise<MeetingView | null> {
    const seated = await requireSeated(seat);
    // Reading the call is a browser saying it is still there, which is the only
    // thing somebody waiting at the door does - without it they are swept out of
    // the lobby before anybody has had a chance to let them in.
    await keepSeat(seat);
    await sweep(seat.meetingId);

    if (seated.admission !== "admitted") {
        const meeting = await prisma.meeting.findUnique({
            where: { id: seat.meetingId },
            select: {
                id: true,
                title: true,
                startedAt: true,
                endedAt: true,
                channelId: true,
                scheduledAt: true
            }
        });
        if (!meeting) return null;
        return {
            id: meeting.id,
            channelId: null,
            hostId: "",
            title: meeting.title,
            startedAt: meeting.startedAt.toISOString(),
            ended: meeting.endedAt !== null,
            guestToken: null,
            approveGuests: true,
            requireAccount: false,
            scheduledAt: meeting.scheduledAt?.toISOString() ?? null,
            standalone: meeting.channelId === null,
            mayModerate: false,
            participants: [
                {
                    id: seated.id,
                    userId: seated.userId,
                    name: seated.name,
                    admission: seated.admission,
                    guest: seated.userId === null,
                    joinedAt: seated.joinedAt.toISOString(),
                    serverMuted: false,
                    serverDeafened: false
                }
            ]
        };
    }

    const meeting = await prisma.meeting.findUnique({
        where: { id: seat.meetingId },
        select: {
            id: true,
            channelId: true,
            hostId: true,
            title: true,
            startedAt: true,
            endedAt: true,
            guestToken: true,
            approveGuests: true,
            requireAccount: true,
            scheduledAt: true,
            channel: { select: { kind: true, stage: true } },
            participants: {
                where: { leftAt: null, admission: { not: "denied" } },
                orderBy: { joinedAt: "asc" },
                select: {
                    id: true,
                    userId: true,
                    name: true,
                    admission: true,
                    joinedAt: true,
                    serverMuted: true,
                    serverDeafened: true,
                    audience: true
                }
            }
        }
    });
    if (!meeting) return null;
    // Asked of the conversation, the same question every other moderation in it
    // asks. A guest has no standing in any conversation.
    const mayModerate =
        meeting.channelId && seated.userId
            ? ((await channelAccess({ id: seated.userId }, meeting.channelId))?.mayModerate ??
              false)
            : false;

    return {
        id: meeting.id,
        channelId: meeting.channelId,
        hostId: meeting.hostId,
        title: meeting.title,
        startedAt: meeting.startedAt.toISOString(),
        ended: meeting.endedAt !== null,
        guestToken: meeting.guestToken,
        approveGuests: meeting.approveGuests,
        requireAccount: meeting.requireAccount,
        scheduledAt: meeting.scheduledAt?.toISOString() ?? null,
        standalone: meeting.channelId === null,
        stage: meeting.channel?.kind === "voice" && meeting.channel.stage,
        mayModerate,
        participants: meeting.participants.map((row) => ({
            id: row.id,
            userId: row.userId,
            name: row.name,
            admission: row.admission as MeetingParticipantView["admission"],
            guest: row.userId === null,
            joinedAt: row.joinedAt.toISOString(),
            serverMuted: row.serverMuted,
            serverDeafened: row.serverDeafened,
            audience: row.audience
        }))
    };
}

/** The call running in a conversation, if there is one, so the header can say
 *  so without anybody having to join to find out. */
export async function liveIn(
    channelId: string
): Promise<{ id: string; count: number; people: VoicePresence[] } | null> {
    const meeting = await prisma.meeting.findFirst({
        where: { channelId, endedAt: null },
        select: { id: true }
    });
    if (!meeting) return null;
    await sweep(meeting.id);

    const people = await prisma.meetingParticipant.findMany({
        where: { meetingId: meeting.id, leftAt: null, admission: "admitted" },
        orderBy: { joinedAt: "asc" },
        select: PRESENCE_FIELDS
    });
    if (people.length === 0) {
        await closeMeeting(meeting.id);
        return null;
    }
    return { id: meeting.id, count: people.length, people };
}

/** Somebody sitting in a voice room, as the rail draws them. The seat and the
 *  account are both here: the seat is what makes the row unique, the account is
 *  whose face goes beside it, and a guest has only the first. */
export interface VoicePresence {
    readonly id: string;
    readonly name: string;
    readonly userId: string | null;
    readonly muted: boolean;
    readonly deafened: boolean;
    /** Sharing a screen - the LIVE mark somebody outside the call sees. */
    readonly streaming: boolean;
    /** What a moderator put on them, which their own controls cannot lift. */
    readonly serverMuted: boolean;
    readonly serverDeafened: boolean;
    /** In a stage's audience rather than among its speakers. */
    readonly audience?: boolean;
}

const PRESENCE_FIELDS = {
    id: true,
    name: true,
    userId: true,
    muted: true,
    deafened: true,
    streaming: true,
    serverMuted: true,
    serverDeafened: true,
    audience: true
} as const;

/**
 * Who is sitting in each voice channel of a space.
 *
 * The rail draws names under a voice room the way every client does, because a
 * count on its own does not answer the question anybody is asking - which is not
 * "how many" but "is anyone I want to talk to in there".
 *
 * One query for the whole space rather than one per channel. Channels the reader
 * cannot reach are left out by the caller, which resolved them already.
 */
export async function voicePresence(
    channelIds: readonly string[]
): Promise<Map<string, VoicePresence[]>> {
    if (channelIds.length === 0) return new Map();

    const meetings = await prisma.meeting.findMany({
        where: { channelId: { in: [...channelIds] }, endedAt: null },
        select: {
            channelId: true,
            participants: {
                where: {
                    leftAt: null,
                    admission: "admitted",
                    // Swept here rather than by a write: a browser that stopped
                    // saying it was there would otherwise sit in the rail as a
                    // name in a room nobody is in.
                    lastSeenAt: { gte: new Date(Date.now() - PARTICIPANT_TTL_MS) }
                },
                orderBy: { joinedAt: "asc" },
                select: PRESENCE_FIELDS
            }
        }
    });

    const byChannel = new Map<string, VoicePresence[]>();
    for (const meeting of meetings) {
        if (!meeting.channelId || meeting.participants.length === 0) continue;
        byChannel.set(meeting.channelId, meeting.participants);
    }
    return byChannel;
}

/** Resolve a guest's cookie into their seat, or null when it names nothing. */
export async function seatForGuestKey(guestKey: string): Promise<MeetingSeat | null> {
    const participant = await prisma.meetingParticipant.findUnique({
        where: { guestKey },
        select: { id: true, meetingId: true, admission: true, leftAt: true }
    });
    if (!participant || participant.leftAt) return null;
    return {
        meetingId: participant.meetingId,
        participantId: participant.id,
        admission: participant.admission as MeetingSeat["admission"]
    };
}

/**
 * Whether an account is in this call, let in.
 *
 * Asked by anything that has to decide what somebody sitting in a call may know
 * about the people sitting in it with them - a guest's browser fetching a face,
 * first among them. Being in the room together is the whole of the permission:
 * their name is already on the tile, somebody in the call let this person in, and
 * a call whose faces are gray rectangles for one participant and photographs for
 * the rest is not the same room.
 */
export async function inCallTogether(meetingId: string, userId: string): Promise<boolean> {
    const seated = await prisma.meetingParticipant.count({
        where: { meetingId, userId, leftAt: null, admission: "admitted" }
    });
    return seated > 0;
}

/**
 * Whether this person holds a seat in the call running in this conversation.
 *
 * Somebody who does is there to be joined rather than rung, so whether the
 * reader may ring them is not the question - see `startCallAction`. A seat
 * gone quiet for longer than the sweep allows does not count.
 */
export async function onLiveCall(channelId: string, userId: string): Promise<boolean> {
    // The same grace `sweep` gives a process that has only just started.
    const swept = Date.now() - SERVING_SINCE >= SWEEP_AFTER_MS;
    const seated = await prisma.meetingParticipant.count({
        where: {
            userId,
            leftAt: null,
            admission: "admitted",
            meeting: { channelId, endedAt: null },
            ...(swept ? { lastSeenAt: { gte: new Date(Date.now() - SWEEP_AFTER_MS) } } : {})
        }
    });
    return seated > 0;
}

/**
 * What this seat last said about its own voice, apart from a moderator's.
 *
 * The seat outlives the browser holding it: a discarded tab, a reload slower
 * than the tab's own note, or the call picked up on another device all take the
 * same row back. Without this, whoever was deafened came back hearing everybody
 * and with a live microphone. `serverDeafened` is returned beside it because a
 * moderator's deafen is written into `deafened` too, and must not be mistaken
 * for the person's own choice.
 */
export async function ownVoice(
    seat: MeetingSeat
): Promise<{ deafened: boolean; serverDeafened: boolean } | null> {
    return prisma.meetingParticipant.findFirst({
        where: { id: seat.participantId, meetingId: seat.meetingId, leftAt: null },
        select: { deafened: true, serverDeafened: true }
    });
}

/**
 * Resolve an account's seat in a meeting they say they are in.
 *
 * A call in a conversation is only for whoever can still read it. The seat was
 * taken when they could, and a seat is what a media ticket and a heartbeat are
 * proved by - so one somebody kept after leaving the conversation (removed,
 * left the space, lost the role) would go on minting tickets for its call
 * (VULN-0040). Asked here, on every request that resolves the seat, so it holds
 * for whichever way the access was taken away: the seat is closed and the media
 * server told to drop the connection it still holds.
 */
export async function seatForUser(userId: string, meetingId: string): Promise<MeetingSeat | null> {
    const participant = await prisma.meetingParticipant.findFirst({
        where: { meetingId, userId, leftAt: null },
        orderBy: { joinedAt: "desc" },
        select: { id: true, admission: true, meeting: { select: { channelId: true } } }
    });
    if (!participant) return null;
    const channelId = participant.meeting.channelId;
    if (channelId && !(await channelAccess({ id: userId }, channelId))) {
        await leave({ meetingId, participantId: participant.id });
        const { applyToSeat } = await import("./call-server");
        await applyToSeat(meetingId, participant.id, { kind: "remove" }).catch(() => false);
        return null;
    }
    return {
        meetingId,
        participantId: participant.id,
        admission: participant.admission as MeetingSeat["admission"]
    };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/** One row per person per call. Rejoining after a drop reuses the seat rather
 *  than adding a second face with the same name to the room. */
async function seatFor(
    meetingId: string,
    userId: string,
    name: string,
    /** Where a *new* seat starts. Admitted everywhere a conversation decided who
     *  may be in the room; at the door for a meeting of its own, whose host
     *  asked to see who turns up. Never applied to a seat that already exists -
     *  somebody in the room does not go back to the lobby by reloading. */
    options?: {
        admission: MeetingSeat["admission"];
        /** Whether this person is let in past a voice channel's limit - whoever
         *  may moderate the room, the way every voice client lets them. */
        pastLimit?: boolean;
    }
): Promise<MeetingSeat> {
    const existing = await prisma.meetingParticipant.findFirst({
        where: { meetingId, userId, leftAt: null },
        select: { id: true, admission: true }
    });
    if (existing) {
        await prisma.meetingParticipant.update({
            where: { id: existing.id },
            data: { lastSeenAt: new Date() }
        });
        return {
            meetingId,
            participantId: existing.id,
            admission: existing.admission as MeetingSeat["admission"]
        };
    }

    const admission = options?.admission ?? "admitted";
    // Only what would take a place in the room. Somebody waiting at the door is
    // not in it, and a full call must still let people knock - the host decides
    // who comes in as somebody else leaves.
    if (admission === "admitted") await requireRoom(meetingId, options?.pastLimit ?? false);
    // A mute or a deafen a moderator put on this account in this space or group
    // is carried into the new seat, so leaving and walking back in is not how
    // one is lifted. On a stage a new seat starts in the audience, unless it
    // is somebody who may moderate the room.
    const held = await carriedRestriction(meetingId, userId, options?.pastLimit ?? false);
    const participant = await prisma.meetingParticipant.create({
        data: { meetingId, userId, name, admission, ...held },
        select: { id: true }
    });
    publishMeetingEvent({
        meetingId,
        kind: "roster",
        ...(admission === "admitted" ? { joined: { id: participant.id, userId, name } } : {})
    });
    return { meetingId, participantId: participant.id, admission };
}

/**
 * What the last seat this account held in the same space or group was carrying
 * from a moderator.
 *
 * Read off the seats rather than kept in a table of its own: a restriction is
 * put on somebody while they are in a call, and the seat they were in when it
 * happened is exactly the record of it. A space is one standing across all of its
 * voice channels, so a seat in any of them counts; a group is its own.
 */
async function carriedRestriction(
    meetingId: string,
    userId: string,
    /** Whether this person may moderate the room, who walks onto a stage as a
     *  speaker rather than into its audience. */
    mayModerate: boolean
): Promise<SeatRestriction> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { channelId: true, channel: { select: { spaceId: true, kind: true, stage: true } } }
    });
    if (!meeting?.channelId) return UNRESTRICTED;
    const audience = seatStartsInAudience(meeting.channel, mayModerate);
    const spaceId = meeting.channel?.spaceId ?? null;
    const last = await prisma.meetingParticipant.findFirst({
        where: {
            userId,
            meeting: spaceId ? { channel: { spaceId } } : { channelId: meeting.channelId }
        },
        orderBy: { joinedAt: "desc" },
        select: { serverMuted: true, serverDeafened: true }
    });
    return {
        serverMuted: last?.serverMuted === true,
        serverDeafened: last?.serverDeafened === true,
        audience
    };
}

/**
 * What a call's encryption is decided from: whether it is a stage's (the one
 * kind not end-to-end encrypted, see `call-e2ee`) and the conversation it is in,
 * whose MLS group the call key is bound to where there is one.
 */
export async function callEncryptionFacts(
    meetingId: string
): Promise<{ stage: boolean; channelId: string | null }> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { channelId: true, channel: { select: { kind: true, stage: true } } }
    });
    return {
        stage: meeting?.channel?.kind === "voice" && meeting.channel.stage === true,
        channelId: meeting?.channelId ?? null
    };
}

/** Whether a new seat in this conversation's call starts in the audience: only
 *  on a stage, and never for somebody who may moderate it. */
export function seatStartsInAudience(
    channel: { readonly kind: string; readonly stage: boolean } | null,
    mayModerate: boolean
): boolean {
    return channel?.kind === "voice" && channel.stage && !mayModerate;
}

/**
 * Refuse a join that would take the call past what it holds.
 *
 * Two ceilings. The instance's own, which nobody passes. And a voice channel's
 * limit, which whoever set it chose, and which a moderator of the room walks
 * past - the way every voice client lets them.
 */
async function requireRoom(meetingId: string, pastLimit = false): Promise<void> {
    await sweep(meetingId);
    const present = await admittedCount(meetingId);
    if (present >= MAX_IN_CALL) {
        throw new ChatAccessError({ key: "errors.callFull" });
    }
    if (pastLimit) return;
    const limit = await voiceLimitOf(meetingId);
    if (core.voiceRoomFull({ limit, present })) throw new ChatAccessError(roomFull(limit));
}

/** What somebody walking into a full voice channel is told. */
function roomFull(limit: number): ChatErrorText {
    return { key: "errors.voiceChannelFull", params: { count: limit } };
}

/** A call's voice channel limit, or zero when it has none - including every
 *  call that is not in a voice channel at all. */
async function voiceLimitOf(meetingId: string): Promise<number> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { channel: { select: { kind: true, userLimit: true } } }
    });
    return meeting?.channel?.kind === "voice" ? meeting.channel.userLimit : 0;
}

/**
 * Refuse the ticket to a seat that is over its voice channel's limit.
 *
 * The join already refused the person who would have made the room too full;
 * this is the same rule asked again where the media server's ticket is signed,
 * because that ticket is the only thing the media server believes. Two people
 * pressing join in the same instant both pass a count taken before either seat
 * existed, and without this both would be let in.
 *
 * A seat is counted by when it sat down: the first `limit` seats keep their
 * place, so lowering the limit under a room that is already fuller than that
 * does not throw out somebody reconnecting - only the seats past it are refused.
 * A moderator of the room is let in past it, as they are at the join.
 */
export async function requireWithinLimit(seat: {
    meetingId: string;
    participantId: string;
}): Promise<void> {
    const limit = await voiceLimitOf(seat.meetingId);
    if (limit <= 0) return;
    const mine = await prisma.meetingParticipant.findFirst({
        where: { id: seat.participantId, meetingId: seat.meetingId, leftAt: null },
        select: { userId: true, joinedAt: true, meeting: { select: { channelId: true } } }
    });
    if (!mine) throw new ChatAccessError({ key: "errors.notInCall" });
    const ahead = await prisma.meetingParticipant.count({
        where: {
            meetingId: seat.meetingId,
            leftAt: null,
            admission: "admitted",
            id: { not: seat.participantId },
            OR: [
                { joinedAt: { lt: mine.joinedAt } },
                { joinedAt: mine.joinedAt, id: { lt: seat.participantId } }
            ]
        }
    });
    if (!core.voiceRoomFull({ limit, present: ahead })) return;
    if (mine.userId && mine.meeting.channelId) {
        const access = await channelAccess({ id: mine.userId }, mine.meeting.channelId);
        if (access?.mayModerate) return;
    }
    throw new ChatAccessError(roomFull(limit));
}

/** How many browsers are in the room right now. */
async function admittedCount(meetingId: string): Promise<number> {
    return prisma.meetingParticipant.count({
        where: { meetingId, leftAt: null, admission: "admitted" }
    });
}

/**
 * Tell the conversation what its call is doing.
 *
 * A call starts, grows, shrinks and ends without a single message being posted,
 * so the only screens that ever knew were the ones inside it. Everybody else
 * kept whatever count they happened to read when they opened the conversation -
 * which is how one tab said one, another said two, and a reload said neither.
 *
 * Sent on the ordinary chat channel rather than the call's own, because the
 * audience is exactly the people who are *not* in the call.
 */
async function announceCall(
    meetingId: string,
    state: CallState,
    actorId: string,
    actorName?: string,
    voice?: true
): Promise<void> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { channelId: true }
    });
    if (!meeting?.channelId) return;
    // Only a ring is drawn as a card, so only a ring needs to say where.
    const group = state === "ringing" ? await callGroupOf(meeting.channelId) : null;
    // Who is sitting together, so their missed calls to each other are answered
    // on the bell here and on every screen that draws a card. A mute changes
    // nobody's seat, and an ended call seats nobody.
    const seated =
        state === "ended" || voice ? null : await seatedAccounts(meetingId).catch(() => null);
    if (seated) await answerMissedCallsAmong(seated);
    publishChatChange({
        channelId: meeting.channelId,
        kind: "call",
        actorId,
        actorName,
        call: {
            meetingId,
            state,
            count: state === "ended" ? 0 : await admittedCount(meetingId),
            ...(voice ? { voice } : {}),
            ...(group ? { group } : {}),
            ...(seated ? { seated } : {})
        }
    });
}

/** Tell the people outside a call that somebody's voice changed - a moderator's
 *  mark on them, which the rail draws under a voice channel. */
export async function announceVoiceChange(meetingId: string): Promise<void> {
    await announceCall(meetingId, "moved", "", undefined, true);
}

/** The caller's own row, which is both the proof and the answer to "what am I
 *  allowed to see" - so it is returned rather than thrown away. */
export async function requireSeated(seat: { meetingId: string; participantId: string }): Promise<{
    id: string;
    userId: string | null;
    name: string;
    admission: MeetingSeat["admission"];
    joinedAt: Date;
}> {
    const participant = await prisma.meetingParticipant.findFirst({
        where: { id: seat.participantId, meetingId: seat.meetingId, leftAt: null },
        select: { id: true, userId: true, name: true, admission: true, joinedAt: true }
    });
    if (!participant) throw new ChatAccessError({ key: "errors.notInCall" });
    return { ...participant, admission: participant.admission as MeetingSeat["admission"] };
}

/** The id of the call running in a conversation, starting it if there is none.
 *
 * The create can lose a race with another tab pressing the same button, and the
 * unique `liveKey` is what makes that recoverable rather than a second room:
 * the loser reads back the one the winner made and walks into it. */
async function liveMeetingId(
    actor: ChatActor,
    channelId: string
): Promise<{ meetingId: string; created: boolean }> {
    const running = await prisma.meeting.findFirst({
        where: { channelId, endedAt: null },
        select: { id: true }
    });
    if (running) return { meetingId: running.id, created: false };

    try {
        const created = await prisma.meeting.create({
            data: { channelId, hostId: actor.id, liveKey: channelId },
            select: { id: true }
        });
        return { meetingId: created.id, created: true };
    } catch (caught) {
        if (!isUniqueViolation(caught)) throw caught;
        const raced = await prisma.meeting.findUnique({
            where: { liveKey: channelId },
            select: { id: true }
        });
        if (!raced) throw caught;
        return { meetingId: raced.id, created: false };
    }
}

function isUniqueViolation(caught: unknown): boolean {
    return (
        typeof caught === "object" &&
        caught !== null &&
        (caught as Prisma.PrismaClientKnownRequestError).code === "P2002"
    );
}

/** Drop anybody whose browser stopped saying it was there. */
/**
 * When this process started serving.
 *
 * Not a fact about any call, and it belongs here all the same: it is the only
 * thing that separates a browser that went quiet from a server that was not
 * there to hear it.
 */
const SERVING_SINCE = Date.now();

/**
 * Let go of anybody whose browser stopped saying it was there.
 *
 * With one exception, and it is the difference between a deployment that can be
 * updated while people are using it and one that cannot. An update rolls this
 * process over; a host reboots; a container is replaced. For however long that
 * takes, every browser in every call goes quiet - not because anybody left, but
 * because there was nothing listening. Swept on the first request afterwards,
 * that silence empties every room in the deployment at once: the calls in them
 * are closed for being empty, and what each person sees is their call dropping
 * for no reason they can name, seconds after an update they were told was
 * seamless.
 *
 * So a process that has only just started gives the rooms the same window it
 * gives a browser before it believes silence. Anybody genuinely gone is swept
 * one window later, which costs a stale name in a roster for two minutes -
 * against ending every live call in the instance, that is not a close call.
 */
async function sweep(meetingId: string): Promise<void> {
    if (Date.now() - SERVING_SINCE < SWEEP_AFTER_MS) return;
    const swept = await prisma.meetingParticipant.updateMany({
        where: {
            meetingId,
            leftAt: null,
            lastSeenAt: { lt: new Date(Date.now() - SWEEP_AFTER_MS) }
        },
        data: { leftAt: new Date() }
    });
    // Said the way hanging up says it. A browser that went away without a word
    // is only ever noticed here, and every screen that drew it - the call's own
    // roster, the faces outside it, the rail - is corrected by a frame and by
    // nothing else, so without one they drew the person until a reload. Whether
    // the room closes is not decided here: that stays with the callers.
    if (!swept?.count) return;
    publishMeetingEvent({ meetingId, kind: "roster" });
    await announceCall(meetingId, "moved", "");
}

/**
 * End a one-to-one call somebody has been sitting in on their own.
 *
 * "On their own since" is worked out rather than stored: it is the moment the
 * last other person left, or the moment the call started when nobody ever
 * answered. A column would be a second copy of a fact these rows already carry,
 * and one that has to be kept right on every join and every sweep.
 */
async function endIfAlone(meetingId: string): Promise<void> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: {
            endedAt: true,
            startedAt: true,
            channel: { select: { kind: true } }
        }
    });
    if (!meeting || meeting.endedAt) return;
    if (meeting.channel?.kind !== "dm") return;

    // Nobody at all is `endIfEmpty`'s job, and two people is a call.
    if ((await admittedCount(meetingId)) !== 1) return;

    const lastOut = await prisma.meetingParticipant.findFirst({
        where: { meetingId, leftAt: { not: null } },
        orderBy: { leftAt: "desc" },
        select: { leftAt: true }
    });
    const since = lastOut?.leftAt ?? meeting.startedAt;
    if (Date.now() - since.getTime() < ALONE_TTL_MS) return;

    await closeMeeting(meetingId);
}

/**
 * The last person out of a *call* turns the lights off.
 *
 * Not of a meeting. A room somebody created on purpose, put in the diary and
 * sent an address for is not over because it is momentarily empty: the host who
 * arrives early and steps out again would take it away with them, and the link
 * they sent last week would stop opening anything. That one ends when the host
 * ends it.
 */
async function endIfEmpty(meetingId: string): Promise<void> {
    if ((await admittedCount(meetingId)) > 0) return;
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { channelId: true }
    });
    if (!meeting?.channelId) return;
    await closeMeeting(meetingId);
}

/** End a call and shut its door: the guest token goes with it, so a link that
 *  was forwarded cannot reopen the room later, and `liveKey` is released so the
 *  conversation can hold a call again. */
async function closeMeeting(meetingId: string): Promise<void> {
    // Whether THIS call closed it is the count the close itself returns, not a
    // read before it. Two ends arrive together often - the last person out and
    // the timer that noticed the room empty, a tab closing on both devices - and
    // both of them read the row as still open before either wrote to it. Every
    // missed call reached the bell twice, twenty milliseconds apart. The update
    // is conditional on the row still being open, so the database lets exactly
    // one of them through.
    const [closed] = await prisma.$transaction([
        prisma.meeting.updateMany({
            where: { id: meetingId, endedAt: null },
            data: { endedAt: new Date(), guestToken: null, joinCode: null, liveKey: null }
        }),
        prisma.meetingParticipant.updateMany({
            where: { meetingId, leftAt: null },
            data: { leftAt: new Date() }
        })
    ]);
    publishMeetingEvent({ meetingId, kind: "ended" });
    // What was said in it goes with it. A meeting is never deleted - it is marked
    // ended and every join after that is refused - so without this the messages
    // and the files sat in the database and on the disk for good: unreachable
    // from every screen in Polaris, and readable by anybody who could read
    // either. The room promised the people in it otherwise.
    //
    // Best-effort, and after the room is already closed. A share that will not
    // answer must not leave everybody sitting in a call that is over.
    await discardMeetingChat(meetingId).catch((error: unknown) => {
        console.error("polaris: could not clear the chat of a call that ended:", error);
    });
    // Only for the one caller that actually closed it. Ending is reached from
    // several places - the last person out, a lone call timing out, the host
    // pressing the button - and each would otherwise announce it again.
    if (closed.count > 0) {
        await announceCall(meetingId, "ended", "");
        await noteCallOutcome(meetingId);
    }
}

/** How many people one unanswered call raises an alert for. Past this it has
 *  stopped being a telephone call and become a channel that rang, and the line in
 *  the conversation is the record that suits it. */
const MOST_MISSED_ALERTS = 25;

/**
 * Whether this call's start has its line in the conversation.
 *
 * Asked rather than assumed, because a call that began before the lines existed
 * has none, and saying "nobody answered" under nothing would leave the reader
 * guessing which call.
 */
async function startWasAnnounced(
    channelId: string,
    hostId: string,
    startedAt: Date
): Promise<boolean> {
    const line = await prisma.chatMessage.findFirst({
        where: {
            channelId,
            kind: "system",
            createdAt: { gte: startedAt },
            body: { endsWith: `(polaris:user/${hostId}) started a call` }
        },
        select: { id: true }
    });
    return line !== null;
}

/**
 * How a call ended, said out loud: how long it lasted, or that nobody picked
 * it up.
 *
 * Every messenger does this and Polaris did not: a telephone rang in a tab
 * somebody was not looking at, gave up after half a minute, and left nothing
 * behind at all. Whoever was called never found out, and whoever called had no
 * way to know their call had even been drawn.
 *
 * Two records, because they answer two different questions. The line in the
 * conversation is where it happened, in the order it happened in, and it is the
 * one both sides read - so a call back a day later has something to refer to.
 * The alert is the one that reaches somebody who is not looking at Chat, which
 * is the whole point of a missed call and the only thing in Chat that is allowed
 * on the bell: a message is not an event and never goes there, and this is.
 *
 * Guarded by the same `stillLive` read that guards the announcement, so a call
 * reaching this from three directions writes one line.
 *
 * Best effort throughout. The call is over either way, and a conversation one
 * line short is a better outcome than an ending that reports itself as failed.
 */
async function noteCallOutcome(meetingId: string): Promise<void> {
    try {
        const meeting = await prisma.meeting.findUnique({
            where: { id: meetingId },
            select: {
                channelId: true,
                hostId: true,
                scheduledAt: true,
                startedAt: true,
                endedAt: true,
                channel: {
                    select: {
                        kind: true,
                        name: true,
                        orgId: true,
                        space: { select: { orgId: true } },
                        members: { select: { userId: true } }
                    }
                }
            }
        });
        // A room somebody put in the diary and sent an address for is not a
        // telephone call: nobody's phone rang, so nobody missed it.
        if (!meeting?.channelId || meeting.scheduledAt) return;

        const seats = await prisma.meetingParticipant.findMany({
            where: { meetingId },
            select: { userId: true }
        });
        const members = (meeting.channel?.members ?? []).map((row) => row.userId);
        const missed = whoMissedTheCall({
            hostId: meeting.hostId,
            members,
            seated: seats.map((seat) => seat.userId).filter((id): id is string => Boolean(id)),
            // Somebody who blocked the caller was never rung. Telling them they
            // missed a call would walk around the one thing blocking does.
            unreachable: [...(await blockersOf(meeting.hostId, members))],
            answeredByGuest: seats.some((seat) => !seat.userId)
        });
        // Where the start was announced, the end is too: how long it lasted,
        // worked out from the meeting row rather than kept anywhere else. A
        // call nobody answered says that instead, under the line that already
        // named who rang.
        const announced = announcesCalls(meeting.channel?.kind ?? "");
        if (missed.length === 0) {
            if (announced && seats.length > 1) {
                const lasted =
                    (meeting.endedAt ?? new Date()).getTime() - meeting.startedAt.getTime();
                await postNoticeBody(meeting.channelId, callEndedBody(lasted), meeting.hostId);
            }
            return;
        }

        if (
            announced &&
            (await startWasAnnounced(meeting.channelId, meeting.hostId, meeting.startedAt))
        ) {
            await postNotice(meeting.channelId, "callUnanswered", { subjectId: meeting.hostId });
        } else {
            await postNotice(meeting.channelId, "missedCall", { subjectId: meeting.hostId });
        }

        // The bell only while this is still a telephone call. Somebody ringing a
        // space channel of two hundred people is one line in the conversation and
        // not two hundred preference lookups and two hundred alerts written in a
        // single breath when the room closes - and nobody in a channel that size
        // reads "you missed a call" as being about them anyway. The line is there
        // for all of them either way, which is the record that lasts.
        if (missed.length > MOST_MISSED_ALERTS) return;

        const caller = await prisma.user.findUnique({
            where: { id: meeting.hostId },
            select: { name: true }
        });
        const channelId = meeting.channelId;
        const shelf = meeting.channel ? await chatAlertShelf(meeting.channel) : undefined;
        await Promise.all(
            missed.map(async (userId) => {
                // Written for whoever missed it, who reads it later, in their language.
                const words = await chatWordsFor(userId);
                return notify({
                    userId,
                    event: "chat.callMissed",
                    title: words("notices.missedCall", {
                        name: caller?.name || words("notices.somebody")
                    }),
                    body: missedCallBody(meeting.channel, words),
                    href: missedCallHref(channelId),
                    // Who rang, so talking to them anywhere answers it.
                    metadata: { callerId: meeting.hostId },
                    shelf
                }).catch(() => undefined);
            })
        );
    } catch (error) {
        console.error("polaris: could not record a missed call:", error);
    }
}
// ---------------------------------------------------------------------------
// Meetings of their own
// ---------------------------------------------------------------------------

/**
 * A room that belongs to nobody's conversation.
 *
 * Everything above this line is a call inside Chat: it lives in a channel, the
 * channel decides who may be in it, and it ends when the people talking stop.
 * This is the other kind - a room somebody creates on purpose and hands an
 * address to, where half the people who turn up have no account here and never
 * will. A client, a candidate, somebody's accountant.
 *
 * Two things follow from that, and they shape everything below.
 *
 * **The link is the invitation, so it is minted with the room.** A meeting whose
 * guest link had to be opened afterwards is a meeting somebody schedules on
 * Monday, sends on Tuesday, and finds nobody could open on Wednesday.
 *
 * **Emptiness does not end it.** A conversation's call is over when the last
 * person leaves, which is right for a call and wrong for a meeting: the host who
 * joins early and steps out for a coffee would take the room with them, and the
 * address they sent last week would stop working. It ends when the host ends it.
 */

/** How many meetings a list answers with. Past this it is not a list anybody
 *  reads, and a diary that long is a diary with something wrong in it. */
const MOST_MEETINGS = 100;

/** What somebody whose account is gone is called, wherever a name is drawn from
 *  an id that no longer resolves. */
const GONE_NAME = "Somebody who has left";

export interface NewMeeting {
    readonly title: string;
    /** When it is meant to happen, or null for now. */
    readonly scheduledAt: Date | null;
    /** Whether somebody arriving on the link waits to be let in. */
    readonly approveGuests: boolean;
    /** Whether the link only opens for somebody signed in to Polaris. */
    readonly requireAccount: boolean;
    /** People with accounts convened by name, who walk past the lobby. */
    readonly userIds?: readonly string[];
    /** Addresses asked, already normalized (meeting-invites). Recorded only. */
    readonly emails?: readonly string[];
    /** Whether to mint a join code beside the link. */
    readonly joinCode?: boolean;
}

/** How many times a fresh join code is drawn before giving up. A collision in
 *  2.6e13 codes is already unlikely; three in a row means something else. */
const JOIN_CODE_ATTEMPTS = 3;

/** A fresh code, uniformly drawn from the alphabet. */
export function generateJoinCode(): string {
    let code = "";
    for (let i = 0; i < JOIN_CODE_LENGTH; i++) {
        code += JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)];
    }
    return code;
}

/**
 * Run a write that stores a freshly drawn join code, drawing again when the code
 * is already another meeting's. The write is the only thing that can collide on
 * the unique index, so a unique violation from it is a taken code; after
 * JOIN_CODE_ATTEMPTS of those in a row the error is something else and is
 * thrown. With `draw` false the write runs once with no code.
 */
async function withFreshJoinCode<T>(
    draw: boolean,
    write: (joinCode: string | null) => Promise<T>
): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        const joinCode = draw ? generateJoinCode() : null;
        try {
            return await write(joinCode);
        } catch (caught) {
            if (!joinCode || !isUniqueViolation(caught) || attempt + 1 >= JOIN_CODE_ATTEMPTS)
                throw caught;
        }
    }
}

/**
 * Create one, and mint the link that is the whole point of it.
 *
 * The permission to do this is checked where the request arrives rather than
 * here: whether this instance hands out addresses anybody at all can open is a
 * decision about the instance, and it is made once.
 */
export async function createMeeting(
    actor: ChatActor,
    input: NewMeeting
): Promise<{
    meetingId: string;
    guestToken: string;
    joinCode: string | null;
    title: string;
    invited: readonly string[];
}> {
    const title = input.title.trim().slice(0, MAX_MEETING_TITLE);
    if (!title) throw new ChatAccessError({ key: "errors.meetingNameRequired" });
    const emails = [...new Set(input.emails ?? [])];
    const refusal = inviteRefusal({ requireAccount: input.requireAccount, emails });
    if (refusal) throw new ChatAccessError({ key: refusal });
    if (input.scheduledAt) {
        const ahead = input.scheduledAt.getTime() - Date.now();
        if (ahead > MAX_SCHEDULE_AHEAD_MS)
            throw new ChatAccessError({ key: "errors.scheduleTooFar" });
    }

    // Only people who exist, and never the host, so a bad id is a name that is
    // not added rather than an invitation to nobody sitting here forever.
    const wanted = [...new Set(input.userIds ?? [])].filter((id) => id !== actor.id);
    const real =
        wanted.length === 0
            ? []
            : await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true } });
    const invited = real.map((person) => person.id);

    const guestToken = randomBytes(24).toString("base64url");
    return withFreshJoinCode(input.joinCode === true, async (joinCode) => {
        const meeting = await prisma.meeting.create({
            data: {
                channelId: null,
                hostId: actor.id,
                title,
                guestToken,
                joinCode,
                approveGuests: input.approveGuests,
                requireAccount: input.requireAccount,
                scheduledAt: input.scheduledAt,
                invites: {
                    create: invited.map((userId) => ({ userId, invitedById: actor.id }))
                },
                emailInvites: {
                    create: emails.map((email) => ({ email, invitedById: actor.id }))
                }
            },
            select: { id: true }
        });
        return { meetingId: meeting.id, guestToken, joinCode, title, invited };
    });
}

/**
 * The guest link a typed join code leads to, or null when it names nothing that
 * is open - ended, link shut, or never a code - which the caller answers the
 * same way for each, so the form cannot tell somebody which codes are real.
 *
 * It leads to the link rather than to a seat on purpose: the link already holds
 * every rule about who gets in (its password and address limits, accounts only,
 * the lobby), and a second door with its own copy of them is a door that drifts.
 */
export async function guestTokenForJoinCode(code: string): Promise<string | null> {
    const meeting = await prisma.meeting.findUnique({
        where: { joinCode: code },
        select: { endedAt: true, guestToken: true }
    });
    if (!meeting || meeting.endedAt) return null;
    return meeting.guestToken;
}

/**
 * Join a meeting as an account.
 *
 * The host and anybody convened walk straight in - being asked by name is the
 * approval - and everybody else knocks, when the host asked to approve people.
 * An account is not a lesser guest here: somebody signed in who was never
 * invited is exactly as much a stranger as somebody on a forwarded link, and the
 * host seeing them at the door is the same check.
 *
 * Somebody the host removed stays removed. It is the one thing a rejoin must not
 * undo, or being shown out of a meeting would mean nothing at all.
 *
 * By id alone - the meeting's own page, the bell alert - only the host, somebody
 * invited, or somebody already holding a seat gets anywhere. An id is not a
 * credential: it outlives an invitation in an old alert, and taking the
 * invitation back has to take that door with it. Everybody else comes through
 * the link (`onLink`), which is the credential and holds its own rules.
 */
export async function joinMeeting(
    actor: ChatActor & { name: string },
    meetingId: string,
    onLink = false
): Promise<MeetingSeat> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: {
            id: true,
            channelId: true,
            endedAt: true,
            hostId: true,
            approveGuests: true,
            invites: { where: { userId: actor.id }, select: { id: true } }
        }
    });
    if (!meeting || meeting.endedAt) throw new ChatAccessError({ key: "errors.meetingEnded" });
    // A conversation's call is reached through the conversation, which is what
    // decides who may be in it. Sending one through here would be a way past it.
    if (meeting.channelId) return join(actor, meetingId);

    const shown = await prisma.meetingParticipant.findFirst({
        where: { meetingId, userId: actor.id, admission: "denied" },
        select: { id: true }
    });
    if (shown) throw new ChatAccessError({ key: "errors.removedFromMeeting" });

    const known = meeting.hostId === actor.id || meeting.invites.length > 0;
    if (!known && !onLink && !(await seatForUser(actor.id, meetingId))) {
        throw new ChatAccessError({ key: "errors.meetingNotInvited" });
    }
    return seatFor(meetingId, actor.id, actor.name, {
        admission: known || !meeting.approveGuests ? "admitted" : "waiting"
    });
}

/**
 * Join on the link, as an account.
 *
 * The case this exists for is a meeting whose host asked for accounts. Its link
 * is still the invitation - it is how somebody knows the meeting exists and what
 * it is called - but what it opens is a seat under a real name rather than one
 * typed into a box. Without it, somebody signed in who followed the link was
 * turned away by the door the link was supposed to be the key to.
 *
 * The token is the proof they were sent it, which is the whole of what a
 * meeting link ever proves; who they are is the session's to say. Everything
 * after that is the ordinary rule - the host and anybody convened walk in, a
 * stranger knocks, and somebody who was removed stays removed.
 */
export async function joinOnLink(
    actor: ChatActor & { name: string },
    token: string
): Promise<MeetingSeat> {
    const meeting = await prisma.meeting.findUnique({
        where: { guestToken: token },
        select: { id: true, endedAt: true }
    });
    if (!meeting || meeting.endedAt) throw new ChatAccessError({ key: "errors.meetingEnded" });
    return joinMeeting(actor, meeting.id, true);
}

/**
 * The meetings this account has any business seeing.
 *
 * Theirs, and the ones they were asked to. Not "every meeting running", which
 * would be a list of who is talking to whom - a meeting is a room, not a
 * directory.
 */
export async function listMeetings(
    actor: ChatActor,
    query: MeetingListQuery = {}
): Promise<MeetingSummary[]> {
    const now = new Date();
    const live = {
        leftAt: null,
        admission: "admitted",
        lastSeenAt: { gte: new Date(now.getTime() - PARTICIPANT_TTL_MS) }
    } satisfies Prisma.MeetingParticipantWhereInput;
    const rows = await prisma.meeting.findMany({
        where: meetingListWhere(actor.id, query, now, live),
        orderBy: meetingListOrder(query),
        take: MOST_MEETINGS,
        select: {
            id: true,
            hostId: true,
            title: true,
            guestToken: true,
            requireAccount: true,
            approveGuests: true,
            scheduledAt: true,
            startedAt: true,
            joinCode: true,
            invites: { select: { userId: true } },
            emailInvites: { orderBy: { createdAt: "asc" }, select: { email: true } },
            participants: {
                where: live,
                orderBy: { joinedAt: "asc" },
                select: PRESENCE_FIELDS
            }
        }
    });

    // One query for every name on the list rather than one per row: a host and a
    // dozen invitations across ten meetings is otherwise a hundred lookups.
    const wanted = new Set<string>();
    for (const row of rows) {
        wanted.add(row.hostId);
        for (const invite of row.invites) wanted.add(invite.userId);
    }
    const people = await prisma.user.findMany({
        where: { id: { in: [...wanted] } },
        select: { id: true, name: true }
    });
    const named = new Map(people.map((person) => [person.id, person.name]));

    return rows.map((row) => ({
        id: row.id,
        title: row.title,
        hostId: row.hostId,
        hostName: named.get(row.hostId) ?? GONE_NAME,
        scheduledAt: row.scheduledAt?.toISOString() ?? null,
        startedAt: row.startedAt.toISOString(),
        present: row.participants.length,
        people: row.participants,
        // The credential, and it goes to the host alone. Everybody else on this
        // list was asked by name and gets in as themselves.
        guestToken: row.hostId === actor.id ? row.guestToken : null,
        requireAccount: row.requireAccount,
        approveGuests: row.approveGuests,
        mine: row.hostId === actor.id,
        invited: row.invites.map((invite) => ({
            id: invite.userId,
            name: named.get(invite.userId) ?? GONE_NAME
        })),
        invitedEmails:
            row.hostId === actor.id ? row.emailInvites.map((invite) => invite.email) : [],
        joinCode: row.hostId === actor.id ? row.joinCode : null
    }));
}

/**
 * Convene people who do have accounts.
 *
 * An invitation is not a seat and not a permission - it is a record that they
 * were asked, which is what puts the meeting on their own list and lets them
 * walk in without knocking. Taking one away does not remove somebody already in
 * the room; that is what removing them is for.
 */
export async function inviteToMeeting(
    actor: ChatActor,
    meetingId: string,
    userIds: readonly string[]
): Promise<{ title: string; invited: readonly string[] }> {
    const meeting = await requireHost(actor, meetingId);
    const wanted = [...new Set(userIds)].filter((id) => id !== actor.id);
    if (wanted.length === 0) throw new ChatAccessError({ key: "errors.pickSomebodyToInvite" });

    // Only people who exist, so a bad id is a name that is not added rather than
    // an invitation to nobody sitting on the meeting forever.
    const real = await prisma.user.findMany({
        where: { id: { in: wanted } },
        select: { id: true }
    });
    if (real.length === 0) throw new ChatAccessError({ key: "errors.pickSomebodyToInvite" });

    // Somebody already asked is not asked again, and not alerted again either:
    // only the people this call added are handed back to be told.
    const already = await prisma.meetingInvite.findMany({
        where: { meetingId, userId: { in: real.map((person) => person.id) } },
        select: { userId: true }
    });
    const held = new Set(already.map((invite) => invite.userId));
    const fresh = real.map((person) => person.id).filter((id) => !held.has(id));
    if (fresh.length > 0) {
        await prisma.meetingInvite.createMany({
            data: fresh.map((userId) => ({ meetingId, userId, invitedById: actor.id })),
            skipDuplicates: true
        });
    }
    return { title: meeting.title, invited: fresh };
}

/**
 * Take back an invitation. The meeting leaves their list and its page stops
 * letting them in (joinMeeting), so what is left to them is the link, like
 * anybody else. Somebody already in the room stays in it - being asked and being
 * here are different facts, and this is only the first; removing them is what
 * shows them out.
 */
export async function uninviteFromMeeting(
    actor: ChatActor,
    meetingId: string,
    userId: string
): Promise<void> {
    await requireHost(actor, meetingId);
    await prisma.meetingInvite.deleteMany({ where: { meetingId, userId } });
}

/**
 * Record more addresses as asked. Nothing is sent - Polaris has no mail of its
 * own - and a meeting only open to accounts takes none, for the reason it takes
 * none when it is made (inviteRefusal). Already-recorded ones are left as they
 * are. Returns how many were new.
 */
export async function inviteEmailsToMeeting(
    actor: ChatActor,
    meetingId: string,
    emails: readonly string[]
): Promise<number> {
    const meeting = await requireHost(actor, meetingId);
    const wanted = [...new Set(emails)];
    const refusal = inviteRefusal({ requireAccount: meeting.requireAccount, emails: wanted });
    if (refusal) throw new ChatAccessError({ key: refusal });
    if (wanted.length === 0) return 0;

    return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Meeting" WHERE "id" = ${meetingId}::uuid FOR UPDATE`;
        const held = await tx.meetingEmailInvite.count({ where: { meetingId } });
        const known = await tx.meetingEmailInvite.findMany({
            where: { meetingId, email: { in: wanted } },
            select: { email: true }
        });
        const fresh = wanted.filter((email) => !known.some((row) => row.email === email));
        if (held + fresh.length > MOST_EMAILS) {
            throw new ChatAccessError({
                key: "errors.meetingTooManyEmails",
                params: { count: MOST_EMAILS }
            });
        }
        if (fresh.length === 0) return 0;
        await tx.meetingEmailInvite.createMany({
            data: fresh.map((email) => ({ meetingId, email, invitedById: actor.id })),
            skipDuplicates: true
        });
        return fresh.length;
    });
}

/** Take an address off the list. It never opened anything, so this is the
 *  record and nothing else. */
export async function uninviteEmailFromMeeting(
    actor: ChatActor,
    meetingId: string,
    email: string
): Promise<void> {
    await requireHost(actor, meetingId);
    await prisma.meetingEmailInvite.deleteMany({ where: { meetingId, email } });
}

/**
 * Give the meeting a new join code, or take its code away.
 *
 * A new code replaces the old one in the same write, so the old one names
 * nothing from that moment: it is looked up by value (guestTokenForJoinCode),
 * and that value is no longer stored anywhere. Returns the code now in force.
 */
export async function setJoinCode(
    actor: ChatActor,
    meetingId: string,
    on: boolean
): Promise<string | null> {
    await requireHost(actor, meetingId);
    return withFreshJoinCode(on, async (joinCode) => {
        await prisma.meeting.update({ where: { id: meetingId }, data: { joinCode } });
        return joinCode;
    });
}

/**
 * Hand the meeting over.
 *
 * To somebody with an account and nobody else. The host can end the room, open
 * and close its door and show people out; a guest is somebody who typed a name
 * into a link ten seconds ago, and handing them that is handing it to whoever is
 * holding a forwarded address.
 */
export async function transferHost(
    actor: ChatActor,
    meetingId: string,
    participantId: string
): Promise<void> {
    await requireHost(actor, meetingId);
    const target = await prisma.meetingParticipant.findFirst({
        where: { id: participantId, meetingId, leftAt: null, admission: "admitted" },
        select: { userId: true }
    });
    if (!target) throw new ChatAccessError({ key: "errors.notInMeeting" });
    if (!target.userId) {
        throw new ChatAccessError({ key: "errors.meetingHostNeedsAccount" });
    }

    await prisma.$transaction([
        prisma.meeting.update({ where: { id: meetingId }, data: { hostId: target.userId } }),
        prisma.meetingInvite.createMany({
            data: [{ meetingId, userId: actor.id, invitedById: target.userId }],
            skipDuplicates: true
        })
    ]);
    publishMeetingEvent({ meetingId, kind: "roster" });
}

/**
 * Show somebody out.
 *
 * Their seat is closed and marked refused rather than merely emptied, and that
 * difference is the whole of it: an emptied seat is what leaving looks like, and
 * anybody who left may walk back in. Refused, their browser loses the room on
 * its next breath - the stream is a seat it no longer holds - and a rejoin under
 * the same account is turned away at the door.
 *
 * A guest can come back on the link under another name. That is true of every
 * meeting link ever made, and the answer to it is the lobby: with approval on,
 * what they come back to is the door.
 */
export async function removeFromMeeting(
    actor: ChatActor,
    meetingId: string,
    participantId: string
): Promise<void> {
    const meeting = await requireHost(actor, meetingId);
    const target = await prisma.meetingParticipant.findFirst({
        where: { id: participantId, meetingId, leftAt: null },
        select: { id: true, userId: true }
    });
    if (!target) throw new ChatAccessError({ key: "errors.notInMeeting" });
    if (target.userId && target.userId === meeting.hostId) {
        throw new ChatAccessError({ key: "errors.meetingRemoveSelf" });
    }

    await prisma.meetingParticipant.update({
        where: { id: target.id },
        data: { admission: "denied", leftAt: new Date() }
    });
    publishMeetingEvent({ meetingId, kind: "roster" });
}

/** What the host may change about a meeting while it stands. */
export interface MeetingOptions {
    readonly title?: string;
    readonly scheduledAt?: Date | null;
    readonly approveGuests?: boolean;
    readonly requireAccount?: boolean;
}

export async function setMeetingOptions(
    actor: ChatActor,
    meetingId: string,
    options: MeetingOptions
): Promise<void> {
    await requireHost(actor, meetingId);
    const title = options.title?.trim().slice(0, MAX_MEETING_TITLE);
    if (options.title !== undefined && !title)
        throw new ChatAccessError({ key: "errors.meetingNameRequired" });

    await prisma.meeting.update({
        where: { id: meetingId },
        data: {
            ...(title ? { title } : {}),
            ...(options.scheduledAt !== undefined ? { scheduledAt: options.scheduledAt } : {}),
            ...(options.approveGuests !== undefined
                ? { approveGuests: options.approveGuests }
                : {}),
            ...(options.requireAccount !== undefined
                ? { requireAccount: options.requireAccount }
                : {})
        }
    });
    publishMeetingEvent({ meetingId, kind: "roster" });
}

/** End a meeting, with the same door-shutting every other ending does: the link
 *  stops opening anything. */
export async function endMeeting(actor: ChatActor, meetingId: string): Promise<void> {
    await requireHost(actor, meetingId);
    await closeMeeting(meetingId);
}

/** Whoever is asking must be the host, and the meeting must still be standing. */
async function requireHost(
    actor: ChatActor,
    meetingId: string
): Promise<{ title: string; hostId: string; requireAccount: boolean }> {
    const meeting = await prisma.meeting.findUnique({
        where: { id: meetingId },
        select: { hostId: true, title: true, endedAt: true, requireAccount: true }
    });
    if (!meeting || meeting.endedAt) throw new ChatAccessError({ key: "errors.meetingEnded" });
    if (!mayManageMeeting(meeting.hostId, actor.id)) {
        throw new ChatAccessError({ key: "errors.meetingHostOnly" });
    }
    return { title: meeting.title, hostId: meeting.hostId, requireAccount: meeting.requireAccount };
}

/** What the missed-call alert says under its title: which group, for a group,
 *  since "missed call from Ana" alone does not say where to call back. */
function missedCallBody(
    channel: { kind: string; name: string | null; members: readonly unknown[] } | null | undefined,
    words: NamespaceTranslator<"chat">
): string {
    if (channel?.kind !== "group") return words("notices.nobodyPicked");
    const name = channel.name?.trim();
    return name
        ? words("notices.nobodyPickedIn", { name })
        : words("notices.nobodyPickedGroup", { count: channel.members.length });
}
