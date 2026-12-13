/**
 * What a field shows when the lookup guard refused it.
 *
 * `guardedLookup` throws `LookupThrottled` from deep inside a service; every
 * action or route that ends in a lookup turns it into this one sentence rather
 * than a generic failure or an error page. Anything else is not this module's
 * to answer and is thrown on unchanged.
 */

import { LookupThrottled, throttledMinutes } from "@/lib/people/lookup-guard";

/** The sentence for a throttled lookup, or null when `caught` is anything else. */
export async function throttledMessage(caught: unknown): Promise<string | null> {
    if (!(caught instanceof LookupThrottled)) return null;
    // Loaded on use: the request's translator reaches the session, and the
    // services that rethrow through here are imported far from any request.
    const { getTranslations } = await import("@/lib/i18n/request");
    return (await getTranslations("components"))("directory.throttled", {
        minutes: throttledMinutes(caught)
    });
}

/** `{ error }` for a throttled lookup; rethrows anything else. */
export async function refuseThrottled(caught: unknown): Promise<{ error: string }> {
    const message = await throttledMessage(caught);
    if (message === null) throw caught;
    return { error: message };
}

/** Run `work`, answering a throttled lookup with `{ error }` instead of a throw. */
export async function unlessThrottled<T>(work: () => Promise<T>): Promise<T | { error: string }> {
    try {
        return await work();
    } catch (caught) {
        return refuseThrottled(caught);
    }
}
