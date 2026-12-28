"use client";

/**
 * A space: what is in it, and the vocabulary its lists share.
 *
 * Statuses, fields, tags and people are space-level rather than list-level, so
 * this is the one screen where changing something changes every board in the
 * space. The copy says so wherever that is not obvious - deleting a status has
 * to move the work holding it somewhere, and the picker for that is not
 * optional.
 */

import Link from "next/link";
import * as actions from "./actions";
import { useRouter } from "next/navigation";
import * as core from "@polaris/core";
import { runAction } from "@/lib/run-action";
import { optionLabel } from "./option-label";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ProgressBar, StatusDot } from "./pickers";
import type { PersonRef } from "@/lib/tasks/facts";
import type { FormView } from "@/lib/tasks/form-service";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AutomationsPanel, FormsPanel } from "./automations-panel";
import type { AutomationView } from "@/lib/tasks/automation-service";
import { TransferButton } from "@/components/transfer/transfer-button";
import { GripVertical, Hash, Pencil, Plus, Search, Trash2, UserPlus } from "lucide-react";
import { AccessDialog } from "./access-dialog";
import { findListed } from "@/lib/list-entry";
import {
    AlreadyListed,
    LISTED_ROW_FOCUS,
    listedRowId,
    useRevealListed
} from "@/components/already-listed";
import {
    Button,
    Card,
    CardBody,
    ColorPicker,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    isDirty,
    Select,
    cn,
    useOptimisticRemove
} from "@polaris/ui";
import type { CustomFieldView, ListSummary, StatusView, TagView } from "@/lib/tasks/space-service";
import { statusNameKey } from "@/lib/tasks/status-name";

const TABS = ["Overview", "Statuses", "Fields", "Tags", "People", "Automations", "Forms"] as const;
type Tab = (typeof TABS)[number];

export interface SpaceScreenProps {
    /** The server's answer to whether this person may hand the space to another owner. */
    readonly canTransfer?: boolean;
    readonly spaceId: string;
    readonly name: string;
    readonly prefix: string;
    readonly description: string;
    readonly visibility: core.SpaceVisibility;
    /** The organization this space belongs to, or null when it is somebody's
     *  own. It changes what "internal" means, so the header reads it. */
    readonly orgName: string | null;
    readonly lists: readonly ListSummary[];
    readonly statuses: readonly StatusView[];
    readonly fields: readonly CustomFieldView[];
    readonly tags: readonly TagView[];
    readonly automations: readonly AutomationView[];
    readonly forms: readonly FormView[];
    readonly people: readonly PersonRef[];
    readonly canManage: boolean;
    readonly baseUrl: string;
    /** Which tab to open on, from the URL. Anything unrecognized opens the
     *  overview rather than a blank screen. */
    readonly initialTab?: string;
}

/**
 * Who can see this space, in one line.
 *
 * Four answers rather than two, because an organization changes what both
 * settings mean: `internal` is that roster and not the instance, and even a
 * private space is reachable by whoever runs the organization.
 */
function visibilityLine(
    t: NamespaceTranslator<"tasks">,
    props: Pick<SpaceScreenProps, "visibility" | "orgName">
): string {
    if (!props.orgName) {
        return props.visibility === "internal"
            ? t("space.visibility.instance")
            : t("space.visibility.private");
    }
    return props.visibility === "internal"
        ? t("space.visibility.org", { org: props.orgName })
        : t("space.visibility.orgMembers", { org: props.orgName });
}

export function SpaceScreen(props: SpaceScreenProps) {
    const t = useTranslations("tasks");
    const [tab, setTab] = useState<Tab>(
        TABS.includes(props.initialTab as Tab) ? (props.initialTab as Tab) : "Overview"
    );
    const [error, setError] = useState("");

    const listRefs = props.lists.map((list) => ({ id: list.id, name: list.name }));
    const ruleContext = {
        spaceId: props.spaceId,
        statuses: props.statuses,
        tags: props.tags,
        fields: props.fields,
        people: props.people,
        lists: listRefs
    };

    return (
        <div className="flex min-w-0 flex-1 flex-col gap-5">
            <header className="flex flex-wrap items-baseline gap-3">
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{props.name}</h1>
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.6875rem] text-muted-foreground">
                    {props.prefix}
                </span>
                <span className="text-muted-foreground text-xs">{visibilityLine(t, props)}</span>
                {props.canTransfer ? (
                    <span className="ms-auto">
                        <TransferButton
                            kind="space"
                            id={props.spaceId}
                            name={props.name}
                            size="sm"
                        />
                    </span>
                ) : null}
            </header>
            {props.description && (
                <p className="max-w-2xl text-sm text-muted-foreground">{props.description}</p>
            )}

            <nav className="flex gap-1 overflow-x-auto overscroll-x-contain shadow-[inset_0_-1px_0_hsl(var(--border))] [scrollbar-width:none]">
                {TABS.map((entry) => (
                    <button
                        key={entry}
                        type="button"
                        onClick={() => setTab(entry)}
                        aria-current={tab === entry}
                        className={cn(
                            "shrink-0 whitespace-nowrap border-b-2 px-3 py-1.5 text-sm transition-colors [@media(pointer:coarse)]:py-2.5",
                            tab === entry
                                ? "border-primary font-medium text-foreground"
                                : "border-transparent text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {t(`space.tabs.${entry}`)}
                    </button>
                ))}
            </nav>

            {error && (
                <p
                    role="alert"
                    className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                >
                    {error}
                </p>
            )}

            {tab === "Overview" && <OverviewTab lists={props.lists} />}
            {tab === "Statuses" && (
                <StatusesTab
                    spaceId={props.spaceId}
                    statuses={props.statuses}
                    canManage={props.canManage}
                    onError={setError}
                />
            )}
            {tab === "Fields" && (
                <FieldsTab
                    spaceId={props.spaceId}
                    fields={props.fields}
                    canManage={props.canManage}
                    onError={setError}
                />
            )}
            {tab === "Tags" && (
                <TagsTab
                    spaceId={props.spaceId}
                    tags={props.tags}
                    canManage={props.canManage}
                    onError={setError}
                />
            )}
            {tab === "People" && <PeopleTab spaceId={props.spaceId} canManage={props.canManage} />}
            {tab === "Automations" && (
                <AutomationsPanel automations={props.automations} context={ruleContext} />
            )}
            {tab === "Forms" && (
                <FormsPanel
                    forms={props.forms}
                    spaceId={props.spaceId}
                    lists={listRefs}
                    baseUrl={props.baseUrl}
                />
            )}
        </div>
    );
}

function OverviewTab({ lists }: { lists: readonly ListSummary[] }) {
    const t = useTranslations("tasks");
    if (lists.length === 0) {
        return (
            <EmptyState
                title={t("space.overview.emptyTitle")}
                description={t("space.overview.emptyDescription")}
            />
        );
    }
    return (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {lists.map((list) => {
                const done = list.totalCount - list.openCount;
                const percent =
                    list.totalCount === 0 ? 0 : Math.round((done / list.totalCount) * 100);
                return (
                    <li key={list.id}>
                        <Card>
                            <CardBody className="flex flex-col gap-2 p-4">
                                <Link
                                    href={`/tasks/l/${list.id}`}
                                    className="flex items-center gap-2 hover:underline"
                                >
                                    <Hash className="size-4 text-muted-foreground" />
                                    <span className="truncate font-medium">{list.name}</span>
                                </Link>
                                <ProgressBar percent={percent} />
                                <p className="text-xs text-muted-foreground">
                                    {t("space.overview.openOf", {
                                        open: list.openCount,
                                        total: list.totalCount
                                    })}
                                </p>
                            </CardBody>
                        </Card>
                    </li>
                );
            })}
        </ul>
    );
}

function StatusesTab({
    spaceId,
    statuses,
    canManage,
    onError
}: {
    spaceId: string;
    statuses: readonly StatusView[];
    canManage: boolean;
    onError: (message: string) => void;
}) {
    const t = useTranslations("tasks");
    const removal = useOptimisticRemove(statuses, (status) => status.id);
    const tc = useTranslations("common");
    const [query, setQuery] = useState("");
    const [adding, setAdding] = useState(false);
    const [removing, setRemoving] = useState<StatusView | null>(null);
    const [replacement, setReplacement] = useState("");
    // The status being reshaped, and the draft standing in for it until it is
    // saved. Held here rather than on the row so leaving it open on one status
    // and opening another cannot end with two half-edited rows.
    const [editing, setEditing] = useState<StatusView | null>(null);
    const [draft, setDraft] = useState<{
        name: string;
        type: core.TaskStatusType;
        color: string;
    } | null>(null);
    const [saving, setSaving] = useState(false);
    // Where a move has put things until the server says the same. The reload
    // that follows brings the new order with it, and that is when this has done
    // its job - whether or not the write landed.
    const [moved, setMoved] = useState<string[] | null>(null);
    // The row a drag is over, drawn as the place it would land.
    const [over, setOver] = useState<number | null>(null);
    const [dragFrom, setDragFrom] = useState<number | null>(null);
    const { reveal, onCloseAutoFocus } = useRevealListed();

    useEffect(() => setMoved(null), [statuses]);

    const ordered = useMemo(() => {
        if (!moved) return statuses;
        const at = new Map(moved.map((id, index) => [id, index]));
        // A status the move does not name - one added since, or from another
        // window - keeps its place at the end rather than jumping to the front.
        return [...statuses].sort(
            (left, right) =>
                (at.get(left.id) ?? statuses.length) - (at.get(right.id) ?? statuses.length)
        );
    }, [statuses, moved]);

    const needle = query.trim().toLocaleLowerCase();
    const shown = needle
        ? ordered.filter((status) => status.name.toLocaleLowerCase().includes(needle))
        : ordered;
    // A drop lands between two rows of the whole list; with part of it hidden
    // there is no telling which, so the order changes with the search empty.
    const reorderable = canManage && !needle;

    /**
     * Put one status where another is: the same write the board's drag makes.
     * A status dropped on itself changes nothing and sends nothing.
     */
    const move = async (from: number, to: number) => {
        if (from === to || from < 0 || to < 0) return;
        if (from >= ordered.length || to >= ordered.length) return;
        const next = [...ordered];
        const [status] = next.splice(from, 1);
        next.splice(to, 0, status!);
        const ids = next.map((entry) => entry.id);
        setMoved(ids);
        const result = await runAction(() => actions.reorderStatusesAction(spaceId, ids), onError);
        if (result?.error) {
            setMoved(null);
            onError(result.error);
        }
    };

    const save = async () => {
        if (!editing || !draft?.name.trim() || saving) return;
        setSaving(true);
        const result = await runAction(
            () =>
                actions.updateStatusAction(spaceId, editing.id, {
                    name: draft.name.trim(),
                    type: draft.type,
                    color: draft.color
                }),
            onError
        );
        setSaving(false);
        if (result?.error) onError(result.error);
        else if (result) setEditing(null);
    };

    return (
        <section className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground">{t("space.statuses.hint")}</p>

            <div className="flex flex-wrap items-center gap-2">
                <span className="relative min-w-0 flex-1 basis-48">
                    <Search
                        className="pointer-events-none absolute start-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                    />
                    <Input
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("space.statuses.search")}
                        aria-label={t("space.statuses.search")}
                        autoComplete="off"
                        className="h-8 ps-8 text-sm"
                    />
                </span>
                {canManage && (
                    <Button size="sm" onClick={() => setAdding(true)}>
                        <Plus className="size-3.5" /> {t("goals.add")}
                    </Button>
                )}
            </div>

            {shown.length === 0 ? (
                <p className="rounded-lg border border-border px-3 py-6 text-center text-sm text-muted-foreground">
                    {needle
                        ? t("space.statuses.noMatch", { query: query.trim() })
                        : t("space.statuses.empty")}
                </p>
            ) : (
                <ul className="divide-y divide-border rounded-lg border border-border">
                    {removal.among(shown).map((status) => {
                        const index = ordered.indexOf(status);
                        return editing?.id === status.id && draft ? (
                            <li
                                key={status.id}
                                className="flex flex-wrap items-center gap-2 px-3 py-2"
                            >
                                <div className="basis-full">
                                    <ColorPicker
                                        value={draft.color}
                                        label={t("space.statuses.color")}
                                        onChange={(color) => setDraft({ ...draft, color })}
                                        className="max-w-sm"
                                    />
                                </div>
                                <Input
                                    autoFocus
                                    value={draft.name}
                                    aria-label={t("space.statuses.name")}
                                    onChange={(event) =>
                                        setDraft({ ...draft, name: event.target.value })
                                    }
                                    onKeyDown={(event) => {
                                        if (event.key === "Escape") setEditing(null);
                                        if (event.key === "Enter") void save();
                                    }}
                                    className="h-8 min-w-32 flex-1 text-sm"
                                />
                                <Select
                                    value={draft.type}
                                    onValueChange={(value) =>
                                        setDraft({ ...draft, type: value as core.TaskStatusType })
                                    }
                                    options={core.TASK_STATUS_TYPES.map((entry) => ({
                                        value: entry,
                                        label: optionLabel(t, "statusType", entry)
                                    }))}
                                    aria-label={t("space.statuses.kind")}
                                    className="h-8 w-40 text-xs"
                                />
                                <Button
                                    size="sm"
                                    disabled={
                                        !draft.name.trim() ||
                                        saving ||
                                        !isDirty(
                                            {
                                                name: status.name,
                                                type: status.type,
                                                color: status.color
                                            },
                                            draft
                                        )
                                    }
                                    onClick={() => void save()}
                                >
                                    {saving ? t("space.saving") : tc("actions.save")}
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                                    {tc("actions.cancel")}
                                </Button>
                            </li>
                        ) : (
                            <li
                                key={status.id}
                                id={listedRowId("task-status", status.id)}
                                tabIndex={-1}
                                draggable={reorderable}
                                onDragStart={(event) => {
                                    event.dataTransfer.effectAllowed = "move";
                                    event.dataTransfer.setData("text/plain", status.name);
                                    setDragFrom(index);
                                }}
                                onDragOver={(event) => {
                                    if (!reorderable || dragFrom === null) return;
                                    // Without this the drop never fires: the default
                                    // handling of a dragover is to refuse the drop.
                                    event.preventDefault();
                                    setOver(index);
                                }}
                                onDragLeave={(event) => {
                                    if (
                                        event.relatedTarget instanceof Node &&
                                        event.currentTarget.contains(event.relatedTarget)
                                    )
                                        return;
                                    setOver((current) => (current === index ? null : current));
                                }}
                                onDragEnd={() => {
                                    setOver(null);
                                    setDragFrom(null);
                                }}
                                onDrop={(event) => {
                                    event.preventDefault();
                                    setOver(null);
                                    const from = dragFrom;
                                    setDragFrom(null);
                                    if (from !== null) void move(from, index);
                                }}
                                className={cn(
                                    "flex flex-wrap items-center gap-3 px-3 py-2",
                                    LISTED_ROW_FOCUS,
                                    over === index && "bg-muted/40"
                                )}
                            >
                                {canManage && (
                                    <button
                                        type="button"
                                        disabled={!reorderable}
                                        aria-label={t("space.statuses.dragNamed", {
                                            name: status.name
                                        })}
                                        title={
                                            reorderable
                                                ? t("space.statuses.drag")
                                                : t("space.statuses.dragWhileSearching")
                                        }
                                        onKeyDown={(event) => {
                                            // The keyboard's way to the same move.
                                            if (
                                                event.key !== "ArrowUp" &&
                                                event.key !== "ArrowDown"
                                            )
                                                return;
                                            event.preventDefault();
                                            void move(
                                                index,
                                                index + (event.key === "ArrowUp" ? -1 : 1)
                                            );
                                        }}
                                        className="tap-target -ms-1 cursor-grab rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-30"
                                    >
                                        <GripVertical className="size-3.5" />
                                    </button>
                                )}
                                <StatusDot color={status.color} />
                                <span
                                    className="min-w-32 flex-1 truncate text-sm"
                                    title={status.name}
                                >
                                    {status.name}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {optionLabel(t, "statusType", status.type)}
                                </span>
                                {canManage && (
                                    <>
                                        <button
                                            type="button"
                                            aria-label={t("space.editNamed", { name: status.name })}
                                            title={t("space.statuses.edit")}
                                            onClick={() => {
                                                setEditing(status);
                                                setDraft({
                                                    name: status.name,
                                                    type: status.type,
                                                    color: status.color
                                                });
                                            }}
                                            className="tap-target rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                        >
                                            <Pencil className="size-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            aria-label={t("pickers.remove", { name: status.name })}
                                            title={t("space.statuses.remove")}
                                            onClick={() => {
                                                setRemoving(status);
                                                setReplacement(
                                                    statuses.find((entry) => entry.id !== status.id)
                                                        ?.id ?? ""
                                                );
                                            }}
                                            className="tap-target rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-danger"
                                        >
                                            <Trash2 className="size-3.5" />
                                        </button>
                                    </>
                                )}
                            </li>
                        );
                    })}
                </ul>
            )}

            {canManage && (
                <AddStatusDialog
                    open={adding}
                    onOpenChange={setAdding}
                    spaceId={spaceId}
                    statuses={statuses}
                    onShow={(status) => {
                        setQuery("");
                        reveal(listedRowId("task-status", status.id));
                    }}
                    onCloseAutoFocus={onCloseAutoFocus}
                    onError={onError}
                />
            )}
            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => (open ? undefined : setRemoving(null))}
                name={removing?.name ?? ""}
                kind="status"
                title={t("space.statuses.deleteTitle")}
                description={t("space.statuses.removeDescription")}
                confirmLabel={t("space.statuses.remove")}
                onConfirm={() => {
                    if (!removing || !replacement) return;
                    const id = removing.id;
                    const fate = { kind: "move" as const, replacementId: replacement };
                    setRemoving(null);
                    void removal.remove(id, () => actions.deleteStatusAction(spaceId, id, fate), {
                        onRefused: onError
                    });
                }}
            >
                <label className="flex flex-col gap-1 text-sm">
                    {t("space.statuses.moveTasksTo")}
                    <Select
                        value={replacement}
                        onValueChange={setReplacement}
                        options={statuses
                            .filter((status) => status.id !== removing?.id)
                            .map((status) => ({ value: status.id, label: status.name }))}
                        aria-label={t("space.statuses.replacement")}
                        className="h-8 text-xs"
                    />
                </label>
            </ConfirmDeleteDialog>
        </section>
    );
}

/**
 * A new status: its name, its kind and its color, in a dialog over the list so
 * the list stays the page. A failed write keeps the dialog and what was typed.
 */
function AddStatusDialog({
    open,
    onOpenChange,
    spaceId,
    statuses,
    onShow,
    onCloseAutoFocus,
    onError
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    spaceId: string;
    statuses: readonly StatusView[];
    onShow: (status: StatusView) => void;
    onCloseAutoFocus: (event: Event) => void;
    onError: (message: string) => void;
}) {
    const t = useTranslations("tasks");
    const tc = useTranslations("common");
    const [name, setName] = useState("");
    const [type, setType] = useState<core.TaskStatusType>("open");
    const [color, setColor] = useState("#64748b");
    const [problem, setProblem] = useState("");
    const [saving, setSaving] = useState(false);
    const listed = findListed(statuses, name, (status) => status.name, statusNameKey);
    const ready = name.trim().length > 0 && !listed;

    // Opened again, it starts from nothing rather than from the last status.
    useEffect(() => {
        if (!open) return;
        setName("");
        setType("open");
        setColor("#64748b");
        setProblem("");
    }, [open]);

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!ready || saving) return;
        setSaving(true);
        const result = await runAction(
            () => actions.createStatusAction(spaceId, { name: name.trim(), type, color }),
            onError
        );
        setSaving(false);
        if (result?.error) setProblem(result.error);
        else if (result) onOpenChange(false);
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
            <DialogContent className="max-w-md" onCloseAutoFocus={onCloseAutoFocus}>
                <DialogHeader>
                    <DialogTitle>{t("space.statuses.addTitle")}</DialogTitle>
                    <DialogDescription>{optionLabel(t, "statusTypeHint", type)}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
                    <label className="flex min-w-0 flex-col gap-1 text-sm">
                        <span>
                            {t("space.statuses.name")} <span aria-hidden>*</span>
                        </span>
                        <Input
                            autoFocus
                            required
                            value={name}
                            aria-invalid={listed ? true : undefined}
                            onChange={(event) => {
                                setName(event.target.value);
                                setProblem("");
                            }}
                            className="h-8 text-sm"
                        />
                    </label>
                    {listed ? (
                        <AlreadyListed
                            name={listed.name}
                            onShow={() => {
                                onShow(listed);
                                onOpenChange(false);
                            }}
                        />
                    ) : null}
                    <div className="flex flex-col gap-1 text-sm">
                        <span>{t("space.statuses.color")}</span>
                        <ColorPicker
                            value={color}
                            label={t("space.statuses.color")}
                            onChange={setColor}
                        />
                    </div>
                    <label className="flex flex-col gap-1 text-sm">
                        {t("space.statuses.kind")}
                        <Select
                            value={type}
                            onValueChange={(value) => setType(value as core.TaskStatusType)}
                            options={core.TASK_STATUS_TYPES.map((entry) => ({
                                value: entry,
                                label: optionLabel(t, "statusType", entry)
                            }))}
                            aria-label={t("space.statuses.kind")}
                            className="h-8 text-xs"
                        />
                    </label>
                    {problem ? (
                        <p className="text-xs text-danger" role="alert">
                            {problem}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button
                            type="button"
                            variant="ghost"
                            disabled={saving}
                            onClick={() => onOpenChange(false)}
                        >
                            {tc("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            aria-disabled={!ready}
                            disabled={saving}
                            aria-busy={saving}
                        >
                            <Plus className="size-3.5" /> {t("goals.add")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
function FieldsTab({
    spaceId,
    fields,
    canManage,
    onError
}: {
    spaceId: string;
    fields: readonly CustomFieldView[];
    canManage: boolean;
    onError: (message: string) => void;
}) {
    const t = useTranslations("tasks");
    const removal = useOptimisticRemove(fields, (field) => field.id);
    const [name, setName] = useState("");
    const [type, setType] = useState<core.CustomFieldType>("text");

    return (
        <section className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground">{t("space.fields.hint")}</p>

            <ul className="divide-y divide-border rounded-lg border border-border">
                {fields.length === 0 && (
                    <li className="px-3 py-4 text-xs text-muted-foreground">
                        {t("space.fields.empty")}
                    </li>
                )}
                {removal.items.map((field) => (
                    <li key={field.id} className="flex items-center gap-3 px-3 py-2">
                        <span className="flex-1 truncate text-sm">{field.name}</span>
                        <span className="text-xs text-muted-foreground">
                            {optionLabel(t, "customField", field.type)}
                        </span>
                        {canManage && (
                            <button
                                type="button"
                                aria-label={t("pickers.remove", { name: field.name })}
                                title={t("space.fields.remove")}
                                onClick={() =>
                                    void removal.remove(
                                        field.id,
                                        () => actions.deleteCustomFieldAction(spaceId, field.id),
                                        { onRefused: onError }
                                    )
                                }
                                className="tap-target rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-danger"
                            >
                                <Trash2 className="size-3.5" />
                            </button>
                        )}
                    </li>
                ))}
            </ul>

            {canManage && (
                <div className="flex flex-wrap items-center gap-2">
                    <Input
                        value={name}
                        placeholder={t("space.fields.name")}
                        aria-label={t("space.fields.name")}
                        onChange={(event) => setName(event.target.value)}
                        className="h-8 w-44 text-sm"
                    />
                    <Select
                        value={type}
                        onValueChange={(value) => setType(value as core.CustomFieldType)}
                        options={core.CUSTOM_FIELD_TYPES.map((entry) => ({
                            value: entry,
                            label: optionLabel(t, "customField", entry)
                        }))}
                        aria-label={t("space.fields.type")}
                        className="h-8 w-40 text-xs"
                    />
                    <Button
                        size="sm"
                        disabled={!name.trim()}
                        onClick={async () => {
                            const result = await runAction(
                                () =>
                                    actions.createCustomFieldAction({
                                        spaceId,
                                        name: name.trim(),
                                        type,
                                        config: {},
                                        required: false,
                                        showOnCard: false
                                    }),
                                onError
                            );
                            if (result?.error) onError(result.error);
                            else setName("");
                        }}
                    >
                        <Plus className="size-3.5" /> {t("goals.add")}
                    </Button>
                </div>
            )}
        </section>
    );
}

/**
 * The tags a space uses, and the only screen that can take one back.
 *
 * A tag is made from the picker on a task, which is where somebody needs one -
 * and that is also why this screen matters: a name typed in a hurry, or the same
 * idea spelled two ways, is a tag that exists forever unless there is somewhere
 * to rename it and somewhere to remove it. The picker links here for that
 * reason; before it did, the only way to find this was to know it was here.
 *
 * Removing one is confirmed, because a tag belongs to the space rather than to
 * the task it is being looked at from: it comes off every task in the space at
 * once, and nothing about the press says so.
 */
function TagsTab({
    spaceId,
    tags,
    canManage,
    onError
}: {
    spaceId: string;
    tags: readonly TagView[];
    canManage: boolean;
    onError: (message: string) => void;
}) {
    const t = useTranslations("tasks");
    const removal = useOptimisticRemove(tags, (tag) => tag.id);
    const tc = useTranslations("common");
    const [name, setName] = useState("");
    const [color, setColor] = useState("#7c5cff");
    /** The tag being renamed, and what it is being renamed to. Held apart from
     *  the row so canceling puts the stored one back rather than whatever was
     *  half-typed. */
    const [editing, setEditing] = useState<TagView | null>(null);
    const [draft, setDraft] = useState<{ name: string; color: string } | null>(null);
    const [saving, setSaving] = useState(false);
    const [removing, setRemoving] = useState<TagView | null>(null);
    // Adding one is the single write here the action does not re-render for: it
    // is the same call the task pickers make, and there it must leave the task
    // being written alone. This screen is the one place a new tag has to appear
    // in a list that came from the server, so it asks for the list itself.
    const router = useRouter();

    const save = async () => {
        if (!editing || !draft || !draft.name.trim()) return;
        setSaving(true);
        const result = await runAction(
            () => actions.updateTagAction(spaceId, editing.id, draft.name.trim(), draft.color),
            onError
        );
        setSaving(false);
        if (result?.error) onError(result.error);
        else if (result) setEditing(null);
    };

    return (
        <section className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground">{t("space.tags.hint")}</p>

            <ul className="divide-y divide-border rounded-lg border border-border">
                {tags.length === 0 && (
                    <li className="px-3 py-2 text-xs text-muted-foreground">
                        {t("space.tags.empty")}
                    </li>
                )}
                {removal.items.map((tag) =>
                    editing?.id === tag.id && draft ? (
                        <li key={tag.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                            <div className="basis-full">
                                <ColorPicker
                                    value={draft.color}
                                    label={t("space.tags.color")}
                                    onChange={(color) => setDraft({ ...draft, color })}
                                    className="max-w-sm"
                                />
                            </div>
                            <Input
                                autoFocus
                                value={draft.name}
                                aria-label={t("space.tags.name")}
                                onChange={(event) =>
                                    setDraft({ ...draft, name: event.target.value })
                                }
                                onKeyDown={(event) => {
                                    if (event.key === "Escape") setEditing(null);
                                    if (event.key === "Enter") void save();
                                }}
                                className="h-8 min-w-32 flex-1 text-sm"
                            />
                            <Button
                                size="sm"
                                disabled={
                                    !draft.name.trim() ||
                                    saving ||
                                    !isDirty({ name: tag.name, color: tag.color }, draft)
                                }
                                onClick={() => void save()}
                            >
                                {saving ? t("space.saving") : tc("actions.save")}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                                {tc("actions.cancel")}
                            </Button>
                        </li>
                    ) : (
                        <li key={tag.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                            <span
                                className="inline-flex items-center rounded-md px-2 py-0.5 text-xs"
                                style={{ backgroundColor: `${tag.color}22`, color: tag.color }}
                            >
                                {tag.name}
                            </span>
                            <span className="flex-1" />
                            {canManage && (
                                <>
                                    <button
                                        type="button"
                                        aria-label={t("space.editNamed", { name: tag.name })}
                                        title={t("space.tags.edit")}
                                        onClick={() => {
                                            setEditing(tag);
                                            setDraft({ name: tag.name, color: tag.color });
                                        }}
                                        className="tap-target rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    >
                                        <Pencil className="size-3.5" />
                                    </button>
                                    <button
                                        type="button"
                                        aria-label={t("pickers.remove", { name: tag.name })}
                                        title={t("space.tags.remove")}
                                        onClick={() => setRemoving(tag)}
                                        className="tap-target rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-danger"
                                    >
                                        <Trash2 className="size-3.5" />
                                    </button>
                                </>
                            )}
                        </li>
                    )
                )}
            </ul>

            {canManage && (
                <div className="flex max-w-sm flex-col gap-2">
                    <Input
                        value={name}
                        placeholder={t("space.tags.name")}
                        aria-label={t("space.tags.name")}
                        onChange={(event) => setName(event.target.value)}
                        className="h-8 text-sm"
                    />
                    <ColorPicker value={color} label={t("space.tags.color")} onChange={setColor} />
                    <Button
                        size="sm"
                        className="self-start"
                        disabled={!name.trim()}
                        onClick={async () => {
                            const result = await runAction(
                                () => actions.createTagAction(spaceId, name.trim(), color),
                                onError
                            );
                            if (result?.error) onError(result.error);
                            else if (result) {
                                setName("");
                                router.refresh();
                            }
                        }}
                    >
                        <Plus className="size-3.5" /> {t("goals.add")}
                    </Button>
                </div>
            )}

            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => (open ? undefined : setRemoving(null))}
                name={removing?.name ?? ""}
                kind="tag"
                // One row of many, and it holds no work of its own: typing the
                // name back would be a ceremony for taking off a label.
                requireTyping={false}
                title={t("space.tags.deleteTitle")}
                question={t.rich("deleteTask.question", {
                    name: removing?.name ?? "",
                    strong: (chunks) => (
                        <span key="name" className="font-medium text-foreground">
                            {chunks}
                        </span>
                    )
                })}
                description={t("space.tags.removeDescription")}
                confirmLabel={t("space.tags.remove")}
                onConfirm={() => {
                    if (!removing) return;
                    const id = removing.id;
                    setRemoving(null);
                    void removal.remove(id, () => actions.deleteTagAction(spaceId, id), {
                        onRefused: onError
                    });
                }}
            />
        </section>
    );
}

/**
 * Who reaches this space, handed over in the same share dialog as everything
 * else in Polaris (see `access-dialog.tsx`) rather than a roster of its own: a
 * second screen writing access somewhere else is how a person removed in one
 * place keeps their way in through the other.
 */
function PeopleTab({ spaceId, canManage }: { spaceId: string; canManage: boolean }) {
    const t = useTranslations("tasks");
    const [open, setOpen] = useState(false);
    return (
        <section className="flex flex-col gap-3">
            <p className="text-xs text-muted-foreground">{t("space.people.hint")}</p>
            {canManage ? (
                <Button type="button" className="self-start" onClick={() => setOpen(true)}>
                    <UserPlus className="size-4 shrink-0" aria-hidden />
                    {t("space.people.open")}
                </Button>
            ) : null}
            <AccessDialog
                target={open ? { scope: { kind: "space", id: spaceId } } : null}
                onClose={() => setOpen(false)}
            />
        </section>
    );
}
