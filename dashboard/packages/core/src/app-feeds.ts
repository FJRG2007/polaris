/**
 * Data feeds between installed apps, declared in both manifests (`feeds`,
 * docs/addons-delivery.md). A feed is a versioned contract named by the apps
 * that use it ("venue-ledger/1"); one app's manifest says it provides it,
 * behind one of its own permissions, and another's says it consumes it. Core
 * names neither app and knows nothing of the data: it only lets a consumer
 * find the installed providers of a contract it declared, and reach one for a
 * person who holds the provider's permission. The consumer checks the answer
 * against the contract itself.
 */

import { z } from "zod";

export const FEED_CONTRACT = /^[a-z][a-z0-9-]{1,47}\/[1-9][0-9]{0,3}$/;

export interface AppFeedProvided {
    /** "<name>/<major>". */
    readonly contract: string;
    /** What the person a consumer reads for must hold: one of the provider's own permissions. */
    readonly permission: string;
}

export interface AppFeeds {
    readonly provides: readonly AppFeedProvided[];
    readonly consumes: readonly string[];
}

export interface RegisteredAppFeeds extends AppFeeds {
    readonly app: string;
    readonly appName: string;
}

const feedRegistry = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.app-feeds")] ??= new Map()) as Map<string, RegisteredAppFeeds>;

const contract = z.string().regex(FEED_CONTRACT);
const feedsSchema = z.object({
    provides: z.array(z.object({ contract, permission: z.string().regex(/^[a-z][a-z0-9-]{1,47}\.[a-z][a-z0-9.-]{0,63}$/) })).max(8),
    consumes: z.array(contract).max(8)
});

/** Records what one app's manifest declares; a provided permission outside the app's own is dropped. */
export function registerAppFeeds(app: string, appName: string, feeds: AppFeeds): void {
    const parsed = feedsSchema.safeParse(feeds);
    if (!parsed.success) {
        console.error(`polaris: ${app} declared feeds that do not parse; none are kept`);
        feedRegistry.delete(app);
        return;
    }
    const provides = parsed.data.provides.filter((feed) => feed.permission.startsWith(`${app}.`));
    feedRegistry.set(app, { app, appName, provides, consumes: [...new Set(parsed.data.consumes)] });
}

/** Forgets every app not in `keep`: an uninstalled app neither provides nor consumes. */
export function retainAppFeeds(keep: Iterable<string>): void {
    const kept = new Set(keep);
    for (const app of feedRegistry.keys()) if (!kept.has(app)) feedRegistry.delete(app);
}

/** Whether `app` declared it consumes `contract`. */
export function appConsumesFeed(app: string, feed: string): boolean {
    return feedRegistry.get(app)?.consumes.includes(feed) ?? false;
}

/** The registered apps that provide `contract`, with the permission each asks for. */
export function appFeedProviders(feed: string): { app: string; appName: string; permission: string }[] {
    return [...feedRegistry.values()].flatMap((entry) => entry.provides.filter((one) => one.contract === feed).map((one) => ({ app: entry.app, appName: entry.appName, permission: one.permission })));
}
