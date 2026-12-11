"use server";

/**
 * The soundboard's MyInstants search, for the add-sound dialog and for the
 * soundboard in a call.
 *
 * Held to the chat permission and to the door of the place it is asked from
 * (`requireMyInstantsScope`): running the space for the add-sound dialog, a
 * seat in the call for the call's soundboard. The answers carry a failure word the panel turns into a sentence, so a
 * used-up allowance and a server with no internet are told apart.
 */

import { requirePermission } from "@/lib/session";
import { guardChat } from "@/lib/chat/chat-guard";
import { requireMyInstantsScope } from "@/lib/chat/myinstants-scope";
import { rateLimit } from "@/lib/rate-limit-service";
import { hasInternet } from "@/lib/internet-reach";
import { internetOffline } from "@/lib/offline/outbound-lookup";
import * as mi from "@/lib/chat/myinstants";
import { myInstants, MyInstantsError } from "@/lib/chat/myinstants-client";

/** Searches one account may run a minute: a debounced box typed into steadily. */
const SEARCH_LIMIT = 30;
const SEARCH_WINDOW_MS = 60_000;

/** Whether this server can reach the internet, which is whether the search
 *  tab is offered at all. */
export async function myInstantsStatusAction(): Promise<{ online: boolean }> {
    await requirePermission("chat.use");
    if (internetOffline()) return { online: false };
    return { online: await hasInternet().catch(() => false) };
}

export async function searchMyInstantsAction(input: unknown): Promise<{
    page?: mi.MyInstantsPage;
    failure?: mi.MyInstantsFailure;
    error?: string;
}> {
    const user = await requirePermission("chat.use");
    const parsed = mi.myInstantsSearchSchema.safeParse(input);
    if (!parsed.success) return { page: { results: [], hasMore: false } };
    const { spaceId, meetingId, q, page } = parsed.data;
    const allowed = await guardChat(() => requireMyInstantsScope(user.id, { spaceId, meetingId }));
    if (allowed.error) return { error: allowed.error };
    const throttle = await rateLimit(`myinstants:${user.id}`, SEARCH_LIMIT, SEARCH_WINDOW_MS);
    if (!throttle.ok) return { failure: "busy" };
    try {
        return { page: await myInstants().search(q, page) };
    } catch (caught) {
        return { failure: caught instanceof MyInstantsError ? caught.reason : "unavailable" };
    }
}
