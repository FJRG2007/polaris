"use client";

/**
 * The left pane: every shelf, its folders, and the notes on it.
 *
 * Three kinds of row and one behavior, which is the point - a shelf, a folder
 * and a note all rename in place, all right-click to the same shaped menu, and
 * all take a drop. Somebody who has used a file manager already knows how to use
 * this, and somebody who has used Notion finds the note-inside-a-note they
 * expect underneath it.
 *
 * Searching flattens everything on purpose: the answer to "where is the note
 * about X" is the note, and hiding it inside a folded folder because its folder
 * did not match is the one thing a search must not do.
 *
 * What is collapsed is remembered per browser rather than stored, because which
 * parts of a tree are folded is a property of the window somebody is looking at
 * and not of the writing.
 */

import { saveFile } from "@/components/transfers/move-file";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { searchItems, type SearchField } from "@polaris/core/search-text";
import * as actions from "./actions";
import { runAction } from "@/lib/run-action";
import type { NoteSummary } from "@/lib/notes/note-service";
import { useEffect, useMemo, useRef, useState } from "react";
import type { FolderSummary } from "@/lib/notes/shelf-service";
import {
    cn,
    Button,
    ConfirmDeleteDialog,
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
    Input,
    ShortcutHint,
    shortcutPressed,
    createDepartures
} from "@polaris/ui";
import {
    AlertCircle,
    Archive,
    ChevronRight,
    Clock,
    CornerDownRight,
    Download,
    FilePlus2,
    FileText,
    MoreHorizontal,
    Folder,
    FolderOpen,
    FolderPlus,
    Import,
    NotebookPen,
    Pencil,
    Pin,
    PinOff,
    Plus,
    Search,
    Share2,
    Trash2,
    Users,
    LayoutTemplate
} from "lucide-react";
import type { TreeNote } from "./offline-tree";
import { NOTE_MOVE, NOTE_UPDATE } from "./offline-writes";
import type { NoteTemplateSummary } from "@/lib/notes/template-service";

/** One shelf, as the page read it. */
export interface ShelfData {
    readonly space: {
        readonly id: string;
        readonly name: string;
        readonly icon: string | null;
        readonly color: string;
        readonly visibility: string;
        readonly orgId: string | null;
        readonly role: string;
        /** False where a limit refuses it; absent means allowed. */
        readonly exportable?: boolean;
        readonly shareable?: boolean;
    } | null;
    readonly folders: readonly FolderSummary[];
    readonly notes: readonly NoteSummary[];
    /** What a new note on this shelf can start from. */
    readonly templates?: readonly NoteTemplateSummary[];
}

/** Where a new note goes. */
export interface NewNotePlace {
    readonly spaceId: string | null;
    readonly folderId: string | null;
    readonly parentId?: string | null;
}

/** What is being dragged, as the drop targets need to know it. */
interface Dragged {
    readonly kind: "note" | "folder";
    readonly id: string;
    readonly spaceId: string | null;
}

/** Where the folded branches are remembered. */
const COLLAPSED_KEY = "polaris.notes.collapsed";

/** The private shelf has no id, and something has to key it. */
const OWN = "own";

const NOTE_FIELDS: readonly SearchField<NoteSummary>[] = [
    { text: (note) => note.title, weight: 3 },
    { text: (note) => note.excerpt, weight: 1 }
];

/**
 * Where a download comes from.
 *
 * A plain address rather than an action, because what comes back is a file and
 * only the browser can save one. Assigning it starts the download without
 * leaving the page, since the answer carries a Content-Disposition.
 */
function exportHref(scope: "note" | "folder" | "space", id: string | null): string {
    const params = new URLSearchParams({ scope });
    if (id) params.set("id", id);
    return `/api/notes/export?${params.toString()}`;
}

function download(scope: "note" | "folder" | "space", id: string | null): void {
    // An export is built before it is answered - a shelf of notes is a zip the
    // server has to make - so it goes through the shared surface, which says so
    // until the first byte arrives. See `components/transfers`.
    saveFile(exportHref(scope, id), scope === "note" ? "note.md" : "notes.zip");
}

/**
 * The two keys every row answers to.
 *
 * Declared once because a shelf, a folder and a note all take them, and three
 * copies is three chances for one of them to stop matching what its own menu
 * says it does. A key pressed while a name is being typed is part of the name -
 * without that guard, backspacing over a folder name deletes the folder.
 */
function rowKeys(
    event: React.KeyboardEvent,
    handlers: { onRename?: () => void; onDelete?: () => void }
): void {
    if ((event.target as HTMLElement).closest("input, textarea, select, [contenteditable='true']")) return;
    if (handlers.onRename && shortcutPressed(event, "general.rename")) {
        event.preventDefault();
        event.stopPropagation();
        handlers.onRename();
        return;
    }
    if (handlers.onDelete && shortcutPressed(event, "general.delete")) {
        event.preventDefault();
        event.stopPropagation();
        handlers.onDelete();
    }
}

/** Folders and notebooks being deleted: the tree leaves them out meanwhile. */
const treeDepartures = createDepartures();

const shelfKey = (shelf: ShelfData) => shelf.space?.id ?? OWN;

/**
 * Open a note, or the notes screen with none (`noteId` null). One that is only
 * on this device (`onDevice`: made here and not sent, or a write just kept) is
 * opened in place: asking the server for a page about it would find nothing, or
 * nobody at all, and the screen already has what it needs to draw it.
 */
export function showNote(router: { push(href: string): void }, noteId: string | null, onDevice: boolean): void {
    const href = noteId ? `/notes?note=${noteId}` : "/notes";
    if (onDevice) window.history.pushState(null, "", href);
    else router.push(href);
}

/** Whether a role may change what is on a shelf. The private one is always
 *  yours; a space's guests read and no more. */
export function canWrite(shelf: ShelfData): boolean {
    return (
        !shelf.space ||
        shelf.space.role === "owner" ||
        shelf.space.role === "admin" ||
        shelf.space.role === "member"
    );
}

function canAdminister(shelf: ShelfData): boolean {
    return !shelf.space || shelf.space.role === "owner" || shelf.space.role === "admin";
}

export function NoteTree({
    shelves: given,
    activeNoteId,
    onNewNotebook,
    onPeople,
    onImport,
    onTemplates,
    onOpen,
    onCreate,
    onWrite,
    onMoveNote,
    onShareNote,
    onDeleteNote
}: {
    shelves: readonly ShelfData[];
    activeNoteId: string | null;
    /** Absent where the reader may not make one. */
    onNewNotebook?: () => void;
    onPeople: (spaceId: string) => void;
    onTemplates: (spaceId: string | null) => void;
    onImport: (shelf: { spaceId: string | null; folderId: string | null }) => void;
    /** Open a note in place. */
    onOpen: (noteId: string) => void;
    /** Make a note there; the screen asks which template when the shelf has any. */
    onCreate: (where: NewNotePlace) => void;
    /** Rename, pin, archive or move a note: drawn at once by the screen, sent in the background. */
    onWrite: (
        kind: typeof NOTE_MOVE | typeof NOTE_UPDATE,
        payload: Record<string, unknown>
    ) => Promise<{ error?: string } | null>;
    onMoveNote: (noteId: string) => void;
    onShareNote: (noteId: string) => void;
    /** Delete a note: the screen owns it, because the open note has to be let go of first. */
    onDeleteNote: (noteId: string) => void;
}) {
    const t = useTranslations("notes");
    const [query, setQuery] = useState("");
    const [error, setError] = useState("");
    const [collapsed, setCollapsed] = useState<readonly string[]>([]);
    // Folder names typed here, drawn before the server answers. The page that
    // answer brings has them, so they are let go of when it arrives.
    const [folderNames, setFolderNames] = useState<Readonly<Record<string, string>>>({});
    useEffect(() => setFolderNames({}), [given]);
    const gone = treeDepartures.useLeaving();
    const shelves = useMemo(
        () =>
            given
                .filter((shelf) => !shelf.space || !gone.has(shelf.space.id))
                .map((shelf) => ({
                    ...shelf,
                    folders: shelf.folders
                        .filter((folder) => !gone.has(folder.id))
                        .map((folder) =>
                            folderNames[folder.id]
                                ? { ...folder, name: folderNames[folder.id]! }
                                : folder
                        )
                })),
        [given, folderNames, gone]
    );
    const [renaming, setRenaming] = useState<string | null>(null);
    const [dragged, setDragged] = useState<Dragged | null>(null);
    const [over, setOver] = useState<string | null>(null);
    const [removing, setRemoving] = useState<{
        kind: "folder" | "space";
        id: string;
        name: string;
        held: string;
    } | null>(null);

    // Read after mount rather than during render: the server has no window, and
    // a first paint that differed from the second would be a hydration error.
    useEffect(() => {
        const saved = window.localStorage.getItem(COLLAPSED_KEY);
        if (!saved) return;
        try {
            const parsed: unknown = JSON.parse(saved);
            if (Array.isArray(parsed)) setCollapsed(parsed.filter((id) => typeof id === "string"));
        } catch {
            // Somebody else's key, or a half-written one. Start expanded.
        }
    }, []);

    const toggle = (key: string) => {
        setCollapsed((current) => {
            const next = current.includes(key)
                ? current.filter((entry) => entry !== key)
                : [...current, key];
            window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
            return next;
        });
    };

    /** A folder or shelf action. Each revalidates the page itself, so its
     *  answer already carries the new tree: no second fetch after it. */
    const act = async (run: () => Promise<{ error?: string; queued?: true }>) => {
        const result = await runAction(run, setError);
        if (result?.error) setError(result.error);
        return result;
    };
    /** A note write, drawn by the screen; its errors are shown there. */
    const place = async (kind: typeof NOTE_MOVE | typeof NOTE_UPDATE, payload: Record<string, unknown>) =>
        (await onWrite(kind, payload)) ?? { error: "" };

    const open = onOpen;
    const create = (where: NewNotePlace) => onCreate(where);

    const addFolder = async (where: { spaceId: string | null; parentId: string | null }) => {
        const result = await runAction(
            () => actions.createFolderAction({ name: "New folder", ...where }),
            setError
        );
        if (!result?.error) {
            // Straight into a rename, because "New folder" is not what anybody
            // wanted it called.
            if (result?.id) setRenaming(`folder:${result.id}`);
        }
    };

    const drop = async (target: { spaceId: string | null; folderId: string | null }) => {
        const moving = dragged;
        setDragged(null);
        setOver(null);
        if (!moving) return;
        if (moving.kind === "note") {
            await place(NOTE_MOVE, {
                noteId: moving.id,
                // Out to the top of wherever it landed: a note dropped into a
                // folder is filed there, not nested under whatever was.
                parentId: null,
                spaceId: target.spaceId,
                folderId: target.folderId
            });
            return;
        }
        await act(() =>
            actions.moveFolderAction({
                folderId: moving.id,
                spaceId: target.spaceId,
                parentId: target.folderId
            })
        );
    };

    const term = query.trim();
    const everything = useMemo(
        () => shelves.flatMap((shelf) => shelf.notes.map((note) => ({ ...note, shelf }))),
        [shelves]
    );
    if (term) {
        // Ranked rather than filtered: somebody looking for a note is typing a
        // title from memory, so the title counts for more than the excerpt, and
        // a typo in it is still forgiven when nothing matches as typed.
        const hits = searchItems(everything, term, NOTE_FIELDS);
        return (
            <aside aria-label={t("tree.label")} className="flex w-full flex-col gap-2 md:w-72 md:shrink-0">
                <TreeSearch
                    query={query}
                    onQuery={setQuery}
                    onNew={() => void create({ spaceId: null, folderId: null })}
                />
                {hits.length === 0 ? (
                    <Empty>{t("tree.noMatch")}</Empty>
                ) : (
                    <ul className="flex flex-col gap-0.5">
                        {hits.map((hit) => (
                            <li key={hit.id}>
                                <button
                                    type="button"
                                    onClick={() => open(hit.id)}
                                    className={cn(
                                        "flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-start transition-colors hover:bg-muted",
                                        activeNoteId === hit.id && "bg-muted"
                                    )}
                                >
                                    <span
                                        className="truncate text-sm font-medium"
                                        title={hit.title}
                                    >
                                        {hit.title}
                                    </span>
                                    <span className="truncate text-xs text-muted-foreground">
                                        {hit.shelf.space?.name ?? t("tree.myNotes")}
                                        {hit.excerpt ? ` - ${hit.excerpt}` : ""}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </aside>
        );
    }

    return (
        <aside aria-label={t("tree.label")} className="flex w-full flex-col gap-3 md:w-72 md:shrink-0">
            <TreeSearch
                query={query}
                onQuery={setQuery}
                onNew={() => void create({ spaceId: null, folderId: null })}
            />

            {error && (
                <p
                    role="alert"
                    className="rounded-md bg-danger-soft px-2 py-1.5 text-xs text-danger-ink"
                >
                    {error}
                </p>
            )}

            <div className="flex flex-col gap-3">
                {shelves.map((shelf) => {
                    const key = shelfKey(shelf);
                    const folded = collapsed.includes(`shelf:${key}`);
                    return (
                        <section key={key} className="flex flex-col gap-0.5">
                            <ShelfRow
                                shelf={shelf}
                                folded={folded}
                                renaming={renaming === `space:${shelf.space?.id}`}
                                dropping={over === `shelf:${key}`}
                                onToggle={() => toggle(`shelf:${key}`)}
                                onRename={(name) => {
                                    setRenaming(null);
                                    if (shelf.space && name && name !== shelf.space.name) {
                                        void act(() =>
                                            actions.updateSpaceAction({
                                                spaceId: shelf.space!.id,
                                                name
                                            })
                                        );
                                    }
                                }}
                                onStartRename={() => setRenaming(`space:${shelf.space?.id}`)}
                                onNewNote={() =>
                                    void create({
                                        spaceId: shelf.space?.id ?? null,
                                        folderId: null
                                    })
                                }
                                onNewFolder={() =>
                                    void addFolder({
                                        spaceId: shelf.space?.id ?? null,
                                        parentId: null
                                    })
                                }
                                onPeople={() => shelf.space && onPeople(shelf.space.id)}
                                onTemplates={() => onTemplates(shelf.space?.id ?? null)}
                                onImport={() =>
                                    onImport({ spaceId: shelf.space?.id ?? null, folderId: null })
                                }
                                onExport={() => download("space", shelf.space?.id ?? null)}
                                onDelete={() =>
                                    shelf.space &&
                                    setRemoving({
                                        kind: "space",
                                        id: shelf.space.id,
                                        name: shelf.space.name,
                                        held: ""
                                    })
                                }
                                onDragOver={() => setOver(`shelf:${key}`)}
                                onDragLeave={() =>
                                    setOver((at) => (at === `shelf:${key}` ? null : at))
                                }
                                onDrop={() =>
                                    void drop({ spaceId: shelf.space?.id ?? null, folderId: null })
                                }
                            />

                            {!folded && (
                                <Branch
                                    shelf={shelf}
                                    parentId={null}
                                    depth={1}
                                    collapsed={collapsed}
                                    renaming={renaming}
                                    activeNoteId={activeNoteId}
                                    over={over}
                                    onToggle={toggle}
                                    onOpen={open}
                                    onStartRename={setRenaming}
                                    onRenameFolder={(folderId, name) => {
                                        setRenaming(null);
                                        if (!name) return;
                                        setFolderNames((names) => ({ ...names, [folderId]: name }));
                                        void act(() => actions.updateFolderAction({ folderId, name })).then((result) => {
                                            if (result && !result.error) return;
                                            setFolderNames((names) =>
                                                Object.fromEntries(Object.entries(names).filter(([id]) => id !== folderId))
                                            );
                                        });
                                    }}
                                    onRenameNote={(noteId, title) => {
                                        setRenaming(null);
                                        if (title)
                                            void place(NOTE_UPDATE, { noteId, title });
                                    }}
                                    onCreateNote={create}
                                    onCreateFolder={addFolder}
                                    onImport={onImport}
                                    onMoveNote={onMoveNote}
                                    onShareNote={onShareNote}
                                    onDeleteNote={onDeleteNote}
                                    onAct={act}
                                    onPlace={place}
                                    onRemove={setRemoving}
                                    onDragStart={setDragged}
                                    onDragEnd={() => {
                                        setDragged(null);
                                        setOver(null);
                                    }}
                                    onOver={setOver}
                                    onDrop={drop}
                                />
                            )}
                        </section>
                    );
                })}
            </div>

            {onNewNotebook && (
                <Button size="sm" variant="ghost" onClick={onNewNotebook} className="justify-start">
                    <Plus className="size-4" />
                    {t("tree.newNotebook")}
                </Button>
            )}

            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(next) => !next && setRemoving(null)}
                name={removing?.name ?? ""}
                kind={removing?.kind === "space" ? "notebook" : "folder"}
                requireTyping={removing?.kind === "space"}
                title={
                    removing?.kind === "space" ? t("tree.deleteNotebook") : t("tree.deleteFolder")
                }
                question={
                    removing?.kind === "space"
                        ? undefined
                        : t.rich("tree.deleteFolderQuestion", {
                              name: removing?.name ?? "",
                              strong: (chunks) => (
                                  <span key="name" className="font-medium text-foreground">
                                      {chunks}
                                  </span>
                              )
                          })
                }
                description={
                    removing?.kind === "space"
                        ? t("tree.deleteNotebookBody")
                        : t("tree.deleteFolderBody")
                }
                confirmLabel={
                    removing?.kind === "space" ? t("tree.deleteNotebook") : t("tree.deleteFolder")
                }
                onConfirm={async () => {
                    if (!removing) return;
                    const { kind, id } = removing;
                    setRemoving(null);
                    const refused = await treeDepartures.leave(id, () =>
                        kind === "space"
                            ? actions.deleteSpaceAction(id)
                            : actions.deleteFolderAction(id)
                    );
                    if (refused !== null) setError(refused || t("tree.deleteFailed"));
                }}
            />
        </aside>
    );
}

function Empty({ children }: { children: React.ReactNode }) {
    return (
        <p className="rounded-lg border border-dashed border-border px-3 py-8 text-center text-xs text-muted-foreground">
            {children}
        </p>
    );
}

function TreeSearch({
    query,
    onQuery,
    onNew
}: {
    query: string;
    onQuery: (value: string) => void;
    onNew: () => void;
}) {
    const t = useTranslations("notes");
    return (
        <div className="flex items-center gap-2">
            <div className="relative flex-1">
                <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                    value={query}
                    onChange={(event) => onQuery(event.target.value)}
                    placeholder={t("tree.find")}
                    aria-label={t("tree.find")}
                    className="h-8 w-full rounded-md border border-border bg-field ps-7 pe-2 text-xs hover:border-border-strong focus:border-border-strong"
                />
            </div>
            <button
                type="button"
                aria-label={t("tree.newNote")}
                title={t("tree.newNote")}
                onClick={onNew}
                className="rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
                <Plus className="size-4" />
            </button>
        </div>
    );
}

/** The name of a row, or the field that is renaming it. One component so a
 *  rename looks identical wherever it happens. */
function RowName({
    name,
    renaming,
    onCommit,
    className
}: {
    name: string;
    renaming: boolean;
    onCommit: (value: string) => void;
    className?: string;
}) {
    const t = useTranslations("notes");
    const [draft, setDraft] = useState(name);
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (renaming) {
            setDraft(name);
            field.current?.focus();
            field.current?.select();
        }
    }, [renaming, name]);

    if (!renaming) {
        return (
            <span className={cn("truncate", className)} title={name}>
                {name}
            </span>
        );
    }
    return (
        <Input
            ref={field}
            bare
            value={draft}
            aria-label={t("tree.renameNamed", { name })}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => onCommit(draft.trim())}
            onKeyDown={(event) => {
                if (event.key === "Enter") onCommit(draft.trim());
                // Escape leaves the name alone, which is what every rename
                // anywhere else does.
                if (event.key === "Escape") onCommit("");
            }}
            className={cn("h-6 flex-1 py-0 text-sm", className)}
        />
    );
}

function ShelfRow({
    shelf,
    folded,
    renaming,
    dropping,
    onToggle,
    onRename,
    onStartRename,
    onNewNote,
    onNewFolder,
    onPeople,
    onTemplates,
    onImport,
    onExport,
    onDelete,
    onDragOver,
    onDragLeave,
    onDrop
}: {
    shelf: ShelfData;
    folded: boolean;
    renaming: boolean;
    dropping: boolean;
    onToggle: () => void;
    onRename: (name: string) => void;
    onStartRename: () => void;
    onNewNote: () => void;
    onNewFolder: () => void;
    onPeople: () => void;
    onTemplates: () => void;
    onImport: () => void;
    onExport: () => void;
    onDelete: () => void;
    onDragOver: () => void;
    onDragLeave: () => void;
    onDrop: () => void;
}) {
    const t = useTranslations("notes");
    const name = shelf.space?.name ?? t("tree.myNotes");
    const writable = canWrite(shelf);
    return (
        <ContextMenu>
            <ContextMenuTrigger asChild>
                <div
                    onKeyDown={(event) =>
                        rowKeys(event, {
                            onRename:
                                shelf.space && canAdminister(shelf) ? onStartRename : undefined,
                            onDelete: shelf.space && canAdminister(shelf) ? onDelete : undefined
                        })
                    }
                    onDragOver={(event) => {
                        if (!writable) return;
                        event.preventDefault();
                        onDragOver();
                    }}
                    onDragLeave={onDragLeave}
                    onDrop={(event) => {
                        event.preventDefault();
                        onDrop();
                    }}
                    className={cn(
                        "group flex items-center gap-1 rounded-md px-1 py-1 transition-colors hover:bg-muted",
                        dropping && "bg-primary/10 ring-1 ring-primary/40"
                    )}
                >
                    <button
                        type="button"
                        onClick={onToggle}
                        aria-expanded={!folded}
                        aria-label={
                            folded ? t("tree.showNamed", { name }) : t("tree.hideNamed", { name })
                        }
                        className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <ChevronRight
                            className={cn("size-3.5 transition-transform", !folded && "rotate-90")}
                        />
                    </button>
                    {shelf.space ? (
                        <span
                            aria-hidden="true"
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: shelf.space.color }}
                        />
                    ) : (
                        <NotebookPen className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <RowName
                        name={name}
                        renaming={renaming}
                        onCommit={onRename}
                        className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                    />
                    {writable && (
                        <button
                            type="button"
                            aria-label={t("tree.newNoteIn", { name })}
                            title={t("tree.newNote")}
                            onClick={onNewNote}
                            className="ms-auto rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                        >
                            <Plus className="size-3.5" />
                        </button>
                    )}
                </div>
            </ContextMenuTrigger>
            <ContextMenuContent>
                {writable && (
                    <>
                        <ContextMenuItem onSelect={onNewNote}>
                            <FilePlus2 className="size-3.5" />
                            {t("tree.newNote")}
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={onNewFolder}>
                            <FolderPlus className="size-3.5" />
                            {t("tree.newFolder")}
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={onImport}>
                            <Import className="size-3.5" />
                            {t("tree.import")}
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={onTemplates}>
                            <LayoutTemplate className="size-3.5" />
                            {t("tree.templates")}
                        </ContextMenuItem>
                    </>
                )}
                {shelf.space?.exportable !== false && (
                    <ContextMenuItem onSelect={onExport}>
                        <Download className="size-3.5" />
                        {t("tree.export")}
                    </ContextMenuItem>
                )}
                {shelf.space && canAdminister(shelf) && (
                    <>
                        <ContextMenuSeparator />
                        <ContextMenuItem onSelect={onStartRename}>
                            <Pencil className="size-3.5" />
                            {t("tree.rename")}
                            {/* i18n-ignore: a key on the keyboard */}
                            <ShortcutHint id="general.rename" />
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={onPeople}>
                            <Users className="size-3.5" />
                            {t("tree.people")}
                        </ContextMenuItem>
                        <ContextMenuSeparator />
                        <ContextMenuItem variant="danger" onSelect={onDelete}>
                            <Trash2 className="size-3.5" />
                            {t("tree.deleteNotebook")}
                            <ShortcutHint id="general.delete" />
                        </ContextMenuItem>
                    </>
                )}
            </ContextMenuContent>
        </ContextMenu>
    );
}

/**
 * One level of a shelf: the folders filed at this level, then the notes.
 *
 * Recursive rather than flattened because a folder holds folders, and the
 * alternative - one list with a depth on every row - has to be rebuilt from
 * scratch every time anything moves.
 */
function Branch({
    shelf,
    parentId,
    depth,
    collapsed,
    renaming,
    activeNoteId,
    over,
    onToggle,
    onOpen,
    onStartRename,
    onRenameFolder,
    onRenameNote,
    onCreateNote,
    onCreateFolder,
    onImport,
    onMoveNote,
    onShareNote,
    onDeleteNote,
    onAct,
    onPlace,
    onRemove,
    onDragStart,
    onDragEnd,
    onOver,
    onDrop
}: {
    shelf: ShelfData;
    parentId: string | null;
    depth: number;
    collapsed: readonly string[];
    renaming: string | null;
    activeNoteId: string | null;
    over: string | null;
    onToggle: (key: string) => void;
    onOpen: (id: string) => void;
    onStartRename: (key: string) => void;
    onRenameFolder: (folderId: string, name: string) => void;
    onRenameNote: (noteId: string, title: string) => void;
    onCreateNote: (where: {
        spaceId: string | null;
        folderId: string | null;
        parentId?: string | null;
    }) => void;
    onCreateFolder: (where: { spaceId: string | null; parentId: string | null }) => void;
    onImport: (shelf: { spaceId: string | null; folderId: string | null }) => void;
    onMoveNote: (noteId: string) => void;
    onShareNote: (noteId: string) => void;
    onDeleteNote: (noteId: string) => void;
    onAct: (run: () => Promise<{ error?: string; queued?: true }>) => Promise<{ error?: string } | null>;
    onPlace: (kind: typeof NOTE_MOVE | typeof NOTE_UPDATE, payload: Record<string, unknown>) => Promise<{ error?: string }>;
    onRemove: (target: {
        kind: "folder" | "space";
        id: string;
        name: string;
        held: string;
    }) => void;
    onDragStart: (dragged: Dragged) => void;
    onDragEnd: () => void;
    onOver: (key: string | null) => void;
    onDrop: (target: { spaceId: string | null; folderId: string | null }) => void;
}) {
    const t = useTranslations("notes");
    const spaceId = shelf.space?.id ?? null;
    const writable = canWrite(shelf);
    const folders = shelf.folders.filter((folder) => folder.parentId === parentId);
    // Only the top of each note tree: a nested note is drawn by its own parent,
    // and the service already ordered them depth-first.
    const notes = shelf.notes.filter(
        (note) => note.folderId === parentId && note.parentId === null
    );

    if (folders.length === 0 && notes.length === 0) {
        return parentId === null ? (
            <p className="px-2 py-3 text-xs text-muted-foreground">{t("tree.emptyShelf")}</p>
        ) : null;
    }

    return (
        <ul className="flex flex-col gap-0.5">
            {folders.map((folder) => {
                const folded = collapsed.includes(`folder:${folder.id}`);
                const key = `folder:${folder.id}`;
                return (
                    <li key={folder.id}>
                        <ContextMenu>
                            <ContextMenuTrigger asChild>
                                <div
                                    draggable={writable}
                                    onKeyDown={(event) =>
                                        rowKeys(event, {
                                            onRename: writable
                                                ? () => onStartRename(key)
                                                : undefined,
                                            onDelete: writable
                                                ? () =>
                                                      onRemove({
                                                          kind: "folder",
                                                          id: folder.id,
                                                          name: folder.name,
                                                          held: ""
                                                      })
                                                : undefined
                                        })
                                    }
                                    onDragStart={() =>
                                        onDragStart({ kind: "folder", id: folder.id, spaceId })
                                    }
                                    onDragEnd={onDragEnd}
                                    onDragOver={(event) => {
                                        if (!writable) return;
                                        event.preventDefault();
                                        onOver(key);
                                    }}
                                    onDragLeave={() => onOver(null)}
                                    onDrop={(event) => {
                                        event.preventDefault();
                                        onDrop({ spaceId, folderId: folder.id });
                                    }}
                                    className={cn(
                                        "group flex items-center gap-1 rounded-md pe-1 transition-colors hover:bg-muted",
                                        over === key && "bg-primary/10 ring-1 ring-primary/40"
                                    )}
                                    style={{ paddingLeft: `${depth * 0.75}rem` }}
                                >
                                    <button
                                        type="button"
                                        onClick={() => onToggle(key)}
                                        aria-expanded={!folded}
                                        aria-label={
                                            folded
                                                ? t("tree.openNamed", { name: folder.name })
                                                : t("tree.closeNamed", { name: folder.name })
                                        }
                                        className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                                    >
                                        <ChevronRight
                                            className={cn(
                                                "size-3.5 transition-transform",
                                                !folded && "rotate-90"
                                            )}
                                        />
                                    </button>
                                    {folder.icon ? (
                                        <span aria-hidden="true" className="text-sm leading-none">
                                            {folder.icon}
                                        </span>
                                    ) : folded ? (
                                        <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                                    ) : (
                                        <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
                                    )}
                                    <RowName
                                        name={folder.name}
                                        renaming={renaming === key}
                                        onCommit={(name) => onRenameFolder(folder.id, name)}
                                        className="py-1.5 text-sm"
                                    />
                                    {writable && (
                                        <button
                                            type="button"
                                            aria-label={t("tree.newNoteIn", { name: folder.name })}
                                            title={t("tree.newNote")}
                                            onClick={() =>
                                                onCreateNote({ spaceId, folderId: folder.id })
                                            }
                                            className="ms-auto rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                                        >
                                            <Plus className="size-3.5" />
                                        </button>
                                    )}
                                </div>
                            </ContextMenuTrigger>
                            {writable && (
                                <ContextMenuContent>
                                    <ContextMenuItem
                                        onSelect={() =>
                                            onCreateNote({ spaceId, folderId: folder.id })
                                        }
                                    >
                                        <FilePlus2 className="size-3.5" />
                                        {t("tree.newNote")}
                                    </ContextMenuItem>
                                    <ContextMenuItem
                                        onSelect={() =>
                                            onCreateFolder({ spaceId, parentId: folder.id })
                                        }
                                    >
                                        <FolderPlus className="size-3.5" />
                                        {t("tree.newFolderInside")}
                                    </ContextMenuItem>
                                    <ContextMenuItem
                                        onSelect={() => onImport({ spaceId, folderId: folder.id })}
                                    >
                                        <Import className="size-3.5" />
                                        {t("tree.import")}
                                    </ContextMenuItem>
                                    {shelf.space?.exportable !== false && (
                                        <ContextMenuItem onSelect={() => download("folder", folder.id)}>
                                            <Download className="size-3.5" />
                                            {t("tree.export")}
                                        </ContextMenuItem>
                                    )}
                                    <ContextMenuSeparator />
                                    <ContextMenuItem onSelect={() => onStartRename(key)}>
                                        <Pencil className="size-3.5" />
                                        {t("tree.rename")}
                                        {/* i18n-ignore: a key on the keyboard */}
                                        <ShortcutHint id="general.rename" />
                                    </ContextMenuItem>
                                    <ContextMenuSeparator />
                                    <ContextMenuItem
                                        variant="danger"
                                        onSelect={() =>
                                            onRemove({
                                                kind: "folder",
                                                id: folder.id,
                                                name: folder.name,
                                                held: ""
                                            })
                                        }
                                    >
                                        <Trash2 className="size-3.5" />
                                        {t("tree.deleteFolder")}
                                        <ShortcutHint id="general.delete" />
                                    </ContextMenuItem>
                                </ContextMenuContent>
                            )}
                        </ContextMenu>

                        {!folded && (
                            <Branch
                                shelf={shelf}
                                parentId={folder.id}
                                depth={depth + 1}
                                collapsed={collapsed}
                                renaming={renaming}
                                activeNoteId={activeNoteId}
                                over={over}
                                onToggle={onToggle}
                                onOpen={onOpen}
                                onStartRename={onStartRename}
                                onRenameFolder={onRenameFolder}
                                onRenameNote={onRenameNote}
                                onCreateNote={onCreateNote}
                                onCreateFolder={onCreateFolder}
                                onImport={onImport}
                                onMoveNote={onMoveNote}
                                onShareNote={onShareNote}
                                onDeleteNote={onDeleteNote}
                                onAct={onAct}
                                onPlace={onPlace}
                                onRemove={onRemove}
                                onDragStart={onDragStart}
                                onDragEnd={onDragEnd}
                                onOver={onOver}
                                onDrop={onDrop}
                            />
                        )}
                    </li>
                );
            })}

            {notes.map((note) => (
                <NoteBranch
                    key={note.id}
                    shelf={shelf}
                    note={note}
                    depth={depth}
                    collapsed={collapsed}
                    renaming={renaming}
                    activeNoteId={activeNoteId}
                    onToggle={onToggle}
                    onOpen={onOpen}
                    onStartRename={onStartRename}
                    onRenameNote={onRenameNote}
                    onCreateNote={onCreateNote}
                    onMoveNote={onMoveNote}
                    onShareNote={onShareNote}
                    onDeleteNote={onDeleteNote}
                    onPlace={onPlace}
                    onDragStart={onDragStart}
                    onDragEnd={onDragEnd}
                />
            ))}
        </ul>
    );
}

/**
 * What a note row offers on hover: a page inside it, and the row's menu - the
 * same one a right-click opens, so the two never drift apart. Visible on
 * keyboard focus too, and always on a touch screen, where nothing hovers.
 */
function RowActions({ name, onAdd }: { name: string; onAdd: () => void }) {
    const t = useTranslations("notes");
    const reveal =
        "rounded p-0.5 text-muted-foreground transition-opacity hover:bg-background hover:text-foreground md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100";
    return (
        <span className="ms-auto flex shrink-0 items-center">
            <button
                type="button"
                aria-label={t("tree.addPageInside", { name })}
                title={t("tree.addUnder")}
                onClick={(event) => {
                    event.stopPropagation();
                    onAdd();
                }}
                className={reveal}
            >
                <Plus className="size-3.5" />
            </button>
            <button
                type="button"
                aria-label={t("tree.moreFor", { name })}
                title={t("tree.more")}
                onClick={(event) => {
                    event.stopPropagation();
                    // The row's own menu, opened where the button is.
                    const box = event.currentTarget.getBoundingClientRect();
                    event.currentTarget.dispatchEvent(
                        new MouseEvent("contextmenu", {
                            bubbles: true,
                            cancelable: true,
                            clientX: box.left,
                            clientY: box.bottom
                        })
                    );
                }}
                className={reveal}
            >
                <MoreHorizontal className="size-3.5" />
            </button>
        </span>
    );
}

/** Whether a note row has a write still on this device: a clock while it waits
 *  for Polaris, an alert when Polaris did not take it. */
function OfflineMark({ state }: { state: TreeNote["offline"] }) {
    const t = useTranslations("notes");
    if (!state) return null;
    const label = state === "failed" ? t("tree.notSent") : t("tree.waiting");
    const Icon = state === "failed" ? AlertCircle : Clock;
    return (
        <span title={label} className={cn("ms-auto shrink-0", state === "failed" ? "text-danger" : "text-muted-foreground")}>
            <Icon className="size-3" aria-hidden />
            <span className="sr-only">{label}</span>
        </span>
    );
}

/** A note and everything nested under it. */
function NoteBranch({
    shelf,
    note,
    depth,
    collapsed,
    renaming,
    activeNoteId,
    onToggle,
    onOpen,
    onStartRename,
    onRenameNote,
    onCreateNote,
    onMoveNote,
    onShareNote,
    onDeleteNote,
    onPlace,
    onDragStart,
    onDragEnd
}: {
    shelf: ShelfData;
    note: NoteSummary;
    depth: number;
    collapsed: readonly string[];
    renaming: string | null;
    activeNoteId: string | null;
    onToggle: (key: string) => void;
    onOpen: (id: string) => void;
    onStartRename: (key: string) => void;
    onRenameNote: (noteId: string, title: string) => void;
    onCreateNote: (where: {
        spaceId: string | null;
        folderId: string | null;
        parentId?: string | null;
    }) => void;
    onMoveNote: (noteId: string) => void;
    onShareNote: (noteId: string) => void;
    onDeleteNote: (noteId: string) => void;
    onPlace: (kind: typeof NOTE_MOVE | typeof NOTE_UPDATE, payload: Record<string, unknown>) => Promise<{ error?: string }>;
    onDragStart: (dragged: Dragged) => void;
    onDragEnd: () => void;
}) {
    const t = useTranslations("notes");
    const spaceId = shelf.space?.id ?? null;
    const writable = canWrite(shelf);
    const key = `note:${note.id}`;
    const folded = collapsed.includes(key);
    const children = shelf.notes.filter((entry) => entry.parentId === note.id);

    return (
        <li>
            <ContextMenu>
                <ContextMenuTrigger asChild>
                    <div
                        draggable={writable}
                        onKeyDown={(event) =>
                            rowKeys(event, {
                                onRename: writable ? () => onStartRename(key) : undefined,
                                onDelete: writable
                                    ? () => onDeleteNote(note.id)
                                    : undefined
                            })
                        }
                        onDragStart={() => onDragStart({ kind: "note", id: note.id, spaceId })}
                        onDragEnd={onDragEnd}
                        className={cn(
                            "group flex items-center gap-0.5 rounded-md pe-1 transition-colors hover:bg-muted",
                            activeNoteId === note.id && "bg-muted"
                        )}
                        style={{ paddingLeft: `${depth * 0.75}rem` }}
                    >
                        {note.hasChildren ? (
                            <button
                                type="button"
                                onClick={() => onToggle(key)}
                                aria-expanded={!folded}
                                aria-label={
                                    folded
                                        ? t("tree.showUnder", { name: note.title })
                                        : t("tree.hideUnder", { name: note.title })
                                }
                                className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                            >
                                <ChevronRight
                                    className={cn(
                                        "size-3.5 transition-transform",
                                        !folded && "rotate-90"
                                    )}
                                />
                            </button>
                        ) : (
                            <span className="w-[1.125rem] shrink-0" aria-hidden="true" />
                        )}

                        {renaming === key ? (
                            <RowName
                                name={note.title}
                                renaming
                                onCommit={(title) => onRenameNote(note.id, title)}
                                className="py-1.5 text-sm font-medium"
                            />
                        ) : (
                            <button
                                type="button"
                                onClick={() => onOpen(note.id)}
                                className="flex min-w-0 flex-1 flex-col gap-0.5 py-1.5 pe-1 text-start"
                            >
                                <span className="flex min-w-0 items-center gap-1.5">
                                    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center text-sm leading-none">
                                        {note.icon ?? <FileText className="size-3.5 text-muted-foreground" />}
                                    </span>
                                    {note.pinned && (
                                        <Pin className="size-3 shrink-0 text-primary" />
                                    )}
                                    <span
                                        className="truncate text-sm font-medium"
                                        title={note.title}
                                    >
                                        {note.title}
                                    </span>
                                    <OfflineMark state={(note as TreeNote).offline} />
                                </span>
                                {note.excerpt && (
                                    <span
                                        className="truncate ps-[1.375rem] text-xs text-muted-foreground"
                                        title={note.excerpt}
                                    >
                                        {note.excerpt}
                                    </span>
                                )}
                            </button>
                        )}
                        {writable && renaming !== key && (
                            <RowActions
                                name={note.title}
                                onAdd={() => onCreateNote({ spaceId, folderId: note.folderId, parentId: note.id })}
                            />
                        )}
                    </div>
                </ContextMenuTrigger>
                {writable && (
                    <ContextMenuContent>
                        <ContextMenuItem
                            onSelect={() =>
                                onCreateNote({
                                    spaceId,
                                    folderId: note.folderId,
                                    parentId: note.id
                                })
                            }
                        >
                            <CornerDownRight className="size-3.5" />
                            {t("tree.addUnder")}
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={() => onStartRename(key)}>
                            <Pencil className="size-3.5" />
                            {t("tree.rename")}
                            {/* i18n-ignore: a key on the keyboard */}
                            <ShortcutHint id="general.rename" />
                        </ContextMenuItem>
                        <ContextMenuItem
                            onSelect={() =>
                                void onPlace(NOTE_UPDATE, { noteId: note.id, pinned: !note.pinned })
                            }
                        >
                            {note.pinned ? (
                                <PinOff className="size-3.5" />
                            ) : (
                                <Pin className="size-3.5" />
                            )}
                            {note.pinned ? t("tree.unpin") : t("tree.pin")}
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={() => onMoveNote(note.id)}>
                            <FolderPlus className="size-3.5" />
                            {t("tree.moveTo")}
                        </ContextMenuItem>
                        {/* Made here and not on Polaris yet: a link or an export of it
                            is Polaris's to make, so they wait for it, and say so. */}
                        {shelf.space?.shareable !== false && (
                            <ContextMenuItem
                                disabled={(note as TreeNote).unsent}
                                title={(note as TreeNote).unsent ? t("view.needsPolaris") : undefined}
                                onSelect={() => onShareNote(note.id)}
                            >
                                <Share2 className="size-3.5" />
                                {t("tree.shareLink")}
                            </ContextMenuItem>
                        )}
                        {shelf.space?.exportable !== false && (
                            <ContextMenuItem
                                disabled={(note as TreeNote).unsent}
                                title={(note as TreeNote).unsent ? t("view.needsPolaris") : undefined}
                                onSelect={() => download("note", note.id)}
                            >
                                <Download className="size-3.5" />
                                {t("tree.export")}
                            </ContextMenuItem>
                        )}
                        <ContextMenuSeparator />
                        <ContextMenuItem
                            onSelect={() =>
                                void onPlace(NOTE_UPDATE, { noteId: note.id, archived: true })
                            }
                        >
                            <Archive className="size-3.5" />
                            {t("tree.archive")}
                        </ContextMenuItem>
                        <ContextMenuItem
                            variant="danger"
                            onSelect={() =>
                                onDeleteNote(note.id)
                            }
                        >
                            <Trash2 className="size-3.5" />
                            {t("tree.delete")}
                            <ShortcutHint id="general.delete" />
                        </ContextMenuItem>
                    </ContextMenuContent>
                )}
            </ContextMenu>

            {!folded && children.length > 0 && (
                <ul className="flex flex-col gap-0.5">
                    {children.map((child) => (
                        <NoteBranch
                            key={child.id}
                            shelf={shelf}
                            note={child}
                            depth={depth + 1}
                            collapsed={collapsed}
                            renaming={renaming}
                            activeNoteId={activeNoteId}
                            onToggle={onToggle}
                            onOpen={onOpen}
                            onStartRename={onStartRename}
                            onRenameNote={onRenameNote}
                            onCreateNote={onCreateNote}
                            onMoveNote={onMoveNote}
                            onShareNote={onShareNote}
                            onDeleteNote={onDeleteNote}
                            onPlace={onPlace}
                            onDragStart={onDragStart}
                            onDragEnd={onDragEnd}
                        />
                    ))}
                </ul>
            )}
        </li>
    );
}
