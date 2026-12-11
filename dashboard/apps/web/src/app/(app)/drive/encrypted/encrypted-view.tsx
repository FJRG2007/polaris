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
 * Whether the Drive viewer can draw a file from its bytes alone. Slides are
 * rendered by the server, which holds no key, so they are downloaded instead.
 */
export function previewable(name: string): boolean {
    const kind = viewerKind(name);
    return kind !== "none" && kind !== "slides";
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
export function EncryptedView({
    write,
    path = "",
    onPathChange
}: {
    write: boolean;
    path?: string;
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
    const uploading = useRef(false);
    const [dialog, setDialog] = useState<NameDialog | null>(null);
    const [draft, setDraft] = useState("");
    const [moving, setMoving] = useState<tree.SealedEntry | null>(null);
    const [dropping, setDropping] = useState(false);
    const [dropOn, setDropOn] = useState<string | null>(null);
    const [viewing, setViewing] = useState<{ url: string; target: ViewerTarget } | null>(null);
    /** Thumbnails of the pictures listed, opened in this tab, by node id. */
    const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, string>>(new Map());

    useEffect(() => {
        const open = session.current;
        if (!open || !entries || entries.length === 0) return;
        let gone = false;
        void tree.loadThumbnails(open, entries).then((urls) => {
            if (gone) {
                for (const url of urls.values()) URL.revokeObjectURL(url);
                return;
            }
            // The previous folder's pictures are let go once the new ones are drawn, so no row flashes empty.
            setThumbnails((before) => {
                for (const url of before.values()) URL.revokeObjectURL(url);
                return urls;
            });
        });
        return () => {
            gone = true;
        };
    }, [entries]);
    useEffect(() => () => setThumbnails((before) => (before.forEach((url) => URL.revokeObjectURL(url)), new Map())), []);
    const [chooseFiles, chooser] = useChooseFiles();
    const here = trail[trail.length - 1]!;
    const initialPath = useRef(path);
    const pathChanged = useRef(onPathChange);
    pathChanged.current = onPathChange;

    const load = useCallback(
        async (folderId: string) => {
            const open = session.current;
            if (!open) return;
            setFailed(false);
            const remembered = memory.current.get(folderId);
            setEntries(remembered ?? null);
            const result = await tree.listFolder(open, folderId);
            if ("error" in result) {
                if (!remembered) setFailed(true);
                else setNotice(t("encrypted.errors.offline"));
                return;
            }
            memory.current.set(folderId, result.entries);
            setEntries(result.entries);
        },
        [t]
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
            session.current = opened;
            const ids = pathIds(initialPath.current);
            const restored = ids.length > 0 ? await tree.openPath(opened, ids) : [];
            if (gone) return;
            const crumbs = [{ id: ROOT_NODE_ID, name: "" }, ...restored];
            setTrail(crumbs);
            await load(crumbs[crumbs.length - 1]!.id);
        })();
        return () => {
            gone = true;
            if (session.current) tree.closeSession(session.current);
            session.current = null;
        };
    }, [load]);

    const go = (crumbs: Crumb[]) => {
        setTrail(crumbs);
        setNotice(null);
        pathChanged.current?.(
            crumbs
                .slice(1)
                .map((crumb) => crumb.id)
                .join("/")
        );
        void load(crumbs[crumbs.length - 1]!.id);
    };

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

    const upload = async (files: readonly File[]) => {
        const open = session.current;
        if (!open || files.length === 0 || uploading.current) return;
        uploading.current = true;
        const folderId = here.id;
        try {
            setNotice(null);
            // The names this folder already holds answer the clash before any request.
            const taken = new Set(
                (entries ?? []).flatMap((entry) => (entry.name ? [normalizeName(entry.name)] : []))
            );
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
                setBusy(t("encrypted.sealing", { name }));
                const result = await tree.uploadFile(open, folderId, file, { name });
                if ("error" in result) {
                    if (result.error !== "stopped") setNotice(writeMessage(result.error, name));
                    break;
                }
            }
        } finally {
            setBusy(null);
            uploading.current = false;
        }
        await load(folderId);
    };

    /** The file's clear bytes, opened in this tab, or null with the reason on screen. */
    const decrypt = async (entry: tree.SealedEntry): Promise<Blob | null> => {
        const open = session.current;
        if (!open || !entry.name) return null;
        setNotice(null);
        setBusy(t("encrypted.opening", { name: entry.name }));
        const opened = await tree.openFile(open, entry);
        setBusy(null);
        if ("error" in opened) {
            setNotice(t(`encrypted.errors.${opened.error}`));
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
        setBusy(t("encrypted.zipping", { name: folder.name }));
        const zipped = await zips.zipFolder(open, folder, {
            onFile: (done, total) => setBusy(t("encrypted.zippingProgress", { name: folder.name ?? "", done, total }))
        });
        setBusy(null);
        if (!(zipped instanceof Blob)) {
            if (zipped.error !== "stopped") setNotice(t(`encrypted.errors.zip.${zipped.error === "too-big" ? "tooBig" : zipped.error === "too-many" ? "tooMany" : zipped.error}`));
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
        if (!entry.name || !previewable(entry.name)) return download(entry);
        const target = { path: entry.id, name: entry.name, size: entry.size === null ? undefined : String(entry.size) };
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
                setViewing({ url: streamed, target });
                return;
            }
        }
        const opened = await decrypt(entry);
        if (!opened) return;
        setViewing({
            url: URL.createObjectURL(opened),
            target
        });
    };

    const closePreview = () => {
        setViewing((current) => {
            if (current?.url.startsWith(streams.STREAM_PREFIX)) streams.closeStream(current.url);
            else if (current) URL.revokeObjectURL(current.url);
            return null;
        });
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
        // Gone at once; put back if the server refuses.
        setEntries((list) => list?.filter((item) => item.id !== entry.id) ?? list);
        const result = await tree.deleteNode(open, entry);
        if (result !== true) {
            setEntries(before);
            setNotice(writeMessage(result.error));
            return;
        }
        memory.current.delete(entry.id);
        await load(here.id);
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
            setBusy(null);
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
        setBusy(null);
        memory.current.delete(targetId);
        if ("error" in result) {
            setEntries(before);
            if (result.error !== "name-taken") setNotice(writeMessage(result.error, entry.name));
            return false;
        }
        memory.current.delete(entry.parentId);
        await load(here.id);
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
        setBusy(null);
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

    return (
        <section
            aria-labelledby="encrypted-files-title"
            className={cn(
                "relative flex min-w-0 flex-col gap-4 rounded-md",
                dropping && "outline-2 outline-dashed outline-primary"
            )}
            onDragOver={(event) => {
                if (!canDrop || !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                setDropping(true);
            }}
            onDragLeave={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                setDropping(false);
            }}
            onDrop={(event) => {
                if (!canDrop || !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                setDropping(false);
                void upload([...event.dataTransfer.files]);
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
                        refusal === "unavailable" ? undefined : (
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
                        <p role="status" className="text-sm text-muted-foreground">
                            {busy}
                        </p>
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
                    ) : entries.length === 0 ? (
                        <EmptyState
                            icon={<Folder aria-hidden />}
                            title={t("encrypted.empty")}
                            description={write ? t("encrypted.emptyHint") : undefined}
                        />
                    ) : (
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
                // eslint-disable-next-line @next/next/no-img-element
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
                                {t(entry.kind === "folder" ? "encrypted.downloadZip" : "encrypted.download")}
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
