/**
 * What a chat screen tells the server in passing, sent through routes.
 *
 * Both were server actions, and a tab runs its server actions one at a time
 * (next/dist/client/components/app-router-instance.js, `dispatchAction`): the
 * typing signal went out every few seconds while somebody wrote, and leaving a
 * conversation sent its read mark at the very moment the next one was pressed,
 * so whatever the reader did next waited behind them. A request runs beside
 * everything else.
 */

import { sendAction } from "@/lib/poll-fetch";
import type * as actionsModule from "@/app/(app)/chat/actions";

type Answer<F extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<F>>;

/** Conversations with a typing signal on its way, so a slow one is never stacked. */
const typingSent = new Set<string>();

/**
 * Tell the room this reader is typing (or recording). Fire and forget: the
 * composer already sends at most one every couple of seconds while somebody
 * types, as Slack and Discord do, and the signal expires on its own; one lost
 * is covered by the next. A signal still on its way for this conversation
 * drops the new one rather than queueing behind it.
 */
export function sendTyping(channelId: string, activity?: "recording"): void {
    if (typingSent.has(channelId)) return;
    typingSent.add(channelId);
    void sendAction<void>("/api/chat/typing", activity ? { channelId, activity } : { channelId })
        .catch(() => undefined)
        .finally(() => typingSent.delete(channelId));
}

/** Catch whole conversations up. Answers what `markChannelsReadAction` answers,
 *  and rejects when the server cannot be reached. */
export const markChannelsRead = (input: { channelIds: readonly string[] }) =>
    sendAction<Answer<typeof actionsModule.markChannelsReadAction>>("/api/chat/channels-read", input);
