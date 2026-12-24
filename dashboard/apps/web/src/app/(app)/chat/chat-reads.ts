/**
 * What the chat screens read when they open, asked through routes (see
 * `lib/poll-route`): server actions from one tab run one at a time, so a read
 * on open waited behind every other one, and a press waited behind them all.
 * Each answers exactly what the action it replaces answers.
 */

import { readPoll, sendAction } from "@/lib/poll-fetch";
import type * as meetingActionsModule from "@/app/(app)/chat/meeting-actions";
import type * as actionsModule from "@/app/(app)/chat/actions";

type Answer<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

export const chatMembers = (channelId: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.listMembersAction>>(
        "/api/chat/members",
        { channelId },
        signal
    );

export const spaceBans = (spaceId: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.spaceBansAction>>("/api/chat/bans", { spaceId }, signal);

export const chatInvites = (spaceId: string, channelId?: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.listInvitesAction>>(
        "/api/chat/invites",
        { spaceId, ...(channelId ? { channelId } : {}) },
        signal
    );

export const chatWebhooks = (channelId: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.listWebhooksAction>>(
        "/api/chat/webhook-list",
        { channelId },
        signal
    );

export const carriedMessage = (messageId: string, proof?: string | null, signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.carriedMessageAction>>(
        "/api/chat/carried",
        { messageId, ...(proof ? { proof } : {}) },
        signal
    );

export const chatRules = (signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.chatRulesAction>>("/api/chat/rules", {}, signal);

export const callsUnavailable = (signal?: AbortSignal) =>
    readPoll<Answer<typeof meetingActionsModule.callsUnavailableAction>>(
        "/api/chat/calls-unavailable",
        {},
        signal
    );

export const callsOutside = (signal?: AbortSignal) =>
    readPoll<Answer<typeof meetingActionsModule.callsOutsideAction>>(
        "/api/chat/calls-outside",
        {},
        signal
    );

export const editHistory = (
    messageId: string,
    proof?: string | null,
    signal?: AbortSignal,
    /** The `nextCursor` of the page before; none for the newest page. */
    cursor?: string | null
) =>
    readPoll<Answer<typeof actionsModule.editHistoryAction>>(
        "/api/chat/edit-history",
        { messageId, ...(proof ? { proof } : {}), ...(cursor ? { cursor } : {}) },
        signal
    );

export const conversationsElsewhere = (signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.conversationsElsewhereAction>>(
        "/api/chat/elsewhere",
        {},
        signal
    );

export const tenorReady = (signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.tenorReadyAction>>("/api/chat/tenor-ready", {}, signal);

export const savedMedia = (signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.listSavedMediaAction>>(
        "/api/chat/saved-media",
        {},
        signal
    );

export const readInvite = (code: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.readInviteAction>>("/api/chat/invite", { code }, signal);

export const inviteCandidates = (input: { spaceId: string; query: string }, signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.inviteCandidatesAction>>(
        "/api/chat/invite-candidates",
        input,
        signal
    );

export const messageDelivery = (messageId: string, signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.messageDeliveryAction>>(
        "/api/chat/delivery",
        { messageId },
        signal
    );

export const linkPreview = (messageId: string, proof?: string | null, signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.linkPreviewAction>>(
        "/api/chat/link-preview",
        { messageId, ...(proof ? { proof } : {}) },
        signal
    );

export const chatProfile = (
    channelId: string,
    userId: string,
    signal?: AbortSignal,
    options: { recent?: boolean; meetingId?: string } = {}
) =>
    readPoll<Answer<typeof actionsModule.profileAction>>(
        "/api/chat/profile",
        {
            channelId,
            userId,
            ...(options.recent ? { recent: "1" } : {}),
            ...(options.meetingId ? { meetingId: options.meetingId } : {})
        },
        signal
    );

export const meetingList = (signal?: AbortSignal, query: Record<string, string> = {}) =>
    readPoll<Answer<typeof meetingActionsModule.listMeetingsAction>>(
        "/api/chat/meeting-list",
        query,
        signal
    );

/** The conversations alone, read again after a burst of stream frames. */
export const channelList = (signal?: AbortSignal) =>
    readPoll<Answer<typeof actionsModule.listChannelsAction>>("/api/chat/channel-list", {}, signal);

/** The ticks under the reader's own messages. Sent as a body: a screen's worth
 *  of ids is longer than an address should be. */
export const receipts = (input: { channelId: string; messageIds: readonly string[] }, signal?: AbortSignal) =>
    sendAction<Answer<typeof actionsModule.receiptsAction>>("/api/chat/receipts", input, signal);

/** Messages on screen that a frame said changed, read again. The unlock proof
 *  travels in the body, never in the address. */
export const reread = (
    input: { channelId: string; messageIds: readonly string[]; proof?: string | null },
    signal?: AbortSignal
) => sendAction<Answer<typeof actionsModule.rereadAction>>("/api/chat/reread", input, signal);

/** A page of a sealed conversation's reaction sets. */
export const sealedReactionsPage = (
    input: { channelId: string; messageIds: readonly string[]; after: { messageId: string; userId: string } | null },
    signal?: AbortSignal
) => sendAction<Answer<typeof actionsModule.sealedReactionsAction>>("/api/chat/sealed-reactions", input, signal);
