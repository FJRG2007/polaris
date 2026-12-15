"use client";

/**
 * Notes: the drafting surface beside the work.
 *
 * Two panes, because that is what a notebook is: everything you have on the
 * left, the one you are in on the right. The left pane is `note-tree` - shelves,
 * folders and notes, each of which right-clicks to what can be done to it.
 *
 * It saves itself. A note is not a form, so there is no moment at which somebody
 * has finished with it, and asking them to press Save is asking them to remember
 * something the machine already knows.
 */

import { saveFile } from "@/components/transfers/move-file";
import * as core from "@polaris/core";
import { useTranslations } from "@/components/i18n/i18n-provider";
import NextLink from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { NoteMoveDialog } from "./note-move-dialog";
import { NoteShareDialog } from "./note-share-dialog";
import { ShareDialog } from "@/components/access/share-dialog";
import { canWrite, NoteTree, showNote, type ShelfData } from "./note-tree";
import { ManageTemplatesDialog, SaveAsTemplateDialog, TemplatePickerDialog } from "./note-templates";
import type { NoteTemplateSummary } from "@/lib/notes/template-service";
import { RelativeTime } from "@/components/relative-time";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Backlink } from "@/lib/notes/link-service";
import type { NoteSummary, NoteView } from "@/lib/notes/note-service";
import { RichTextEditor } from "@/components/rich-text/rich-text-editor";
import { Badge, Button, ConfirmDeleteDialog, EmptyState, Input } from "@polaris/ui";
import {
    AlertCircle,
    Archive,
    Clock,
    ChevronRight,
    Download,
    LayoutTemplate,
    Link2,
    Move,
    Pin,
    PinOff,
    Plus,
    Share2,
    Trash2
} from "lucide-react";
import { useKeptTemplates } from "./offline-templates";
import { ImportNotesDialog, NewNotebookDialog, NotebookPeopleDialog } from "./notebook-dialogs";
import { appWrites, forgetWrites, type AppWrite } from "@/lib/offline/app-writes";
import { reachability, subscribeReachability } from "@/lib/reachability";
import {
    NOTE_CONFLICT,
    keepNoteTextOnUnload,
    NOTE_CREATE,
    NOTE_DELETE,
    NOTE_MOVE,
    NOTE_TEXT,
    NOTE_UPDATE,
    readNoteSent,
    saveNoteText,
    useNoteWrites,
    waitingNoteText,
    writeNote,
    type NoteTextPayload
} from "./offline-writes";
import {
    deletedHere,
    failedPlacement,
    localNote,
    noteAsHere,
    pendingUpdate,
    withNoteWrites
} from "./offline-tree";

/** How long a note sits untouched before it is written. Long enough not to
 *  write on every keystroke, short enough that closing the tab is safe. */
const SAVE_AFTER = 800;

/** A note this device has and Polaris does not yet, saved as its Markdown file. */
function saveHere(title: string, body: string): void {
    const blob = new Blob([core.noteFile({ frontmatter: null, body })], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${core.fileNameFor(title || "note")}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
}

export function NotesView({
    shelves: served,
    note: servedNote,
    shared: servedShared = null,
    backlinks: servedBacklinks = []
}: {
    shelves: readonly ShelfData[];
    note: NoteView | null;
    /** Opened through a share of this one note rather than its shelf. */
    shared?: "view" | "edit" | null;
    /** The notes linking to this one that the reader may open. */
    backlinks?: readonly Backlink[];
}) {
    const t = useTranslations("notes");
    const router = useRouter();
    // What this device still holds for notes, laid over what the server sent:
    // a note made, moved or deleted offline is drawn that way until it is sent.
    // A note's text being taken changes nothing in the tree the screen does not
    // already draw, so only a placement (made, moved, changed, deleted) asks the
    // server for the page again: a refresh per autosave re-rendered every shelf
    // and queued behind every other action, a delete included.
    const writes = useNoteWrites((entry) => {
        if (entry.kind !== NOTE_TEXT) router.refresh();
    });
    // The title a save sent, drawn in the tree until the page next comes from
    // the server with it: a save no longer fetches the page.
    const [savedTitle, setSavedTitle] = useState<{ id: string; title: string } | null>(null);
    useEffect(() => setSavedTitle(null), [served]);
    const shelves = useMemo(() => {
        const overlaid = withNoteWrites(served, writes.entries);
        if (!savedTitle) return overlaid;
        return overlaid.map((shelf) => ({
            ...shelf,
            notes: shelf.notes.map((entry) =>
                entry.id === savedTitle.id ? { ...entry, title: savedTitle.title } : entry
            )
        }));
    }, [served, writes.entries, savedTitle]);
    // Every template in reach, kept here so a note made offline starts from one.
    useKeptTemplates(useMemo(() => served.flatMap((shelf) => shelf.templates ?? []), [served]));
    // The note in the address. One made on this device and not on the server
    // yet is opened from what it was made with: the page the server sent (or
    // the one the device kept) has some other note, or none.
    const wanted = useSearchParams()?.get("note") ?? null;
    const local = wanted && wanted !== servedNote?.id ? localNote(writes.entries, writes.made, wanted) : null;
    const opened = local ?? servedNote;
    // Deleted or archived here and not sent: gone from this screen already.
    // Left for another address in place (a delete, `showNote` on the device):
    // the page the server sent still holds it, and it is not the open note.
    const gone =
        !opened ||
        (!local && wanted !== opened.id) ||
        deletedHere(writes.entries, opened.id) ||
        pendingUpdate(writes.entries, opened.id).archived === true;
    const note = useMemo(
        () => (gone || !opened ? null : noteAsHere(opened, writes.entries)),
        [gone, opened, writes.entries]
    );
    const shared = local || !note ? null : servedShared;
    const backlinks = local || !note ? [] : servedBacklinks;
    const [title, setTitle] = useState(note?.title ?? "");
    const [body, setBody] = useState(note?.body ?? "");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");
    const [confirmDelete, setConfirmDelete] = useState<{ id: string; title: string; children: number } | null>(null);
    // The note being deleted from this screen: its pending autosave and its
    // unsaved words must not be sent after it, or the server is asked to save a
    // note it has just been asked to delete.
    const leaving = useRef<string | null>(null);
    // The version the last save answered, for the "Saved" line: the page is not
    // fetched again after a save, so the note it was drawn with is older.
    const [savedAt, setSavedAt] = useState<string | null>(null);
    const [moving, setMoving] = useState<string | null>(null);
    const [sharing, setSharing] = useState<string | null>(null);
    const [sharingPeople, setSharingPeople] = useState<string | null>(null);
    const [newNotebook, setNewNotebook] = useState(false);
    const [people, setPeople] = useState<string | null>(null);
    // The shelf whose templates are being managed: a space id, "" for the private one.
    const [managing, setManaging] = useState<string | null>(null);
    const [savingTemplate, setSavingTemplate] = useState(false);
    const [importing, setImporting] = useState<{
        spaceId: string | null;
        folderId: string | null;
        name: string;
    } | null>(null);

    // What was last written, so an unchanged note is never saved and the
    // "Saved" line is not a guess.
    const stored = useRef({ title: note?.title ?? "", body: note?.body ?? "" });

    // The newest save of this note still on this device: waiting for Polaris,
    // or refused and waiting for the reader (`offline-writes`).
    const [waiting, setWaiting] = useState<AppWrite | null>(null);
    // The note the device's version was kept as, when the note changed elsewhere.
    const [keptCopy, setKeptCopy] = useState<string | null>(null);
    const reach = useSyncExternalStore(subscribeReachability, reachability, reachability);

    useEffect(() => {
        setKeptCopy(null);
        setSavedAt(null);
    }, [note?.id]);

    useEffect(() => {
        const incoming = { title: note?.title ?? "", body: note?.body ?? "" };
        // The server answering with what this device wrote: the editor may
        // already hold what was typed since, which must not be put back.
        if (incoming.title === stored.current.title && incoming.body === stored.current.body) return;
        setTitle(incoming.title);
        setBody(incoming.body);
        stored.current = incoming;
    }, [note?.id, note?.title, note?.body]);

    const noteId = note?.id ?? null;
    const reloadWaiting = useCallback(async () => {
        if (!noteId) return setWaiting(null);
        const entry = await waitingNoteText(noteId);
        setWaiting((shown) => (shown?.key === entry?.key && shown?.state === entry?.state ? shown : entry));
    }, [noteId]);

    useEffect(() => {
        if (!noteId) return;
        let live = true;
        // Opening a note whose last words were written here and not sent yet:
        // those words are the note, as far as its reader is concerned.
        void waitingNoteText(noteId).then((entry) => {
            if (!live) return;
            setWaiting(entry);
            if (!entry) return;
            const kept = entry.payload as NoteTextPayload;
            setTitle(kept.title);
            setBody(kept.body);
            stored.current = { title: kept.title, body: kept.body };
        });
        const unsubscribe = appWrites.subscribe((event) => {
            if (event && event.entry.target !== noteId) return;
            if (event && "sent" in event && event.entry.kind === NOTE_TEXT) {
                const sent = readNoteSent(event.sent);
                if ("copyId" in sent) {
                    // A note of its own beside this one: the tree has to have it.
                    setKeptCopy(sent.copyId);
                    router.refresh();
                } else setSavedAt(sent.updatedAt);
            }
            void reloadWaiting();
        });
        return () => {
            live = false;
            unsubscribe();
        };
    }, [noteId, reloadWaiting, router]);

    const dirty = Boolean(note) && (title !== stored.current.title || body !== stored.current.body);

    useEffect(() => {
        if (!note || !dirty || shared === "view") return;
        const timer = setTimeout(async () => {
            if (leaving.current === note.id) return;
            const before = stored.current;
            const written = { title: title.trim() || t("tree.untitled"), body };
            // Kept on this device before anything is sent: from here on, closing
            // the tab or losing the network loses nothing.
            stored.current = { title, body };
            setSavedTitle({ id: note.id, title: written.title });
            setSaving(true);
            setError("");
            const outcome = await saveNoteText({ noteId: note.id, ...written, base: local ? null : note.updatedAt });
            setSaving(false);
            if ("now" in outcome) {
                // This device keeps nothing (a private window): sent at once, as before.
                const answer = outcome.now;
                if (typeof answer !== "string" && "sent" in answer) {
                    const sent = readNoteSent(answer.sent);
                    if ("copyId" in sent) {
                        setKeptCopy(sent.copyId);
                        router.refresh();
                    } else setSavedAt(sent.updatedAt);
                    return;
                }
                stored.current = before;
                setError(
                    typeof answer === "string" || answer.refused === NOTE_CONFLICT || !answer.refused
                        ? t("offline.notSaved")
                        : answer.refused
                );
                return;
            }
            void reloadWaiting();
        }, SAVE_AFTER);
        return () => clearTimeout(timer);
    }, [note, local, dirty, title, body, router, shared, reloadWaiting]);

    // What the editor holds and has not saved, as of the last render: read when
    // the page goes away or another note opens, inside the pause before a save.
    const unsaved = useRef<() => NoteTextPayload | null>(() => null);
    useEffect(() => {
        unsaved.current = () =>
            note && shared !== "view" && leaving.current !== note.id && (title !== stored.current.title || body !== stored.current.body)
                ? {
                      noteId: note.id,
                      title: title.trim() || t("tree.untitled"),
                      body,
                      base: local ? null : note.updatedAt
                  }
                : null;
    });
    useEffect(() => keepNoteTextOnUnload(() => unsaved.current()), []);
    useEffect(
        () => () => {
            // Leaving this note (another one, another screen) before it saved.
            const payload = unsaved.current();
            if (payload) void saveNoteText(payload);
        },
        [noteId]
    );

    /** Let go of the device's version: the note goes back to what Polaris has. */
    const discardWaiting = async (entry: AppWrite) => {
        await appWrites.discard(entry.key);
        const server = { title: note?.title ?? "", body: note?.body ?? "" };
        setTitle(server.title);
        setBody(server.body);
        stored.current = server;
        router.refresh();
    };

    // Made, moved or deleted here and not sent: only ever kept when Polaris
    // did not answer, so it is waiting by definition.
    const placing = writes.entries.some(
        (entry) => entry.target === note?.id && entry.kind !== NOTE_TEXT && entry.state === "pending"
    );
    const notPlaced = failedPlacement(writes.entries, note?.id ?? null);
    const waitingOffline =
        placing ||
        (waiting?.state === "pending" &&
            (waiting.attempts > 0 ||
                !reach.reachable ||
                (typeof navigator !== "undefined" && navigator.onLine === false)));
    const act = async (run: () => Promise<{ error?: string; queued?: true } | null>) => {
        const result = await runAction(run, setError);
        // Kept on this device: drawn from there, nothing new to fetch.
        if (result && !result.error && !result.queued) router.refresh();
    };
    /**
     * Delete a note from anywhere on this screen - its own button, the tree's
     * menu or the Delete key.
     *
     * The open one is let go of first: what it had waiting to be saved is
     * dropped rather than sent behind the delete, and the screen leaves it in
     * place before the server answers, so nothing waits on the round trip.
     * Refused, it is opened again with why.
     */
    const removeNote = async (noteId: string) => {
        setConfirmDelete(null);
        setError("");
        const open = noteId === note?.id;
        if (open) {
            leaving.current = noteId;
            await forgetWrites(NOTE_TEXT, noteId);
            showNote(router, null, true);
        }
        const result = await writeNote(NOTE_DELETE, { noteId }, setError);
        if (result && !result.error) {
            if (!result.queued) router.refresh();
            return;
        }
        if (result?.error) setError(result.error);
        if (open) {
            leaving.current = null;
            showNote(router, noteId, true);
        }
    };
    const askDelete = (noteId: string) => {
        const entry = everything.find((one) => one.id === noteId);
        setConfirmDelete({
            id: noteId,
            title: entry?.title ?? (noteId === note?.id ? note.title : ""),
            children: everything.filter((one) => one.parentId === noteId).length
        });
    };
    /** Rename, pin or archive the open note now, or keep it for later. */
    const change = (payload: { pinned?: boolean; archived?: boolean }) =>
        note ? writeNote(NOTE_UPDATE, { noteId: note.id, ...payload }, setError) : Promise.resolve(null);

    /** Every note on every shelf, which is what a breadcrumb is read from - the
     *  open note may be on a shelf that is not the one being browsed. */
    const everything = useMemo(() => shelves.flatMap((shelf) => shelf.notes), [shelves]);

    const ancestors = useMemo(() => trail(everything, note?.id ?? null), [everything, note?.id]);
    const noteShelf = shelves.find((shelf) => (shelf.space?.id ?? null) === (note?.spaceId ?? null));
    const shelfName = noteShelf?.space?.name ?? "My notes";
    const managedShelf =
        managing === null ? null : shelves.find((shelf) => (shelf.space?.id ?? "") === managing);

    return (
        <div className="flex w-full flex-col gap-6 md:flex-row">
            <NoteTree
                shelves={shelves}
                activeNoteId={note?.id ?? null}
                onNewNotebook={() => setNewNotebook(true)}
                onPeople={setPeople}
                onTemplates={(spaceId) => setManaging(spaceId ?? "")}
                onImport={(where) =>
                    setImporting({
                        ...where,
                        name:
                            shelves.find((shelf) => (shelf.space?.id ?? null) === where.spaceId)
                                ?.space?.name ?? "My notes"
                    })
                }
                onMoveNote={setMoving}
                onShareNote={setSharing}
                onDeleteNote={(noteId) => void removeNote(noteId)}
            />

            <div className="flex min-w-0 flex-1 flex-col gap-3">
                {error && (
                    <p
                        role="alert"
                        className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                    >
                        {error}
                    </p>
                )}
                {!note ? (
                    <EmptyState
                        title={t("view.emptyTitle")}
                        description={t("view.emptyDescription")}
                    />
                ) : (
                    <>
                        <nav
                            aria-label={t("view.breadcrumb")}
                            className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
                        >
                            <span className="rounded px-1 py-0.5">{shelfName}</span>
                            <ChevronRight className="size-3 shrink-0" />
                            {ancestors.map((step) => (
                                <span key={step.id} className="flex items-center gap-1">
                                    <button
                                        type="button"
                                        title={step.title}
                                        onClick={() => router.push(`/notes?note=${step.id}`)}
                                        className="max-w-[14rem] truncate rounded px-1 py-0.5 transition-colors hover:bg-muted hover:text-foreground"
                                    >
                                        {step.title}
                                    </button>
                                    <ChevronRight className="size-3 shrink-0" />
                                </span>
                            ))}
                        </nav>

                        <div className="flex items-start gap-2">
                            <Input
                                value={title}
                                aria-label={t("view.titleLabel")}
                                placeholder={t("tree.untitled")}
                                onChange={(event) => setTitle(event.target.value)}
                                readOnly={shared === "view"}
                                bare
                                className="h-auto flex-1 text-2xl font-semibold"
                            />
                            {!shared && (
                                <button
                                    type="button"
                                    aria-label={
                                        note.pinned ? t("view.unpinNote") : t("view.pinNote")
                                    }
                                    title={note.pinned ? t("tree.unpin") : t("tree.pin")}
                                    onClick={() => void act(() => change({ pinned: !note.pinned }))}
                                    className="mt-1 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    {note.pinned ? (
                                        <PinOff className="size-4" />
                                    ) : (
                                        <Pin className="size-4" />
                                    )}
                                </button>
                            )}
                            {!shared && (
                                <button
                                    type="button"
                                    aria-label={t("view.moveNote")}
                                    title={t("view.move")}
                                    onClick={() => setMoving(note.id)}
                                    className="mt-1 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    <Move className="size-4" />
                                </button>
                            )}
                            {shared ? (
                                <Badge variant="neutral" className="mt-1.5 shrink-0">
                                    {t("view.sharedWithYou")}
                                </Badge>
                            ) : null}
                            {!shared && (
                                <button
                                    type="button"
                                    aria-label={t("view.shareNote")}
                                    // Not on Polaris yet: sharing it is Polaris's to do.
                                    title={local ? t("view.needsPolaris") : t("view.share")}
                                    disabled={Boolean(local)}
                                    onClick={() => setSharingPeople(note.id)}
                                    className="mt-1 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
                                >
                                    <Share2 className="size-4" />
                                </button>
                            )}
                            {!shared && !local && noteShelf && canWrite(noteShelf) && (
                                <button
                                    type="button"
                                    aria-label={t("templates.useAsTemplate")}
                                    title={t("templates.useAsTemplate")}
                                    onClick={() => setSavingTemplate(true)}
                                    className="mt-1 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    <LayoutTemplate className="size-4" />
                                </button>
                            )}
                            <button
                                type="button"
                                aria-label={t("view.exportNote")}
                                title={t("view.export")}
                                onClick={() =>
                                    // A note Polaris does not have yet is written
                                    // out from this device, as the one file it is.
                                    local
                                        ? saveHere(title || note.title, body)
                                        : saveFile(
                                              `/api/notes/export?scope=note&id=${note.id}`,
                                              `${note.title || "note"}.md`
                                          )
                                }
                                className="mt-1 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            >
                                <Download className="size-4" />
                            </button>
                            {!shared && (
                                <button
                                    type="button"
                                    aria-label={t("view.archiveNote")}
                                    title={t("tree.archive")}
                                    onClick={() =>
                                        void act(async () => {
                                            const result = await change({ archived: true });
                                            if (result && !result.error) showNote(router, null, Boolean(result.queued));
                                            return result;
                                        })
                                    }
                                    className="mt-1 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    <Archive className="size-4" />
                                </button>
                            )}
                            {!shared && (
                                <button
                                    type="button"
                                    aria-label={t("view.deleteNote")}
                                    title={t("tree.delete")}
                                    onClick={() => askDelete(note.id)}
                                    className="mt-1 rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-danger"
                                >
                                    <Trash2 className="size-4" />
                                </button>
                            )}
                        </div>

                        <p
                            className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
                            aria-live="polite"
                        >
                            {waitingOffline ? (
                                <>
                                    <Clock className="size-3 shrink-0" />
                                    <span className="min-w-0 truncate">{t("offline.waiting")}</span>
                                </>
                            ) : saving || waiting?.state === "pending" ? (
                                t("view.saving")
                            ) : dirty ? (
                                t("view.unsaved")
                            ) : (
                                t.rich("view.saved", {
                                    time: () => <RelativeTime key="time" iso={savedAt ?? note.updatedAt} />
                                })
                            )}
                        </p>

                        {notPlaced && (
                            <div
                                role="alert"
                                className="flex flex-wrap items-center gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                            >
                                <AlertCircle className="size-4 shrink-0" />
                                <span className="min-w-0 flex-[1_1_16rem]">
                                    {notPlaced.reason ||
                                        (notPlaced.kind === NOTE_CREATE
                                            ? t("offline.notMade")
                                            : notPlaced.kind === NOTE_MOVE
                                              ? t("offline.notMoved")
                                              : notPlaced.kind === NOTE_UPDATE
                                                ? t("offline.notChanged")
                                                : t("offline.notDeleted"))}
                                </span>
                                <Button className="ms-auto" size="sm" variant="ghost" onClick={() => void appWrites.retry(notPlaced)}>
                                    {t("offline.retry")}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void appWrites.discard(notPlaced.key)}
                                >
                                    {t("offline.discard")}
                                </Button>
                            </div>
                        )}

                        {waiting?.state === "failed" && (
                            <div
                                role="alert"
                                className="flex flex-wrap items-center gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                            >
                                <AlertCircle className="size-4 shrink-0" />
                                <span className="min-w-0 flex-[1_1_16rem]">
                                    {waiting.reason === NOTE_CONFLICT
                                        ? t("offline.conflict")
                                        : waiting.reason || t("offline.notSaved")}
                                </span>
                                <Button
                                    className="ms-auto"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                        void appWrites.retry(
                                            waiting,
                                            waiting.reason === NOTE_CONFLICT
                                                ? {
                                                      payload: {
                                                          ...(waiting.payload as NoteTextPayload),
                                                          base: null
                                                      }
                                                  }
                                                : undefined
                                        )
                                    }
                                >
                                    {waiting.reason === NOTE_CONFLICT
                                        ? t("offline.keepMine")
                                        : t("offline.retry")}
                                </Button>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void discardWaiting(waiting)}
                                >
                                    {t("offline.discard")}
                                </Button>
                            </div>
                        )}

                        {keptCopy && (
                            <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
                                {t.rich("offline.keptCopy", {
                                    link: (chunks) => (
                                        <NextLink
                                            href={`/notes?note=${keptCopy}`}
                                            className="underline"
                                        >
                                            {chunks}
                                        </NextLink>
                                    )
                                })}
                            </p>
                        )}

                        <RichTextEditor
                            key={note.id}
                            value={body}
                            onChange={setBody}
                            disabled={shared === "view"}
                            placeholder={t("view.editorPlaceholder")}
                            className="min-h-[24rem] flex-1"
                            foldableHeadings
                        />

                        <NoteBacklinks backlinks={backlinks} />

                    </>
                )}
            </div>

            {/* Outside the open note, so the answer that takes the note away
                never unmounts the dialog while it is still open. */}
            <ConfirmDeleteDialog
                open={confirmDelete !== null}
                onOpenChange={(next) => !next && setConfirmDelete(null)}
                name={confirmDelete?.title ?? ""}
                kind="note"
                requireTyping={false}
                title={t("view.deleteTitle")}
                question={t.rich("view.deleteQuestion", {
                    name: confirmDelete?.title ?? "",
                    strong: (chunks) => (
                        <span key="name" className="font-medium text-foreground">
                            {chunks}
                        </span>
                    )
                })}
                description={
                    confirmDelete && confirmDelete.children > 0
                        ? t("view.deleteChildren", { count: confirmDelete.children })
                        : t("view.deleteAlone")
                }
                confirmLabel={t("view.deleteTitle")}
                onConfirm={() => confirmDelete && void removeNote(confirmDelete.id)}
            />

            {moving && (
                <NoteMoveDialog
                    open
                    onOpenChange={(next) => !next && setMoving(null)}
                    shelves={shelves}
                    noteId={moving}
                    from={placeOf(shelves, moving)}
                    onMove={async (target) => {
                        const result = await writeNote(NOTE_MOVE, { noteId: moving, ...target }, setError);
                        if (!result) return {};
                        if (!result.error && !result.queued) router.refresh();
                        return result;
                    }}
                />
            )}
            {sharingPeople && (
                <ShareDialog
                    open
                    onOpenChange={(next) => {
                        if (!next) setSharingPeople(null);
                    }}
                    subject="note.note"
                    subjectId={sharingPeople}
                    name={titleOf(shelves, sharingPeople) ?? note?.title ?? ""}
                    extra={
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                                setSharing(sharingPeople);
                                setSharingPeople(null);
                            }}
                        >
                            {t("view.publicLink")}
                        </Button>
                    }
                />
            )}
            {sharing && (
                <NoteShareDialog
                    noteId={sharing}
                    noteTitle={titleOf(shelves, sharing) ?? note?.title ?? "this note"}
                    open
                    onOpenChange={(next) => !next && setSharing(null)}
                />
            )}
            <NewNotebookDialog open={newNotebook} onOpenChange={setNewNotebook} />
            <NotebookPeopleDialog spaceId={people} onOpenChange={setPeople} />
            {note && (
                <SaveAsTemplateDialog
                    open={savingTemplate}
                    onOpenChange={setSavingTemplate}
                    noteId={note.id}
                    noteTitle={title || note.title}
                />
            )}
            {managedShelf && (
                <ManageTemplatesDialog
                    open
                    onOpenChange={(next) => !next && setManaging(null)}
                    templates={managedShelf.templates ?? []}
                    notebookName={managedShelf.space?.name ?? t("tree.myNotes")}
                />
            )}
            <ImportNotesDialog target={importing} onOpenChange={setImporting} />
        </div>
    );
}

/** What a note is called, read off the shelves the page already sent - so the
 *  share dialog can name one that is not the note being edited. */
function titleOf(shelves: readonly ShelfData[], noteId: string): string | null {
    for (const shelf of shelves) {
        const found = shelf.notes.find((entry) => entry.id === noteId);
        if (found) return found.title;
    }
    return null;
}

/** Where a note is right now, read off the shelves the page already sent. */
function placeOf(shelves: readonly ShelfData[], noteId: string) {
    for (const shelf of shelves) {
        const note = shelf.notes.find((entry) => entry.id === noteId);
        if (note) {
            return {
                spaceId: shelf.space?.id ?? null,
                folderId: note.folderId,
                parentId: note.parentId
            };
        }
    }
    return { spaceId: null, folderId: null, parentId: null };
}

/** The notes above this one, outermost first. Empty at the top level. */
function trail(
    notes: readonly NoteSummary[],
    noteId: string | null
): { id: string; title: string }[] {
    if (!noteId) return [];
    const byId = new Map(notes.map((entry) => [entry.id, entry]));
    const steps: { id: string; title: string }[] = [];
    let at = byId.get(noteId)?.parentId ?? null;
    while (at) {
        const parent = byId.get(at);
        if (!parent) break;
        steps.unshift({ id: parent.id, title: parent.title });
        at = parent.parentId;
    }
    return steps;
}

/** The button the page header offers, kept out of the tree so the header can
 *  place one as well. */
export function NewNoteButton({ templates = [] }: { templates?: readonly NoteTemplateSummary[] }) {
    const t = useTranslations("notes");
    const router = useRouter();
    const [error, setError] = useState("");
    const [picking, setPicking] = useState(false);
    const write = async (templateId: string | null) => {
        const result = await writeNote(
            NOTE_CREATE,
            { title: t("tree.untitled"), body: "", ...(templateId ? { templateId } : {}) },
            setError
        );
        setPicking(false);
        if (result?.error) setError(result.error);
        if (result?.id) showNote(router, result.id, Boolean(result.queued));
        else if (!result?.queued) router.refresh();
    };
    return (
        <>
            {picking && (
                <TemplatePickerDialog open onOpenChange={setPicking} templates={templates} onPick={write} />
            )}
            <Button
                size="sm"
                onClick={() => (templates.length > 0 ? setPicking(true) : void write(null))}
            >
                <Plus className="size-4" />
                {t("tree.newNote")}
            </Button>
            {error && <span className="text-xs text-danger">{error}</span>}
        </>
    );
}

/** Which notes link here, under the text - the other half of every link. */
function NoteBacklinks({ backlinks }: { backlinks: readonly Backlink[] }) {
    const t = useTranslations("notes");
    return (
        <section aria-labelledby="note-backlinks" className="flex flex-col gap-2 border-t pt-3">
            <h2 id="note-backlinks" className="flex items-center gap-1.5 text-sm font-medium">
                <Link2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                {t("view.backlinksTitle", { count: backlinks.length })}
            </h2>
            {backlinks.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("view.backlinksEmpty")}</p>
            ) : (
                <ul className="flex flex-col">
                    {backlinks.map((link) => (
                        <li key={link.id} className="min-w-0">
                            <NextLink
                                href={`/notes?note=${link.id}`}
                                className="flex min-w-0 items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
                            >
                                <span className="min-w-0 truncate" title={link.title}>
                                    {link.title || t("tree.untitled")}
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    <RelativeTime iso={link.updatedAt} />
                                </span>
                            </NextLink>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
