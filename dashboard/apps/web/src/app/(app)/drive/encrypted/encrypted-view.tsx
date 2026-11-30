"use client";

/**
 * The encrypted Drive tree (docs/drive-e2ee-proposal.md 3.2-3.4): browse,
 * upload, download, new folder, rename and delete, with every name and byte
 * opened and sealed in this tab.
 *
 * Nothing is cached to storage: a listing held in localStorage would be the
 * clear names written to the disk this exists to keep them off. A folder seen
 * in this visit repaints from memory while it is asked again.
 */

import Link from "next/link";
import { formatBytes } from "@polaris/core";
import * as tree from "@/lib/drive/e2ee/tree-client";
import { useConfirm } from "@/components/confirm-dialog";
import { FileViewer, viewerKind, type ViewerTarget } from "../file-viewer";
import { ROOT_NODE_ID } from "@/lib/drive/e2ee/key-client";
import { normalizeName } from "@polaris/chat-crypto/drive-keys";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ChevronRight, File, Folder, Lock, MoreHorizontal, Upload, FolderPlus } from "lucide-react";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    Input,
    PageHeader,
    Skeleton
} from "@polaris/ui";

type Crumb = { readonly id: string; readonly name: string };
type Refusal = tree.SessionRefusal;
/** The message key of each refused write. */
const WRITE_MESSAGES = {
    "name-taken": "failed",
    locked: "locked",
    "no-parent": "noParent",
    held: "held",
    "not-on": "notOn",
    "too-big": "tooBig",
    "too-deep": "tooDeep",
    offline: "offline",
    failed: "failed",
    stopped: "failed"
} as const;

type NameDialog = { readonly mode: "folder" } | { readonly mode: "rename"; readonly entry: tree.SealedEntry };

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
    if (trimmed === "." || trimmed === ".." || /[/\\\u0000-\u001f]/.test(trimmed) || trimmed.length > 255) return "invalid";
    return null;
}

export function EncryptedView({ write }: { write: boolean }) {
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
    const [dialog, setDialog] = useState<NameDialog | null>(null);
    const [draft, setDraft] = useState("");
    const [viewing, setViewing] = useState<{ url: string; target: ViewerTarget } | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const here = trail[trail.length - 1]!;

    const load = useCallback(async (folderId: string) => {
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
    }, [t]);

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
            await load(ROOT_NODE_ID);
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
        error === "name-taken" ? t("encrypted.errors.nameTaken", { name: name ?? "" }) : t(`encrypted.errors.${WRITE_MESSAGES[error]}`);

    const upload = async (files: FileList | null) => {
        const open = session.current;
        if (!open || !files || files.length === 0) return;
        const folderId = here.id;
        setNotice(null);
        // The names this folder already holds answer the clash before any request.
        const taken = new Set((entries ?? []).flatMap((entry) => (entry.name ? [normalizeName(entry.name)] : [])));
        for (const file of Array.from(files)) {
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
        setBusy(null);
        if (fileInput.current) fileInput.current.value = "";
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
        const opened = await decrypt(entry);
        if (!opened || !entry.name) return;
        const url = URL.createObjectURL(opened);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = entry.name;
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
        const opened = await decrypt(entry);
        if (!opened) return;
        setViewing({ url: URL.createObjectURL(opened), target: { path: entry.id, name: entry.name, size: entry.size === null ? undefined : String(entry.size) } });
    };

    const closePreview = () => {
        setViewing((current) => {
            if (current) URL.revokeObjectURL(current.url);
            return null;
        });
    };

    const remove = async (entry: tree.SealedEntry) => {
        const open = session.current;
        if (!open) return;
        const ok = await confirm({
            title: t(entry.kind === "folder" ? "encrypted.deleteFolderTitle" : "encrypted.deleteFileTitle", { name: entry.name ?? t("encrypted.unreadable") }),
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

    const submitName = async () => {
        const open = session.current;
        if (!open || !dialog || nameProblem(draft)) return;
        const name = draft.trim();
        if (dialog.mode === "rename" && name === dialog.entry.name) {
            setDialog(null);
            return;
        }
        setBusy(t("encrypted.saving"));
        const result = dialog.mode === "folder" ? await tree.createFolder(open, here.id, name) : await tree.renameNode(open, dialog.entry, name);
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

    return (
        <div className="flex min-w-0 flex-col gap-4">
            <PageHeader
                title={rootName}
                description={t("encrypted.description")}
                actions={
                    write && !refusal ? (
                        <div className="flex flex-wrap items-center gap-2">
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={!session.current || busy !== null}
                                onClick={() => {
                                    setDraft("");
                                    setDialog({ mode: "folder" });
                                }}
                            >
                                <FolderPlus aria-hidden />
                                {t("encrypted.newFolder")}
                            </Button>
                            <Button size="sm" disabled={!session.current || busy !== null} onClick={() => fileInput.current?.click()}>
                                <Upload aria-hidden />
                                {t("encrypted.upload")}
                            </Button>
                            <input ref={fileInput} type="file" multiple hidden onChange={(event) => void upload(event.target.files)} />
                        </div>
                    ) : undefined
                }
            />
            {refusal ? (
                <EmptyState
                    icon={<Lock aria-hidden />}
                    title={t(`encrypted.refusals.${refusal === "no-drive-key" ? "noDriveKey" : refusal === "not-on" ? "notOn" : refusal}.title`)}
                    description={t(`encrypted.refusals.${refusal === "no-drive-key" ? "noDriveKey" : refusal === "not-on" ? "notOn" : refusal}.hint`)}
                    action={
                        refusal === "unavailable" ? undefined : (
                            <Button asChild size="sm" variant="secondary">
                                <Link href={refusal === "locked" ? "/account/security" : "/drive/settings"}>
                                    {t(refusal === "locked" ? "encrypted.refusals.locked.action" : "encrypted.openSettings")}
                                </Link>
                            </Button>
                        )
                    }
                />
            ) : (
                <>
                    <nav aria-label={t("encrypted.trail")} className="flex min-w-0 flex-wrap items-center gap-1 text-sm">
                        {trail.map((crumb, index) => {
                            const last = index === trail.length - 1;
                            const label = index === 0 ? rootName : crumb.name;
                            return (
                                <span key={crumb.id} className="flex min-w-0 items-center gap-1">
                                    {index > 0 ? <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden /> : null}
                                    {last ? (
                                        <span className="truncate font-medium" aria-current="page" title={label}>
                                            {label}
                                        </span>
                                    ) : (
                                        <button type="button" className="truncate text-muted-foreground hover:text-foreground" title={label} onClick={() => go(trail.slice(0, index + 1))}>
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
                            action={
                                <Button size="sm" variant="secondary" onClick={() => void load(here.id)}>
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
                        <EmptyState icon={<Folder aria-hidden />} title={t("encrypted.empty")} description={write ? t("encrypted.emptyHint") : undefined} />
                    ) : (
                        <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
                            {entries.map((entry) => (
                                <EntryRow
                                    key={entry.id}
                                    entry={entry}
                                    write={write}
                                    onOpen={() => void (entry.kind === "folder" ? enter(entry) : preview(entry))}
                                    onDownload={() => void download(entry)}
                                    onRename={() => {
                                        setDraft(entry.name ?? "");
                                        setDialog({ mode: "rename", entry });
                                    }}
                                    onDelete={() => void remove(entry)}
                                />
                            ))}
                        </ul>
                    )}
                </>
            )}
            <Dialog open={dialog !== null} onOpenChange={(open) => (open ? undefined : setDialog(null))}>
                <DialogContent className="max-w-md">
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void submitName();
                        }}
                    >
                        <DialogHeader>
                            <DialogTitle>{t(dialog?.mode === "rename" ? "encrypted.renameTitle" : "encrypted.newFolderTitle")}</DialogTitle>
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
                                aria-describedby={problem === "invalid" ? "encrypted-name-problem" : undefined}
                                onChange={(event) => setDraft(event.target.value)}
                            />
                            {problem === "invalid" ? (
                                <span id="encrypted-name-problem" className="text-sm text-danger">
                                    {t("encrypted.invalidName")}
                                </span>
                            ) : null}
                        </div>
                        <DialogFooter>
                            <Button type="button" variant="secondary" onClick={() => setDialog(null)}>
                                {t("encrypted.cancel")}
                            </Button>
                            <Button type="submit" aria-disabled={problem !== null || busy !== null} disabled={busy !== null}>
                                {t(dialog?.mode === "rename" ? "encrypted.rename" : "encrypted.create")}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
            <FileViewer
                target={viewing?.target ?? null}
                onOpenChange={(open) => (open ? undefined : closePreview())}
                urlFor={() => viewing?.url ?? ""}
                readOnly
            />
            {confirmDialog}
        </div>
    );
}

function EntryRow({
    entry,
    write,
    onOpen,
    onDownload,
    onRename,
    onDelete
}: {
    entry: tree.SealedEntry;
    write: boolean;
    onOpen: () => void;
    onDownload: () => void;
    onRename: () => void;
    onDelete: () => void;
}) {
    const t = useTranslations("drive");
    const readable = entry.name !== null;
    const Icon = entry.kind === "folder" ? Folder : File;
    const label = entry.name ?? t("encrypted.unreadable");
    return (
        <li className="flex min-w-0 items-center gap-3 px-3 py-2">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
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
            {!write && !(entry.kind === "file" && readable) ? null : (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button size="icon" variant="ghost" aria-label={t("encrypted.actionsFor", { name: label })}>
                        <MoreHorizontal aria-hidden />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    {entry.kind === "file" && readable ? <DropdownMenuItem onSelect={onDownload}>{t("encrypted.download")}</DropdownMenuItem> : null}
                    {write && readable ? <DropdownMenuItem onSelect={onRename}>{t("encrypted.rename")}</DropdownMenuItem> : null}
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
