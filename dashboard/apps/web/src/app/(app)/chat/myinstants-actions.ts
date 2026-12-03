"use server";

/**
 * The soundboard's MyInstants search, for the add-sound dialog.
 *
 * Held to the same door as an upload - the chat permission and running the
 * space - because a search is only ever the first half of adding a sound to
 * it. The answers carry a failure word the panel turns into a sentence, so a
 * used-up allowance and a server with no internet are told apart.
 */

import { requirePermission } from "@/lib/session";
import { guardChat } from "@/lib/chat/chat-guard";
import { requireSpace } from "@/lib/chat/access";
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
    const { spaceId, q, page } = parsed.data;
    const allowed = await guardChat(() => requireSpace({ id: user.id }, spaceId, "admin"));
    if (allowed.error) return { error: allowed.error };
    const throttle = await rateLimit(`myinstants:${user.id}`, SEARCH_LIMIT, SEARCH_WINDOW_MS);
    if (!throttle.ok) return { failure: "busy" };
    try {
        return { page: await myInstants().search(q, page) };
    } catch (caught) {
        return { failure: caught instanceof MyInstantsError ? caught.reason : "unavailable" };
    }
}
