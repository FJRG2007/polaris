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
import { useRouter, useSearchParams } from "next/navigation";
import { NoteMoveDialog } from "./note-move-dialog";
import { NoteShareDialog } from "./note-share-dialog";
import { ShareDialog } from "@/components/access/share-dialog";
import { canWrite, NoteTree, showNote, type ShelfData } from "./note-tree";
import { ManageTemplatesDialog, SaveAsTemplateDialog, TemplatePickerDialog } from "./note-templates";
import { newClientKey } from "@/lib/offline/outbox";
import type { OpenedNote } from "@/lib/notes/open-note";
import { useOptimisticNotes, type NoteWriteKind } from "./optimistic-notes";
import { forgetOpened, rememberOpened, rememberText, useOpenNote } from "./use-open-note";
import { RelativeTime } from "@/components/relative-time";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Backlink } from "@/lib/notes/link-service";
import type { NoteSummary, NoteView } from "@/lib/notes/note-service";
import { NoteAssist } from "@/components/polar/note-assist";
import { RichTextEditor, type RichTextHandle } from "@/components/rich-text/rich-text-editor";
import { NoteHeader } from "./note-header";
import { QuickSwitcher, type SwitcherNote } from "./quick-switcher";
import { Badge, Button, ConfirmDeleteDialog, EmptyState, matchShortcut, ShortcutHint, Skeleton } from "@polaris/ui";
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
    Search,
    Share2,
    Trash2
} from "lucide-react";
import { keptTemplate, useKeptTemplates } from "./offline-templates";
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
    pendingUpdate
} from "./offline-tree";

/** How long a note sits untouched before it is written. Long enough not to
 *  write on every keystroke, short enough that closing the tab is safe. */
const SAVE_AFTER = 800;

/** Where a new note goes. */
interface NewNotePlace {
    readonly spaceId: string | null;
    readonly folderId: string | null;
    readonly parentId?: string | null;
}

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

/** One list for "no backlinks": a new one on every render would read as a new note each time. */
const NO_BACKLINKS: readonly Backlink[] = [];

export function NotesView({
    shelves: served,
    note: servedNote,
    shared: servedShared = null,
    backlinks: servedBacklinks = NO_BACKLINKS,
    limited = false
}: {
    shelves: readonly ShelfData[];
    note: NoteView | null;
    /** Opened through a share of this one note rather than its shelf. */
    shared?: "view" | "edit" | null;
    /** The notes linking to this one that the reader may open. */
    backlinks?: readonly Backlink[];
    /** Held to some notebooks, so there is no making a new one. */
    limited?: boolean;
}) {
    const t = useTranslations("notes");
    const router = useRouter();
    const [error, setError] = useState("");
    // A note's text being taken changes nothing in the tree the screen does not
    // already draw, so only a placement kept offline and sent later asks the
    // server for the page again (BUG-0400).
    const writes = useNoteWrites((entry) => {
        if (entry.kind !== NOTE_TEXT) router.refresh();
    });
    // Every change made here is drawn at once and sent in the background.
    const optimistic = useOptimisticNotes(served, writes.entries, setError);
    const shelves = optimistic.shelves;
    // Every template in reach, kept here so a note made offline starts from one.
    useKeptTemplates(useMemo(() => served.flatMap((shelf) => shelf.templates ?? []), [served]));
    // The note in the address, read on its own when it is not the one the page
    // arrived with. One made here and not on the server yet is drawn from what
    // it was made with.
    const wanted = useSearchParams()?.get("note") ?? null;
    const placed = useMemo(
        () => [...optimistic.sent, ...writes.entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        [optimistic.sent, writes.entries]
    );
    const unplaced = (noteId: string | null) =>
        noteId !== null &&
        (optimistic.creating(noteId) ||
            writes.entries.some(
                (entry) => entry.kind === NOTE_CREATE && entry.target === noteId && entry.state === "pending"
            ));
    const servedOpen = useMemo<OpenedNote | null>(
        () => (servedNote ? { view: servedNote, shared: servedShared, backlinks: servedBacklinks } : null),
        [servedNote, servedShared, servedBacklinks]
    );
    const opening = useOpenNote(servedOpen, wanted, unplaced(wanted));
    const fromServer = opening.current;
    const local = useMemo(
        () => (!fromServer && wanted ? localNote(placed, writes.made, wanted) : null),
        [fromServer, wanted, placed, writes.made]
    );
    const opened = fromServer?.view ?? local;
    // Deleted or archived here: gone from this screen already, whatever the
    // address still says.
    const gone =
        !opened ||
        wanted !== opened.id ||
        deletedHere(placed, opened.id) ||
        pendingUpdate(placed, opened.id).archived === true;
    const note = useMemo(() => (gone || !opened ? null : noteAsHere(opened, placed)), [gone, opened, placed]);
    const shared = note && fromServer ? fromServer.shared : null;
    const backlinks = useMemo(() => (note && fromServer ? fromServer.backlinks : []), [note, fromServer]);
    // Not on Polaris yet: a share, a template or an export of it is Polaris's to make.
    const needsServer = Boolean(note) && unplaced(note?.id ?? null);
    const [title, setTitle] = useState(note?.title ?? "");
    const editorHandle = useRef<RichTextHandle | null>(null);
    const [body, setBody] = useState(note?.body ?? "");
    // Which note `title` belongs to, so the tree never draws one note's title
    // on another for the frame in between.
    const [draftFor, setDraftFor] = useState(note?.id ?? null);
    const [saving, setSaving] = useState(false);
    // Bumped to put the caret in the text: Enter in the title.
    const [focusBody, setFocusBody] = useState(0);
    const [switching, setSwitching] = useState(false);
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
    // What the editor holds now, for the effects that must not depend on it.
    const titleNow = useRef(title);
    const bodyNow = useRef(body);
    titleNow.current = title;
    bodyNow.current = body;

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

    const openedFor = useRef(note?.id ?? null);
    useEffect(() => {
        const incoming = { title: note?.title ?? "", body: note?.body ?? "" };
        const another = openedFor.current !== (note?.id ?? null);
        openedFor.current = note?.id ?? null;
        setDraftFor(note?.id ?? null);
        // The server answering with what this device wrote: the editor may
        // already hold what was typed since, which must not be put back.
        if (incoming.title === stored.current.title && incoming.body === stored.current.body) return;
        // Nor is what is being typed and not saved yet replaced by a copy read
        // in the background: only another note, or a note at rest, takes it.
        const typing = titleNow.current !== stored.current.title || bodyNow.current !== stored.current.body;
        if (!another && typing) return;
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
    const creating = note ? optimistic.creating(note.id) : false;
    // The open note's title in the tree follows what is typed, not the last save.
    const typedTitle = note && draftFor === note.id ? title.trim() : "";
    const treeShelves = useMemo(
        () =>
            !note || !typedTitle
                ? shelves
                : shelves.map((shelf) => ({
                      ...shelf,
                      notes: shelf.notes.map((entry) => (entry.id === note.id ? { ...entry, title: typedTitle } : entry))
                  })),
        [shelves, note, typedTitle]
    );

    useEffect(() => {
        // Nothing is saved into a note whose create is still on its way.
        if (!note || !dirty || shared === "view" || creating) return;
        const timer = setTimeout(async () => {
            if (leaving.current === note.id) return;
            const before = stored.current;
            const written = { title: title.trim() || t("tree.untitled"), body };
            // Kept on this device before anything is sent: from here on, closing
            // the tab or losing the network loses nothing.
            stored.current = { title, body };
            rememberOpened({ view: { ...note, ...written }, shared, backlinks });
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
    }, [note, local, dirty, title, body, router, shared, backlinks, creating, reloadWaiting]);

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
            if (!payload) return;
            rememberText(payload.noteId, payload.title, payload.body);
            void saveNoteText(payload);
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
    /** Open a note, or none, in place: the page is not fetched again for it. */
    const openNote = useCallback((noteId: string | null) => showNote(router, noteId, true), [router]);

    /**
     * Every change to a note made on this screen - the tree's menus, drags and
     * renames, the open note's own buttons, the Delete key.
     *
     * Drawn at once and sent in the background (`useOptimisticNotes`). A delete
     * or an archive of the open note leaves it first: a delete drops what it had
     * waiting to be saved rather than sending that behind it (BUG-0400), an
     * archive saves it first. Refused, the note is opened again with why.
     */
    const write = async (kind: NoteWriteKind, payload: Record<string, unknown>) => {
        setError("");
        const target = String(kind === NOTE_CREATE ? payload.id : payload.noteId);
        const leaves =
            target === note?.id && (kind === NOTE_DELETE || (kind === NOTE_UPDATE && payload.archived === true));
        if (leaves) {
            const pending = unsaved.current();
            leaving.current = target;
            if (kind === NOTE_DELETE) await forgetWrites(NOTE_TEXT, target);
            else if (pending) void saveNoteText(pending);
            openNote(null);
        }
        const result = await optimistic.send(kind, payload);
        if (leaves) {
            leaving.current = null;
            if (result) forgetOpened(target);
            else openNote(target);
        }
        return result;
    };
    const removeNote = (noteId: string) => {
        setConfirmDelete(null);
        void write(NOTE_DELETE, { noteId });
    };

    // Where a new note goes, while its shelf's templates are being chosen from.
    const [picking, setPicking] = useState<NewNotePlace | null>(null);
    /**
     * A new note, opened at once. Started from a template this device keeps a
     * copy of, it is drawn from that copy; from one it does not, the server
     * applies it and the note opens once it is made.
     */
    const make = async (where: NewNotePlace, templateId: string | null, named?: string) => {
        setPicking(null);
        setError("");
        const start = templateId ? await keptTemplate(templateId) : null;
        const base = { title: named || start?.title || t("tree.untitled"), body: start?.body ?? "", ...where };
        if (templateId && !start) {
            const result = await writeNote(NOTE_CREATE, { ...base, templateId }, setError);
            if (result?.error) setError(result.error);
            if (result?.id) {
                if (!result.queued) router.refresh();
                openNote(result.id);
            }
            return;
        }
        const id = newClientKey();
        void write(NOTE_CREATE, { id, ...base, ...(templateId ? { templateId } : {}) });
        openNote(id);
    };
    /** A shelf with templates asks which to start from; one without makes a blank note at once. */
    const create = (where: NewNotePlace) => {
        const templates = served.find((shelf) => (shelf.space?.id ?? null) === where.spaceId)?.templates ?? [];
        if (templates.length > 0) setPicking(where);
        else void make(where, null);
    };
    // The header's New note button sits outside this screen and asks through an event.
    const createRef = useRef(create);
    createRef.current = create;
    useEffect(() => {
        const onNew = () => createRef.current({ spaceId: null, folderId: null });
        window.addEventListener(NEW_NOTE_EVENT, onNew);
        return () => window.removeEventListener(NEW_NOTE_EVENT, onNew);
    }, []);
    // The screen's own keys (`notes.*` in the shortcut list, movable in Settings).
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return;
            const pressed = matchShortcut(event, ["notes.switcher", "notes.new"]);
            if (!pressed) return;
            // A plain letter typed into a field is the field's; Ctrl/Cmd+P and Alt+N are not letters.
            event.preventDefault();
            if (pressed === "notes.switcher") setSwitching(true);
            else createRef.current({ spaceId: null, folderId: null });
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, []);
    const askDelete = (noteId: string) => {
        const entry = everything.find((one) => one.id === noteId);
        setConfirmDelete({
            id: noteId,
            title: entry?.title ?? (noteId === note?.id ? note.title : ""),
            children: everything.filter((one) => one.parentId === noteId).length
        });
    };
    /** Pin or archive the open note. */
    const change = (payload: { pinned?: boolean; archived?: boolean }) =>
        note ? void write(NOTE_UPDATE, { noteId: note.id, ...payload }) : undefined;

    /** Every note on every shelf, which is what a breadcrumb is read from - the
     *  open note may be on a shelf that is not the one being browsed. */
    const everything = useMemo(() => shelves.flatMap((shelf) => shelf.notes), [shelves]);

    const switcherNotes = useMemo<SwitcherNote[]>(
        () =>
            shelves.flatMap((shelf) =>
                shelf.notes.map((entry) => ({ ...entry, where: shelf.space?.name ?? t("tree.myNotes") }))
            ),
        [shelves, t]
    );
    const ancestors = useMemo(() => trail(everything, note?.id ?? null), [everything, note?.id]);
    const noteShelf = shelves.find((shelf) => (shelf.space?.id ?? null) === (note?.spaceId ?? null));
    const shelfName = noteShelf?.space?.name ?? t("tree.myNotes");
    const managedShelf =
        managing === null ? null : shelves.find((shelf) => (shelf.space?.id ?? "") === managing);

    return (
        <div className="flex w-full flex-col gap-6 md:flex-row">
            <NoteTree
                shelves={treeShelves}
                activeNoteId={note?.id ?? null}
                onNewNotebook={limited ? undefined : () => setNewNotebook(true)}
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
                onOpen={openNote}
                onCreate={create}
                onWrite={write}
                onMoveNote={setMoving}
                onShareNote={setSharing}
                onDeleteNote={removeNote}
            />
            {picking && (
                <TemplatePickerDialog
                    open
                    onOpenChange={(next) => !next && setPicking(null)}
                    templates={served.find((shelf) => (shelf.space?.id ?? null) === picking.spaceId)?.templates ?? []}
                    onPick={(templateId) => make(picking, templateId)}
                />
            )}

            <div className="flex min-w-0 flex-1 flex-col gap-3">
                {error && (
                    <p
                        role="alert"
                        className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                    >
                        {error}
                    </p>
                )}
                {!note && opening.loading ? (
                    // Only the note waits: the tree beside it is already drawn.
                    <div aria-busy="true" aria-label={t("view.loadingNote")} className="flex flex-col gap-3">
                        <Skeleton className="h-3 w-40" />
                        <Skeleton className="h-8 w-2/3" />
                        <Skeleton className="h-3 w-24" />
                        <Skeleton className="mt-2 h-4 w-full" />
                        <Skeleton className="h-4 w-11/12" />
                        <Skeleton className="h-4 w-3/4" />
                    </div>
                ) : !note && opening.failed ? (
                    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink">
                        <AlertCircle className="size-4 shrink-0" />
                        <span className="min-w-0 flex-[1_1_16rem]">{t("view.openFailed")}</span>
                        <Button className="ms-auto" size="sm" variant="ghost" onClick={opening.retry}>
                            {t("offline.retry")}
                        </Button>
                    </div>
                ) : !note && opening.missing ? (
                    <EmptyState title={t("view.missingTitle")} description={t("view.missingDescription")} />
                ) : !note ? (
                    <EmptyState
                        title={t("view.emptyTitle")}
                        description={t("view.emptyDescription")}
                        action={
                            <div className="flex flex-wrap items-center justify-center gap-2">
                                <Button size="sm" onClick={() => create({ spaceId: null, folderId: null })}>
                                    <Plus className="size-4" />
                                    {t("tree.newNote")}
                                </Button>
                                <Button size="sm" variant="secondary" onClick={() => setSwitching(true)}>
                                    <Search className="size-4" />
                                    {t("switcher.open")}
                                    <ShortcutHint id="notes.switcher" />
                                </Button>
                            </div>
                        }
                    />
                ) : (
                    <>
                        <div className="flex flex-wrap items-center gap-2">
                            <nav
                                aria-label={t("view.breadcrumb")}
                                className="flex min-w-0 flex-[1_1_12rem] flex-wrap items-center gap-1 text-xs text-muted-foreground"
                            >
                                <span className="max-w-[10rem] truncate rounded px-1 py-0.5" title={shelfName}>
                                    {shelfName}
                                </span>
                                {ancestors.map((step) => (
                                    <span key={step.id} className="flex min-w-0 items-center gap-1">
                                        <ChevronRight className="size-3 shrink-0" aria-hidden />
                                        <button
                                            type="button"
                                            title={step.title}
                                            onClick={() => openNote(step.id)}
                                            className="max-w-[14rem] truncate rounded px-1 py-0.5 transition-colors hover:bg-muted hover:text-foreground"
                                        >
                                            {step.icon ? `${step.icon} ` : ""}
                                            {step.title}
                                        </button>
                                    </span>
                                ))}
                                <ChevronRight className="size-3 shrink-0" aria-hidden />
                                <span
                                    aria-current="page"
                                    className="max-w-[16rem] truncate px-1 py-0.5 text-foreground"
                                    title={title || t("tree.untitled")}
                                >
                                    {title || t("tree.untitled")}
                                </span>
                            </nav>

                            <div className="ms-auto flex shrink-0 flex-wrap items-center gap-0.5">
                            {!shared && (
                                <button
                                    type="button"
                                    aria-label={
                                        note.pinned ? t("view.unpinNote") : t("view.pinNote")
                                    }
                                    title={note.pinned ? t("tree.unpin") : t("tree.pin")}
                                    onClick={() => change({ pinned: !note.pinned })}
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    <Move className="size-4" />
                                </button>
                            )}
                            {shared ? (
                                <Badge variant="neutral" className="shrink-0">
                                    {t("view.sharedWithYou")}
                                </Badge>
                            ) : null}
                            {!shared && noteShelf?.space?.shareable !== false && (
                                <button
                                    type="button"
                                    aria-label={t("view.shareNote")}
                                    // Not on Polaris yet: sharing it is Polaris's to do.
                                    title={needsServer ? t("view.needsPolaris") : t("view.share")}
                                    disabled={needsServer}
                                    onClick={() => setSharingPeople(note.id)}
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
                                >
                                    <Share2 className="size-4" />
                                </button>
                            )}
                            {!shared && !needsServer && noteShelf && canWrite(noteShelf) && (
                                <button
                                    type="button"
                                    aria-label={t("templates.useAsTemplate")}
                                    title={t("templates.useAsTemplate")}
                                    onClick={() => setSavingTemplate(true)}
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    <LayoutTemplate className="size-4" />
                                </button>
                            )}
                            {noteShelf?.space?.exportable !== false && (
                                <button
                                    type="button"
                                    aria-label={t("view.exportNote")}
                                    title={t("view.export")}
                                    onClick={() =>
                                        // A note Polaris does not have yet is written
                                        // out from this device, as the one file it is.
                                        needsServer
                                            ? saveHere(title || note.title, body)
                                            : saveFile(
                                                  `/api/notes/export?scope=note&id=${note.id}`,
                                                  `${note.title || "note"}.md`
                                              )
                                    }
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                >
                                    <Download className="size-4" />
                                </button>
                            )}
                            {!shared && (
                                <button
                                    type="button"
                                    aria-label={t("view.archiveNote")}
                                    title={t("tree.archive")}
                                    onClick={() => change({ archived: true })}
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
                                    className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-danger"
                                >
                                    <Trash2 className="size-4" />
                                </button>
                            )}
                            </div>
                        </div>

                        <NoteHeader
                            title={title}
                            icon={note.icon ?? null}
                            cover={note.cover ?? null}
                            readOnly={shared === "view"}
                            onTitle={setTitle}
                            // A note shared on its own is its title and text to its reader, nothing else.
                            onIcon={shared ? undefined : (icon) => void write(NOTE_UPDATE, { noteId: note.id, icon })}
                            onCover={shared ? undefined : (cover) => void write(NOTE_UPDATE, { noteId: note.id, cover })}
                            onTitleEnter={() => setFocusBody((count) => count + 1)}
                        />

                        <p
                            className="-mt-2 flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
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
                                        <NoteLink
                                            noteId={keptCopy}
                                            onOpen={openNote}
                                            className="underline"
                                        >
                                            {chunks}
                                        </NoteLink>
                                    )
                                })}
                            </p>
                        )}

                        {shared === "view" ? null : <NoteAssist key={note.id} editor={editorHandle} title={title} />}
                        <RichTextEditor
                            key={note.id}
                            value={body}
                            onChange={setBody}
                            disabled={shared === "view"}
                            placeholder={t("view.editorPlaceholder")}
                            ariaLabel={t("view.bodyLabel")}
                            className="min-h-[24rem] flex-1"
                            foldableHeadings
                            noteLinks
                            blockHandles
                            handle={editorHandle}
                            focusAt={focusBody}
                            focusWhere="start"
                        />

                        <NoteBacklinks backlinks={backlinks} onOpen={openNote} />

                    </>
                )}
            </div>

            <QuickSwitcher
                open={switching}
                onOpenChange={setSwitching}
                notes={switcherNotes}
                onOpen={openNote}
                onCreate={(typed) => void make({ spaceId: null, folderId: null }, null, typed)}
            />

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
                        const result = await write(NOTE_MOVE, { noteId: moving, ...target });
                        return result ?? {};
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
): { id: string; title: string; icon: string | null }[] {
    if (!noteId) return [];
    const byId = new Map(notes.map((entry) => [entry.id, entry]));
    const steps: { id: string; title: string; icon: string | null }[] = [];
    let at = byId.get(noteId)?.parentId ?? null;
    while (at) {
        const parent = byId.get(at);
        if (!parent) break;
        steps.unshift({ id: parent.id, title: parent.title, icon: parent.icon ?? null });
        at = parent.parentId;
    }
    return steps;
}

/** Asks the notes screen for a new note, from outside it (the page header). */
export const NEW_NOTE_EVENT = "polaris:notes:new";

/** The button the page header offers. The screen makes the note, so it opens
 *  at once and is drawn in the tree before the server answers. */
export function NewNoteButton() {
    const t = useTranslations("notes");
    return (
        <Button size="sm" onClick={() => window.dispatchEvent(new Event(NEW_NOTE_EVENT))}>
            <Plus className="size-4" />
            {t("tree.newNote")}
        </Button>
    );
}

/**
 * A link to a note that opens it in place. Still a real link, so it can be
 * opened in a new tab or copied; a plain click opens it here without fetching
 * the page again.
 */
export function NoteLink({
    noteId,
    onOpen,
    className,
    title,
    children
}: {
    noteId: string;
    onOpen: (noteId: string) => void;
    className?: string;
    title?: string;
    children: ReactNode;
}) {
    return (
        <a
            href={`/notes?note=${noteId}`}
            className={className}
            title={title}
            onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onOpen(noteId);
            }}
        >
            {children}
        </a>
    );
}

/** Which notes link here, under the text - the other half of every link. */
function NoteBacklinks({
    backlinks,
    onOpen
}: {
    backlinks: readonly Backlink[];
    onOpen: (noteId: string) => void;
}) {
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
                            <NoteLink
                                noteId={link.id}
                                onOpen={onOpen}
                                className="flex min-w-0 items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
                            >
                                <span className="min-w-0 truncate" title={link.title}>
                                    {link.title || t("tree.untitled")}
                                </span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    <RelativeTime iso={link.updatedAt} />
                                </span>
                            </NoteLink>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
