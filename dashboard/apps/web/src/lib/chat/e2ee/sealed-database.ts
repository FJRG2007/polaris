/**
 * An IndexedDB database of one device that keeps its entries sealed: opened
 * with a non-extractable AES-256-GCM key made on first use and kept inside it.
 * Shared by the search index and the opened-message store.
 */

const WRAP = "wrap";
const WRAP_RECORD = "wrap";
const MAX_DEVICE_LENGTH = 200;

export function requested<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

export function committed(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
    });
}

export function sealedDatabaseName(prefix: string, device: string): string {
    if (typeof device !== "string" || !device.trim() || device.length > MAX_DEVICE_LENGTH)
        throw new TypeError(`the device id must be a non-empty string of at most ${MAX_DEVICE_LENGTH} characters`);
    return `${prefix}${device}`;
}

/** Open `prefix + device`, making its stores (`create`) and its key on first use. */
export async function openSealedDatabase(
    prefix: string,
    device: string,
    factory: IDBFactory,
    create: (db: IDBDatabase) => void
): Promise<{ db: IDBDatabase; wrap: CryptoKey }> {
    const request = factory.open(sealedDatabaseName(prefix, device), 1);
    request.onupgradeneeded = () => {
        request.result.createObjectStore(WRAP);
        create(request.result);
    };
    const db = await requested(request);
    const read = () => requested(db.transaction(WRAP, "readonly").objectStore(WRAP).get(WRAP_RECORD)) as Promise<CryptoKey | undefined>;
    const known = await read();
    if (known) return { db, wrap: known };
    const made = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const write = db.transaction(WRAP, "readwrite", { durability: "strict" });
    // `add`: a second tab that made its own key first keeps it, and this one reads it back.
    write.objectStore(WRAP).add(made, WRAP_RECORD);
    await committed(write).catch(() => undefined);
    const settled = await read();
    if (!settled) throw new Error("this device's sealed database could not keep its key");
    return { db, wrap: settled };
}
