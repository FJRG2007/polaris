"use client";

/**
 * The encrypted Drive tree inside the Drive explorer
 * (docs/drive-e2ee-proposal.md 3.2-3.4): browse, upload, download, new
 * folder, rename, move and delete, with every name and byte opened and sealed
 * in this tab. It is the "Encrypted" location of the explorer's sidebar.
 *
 * Nothing is cached to storage: a listing held in localStorage would be the
 * clear names written to the disk this exists to keep them off. A folder seen
 * in this visit repaints from memory while it is asked again. The address
 * names the open folder by id only, so a reload opens it again without a name
 * ever reaching the URL.
 */

import { useViewOnly } from "@/components/use-view-only";
import Link from "next/link";
import { formatBytes } from "@polaris/core";
import * as tree from "@/lib/drive/e2ee/tree-client";
import * as streams from "@/lib/drive/e2ee/stream-client";
import * as zips from "@/lib/drive/e2ee/zip-client";
import { useConfirm } from "@/components/confirm-dialog";
import { ROOT_NODE_ID } from "@/lib/drive/e2ee/key-client";
import { normalizeName } from "@polaris/chat-crypto/drive-keys";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { extensionOf } from "../file-categories";
import type { ViewerKind } from "../viewer/types";
import { FileViewer, viewerKind, type ViewerTarget } from "../file-viewer";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import {
    ChevronRight,
    File,
    Folder,
    FolderInput,
    FolderPlus,
    Lock,
    MoreHorizontal,
    Square,
    Upload
} from "lucide-react";
import {
    cn,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    Input,
    Skeleton
} from "@polaris/ui";

type Crumb = { readonly id: string; readonly name: string };
type Refusal = tree.SessionRefusal;
/** The message key of each refused write. */
const WRITE_MESSAGES = {
    "name-taken": "failed",
    locked: "locked",
    "no-parent": "noParent",
    cycle: "cycle",
    tampered: "tampered",
    held: "held",
    "not-on": "notOn",
    "too-big": "tooBig",
    "file-too-large": "fileTooLarge",
    "storage-full": "storageFull",
    "too-deep": "tooDeep",
    offline: "offline",
    failed: "failed",
    stopped: "failed"
} as const;

/** What a drag of one of these rows carries: the node id, never its name. */
const DRAG_TYPE = "application/x-polaris-sealed-node";

type NameDialog =
    { readonly mode: "folder" } | { readonly mode: "rename"; readonly entry: tree.SealedEntry };

/**
 * The largest clear size each viewer is handed from a decrypted file: the
 * whole file is held in this tab's memory to be drawn, so past this it is
 * downloaded instead.
 */
const MB = 1024 * 1024;
const PREVIEW_MAX_BYTES: Partial<Record<ViewerKind, number>> = {
    image: 50 * MB,
    pdf: 100 * MB,
    video: 256 * MB,
    audio: 256 * MB,
    sheet: 25 * MB,
    doc: 25 * MB,
    markdown: 5 * MB,
    code: 5 * MB,
    text: 5 * MB
};
/** Extensions the plain-text viewer is offered for; anything else without a viewer of its own is downloaded. */
const PLAIN_TEXT = new Set([
    "txt",
    "text",
    "log",
    "json",
    "xml",
    "yaml",
    "yml",
    "ini",
    "cfg",
    "conf",
    "toml",
    "env",
    "srt",
    "vtt"
]);

/**
 * Whether the Drive viewer can draw a file from its bytes alone. Slides are
 * rendered by the server, which holds no key, so they are downloaded instead;
 * so is a file only the plain-text fallback would take (a binary of no known
 * kind), and one past its viewer's size ceiling.
 */
export function previewable(name: string, size?: number | null, mimeType?: string | null): boolean {
    const kind = viewerKind(name);
    if (kind === "none" || kind === "slides") return false;
    if (kind === "text" && !PLAIN_TEXT.has(extensionOf(name)) && !mimeType?.startsWith("text/"))
        return false;
    const ceiling = PREVIEW_MAX_BYTES[kind];
    return ceiling === undefined || size === null || size === undefined || size <= ceiling;
}

/** Writes that leave nothing for the next file of a batch to do differently: the batch stops there. */
const BATCH_ENDS: ReadonlyArray<tree.WriteError | "stopped"> = [
    "held",
    "not-on",
    "locked",
    "stopped"
];

/**
 * The files of a drop, and how many folders it held. A folder dropped from
 * the desktop arrives as an entry of no size and no type, which no upload
 * could read; it is counted, never sent.
 */
export function droppedFiles(transfer: DataTransfer): { files: File[]; folders: number } {
    const items = [...(transfer.items ?? [])].filter((item) => item.kind === "file");
    if (items.length > 0 && items.every((item) => typeof item.webkitGetAsEntry === "function")) {
        const files: File[] = [];
        let folders = 0;
        for (const item of items) {
            const entry = item.webkitGetAsEntry();
            if (entry?.isDirectory) {
                folders++;
                continue;
            }
            const file = item.getAsFile();
            if (file) files.push(file);
        }
        return { files, folders };
    }
    const all = [...transfer.files];
    const files = all.filter(
        (file) => file.size > 0 || file.type !== "" || /\.[^.]+$/.test(file.name)
    );
    return { files, folders: all.length - files.length };
}

/** Names the server would refuse, and the ones a file system cannot hold. */
export function nameProblem(name: string): "empty" | "invalid" | null {
    const trimmed = name.trim();
    if (!trimmed) return "empty";
    if (
        trimmed === "." ||
        trimmed === ".." ||
        /[/\\\u0000-\u001f]/.test(trimmed) ||
        trimmed.length > 255
    )
        return "invalid";
    return null;
}

/** The folder ids an address names, root first; anything that is not an id is dropped. */
export function pathIds(path: string): string[] {
    return path
        .split("/")
        .filter((part) =>
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part)
        );
}
export function EncryptedView(props: Parameters<typeof OwnEncryptedView>[0]) {
    const viewOnly = useViewOnly();
    const t = useTranslations("drive");
    // Somebody else's sealed files are never asked for from a view as them.
    if (viewOnly) return <p className="p-4 text-sm text-muted-foreground">{t("encrypted.viewOnly")}</p>;
    return <OwnEncryptedView {...props} />;
}

function OwnEncryptedView({
    write,
    path = "",
    visit = 0,
    onPathChange
}: {
    write: boolean;
    path?: string;
    /** Counts clicks on the location itself, which always lands on its top folder. */
    visit?: number;
    onPathChange?: (path: string) => void;
}) {
    const t = useTranslations("drive");
    const [confirm, confirmDialog] = useConfirm();
    const session = useRef<tree.DriveSession | null>(null);
    const memory = useRef(new Map<string, tree.SealedEntry[]>());
    const [refusal, setRefusal] = useState<Refusal | null>(null);
    const [trail, setTrail] = useState<Crumb[]>([{ id: ROOT_NODE_ID, name: "" }]);
    const [entries, setEntries] = useState<tree.SealedEntry[] | null>(null);
    const [failed, setFailed] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    /** Stops the file being decrypted, while one is. */
    const [stopOpening, setStopOpening] = useState<(() => void) | null>(null);
    /** Folders whose listing stopped at `tree.LIST_MAX`. */
    const truncated = useRef(new Set<string>());
    const [cut, setCut] = useState(false);
    const uploading = useRef(false);
    /** The upload's own status line, put back when a shorter step ends during it. */
    const uploadBusy = useRef<string | null>(null);
    const [dialog, setDialog] = useState<NameDialog | null>(null);
    const [draft, setDraft] = useState("");
    const [moving, setMoving] = useState<tree.SealedEntry | null>(null);
    const [dropping, setDropping] = useState(false);
    const [dropOn, setDropOn] = useState<string | null>(null);
    const [viewing, setViewing] = useState<{ url: string; target: ViewerTarget } | null>(null);
    /** Thumbnails of the pictures listed, opened in this tab, by node id. */
    const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, string>>(new Map());

    /** Thumbnails opened in this tab by node and version; null while asked, or when there is none. */
    const thumbCache = useRef(new Map<string, string | null>());
    const shownEntries = useRef(entries);
    shownEntries.current = entries;

    useEffect(() => {
        const open = session.current;
        if (!open || !entries) return;
        const cache = thumbCache.current;
        const keyOf = (entry: tree.SealedEntry) => `${entry.id}:${entry.node.versionId ?? ""}`;
        const publish = () => {
            const listed = shownEntries.current ?? [];
            const urls = new Map<string, string>();
            for (const entry of listed) {
                const url = cache.get(keyOf(entry));
                if (url) urls.set(entry.id, url);
            }
            setThumbnails(urls);
        };
        const wanted = new Set(entries.map(keyOf));
        for (const [key, url] of cache) {
            if (wanted.has(key)) continue;
            if (url) URL.revokeObjectURL(url);
            cache.delete(key);
        }
        const missing = entries.filter((entry) => !cache.has(keyOf(entry)));
        publish();
        if (missing.length === 0) return;
        for (const entry of missing) cache.set(keyOf(entry), null);
        void tree.loadThumbnails(open, missing).then((urls) => {
            for (const entry of missing) {
                const url = urls.get(entry.id);
                if (!url) continue;
                const key = keyOf(entry);
                if (session.current === open && cache.get(key) === null) cache.set(key, url);
                else URL.revokeObjectURL(url);
            }
            if (session.current === open) publish();
        });
    }, [entries]);
    useEffect(
        () => () => {
            for (const url of thumbCache.current.values()) if (url) URL.revokeObjectURL(url);
            thumbCache.current.clear();
        },
        []
    );
    const [chooseFiles, chooser] = useChooseFiles();
    const here = trail[trail.length - 1]!;
    const latestPath = useRef(path);
    latestPath.current = path;
    const pathChanged = useRef(onPathChange);
    pathChanged.current = onPathChange;
    /** The folder on screen; a listing that comes back for any other is kept in memory, never painted. */
    const shown = useRef<string>(ROOT_NODE_ID);
    const trailNow = useRef(trail);
    trailNow.current = trail;
    const previewUrl = useRef<string | null>(null);
    const streamUrl = useRef<string | null>(null);
    const idle = () => setBusy(uploadBusy.current);
    // Read through a ref so a language switch does not count as a new `load`
    // and close the session under a running upload.
    const words = useRef(t);
    words.current = t;

    const load = useCallback(async (folderId: string) => {
        const open = session.current;
        if (!open) return;
        const showing = () => shown.current === folderId && session.current === open;
        const remembered = memory.current.get(folderId);
        if (showing()) {
            setFailed(false);
            setEntries(remembered ?? null);
            setCut(truncated.current.has(folderId));
        }
        const result = await tree.listFolder(open, folderId);
        if ("error" in result) {
            if (!showing()) return;
            if (!remembered) setFailed(true);
            else setNotice(words.current("encrypted.errors.offline"));
            return;
        }
        memory.current.set(folderId, result.entries);
        if (result.truncated) truncated.current.add(folderId);
        else truncated.current.delete(folderId);
        if (showing()) {
            setEntries(result.entries);
            setCut(result.truncated);
        }
    }, []);

    const go = useCallback(
        (crumbs: Crumb[]) => {
            const folderId = crumbs[crumbs.length - 1]!.id;
            shown.current = folderId;
            setTrail(crumbs);
            setNotice(null);
            pathChanged.current?.(
                crumbs
                    .slice(1)
                    .map((crumb) => crumb.id)
                    .join("/")
            );
            void load(folderId);
        },
        [load]
    );

    /** Open the folder an address names, unless it is the one on screen. */
    const openTo = useCallback(
        async (target: string) => {
            const open = session.current;
            if (!open) return;
            const ids = pathIds(target);
            const now = trailNow.current.slice(1).map((crumb) => crumb.id);
            if (ids.join("/") === now.join("/")) return;
            const restored = ids.length > 0 ? await tree.openPath(open, ids) : [];
            if (session.current !== open) return;
            go([{ id: ROOT_NODE_ID, name: "" }, ...restored]);
        },
        [go]
    );

    useEffect(() => {
        let gone = false;
        void (async () => {
            const opened = await tree.openSession();
            if (gone) {
                if (typeof opened !== "string") tree.closeSession(opened);
                return;
            }
            if (typeof opened === "string") {
                setRefusal(opened);
                return;
            }
            // Not on `session` until the restore is done, so an address that
            // changes meanwhile is read here rather than raced by `openTo`.
            let target: string;
            let restored: { id: string; name: string }[] = [];
            do {
                target = latestPath.current;
                const ids = pathIds(target);
                restored = ids.length > 0 ? await tree.openPath(opened, ids) : [];
            } while (!gone && latestPath.current !== target);
            if (gone) {
                tree.closeSession(opened);
                return;
            }
            session.current = opened;
            const crumbs = [{ id: ROOT_NODE_ID, name: "" }, ...restored];
            shown.current = crumbs[crumbs.length - 1]!.id;
            setTrail(crumbs);
            await load(shown.current);
        })();
        return () => {
            gone = true;
            if (session.current) tree.closeSession(session.current);
            session.current = null;
        };
    }, [load]);

    // A link or the back button changed the address under the open view.
    useEffect(() => {
        void openTo(path);
    }, [path, openTo]);

    const firstVisit = useRef(visit);
    useEffect(() => {
        if (visit !== firstVisit.current) void openTo("");
    }, [visit, openTo]);

    useEffect(
        () => () => {
            if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
            previewUrl.current = null;
            if (streamUrl.current) streams.closeStream(streamUrl.current);
            streamUrl.current = null;
        },
        []
    );

    const enter = async (entry: tree.SealedEntry) => {
        const open = session.current;
        if (!open || !entry.name) return;
        if (!(await tree.openFolder(open, entry))) {
            setNotice(t("encrypted.errors.tampered"));
            return;
        }
        go([...trail, { id: entry.id, name: entry.name }]);
    };

    const writeMessage = (error: tree.WriteError | "stopped", name?: string) =>
        error === "name-taken"
            ? t("encrypted.errors.nameTaken", { name: name ?? "" })
            : t(`encrypted.errors.${WRITE_MESSAGES[error]}`);

    /** Upload `files` one after another; `said` is a notice that stays up through it (a refused folder of the same drop). */
    const upload = async (files: readonly File[], said: string | null = null) => {
        const open = session.current;
        if (!open || files.length === 0 || uploading.current) return;
        uploading.current = true;
        const folderId = here.id;
        try {
            setNotice(said);
            // The names this folder already holds answer the clash before any request.
            const taken = new Set(
                (entries ?? []).flatMap((entry) => (entry.name ? [normalizeName(entry.name)] : []))
            );
            // Every file is tried; what did not go up is counted and said once at the end.
            let failedCount = 0;
            let lastError: tree.WriteError | null = null;
            let lastName = "";
            for (const file of files) {
                const name = tree.freeName(file.name, taken);
                if (name !== file.name) {
                    const keep = await confirm({
                        title: t("encrypted.clashTitle", { name: file.name }),
                        description: t("encrypted.clashHint", { name }),
                        confirmLabel: t("encrypted.keepBoth")
                    });
                    if (!keep) continue;
                }
                taken.add(normalizeName(name));
                uploadBusy.current = t("encrypted.sealing", { name });
                setBusy(uploadBusy.current);
                const result = await tree.uploadFile(open, folderId, file, { name });
                if ("error" in result) {
                    if (result.error === "stopped") break;
                    failedCount++;
                    lastError = result.error;
                    lastName = name;
                    if (BATCH_ENDS.includes(result.error)) {
                        failedCount += files.length - files.indexOf(file) - 1;
                        break;
                    }
                }
            }
            if (lastError && files.length === 1) setNotice(writeMessage(lastError, lastName));
            else if (lastError)
                setNotice(
                    `${t("encrypted.errors.uploadsFailed", { failed: failedCount, total: files.length })} ${writeMessage(lastError, lastName)}`
                );
        } finally {
            uploadBusy.current = null;
            setBusy(null);
            uploading.current = false;
        }
        await load(folderId);
    };

    /** The file's clear bytes, opened in this tab, or null with the reason on screen. Stop ends it without a word. */
    const decrypt = async (entry: tree.SealedEntry): Promise<Blob | null> => {
        const open = session.current;
        if (!open || !entry.name) return null;
        setNotice(null);
        const stop = new AbortController();
        setStopOpening(() => () => stop.abort());
        setBusy(t("encrypted.opening", { name: entry.name }));
        const opened = await tree.openFile(open, entry, { signal: stop.signal });
        setStopOpening(null);
        if (session.current !== open) return null;
        idle();
        if ("error" in opened) {
            if (opened.error !== "stopped") setNotice(t(`encrypted.errors.${opened.error}`));
            return null;
        }
        return opened;
    };

    const download = async (entry: tree.SealedEntry) => {
        if (entry.kind === "folder") return downloadZip(entry);
        const opened = await decrypt(entry);
        if (!opened || !entry.name) return;
        save(opened, entry.name);
    };

    /** A folder as one zip, built in this tab from files it opens and verifies. */
    const downloadZip = async (folder: tree.SealedEntry) => {
        const open = session.current;
        if (!open || !folder.name) return;
        setNotice(null);
        const stop = new AbortController();
        setStopOpening(() => () => stop.abort());
        setBusy(t("encrypted.zipping", { name: folder.name }));
        let zipped: Awaited<ReturnType<typeof zips.zipFolder>>;
        try {
            zipped = await zips.zipFolder(open, folder, {
                signal: stop.signal,
                onFile: (done, total) => {
                    if (!stop.signal.aborted)
                        setBusy(
                            t("encrypted.zippingProgress", { name: folder.name ?? "", done, total })
                        );
                }
            });
        } catch {
            zipped = { error: stop.signal.aborted ? "stopped" : "failed" };
        } finally {
            setStopOpening(null);
            idle();
        }
        if (session.current !== open) return;
        if (!(zipped instanceof Blob)) {
            if (zipped.error !== "stopped")
                setNotice(
                    t(
                        `encrypted.errors.zip.${zipped.error === "too-big" ? "tooBig" : zipped.error === "too-many" ? "tooMany" : zipped.error}`
                    )
                );
            return;
        }
        save(zipped, `${folder.name}.zip`);
    };

    const save = (blob: Blob, name: string) => {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = name;
        anchor.rel = "noopener";
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        // Long enough for the browser to have taken the bytes.
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
    };

    /** Open a file in the Drive viewer from its decrypted bytes; one the viewers cannot draw in the browser is downloaded. */
    const preview = async (entry: tree.SealedEntry) => {
        if (!entry.name || !previewable(entry.name, entry.size, entry.mimeType))
            return download(entry);
        // The folder's names, read before the wait: the path is the node id, which says nothing.
        const location = [rootName, ...trail.slice(1).map((crumb) => crumb.name)].join("/");
        const target = {
            path: entry.id,
            name: entry.name,
            size: entry.size === null ? undefined : String(entry.size),
            locationLabel: location
        };
        const kind = viewerKind(entry.name);
        const open = session.current;
        // Audio and video play as they arrive and seek without downloading the
        // whole file; anything else, or a tab with no worker to stream through,
        // opens whole.
        if (open && (kind === "video" || kind === "audio")) {
            setNotice(null);
            const streamed = await streams.openStream(open, entry);
            if (streamed === "tampered") {
                setNotice(t("encrypted.errors.tampered"));
                return;
            }
            if (streamed) {
                if (streamUrl.current) streams.closeStream(streamUrl.current);
                streamUrl.current = streamed;
                setViewing({ url: streamed, target });
                return;
            }
        }
        const opened = await decrypt(entry);
        if (!opened) return;
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = URL.createObjectURL(opened);
        setViewing({
            url: previewUrl.current,
            target
        });
    };

    const closePreview = () => {
        setViewing(null);
        if (streamUrl.current) streams.closeStream(streamUrl.current);
        streamUrl.current = null;
        if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
        previewUrl.current = null;
    };

    const remove = async (entry: tree.SealedEntry) => {
        const open = session.current;
        if (!open) return;
        const ok = await confirm({
            title: t(
                entry.kind === "folder"
                    ? "encrypted.deleteFolderTitle"
                    : "encrypted.deleteFileTitle",
                { name: entry.name ?? t("encrypted.unreadable") }
            ),
            description: t("encrypted.deleteHint"),
            confirmLabel: t("encrypted.delete"),
            danger: true
        });
        if (!ok) return;
        const before = entries;
        const folderId = here.id;
        // Gone at once; put back if the server refuses.
        setEntries((list) => list?.filter((item) => item.id !== entry.id) ?? list);
        const result = await tree.deleteNode(open, entry);
        if (result !== true) {
            if (shown.current !== folderId) return;
            setEntries(before);
            setNotice(
                // Too big here is the folder's item count, not a file's size.
                result.error === "too-big" && entry.kind === "folder"
                    ? t("encrypted.errors.deleteTooBig")
                    : writeMessage(result.error)
            );
            return;
        }
        memory.current.delete(entry.id);
        await load(folderId);
    };

    /**
     * Move an item into a folder whose key is open. A name already there is
     * asked about, and kept both under the next free name when agreed.
     */
    const moveInto = async (
        entry: tree.SealedEntry,
        targetId: string,
        targetName: string
    ): Promise<boolean> => {
        const open = session.current;
        if (!open || !entry.name || targetId === entry.parentId) return false;
        setNotice(null);
        const before = entries;
        const folderId = here.id;
        // Gone from this folder at once; put back if the move is refused.
        if (entry.parentId === here.id)
            setEntries((list) => list?.filter((item) => item.id !== entry.id) ?? list);
        setBusy(t("encrypted.moving", { name: entry.name, folder: targetName }));
        let result = await tree.moveNode(open, entry, targetId);
        if ("error" in result && result.error === "name-taken") {
            const listed = await tree.listFolder(open, targetId);
            const taken = new Set(
                "entries" in listed
                    ? listed.entries.flatMap((item) =>
                          item.name ? [normalizeName(item.name)] : []
                      )
                    : []
            );
            const name = tree.freeName(entry.name, taken);
            idle();
            const keep = await confirm({
                title: t("encrypted.clashTitle", { name: entry.name }),
                description: t("encrypted.clashHint", { name }),
                confirmLabel: t("encrypted.keepBoth")
            });
            if (keep) {
                setBusy(t("encrypted.moving", { name: entry.name, folder: targetName }));
                result = await tree.moveNode(open, entry, targetId, { name });
            }
        }
        idle();
        memory.current.delete(targetId);
        if ("error" in result) {
            if (shown.current !== folderId) return false;
            setEntries(before);
            if (result.error !== "name-taken") setNotice(writeMessage(result.error, entry.name));
            return false;
        }
        memory.current.delete(entry.parentId);
        await load(folderId);
        return true;
    };

    /** A row dropped on a folder row: that folder's key is opened, then the row moves into it. */
    const dropOnFolder = async (folder: tree.SealedEntry, draggedId: string) => {
        const open = session.current;
        const dragged = entries?.find((item) => item.id === draggedId);
        if (!open || !dragged || dragged.id === folder.id || !folder.name) return;
        if (!(await tree.openFolder(open, folder))) {
            setNotice(t("encrypted.errors.tampered"));
            return;
        }
        await moveInto(dragged, folder.id, folder.name);
    };

    const submitName = async () => {
        const open = session.current;
        if (!open || !dialog || nameProblem(draft)) return;
        const name = draft.trim();
        if (dialog.mode === "rename" && name === dialog.entry.name) {
            setDialog(null);
            return;
        }
        setBusy(t("encrypted.saving"));
        const result =
            dialog.mode === "folder"
                ? await tree.createFolder(open, here.id, name)
                : await tree.renameNode(open, dialog.entry, name);
        idle();
        if ("error" in result) {
            setNotice(writeMessage(result.error, name));
            return;
        }
        setDialog(null);
        await load(here.id);
    };

    const problem = dialog ? nameProblem(draft) : null;
    const rootName = t("encrypted.title");
    const ready = session.current !== null && busy === null;
    const canDrop = write && !refusal && ready;
    /** A drop is taken (not left to the browser, which would open the file) whenever this view could ever accept one. */
    const takesDrops = write && !refusal;

    return (
        <section
            aria-labelledby="encrypted-files-title"
            className={cn(
                "relative flex min-w-0 flex-col gap-4 rounded-md",
                dropping && "outline-2 outline-dashed outline-primary"
            )}
            onDragOver={(event) => {
                if (!takesDrops || !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                setDropping(canDrop);
            }}
            onDragLeave={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                setDropping(false);
            }}
            onDrop={(event) => {
                if (!takesDrops || !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                setDropping(false);
                if (!canDrop) {
                    setNotice(t("encrypted.errors.busy"));
                    return;
                }
                const { files, folders } = droppedFiles(event.dataTransfer);
                const refused = folders > 0 ? t("encrypted.errors.folderDropped") : null;
                if (files.length > 0) void upload(files, refused);
                else if (refused) setNotice(refused);
            }}
        >
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    <h2
                        id="encrypted-files-title"
                        className="flex items-center gap-2 text-base font-semibold"
                    >
                        <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                        {rootName}
                    </h2>
                    <p className="text-sm text-muted-foreground">{t("encrypted.description")}</p>
                </div>
                {write && !refusal ? (
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={!ready}
                            onClick={() => {
                                setDraft("");
                                setDialog({ mode: "folder" });
                            }}
                        >
                            <FolderPlus aria-hidden />
                            {t("encrypted.newFolder")}
                        </Button>
                        <Button
                            size="sm"
                            disabled={!ready}
                            onClick={() =>
                                void chooseFiles({ multiple: true, onFailed: setNotice }).then(
                                    upload
                                )
                            }
                        >
                            <Upload aria-hidden />
                            {t("encrypted.upload")}
                        </Button>
                        {chooser}
                    </div>
                ) : null}
            </div>
            {refusal ? (
                <EmptyState
                    icon={<Lock aria-hidden />}
                    title={t(
                        `encrypted.refusals.${refusal === "no-drive-key" ? "noDriveKey" : refusal === "not-on" ? "notOn" : refusal}.title`
                    )}
                    description={t(
                        `encrypted.refusals.${refusal === "no-drive-key" ? "noDriveKey" : refusal === "not-on" ? "notOn" : refusal}.hint`
                    )}
                    action={
                        refusal === "unavailable" ? undefined : refusal === "unverified" ? (
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => window.location.reload()}
                            >
                                {t("encrypted.retry")}
                            </Button>
                        ) : (
                            <Button asChild size="sm" variant="secondary">
                                <Link
                                    href={
                                        refusal === "locked"
                                            ? "/account/security"
                                            : "/drive/settings"
                                    }
                                >
                                    {t(
                                        refusal === "locked"
                                            ? "encrypted.refusals.locked.action"
                                            : "encrypted.openSettings"
                                    )}
                                </Link>
                            </Button>
                        )
                    }
                />
            ) : (
                <>
                    <nav
                        aria-label={t("encrypted.trail")}
                        className="flex min-w-0 flex-wrap items-center gap-1 text-sm"
                    >
                        {trail.map((crumb, index) => {
                            const last = index === trail.length - 1;
                            const label = index === 0 ? rootName : crumb.name;
                            return (
                                <span key={crumb.id} className="flex min-w-0 items-center gap-1">
                                    {index > 0 ? (
                                        <ChevronRight
                                            className="size-3.5 shrink-0 text-muted-foreground"
                                            aria-hidden
                                        />
                                    ) : null}
                                    {last ? (
                                        <span
                                            className="truncate font-medium"
                                            aria-current="page"
                                            title={label}
                                        >
                                            {label}
                                        </span>
                                    ) : (
                                        <button
                                            type="button"
                                            className="truncate text-muted-foreground hover:text-foreground"
                                            title={label}
                                            onClick={() => go(trail.slice(0, index + 1))}
                                        >
                                            {label}
                                        </button>
                                    )}
                                </span>
                            );
                        })}
                    </nav>
                    {busy ? (
                        <div className="flex flex-wrap items-center gap-2">
                            <p role="status" className="min-w-0 text-sm text-muted-foreground">
                                {busy}
                            </p>
                            {stopOpening ? (
                                <Button size="sm" variant="ghost" onClick={stopOpening}>
                                    <Square aria-hidden />
                                    {t("encrypted.stop")}
                                </Button>
                            ) : null}
                        </div>
                    ) : null}
                    {notice ? (
                        <p role="alert" className="text-sm text-danger">
                            {notice}
                        </p>
                    ) : null}
                    {failed ? (
                        <EmptyState
                            title={t("encrypted.errors.listFailed")}
                            description={t("encrypted.errors.listFailedHint")}
                            action={
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => void load(here.id)}
                                >
                                    {t("encrypted.retry")}
                                </Button>
                            }
                        />
                    ) : entries === null ? (
                        <div className="flex flex-col gap-2" aria-busy="true">
                            {[0, 1, 2, 3].map((row) => (
                                <Skeleton key={row} className="h-10 w-full" />
                            ))}
                        </div>
                    ) : entries.length === 0 && !cut ? (
                        <EmptyState
                            icon={<Folder aria-hidden />}
                            title={t("encrypted.empty")}
                            description={write ? t("encrypted.emptyHint") : undefined}
                        />
                    ) : (
                        <>
                            {cut ? (
                                <p className="text-sm text-muted-foreground">
                                    {t("encrypted.truncated", { count: tree.LIST_MAX })}
                                </p>
                            ) : null}
                            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                                {entries.map((entry) => (
                                    <EntryRow
                                        key={entry.id}
                                        entry={entry}
                                        thumbnail={thumbnails.get(entry.id) ?? null}
                                        write={write}
                                        target={dropOn === entry.id}
                                        onOpen={() =>
                                            void (entry.kind === "folder"
                                                ? enter(entry)
                                                : preview(entry))
                                        }
                                        onDownload={() => void download(entry)}
                                        onRename={() => {
                                            setDraft(entry.name ?? "");
                                            setDialog({ mode: "rename", entry });
                                        }}
                                        onMove={() => setMoving(entry)}
                                        onDelete={() => void remove(entry)}
                                        onDragTarget={(over) =>
                                            setDropOn(
                                                over
                                                    ? entry.id
                                                    : (current) =>
                                                          current === entry.id ? null : current
                                            )
                                        }
                                        onDropNode={(draggedId) => {
                                            setDropOn(null);
                                            void dropOnFolder(entry, draggedId);
                                        }}
                                    />
                                ))}
                            </ul>
                        </>
                    )}
                </>
            )}
            <Dialog
                open={dialog !== null}
                onOpenChange={(open) => (open ? undefined : setDialog(null))}
            >
                <DialogContent className="max-w-md">
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void submitName();
                        }}
                    >
                        <DialogHeader>
                            <DialogTitle>
                                {t(
                                    dialog?.mode === "rename"
                                        ? "encrypted.renameTitle"
                                        : "encrypted.newFolderTitle"
                                )}
                            </DialogTitle>
                        </DialogHeader>
                        <div className="flex flex-col gap-1">
                            <label htmlFor="encrypted-name" className="text-sm font-medium">
                                {t("encrypted.name")} <span aria-hidden>*</span>
                            </label>
                            <Input
                                id="encrypted-name"
                                autoFocus
                                value={draft}
                                maxLength={255}
                                aria-invalid={problem === "invalid"}
                                aria-describedby={
                                    problem === "invalid" ? "encrypted-name-problem" : undefined
                                }
                                onChange={(event) => setDraft(event.target.value)}
                            />
                            {problem === "invalid" ? (
                                <span id="encrypted-name-problem" className="text-sm text-danger">
                                    {t("encrypted.invalidName")}
                                </span>
                            ) : null}
                        </div>
                        <DialogFooter>
                            <Button
                                type="button"
                                variant="secondary"
                                onClick={() => setDialog(null)}
                            >
                                {t("encrypted.cancel")}
                            </Button>
                            <Button
                                type="submit"
                                aria-disabled={problem !== null || busy !== null}
                                disabled={busy !== null}
                            >
                                {t(
                                    dialog?.mode === "rename"
                                        ? "encrypted.rename"
                                        : "encrypted.create"
                                )}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
            {moving && session.current ? (
                <MoveDialog
                    session={session.current}
                    entry={moving}
                    rootName={rootName}
                    onClose={() => setMoving(null)}
                    onMove={(targetId, targetName) => {
                        const entry = moving;
                        setMoving(null);
                        void moveInto(entry, targetId, targetName);
                    }}
                />
            ) : null}
            <FileViewer
                target={viewing?.target ?? null}
                onOpenChange={(open) => (open ? undefined : closePreview())}
                urlFor={() => viewing?.url ?? ""}
                allowDownload={!viewing?.url.startsWith(streams.STREAM_PREFIX)}
                readOnly
            />
            {confirmDialog}
        </section>
    );
}

/**
 * Where to move an item: the sealed folders, opened one level at a time from
 * the root. The item itself and anything under it cannot be chosen.
 */
function MoveDialog({
    session,
    entry,
    rootName,
    onClose,
    onMove
}: {
    session: tree.DriveSession;
    entry: tree.SealedEntry;
    rootName: string;
    onClose: () => void;
    onMove: (targetId: string, targetName: string) => void;
}) {
    const t = useTranslations("drive");
    const [trail, setTrail] = useState<Crumb[]>([{ id: ROOT_NODE_ID, name: rootName }]);
    const [folders, setFolders] = useState<tree.SealedEntry[] | null>(null);
    const [failed, setFailed] = useState(false);
    const here = trail[trail.length - 1]!;

    useEffect(() => {
        let gone = false;
        setFolders(null);
        setFailed(false);
        void tree.listFolder(session, here.id).then((result) => {
            if (gone) return;
            if ("error" in result) setFailed(true);
            else
                setFolders(
                    result.entries.filter((item) => item.kind === "folder" && item.name !== null)
                );
        });
        return () => {
            gone = true;
        };
    }, [session, here.id]);

    const enter = async (folder: tree.SealedEntry) => {
        if (!folder.name || !(await tree.openFolder(session, folder))) {
            setFailed(true);
            return;
        }
        setTrail((crumbs) => [...crumbs, { id: folder.id, name: folder.name! }]);
    };

    const inside = trail.some((crumb) => crumb.id === entry.id);
    const same = here.id === entry.parentId;

    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>
                        {t("encrypted.moveTitle", { name: entry.name ?? "" })}
                    </DialogTitle>
                    <DialogDescription>{t("encrypted.moveHint")}</DialogDescription>
                </DialogHeader>
                <nav
                    aria-label={t("encrypted.trail")}
                    className="flex min-w-0 flex-wrap items-center gap-1 text-sm"
                >
                    {trail.map((crumb, index) => (
                        <span key={crumb.id} className="flex min-w-0 items-center gap-1">
                            {index > 0 ? (
                                <ChevronRight
                                    className="size-3.5 shrink-0 text-muted-foreground"
                                    aria-hidden
                                />
                            ) : null}
                            <button
                                type="button"
                                className={cn(
                                    "truncate",
                                    index === trail.length - 1
                                        ? "font-medium"
                                        : "text-muted-foreground hover:text-foreground"
                                )}
                                title={crumb.name}
                                onClick={() => setTrail(trail.slice(0, index + 1))}
                            >
                                {crumb.name}
                            </button>
                        </span>
                    ))}
                </nav>
                <div className="max-h-72 min-h-24 overflow-y-auto overscroll-contain rounded-md border border-border">
                    {failed ? (
                        <p role="alert" className="p-3 text-sm text-danger">
                            {t("encrypted.errors.listFailed")}
                        </p>
                    ) : folders === null ? (
                        <div className="flex flex-col gap-2 p-2" aria-busy="true">
                            {[0, 1, 2].map((row) => (
                                <Skeleton key={row} className="h-8 w-full" />
                            ))}
                        </div>
                    ) : folders.length === 0 ? (
                        <p className="p-3 text-sm text-muted-foreground">
                            {t("encrypted.noFolders")}
                        </p>
                    ) : (
                        <ul className="flex flex-col">
                            {folders.map((folder) => (
                                <li key={folder.id}>
                                    <button
                                        type="button"
                                        disabled={folder.id === entry.id}
                                        title={folder.name ?? ""}
                                        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-start text-sm hover:bg-muted disabled:opacity-50"
                                        onClick={() => void enter(folder)}
                                    >
                                        <Folder
                                            className="size-4 shrink-0 text-muted-foreground"
                                            aria-hidden
                                        />
                                        <span className="min-w-0 flex-1 truncate">
                                            {folder.name}
                                        </span>
                                        <ChevronRight
                                            className="size-3.5 shrink-0 text-muted-foreground"
                                            aria-hidden
                                        />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                {inside || same ? (
                    <p className="text-sm text-muted-foreground">
                        {t(inside ? "encrypted.moveIntoItself" : "encrypted.moveSameFolder")}
                    </p>
                ) : null}
                <DialogFooter>
                    <Button type="button" variant="secondary" onClick={onClose}>
                        {t("encrypted.cancel")}
                    </Button>
                    <Button
                        type="button"
                        disabled={inside || same}
                        onClick={() => onMove(here.id, here.name)}
                    >
                        <FolderInput aria-hidden />
                        {t("encrypted.moveHere")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function EntryRow({
    entry,
    thumbnail,
    write,
    target,
    onOpen,
    onDownload,
    onRename,
    onMove,
    onDelete,
    onDragTarget,
    onDropNode
}: {
    entry: tree.SealedEntry;
    /** An object URL of the file's opened thumbnail, when it has one. */
    thumbnail: string | null;
    write: boolean;
    /** A dragged row is over this folder. */
    target: boolean;
    onOpen: () => void;
    onDownload: () => void;
    onRename: () => void;
    onMove: () => void;
    onDelete: () => void;
    onDragTarget: (over: boolean) => void;
    onDropNode: (draggedId: string) => void;
}) {
    const t = useTranslations("drive");
    const readable = entry.name !== null;
    const Icon = entry.kind === "folder" ? Folder : File;
    const label = entry.name ?? t("encrypted.unreadable");
    const accepts = write && readable && entry.kind === "folder";
    return (
        <li
            className={cn("flex min-w-0 items-center gap-3 px-3 py-2", target && "bg-primary/10")}
            draggable={write && readable}
            onDragStart={(event) => {
                event.dataTransfer.setData(DRAG_TYPE, entry.id);
                event.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(event) => {
                if (!accepts || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
                event.preventDefault();
                event.stopPropagation();
                onDragTarget(true);
            }}
            onDragLeave={() => onDragTarget(false)}
            onDrop={(event) => {
                if (!accepts || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
                event.preventDefault();
                event.stopPropagation();
                const dragged = event.dataTransfer.getData(DRAG_TYPE);
                if (dragged && dragged !== entry.id) onDropNode(dragged);
                else onDragTarget(false);
            }}
        >
            {thumbnail ? (
                // An object URL of bytes opened in this tab; never a server address.
                <img src={thumbnail} alt="" className="size-8 shrink-0 rounded object-cover" />
            ) : (
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <button
                type="button"
                className="min-w-0 flex-1 truncate text-start text-sm hover:underline disabled:no-underline disabled:opacity-70"
                title={label}
                disabled={!readable}
                onClick={onOpen}
            >
                {readable ? label : <span className="italic text-muted-foreground">{label}</span>}
            </button>
            <span className="hidden shrink-0 text-sm tabular-nums text-muted-foreground sm:inline">
                {entry.kind === "file" && entry.size !== null ? formatBytes(entry.size) : ""}
            </span>
            <span className="hidden shrink-0 text-sm text-muted-foreground md:inline">
                {entry.modifiedAt ? new Date(entry.modifiedAt).toLocaleDateString() : ""}
            </span>
            {!write && !readable ? null : (
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            size="icon"
                            variant="ghost"
                            aria-label={t("encrypted.actionsFor", { name: label })}
                        >
                            <MoreHorizontal aria-hidden />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        {readable ? (
                            <DropdownMenuItem onSelect={onDownload}>
                                {t(
                                    entry.kind === "folder"
                                        ? "encrypted.downloadZip"
                                        : "encrypted.download"
                                )}
                            </DropdownMenuItem>
                        ) : null}
                        {write && readable ? (
                            <DropdownMenuItem onSelect={onRename}>
                                {t("encrypted.rename")}
                            </DropdownMenuItem>
                        ) : null}
                        {write && readable ? (
                            <DropdownMenuItem onSelect={onMove}>
                                {t("encrypted.move")}
                            </DropdownMenuItem>
                        ) : null}
                        {write ? (
                            <DropdownMenuItem variant="danger" onSelect={onDelete}>
                                {t("encrypted.delete")}
                            </DropdownMenuItem>
                        ) : null}
                    </DropdownMenuContent>
                </DropdownMenu>
            )}
        </li>
    );
}
