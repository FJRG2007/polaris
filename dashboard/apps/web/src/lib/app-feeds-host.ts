/**
 * Host API 1.12: one installed app reading another's data feed (`feeds` in both
 * manifests, `@polaris/core` app-feeds). Core names neither app: a consumer
 * finds who provides a contract it declared, and reads one provider for a
 * person who holds that provider's permission for the feed. The provider's
 * bundle answers (`AppExtension.feedHandlers`); a refusal it gives is passed
 * on as it said it, anything it throws is logged and answered without
 * internals, and an answer over the cap is refused.
 */

import * as core from "@polaris/core";
import { sessionCan } from "@/lib/session";
import { actingUser } from "@/lib/mcp/acting-user";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { installedExtensions } from "@/lib/app-extensions/installed";

/**
 * The host's own screens (the Router among them) are not an app and have no manifest
 * to declare a feed in: they read as this consumer, and still only reach a provider a
 * person holds the permission of.
 */
export const HOST_CONSUMER = "polaris";
const declares = (consumer: string, contract: string) => consumer === HOST_CONSUMER || core.appConsumesFeed(consumer, contract);

/** The most a single feed answer may weigh, as JSON. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

export interface FeedProvider {
    readonly app: string;
    readonly appName: string;
}

/** The installed apps providing `contract` that `userId` may read, when `consumer` declared it consumes it. */
export async function feedProviders(consumer: string, contract: string, userId: string): Promise<FeedProvider[]> {
    if (!declares(consumer, contract)) return [];
    const user = await actingUser(userId);
    if (!user) return [];
    const offered = core.appFeedProviders(contract).filter((one) => one.app !== consumer);
    const usable = await Promise.all(
        offered.map(async (one) => (await isAppInstalled(one.app)) && (await sessionCan(user, one.permission as core.Permission)) && installedExtensions().some((extension) => extension.id === one.app && extension.feedHandlers))
    );
    return offered.filter((_, index) => usable[index]).map((one) => ({ app: one.app, appName: one.appName }));
}

/** `provider`'s answer to `contract` for `userId`, read by `consumer`. */
export async function readFeed(
    consumer: string,
    provider: string,
    contract: string,
    userId: string,
    input: Readonly<Record<string, unknown>>
): Promise<{ readonly output?: unknown; readonly refused?: string }> {
    if (!declares(consumer, contract)) return { refused: "This app did not declare the feed it asked for." };
    const declared = core.appFeedProviders(contract).find((one) => one.app === provider);
    if (!declared || !(await isAppInstalled(provider))) return { refused: "The app that provided this is no longer installed." };
    const user = await actingUser(userId);
    if (!user || !(await sessionCan(user, declared.permission as core.Permission))) return { refused: "You no longer have access to this in the app that provides it." };
    const extension = installedExtensions().find((one) => one.id === provider);
    const handler = extension?.feedHandlers ? (await extension.feedHandlers())[contract] : undefined;
    if (!handler) return { refused: "The app that provides this does not answer it in this version." };
    let answer: Awaited<ReturnType<typeof handler>>;
    try {
        answer = await handler(input, { userId, consumer });
    } catch (caught) {
        console.error(`polaris: ${provider} failed to answer the ${contract} feed for ${consumer}:`, caught);
        return { refused: "The app that provides this could not answer. Try again in a moment." };
    }
    if (answer.refused) return { refused: answer.refused.slice(0, 300) };
    if (JSON.stringify(answer.output ?? null).length > MAX_ANSWER_BYTES) {
        console.error(`polaris: ${provider} answered the ${contract} feed over the size cap`);
        return { refused: "The answer was too large. Ask for a shorter period." };
    }
    return { output: answer.output };
}
