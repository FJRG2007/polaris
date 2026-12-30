"use server";

/**
 * What the public pages may ask, signed in or not. Each validates its input;
 * signing up is rate limited, and a link's token is the only key to the
 * subscription it names.
 */

import { host } from "@polaris/app-host";
import * as subscriptions from "../lib/subscriptions";
import { invalid, settle, type Outcome } from "../lib/outcome";
import { followInput, preferencesInput, subscribeInput, tokenInput } from "../model/subscriptions";

/** Nobody has to be signed in: the gate lets every visitor through. */
const anybody = async () => ({ id: "" });

export async function subscribeAction(input: unknown): Promise<Outcome<object>> {
    const parsed = subscribeInput.safeParse(input);
    if (!parsed.success) return invalid();
    return settle(anybody, async () => {
        await subscriptions.subscribe(parsed.data, await host.i18nRequest.getLocale());
        return {};
    });
}

export async function confirmSubscriptionAction(input: unknown): Promise<Outcome<object>> {
    const parsed = preferencesInput.safeParse(input);
    if (!parsed.success) return invalid();
    return settle(anybody, async () => {
        await subscriptions.confirmSubscription(parsed.data.token, parsed.data.componentIds);
        return {};
    });
}

export async function unsubscribeAction(input: unknown): Promise<Outcome<object>> {
    const parsed = tokenInput.safeParse(input);
    if (!parsed.success) return invalid();
    return settle(anybody, async () => {
        await subscriptions.unsubscribe(parsed.data.token);
        return {};
    });
}

export async function followAction(input: unknown): Promise<Outcome<object>> {
    const parsed = followInput.safeParse(input);
    if (!parsed.success) return invalid();
    return settle(
        () => host.session.requireUser(),
        async (userId) => {
            const { slug, follow } = parsed.data;
            await subscriptions.setFollow(
                slug,
                userId,
                follow,
                await host.i18nRequest.getLocale()
            );
            return {};
        }
    );
}
