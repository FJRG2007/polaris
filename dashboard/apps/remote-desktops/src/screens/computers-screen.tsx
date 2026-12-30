"use client";

/**
 * My computers: `/remote-desktops`. A table of the computers the reader may
 * use, searched, filtered, sorted and paged by the server so it reads the same
 * at five computers or five thousand, and growing as it is scrolled; one click
 * on a row opens it over the whole window. The header and the toolbar paint at once, the first page from
 * what this tab kept last time for the same view, refreshed behind it.
 *
 * An administrator of the app also sees every computer and its address, adds,
 * imports (from Windows Remote Desktop files) and edits them, and shares each
 * with people, teams and roles (Polaris's one share dialog). The connection log
 * is the app's second section in the rail.
 */

import Link from "next/link";
import "../lib/share-subjects";
import { unwrap, useRemoteT } from "./i18n";
import { useRouter } from "next/navigation";
import * as actions from "../actions/computers";
import { hostUi } from "@polaris/app-host/client";
import { ImportDialog } from "./import-dialog";
import { ComputerDialog } from "./computer-dialog";
import { ListEnd } from "./list-end";
import { GroupDialog } from "./group-dialog";
import { MoveDialog } from "./move-dialog";
import { DRAG_TYPE, GroupsRail } from "./groups-rail";
import * as groupActions from "../actions/groups";
import { ALL_GROUPS, MAX_BULK, groupPath, type GroupList, type GroupView } from "../model/groups";
import {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    type DragEvent,
    type MouseEvent
} from "react";
import {
    ArrowRightLeft,
    FileUp,
    FolderInput,
    LifeBuoy,
    Monitor,
    MoreHorizontal,
    Plus,
    MonitorSmartphone,
    SearchX,
    SquareTerminal,
    Trash2,
    X
} from "lucide-react";
import * as model from "../model/computers";
import {
    Button,
    Checkbox,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    PageHeader,
    SearchField,
    Select,
    Skeleton,
    SortHeader,
    nextSort,
    rowClickIntent,
    useToast,
    type TableSortDirection as SortDirection,
    useOptimisticRemove
} from "@polaris/ui";

const { ShareDialog } = hostUi.accessShareDialog;
const { TransferDialog } = hostUi.transferDialog;

const SEARCH_DELAY_MS = 250;
const DEFAULT_SORT: { order: model.ComputerSort; direction: SortDirection } = {
    order: "name",
    direction: "asc"
};

/** The pages past the first, for the view they were loaded in. */
interface MorePages {
    readonly view: string;
    readonly computers: model.ComputerCard[];
    readonly next: string | null;
}

function useDebounced<T>(value: T, delay: number): T {
    const [settled, setSettled] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setSettled(value), delay);
        return () => clearTimeout(timer);
    }, [value, delay]);
    return settled;
}

const connectHref = (computer: model.ComputerCard) => `/remote-desktops/connect/${computer.id}`;

export function ComputersScreen({
    manager: managerAtFirstPaint,
    help
}: {
    manager: boolean;
    help?: "ok" | "off" | "notHelper";
}) {
    const t = useRemoteT();
    const toast = useToast();
    const router = useRouter();
    const [confirm, confirmDialog] = hostUi.confirmDialog.useConfirm();
    const [typed, setTyped] = useState("");
    const search = useDebounced(typed.trim(), SEARCH_DELAY_MS);
    const [picked, setPicked] = useState<Omit<model.ComputerFilters, "search">>(
        model.DEFAULT_FILTERS
    );
    const [sort, setSort] = useState(DEFAULT_SORT);
    const filters = useMemo<model.ComputerFilters>(() => ({ ...picked, search }), [picked, search]);
    const view = JSON.stringify({ ...filters, sort: sort.order, direction: sort.direction });

    const load = useCallback(
        () =>
            unwrap(
                () => actions.listComputersAction({ ...JSON.parse(view), cursor: null }),
                t("errors.loadFailed")
            ).then(({ computers, manager, next }): model.ComputerPage => ({
                computers,
                manager,
                next
            })),
        [view, t]
    );
    const reading = hostUi.liveRead.useLiveRead<model.ComputerPage>({
        cacheKey: `remote-desktops:computers:${view}`,
        load
    });
    const manager = reading.data?.manager ?? managerAtFirstPaint;
    const [more, setMore] = useState<MorePages | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState<{ view: string; error: string } | null>(null);
    const extra = more?.view === view ? more : null;
    const first = reading.data?.computers ?? null;
    const computers = first
        ? [
              ...first,
              ...(extra?.computers ?? []).filter((one) => !first.some((seen) => seen.id === one.id))
          ]
        : null;
    const next = extra ? extra.next : (reading.data?.next ?? null);
    const narrowed = model.filtersActive({ ...filters, search: typed });

    const [editing, setEditing] = useState<{ id: string | null } | null>(null);
    const [sharing, setSharing] = useState<model.ComputerCard | null>(null);
    const [transferring, setTransferring] = useState<model.ComputerCard | null>(null);
    const [importing, setImporting] = useState(false);

    // Groups: the rail's list, and what is being done to a group or to a selection.
    const loadGroups = useCallback(
        () =>
            unwrap(() => groupActions.listGroupsAction(), t("errors.loadFailed")).then(
                ({ groups, ungrouped, total }): GroupList => ({ groups, ungrouped, total })
            ),
        [t]
    );
    const groupsRead = hostUi.liveRead.useLiveRead<GroupList>({
        cacheKey: "remote-desktops:groups",
        load: loadGroups
    });
    const groupList = groupsRead.data ?? null;
    const removal = useOptimisticRemove(groupList?.groups ?? [], (group) => group.id);
    const groups = removal.items;
    const [grouping, setGrouping] = useState<{
        group: GroupView | null;
        parent: GroupView | null;
    } | null>(null);
    const [transferringGroup, setTransferringGroup] = useState<GroupView | null>(null);
    const [moving, setMoving] = useState<{
        ids: string[];
        name: string;
        current: string | null;
    } | null>(null);
    const [bulkTransfer, setBulkTransfer] = useState(false);

    // The selection: by id, so it survives pages loading; cleared when the view changes.
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const anchor = useRef<string | null>(null);
    useEffect(() => {
        setSelected(new Set());
        anchor.current = null;
    }, [view]);

    const startOver = () => {
        setMore(null);
        reading.refresh();
    };

    const loadMore = async () => {
        if (!next || loadingMore) return;
        setLoadingMore(true);
        setMoreFailed(null);
        try {
            const page = await unwrap(
                () => actions.listComputersAction({ ...JSON.parse(view), cursor: next }),
                t("errors.loadFailed")
            );
            setMore({
                view,
                computers: [...(extra?.computers ?? []), ...page.computers],
                next: page.next
            });
        } catch (caught) {
            setMoreFailed({
                view,
                error: caught instanceof Error ? caught.message : t("errors.loadFailed")
            });
        } finally {
            setLoadingMore(false);
        }
    };

    /** Put these rows on screen in place of what is shown, the first page and the rest alike. */
    const show = (change: (list: model.ComputerCard[]) => model.ComputerCard[]) => {
        if (reading.data)
            reading.replace({ ...reading.data, computers: change(reading.data.computers) });
        if (extra) setMore({ ...extra, computers: change(extra.computers) });
    };

    const saved = (computer: model.ComputerCard) => {
        // An edit stays where it is; a new one belongs wherever the order puts it.
        if (computers?.some((one) => one.id === computer.id))
            show((list) => list.map((one) => (one.id === computer.id ? computer : one)));
        else startOver();
    };

    const remove = async (computer: model.ComputerCard) => {
        const ok = await confirm({
            title: t("remove.title", { name: computer.name }),
            description: t("remove.body"),
            confirmLabel: t("remove.confirm"),
            danger: true
        });
        if (!ok || !reading.data) return;
        const before = { page: reading.data, extra };
        // Optimistic: gone at once, back with the reason if the server says no.
        show((list) => list.filter((one) => one.id !== computer.id));
        try {
            await unwrap(
                () => actions.removeComputerAction({ id: computer.id }),
                t("errors.generic")
            );
        } catch (caught) {
            reading.replace(before.page);
            if (before.extra) setMore(before.extra);
            toast.show({ title: caught instanceof Error ? caught.message : t("errors.generic") });
        }
    };

    const clearFilters = () => {
        setTyped("");
        setPicked(model.DEFAULT_FILTERS);
    };

    const manageable = computers?.filter((one) => !one.guest) ?? [];
    const chosen = manageable.filter((one) => selected.has(one.id));
    const chosenIds = chosen.map((one) => one.id);
    const tooMany = chosen.length > MAX_BULK;

    const toggle = (computer: model.ComputerCard, range: boolean) => {
        const ids = manageable.map((one) => one.id);
        const from = anchor.current ? ids.indexOf(anchor.current) : -1;
        const to = ids.indexOf(computer.id);
        const on = !selected.has(computer.id);
        // Shift extends from the last one ticked to this one, the way a file list does.
        const span =
            range && from >= 0 && to >= 0
                ? ids.slice(Math.min(from, to), Math.max(from, to) + 1)
                : [computer.id];
        setSelected((before) => {
            const next = new Set(before);
            for (const id of span) {
                if (on) next.add(id);
                else next.delete(id);
            }
            return next;
        });
        anchor.current = computer.id;
    };

    const toggleAll = () => {
        const all = manageable;
        setSelected(chosen.length === all.length ? new Set() : new Set(all.map((one) => one.id)));
    };

    /** File computers in a group (null: out of every group), at once on screen and back if the server says no. */
    const moveTo = async (ids: string[], groupId: string | null) => {
        if (!reading.data) return;
        const before = { page: reading.data, extra };
        show((list) => list.map((one) => (ids.includes(one.id) ? { ...one, groupId } : one)));
        try {
            await unwrap(
                () => groupActions.moveComputersAction({ ids, groupId }),
                t("errors.generic")
            );
            toast.show({ title: t("groups.moved", { count: ids.length }) });
            groupsRead.refresh();
            // In a group's own list, a computer filed elsewhere leaves it.
            if (picked.group !== ALL_GROUPS) startOver();
        } catch (caught) {
            reading.replace(before.page);
            if (before.extra) setMore(before.extra);
            toast.show({ title: caught instanceof Error ? caught.message : t("errors.generic") });
        }
    };

    const removeChosen = async () => {
        const ids = chosenIds;
        const ok = await confirm({
            title: t("bulk.removeTitle", { count: ids.length }),
            description: t("bulk.removeBody"),
            confirmLabel: t("remove.confirm"),
            danger: true
        });
        if (!ok || !reading.data) return;
        const before = { page: reading.data, extra };
        show((list) => list.filter((one) => !ids.includes(one.id)));
        setSelected(new Set());
        try {
            await unwrap(() => groupActions.removeComputersAction({ ids }), t("errors.generic"));
            groupsRead.refresh();
        } catch (caught) {
            reading.replace(before.page);
            if (before.extra) setMore(before.extra);
            setSelected(new Set(ids));
            toast.show({ title: caught instanceof Error ? caught.message : t("errors.generic") });
        }
    };

    const removeGroup = async (group: GroupView) => {
        const ok = await confirm({
            title: t("groups.deleteTitle", { name: group.name }),
            description: t("groups.deleteBody", { count: group.count }),
            confirmLabel: t("groups.deleteConfirm"),
            danger: true
        });
        if (!ok) return;
        // The group and the ones inside it leave the rail at once.
        const gone = [group, ...groups.filter((one) => one.parentId === group.id)].map(
            (one) => one.id
        );
        // Looking at one of them: back to every computer.
        if (gone.includes(picked.group)) {
            setPicked((before) => ({ ...before, group: ALL_GROUPS }));
        }
        void removal.remove(
            gone,
            () =>
                unwrap(
                    () => groupActions.deleteGroupAction({ id: group.id }),
                    t("errors.generic")
                ).catch((caught: unknown) => ({
                    error: caught instanceof Error ? caught.message : t("errors.generic")
                })),
            {
                onRemoved: () => {
                    groupsRead.refresh();
                    startOver();
                }
            }
        );
    };

    /** A group changed hands (or was made): the rail and the list read again. */
    const groupsChanged = () => {
        groupsRead.refresh();
        startOver();
    };

    const dragRow = (event: DragEvent, computer: model.ComputerCard) => {
        // Dragging a ticked row takes the whole selection with it; any other row goes alone.
        const ids = selected.has(computer.id) ? chosenIds : [computer.id];
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
        event.dataTransfer.effectAllowed = "move";
    };

    const pick =
        <K extends keyof typeof picked>(key: K) =>
        (value: string) =>
            setPicked((before) => ({ ...before, [key]: value }) as typeof before);

    const openFromRow = (event: MouseEvent, computer: model.ComputerCard) => {
        // Listed by a role that sees every computer without opening them: the row says why.
        if (computer.connectable === false) return;
        const intent = rowClickIntent({
            target: event.target instanceof Element ? event.target : null,
            button: event.button,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            selection: window.getSelection()?.toString() ?? ""
        });
        if (intent === "open") router.push(connectHref(computer));
        else if (intent === "new-tab") window.open(connectHref(computer), "_blank", "noopener");
    };

    const addButtons = (
        <>
            <Button variant="outline" size="sm" onClick={() => setImporting(true)}>
                <FileUp className="size-4 shrink-0" aria-hidden />
                {t("actions.import")}
            </Button>
            <Button size="sm" onClick={() => setEditing({ id: null })}>
                <Plus className="size-4 shrink-0" aria-hidden />
                {t("actions.add")}
            </Button>
        </>
    );

    const unattendedButton = (
        <Button asChild variant="outline" size="sm">
            <Link href="/remote-desktops/unattended">
                <MonitorSmartphone className="size-4 shrink-0" aria-hidden />
                {t("unattended.title")}
            </Link>
        </Button>
    );

    // Offered to everybody who has the app: who cannot is told why rather than left guessing.
    const helpButton =
        help === undefined ? null : help === "ok" ? (
            <Button asChild variant="outline" size="sm">
                <Link href="/remote-desktops/help">
                    <LifeBuoy className="size-4 shrink-0" aria-hidden />
                    {t("help.title")}
                </Link>
            </Button>
        ) : (
            <Button
                variant="outline"
                size="sm"
                aria-disabled
                title={t(help === "off" ? "support.errors.off" : "support.errors.notHelper")}
            >
                <LifeBuoy className="size-4 shrink-0" aria-hidden />
                {t("help.title")}
            </Button>
        );

    // Nothing here at all, and nothing narrowing it: the first-run screen, not a table.
    const nothingYet = computers !== null && computers.length === 0 && !narrowed && !reading.error;

    return (
        <div className="flex w-full min-w-0 flex-col">
            <PageHeader
                title={t("title")}
                description={manager ? t("manageDescription") : t("description")}
                actions={
                    <div className="flex flex-wrap gap-2">
                        {unattendedButton}
                        {helpButton}
                        {manager ? addButtons : null}
                    </div>
                }
            />
            {computers === null && reading.error ? (
                <EmptyState
                    icon={<Monitor className="size-5" aria-hidden />}
                    title={reading.error}
                    action={<Button onClick={startOver}>{t("actions.retry")}</Button>}
                />
            ) : nothingYet ? (
                <EmptyState
                    icon={<Monitor className="size-5" aria-hidden />}
                    title={t("empty.title")}
                    description={manager ? t("empty.manageBody") : t("empty.body")}
                    action={
                        manager ? (
                            <div className="flex flex-wrap justify-center gap-2">{addButtons}</div>
                        ) : undefined
                    }
                />
            ) : (
                <div className="flex min-w-0 flex-col gap-4 lg:flex-row">
                    {manager || groups.length > 0 || groupList === null ? (
                        <GroupsRail
                            list={groupList && { ...groupList, groups }}
                            selected={picked.group}
                            manager={manager}
                            onSelect={(group) => setPicked((before) => ({ ...before, group }))}
                            onCreate={(parent) => setGrouping({ group: null, parent })}
                            onRename={(group) => setGrouping({ group, parent: null })}
                            onTransfer={setTransferringGroup}
                            onDelete={(group) => void removeGroup(group)}
                            onDropComputers={(groupId, ids) => void moveTo(ids, groupId)}
                        />
                    ) : null}
                    <div className="flex min-w-0 flex-1 flex-col gap-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <SearchField
                                wrapperClassName="grow basis-full sm:basis-64"
                                value={typed}
                                onChange={(event) => setTyped(event.target.value)}
                                placeholder={manager ? t("search.manage") : t("search.use")}
                                aria-label={manager ? t("search.manage") : t("search.use")}
                            />
                            <Select
                                className="w-full sm:w-44"
                                value={picked.protocol}
                                onValueChange={pick("protocol")}
                                aria-label={t("table.protocol")}
                                options={[
                                    {
                                        value: model.ALL_PROTOCOLS,
                                        label: t("filters.allProtocols")
                                    },
                                    ...model.PROTOCOLS.map((value) => ({
                                        value,
                                        label: t(`protocol.${value}`)
                                    }))
                                ]}
                            />
                            <Select
                                className="w-full sm:w-40"
                                value={picked.used}
                                onValueChange={pick("used")}
                                aria-label={t("table.lastUsed")}
                                options={model.USE_FILTERS.map((value) => ({
                                    value,
                                    label: t(`filters.used.${value}`)
                                }))}
                            />
                            <Select
                                className="w-full sm:w-48"
                                value={picked.signIn}
                                onValueChange={pick("signIn")}
                                aria-label={t("filters.signIn.label")}
                                options={model.SIGN_IN_FILTERS.map((value) => ({
                                    value,
                                    label: t(`filters.signIn.${value}`)
                                }))}
                            />
                            {manager ? (
                                <Select
                                    className="w-full sm:w-44"
                                    value={picked.access}
                                    onValueChange={pick("access")}
                                    aria-label={t("filters.access.label")}
                                    options={model.ACCESS_FILTERS.map((value) => ({
                                        value,
                                        label: t(`filters.access.${value}`)
                                    }))}
                                />
                            ) : null}
                            {narrowed ? (
                                <Button variant="ghost" size="sm" onClick={clearFilters}>
                                    {t("filters.clear")}
                                </Button>
                            ) : null}
                        </div>
                        {chosen.length > 0 ? (
                            <div
                                className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface/60 px-3 py-2"
                                role="toolbar"
                                aria-label={t("bulk.label")}
                            >
                                <span className="me-auto min-w-0 text-sm font-medium">
                                    {t("bulk.selected", { count: chosen.length })}
                                </span>
                                {tooMany ? (
                                    <span className="text-xs text-muted-foreground">
                                        {t("bulk.tooMany", { max: MAX_BULK })}
                                    </span>
                                ) : null}
                                <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={tooMany}
                                    onClick={() =>
                                        setMoving({
                                            ids: chosenIds,
                                            name: t("bulk.name", { count: chosen.length }),
                                            current: null
                                        })
                                    }
                                >
                                    <FolderInput className="size-4 shrink-0" aria-hidden />
                                    {t("groups.moveToGroup")}
                                </Button>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={tooMany}
                                    onClick={() => setBulkTransfer(true)}
                                >
                                    <ArrowRightLeft className="size-4 shrink-0" aria-hidden />
                                    {t("actions.transfer")}
                                </Button>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={tooMany}
                                    onClick={() => void removeChosen()}
                                >
                                    <Trash2 className="size-4 shrink-0" aria-hidden />
                                    {t("actions.remove")}
                                </Button>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setSelected(new Set())}
                                    aria-label={t("bulk.clear")}
                                    title={t("bulk.clear")}
                                >
                                    <X className="size-4 shrink-0" aria-hidden />
                                </Button>
                            </div>
                        ) : null}
                        {computers !== null && computers.length === 0 ? (
                            <EmptyState
                                icon={<SearchX className="size-5" aria-hidden />}
                                title={t("noResults.title")}
                                description={t("noResults.body")}
                                action={
                                    <Button variant="outline" onClick={clearFilters}>
                                        {t("filters.clear")}
                                    </Button>
                                }
                            />
                        ) : (
                            <div className="overflow-x-auto overscroll-x-contain rounded-lg border border-border">
                                <table
                                    className="w-full text-sm"
                                    aria-label={t("title")}
                                    aria-busy={computers === null}
                                >
                                    <thead className="bg-surface/60 text-start text-xs text-muted-foreground">
                                        <tr>
                                            {manager ? (
                                                <th scope="col" className="w-0 px-3 py-2">
                                                    <Checkbox
                                                        checked={
                                                            manageable.length > 0 &&
                                                            chosen.length === manageable.length
                                                        }
                                                        indeterminate={
                                                            chosen.length > 0 &&
                                                            chosen.length < manageable.length
                                                        }
                                                        onChange={toggleAll}
                                                        disabled={computers === null}
                                                        aria-label={t("bulk.all")}
                                                    />
                                                </th>
                                            ) : null}
                                            <SortHeader
                                                className="w-full max-w-0"
                                                label={t("table.name")}
                                                order="name"
                                                sort={sort}
                                                onSort={(order) =>
                                                    setSort((before) => nextSort(before, order))
                                                }
                                            />
                                            <SortHeader
                                                className="hidden md:table-cell"
                                                label={t("table.protocol")}
                                                order="protocol"
                                                sort={sort}
                                                onSort={(order) =>
                                                    setSort((before) => nextSort(before, order))
                                                }
                                            />
                                            {manager ? (
                                                <SortHeader
                                                    className="hidden lg:table-cell"
                                                    label={t("table.address")}
                                                    order="address"
                                                    sort={sort}
                                                    onSort={(order) =>
                                                        setSort((before) => nextSort(before, order))
                                                    }
                                                />
                                            ) : null}
                                            <SortHeader
                                                className="hidden sm:table-cell"
                                                label={t("table.lastUsed")}
                                                order="lastUsed"
                                                sort={sort}
                                                onSort={(order) =>
                                                    setSort((before) =>
                                                        nextSort(before, order, "desc")
                                                    )
                                                }
                                            />
                                            <th scope="col" className="w-0 px-1 py-2">
                                                <span className="sr-only">
                                                    {t("table.actions")}
                                                </span>
                                            </th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {computers === null
                                            ? Array.from({ length: 6 }, (_, index) => (
                                                  <tr
                                                      key={index}
                                                      className="border-t border-border"
                                                  >
                                                      {manager ? (
                                                          <td className="px-3 py-2.5" />
                                                      ) : null}
                                                      <td className="w-full max-w-0 px-3 py-2.5">
                                                          <Skeleton className="h-4 w-48 max-w-full" />
                                                      </td>
                                                      <td className="hidden px-3 py-2.5 md:table-cell">
                                                          <Skeleton className="h-4 w-24" />
                                                      </td>
                                                      {manager ? (
                                                          <td className="hidden px-3 py-2.5 lg:table-cell">
                                                              <Skeleton className="h-4 w-28" />
                                                          </td>
                                                      ) : null}
                                                      <td className="hidden px-3 py-2.5 sm:table-cell">
                                                          <Skeleton className="h-4 w-20" />
                                                      </td>
                                                      <td className="px-1 py-1" />
                                                  </tr>
                                              ))
                                            : computers.map((computer) => (
                                                  <ComputerRow
                                                      key={computer.id}
                                                      computer={computer}
                                                      manager={manager}
                                                      picked={selected.has(computer.id)}
                                                      group={
                                                          picked.group === ALL_GROUPS
                                                              ? groupPath(groups, computer.groupId)
                                                              : ""
                                                      }
                                                      onToggle={(range) => toggle(computer, range)}
                                                      onDrag={(event) => dragRow(event, computer)}
                                                      onMove={() =>
                                                          setMoving({
                                                              ids: [computer.id],
                                                              name: computer.name,
                                                              current: computer.groupId
                                                          })
                                                      }
                                                      onOpen={openFromRow}
                                                      onEdit={() => setEditing({ id: computer.id })}
                                                      onShare={() => setSharing(computer)}
                                                      onTransfer={() => setTransferring(computer)}
                                                      onRemove={() => void remove(computer)}
                                                  />
                                              ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        {computers !== null && computers.length > 0 ? (
                            <ListEnd
                                hasMore={next !== null}
                                loading={loadingMore}
                                failed={moreFailed?.view === view ? moreFailed.error : null}
                                onMore={() => void loadMore()}
                                retryLabel={t("actions.retry")}
                            />
                        ) : null}
                    </div>
                </div>
            )}
            {editing ? (
                <ComputerDialog
                    computerId={editing.id}
                    onOpenChange={(open) => !open && setEditing(null)}
                    onSaved={(computer) => {
                        saved(computer);
                        setEditing(null);
                    }}
                />
            ) : null}
            {importing ? (
                <ImportDialog
                    onOpenChange={(open) => !open && setImporting(false)}
                    onImported={startOver}
                />
            ) : null}
            {sharing ? (
                <ShareDialog
                    open
                    onOpenChange={(open: boolean) => !open && setSharing(null)}
                    subject={model.COMPUTER_SUBJECT}
                    subjectId={sharing.id}
                    name={sharing.name}
                />
            ) : null}
            {transferring ? (
                <TransferDialog
                    open
                    onOpenChange={(open: boolean) => !open && setTransferring(null)}
                    kind="computer"
                    id={transferring.id}
                    name={transferring.name}
                    onDone={startOver}
                />
            ) : null}
            {grouping ? (
                <GroupDialog
                    group={grouping.group}
                    parent={grouping.parent}
                    onOpenChange={(open) => !open && setGrouping(null)}
                    onSaved={() => {
                        setGrouping(null);
                        groupsRead.refresh();
                    }}
                />
            ) : null}
            {moving ? (
                <MoveDialog
                    ids={moving.ids}
                    name={moving.name}
                    groups={groups}
                    current={moving.current}
                    onOpenChange={(open) => !open && setMoving(null)}
                    onMoved={(groupId) => {
                        const ids = moving.ids;
                        setMoving(null);
                        setSelected(new Set());
                        show((list) =>
                            list.map((one) => (ids.includes(one.id) ? { ...one, groupId } : one))
                        );
                        groupsChanged();
                    }}
                />
            ) : null}
            {transferringGroup ? (
                <TransferDialog
                    open
                    onOpenChange={(open: boolean) => !open && setTransferringGroup(null)}
                    kind="group"
                    id={transferringGroup.id}
                    name={transferringGroup.name}
                    onDone={() => {
                        // It is no longer on this shelf: leave its list if that is the one open.
                        if (
                            picked.group === transferringGroup.id ||
                            groups.some(
                                (one) =>
                                    one.id === picked.group && one.parentId === transferringGroup.id
                            )
                        ) {
                            setPicked((before) => ({ ...before, group: ALL_GROUPS }));
                        }
                        groupsChanged();
                    }}
                />
            ) : null}
            {bulkTransfer && chosen.length > 0 ? (
                <TransferDialog
                    open
                    onOpenChange={(open: boolean) => !open && setBulkTransfer(false)}
                    kind="computer"
                    id={chosen[0]!.id}
                    ids={chosenIds}
                    name={t("bulk.name", { count: chosen.length })}
                    onDone={() => {
                        setSelected(new Set());
                        groupsChanged();
                    }}
                />
            ) : null}
            {confirmDialog}
        </div>
    );
}

function ComputerRow({
    computer,
    manager,
    picked,
    group,
    onToggle,
    onDrag,
    onMove,
    onOpen,
    onEdit,
    onShare,
    onTransfer,
    onRemove
}: {
    computer: model.ComputerCard;
    manager: boolean;
    picked: boolean;
    /** Where it is filed, shown when the list is not already one group's. */
    group: string;
    onToggle: (range: boolean) => void;
    onDrag: (event: DragEvent) => void;
    onMove: () => void;
    onOpen: (event: MouseEvent, computer: model.ComputerCard) => void;
    onEdit: () => void;
    onShare: () => void;
    onTransfer: () => void;
    onRemove: () => void;
}) {
    const t = useRemoteT();
    const lastUsed = computer.lastUsedAt ? (
        <hostUi.relativeTime.RelativeTime iso={computer.lastUsedAt} />
    ) : (
        t("card.neverUsed")
    );
    const notes = [
        group,
        computer.description,
        computer.storedSignIn ? "" : t("card.ownSignIn"),
        computer.via ? t("card.via", { name: computer.via.name }) : ""
    ]
        .filter(Boolean)
        .join(" · ");
    const unreachable =
        computer.reach && computer.reach !== "reachable" ? t(`reach.short.${computer.reach}`) : "";
    const viewOnly = computer.connectable === false;
    const manages = manager && !computer.guest;
    return (
        <tr
            className={`${viewOnly ? "" : "cursor-pointer"} border-t border-border hover:bg-card-hover ${picked ? "bg-card-hover" : ""}`}
            draggable={manages}
            onDragStart={manages ? onDrag : undefined}
            onClick={(event) => onOpen(event, computer)}
        >
            {manager ? (
                <td className="w-0 px-3 py-2" onClick={(event) => event.stopPropagation()}>
                    {manages ? (
                        <Checkbox
                            checked={picked}
                            aria-label={t("bulk.pick", { name: computer.name })}
                            onChange={(event) =>
                                onToggle(
                                    "shiftKey" in event.nativeEvent &&
                                        event.nativeEvent.shiftKey === true
                                )
                            }
                        />
                    ) : null}
                </td>
            ) : null}
            <td className="w-full max-w-0 px-3 py-2">
                <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
                        {computer.protocol === "ssh" ? (
                            <SquareTerminal className="size-4 shrink-0" aria-hidden />
                        ) : (
                            <Monitor className="size-4 shrink-0" aria-hidden />
                        )}
                    </span>
                    <div className="flex min-w-0 flex-col">
                        {viewOnly ? (
                            <span className="truncate font-medium" title={computer.name}>
                                {computer.name}
                            </span>
                        ) : (
                            <Link
                                href={connectHref(computer)}
                                className="truncate font-medium hover:underline"
                                title={computer.name}
                            >
                                {computer.name}
                            </Link>
                        )}
                        {viewOnly ? (
                            <span
                                className="truncate text-xs text-muted-foreground"
                                title={t("card.viewOnly")}
                            >
                                {t("card.viewOnly")}
                            </span>
                        ) : null}
                        {notes ? (
                            <span className="truncate text-xs text-muted-foreground" title={notes}>
                                {notes}
                            </span>
                        ) : null}
                        {unreachable ? (
                            <span className="truncate text-xs text-warning" title={unreachable}>
                                {unreachable}
                            </span>
                        ) : null}
                        {/* Where the columns are folded away, what they said, under the name. */}
                        <span className="truncate text-xs text-muted-foreground sm:hidden">
                            {t(`protocol.${computer.protocol}`)}
                            {" · "}
                            {lastUsed}
                        </span>
                    </div>
                </div>
            </td>
            <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground md:table-cell">
                {t(`protocol.${computer.protocol}`)}
            </td>
            {manager ? (
                <td className="hidden max-w-[16rem] px-3 py-2 lg:table-cell">
                    {computer.address ? (
                        <span className="block truncate font-mono text-xs" title={computer.address}>
                            {computer.address}
                        </span>
                    ) : (
                        <span className="text-muted-foreground" aria-hidden>
                            -
                        </span>
                    )}
                </td>
            ) : null}
            <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground sm:table-cell">
                {lastUsed}
            </td>
            <td className="px-1 py-1 text-end">
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="sm"
                            aria-label={t("actions.more", { name: computer.name })}
                        >
                            <MoreHorizontal className="size-4 shrink-0" aria-hidden />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        {viewOnly ? (
                            <DropdownMenuItem disabled title={t("card.viewOnly")}>
                                {t("actions.connect")}
                            </DropdownMenuItem>
                        ) : (
                            <DropdownMenuItem asChild>
                                <Link href={connectHref(computer)}>{t("actions.connect")}</Link>
                            </DropdownMenuItem>
                        )}
                        {manages ? (
                            <>
                                <DropdownMenuItem onSelect={onEdit}>
                                    {t("actions.edit")}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={onMove}>
                                    {t("groups.moveToGroup")}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={onShare}>
                                    {t("actions.share")}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={onTransfer}>
                                    {t("actions.transfer")}
                                </DropdownMenuItem>
                                <DropdownMenuItem variant="danger" onSelect={onRemove}>
                                    {t("actions.remove")}
                                </DropdownMenuItem>
                            </>
                        ) : null}
                    </DropdownMenuContent>
                </DropdownMenu>
            </td>
        </tr>
    );
}
