"use client";

/**
 * Every automation on the open shelf, or - given `from` - only those an app made
 * (and of one thing of it, such as a place), which is how an app's own screen
 * lists its automations. The shared paged table: searched, filtered, sorted and
 * paged by the server, with rows chosen for bulk actions.
 *
 * `actions` puts an app's own ways to start one beside the filters, and `after`
 * what it draws under the list.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { useRouter } from "next/navigation";
import { findApp } from "@/lib/apps/catalog";
import { CreateDialog } from "./create-dialog";
import { exportAction } from "./transfer-actions";
import { ImportDialog, SaveTemplateDialog, downloadJson } from "./transfer-dialogs";
import { BulkShareDialog } from "./bulk-share-dialog";
import { SelectionBar } from "@/components/selection-bar";
import { FoldersDialog, TagsDialog } from "./list-dialogs";
import * as paged from "@/components/paged-list/paged-table";
import { ShareDialog } from "@/components/access/share-dialog";
import type { AutomationTableRow } from "@/lib/automations/list";
import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import type { VirtualRowProps } from "@/components/paged-list/virtual-table-body";
import {
    LoadFailed,
    StatusChip,
    nodeTitle,
    useCachedAction,
    automationDepartures,
    when
} from "./shared";
import {
    Copy,
    Download,
    LayoutTemplate,
    Upload,
    FolderInput,
    Folders,
    History,
    MoreHorizontal,
    Pause,
    Play,
    Plus,
    Share2,
    Tags,
    Trash2,
    Workflow
} from "lucide-react";
import {
    automationPageAction,
    automationShelfAction,
    bulkAutomationsAction,
    deleteAutomationAction,
    duplicateAutomationAction,
    moveToFolderAction,
    runNowAction,
    setEnabledAction,
    setTagsAction
} from "./actions";

interface Cuts {
    readonly sort: core.AutomationSort;
    readonly direction: "asc" | "desc";
    readonly state: core.AutomationState;
    readonly result: core.AutomationResult;
    readonly folder: string;
    readonly tag: string;
    readonly app: string;
    readonly trigger: string;
}

const UNCUT: Cuts = {
    sort: "updated",
    direction: "desc",
    state: "all",
    result: "all",
    folder: "all",
    tag: "",
    app: "",
    trigger: ""
};

const TRIGGERS = core.CORE_NODE_TYPES.filter(
    (type) => core.CORE_NODE_META[type].role === "trigger"
);

/**
 * The name of the app that made an automation, from its manifest; null for one
 * the catalog does not list, which the list then neither names nor narrows to.
 */
function originName(app: string): string | null {
    return core.appNodesAppName(app) ?? findApp(app)?.name ?? null;
}

export function AutomationsList({
    from,
    actions,
    after
}: {
    from?: { readonly origin: string; readonly originRef?: string | null };
    actions?: ReactNode;
    after?: ReactNode;
} = {}) {
    const t = useTranslations("automations");
    const router = useRouter();
    const locale = useLocale();
    const toast = ui.useToast();
    const origin = from?.origin ?? null;
    const originRef = from?.originRef ?? null;
    const filter = useMemo(() => (origin ? { origin, originRef } : undefined), [origin, originRef]);
    const key = `polaris.automations.${origin ?? "all"}.${originRef ?? ""}`;
    const shelf = useCachedAction(`${key}.shelf`, () => automationShelfAction(filter));
    const table = paged.usePagedTable<AutomationTableRow, Cuts>({
        cacheKey: key,
        filter: UNCUT,
        load: async (cursor, { query, filter: cuts }, limit) => {
            const answer = await automationPageAction(
                { ...cuts, search: query, cursor, ...(limit ? { limit } : {}) },
                filter
            );
            return answer.ok ? { items: answer.items, next: answer.next } : { error: answer.error };
        }
    });
    const { list: held, filter: cuts, setFilter } = table;
    const removal = ui.useOptimisticRemove(held.items, (row) => row.id);
    const leaving = automationDepartures.useLeaving();
    const items = useMemo(
        () => removal.items.filter((row) => !leaving.has(row.id)),
        [removal.items, leaving]
    );
    const list = { ...held, items };
    const ids = useMemo(() => list.items.map((row) => row.id), [list.items]);
    const selection = ui.useRowSelection(ids);
    const chosen = list.items.filter((row) => selection.isChosen(row.id));
    const [creating, setCreating] = useState(false);
    const [managing, setManaging] = useState(false);
    const [busy, setBusy] = useState(false);
    const [tagging, setTagging] = useState<AutomationTableRow | null>(null);
    const [sharing, setSharing] = useState<AutomationTableRow | null>(null);
    const [sharingMany, setSharingMany] = useState<readonly string[] | null>(null);
    const [deleting, setDeleting] = useState<readonly AutomationTableRow[] | null>(null);

    const [importing, setImporting] = useState<{ text?: string } | null>(null);
    const [templating, setTemplating] = useState<readonly AutomationTableRow[] | null>(null);
    const canEdit = Boolean(shelf.data?.canEdit);
    const canRun = Boolean(shelf.data?.canRun);
    const canManage = Boolean(shelf.data?.canManage);
    const folders = shelf.data?.folders ?? [];
    const folderName = new Map(folders.map((entry) => [entry.id, entry.name]));
    const mayCreate = canEdit && !origin;
    const apps = (shelf.data?.origins ?? []).flatMap((app) => {
        const name = originName(app);
        return name ? [{ value: app, label: name }] : [];
    });
    const editable = (row: AutomationTableRow) => canEdit && !row.shared;
    // Bulk changes are offered only when every chosen row takes them.
    const mayChangeChosen = canEdit && chosen.every((row) => !row.shared);
    const why = mayChangeChosen ? undefined : t("bulk.readOnly");
    const mayManageChosen = canManage && chosen.every((row) => !row.shared);
    const needsRole = canManage ? undefined : t("bulk.needsRole");

    const cut = (patch: Partial<Cuts>) => {
        selection.clear();
        setFilter({ ...cuts, ...patch });
    };
    const reload = () => {
        void list.refresh();
        void shelf.refresh();
    };
    const patch = (id: string, change: Partial<AutomationTableRow>) =>
        list.update((items) => items.map((row) => (row.id === id ? { ...row, ...change } : row)));

    /** Change one row now, and put it back when the server says no. */
    const patchRow = async (
        row: AutomationTableRow,
        change: Partial<AutomationTableRow>,
        send: () => Promise<{ ok: boolean; error?: string }>
    ) => {
        patch(row.id, change);
        const answer = await send().catch(() => ({ ok: false, error: t("errors.generic") }));
        if (answer.ok) return void shelf.refresh();
        patch(row.id, row);
        toast.show({ title: answer.error ?? t("errors.generic") });
    };

    const move = (row: AutomationTableRow, folderId: string | null) => {
        if (row.folderId === folderId) return;
        void patchRow(row, { folderId }, () =>
            moveToFolderAction({ automationId: row.id, folderId })
        );
    };

    const runNow = async (row: AutomationTableRow) => {
        const answer = await runNowAction(row.id).catch(() => ({
            ok: false as const,
            error: t("errors.generic")
        }));
        toast.show({ title: answer.ok ? t("editor.runStarted") : answer.error });
    };

    /** The copy opens in the editor, where it is renamed and switched on. */
    const duplicate = async (row: AutomationTableRow) => {
        const answer = await duplicateAutomationAction(row.id).catch(() => ({
            ok: false as const,
            error: t("errors.generic")
        }));
        if (!answer.ok) return void toast.show({ title: answer.error ?? t("errors.generic") });
        toast.show({ title: t("list.duplicated") });
        router.push(`/automations/${answer.id}`);
    };

    const bulk = async (
        input:
            | { op: "enable" | "disable" | "duplicate" | "delete" }
            | {
                  op: "move";
                  folderId: string | null;
              },
        rows: readonly AutomationTableRow[] = chosen
    ) => {
        setBusy(true);
        const answer = await bulkAutomationsAction({
            ...input,
            ids: rows.map((row) => row.id)
        }).catch(() => ({ ok: false as const, error: t("errors.generic") }));
        setBusy(false);
        if (!answer.ok) return void toast.show({ title: answer.error });
        toast.show({
            title: answer.failed
                ? t("bulk.partly", {
                      done: answer.done.length,
                      failed: answer.failed,
                      reason: answer.reason ?? ""
                  })
                : t("bulk.done", { count: answer.done.length })
        });
        reload();
    };

    /** The rows leave at once; any the server keeps come back where they were. */
    const remove = async (rows: readonly AutomationTableRow[]) => {
        setDeleting(null);
        const ids = rows.map((row) => row.id);
        selection.forget(ids);
        if (ids.length > 1) {
            await removal.remove(
                ids,
                async () => {
                    const answer = await bulkAutomationsAction({ op: "delete", ids });
                    if (!answer.ok) return { error: answer.error };
                    toast.show({
                        title: answer.failed
                            ? t("bulk.partly", {
                                  done: answer.done.length,
                                  failed: answer.failed,
                                  reason: answer.reason ?? ""
                              })
                            : t("bulk.done", { count: answer.done.length })
                    });
                    return { kept: ids.filter((id) => !answer.done.includes(id)) };
                },
                {
                    failure: t("errors.generic"),
                    kept: (result) => (result as { kept: string[] }).kept
                }
            );
        } else {
            await removal.remove(ids, () => deleteAutomationAction(ids[0]!), {
                failure: t("errors.generic"),
                onRemoved: () => toast.show({ title: t("editor.deleted") })
            });
        }
        reload();
    };

    /** One file holding them all, or one each. */
    const download = async (rows: readonly AutomationTableRow[], each = false) => {
        for (const group of each ? rows.map((row) => [row]) : [rows]) {
            const answer = await exportAction(group.map((row) => row.id)).catch(() => null);
            if (!answer?.ok)
                return void toast.show({ title: answer?.error ?? t("errors.generic") });
            downloadJson(group.length === 1 ? group[0]!.name : "automations", answer.text);
        }
    };

    const open = (row: AutomationTableRow, event: MouseEvent<HTMLTableRowElement>) => {
        const target = event.target as HTMLElement;
        // A menu drawn over the page still bubbles here; it is not a press on the row.
        if (!event.currentTarget.contains(target)) return;
        if (target.closest("a,button,input,label,[role=switch]")) return;
        if (selection.pressRow(row.id, event)) return;
        router.push(`/automations/${row.id}`);
    };

    const stateOf = (row: AutomationTableRow) =>
        !row.published ? "draft" : row.enabled ? "live" : "off";

    const moveItems = (current: string | null | undefined, pick: (id: string | null) => void) => (
        <>
            <ui.DropdownMenuItem disabled={current === null} onSelect={() => pick(null)}>
                {t("folders.none")}
            </ui.DropdownMenuItem>
            {folders.map((entry) => (
                <ui.DropdownMenuItem
                    key={entry.id}
                    disabled={current === entry.id}
                    onSelect={() => pick(entry.id)}
                >
                    <span className="truncate">{entry.name}</span>
                </ui.DropdownMenuItem>
            ))}
        </>
    );

    const columns: readonly paged.PagedColumn[] = [
        {
            label: t("table.selectAll"),
            className: "w-8 px-2",
            header: (
                <ui.Checkbox
                    aria-label={t("table.selectAll")}
                    checked={selection.all}
                    indeterminate={selection.some}
                    disabled={ids.length === 0}
                    onChange={selection.toggleAll}
                />
            )
        },
        { label: t("table.name"), className: "w-full max-w-0", sortKey: "name" },
        { label: t("table.status") },
        { label: t("table.trigger"), className: "hidden xl:table-cell" },
        { label: t("table.lastRun"), className: "hidden lg:table-cell", sortKey: "lastRun" },
        { label: t("table.owner"), className: "hidden 2xl:table-cell" },
        { label: t("table.updated"), className: "hidden xl:table-cell", sortKey: "updated" },
        {
            label: t("table.actions"),
            className: "w-px",
            header: <span className="sr-only">{t("table.actions")}</span>
        }
    ];

    const renderRow = (row: AutomationTableRow, virtual: VirtualRowProps) => {
        const picked = selection.isChosen(row.id);
        const triggers = row.triggers.map((type) => nodeTitle(t, type)).join(", ");
        const lastRun = row.lastRunAt ? when(row.lastRunAt, locale) : t("list.never");
        const ref = row.origin ? core.appOriginRef(row.origin, row.originRef) : null;
        const app = ref ? `${originName(row.origin!) ?? row.origin}: ${ref}` : "";
        return (
            <tr
                {...virtual}
                key={row.id}
                onClick={(event) => open(row, event)}
                className={`cursor-pointer border-t border-border hover:bg-card-hover ${picked ? "bg-primary/5" : ""}`}
            >
                <td className={`${paged.CELL} w-8 px-2`}>
                    <ui.Checkbox
                        aria-label={t("table.selectNamed", { name: row.name })}
                        checked={picked}
                        onClick={(event) => {
                            event.stopPropagation();
                            selection.pressBox(row.id, event);
                        }}
                        onChange={() => undefined}
                    />
                </td>
                <td className={`${paged.CELL} w-full max-w-0`}>
                    <Link
                        href={`/automations/${row.id}`}
                        className="block truncate font-medium hover:underline"
                        title={row.name}
                    >
                        {row.name}
                    </Link>
                    <p
                        className="truncate text-xs text-muted-foreground xl:hidden"
                        title={triggers}
                    >
                        {triggers}
                        <span className="lg:hidden">{` - ${lastRun}`}</span>
                    </p>
                    {app ? (
                        <p className="truncate text-xs text-muted-foreground" title={app}>
                            {app}
                        </p>
                    ) : null}
                    <div className="flex min-w-0 flex-wrap gap-1">
                        {(row.apps ?? []).map((entry) =>
                            originName(entry) ? (
                                <button
                                    key={entry}
                                    type="button"
                                    className="min-w-0 max-w-[10rem]"
                                    title={t("list.showApp", { name: originName(entry)! })}
                                    onClick={() => cut({ app: entry })}
                                >
                                    {/* The app's own logo, the way the launcher draws it; its
                                        name stays as the label and the tooltip. */}
                                    {ui.hasAppLogo(entry) ? (
                                        <span className="inline-flex" aria-label={originName(entry)!}>
                                            <ui.AppLogo appId={entry} size={18} />
                                        </span>
                                    ) : (
                                        <ui.Badge variant="neutral" className="max-w-full truncate">
                                            {originName(entry)}
                                        </ui.Badge>
                                    )}
                                </button>
                            ) : null
                        )}
                        {row.shared ? (
                            <ui.Badge variant="neutral">{t("list.sharedWithYou")}</ui.Badge>
                        ) : null}
                        {row.folderId && folderName.has(row.folderId) ? (
                            <button
                                type="button"
                                className="min-w-0 max-w-[12rem]"
                                title={t("folders.showFolder", {
                                    name: folderName.get(row.folderId)!
                                })}
                                onClick={() => cut({ folder: row.folderId! })}
                            >
                                <ui.Badge variant="neutral" className="max-w-full truncate">
                                    {folderName.get(row.folderId)}
                                </ui.Badge>
                            </button>
                        ) : null}
                        {row.tags.map((entry) => (
                            <button
                                key={entry}
                                type="button"
                                className="min-w-0 max-w-[10rem]"
                                title={t("tags.showTag", { tag: entry })}
                                onClick={() => cut({ tag: entry })}
                            >
                                <ui.Badge variant="primary" className="max-w-full truncate">
                                    #{entry}
                                </ui.Badge>
                            </button>
                        ))}
                    </div>
                </td>
                <td className={paged.CELL}>
                    <span
                        className="flex items-center gap-2"
                        title={
                            !row.published
                                ? t("list.notPublished")
                                : editable(row)
                                  ? undefined
                                  : t("bulk.readOnly")
                        }
                    >
                        <ui.Switch
                            checked={row.enabled}
                            disabled={!editable(row) || !row.published}
                            onChange={(enabled: boolean) =>
                                void patchRow(row, { enabled }, () =>
                                    setEnabledAction(row.id, enabled)
                                )
                            }
                            aria-label={t("list.switchLabel", { name: row.name })}
                        />
                        <span className="hidden whitespace-nowrap text-xs text-muted-foreground sm:inline">
                            {t(`table.state.${stateOf(row)}`)}
                        </span>
                    </span>
                </td>
                <td className={`${paged.CELL} hidden xl:table-cell`}>
                    <span className="block max-w-[11rem] truncate" title={triggers}>
                        {triggers}
                    </span>
                </td>
                <td className={`${paged.CELL} hidden whitespace-nowrap lg:table-cell`}>
                    <span className="flex items-center gap-2">
                        {row.lastStatus ? <StatusChip status={row.lastStatus} /> : null}
                        <span className="text-xs text-muted-foreground">{lastRun}</span>
                    </span>
                </td>
                <td className={`${paged.CELL} hidden 2xl:table-cell`}>
                    <span className="block max-w-[10rem] truncate" title={row.owner ?? undefined}>
                        {row.owner}
                    </span>
                </td>
                <td
                    className={`${paged.CELL} hidden whitespace-nowrap text-xs text-muted-foreground xl:table-cell`}
                >
                    {when(row.updatedAt, locale)}
                </td>
                <td className={paged.ACTIONS_CELL}>
                    <ui.DropdownMenu>
                        <ui.DropdownMenuTrigger asChild>
                            <ui.Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label={t("folders.rowMenu", { name: row.name })}
                                title={t("folders.rowMenuShort")}
                            >
                                <MoreHorizontal aria-hidden="true" />
                            </ui.Button>
                        </ui.DropdownMenuTrigger>
                        <ui.DropdownMenuContent align="end">
                            {canRun && !row.shared ? (
                                <ui.DropdownMenuItem
                                    disabled={!row.runnable}
                                    title={
                                        row.runnable
                                            ? undefined
                                            : !row.published
                                              ? t("errors.notPublished")
                                              : !row.enabled
                                                ? t("list.runOff")
                                                : t("editor.noManual")
                                    }
                                    onSelect={() => void runNow(row)}
                                >
                                    <Play aria-hidden="true" />
                                    {t("editor.runNow")}
                                </ui.DropdownMenuItem>
                            ) : null}
                            <ui.DropdownMenuItem asChild>
                                <Link href={`/automations/runs?automation=${row.id}`}>
                                    <History aria-hidden="true" />
                                    {t("list.runs")}
                                </Link>
                            </ui.DropdownMenuItem>
                            <ui.DropdownMenuItem onSelect={() => void download([row])}>
                                <Download aria-hidden="true" />
                                {t("transfer.export")}
                            </ui.DropdownMenuItem>
                            <ui.DropdownMenuItem onSelect={() => setTemplating([row])}>
                                <LayoutTemplate aria-hidden="true" />
                                {t("transfer.saveTemplate")}
                            </ui.DropdownMenuItem>
                            {editable(row) ? (
                                <>
                                    <ui.DropdownMenuSeparator />
                                    <ui.DropdownMenuSub>
                                        <ui.DropdownMenuSubTrigger>
                                            <FolderInput aria-hidden="true" />
                                            {t("folders.moveTo")}
                                        </ui.DropdownMenuSubTrigger>
                                        <ui.DropdownMenuSubContent>
                                            {moveItems(row.folderId, (id) => move(row, id))}
                                        </ui.DropdownMenuSubContent>
                                    </ui.DropdownMenuSub>
                                    <ui.DropdownMenuItem onSelect={() => setTagging(row)}>
                                        <Tags aria-hidden="true" />
                                        {t("tags.edit")}
                                    </ui.DropdownMenuItem>
                                    <ui.DropdownMenuItem
                                        disabled={!canManage}
                                        title={needsRole}
                                        onSelect={() => setSharing(row)}
                                    >
                                        <Share2 aria-hidden="true" />
                                        {t("list.share")}
                                    </ui.DropdownMenuItem>
                                    <ui.DropdownMenuItem onSelect={() => void duplicate(row)}>
                                        <Copy aria-hidden="true" />
                                        {t("list.duplicate")}
                                    </ui.DropdownMenuItem>
                                    <ui.DropdownMenuSeparator />
                                    <ui.DropdownMenuItem
                                        className="text-danger focus:text-danger"
                                        disabled={!canManage}
                                        title={needsRole}
                                        onSelect={() => setDeleting([row])}
                                    >
                                        <Trash2 aria-hidden="true" />
                                        {t("editor.delete")}
                                    </ui.DropdownMenuItem>
                                </>
                            ) : null}
                        </ui.DropdownMenuContent>
                    </ui.DropdownMenu>
                </td>
            </tr>
        );
    };

    const allOf = <V extends string>(
        label: string,
        value: V,
        options: readonly { value: V; label: string }[],
        onChange: (value: V) => void
    ) => (
        <paged.PagedTableFilter label={label} value={value} options={options} onChange={onChange} />
    );

    return (
        <div className="space-y-4">
            <paged.PagedTableToolbar
                query={table.query}
                setQuery={(query) => {
                    selection.clear();
                    table.setQuery(query);
                }}
                searchLabel={t("table.search")}
            >
                {allOf(
                    t("table.status"),
                    cuts.state,
                    core.AUTOMATION_STATES.map((value) => ({
                        value,
                        label: t(`table.state.${value}`)
                    })),
                    (state) => cut({ state })
                )}
                {allOf(
                    t("table.lastRun"),
                    cuts.result,
                    core.AUTOMATION_RESULTS.map((value) => ({
                        value,
                        label: t(`table.result.${value}`)
                    })),
                    (result) => cut({ result })
                )}
                {allOf(
                    t("table.trigger"),
                    cuts.trigger,
                    [
                        { value: "", label: t("table.anyTrigger") },
                        ...TRIGGERS.map((value) => ({
                            value: value as string,
                            label: nodeTitle(t, value)
                        }))
                    ],
                    (trigger) => cut({ trigger })
                )}
                {!origin && apps.length > 0
                    ? allOf(
                          t("list.apps"),
                          cuts.app,
                          [{ value: "", label: t("list.anyApp") }, ...apps],
                          (app) => cut({ app })
                      )
                    : null}
                {folders.length > 0
                    ? allOf(
                          t("folders.filter"),
                          cuts.folder,
                          [
                              { value: "all", label: t("folders.all") },
                              { value: "none", label: t("folders.none") },
                              ...folders.map((entry) => ({ value: entry.id, label: entry.name }))
                          ],
                          (folder) => cut({ folder })
                      )
                    : null}
                {canEdit ? (
                    <ui.Button variant="ghost" size="sm" onClick={() => setManaging(true)}>
                        <Folders aria-hidden="true" />
                        {t("folders.manage")}
                    </ui.Button>
                ) : null}
                <div className="ms-auto flex items-center gap-2">
                    {actions}
                    {mayCreate ? (
                        <ui.Button variant="outline" onClick={() => setImporting({})}>
                            <Upload aria-hidden="true" />
                            {t("transfer.import")}
                        </ui.Button>
                    ) : null}
                    {mayCreate ? (
                        <ui.Button onClick={() => setCreating(true)}>
                            <Plus aria-hidden="true" />
                            {t("newAutomation")}
                        </ui.Button>
                    ) : null}
                </div>
            </paged.PagedTableToolbar>
            {(shelf.data?.tags.length ?? 0) > 0 ? (
                <div
                    className="flex flex-wrap items-center gap-1"
                    role="group"
                    aria-label={t("tags.filter")}
                >
                    {shelf.data!.tags.map((entry) => (
                        <ui.Button
                            key={entry}
                            size="sm"
                            variant={cuts.tag === entry ? "secondary" : "ghost"}
                            className="h-7 max-w-[12rem] px-2"
                            aria-pressed={cuts.tag === entry}
                            title={entry}
                            onClick={() => cut({ tag: cuts.tag === entry ? "" : entry })}
                        >
                            <span className="truncate">#{entry}</span>
                        </ui.Button>
                    ))}
                </div>
            ) : null}
            {chosen.length > 0 ? (
                <SelectionBar
                    count={chosen.length}
                    label={t("bulk.label")}
                    busy={busy || !mayManageChosen}
                    onDelete={() => setDeleting(chosen)}
                    onClear={selection.clear}
                >
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        disabled={busy || chosen.length > core.TRANSFER_LIMITS.automations}
                        onClick={() => void download(chosen)}
                    >
                        <Download aria-hidden="true" />
                        {t("transfer.export")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        disabled={busy || chosen.length > core.TRANSFER_LIMITS.automations}
                        onClick={() => void download(chosen, true)}
                    >
                        {t("transfer.exportEach")}
                    </ui.Button>
                    <ui.Button
                        size="sm"
                        variant="ghost"
                        disabled={busy || chosen.length > core.TRANSFER_LIMITS.automations}
                        onClick={() => setTemplating(chosen)}
                    >
                        <LayoutTemplate aria-hidden="true" />
                        {t("transfer.saveTemplate")}
                    </ui.Button>
                    <span className="flex flex-wrap items-center gap-1" title={why}>
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            disabled={busy || !mayChangeChosen}
                            onClick={() => void bulk({ op: "enable" })}
                        >
                            <Play aria-hidden="true" />
                            {t("bulk.enable")}
                        </ui.Button>
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            disabled={busy || !mayChangeChosen}
                            onClick={() => void bulk({ op: "disable" })}
                        >
                            <Pause aria-hidden="true" />
                            {t("bulk.disable")}
                        </ui.Button>
                        <ui.DropdownMenu>
                            <ui.DropdownMenuTrigger asChild>
                                <ui.Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy || !mayChangeChosen}
                                >
                                    <FolderInput aria-hidden="true" />
                                    {t("folders.moveTo")}
                                </ui.Button>
                            </ui.DropdownMenuTrigger>
                            <ui.DropdownMenuContent align="end">
                                {moveItems(
                                    undefined,
                                    (folderId) => void bulk({ op: "move", folderId })
                                )}
                            </ui.DropdownMenuContent>
                        </ui.DropdownMenu>
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            disabled={busy || !mayChangeChosen}
                            onClick={() => void bulk({ op: "duplicate" })}
                        >
                            <Copy aria-hidden="true" />
                            {t("list.duplicate")}
                        </ui.Button>
                        <ui.Button
                            size="sm"
                            variant="ghost"
                            disabled={busy || !mayManageChosen}
                            title={needsRole}
                            onClick={() => setSharingMany(selection.chosen)}
                        >
                            <Share2 aria-hidden="true" />
                            {t("list.share")}
                        </ui.Button>
                    </span>
                </SelectionBar>
            ) : null}
            {shelf.error !== null && !shelf.data ? (
                <LoadFailed
                    message={shelf.error || t("list.loadFailed")}
                    onRetry={() => void shelf.refresh()}
                />
            ) : null}
            <div onKeyDown={selection.onKeyDown}>
                <paged.PagedTable
                    state={{ ...table, list }}
                    columns={columns}
                    estimate={56}
                    getKey={(row) => row.id}
                    renderRow={renderRow}
                    sort={{
                        key: cuts.sort,
                        direction: cuts.direction,
                        onSort: (next) =>
                            cut({
                                sort: next as core.AutomationSort,
                                direction:
                                    cuts.sort === next
                                        ? cuts.direction === "asc"
                                            ? "desc"
                                            : "asc"
                                        : next === "name"
                                          ? "asc"
                                          : "desc"
                            })
                    }}
                    noMatch={t("folders.nothingMatches")}
                    empty={
                        <ui.EmptyState
                            icon={<Workflow aria-hidden="true" />}
                            title={t("list.emptyTitle")}
                            description={
                                origin
                                    ? t("list.emptyFromApp")
                                    : canEdit
                                      ? t("list.emptyDescription")
                                      : t("list.emptyReadOnly")
                            }
                            action={
                                mayCreate ? (
                                    <ui.Button onClick={() => setCreating(true)}>
                                        <Plus aria-hidden="true" />
                                        {t("newAutomation")}
                                    </ui.Button>
                                ) : undefined
                            }
                        />
                    }
                />
            </div>
            {table.narrowed && list.items.length === 0 && table.settled ? (
                <ui.Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                        table.setQuery("");
                        setFilter(UNCUT);
                    }}
                >
                    {t("folders.clearFilters")}
                </ui.Button>
            ) : null}
            {after}
            {creating ? (
                <CreateDialog
                    onClose={() => setCreating(false)}
                    onUseTemplate={(text) => {
                        setCreating(false);
                        setImporting({ text });
                    }}
                />
            ) : null}
            {importing ? (
                <ImportDialog
                    initialText={importing.text}
                    onClose={() => setImporting(null)}
                    onImported={reload}
                />
            ) : null}
            {templating ? (
                <SaveTemplateDialog
                    ids={templating.map((row) => row.id)}
                    name={templating.length === 1 ? templating[0]!.name : ""}
                    onClose={() => setTemplating(null)}
                />
            ) : null}
            {sharing ? (
                <ShareDialog
                    open
                    onOpenChange={(next) => !next && setSharing(null)}
                    subject="automation.automation"
                    subjectId={sharing.id}
                    name={sharing.name}
                />
            ) : null}
            {sharingMany ? (
                <BulkShareDialog ids={sharingMany} onClose={() => setSharingMany(null)} />
            ) : null}
            {deleting ? (
                <ui.ConfirmDeleteDialog
                    open
                    onOpenChange={(next) => !next && setDeleting(null)}
                    name={
                        deleting.length === 1
                            ? deleting[0]!.name
                            : t("bulk.count", { count: deleting.length })
                    }
                    kind={t("title")}
                    requireTyping={false}
                    confirmLabel={t("editor.delete")}
                    onConfirm={() => void remove(deleting)}
                />
            ) : null}
            {managing && shelf.data ? (
                <FoldersDialog
                    folders={folders}
                    counts={(id) => shelf.data!.folderCounts[id] ?? 0}
                    onClose={() => setManaging(false)}
                    onChange={(next, emptied) => {
                        shelf.replace((current) => ({ ...current, folders: next }));
                        if (!emptied) return;
                        if (cuts.folder === emptied) cut({ folder: "all" });
                        else void list.refresh();
                    }}
                />
            ) : null}
            {tagging ? (
                <TagsDialog
                    row={tagging}
                    known={[...(shelf.data?.tags ?? [])]}
                    onClose={() => setTagging(null)}
                    onSave={(tags) => {
                        const row = tagging;
                        setTagging(null);
                        if (JSON.stringify(tags) === JSON.stringify(row.tags)) return;
                        void patchRow(row, { tags }, () =>
                            setTagsAction({ automationId: row.id, tags })
                        );
                    }}
                />
            ) : null}
        </div>
    );
}
