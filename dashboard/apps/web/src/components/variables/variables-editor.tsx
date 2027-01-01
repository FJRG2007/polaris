"use client";

/**
 * A scope's variables - one service's, or an environment's shared ones - edited
 * in place and saved as one batch.
 *
 * Edits are held here until Save, and only the difference is sent: a secret
 * nobody typed over is never sent back (see `variable-changes.ts`). Save and
 * Save and redeploy are separate, so several changes cost one redeploy, and a
 * change saved without one says so and offers it until it happens.
 *
 * A reference variable (`${{postgres.DATABASE_URL}}`) is marked linked, with
 * what it points at - or a warning when nothing in the environment answers to
 * it, which is the deploy that would otherwise be refused later.
 *
 * Laid out the way Railway's is. Every value is masked until its eye is
 * pressed, and can be shown and copied from its row by anybody who may read
 * the variables, a secret included (fetched on request, which the server
 * writes down). Editing, secrecy, sharing with every service, sealing, a
 * generator and removing are behind the row's menu - sharing, sealing and the
 * generator through a dialog of their own (`variable-action-dialogs.tsx`). A
 * sealed value is never shown or copied again: it can only be typed over. The list can be searched, and the raw editor
 * (`variables-raw-dialog.tsx`) shows the whole set as a .env or as JSON.
 *
 * Where the variables come from and go to is the `source`: Deploy's reads and
 * saves a scope on the server (`apps/deploy/variables-editor.tsx`); a form that
 * keeps its variables as part of something larger hands its own rows and takes
 * every change back through `onChange`, saving them with the rest. Whatever a
 * source cannot do - secrets, links, sealing, a generator, sharing, history,
 * redeploying - is simply not offered.
 */

import { RowSkeletons } from "@/components/row-skeletons";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { EnvVarView } from "@/lib/env-var-service";
import type { VariableLink } from "@/lib/deploy/variable-links";
import type { VariableCheck } from "@/lib/deploy/variable-check";
import { useDisplayFormat } from "@/components/display-format";
import type { RawEntry } from "@/lib/deploy/variable-raw";
import { VariablesRawDialog } from "./variables-raw-dialog";
import {
    GeneratorDialog,
    PromoteVariableDialog,
    SealVariableDialog,
    type VariableDialog
} from "./variable-action-dialogs";
import { draftEntries, stageReplacement } from "@/lib/deploy/variable-raw";
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import {
    cn,
    Badge,
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    FloatingSaveBar,
    Input,
    Switch,
    ShortcutHint,
    shortcutPressed
} from "@polaris/ui";
import {
    Check,
    Copy,
    Dices,
    Eye,
    EyeOff,
    Link2,
    Loader2,
    Lock,
    LockOpen,
    MoreVertical,
    Pencil,
    Plus,
    RotateCw,
    Search,
    Share2,
    ShieldCheck,
    TriangleAlert,
    Trash2,
    Undo2,
    X
} from "lucide-react";
import {
    changeCount,
    draftErrors,
    EMPTY_DRAFT,
    valueChanged,
    variableChanges,
    type VariableChanges,
    type VariableDraft
} from "@/lib/deploy/variable-changes";
import { writeClipboardText } from "@polaris/ui/clipboard";

type Outcome = { error?: string };
type CheckState = "pending" | { check?: VariableCheck; error?: string };
type Redeployed = Outcome & { redeployed?: boolean; skipped?: number; referrers?: number };

/**
 * Where an editor's variables come from and what it may do with them. Only
 * `list` is required; every other ability is offered only when it is here.
 */
export interface VariableSource {
    list(): Promise<EnvVarView[]>;
    /** One secret's value, read on request. Without it every value is listed. */
    reveal?(id: string): Promise<{ value?: string | null; error?: string }>;
    /** Every value at once, for the raw editor. Without it the listed ones are used. */
    revealAll?(): Promise<{ values?: Record<string, string>; error?: string }>;
    /** Whether a variable can be secret: the switch, the menu item and the raw editor's box. */
    readonly secrets: boolean;
    links?(): Promise<Record<string, VariableLink[]>>;
    /** Saves the difference here. Without it the editor has no save bar of its own:
     *  the change goes to `onChange` and is saved with the form around it. */
    save?(changes: VariableChanges, redeploy: boolean): Promise<Redeployed>;
    redeploy?(): Promise<Redeployed>;
    promote?(id: string): Promise<Outcome>;
    seal?(id: string): Promise<Outcome>;
    /** Asks whoever issued the stored credential whether it still works. */
    check?(id: string): Promise<{ check?: VariableCheck; error?: string }>;
    setGenerator?(id: string, generator: string | null, regenerate: boolean): Promise<Outcome>;
    /** A button that restores an earlier set, when the variables keep a history;
     *  `onRestored` reads them again. */
    history?(onRestored: () => void): ReactNode;
}

/** The set as it would be saved, for a form that saves it itself. */
export interface VariablesChange {
    readonly entries: RawEntry[];
    /** Whether anything differs from the rows it was handed. */
    readonly changed: boolean;
    /** A new variable is not finished (no name, a bad one, one listed twice). */
    readonly blocked: boolean;
}

const NO_ROWS: EnvVarView[] = [];

/** A masked value placeholder: fixed-width dots, so secrets never render as text. */
function SecretMask() {
    const t = useTranslations("deployConfig");
    return (
        <span
            role="img"
            className="inline-flex items-center gap-0.5 align-middle"
            aria-label={t("variables.hiddenValue")}
        >
            {Array.from({ length: 8 }).map((_, index) => (
                <span key={index} className="size-1 rounded-full bg-muted-foreground/50" />
            ))}
        </span>
    );
}

/** What asking the issuer answered, under the value it is about. */
function CheckNote({ state }: { state: CheckState }) {
    const t = useTranslations("deployConfig");
    const format = useDisplayFormat();
    if (state === "pending") {
        return (
            <p role="status" className="mt-1 text-xs text-muted-foreground">
                {t("variables.check.pending")}
            </p>
        );
    }
    const check = state.check;
    if (!check) {
        return (
            <p role="status" className="mt-1 text-xs text-danger-ink">
                {state.error ?? t("variables.check.failed")}
            </p>
        );
    }
    const issuer = check.issuer ?? "";
    const said =
        check.status === "works" && !check.issuer
            ? t("variables.check.worksHere")
            : t(`variables.check.${check.status}`, { issuer });
    const bad = check.status === "refused" || check.status === "expired";
    const good = check.status === "works" || check.status === "limited";
    return (
        <p
            role="status"
            className={cn(
                "mt-1 text-xs",
                bad ? "text-danger-ink" : good ? "text-success-ink" : "text-muted-foreground"
            )}
        >
            {said}
            {check.expires && good
                ? ` ${t("variables.check.until", { date: format.date(`${check.expires}T12:00:00.000Z`) })}`
                : ""}
        </p>
    );
}

function LinkBadge({ link }: { link: VariableLink }) {
    const t = useTranslations("deployConfig");
    if (!link.target) {
        return (
            <Badge variant="warning" title={link.written}>
                <TriangleAlert className="size-3" />{" "}
                {t("variables.link.missing", { name: link.name })}
            </Badge>
        );
    }
    if (!link.keyKnown) {
        return (
            <Badge variant="warning" title={link.written}>
                <TriangleAlert className="size-3" />{" "}
                {t("variables.link.noKey", { target: link.target.label, key: link.key })}
            </Badge>
        );
    }
    return (
        <Badge variant="primary" title={link.written}>
            <Link2 className="size-3" />{" "}
            {t("variables.link.linked", { target: link.target.label, key: link.key })}
        </Badge>
    );
}

/** The icon buttons of a row, at the size and color every one of them shares. */
const ICON_BUTTON =
    "rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50";

export function VariablesEditor({
    source,
    canWrite,
    canDeploy = false,
    redeployTarget = "",
    onConfigureShared,
    rawEditor = true,
    onChange,
    referencesHint = false
}: {
    source: VariableSource;
    canWrite: boolean;
    canDeploy?: boolean;
    /** What a redeploy reaches, in words: "this service", "the services in Production". */
    redeployTarget?: string;
    /** Opens the environment's shared variables. A service's editor offers it
     *  under its list, as Railway does; absent, nothing is offered. */
    onConfigureShared?: () => void;
    /** False hides the raw editor, which reads every value at once. */
    rawEditor?: boolean;
    /** Every change, for a source with no `save` of its own. */
    onChange?: (change: VariablesChange) => void;
    /** Whether the `${{service.KEY}}` reference syntax is explained under the toolbar. */
    referencesHint?: boolean;
}) {
    const t = useTranslations("deployConfig");
    const [rows, setRows] = useState<EnvVarView[] | null>(null);
    const [links, setLinks] = useState<Record<string, VariableLink[]>>({});
    const [draft, setDraft] = useState<VariableDraft>(EMPTY_DRAFT);
    // Values shown on request, by id. A secret only reaches the page when it is asked for.
    const [revealed, setRevealed] = useState<Record<string, string>>({});
    // Every value as the raw editor last read it: what its text is compared with.
    const [known, setKnown] = useState<Record<string, string>>({});
    const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
    // New rows whose name box was typed in and left: an empty name is said
    // only then, or once a save was tried - never on a row just added.
    const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
    const [tried, setTried] = useState(false);
    const typedKeys = useRef(new Set<string>());
    const [query, setQuery] = useState("");
    const [rawOpen, setRawOpen] = useState(false);
    const [copied, setCopied] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [checks, setChecks] = useState<Readonly<Record<string, CheckState>>>({});
    const [notice, setNotice] = useState<"pending" | "redeploying" | null>(null);
    const [skipped, setSkipped] = useState(0);
    const [referrers, setReferrers] = useState(0);
    const [dialog, setDialog] = useState<{ kind: VariableDialog; row: EnvVarView } | null>(
        null
    );
    const [pending, startTransition] = useTransition();
    const counter = useRef(0);
    // The row the pointer is over, for F2: an editor's rename key works on what
    // is under the hand as much as on what was clicked.
    const hovered = useRef<EnvVarView | null>(null);
    const listRef = useRef<HTMLUListElement>(null);
    const editHovered = useRef<(row: EnvVarView) => Promise<void>>(async () => {});
    const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const nextId = () => `new-${++counter.current}`;

    function load(): void {
        // What was checked may not be what is read back.
        setChecks({});
        void source
            .list()
            .then(setRows)
            .catch(() => setRows([]));
        if (source.links)
            void source
                .links()
                .then(setLinks)
                .catch(() => setLinks({}));
    }

    useEffect(() => {
        setRows(null);
        setDraft(EMPTY_DRAFT);
        setRevealed({});
        setKnown({});
        setEditing(new Set());
        setQuery("");
        setNotice(null);
        setError(null);
        setLeft(new Set());
        setTried(false);
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [source]);

    useEffect(
        () => () => {
            if (copyTimer.current) clearTimeout(copyTimer.current);
        },
        []
    );

    useEffect(() => {
        if (!canWrite) return;
        function onKey(event: KeyboardEvent): void {
            if (
                event.defaultPrevented ||
                !hovered.current ||
                !shortcutPressed(event, "general.rename")
            )
                return;
            const target = event.target;
            if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
            if (
                target !== document.body &&
                !(target instanceof Node && listRef.current?.contains(target))
            )
                return;
            event.preventDefault();
            void editHovered.current(hovered.current);
        }
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [canWrite]);

    const list = rows ?? NO_ROWS;
    const compared = useMemo(() => ({ ...known, ...revealed }), [known, revealed]);
    const changes = useMemo(() => variableChanges(list, draft, compared), [list, draft, compared]);
    const count = changeCount(changes);
    const errors = useMemo(() => draftErrors(list, draft), [list, draft]);
    const unfinished = Object.keys(errors).length > 0;
    const blocked = pending || unfinished;
    /** A new row's problem, once it is one: an empty name waits until it was left or a save was tried. */
    const shownError = (item: { tempId: string; key: string }): string | undefined => {
        const problem = errors[item.tempId];
        if (!problem || (!item.key.trim() && !tried && !left.has(item.tempId))) return undefined;
        return t(`variables.problem.${problem}`, { name: item.key.trim() });
    };

    // A form that saves the variables with the rest hears of every change.
    const report = useRef(onChange);
    report.current = onChange;
    const first = useRef(true);
    useEffect(() => {
        if (source.save || rows === null) return;
        if (first.current) {
            first.current = false;
            return;
        }
        report.current?.({
            entries: draftEntries(list, draft, compared),
            changed: count > 0 || draft.added.some((item) => item.key.trim() !== ""),
            blocked: unfinished
        });
    }, [draft, rows]);
    const wanted = query.trim().toLowerCase();
    const visible = wanted ? list.filter((row) => row.key.toLowerCase().includes(wanted)) : list;

    function edit(id: string, patch: { value?: string; isSecret?: boolean }): void {
        setDraft((current) => ({
            ...current,
            edits: { ...current.edits, [id]: { ...current.edits[id], ...patch } }
        }));
    }

    function toggleRemoved(id: string): void {
        setDraft((current) => ({
            ...current,
            removed: current.removed.includes(id)
                ? current.removed.filter((one) => one !== id)
                : [...current.removed, id]
        }));
    }

    function patchAdded(
        tempId: string,
        patch: Partial<{ key: string; value: string; isSecret: boolean }>
    ): void {
        setDraft((current) => ({
            ...current,
            added: current.added.map((item) =>
                item.tempId === tempId ? { ...item, ...patch } : item
            )
        }));
    }

    function addRow(): void {
        setDraft((current) => ({
            ...current,
            added: [
                ...current.added,
                { tempId: nextId(), key: "", value: "", isSecret: source.secrets }
            ]
        }));
    }

    /** A row's value: what is on screen, what the raw editor read, the listed
     *  one, or - for a secret nobody asked for yet - from the server. */
    async function valueOf(row: EnvVarView): Promise<string | null> {
        if (row.sealed) return null;
        const held = revealed[row.id] ?? known[row.id];
        if (held !== undefined) return held;
        if (!row.isSecret || !source.reveal) return row.value ?? "";
        setBusy(row.id);
        try {
            const result = await source.reveal(row.id);
            if (typeof result.value === "string") return result.value;
            if (result.error) setError(result.error);
            return null;
        } finally {
            setBusy(null);
        }
    }

    async function toggleReveal(row: EnvVarView): Promise<void> {
        if (row.id in revealed) {
            setRevealed((current) => {
                const next = { ...current };
                delete next[row.id];
                return next;
            });
            return;
        }
        const value = await valueOf(row);
        if (value !== null) setRevealed((current) => ({ ...current, [row.id]: value }));
    }

    async function copyValue(row: EnvVarView): Promise<void> {
        // Fetched inside the copy, not before it: Safari refuses a write that
        // starts after an await.
        const value = valueOf(row).then((text) => text ?? Promise.reject(new Error("No value to copy.")));
        try {
            await writeClipboardText(value);
        } catch {
            return;
        }
        setCopied(row.id);
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopied(null), 1500);
    }

    /** Edit a row in place: a secret is read first, so it is edited as it is. */
    async function startEditing(row: EnvVarView): Promise<void> {
        if (!canWrite || draft.removed.includes(row.id)) return;
        // A sealed value is typed over, never read: the box opens empty, and
        // left empty it saves as untouched.
        if (row.sealed) {
            setEditing((current) => new Set(current).add(row.id));
            return;
        }
        const value = await valueOf(row);
        if (value === null) return;
        setRevealed((current) => ({ ...current, [row.id]: value }));
        setEditing((current) => new Set(current).add(row.id));
    }
    editHovered.current = startEditing;

    /** Leave a row's box: Enter keeps what was typed, Escape puts it back. */
    function stopEditing(id: string, keep: boolean): void {
        if (!keep)
            setDraft((current) => {
                const held = current.edits[id];
                if (!held || held.value === undefined) return current;
                const edits = { ...current.edits };
                const { value: _dropped, ...rest } = held;
                if (Object.keys(rest).length > 0) edits[id] = rest;
                else delete edits[id];
                return { ...current, edits };
            });
        setEditing((current) => {
            const next = new Set(current);
            next.delete(id);
            return next;
        });
    }

    /** Forget what the page holds about one row, after the server changed it. */
    function forgetRow(id: string): void {
        setDraft((current) => {
            const edits = { ...current.edits };
            delete edits[id];
            return { ...current, edits, removed: current.removed.filter((one) => one !== id) };
        });
        setEditing((current) => {
            const next = new Set(current);
            next.delete(id);
            return next;
        });
        for (const forget of [setRevealed, setKnown])
            forget((current) => {
                const next = { ...current };
                delete next[id];
                return next;
            });
    }

    async function promote(row: EnvVarView): Promise<{ error?: string }> {
        const result = (await source.promote?.(row.id)) ?? {};
        if (result.error) return result;
        forgetRow(row.id);
        setNotice("pending");
        load();
        return {};
    }

    async function seal(row: EnvVarView): Promise<{ error?: string }> {
        const result = (await source.seal?.(row.id)) ?? {};
        if (result.error) return result;
        forgetRow(row.id);
        load();
        return {};
    }

    async function check(row: EnvVarView): Promise<void> {
        setChecks((held) => ({ ...held, [row.id]: "pending" }));
        const result = await source
            .check?.(row.id)
            .catch(() => ({ error: t("variables.check.failed") }));
        setChecks((held) => ({
            ...held,
            [row.id]: result ?? { error: t("variables.check.failed") }
        }));
    }

    async function saveGenerator(
        row: EnvVarView,
        generator: string | null,
        regenerate: boolean
    ): Promise<{ error?: string }> {
        const result = (await source.setGenerator?.(row.id, generator, regenerate)) ?? {};
        if (result.error) return result;
        if (regenerate) {
            forgetRow(row.id);
            setNotice("pending");
        }
        load();
        return {};
    }

    function stageRaw(
        entries: Parameters<typeof stageReplacement>[2],
        values: Readonly<Record<string, string>>,
        newAreSecrets: boolean
    ): void {
        setError(null);
        setKnown((current) => ({ ...current, ...values }));
        setDraft((current) => stageReplacement(list, current, entries, newAreSecrets, nextId));
        setRawOpen(false);
    }

    function save(redeploy: boolean): void {
        const write = source.save;
        if (!write) return;
        if (blocked) {
            setTried(true);
            return;
        }
        setError(null);
        startTransition(async () => {
            const result = await write(changes, redeploy).catch(() => ({
                error: t("variables.saveFailed"),
                redeployed: false,
                skipped: 0,
                referrers: 0
            }));
            if (result.error) {
                setError(result.error);
                return;
            }
            setDraft(EMPTY_DRAFT);
            setRevealed({});
            setKnown({});
            setEditing(new Set());
            setLeft(new Set());
            setTried(false);
            setNotice(result.redeployed ? "redeploying" : "pending");
            setSkipped(result.skipped ?? 0);
            setReferrers(result.referrers ?? 0);
            load();
        });
    }

    function redeployNow(): void {
        const again = source.redeploy;
        if (!again) return;
        setError(null);
        startTransition(async () => {
            const result = await again().catch(() => ({
                error: t("variables.redeployFailed"),
                skipped: 0,
                referrers: 0
            }));
            if (result.error) setError(result.error);
            else {
                setNotice("redeploying");
                setSkipped(result.skipped ?? 0);
                setReferrers(result.referrers ?? 0);
            }
        });
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">
                    {t("variables.count", { count: rows ? rows.length : 0 })}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                    {source.history?.(load)}
                    {rawEditor && (
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={rows === null}
                            onClick={() => setRawOpen(true)}
                        >
                            {t("variables.rawEditor")}
                        </Button>
                    )}
                    {canWrite && (
                        <Button size="sm" onClick={addRow}>
                            <Plus className="size-4" /> {t("variables.newVariable")}
                        </Button>
                    )}
                </div>
            </div>
            {list.length > 0 && (
                <div className="relative">
                    <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("variables.search")}
                        aria-label={t("variables.search")}
                        className="h-8 ps-8 text-xs"
                    />
                </div>
            )}
            {referencesHint && (
            <p className="text-xs text-muted-foreground">
                {t.rich("variables.referencesHint", {
                    service: "${{postgres.DATABASE_URL}}",
                    shared: "${{shared.KEY}}",
                    code: (chunks) => (
                        <code key={String(chunks)} className="font-mono">
                            {chunks}
                        </code>
                    )
                })}
            </p>
            )}

            {notice === "pending" && (
                <div
                    role="status"
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning-edge bg-warning-soft px-3 py-2"
                >
                    <p className="min-w-0 flex-1 basis-56 text-xs text-muted-foreground">
                        {t("variables.savedPending", { target: redeployTarget })}
                    </p>
                    {canDeploy && (
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={pending}
                            onClick={redeployNow}
                        >
                            <RotateCw className="size-4" /> {t("variables.redeployNow")}
                        </Button>
                    )}
                </div>
            )}
            {notice === "redeploying" && (
                <p role="status" className="text-xs text-success-ink">
                    {t("variables.savedRedeploying", { target: redeployTarget })}
                    {skipped > 0 && (
                        <span className="block text-muted-foreground">
                            {t("variables.redeploySkipped", { count: skipped })}
                        </span>
                    )}
                    {referrers > 0 && (
                        <span className="block text-muted-foreground">
                            {t("variables.redeployReferrers", { count: referrers })}
                        </span>
                    )}
                </p>
            )}

            {rows === null ? (
                <RowSkeletons count={3} />
            ) : rows.length === 0 && draft.added.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">
                    {canWrite ? t("variables.emptyWritable") : t("variables.empty")}
                </p>
            ) : (
                <ul ref={listRef} className="flex flex-col">
                    {draft.added.map((item) => (
                        <li
                            key={item.tempId}
                            className="flex flex-col gap-2 border-b border-border py-2.5 sm:flex-row sm:items-start sm:gap-3"
                        >
                            <div className="flex min-w-0 flex-col gap-1 sm:w-56 sm:shrink-0">
                                <Input
                                    value={item.key}
                                    onChange={(event) => {
                                        typedKeys.current.add(item.tempId);
                                        patchAdded(item.tempId, { key: event.target.value });
                                    }}
                                    onBlur={(event) => {
                                        patchAdded(item.tempId, { key: event.target.value.trim() });
                                        if (typedKeys.current.has(item.tempId))
                                            setLeft((current) => new Set(current).add(item.tempId));
                                    }}
                                    // i18n-ignore: a variable name placeholder
                                    placeholder="KEY"
                                    aria-label={t("variables.name")}
                                    aria-required
                                    aria-invalid={shownError(item) ? true : undefined}
                                    className="h-8 font-mono text-xs"
                                    autoFocus
                                />
                                {shownError(item) && (
                                    <span className="text-[0.6875rem] text-danger-ink">
                                        {shownError(item)}
                                    </span>
                                )}
                            </div>
                            <Input
                                value={item.value}
                                onChange={(event) =>
                                    patchAdded(item.tempId, { value: event.target.value })
                                }
                                placeholder={t("variables.valuePlaceholder")}
                                aria-label={t("variables.valueOf", {
                                    name: item.key || t("variables.theNewVariable")
                                })}
                                className="h-8 min-w-0 flex-1 font-mono text-xs"
                            />
                            <div className="flex shrink-0 items-center gap-2 sm:h-8">
                                <Badge variant="primary">{t("variables.new")}</Badge>
                                {source.secrets && (
                                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                    <Switch
                                        checked={item.isSecret}
                                        onChange={(isSecret) =>
                                            patchAdded(item.tempId, { isSecret })
                                        }
                                        aria-label={t("variables.secret")}
                                    />
                                    {t("variables.secret")}
                                </label>
                                )}
                                <button
                                    type="button"
                                    onClick={() =>
                                        setDraft((current) => ({
                                            ...current,
                                            added: current.added.filter(
                                                (one) => one.tempId !== item.tempId
                                            )
                                        }))
                                    }
                                    aria-label={t("variables.dropNew")}
                                    className={ICON_BUTTON}
                                >
                                    <X className="size-4" />
                                </button>
                            </div>
                        </li>
                    ))}
                    {visible.length === 0 && (
                        <li className="py-4 text-center text-sm text-muted-foreground">
                            {t("variables.noMatch")}
                        </li>
                    )}
                    {visible.map((row) => {
                        const change = draft.edits[row.id];
                        const removed = draft.removed.includes(row.id);
                        const isSecret = change?.isSecret ?? row.isSecret;
                        const shown = revealed[row.id];
                        const changed =
                            !removed &&
                            (valueChanged(row, change?.value, compared) ||
                                isSecret !== row.isSecret);
                        const inPlace =
                            canWrite &&
                            !removed &&
                            (editing.has(row.id) || change?.value !== undefined);
                        const rowLinks = links[row.id];
                        return (
                            <li
                                key={row.id}
                                tabIndex={canWrite && !removed ? -1 : undefined}
                                onMouseEnter={() => {
                                    hovered.current = row;
                                }}
                                onMouseLeave={() => {
                                    if (hovered.current?.id === row.id) hovered.current = null;
                                }}
                                onKeyDown={(event) => {
                                    if (
                                        !canWrite ||
                                        removed ||
                                        !shortcutPressed(event, "general.rename")
                                    )
                                        return;
                                    event.preventDefault();
                                    void startEditing(row);
                                }}
                                className="group flex flex-col gap-2 border-b border-border py-2.5 outline-none focus-visible:bg-card-hover sm:flex-row sm:items-center sm:gap-3"
                            >
                                <div className="flex min-w-0 flex-col gap-1 sm:w-56 sm:shrink-0">
                                    <span className="flex min-w-0 items-center gap-1.5">
                                        {(changed || removed) && (
                                            <span
                                                role="img"
                                                aria-label={
                                                    removed
                                                        ? t("variables.removedOnSave")
                                                        : t("variables.changedUnsaved")
                                                }
                                                className={cn(
                                                    "size-1.5 shrink-0 rounded-full",
                                                    removed ? "bg-danger-solid" : "bg-primary"
                                                )}
                                            />
                                        )}
                                        <span
                                            className={cn(
                                                "truncate font-mono text-xs font-medium",
                                                removed && "text-muted-foreground line-through"
                                            )}
                                            title={row.key}
                                        >
                                            {row.key}
                                        </span>
                                        {row.sealed ? (
                                            <EyeOff
                                                className="size-3 shrink-0 text-foreground-subtle"
                                                aria-label={t("variables.isSealed", {
                                                    name: row.key
                                                })}
                                            />
                                        ) : (
                                            isSecret && (
                                                <Lock
                                                    className="size-3 shrink-0 text-foreground-subtle"
                                                    aria-label={t("variables.isSecret", {
                                                        name: row.key
                                                    })}
                                                />
                                            )
                                        )}
                                        {row.generator && (
                                            <Dices
                                                className="size-3 shrink-0 text-foreground-subtle"
                                                aria-label={t("variables.hasGenerator", {
                                                    name: row.key,
                                                    generator: row.generator
                                                })}
                                            />
                                        )}
                                    </span>
                                    {row.needsValue && (
                                        <span className="flex">
                                            <Badge variant="warning">
                                                <TriangleAlert className="size-3" />{" "}
                                                {t("variables.needsValue")}
                                            </Badge>
                                        </span>
                                    )}
                                    {rowLinks && rowLinks.length > 0 && (
                                        <span className="flex flex-wrap gap-1">
                                            {rowLinks.map((link) => (
                                                <LinkBadge key={link.written} link={link} />
                                            ))}
                                        </span>
                                    )}
                                </div>
                                <div className="min-w-0 flex-1">
                                    {inPlace ? (
                                        <Input
                                            value={change?.value ?? shown ?? row.value ?? ""}
                                            onChange={(event) =>
                                                edit(row.id, { value: event.target.value })
                                            }
                                            onKeyDown={(event) => {
                                                if (event.key === "Enter") {
                                                    event.preventDefault();
                                                    stopEditing(row.id, true);
                                                } else if (event.key === "Escape") {
                                                    event.preventDefault();
                                                    stopEditing(row.id, false);
                                                }
                                            }}
                                            onDoubleClick={() => void startEditing(row)}
                                            placeholder={t("variables.valuePlaceholder")}
                                            aria-label={t("variables.valueOf", { name: row.key })}
                                            className="h-8 font-mono text-xs"
                                            autoFocus={editing.has(row.id)}
                                        />
                                    ) : (
                                        <span
                                            className={cn(
                                                "block truncate font-mono text-xs text-muted-foreground",
                                                canWrite && !removed && "cursor-text"
                                            )}
                                            onDoubleClick={() => void startEditing(row)}
                                            title={
                                                canWrite && !removed
                                                    ? [shown, t("variables.editHint")]
                                                          .filter(Boolean)
                                                          .join("\n\n")
                                                    : shown
                                            }
                                        >
                                            {shown !== undefined ? (
                                                shown || (
                                                    <span className="text-foreground-subtle">
                                                        {t("variables.emptyValue")}
                                                    </span>
                                                )
                                            ) : (
                                                <SecretMask />
                                            )}
                                        </span>
                                    )}
                                    {checks[row.id] && change?.value === undefined && (
                                        <CheckNote state={checks[row.id]!} />
                                    )}
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                    {!removed && !row.sealed && (
                                        <div className="flex items-center gap-1 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0">
                                            <button
                                                type="button"
                                                onClick={() => void toggleReveal(row)}
                                                disabled={busy === row.id}
                                                aria-label={
                                                    shown !== undefined
                                                        ? t("variables.hideValueOf", {
                                                              name: row.key
                                                          })
                                                        : t("variables.showValueOf", {
                                                              name: row.key
                                                          })
                                                }
                                                title={
                                                    shown !== undefined
                                                        ? t("variables.hide")
                                                        : t("variables.reveal")
                                                }
                                                className={ICON_BUTTON}
                                            >
                                                {shown !== undefined ? (
                                                    <EyeOff className="size-3.5" />
                                                ) : (
                                                    <Eye className="size-3.5" />
                                                )}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => void copyValue(row)}
                                                disabled={busy === row.id}
                                                aria-label={t("variables.copyValueOf", {
                                                    name: row.key
                                                })}
                                                title={t("variables.copy")}
                                                className={ICON_BUTTON}
                                            >
                                                {copied === row.id ? (
                                                    <Check className="size-3.5 text-success-ink" />
                                                ) : (
                                                    <Copy className="size-3.5" />
                                                )}
                                            </button>
                                        </div>
                                    )}
                                    {canWrite && removed && (
                                        <button
                                            type="button"
                                            onClick={() => toggleRemoved(row.id)}
                                            aria-label={t("variables.keepNamed", { name: row.key })}
                                            title={t("variables.keep")}
                                            className={ICON_BUTTON}
                                        >
                                            <Undo2 className="size-4" />
                                        </button>
                                    )}
                                    {canWrite && !removed && (
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <button
                                                    type="button"
                                                    aria-label={t("variables.actionsFor", {
                                                        name: row.key
                                                    })}
                                                    title={t("variables.actions")}
                                                    className={ICON_BUTTON}
                                                >
                                                    <MoreVertical className="size-4" />
                                                </button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent align="end">
                                                <DropdownMenuItem
                                                    onSelect={() => void startEditing(row)}
                                                >
                                                    <Pencil /> {t("variables.edit")}
                                                    <ShortcutHint id="general.rename" />
                                                </DropdownMenuItem>
                                                {source.secrets && !row.sealed && (
                                                    <DropdownMenuItem
                                                        onSelect={() =>
                                                            edit(row.id, { isSecret: !isSecret })
                                                        }
                                                    >
                                                        {isSecret ? <LockOpen /> : <Lock />}
                                                        {isSecret
                                                            ? t("variables.makePlain")
                                                            : t("variables.makeSecret")}
                                                    </DropdownMenuItem>
                                                )}
                                                {source.check && change?.value === undefined && (
                                                    <DropdownMenuItem
                                                        disabled={checks[row.id] === "pending"}
                                                        onSelect={() => void check(row)}
                                                    >
                                                        <ShieldCheck /> {t("variables.check.action")}
                                                    </DropdownMenuItem>
                                                )}
                                                {source.promote && (
                                                    <DropdownMenuItem
                                                        disabled={pending}
                                                        onSelect={() =>
                                                            setDialog({ kind: "promote", row })
                                                        }
                                                    >
                                                        <Share2 /> {t("variables.promote")}
                                                    </DropdownMenuItem>
                                                )}
                                                {source.setGenerator && (
                                                <DropdownMenuItem
                                                    disabled={pending}
                                                    onSelect={() =>
                                                        setDialog({ kind: "generator", row })
                                                    }
                                                >
                                                    <Dices /> {t("variables.generatorAction")}
                                                </DropdownMenuItem>
                                                )}
                                                {source.seal && !row.sealed && (
                                                    <DropdownMenuItem
                                                        disabled={pending}
                                                        onSelect={() =>
                                                            setDialog({ kind: "seal", row })
                                                        }
                                                    >
                                                        <EyeOff /> {t("variables.sealAction")}
                                                    </DropdownMenuItem>
                                                )}
                                                <DropdownMenuSeparator />
                                                <DropdownMenuItem
                                                    variant="danger"
                                                    onSelect={() => toggleRemoved(row.id)}
                                                >
                                                    <Trash2 /> {t("variables.remove")}
                                                </DropdownMenuItem>
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            {onConfigureShared && rows !== null && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border px-3 py-2.5">
                    <div className="min-w-0 flex-1 basis-56">
                        <p className="text-sm font-medium">{t("variables.sync.title")}</p>
                        <p className="text-xs text-muted-foreground">{t("variables.sync.body")}</p>
                    </div>
                    <Button size="sm" variant="outline" onClick={onConfigureShared}>
                        {t("variables.sync.configure")}
                    </Button>
                </div>
            )}

            {error && <p className="text-sm text-danger-ink">{error}</p>}

            {canWrite && source.save && (count > 0 || draft.added.length > 0) && (
                <FloatingSaveBar status={t("variables.unsaved", { count })}>
                    <Button
                        variant="ghost"
                        size="sm"
                        disabled={pending}
                        onClick={() => {
                            setDraft(EMPTY_DRAFT);
                            setEditing(new Set());
                            setLeft(new Set());
                            setTried(false);
                        }}
                    >
                        {t("variables.discard")}
                    </Button>
                    <Button
                        variant={canDeploy ? "outline" : "primary"}
                        size="sm"
                        disabled={pending || count === 0}
                        aria-disabled={blocked || undefined}
                        onClick={() => save(false)}
                    >
                        {pending ? (
                            <Loader2 className="size-4 animate-spin" />
                        ) : (
                            t("variables.save")
                        )}
                    </Button>
                    {canDeploy && (
                        <Button
                            size="sm"
                            disabled={pending || count === 0}
                            aria-disabled={blocked || undefined}
                            onClick={() => save(true)}
                            title={t("variables.saveRedeployTitle", { target: redeployTarget })}
                        >
                            {t("variables.saveRedeploy")}
                        </Button>
                    )}
                </FloatingSaveBar>
            )}

            {dialog?.kind === "seal" && (
                <SealVariableDialog
                    name={dialog.row.key}
                    onSeal={() => seal(dialog.row)}
                    onClose={() => setDialog(null)}
                />
            )}
            {dialog?.kind === "promote" && (
                <PromoteVariableDialog
                    name={dialog.row.key}
                    onPromote={() => promote(dialog.row)}
                    onClose={() => setDialog(null)}
                />
            )}
            {dialog?.kind === "generator" && (
                <GeneratorDialog
                    name={dialog.row.key}
                    current={dialog.row.generator}
                    onSave={(generator, regenerate) =>
                        saveGenerator(dialog.row, generator, regenerate)
                    }
                    onClose={() => setDialog(null)}
                />
            )}

            {rawOpen && (
                <VariablesRawDialog
                    loadValues={source.revealAll ?? (async () => ({ values: {} }))}
                    secrets={source.secrets}
                    rows={list}
                    draft={draft}
                    canWrite={canWrite}
                    onClose={() => setRawOpen(false)}
                    onUpdate={stageRaw}
                />
            )}
        </div>
    );
}
