/**
 * The signed AI provider feed: curated provider records an installed Polaris
 * picks up without a new image, the way it picks up apps (`runtime-catalog.ts`).
 *
 * CI writes the feed from the same table the image carries
 * (`scripts/provider-catalog.mjs` over `model-providers.ts`), signs it with the
 * add-ons key the dashboard already trusts, and puts it on the `app-catalog`
 * release beside the app catalog. A provider added, corrected, deprecated or
 * removed on main therefore reaches every install within a day, the limited
 * edition included - nothing here needs the host daemon or the updater.
 *
 * Trust and failure rules, the app catalog's:
 *   - bytes are taken only with a valid Ed25519 signature over exactly them,
 *     and a document whose `kind` is not `ai-providers` is not this feed;
 *   - a copy issued earlier than the one held is never taken, so replaying an
 *     old signed feed cannot undo a deprecation;
 *   - each record is validated on its own (`provider-record.ts`): a bad one is
 *     skipped and named, never the whole feed;
 *   - the last good copy is kept on the data volume and checked again when it
 *     is read back, so a restart offline keeps what it had, and with no copy at
 *     all the image's own table is the catalog - the default and the floor.
 *
 * Server-only.
 */

import { join } from "node:path";
import { prisma } from "@polaris/db";
import { bundleRoot } from "@/lib/app-bundles/store";
import { follow, readCapped } from "@/lib/safe-fetch";
import { catalogSigned } from "@/lib/device-plugins-catalog";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { holdFeedRecords } from "@/lib/integrations/provider-catalog-snapshot";
import { readProviderFeed, type ProviderFeed } from "@/lib/integrations/provider-record";

/** Where CI publishes it: the release the app catalog lives on. */
export const PROVIDER_FEED_URL = "https://github.com/FJRG2007/polaris/releases/download/app-catalog/ai-providers.json";

/** The largest feed read. Records are a few hundred bytes each. */
export const PROVIDER_FEED_MAX_BYTES = 8 * 1024 * 1024;

const STATE_ID = "feed";
const FILE = "ai-providers.json";

type State = { issued: string | null; restored: boolean; refreshing: Promise<FeedRefresh> | null };

const state: State = ((globalThis as Record<symbol, unknown>)[Symbol.for("polaris.provider-feed")] ??= {
    issued: null,
    restored: false,
    refreshing: null
}) as State;

export type FeedRefresh =
    | { state: "taken"; providers: number; skipped: number }
    | { state: "kept" }
    | { state: "failed"; error: string };

/** The feed in `bytes`, or null unless `signature` is a trusted key's over exactly them. */
export function openProviderFeed(
    bytes: Uint8Array,
    signature: string,
    keys?: Parameters<typeof catalogSigned>[2]
): ProviderFeed | null {
    if (bytes.byteLength > PROVIDER_FEED_MAX_BYTES || !catalogSigned(bytes, signature, keys)) return null;
    try {
        return readProviderFeed(JSON.parse(Buffer.from(bytes).toString("utf8")));
    } catch {
        return null;
    }
}

/** Whether a feed issued at `next` may replace one issued at `held`. Pure. */
export function feedIsNewerOrSame(next: string, held: string | null): boolean {
    return !held || Date.parse(next) >= Date.parse(held);
}

function cacheDir(): string {
    return join(bundleRoot(), ".catalog");
}

function logSkipped(feed: ProviderFeed): void {
    for (const entry of feed.skipped)
        console.error(`polaris: provider feed record ${entry.slug} skipped (${entry.why})`);
}

/**
 * Read the kept copy back, once per process, before the catalog is seeded:
 * so a boot writes the feed's records rather than briefly putting the image's
 * older ones back. Never throws.
 */
export async function restoreProviderFeed(): Promise<void> {
    if (state.restored) return;
    state.restored = true;
    try {
        const [bytes, signature] = await Promise.all([
            readFile(join(cacheDir(), FILE)),
            readFile(join(cacheDir(), `${FILE}.sig`), "utf8")
        ]);
        const feed = openProviderFeed(bytes, signature);
        if (feed && feedIsNewerOrSame(feed.issued, state.issued)) {
            state.issued = feed.issued;
            holdFeedRecords(feed.providers);
        }
    } catch {
        // Nothing kept yet, or a copy that does not check out: the image's table stands.
    }
}

async function keep(bytes: Uint8Array, signature: Uint8Array): Promise<void> {
    const dir = cacheDir();
    await mkdir(dir, { recursive: true });
    // Signature first, then the bytes, each by rename: a copy cut short never checks out.
    for (const [name, data] of [[`${FILE}.sig`, signature], [FILE, bytes]] as const) {
        const temp = join(dir, `${name}.${process.pid}.${Date.now()}.tmp`);
        await writeFile(temp, data);
        await rename(temp, join(dir, name));
    }
}

async function download(url: string, max: number): Promise<Uint8Array | null> {
    const response = await follow(new URL(url), "application/json,application/octet-stream,*/*", undefined, 20_000);
    if (!response || !response.ok) return null;
    return readCapped(response, max);
}

async function remember(data: { issued?: Date; providers?: number; lastError: string | null }): Promise<void> {
    await prisma.modelProviderIndexState
        .upsert({
            where: { id: STATE_ID },
            create: { id: STATE_ID, refreshedAt: new Date(), ...data },
            update: { refreshedAt: new Date(), ...data }
        })
        .catch(() => undefined);
}

/**
 * Fetch the feed and, when it is signed and not older than the one held, write
 * its records into the catalog. `apply` is the catalog's own seeding, passed
 * in so this module does not import the store's writer (which imports it).
 */
export function refreshProviderFeed(apply: () => Promise<unknown>): Promise<FeedRefresh> {
    state.refreshing ??= (async (): Promise<FeedRefresh> => {
        try {
            await restoreProviderFeed();
            const [bytes, signature] = await Promise.all([
                download(PROVIDER_FEED_URL, PROVIDER_FEED_MAX_BYTES),
                download(`${PROVIDER_FEED_URL}.sig`, 1_024)
            ]);
            if (!bytes || !signature) {
                await remember({ lastError: "provider feed unreachable" });
                return { state: "failed", error: "unreachable" };
            }
            const feed = openProviderFeed(bytes, Buffer.from(signature).toString("utf8"));
            if (!feed) {
                await remember({ lastError: "provider feed did not check out" });
                return { state: "failed", error: "unsigned" };
            }
            if (!feedIsNewerOrSame(feed.issued, state.issued)) return { state: "kept" };
            logSkipped(feed);
            state.issued = feed.issued;
            holdFeedRecords(feed.providers);
            await keep(bytes, signature).catch((error: unknown) =>
                console.error("polaris: provider feed not kept:", error instanceof Error ? error.message : "unknown")
            );
            await apply();
            await remember({ issued: new Date(feed.issued), providers: feed.providers.length, lastError: null });
            return { state: "taken", providers: feed.providers.length, skipped: feed.skipped.length };
        } catch (error) {
            const message = error instanceof Error ? error.message : "unknown";
            await remember({ lastError: message.slice(0, 500) });
            return { state: "failed", error: message };
        } finally {
            state.refreshing = null;
        }
    })();
    return state.refreshing;
}

/** Forget what is held. For tests. */
export function resetProviderFeed(): void {
    state.issued = null;
    state.restored = false;
    state.refreshing = null;
    holdFeedRecords(null);
}
