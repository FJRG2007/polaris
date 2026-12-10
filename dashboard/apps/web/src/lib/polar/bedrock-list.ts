/**
 * What an Amazon Bedrock key's account can call, kept per key for the picker.
 *
 * Read with the key itself (`listBedrock`: ListFoundationModels and
 * ListInferenceProfiles), so it is the account's list and not the index's.
 * Stale-while-revalidate: whatever was read last is answered at once, however
 * old, and a due one is read again behind it; the picker never waits on AWS.
 * Nothing kept yet answers null (and starts the read), which the picker shows
 * as the index's list. A list is kept a day, one that could not be read for
 * five minutes (an hour when the key lacks the permission). A key saved or
 * edited is a new key, so it is read afresh (`warmBedrockList` starts it on
 * save). Held in this process, at most `KEPT_MOST` lists.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { readCloudSecret } from "@/lib/agents/cloud-credentials";
import { BedrockListError, listBedrock, type BedrockCatalog } from "@/lib/marketplace/bedrock";

type Credential = NonNullable<ReturnType<typeof readCloudSecret>>;
type Bedrock = Extract<Credential, { provider: "amazon-bedrock" }>;

export type BedrockReader = (credential: Bedrock) => Promise<BedrockCatalog>;

export interface BedrockSnapshot {
    region: string;
    /** The account's lists, or null when they could not be read. */
    catalog: BedrockCatalog | null;
    /** Why there is none: the key lacks the permission, or the read failed. */
    unreadable: "permission" | "failed" | null;
}

const READ_MS = 24 * 60 * 60 * 1000;
const FAILED_MS = 5 * 60 * 1000;
const DENIED_MS = 60 * 60 * 1000;
const KEPT_MOST = 500;

const kept = new Map<string, { snapshot: BedrockSnapshot; until: number }>();
const reading = new Map<string, Promise<void>>();

/** Which key a list belongs to: never the key itself. */
const slotOf = (secret: string) => createHash("sha256").update(secret).digest("hex").slice(0, 24);

function bedrockOf(secret: string): Bedrock | null {
    const credential = readCloudSecret(secret);
    return credential?.provider === "amazon-bedrock" ? credential : null;
}

async function refresh(slot: string, credential: Bedrock, read: BedrockReader): Promise<void> {
    let snapshot: BedrockSnapshot;
    let ttl = READ_MS;
    try {
        snapshot = { region: credential.region, catalog: await read(credential), unreadable: null };
    } catch (caught) {
        const reason = caught instanceof BedrockListError ? caught.reason : "failed";
        const before = kept.get(slot)?.snapshot;
        // A list outlives a failed read, but not the permission being taken away.
        snapshot =
            reason === "failed" && before?.catalog
                ? before
                : { region: credential.region, catalog: null, unreadable: reason };
        ttl = reason === "permission" ? DENIED_MS : FAILED_MS;
    }
    kept.delete(slot);
    if (kept.size >= KEPT_MOST) {
        const oldest = kept.keys().next().value;
        if (oldest !== undefined) kept.delete(oldest);
    }
    kept.set(slot, { snapshot, until: Date.now() + ttl });
}

function startRead(slot: string, credential: Bedrock, read: BedrockReader): Promise<void> {
    let pending = reading.get(slot);
    if (!pending) {
        pending = refresh(slot, credential, read).finally(() => reading.delete(slot));
        reading.set(slot, pending);
    }
    return pending;
}

/**
 * The last read for this key, however old, or null when nothing was read yet
 * (or the secret is not a Bedrock key). Starts a read when one is due; never waits.
 */
export function bedrockListFor(secret: string, read: BedrockReader = listBedrock): BedrockSnapshot | null {
    const credential = bedrockOf(secret);
    if (!credential) return null;
    const slot = slotOf(secret);
    const entry = kept.get(slot);
    if (!entry || entry.until <= Date.now()) void startRead(slot, credential, read);
    return entry?.snapshot ?? null;
}

/** Read this key's list now, for a key that was just saved. Resolves when read. */
export function warmBedrockList(secret: string, read: BedrockReader = listBedrock): Promise<void> {
    const credential = bedrockOf(secret);
    return credential ? startRead(slotOf(secret), credential, read) : Promise.resolve();
}

/** Forget every kept list (tests). */
export function forgetBedrockLists(): void {
    kept.clear();
    reading.clear();
}
