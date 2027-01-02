/**
 * The messages this device already opened, kept so a conversation draws them at
 * once when it is opened again, restart included, without loading the MLS
 * device or asking the server (docs/chat-e2ee-mls.md, "Opened messages").
 *
 * Kept as the search index is (`sealed-search-index.ts`): one database per
 * device (`polaris-mls-opened/<device>`), every entry sealed under a
 * non-extractable AES-256-GCM key kept beside it, and deleted with the device
 * when its account signs out of this browser. Nothing here leaves the device.
 *
 *     sealed = AES-256-GCM(wrap, iv = random 96 bits, content, aad = [LABEL, device, channel, id, version])
 *
 * Bounded: the newest `KEPT_PER_CONVERSATION` messages of each conversation and
 * `KEPT_LIMIT` in all (message ids are UUIDv7, so the lowest is the oldest).
 * A message past its disappearing time is never answered and is dropped.
 */

import { openSealedDatabase, sealedDatabaseName, requested, committed } from "./sealed-database";

const PREFIX = "polaris-mls-opened/";
const ENTRIES = "entries";
const BY_CONVERSATION = "conversation";
const LABEL = "polaris/chat-e2ee/opened/v1";
export const KEPT_PER_CONVERSATION = 200;
export const KEPT_LIMIT = 5_000;

/** One opened message as it is handed in to be kept. */
export interface KeptOpened {
    readonly id: string;
    /** When this version was last edited (absent if never). */
    readonly editedAt?: string;
    /** When it disappears (absent if never). */
    readonly expiresAt?: string;
    /** The encoded content (`encodeSealedContent`). */
    readonly content: Uint8Array;
}

interface StoredOpened {
    readonly channel: string;
    readonly version: string;
    readonly expiresAt?: string;
    readonly iv: Uint8Array;
    readonly sealed: Uint8Array;
}

const expired = (expiresAt: string | undefined, now: number): boolean => Boolean(expiresAt) && Date.parse(expiresAt!) <= now;

export class SealedOpenedStore {
    private closed = false;

    private constructor(
        private readonly db: IDBDatabase,
        private readonly device: string,
        private readonly wrap: CryptoKey
    ) {
        db.onversionchange = () => this.close();
    }

    static async open(device: string, factory: IDBFactory = globalThis.indexedDB): Promise<SealedOpenedStore> {
        const { db, wrap } = await openSealedDatabase(PREFIX, device, factory, (database) => {
            database.createObjectStore(ENTRIES).createIndex(BY_CONVERSATION, "channel");
        });
        return new SealedOpenedStore(db, device, wrap);
    }

    /** Delete a device's copy and everything in it. */
    static async destroy(device: string, factory: IDBFactory = globalThis.indexedDB): Promise<void> {
        await requested(factory.deleteDatabase(sealedDatabaseName(PREFIX, device)));
    }

    /** The kept content of these versions; one not kept, expired or unreadable is left out. */
    async read(channelId: string, wanted: readonly { readonly id: string; readonly editedAt?: string }[]): Promise<ReadonlyMap<string, Uint8Array>> {
        const out = new Map<string, Uint8Array>();
        if (this.closed || !wanted.length) return out;
        const store = this.db.transaction(ENTRIES, "readonly").objectStore(ENTRIES);
        const found = await Promise.all(wanted.map(async (ref) => [ref, (await requested(store.get(ref.id))) as StoredOpened | undefined] as const));
        const now = Date.now();
        const gone: string[] = [];
        await Promise.all(
            found.map(async ([ref, stored]) => {
                if (!stored) return;
                if (expired(stored.expiresAt, now)) return void gone.push(ref.id);
                if (stored.channel !== channelId || stored.version !== (ref.editedAt ?? "")) return;
                try {
                    const plain = await crypto.subtle.decrypt(
                        { name: "AES-GCM", iv: new Uint8Array(stored.iv), additionalData: this.aad(channelId, ref.id, stored.version) },
                        this.wrap,
                        new Uint8Array(stored.sealed)
                    );
                    out.set(ref.id, new Uint8Array(plain));
                } catch {
                    gone.push(ref.id);
                }
            })
        );
        await this.forget(gone);
        return out;
    }

    async keep(channelId: string, entries: readonly KeptOpened[]): Promise<void> {
        const now = Date.now();
        const sealed = await Promise.all(
            entries
                .filter((entry) => !expired(entry.expiresAt, now))
                .map(async (entry) => {
                    const version = entry.editedAt ?? "";
                    const iv = crypto.getRandomValues(new Uint8Array(12));
                    const bytes = await crypto.subtle.encrypt(
                        { name: "AES-GCM", iv, additionalData: this.aad(channelId, entry.id, version) },
                        this.wrap,
                        new Uint8Array(entry.content)
                    );
                    const stored: StoredOpened = { channel: channelId, version, ...(entry.expiresAt ? { expiresAt: entry.expiresAt } : {}), iv, sealed: new Uint8Array(bytes) };
                    return [entry.id, stored] as const;
                })
        );
        if (this.closed || !sealed.length) return;
        const transaction = this.db.transaction(ENTRIES, "readwrite");
        for (const [id, stored] of sealed) transaction.objectStore(ENTRIES).put(stored, id);
        await committed(transaction);
        await this.trim(channelId);
    }

    async forget(ids: readonly string[]): Promise<void> {
        if (this.closed || !ids.length) return;
        const transaction = this.db.transaction(ENTRIES, "readwrite");
        for (const id of ids) transaction.objectStore(ENTRIES).delete(id);
        await committed(transaction);
    }

    async forgetConversation(channelId: string): Promise<void> {
        await this.forget(await this.idsIn(channelId));
    }

    close(): void {
        this.closed = true;
        this.db.close();
    }

    /** The ids kept of a conversation, oldest first. */
    private async idsIn(channelId: string): Promise<string[]> {
        if (this.closed) return [];
        const index = this.db.transaction(ENTRIES, "readonly").objectStore(ENTRIES).index(BY_CONVERSATION);
        return (await requested(index.getAllKeys(channelId))).map(String).sort();
    }

    private async trim(channelId: string): Promise<void> {
        const here = await this.idsIn(channelId);
        await this.forget(here.slice(0, Math.max(0, here.length - KEPT_PER_CONVERSATION)));
        if (this.closed) return;
        const count = await requested(this.db.transaction(ENTRIES, "readonly").objectStore(ENTRIES).count());
        if (count <= KEPT_LIMIT) return;
        // Keys come back lowest first: the oldest messages.
        const oldest = await requested(this.db.transaction(ENTRIES, "readonly").objectStore(ENTRIES).getAllKeys(null, count - KEPT_LIMIT));
        await this.forget(oldest.map(String));
    }

    private aad(channelId: string, id: string, version: string): Uint8Array<ArrayBuffer> {
        return new TextEncoder().encode(JSON.stringify([LABEL, this.device, channelId, id, version]));
    }
}
