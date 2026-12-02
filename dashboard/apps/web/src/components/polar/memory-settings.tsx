"use client";

/**
 * Polar settings > Memory: every note Polar keeps about the person, with the
 * switch that turns memory off. Search, filter by type and by where a note
 * applies (every chat, or one project), pin, add and edit (name, type, scope,
 * description, details), follow `[[name]]` links and see what links back,
 * export and import, delete one or all. Pins, deletes and the switch show at
 * once and are put back if the server refuses; a save waits for the server,
 * which may refuse a name already taken.
 */

import {
    ChevronRight,
    Download,
    Pencil,
    Pin,
    PinOff,
    Plus,
    Search,
    Trash2,
    Upload
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
    Badge,
    Button,
    cn,
    ConfirmDeleteDialog,
    Input,
    Select,
    settingType,
    Skeleton,
    Switch,
    Textarea,
    useToast
} from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { saveFile } from "@/components/transfers/move-file";
import { Section } from "@/components/polar/settings-section";
import {
    backlinksOf,
    checkNote,
    MEMORY_BODY_MAX,
    MEMORY_DESCRIPTION_MAX,
    MEMORY_IMPORT_MAX_BYTES,
    MEMORY_KINDS,
    MEMORY_NAME_MAX,
    noteLinks,
    searchNotes,
    splitLinks,
    type MemoryKind,
    type MemorySource,
    type NoteField
} from "@/lib/polar/memory-notes";

export interface MemoryRow {
    id: string;
    name: string;
    description: string;
    kind: MemoryKind;
    body: string;
    projectId: string | null;
    pinned: boolean;
    source: MemorySource;
    useCount: number;
    lastUsedAt: string | null;
    updatedAt: string;
}

interface Project {
    id: string;
    name: string;
}

interface Loaded {
    enabled: boolean;
    memories: MemoryRow[];
    projects: Project[];
}

interface Draft {
    name: string;
    description: string;
    kind: MemoryKind;
    body: string;
    /** "person", or a project's id. */
    scope: string;
}

const PERSON = "person";
const ALL = "all";

/** The most each field may hold, for its "too long" message. */
const MOST: Record<NoteField, number> = {
    name: MEMORY_NAME_MAX,
    description: MEMORY_DESCRIPTION_MAX,
    body: MEMORY_BODY_MAX,
    kind: 0
};

/** Why a draft cannot be saved as typed, and the field it is about, or null
 *  when it can. An empty description is incomplete rather than wrong, so it
 *  has no message of its own until a save is tried. */
export function noteProblem(draft: {
    name: string;
    description: string;
    kind: string;
    body: string;
}): { refusal: string; field: NoteField } | null {
    const checked = checkNote(draft);
    if (!("refusal" in checked)) return null;
    if (checked.refusal === "empty" && checked.field === "description") return null;
    return checked;
}

const CACHE_KEY = "polar.memories.v2";

function readCache(): Loaded | null {
    try {
        const raw = window.sessionStorage.getItem(CACHE_KEY);
        const value = raw ? (JSON.parse(raw) as Loaded) : null;
        return value && Array.isArray(value.memories) && Array.isArray(value.projects)
            ? value
            : null;
    } catch {
        return null;
    }
}

function writeCache(value: Loaded): void {
    try {
        window.sessionStorage.setItem(CACHE_KEY, JSON.stringify(value));
    } catch {
        // Not cached; the next open asks again.
    }
}

async function send(url: string, method: string, body?: unknown): Promise<Response | null> {
    return fetch(url, {
        method,
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
    }).catch(() => null);
}

const KNOWN_ERRORS = [
    "empty",
    "too_long",
    "secret",
    "invalid_name",
    "invalid_kind",
    "full",
    "name_taken",
    "no_project",
    "not_found",
    "rate_limited"
] as const;
type MemoryError = (typeof KNOWN_ERRORS)[number] | "failed";

/** The refusal code a memory route answered with, as one the screen has words for. */
function refusalOf(code: unknown): MemoryError {
    return (KNOWN_ERRORS as readonly unknown[]).includes(code) ? (code as MemoryError) : "failed";
}

function fieldOf(value: unknown): NoteField | null {
    return value === "name" || value === "description" || value === "body" || value === "kind"
        ? value
        : null;
}

const IMPORT_ERRORS = ["large", "json", "version", "shape", "empty", "rate_limited"] as const;

/** A text with its `[[name]]` links drawn as links to those notes. */
function Linked({
    text,
    names,
    onOpen
}: {
    text: string;
    names: ReadonlySet<string>;
    onOpen: (name: string) => void;
}) {
    const t = useTranslations("polar");
    return (
        <>
            {splitLinks(text).map((segment, index) =>
                "link" in segment ? (
                    names.has(segment.link) ? (
                        <button
                            key={index}
                            type="button"
                            className="text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={() => onOpen(segment.link)}
                        >
                            {segment.label}
                        </button>
                    ) : (
                        <span
                            key={index}
                            className="text-muted-foreground line-through"
                            title={t("settings.memory.missing", { name: segment.link })}
                        >
                            {segment.label}
                        </span>
                    )
                ) : (
                    <span key={index}>{segment.text}</span>
                )
            )}
        </>
    );
}

/** The form a note is added or changed in. */
function NoteEditor({
    initial,
    projects,
    label,
    onSave,
    onCancel
}: {
    initial: Draft;
    projects: readonly Project[];
    label: string;
    /** Resolves with the server's refusal, or null once saved. */
    onSave: (draft: Draft) => Promise<{ error: MemoryError; field: NoteField | null } | null>;
    onCancel: () => void;
}) {
    const t = useTranslations("polar");
    const [draft, setDraft] = useState(initial);
    const [saving, setSaving] = useState(false);
    const [refused, setRefused] = useState<{ error: MemoryError; field: NoteField | null } | null>(
        null
    );
    const formId = useId();
    const problem = noteProblem(draft);
    const changed = JSON.stringify(draft) !== JSON.stringify(initial);
    const ready = draft.description.trim() !== "" && !problem && changed && !saving;
    const set = (patch: Partial<Draft>) => {
        setRefused(null);
        setDraft((before) => ({ ...before, ...patch }));
    };
    const messageFor = (field: NoteField): string | null => {
        if (problem?.field === field) {
            return t(`settings.memory.errors.${refusalOf(problem.refusal)}`, { most: MOST[field] });
        }
        if (refused?.field === field)
            return t(`settings.memory.errors.${refused.error}`, { most: MOST[field] });
        return null;
    };
    const save = async () => {
        if (!ready) return;
        setSaving(true);
        const answer = await onSave(draft);
        setSaving(false);
        if (answer) setRefused(answer);
    };
    const scopeOptions = [
        { value: PERSON, label: t("settings.memory.scopes.person") },
        ...projects.map((project) => ({
            value: project.id,
            label: t("settings.memory.scopes.project", { name: project.name })
        }))
    ];
    /** One labeled field: its name over the control, then either what is
     *  wrong with it or a hint, tied to the control so a reader hears both. */
    const field = (
        name: NoteField,
        control: (ids: { id: string; describedBy: string }) => ReactNode,
        hint?: string
    ) => {
        const message = messageFor(name);
        const id = `${formId}-${name}`;
        return (
            <div className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                <label htmlFor={id} className="font-medium">
                    {t(`settings.memory.fields.${name}`)}
                </label>
                {control({ id, describedBy: `${id}-note` })}
                {message ? (
                    <span id={`${id}-note`} role="alert" className={settingType.error}>
                        {message}
                    </span>
                ) : hint ? (
                    <span id={`${id}-note`} className={settingType.hint}>
                        {hint}
                    </span>
                ) : null}
            </div>
        );
    };
    return (
        <form
            aria-label={label}
            className="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3"
            onSubmit={(event) => {
                event.preventDefault();
                void save();
            }}
            onKeyDown={(event) => {
                if (event.key === "Escape") {
                    event.stopPropagation();
                    onCancel();
                }
            }}
        >
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                {field(
                    "name",
                    (ids) => (
                        <Input
                            id={ids.id}
                            aria-describedby={ids.describedBy}
                            autoFocus
                            value={draft.name}
                            aria-invalid={messageFor("name") ? true : undefined}
                            placeholder={t("settings.memory.namePlaceholder")}
                            className="font-mono"
                            onChange={(event) => set({ name: event.target.value })}
                        />
                    ),
                    t("settings.memory.nameHint")
                )}
                <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                    <span className="font-medium">{t("settings.memory.fields.kind")}</span>
                    <Select
                        value={draft.kind}
                        aria-label={t("settings.memory.fields.kind")}
                        options={MEMORY_KINDS.map((kind) => ({
                            value: kind,
                            label: t(`memoryNotes.kinds.${kind}`)
                        }))}
                        onValueChange={(value) => set({ kind: value as MemoryKind })}
                    />
                    <span className={settingType.hint}>
                        {t(`memoryNotes.kindHints.${draft.kind}`)}
                    </span>
                </label>
            </div>
            <label className={cn(settingType.body, "flex min-w-0 flex-col gap-1.5")}>
                <span className="font-medium">{t("settings.memory.fields.scope")}</span>
                <Select
                    value={draft.scope}
                    aria-label={t("settings.memory.fields.scope")}
                    options={scopeOptions}
                    onValueChange={(value) => set({ scope: value })}
                />
            </label>
            {field("description", (ids) => (
                <Input
                    id={ids.id}
                    aria-describedby={ids.describedBy}
                    value={draft.description}
                    aria-invalid={messageFor("description") ? true : undefined}
                    placeholder={t("settings.memory.placeholder")}
                    onChange={(event) => set({ description: event.target.value })}
                />
            ))}
            {field(
                "body",
                (ids) => (
                    <Textarea
                        id={ids.id}
                        aria-describedby={ids.describedBy}
                        value={draft.body}
                        rows={4}
                        aria-invalid={messageFor("body") ? true : undefined}
                        placeholder={t("settings.memory.bodyPlaceholder")}
                        onChange={(event) => set({ body: event.target.value })}
                    />
                ),
                t("settings.memory.bodyHint")
            )}
            {refused && !refused.field ? (
                <p role="alert" className={settingType.error}>
                    {t(`settings.memory.errors.${refused.error}`, { most: MEMORY_DESCRIPTION_MAX })}
                </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
                    {t("settings.memory.cancel")}
                </Button>
                <Button type="submit" size="sm" aria-disabled={!ready}>
                    {t("settings.memory.save")}
                </Button>
            </div>
        </form>
    );
}

/** One note in the list: its name, type, scope and description, its details
 *  behind a disclosure, and pin, edit and delete. */
function NoteRow({
    row,
    all,
    names,
    projectName,
    open,
    onToggle,
    onOpen,
    onPin,
    onEdit,
    onDelete
}: {
    row: MemoryRow;
    all: readonly MemoryRow[];
    names: ReadonlySet<string>;
    projectName: string | null;
    open: boolean;
    onToggle: () => void;
    onOpen: (name: string) => void;
    onPin: () => void;
    onEdit: () => void;
    onDelete: () => void;
}) {
    const t = useTranslations("polar");
    const pending = row.id.startsWith("pending-");
    const links = noteLinks(`${row.description}\n${row.body}`).filter((name) => name !== row.name);
    const backlinks = backlinksOf(all, row.name);
    const detailsId = `memory-details-${row.id}`;
    const pinLabel = row.pinned ? t("settings.memory.unpin") : t("settings.memory.pin");
    return (
        <li id={`memory-${row.name}`} className="flex min-w-0 flex-col gap-1 px-2 py-1.5">
            <div className="flex min-w-0 items-center gap-1">
                <button
                    type="button"
                    aria-expanded={open}
                    aria-controls={detailsId}
                    title={open ? t("settings.memory.hide") : t("settings.memory.show")}
                    onClick={onToggle}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-0.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                    <ChevronRight
                        aria-hidden
                        className={cn(
                            "size-3.5 shrink-0 text-foreground-subtle transition-transform duration-fast",
                            open && "rotate-90"
                        )}
                    />
                    <span
                        className="min-w-0 truncate font-mono text-xs text-foreground"
                        title={row.name}
                    >
                        {row.name}
                    </span>
                    <Badge title={t(`memoryNotes.kinds.${row.kind}`)}>
                        {t(`memoryNotes.kinds.${row.kind}`)}
                    </Badge>
                    {projectName !== null ? (
                        <Badge
                            variant="primary"
                            className="max-w-40"
                            title={t("settings.memory.scopes.project", { name: projectName })}
                        >
                            {t("settings.memory.scopes.project", { name: projectName })}
                        </Badge>
                    ) : null}
                    {row.pinned ? (
                        <Pin
                            aria-label={t("settings.memory.pinned")}
                            className="size-3.5 shrink-0 text-primary"
                        />
                    ) : null}
                </button>
                <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={pinLabel}
                    title={pinLabel}
                    aria-pressed={row.pinned}
                    disabled={pending}
                    onClick={onPin}
                >
                    {row.pinned ? <PinOff /> : <Pin />}
                </Button>
                <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t("settings.memory.edit")}
                    title={t("settings.memory.edit")}
                    disabled={pending}
                    onClick={onEdit}
                >
                    <Pencil />
                </Button>
                <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t("settings.memory.delete")}
                    title={t("settings.memory.delete")}
                    disabled={pending}
                    onClick={onDelete}
                >
                    <Trash2 />
                </Button>
            </div>
            <p className="min-w-0 break-words ps-6 text-sm text-foreground">
                <Linked text={row.description} names={names} onOpen={onOpen} />
            </p>
            {open ? (
                <div id={detailsId} className="flex min-w-0 flex-col gap-2 ps-6">
                    {row.body ? (
                        <p className="min-w-0 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                            <Linked text={row.body} names={names} onOpen={onOpen} />
                        </p>
                    ) : null}
                    {links.length > 0 ? (
                        <LinkList
                            label={t("settings.memory.links")}
                            names={links}
                            known={names}
                            onOpen={onOpen}
                        />
                    ) : null}
                    {backlinks.length > 0 ? (
                        <LinkList
                            label={t("settings.memory.backlinks")}
                            names={backlinks.map((note) => note.name)}
                            known={names}
                            onOpen={onOpen}
                        />
                    ) : null}
                    <p className={cn(settingType.small, "text-muted-foreground")}>
                        {t(`settings.memory.sources.${row.source}`)} ·{" "}
                        {t("settings.memory.recalled", { count: row.useCount })}
                    </p>
                </div>
            ) : null}
        </li>
    );
}

function LinkList({
    label,
    names,
    known,
    onOpen
}: {
    label: string;
    names: readonly string[];
    known: ReadonlySet<string>;
    onOpen: (name: string) => void;
}) {
    return (
        <div
            className={cn(settingType.small, "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1")}
        >
            <span className="font-medium text-muted-foreground">{label}</span>
            {names.map((name) =>
                known.has(name) ? (
                    <button
                        key={name}
                        type="button"
                        className="min-w-0 truncate font-mono text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => onOpen(name)}
                    >
                        {name}
                    </button>
                ) : (
                    <span
                        key={name}
                        className="min-w-0 truncate font-mono text-muted-foreground line-through"
                    >
                        {name}
                    </span>
                )
            )}
        </div>
    );
}

const EMPTY_DRAFT: Draft = { name: "", description: "", kind: "user", body: "", scope: PERSON };

/** The memory section with its switch, search, filters, list and tools. */
export function MemorySettings() {
    const t = useTranslations("polar");
    const toast = useToast();
    const [choose, chooser] = useChooseFiles();
    const [state, setState] = useState<Loaded | null>(null);
    const [query, setQuery] = useState("");
    const [kindFilter, setKindFilter] = useState<string>(ALL);
    const [scopeFilter, setScopeFilter] = useState<string>(ALL);
    const [editing, setEditing] = useState<string | null>(null);
    const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
    const [clearing, setClearing] = useState(false);
    const [importing, setImporting] = useState(false);
    const now = useRef(state);
    now.current = state;

    const commit = (next: Loaded) => {
        setState(next);
        writeCache(next);
    };

    const load = async () => {
        const data = (await fetch("/api/polar/memories")
            .then((response) => (response.ok ? response.json() : null))
            .catch(() => null)) as Loaded | null;
        if (!data || !Array.isArray(data.memories)) return;
        commit({ enabled: data.enabled, memories: data.memories, projects: data.projects ?? [] });
    };

    useEffect(() => {
        const cached = readCache();
        if (cached) setState(cached);
        // Read once on open; every change below keeps the list itself.
        void load();
    }, []);

    const showError = async (response: Response | null) => {
        const error = ((await response?.json().catch(() => null)) as { error?: unknown } | null)
            ?.error;
        toast.show({
            title: t(`settings.memory.errors.${refusalOf(error)}`, { most: MEMORY_DESCRIPTION_MAX })
        });
    };

    /** Applies a change now and puts it back when the server says no. */
    const optimistic = async (next: Loaded, request: () => Promise<Response | null>) => {
        const before = now.current;
        commit(next);
        const response = await request();
        if (response?.ok) return;
        if (before) commit(before);
        await showError(response);
    };

    /** Saves the editor's draft: a new note, or the one being changed. */
    const saveDraft = async (
        id: string | null,
        draft: Draft
    ): Promise<{ error: MemoryError; field: NoteField | null } | null> => {
        const body = {
            name: draft.name,
            description: draft.description,
            kind: draft.kind,
            body: draft.body,
            projectId: draft.scope === PERSON ? null : draft.scope
        };
        const response = id
            ? await send(`/api/polar/memories/${id}`, "PATCH", body)
            : await send("/api/polar/memories", "POST", body);
        const answer = (await response?.json().catch(() => null)) as {
            memory?: MemoryRow;
            error?: unknown;
            field?: unknown;
        } | null;
        if (!response?.ok || !answer?.memory) {
            return { error: refusalOf(answer?.error), field: fieldOf(answer?.field) };
        }
        const saved = answer.memory;
        const current = now.current;
        if (current) {
            commit({
                ...current,
                memories: id
                    ? current.memories.map((row) => (row.id === id ? saved : row))
                    : [saved, ...current.memories.filter((row) => row.id !== saved.id)]
            });
        }
        setEditing(null);
        return null;
    };

    const importFile = async (file: File) => {
        if (file.size > MEMORY_IMPORT_MAX_BYTES) {
            toast.show({ title: t("settings.memory.importErrors.large") });
            return;
        }
        setImporting(true);
        try {
            const response = await fetch("/api/polar/memories/import", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: await file.text()
            });
            const answer = (await response.json().catch(() => null)) as {
                created?: number;
                updated?: number;
                skipped?: number;
                refused?: number;
                error?: string;
            } | null;
            if (response.ok && answer) {
                toast.show({
                    title: t("settings.memory.imported", {
                        created: answer.created ?? 0,
                        updated: answer.updated ?? 0,
                        skipped: answer.skipped ?? 0,
                        refused: answer.refused ?? 0
                    })
                });
                await load();
                return;
            }
            const said = IMPORT_ERRORS.find((reason) => reason === answer?.error) ?? "failed";
            toast.show({ title: t(`settings.memory.importErrors.${said}`) });
        } catch {
            toast.show({ title: t("settings.memory.importErrors.failed") });
        } finally {
            setImporting(false);
        }
    };

    if (!state) {
        return (
            <Section title={t("settings.memory.title")} description={t("settings.memory.intro")}>
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
            </Section>
        );
    }

    const projectNames = new Map(state.projects.map((project) => [project.id, project.name]));
    const names = new Set(state.memories.map((row) => row.name));
    const searched = query.trim() ? searchNotes(state.memories, query, Date.now()) : state.memories;
    const shown = searched.filter(
        (row) =>
            (kindFilter === ALL || row.kind === kindFilter) &&
            (scopeFilter === ALL ||
                (scopeFilter === PERSON ? row.projectId === null : row.projectId === scopeFilter))
    );
    const filtering = query.trim() !== "" || kindFilter !== ALL || scopeFilter !== ALL;

    /** Shows a linked note: filters cleared, opened, and scrolled to. */
    const openNote = (name: string) => {
        const target = state.memories.find((row) => row.name === name);
        if (!target) return;
        setQuery("");
        setKindFilter(ALL);
        setScopeFilter(ALL);
        setOpened((before) => new Set([...before, target.id]));
        window.setTimeout(() => {
            document.getElementById(`memory-${name}`)?.scrollIntoView?.({ block: "nearest" });
        }, 0);
    };

    const draftOf = (row: MemoryRow): Draft => ({
        name: row.name,
        description: row.description,
        kind: row.kind,
        body: row.body,
        scope: row.projectId ?? PERSON
    });

    return (
        <Section
            title={t("settings.memory.title")}
            description={t("settings.memory.intro")}
            action={
                <Switch
                    checked={state.enabled}
                    aria-label={t("settings.memory.toggle")}
                    onChange={(enabled) =>
                        void optimistic({ ...state, enabled }, () =>
                            send("/api/polar/preferences", "PATCH", { memory: enabled })
                        )
                    }
                />
            }
        >
            {!state.enabled ? (
                <p className="text-xs text-muted-foreground">{t("settings.memory.off")}</p>
            ) : null}
            {state.memories.length > 0 ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <div className="relative min-w-0 flex-1 basis-56">
                        <Search
                            aria-hidden
                            className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-foreground-subtle"
                        />
                        <Input
                            type="search"
                            value={query}
                            aria-label={t("settings.memory.search")}
                            placeholder={t("settings.memory.search")}
                            className="ps-8"
                            onChange={(event) => setQuery(event.target.value)}
                        />
                    </div>
                    <Select
                        value={kindFilter}
                        aria-label={t("settings.memory.kindFilter")}
                        className="w-auto min-w-0 basis-32"
                        options={[
                            { value: ALL, label: t("settings.memory.allKinds") },
                            ...MEMORY_KINDS.map((kind) => ({
                                value: kind,
                                label: t(`memoryNotes.kinds.${kind}`)
                            }))
                        ]}
                        onValueChange={setKindFilter}
                    />
                    <Select
                        value={scopeFilter}
                        aria-label={t("settings.memory.scopeFilter")}
                        className="w-auto min-w-0 basis-40"
                        options={[
                            { value: ALL, label: t("settings.memory.allScopes") },
                            { value: PERSON, label: t("settings.memory.scopes.person") },
                            ...state.projects.map((project) => ({
                                value: project.id,
                                label: t("settings.memory.scopes.project", { name: project.name })
                            }))
                        ]}
                        onValueChange={setScopeFilter}
                    />
                </div>
            ) : null}
            {editing === "new" ? (
                <NoteEditor
                    initial={EMPTY_DRAFT}
                    projects={state.projects}
                    label={t("settings.memory.add")}
                    onCancel={() => setEditing(null)}
                    onSave={(draft) => saveDraft(null, draft)}
                />
            ) : null}
            {state.memories.length === 0 && editing !== "new" ? (
                <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">
                    {t("settings.memory.empty")}
                </p>
            ) : shown.length === 0 && state.memories.length > 0 ? (
                <p className="text-sm text-muted-foreground">{t("settings.memory.noMatch")}</p>
            ) : shown.length > 0 ? (
                <>
                    {filtering ? (
                        <p className={cn(settingType.small, "text-muted-foreground")}>
                            {t("settings.memory.count", {
                                shown: shown.length,
                                total: state.memories.length
                            })}
                        </p>
                    ) : null}
                    <ul className="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border">
                        {shown.map((row) =>
                            editing === row.id ? (
                                <li key={row.id} className="p-1.5">
                                    <NoteEditor
                                        initial={draftOf(row)}
                                        projects={state.projects}
                                        label={t("settings.memory.edit")}
                                        onCancel={() => setEditing(null)}
                                        onSave={(draft) => saveDraft(row.id, draft)}
                                    />
                                </li>
                            ) : (
                                <NoteRow
                                    key={row.id}
                                    row={row}
                                    all={state.memories}
                                    names={names}
                                    projectName={
                                        row.projectId
                                            ? (projectNames.get(row.projectId) ?? "")
                                            : null
                                    }
                                    open={opened.has(row.id)}
                                    onToggle={() =>
                                        setOpened((before) => {
                                            const next = new Set(before);
                                            if (!next.delete(row.id)) next.add(row.id);
                                            return next;
                                        })
                                    }
                                    onOpen={openNote}
                                    onEdit={() => setEditing(row.id)}
                                    onPin={() =>
                                        void optimistic(
                                            {
                                                ...state,
                                                memories: state.memories.map((entry) =>
                                                    entry.id === row.id
                                                        ? { ...entry, pinned: !row.pinned }
                                                        : entry
                                                )
                                            },
                                            () =>
                                                send(`/api/polar/memories/${row.id}`, "PATCH", {
                                                    pinned: !row.pinned
                                                })
                                        )
                                    }
                                    onDelete={() =>
                                        void optimistic(
                                            {
                                                ...state,
                                                memories: state.memories.filter(
                                                    (entry) => entry.id !== row.id
                                                )
                                            },
                                            () => send(`/api/polar/memories/${row.id}`, "DELETE")
                                        )
                                    }
                                />
                            )
                        )}
                    </ul>
                </>
            ) : null}
            <div className="flex flex-wrap gap-2">
                <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setEditing("new")}
                    disabled={editing === "new"}
                >
                    <Plus />
                    {t("settings.memory.add")}
                </Button>
                {state.memories.length > 0 ? (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => saveFile("/api/polar/memories/export", t("settings.memory.export"))}
                    >
                        <Download />
                        {t("settings.memory.export")}
                    </Button>
                ) : null}
                <Button
                    size="sm"
                    variant="outline"
                    disabled={importing}
                    onClick={async () => {
                        const [file] = await choose({ accept: ".json,application/json" });
                        if (file) void importFile(file);
                    }}
                >
                    <Upload />
                    {importing ? t("settings.memory.importing") : t("settings.memory.import")}
                </Button>
                {chooser}
                {state.memories.length > 0 ? (
                    <Button size="sm" variant="ghost" onClick={() => setClearing(true)}>
                        <Trash2 />
                        {t("settings.memory.clear")}
                    </Button>
                ) : null}
            </div>
            {clearing ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setClearing(false))}
                    name={t("settings.memory.title")}
                    requireTyping={false}
                    kind={t("settings.memory.kind")}
                    title={t("settings.memory.clearTitle")}
                    question={t("settings.memory.clearQuestion")}
                    confirmLabel={t("settings.memory.clear")}
                    onConfirm={() => {
                        setClearing(false);
                        void optimistic({ ...state, memories: [] }, () =>
                            send("/api/polar/memories", "DELETE")
                        );
                    }}
                />
            ) : null}
        </Section>
    );
}
