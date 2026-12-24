/**
 * Files on this computer, opened without being uploaded.
 *
 * Where the browser has the File System Access API (Chromium, and so Polaris
 * Desktop) a file is held by its handle: saving writes to the same file, and the
 * handle can be kept in IndexedDB so it is offered again next time. Firefox and
 * Safari have no such thing, so there a file is read into the tab and saving
 * downloads a copy.
 *
 * Nothing here talks to the server. That is the whole promise of the screen.
 *
 * Caveats of the API this is written around:
 *
 * - Write access is asked for separately from read access, lasts only as long as
 *   the tab, and may only be asked from inside a press - so it is asked before
 *   any slow work of preparing the bytes (`prepare`).
 * - A handle out of IndexedDB has no access at all until it is asked again.
 * - `createWritable` writes beside the file and swaps it in on `close`, so a
 *   save that fails leaves the old file as it was.
 */

import type { LocalSink } from "@/app/(app)/drive/viewer/types";
import type { SaveProblem } from "@/app/(app)/drive/viewer/save";
import { downloadBytes } from "@/lib/download";

type Access = { mode: "readwrite" };

/** The parts of a handle that TypeScript's DOM library does not declare yet. */
export type LocalHandle = FileSystemFileHandle & {
    queryPermission?: (access: Access) => Promise<PermissionState>;
    requestPermission?: (access: Access) => Promise<PermissionState>;
};

type Picker = (options?: { multiple?: boolean }) => Promise<LocalHandle[]>;

/** A file somebody chose: with a handle where the browser gives one. */
export interface ChosenFile {
    readonly file: File;
    readonly handle: LocalHandle | null;
}

function picker(): Picker | null {
    if (typeof window === "undefined") return null;
    return (window as unknown as { showOpenFilePicker?: Picker }).showOpenFilePicker ?? null;
}

/** Whether a file opened here can be written back to. */
export function canWriteBack(): boolean {
    return picker() !== null;
}

/** Ask for a file with the browser's own chooser; null when it was closed. Only
 *  where `canWriteBack` - elsewhere the screen uses a file input. */
export async function pickLocalFile(): Promise<ChosenFile | null> {
    const open = picker();
    if (!open) return null;
    try {
        const [handle] = await open({ multiple: false });
        return handle ? { file: await handle.getFile(), handle } : null;
    } catch (caught) {
        if (caught instanceof DOMException && caught.name === "AbortError") return null;
        throw caught;
    }
}

type HandleItem = DataTransferItem & {
    getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
};

/**
 * The first file of a drop. Both readings are started before anything is
 * awaited: the items of a drop are gone once the event has been handled.
 */
export async function droppedFile(transfer: DataTransfer): Promise<ChosenFile | null> {
    const item = Array.from(transfer.items ?? []).find((one) => one.kind === "file") as
        HandleItem | undefined;
    const plain = item?.getAsFile() ?? transfer.files?.[0] ?? null;
    const asked = item?.getAsFileSystemHandle?.();
    const handle = asked ? await asked.catch(() => null) : null;
    if (handle?.kind === "file") {
        const held = handle as LocalHandle;
        return { file: await held.getFile(), handle: held };
    }
    // A folder has no bytes of its own.
    if (handle?.kind === "directory") return null;
    return plain ? { file: plain, handle: null } : null;
}

/** A file dropped on another Office screen, waiting for this one to mount. */
let waiting: ChosenFile | null = null;

export function handOver(chosen: ChosenFile): void {
    waiting = chosen;
}

export function takeHandedOver(): ChosenFile | null {
    const chosen = waiting;
    waiting = null;
    return chosen;
}

/** One file open in the tab: what its editor saves through. */
export interface LocalSession extends LocalSink {
    readonly id: string;
    readonly name: string;
    /** Where the editor reads the bytes it opened with. */
    readonly openedUrl: string;
    /** The file as last read or written. */
    current(): File;
    /** Whether the editor holds changes the file does not. */
    dirty(): boolean;
    /** Ctrl+S, when an editor has a save to offer. */
    save(): void;
    dispose(): void;
}

function problemOf(caught: unknown): SaveProblem {
    const name = caught instanceof DOMException ? caught.name : "";
    if (name === "NotAllowedError" || name === "SecurityError") return "denied";
    if (name === "NoModificationAllowedError" || name === "InvalidStateError") return "locked";
    if (name === "QuotaExceededError") return "storageFull";
    if (name === "NotFoundError") return "unavailable";
    return "failed";
}

export function openSession(chosen: ChosenFile, onDirty: (dirty: boolean) => void): LocalSession {
    const { handle } = chosen;
    let file = chosen.file;
    const openedUrl = URL.createObjectURL(file);
    let latestUrl = openedUrl;
    let dirty = false;
    let saver: (() => void) | null = null;

    const allow = async (): Promise<boolean> => {
        if (!handle?.requestPermission) return true;
        if ((await handle.queryPermission?.({ mode: "readwrite" })) === "granted") return true;
        return (await handle.requestPermission({ mode: "readwrite" })) === "granted";
    };

    return {
        id: crypto.getRandomValues(new Uint32Array(2)).join("-"),
        name: file.name,
        openedUrl,
        writable: handle !== null,
        current: () => file,
        url: () => latestUrl,
        dirty: () => dirty,
        save: () => saver?.(),
        setDirty(next) {
            if (next === dirty) return;
            dirty = next;
            onDirty(next);
        },
        bindSave(next) {
            saver = next;
        },
        async prepare() {
            try {
                return (await allow()) ? null : "denied";
            } catch (caught) {
                return problemOf(caught);
            }
        },
        async write(body) {
            if (!handle) {
                downloadBytes(body, file.name);
                return null;
            }
            try {
                if (!(await allow())) return "denied";
                // Another program saved it since: writing now would undo that.
                if ((await handle.getFile()).lastModified !== file.lastModified) return "changedOnDisk";
                const stream = await handle.createWritable();
                try {
                    await stream.write(body);
                    await stream.close();
                } catch (caught) {
                    await stream.abort().catch(() => undefined);
                    throw caught;
                }
                file = await handle.getFile();
                if (latestUrl !== openedUrl) URL.revokeObjectURL(latestUrl);
                latestUrl = URL.createObjectURL(file);
                return null;
            } catch (caught) {
                return problemOf(caught);
            }
        },
        dispose() {
            URL.revokeObjectURL(openedUrl);
            if (latestUrl !== openedUrl) URL.revokeObjectURL(latestUrl);
        }
    };
}

/* -------------------------------------------------------------------------- */
/* Recent files                                                                */
/* -------------------------------------------------------------------------- */

export interface RecentFile {
    readonly id: string;
    /** The account it was opened under: a browser can be shared. */
    readonly owner: string;
    readonly name: string;
    readonly handle: LocalHandle;
    readonly openedAt: number;
}

export const RECENT_MAX = 20;
const DATABASE = "polaris-office-local";
const STORE = "recent";

function database(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DATABASE, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: "id" });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function inStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await database();
    try {
        return await new Promise<T>((resolve, reject) => {
            const transaction = db.transaction(STORE, mode);
            const request = run(transaction.objectStore(STORE));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onerror = () => reject(transaction.error);
            transaction.onabort = () => reject(transaction.error);
        });
    } finally {
        db.close();
    }
}

/** This account's recent files, the last opened first. Empty where the browser
 *  keeps nothing (a private window) - the list is a convenience. */
export async function recentFiles(owner: string): Promise<RecentFile[]> {
    try {
        const all = await inStore<RecentFile[]>("readonly", (store) => store.getAll());
        return all.filter((one) => one.owner === owner).sort((a, b) => b.openedAt - a.openedAt);
    } catch {
        return [];
    }
}

export async function rememberFile(owner: string, handle: LocalHandle): Promise<void> {
    try {
        const held = await recentFiles(owner);
        let id = crypto.getRandomValues(new Uint32Array(2)).join("-");
        for (const one of held) {
            if (one.name === handle.name && (await one.handle.isSameEntry(handle))) id = one.id;
        }
        const kept: RecentFile = { id, owner, name: handle.name, handle, openedAt: Date.now() };
        await inStore("readwrite", (store) => store.put(kept));
        const rest = held.filter((one) => one.id !== id);
        for (const old of rest.slice(RECENT_MAX - 1)) await forgetFile(old.id);
    } catch {
        // Not kept: the file still opens.
    }
}

export async function forgetFile(id: string): Promise<void> {
    await inStore("readwrite", (store) => store.delete(id)).catch(() => undefined);
}

/** Open one again. Read access has to be given afresh, from inside the press. */
export async function reopen(recent: RecentFile): Promise<ChosenFile | null> {
    const granted = await recent.handle.requestPermission?.({ mode: "readwrite" });
    if (granted && granted !== "granted") return null;
    return { file: await recent.handle.getFile(), handle: recent.handle };
}
