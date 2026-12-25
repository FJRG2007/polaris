"use client";

/**
 * The workhorse screen: one list, seen five ways.
 *
 * The server sends the tasks once; everything after that - filtering, grouping,
 * sorting, switching between List, Board, Table, Calendar and Gantt - happens
 * here against the same @polaris/core engine the server would have used. That is
 * what makes changing the grouping instant instead of a round trip, and it is
 * why a saved view is settings rather than a query somebody has to keep in step.
 *
 * Writes are optimistic where the result is obvious (a drag, a tick) and plain
 * where it is not. A refused write reloads the list rather than leaving the
 * screen showing something that did not happen.
 */

import * as actions from "./actions";
import * as core from "@polaris/core";
import { FilterBar } from "./filter-bar";
import { TaskPanel } from "./task-panel";
import { BoardView } from "./views/board";
import { useRouter, useSearchParams } from "next/navigation";
import { usePhone } from "@/components/use-phone";
import { commandsFor } from "./views/task-actions";
import { PhoneAddButton, PhoneTaskList } from "./phone/phone-list";
import { runAction } from "@/lib/run-action";
import { useTaskWrites, writeTask, TASK_CREATE, TASK_MOVE, TASK_UPDATE } from "./offline-writes";
import { withQueuedWrites } from "./offline-rows";
import { TaskWritesContext, TaskWritesNotice } from "./task-write-mark";
import { GanttView } from "./views/schedule";
import { CalendarView } from "./views/calendar";
import { keyboardIsBusy } from "@/lib/keyboard";
import { readTaskClipboard, writeTaskClipboard } from "./clipboard";
import { useStableOrder } from "./stable-order";
import { ListView, TableView } from "./views/rows";
import { TaskCreateDialog } from "./task-create-dialog";
import { affected, undoSteps } from "./bulk-edits";
import { BarButton, SelectionBar } from "./selection-bar";
import { HandSelectionDialog, useHandoffGate } from "./hand-to-agent";
import { downloadCsv, tasksToCsv } from "./export-csv";
import { AssigneePicker, dayZone, PriorityPicker, StatusPicker } from "./pickers";
import type { SavedView } from "@/lib/tasks/view-service";
import { useDisplayFormat } from "@/components/display-format";
import { nestSubtasks, useOpenParents, type SubtaskView } from "./views/subtasks";
import {
    holdSelection,
    quickCreatePlacement,
    shortfallMessage,
    type QuickCreateExtra
} from "./views/shared";
import { groupLabel, optionLabel } from "./option-label";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { bulkOverlay, taskOverlay, useLatest } from "./optimistic";
import { useEffect, useMemo, useState, useTransition } from "react";
import { toFacts, type SpaceContext, type TaskRow } from "@/lib/tasks/facts";
import { searchItems, type SearchField } from "@polaris/core/search-text";
import { settleTagIds, useTagCreation, withCreatedTags } from "./tag-creation";
import { DialogTitle, DialogHeader, DialogDescription, DialogContent, Dialog,
    Button,
    Checkbox,
    ConfirmDeleteDialog,
    EmptyState,
    SegmentedControl,
    Select,
    cn,
    useShortcuts,
    useToast
} from "@polaris/ui";
import { readViewPreferences, viewScopeKey, writeViewPreferences } from "./view-preferences";
import {
    Archive,
    ArrowDownWideNarrow,
    Bot,
    ArrowUpNarrowWide,
    CalendarDays,
    CircleDot,
    FileSpreadsheet,
    Flag,
    GanttChart,
    LayoutList,
    Plus,
    Rows3,
    Search,
    Table2,
    Trash2,
    Undo2,
    UserPlus,
    X,
    SlidersHorizontal
} from "lucide-react";
import type {
    BulkVerb,
    SelectMode,
    TaskBulkEdit,
    TaskEdit,
    TaskListRef,
    ViewProps
} from "./views/shared";

/**
 * What a screen opens on when nothing has said otherwise.
 *
 * Priority rather than manual order, because manual order only means something
 * once somebody has dragged a card: on a list nobody has arranged by hand it is
 * creation order wearing another name, which puts the most urgent work wherever
 * it happened to be typed. Held at module scope so restoring it is a no-op React
 * can skip rather than another render.
 */
const DEFAULT_SORT: core.TaskSort = { field: "priority", direction: "asc" };

/**
 * What the search box reads of a task: its name first, which is the only place
 * a typo is forgiven, then its reference, its description and its tags. Every
 * word typed has to be in one of them - a word in no task finds no task.
 */
const TASK_SEARCH_FIELDS: readonly SearchField<TaskRow>[] = [
    { text: (task) => task.name, weight: 3 },
    { text: (task) => task.reference, weight: 2 },
    { text: (task) => task.description, weight: 1 },
    { text: (task) => task.tags.map((tag) => tag.name), weight: 1 }
];

const VIEW_ICONS: Record<core.TaskViewType, typeof LayoutList> = {
    list: LayoutList,
    board: Rows3,
    table: Table2,
    calendar: CalendarDays,
    gantt: GanttChart
};

export interface ListScreenProps {
    /** The list being shown, or null for a cross-list view (a space, a sprint). */
    readonly listId: string | null;
    readonly title: string;
    readonly subtitle?: string;
    readonly tasks: readonly TaskRow[];
    readonly savedViews: readonly SavedView[];
    readonly context: SpaceContext;
    /** Every list in reach, so a task can be moved into one of its own space. */
    readonly lists: readonly TaskListRef[];
    /** Where a quick-add goes when the screen spans several lists. */
    readonly defaultListId: string | null;
    /** Opened straight away, for a deep link to one task. */
    readonly initialTaskId?: string | null;
    /** Applied instead of the saved view's own filter, for a link that arrives
     *  already narrowed - one person's work, say. It is an ordinary filter once
     *  the screen has it, so the bar can widen or clear it. */
    readonly initialFilter?: core.TaskFilter;
}

export function ListScreen({
    listId,
    title,
    subtitle,
    tasks,
    savedViews,
    context: space,
    lists,
    defaultListId,
    initialTaskId = null,
    initialFilter
}: ListScreenProps) {
    const router = useRouter();
    const toast = useToast();
    const format = useDisplayFormat();
    const t = useTranslations("tasksViews");
    const tt = useTranslations("tasks");
    const [, startRefresh] = useTransition();

    // A private view is one person's own way of looking at this list, so it is
    // the one they open on; a shared view is the list's, and is what everybody
    // else gets. That is also where anything this screen saves for them goes -
    // reshaping what the rest of the team sees is not a thing a drag should do.
    const ownView = savedViews.find((view) => view.ownerId === space.currentUserId && !view.shared);
    const initial = ownView ?? savedViews[0];
    const [viewType, setViewType] = useState<core.TaskViewType>(initial?.type ?? "board");
    const [groupBy, setGroupBy] = useState<core.TaskGroupField>(initial?.groupBy ?? "status");
    const [sort, setSort] = useState<core.TaskSort>(initial?.sort ?? DEFAULT_SORT);
    const [filter, setFilter] = useState<core.TaskFilter>(
        initialFilter ?? initial?.filter ?? core.EMPTY_FILTER
    );
    const [showClosed, setShowClosed] = useState(initial?.showClosed ?? false);
    // Subtasks sit under their parent behind a closed caret until somebody asks
    // for otherwise; "separate" is the opt-in that lists them as tasks of their own.
    const [subtaskMode, setSubtaskMode] = useState<core.TaskSubtaskMode>("collapsed");
    const openParents = useOpenParents(subtaskMode);
    // Not remembered anywhere: a half-typed name is a question somebody asked
    // once, and a screen that reopened still narrowed to it looks empty for no
    // reason anybody could see.
    const [search, setSearch] = useState("");
    const [openTaskId, setOpenTaskId] = useState<string | null>(initialTaskId);
    const phone = usePhone();
    const [viewSheet, setViewSheet] = useState(false);
    // The phone's Search tab lands here with the box already asked for.
    const params = useSearchParams();
    const findAsked = params.get("find") === "1";
    const addAsked = params.get("add") === "1";
    // The create dialog, and what was already known when it was asked for.
    const [creating, setCreating] = useState<{ name: string; dueDate: string | null } | null>(null);
    const [deleting, setDeleting] = useState<readonly TaskRow[]>([]);
    // The selection being handed to agents, held apart from the live selection
    // so a row that scrolls away mid-dialog is still in it.
    const [handing, setHanding] = useState<readonly TaskRow[]>([]);
    const handoff = useHandoffGate();
    const [selection, setSelection] = useState<ReadonlySet<string>>(new Set());
    // The task a shift-click reaches back to: the last one clicked on its own.
    const [anchor, setAnchor] = useState<string | null>(null);
    const [error, setError] = useState("");

    // A tag created from a row's picker or its menu goes on the task at once, so
    // this screen has to be able to name it before the reload brings it back -
    // see `useTagCreation`. Everything below reads the space through `context`,
    // which is the one the server sent with those tags folded in.
    const tagBook = useTagCreation(space.spaceId, space.tags);
    const context = useMemo<SpaceContext>(
        () => ({ ...space, tags: tagBook.tags }),
        [space, tagBook.tags]
    );
    // Read at the moment an edit is applied rather than when the menu that applies
    // it was drawn, so a tag created from that menu resolves - see `useLatest`.
    const directory = useLatest(context);

    // Optimistic overlay: what a drag or a tick changed before the server said so.
    const [pending, setPending] = useState<Record<string, Partial<TaskRow>>>({});

    /**
     * How this reader left this screen, read back out of their own browser.
     *
     * After mount rather than during render: the server has no localStorage, and
     * a first paint that disagreed with what it rendered would be a hydration
     * mismatch rather than a preference. So the screen paints on the saved view -
     * which for a list is usually the same arrangement anyway - and settles onto
     * this reader's a moment later.
     *
     * It runs again whenever the screen changes, because moving between two
     * lists reuses this component, and a list nobody has arranged should open on
     * its own saved view rather than inheriting the last one's sort. A link that
     * arrives already narrowed - one person's work - says what to show, and what
     * was left here last time does not get to widen it.
     */
    const scope = viewScopeKey(listId, context.spaceId);
    const [restored, setRestored] = useState<string | null>(null);

    useEffect(() => {
        const stored = readViewPreferences(scope);
        setViewType(stored?.type ?? initial?.type ?? "board");
        setGroupBy(stored?.groupBy ?? initial?.groupBy ?? "status");
        setSort(stored?.sort ?? initial?.sort ?? DEFAULT_SORT);
        setShowClosed(stored?.showClosed ?? initial?.showClosed ?? false);
        setSubtaskMode(stored?.subtasks ?? "collapsed");
        setFilter(initialFilter ?? stored?.filter ?? initial?.filter ?? core.EMPTY_FILTER);
        setRestored(scope);
        // The saved view and the incoming filter belong to the screen, so they
        // are already current whenever the screen changes; watching their
        // identities as well would re-read storage on every reload instead.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scope]);

    /**
     * Remember it, now rather than on the way out: a tab that is closed, or a
     * link followed away from, never gets the chance to save on leaving.
     *
     * Held back until this screen's own preferences have been read, or the
     * commit that moves between two lists would write the list being left behind
     * over the one being opened.
     */
    useEffect(() => {
        if (restored !== scope) return;
        writeViewPreferences(scope, {
            type: viewType,
            groupBy,
            sort,
            filter,
            showClosed,
            subtasks: subtaskMode
        });
    }, [restored, scope, viewType, groupBy, sort, filter, showClosed, subtaskMode]);

    // What this device wrote and has not sent yet - kept across a reload or a
    // night offline - is drawn over what the server sent, and the overlay of
    // writes in flight over that.
    const taskWrites = useTaskWrites(() => refresh());
    const rows = useMemo(
        () =>
            withQueuedWrites(tasks, taskWrites.entries, context, lists, listId).map((task) => ({
                ...task,
                ...pending[task.id]
            })),
        [tasks, taskWrites.entries, context, lists, listId, pending]
    );

    /**
     * Go and get what the server now has, and drop the overlay that was standing
     * in for it.
     *
     * `settled` names the tasks the write covered; without it the whole overlay
     * goes, which is what a reload after something structural wants. Naming them
     * matters wherever a row was painted optimistically: two tasks ticked in
     * quick succession share one overlay, and clearing all of it on the first
     * reload flickers the second row back to what it was until its own lands.
     */
    const refresh = (settled?: readonly string[]) =>
        startRefresh(() => {
            setPending((current) => {
                if (!settled) return {};
                const next = { ...current };
                for (const id of settled) delete next[id];
                return next;
            });
            router.refresh();
        });

    // By column, not by row: on a screen spanning several spaces the same status
    // exists once per space, and sorting by its own position would interleave
    // "Done" from one space with "In progress" from another.
    const statusOrder = useMemo(() => core.statusColumnOrder(context.statuses), [context.statuses]);

    // The engine reasons in facts (real Dates); the screen renders rows (ISO
    // strings). Rather than convert back and forth, the facts are derived once
    // and the row is looked back up by id wherever one is drawn.
    const rowById = useMemo(() => new Map(rows.map((task) => [task.id, task])), [rows]);

    const needle = search.trim();

    const hidesClosed = core.hidesClosedWork(groupBy, showClosed);

    const sortedFacts = useMemo(() => {
        const now = new Date();
        const working = rows
            .filter((task) => !hidesClosed || task.statusType !== "closed")
            .map(toFacts)
            .filter((facts) =>
                core.matchesFilter(
                    facts,
                    filter,
                    now,
                    format.weekStartsOn,
                    dayZone(format.preferences)
                )
            );
        const sorted = core.sortTasks(working, sort, statusOrder);
        if (!needle) return sorted;
        // Searched in the screen's own order, so the tasks that matched equally
        // well keep the sort somebody chose; the rows rather than the facts, so
        // the text each one was read as is remembered between keystrokes.
        const byId = new Map(sorted.map((facts) => [facts.id, facts]));
        const candidates = sorted
            .map((facts) => rowById.get(facts.id))
            .filter((task): task is TaskRow => task !== undefined);
        return searchItems(candidates, needle, TASK_SEARCH_FIELDS).flatMap((task) => {
            const facts = byId.get(task.id);
            return facts ? [facts] : [];
        });
    }, [rows, rowById, needle, filter, hidesClosed, sort, statusOrder, format.weekStartsOn]);

    const searchFindsAny = useMemo(
        () => !needle || searchItems(rows, needle, TASK_SEARCH_FIELDS, { limit: 1 }).length > 0,
        [rows, needle]
    );

    /**
     * What the reader asked to see, as opposed to what the data happens to be.
     *
     * The engine sorts; this screen then holds that arrangement until one of
     * these changes, so raising a task's priority does not tear the row out from
     * under the pointer of whoever is triaging. The screen belongs in the key
     * because a soft navigation between two lists reuses the component, and the
     * needle because a search is ranked rather than sorted - carrying the old
     * positions into it would put the best match wherever it used to be.
     */
    const arrangement = `${listId ?? ""}|${sort.field}|${sort.direction}|${needle}`;
    const { items: visibleFacts, arrange, settle } = useStableOrder(sortedFacts, arrangement);

    const visible = useMemo(
        () =>
            visibleFacts
                .map((facts) => rowById.get(facts.id))
                .filter((task): task is TaskRow => task !== undefined),
        [visibleFacts, rowById]
    );

    // The ids a group can be named after, so a heading core made up itself is
    // told apart from a status, person, tag or list somebody named.
    const namedGroups = useMemo(
        () =>
            new Set([
                ...context.statuses.map((status) => status.id),
                ...context.people.map((person) => person.id),
                ...context.tags.map((tag) => tag.id),
                ...lists.map((list) => list.id)
            ]),
        [context.statuses, context.people, context.tags, lists]
    );

    const groups = useMemo<ViewProps["groups"]>(
        () =>
            core
                .groupTasks(
                    visibleFacts,
                    groupBy,
                    {
                        statuses: context.statuses,
                        people: context.people.map((person) => ({
                            id: person.id,
                            name: person.name
                        })),
                        tags: context.tags,
                        lists
                    },
                    new Date(),
                    format.weekStartsOn
                )
                .map((group) => ({
                    ...group,
                    label: groupLabel(tt, groupBy, group, (key) => namedGroups.has(key)),
                    tasks: group.tasks
                        .map((facts) => rowById.get(facts.id))
                        .filter((task): task is TaskRow => task !== undefined)
                })),
        [
            visibleFacts,
            rowById,
            groupBy,
            context.statuses,
            context.people,
            context.tags,
            lists,
            format.weekStartsOn,
            namedGroups,
            tt
        ]
    );

    /**
     * A change made from a row, applied here before it is sent.
     *
     * The overlay carries the resolved shape a row renders - a status id is no
     * use to a cell that draws a color - so the screen repaints on the click
     * rather than on the round trip. A refused write reloads and the overlay
     * goes with it.
     */
    const editTask = async (task: TaskRow, change: TaskEdit) => {
        setPending((current) => ({
            ...current,
            [task.id]: {
                ...current[task.id],
                ...taskOverlay(change, withCreatedTags(directory.current))
            }
        }));

        // A tag created a moment ago is still carrying this browser's own id, and
        // the write is where it has to be a real one.
        const written = change.tagIds
            ? { ...change, tagIds: await settleTagIds(change.tagIds) }
            : change;
        const result = await writeTask(TASK_UPDATE, { taskId: task.id, ...written }, setError);
        if (result?.error) setError(result.error);
        // Kept on this device: the row stays as drawn, and is fetched when it is sent.
        if (!result?.queued) refresh([task.id]);
    };

    const duplicateTask = async (task: TaskRow) => {
        const result = await runAction(() => actions.duplicateTaskAction(task.id), setError);
        if (result?.error) setError(result.error);
        refresh();
    };

    /**
     * Remember that this screen is in manual order, so a reload opens on the
     * arrangement instead of sorting it away again.
     *
     * It is saved as the reader's own view, since the order they dragged into
     * place is theirs and a view somebody shared with the list belongs to whoever
     * made it. A screen spanning spaces has no list or space of its own to hang a
     * view on, so there it is only this browser that remembers - which is enough,
     * because the order itself was written down on the tasks and all that was
     * missing was being told to open on it.
     */
    const keepManualOrder = async () => {
        const owner = listId
            ? { listId, spaceId: null }
            : context.spaceId
              ? { listId: null, spaceId: context.spaceId }
              : null;
        if (!owner) return;

        const view = {
            ...owner,
            name: ownView?.name ?? t("views.myOrder"),
            type: viewType,
            groupBy,
            sort: { field: "manual", direction: "asc" },
            filter,
            columns: ownView?.columns ?? [],
            showSubtasks: ownView?.showSubtasks ?? true,
            showClosed,
            shared: false
        };
        const result = ownView
            ? await runAction(() => actions.updateViewAction(ownView.id, view), setError)
            : await runAction(() => actions.createViewAction(view), setError);
        if (result?.error) setError(result.error);
    };

    /**
     * Keep the order the screen was showing, with the dragged task where it was
     * dropped, and hand the arrangement over to whoever made it.
     *
     * A view opens in the order the engine chose - most urgent first - and that
     * order is not written down anywhere, so a card dropped between two others
     * would be re-sorted away the moment it landed. Rather than refuse the drag,
     * the arrangement on screen becomes the manual one: every row keeps the place
     * it was in, the dragged task takes its new one, and the view says it is now
     * in manual order. Nothing jumps, and the next drag is an ordinary one.
     */
    const adoptOrder = async (
        task: TaskRow,
        position: { beforeId: string | null; afterId: string | null }
    ) => {
        // Order runs per list. A screen spanning several - Everything, a sprint -
        // is looking at that many separate sequences, so only the dragged task's
        // own list is written down and every other list keeps the order somebody
        // arranged there.
        const inList = rows.filter((row) => row.listId === task.listId);
        // The whole list, not just what passes the filter: re-spacing only the
        // visible rows would interleave them with the ones a filter is hiding.
        // Put through the arrangement the screen is holding, because that - and
        // not what the engine would sort to now - is the order somebody dropped
        // the card into.
        const arranged = arrange(
            core.sortTasks(inList.map(toFacts), sort, statusOrder).map((facts) => facts.id)
        );
        const taskIds = core.arrangeAround(arranged, task.id, position);

        const result = await runAction(() => actions.arrangeTasksAction({ taskIds }), setError);
        if (result?.error) {
            setError(result.error);
            return;
        }

        // The order keys the write just gave them, applied here as well. Without
        // this the view flips to manual while the rows still carry the positions
        // they were written down with months ago, and the whole board scrambles
        // for the length of a round trip before the refresh puts it right.
        const orders = core.rebalanceOrders(taskIds.length);
        setPending((current) => {
            const next = { ...current };
            taskIds.forEach((id, index) => {
                next[id] = { ...next[id], order: orders[index] };
            });
            return next;
        });

        // The screen only goes into manual order when the arrangement that was
        // just written down is the whole of it. Ordering a screen that spans
        // lists by a key that only means something inside one would scramble
        // every list on it except the one somebody just dragged in.
        if (rows.every((row) => row.listId === task.listId)) {
            setSort({ field: "manual", direction: "asc" });
            await keepManualOrder();
        }
    };

    const move: ViewProps["onMove"] = async ({ taskId, groupKey, position }) => {
        // Where the drop put it, on screen, now.
        //
        // The screen holds its arrangement so that ticking a checkbox does not
        // throw the row out from under the pointer, and a drag is the one thing
        // that must go straight through that: the reader has just said where the
        // row goes. Without this the row sprang back to where it was and stayed
        // there until a full page reload rebuilt the held order - the write had
        // landed, the screen was simply refusing to show it.
        //
        // Before the write rather than after, because this is what the reader
        // sees the instant they let go, and the round trip is not something they
        // should be watching.
        settle(
            core.arrangeAround(
                visibleFacts.map((facts) => facts.id),
                taskId,
                position
            )
        );
        // The column of tasks with no status is keyed by an empty string. Sent
        // as-is it fails validation and the drop silently does nothing, so it
        // becomes an explicit null: "put this back to having no status".
        const statusId = groupBy === "status" ? groupKey || null : undefined;
        const target = context.statuses.find((status) => status.id === statusId);
        setPending((current) => ({
            ...current,
            [taskId]: target
                ? {
                      statusId: target.id,
                      statusName: target.name,
                      statusColor: target.color,
                      statusType: target.type
                  }
                : statusId === null
                  ? {
                        statusId: null,
                        statusName: tt("groups.noStatus"),
                        statusColor: "#64748b",
                        statusType: "open"
                    }
                  : {}
        }));
        const result = await writeTask(
            TASK_MOVE,
            { taskId, statusId, beforeId: position.beforeId, afterId: position.afterId },
            setError
        );
        if (result?.error) setError(result.error);
        // Dropped onto a task - the only drop that promised a place, since that
        // is where the line appears. Dropping into the space below a column is
        // "put it in this column" and leaves the order to the sort. Under a sort
        // that decides the order, a promised place only survives if the screen's
        // arrangement is written down with it, and only once the move itself
        // went through.
        else if (result && !result.queued && sort.field !== "manual" && position.placed) {
            const dragged = rowById.get(taskId);
            // A neighbor from another list is not a place: the two are ordered
            // against their own lists, so there is no gap between them to be put
            // in. Whichever side of the drop names one has to be in the same list
            // as what was dragged.
            const beside = [position.beforeId, position.afterId]
                .filter((id): id is string => id !== null)
                .map((id) => rowById.get(id));
            if (
                dragged &&
                beside.length > 0 &&
                beside.every((row) => row !== undefined && row.listId === dragged.listId)
            ) {
                await adoptOrder(dragged, position);
            }
        }
        if (!result?.queued) refresh();
    };

    const quickCreate = async (groupKey: string, name: string, extra: QuickCreateExtra = {}) => {
        const placement = quickCreatePlacement(groupKey, groupBy, extra, listId ?? defaultListId);
        const target = placement.listId;
        if (!target) {
            // A screen spanning several lists has nowhere to put a typed-in name,
            // and the column it was typed into is a status belonging to whichever
            // space defined it first. So the dialog opens carrying what is known -
            // the name, and the day if that is what was clicked - and asks for the
            // list, rather than refusing what was just typed.
            setCreating({ name, dueDate: placement.dueDate });
            return;
        }

        const tagIds = extra.tagIds ? await settleTagIds(extra.tagIds) : undefined;
        const result = await writeTask(
            TASK_CREATE,
            {
                listId: target,
                name,
                statusId: placement.statusId,
                dueDate: placement.dueDate,
                parentId: placement.parentId,
                ...(extra.priority ? { priority: extra.priority } : {}),
                ...(extra.assigneeIds ? { assigneeIds: extra.assigneeIds } : {}),
                // A tag made in the composer a moment ago still carries
                // this browser's own id until it is settled into a real one.
                ...(extra.tagIds ? { tagIds: tagIds ?? [] } : {})
            },
            setError
        );
        if (result?.error) setError(result.error);
        if (!result?.queued) refresh();
    };

    // What "New task" opens on. A screen with no list of its own still has to be
    // able to make one - Everything is where a lot of people live - so it falls
    // back to the first list in reach and the dialog asks which one it goes in.
    const createTarget = listId ?? defaultListId ?? lists[0]?.id ?? null;

    /** Take a selection, and say so when it was more than one write may carry. */
    const hold = (next: ReadonlySet<string>) => {
        const { taken, dropped } = holdSelection(next);
        setSelection(taken);
        if (dropped > 0) setError(t("bulk.selectionLimit", { held: taken.size, count: dropped }));
    };

    /**
     * Selection, read the way a file manager reads it: ctrl-click puts one task
     * in or takes it out, shift-click takes everything between it and the last
     * one clicked on its own.
     *
     * `ordered` comes from the view rather than from here because a range means
     * what is between the two rows on screen, and the screen is a board read
     * down its columns, a table read down its rows, or a list with its subtasks
     * nested - three different sequences over the same tasks.
     */
    const select = (taskId: string, mode: SelectMode, ordered: readonly string[]) => {
        const from = anchor === null ? -1 : ordered.indexOf(anchor);
        const to = ordered.indexOf(taskId);
        if (mode === "range" && from !== -1 && to !== -1) {
            const span = ordered.slice(Math.min(from, to), Math.max(from, to) + 1);
            hold(new Set([...selection, ...span]));
            return;
        }

        const next = new Set(selection);
        if (next.has(taskId)) next.delete(taskId);
        else next.add(taskId);
        hold(next);
        // A shift-click with nowhere to reach back to is the first click of the
        // range, so it becomes the anchor like any other.
        setAnchor(taskId);
    };

    const clearSelection = () => {
        setSelection(new Set());
        setAnchor(null);
    };

    // The selection as rows, narrowed to what is on screen: an id a filter has
    // since hidden is not something a bulk verb should quietly write to.
    const selected = useMemo(
        () => visible.filter((task) => selection.has(task.id)),
        [visible, selection]
    );

    /** Say so when a write reached fewer tasks than the selection it was handed. */
    const reportShortfall = (count: number | undefined, asked: number, verb: BulkVerb) => {
        const message = shortfallMessage(count, asked, verb, t);
        if (message) setError(message);
    };

    /**
     * A change from the context menu, applied to whatever it was acting on -
     * one task, or the whole selection.
     *
     * It always goes through the bulk write, including for a single task: the
     * verbs are the same ones either way, and two paths to them is two places
     * for the assignee toggle to disagree with itself.
     */
    const applyToTasks = async (
        targets: readonly TaskRow[],
        change: TaskBulkEdit
    ): Promise<boolean> => {
        const taskIds = targets.map((task) => task.id);
        if (taskIds.length === 0) return true;

        // A move and an archive decide which rows belong on this screen at all,
        // so they are left to the reload rather than painted on rows that are
        // about to leave.
        const leaves = change.archived !== undefined || change.listId !== undefined;
        if (!leaves) {
            setPending((current) => {
                const next = { ...current };
                for (const task of targets) {
                    next[task.id] = {
                        ...next[task.id],
                        ...bulkOverlay(task, change, withCreatedTags(directory.current))
                    };
                }
                return next;
            });
        }

        const written = change.addTagIds
            ? { ...change, addTagIds: await settleTagIds(change.addTagIds) }
            : change;
        const result = await runAction(
            () => actions.bulkUpdateAction({ taskIds, ...written }),
            setError
        );
        if (result?.error) setError(result.error);
        else reportShortfall(result?.count, taskIds.length, "Changed");
        if (leaves) clearSelection();
        refresh(taskIds);
        return result !== null && !result.error;
    };

    /**
     * A verb from the selection bar: only the tasks it would change are written,
     * and what it did is said with the way back beside it.
     *
     * The way back puts each task back to what it said before - a selection
     * rarely started out in one status - so it is worked out from the rows as
     * they were when the verb was pressed, not from what the screen shows by the
     * time somebody reaches for it.
     */
    const applyFromBar = async (change: TaskBulkEdit) => {
        const reached = affected(selected, change);
        if (reached.length === 0) {
            toast.show({ key: "tasks-bulk", title: t("bulk.nothingToChange") });
            return;
        }
        if (!(await applyToTasks(reached, change))) return;
        const steps = undoSteps(reached, change);
        toast.show({
            key: "tasks-bulk",
            title: t("bulk.changed", { count: reached.length }),
            actions:
                steps.length > 0
                    ? [
                          {
                              label: t("bulk.undo"),
                              icon: <Undo2 className="size-3.5" />,
                              run: async () => {
                                  for (const step of steps) {
                                      if (!(await applyToTasks(step.tasks, step.change)))
                                          return t("bulk.undoFailed");
                                  }
                                  return null;
                              }
                          }
                      ]
                    : undefined
        });
    };

    /** The selection as a spreadsheet, in the reader's own words. */
    const exportSelection = () => {
        if (selected.length === 0) return;
        const csv = tasksToCsv(
            selected,
            {
                reference: t("table.reference"),
                task: t("table.task"),
                list: t("table.list"),
                status: t("table.status"),
                priority: t("table.priority"),
                assignees: t("table.assignees"),
                due: t("table.due")
            },
            (priority) => optionLabel(tt, "priority", priority)
        );
        const day = new Date().toISOString().slice(0, 10);
        downloadCsv(`tasks-${day}.csv`, csv);
    };

    /**
     * Put the selection on the clipboard.
     *
     * Ids only - what a paste actually copies is read on the server when it
     * lands, so a clipboard left sitting pastes what the task says now.
     */
    const copySelection = (targets: readonly TaskRow[]) => {
        if (targets.length === 0) return;
        const label =
            targets.length === 1 ? targets[0]!.name : t("bulk.tasks", { count: targets.length });
        writeTaskClipboard({ taskIds: targets.map((task) => task.id), label });
        toast.show({ key: "tasks-copy", title: t("bulk.copied", { label }) });
    };

    /**
     * Paste what was copied into this screen's list.
     *
     * The destination is the list a new task would go in, which is the list on a
     * list screen and the first one in reach on a screen that spans several - the
     * same answer "New task" gives, so paste never lands somewhere the reader
     * could not have created work by hand.
     *
     * Across spaces a status, a tag and an assignee are all rows the destination
     * may not have. They are matched by name over there and left off when there
     * is no match, and what was left off is said rather than absorbed: a card
     * that quietly arrived without its label is one somebody acts on believing it
     * still has it.
     */
    const pasteClipboard = async () => {
        const held = readTaskClipboard();
        if (!held || !createTarget) return;
        const result = await runAction(
            () => actions.copyTasksAction({ taskIds: held.taskIds, listId: createTarget }),
            setError
        );
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            return;
        }
        const report = result.report;
        if (!report) return;
        const left: string[] = [];
        if (report.droppedStatuses > 0) left.push(t("paste.aStatus"));
        if (report.droppedTags > 0)
            left.push(report.droppedTags === 1 ? t("paste.aTag") : t("paste.tags"));
        if (report.droppedAssignees > 0) left.push(t("paste.people"));
        toast.show({
            key: "tasks-paste",
            title: t("paste.pasted", { count: report.created }),
            body:
                left.length > 0
                    ? t("paste.leftOff", { items: left.join(t("paste.joiner")) })
                    : undefined
        });
        refresh();
    };

    /**
     * The screen's own keys: N starts a task, Escape drops the selection, Delete
     * takes the selected ones away, and the clipboard three. Which key does each
     * is the shared table's `tasks.*` (moved in Keyboard shortcuts).
     *
     * They listen on the window so they work wherever the focus sits on the
     * board, and stand down whenever something else owns the keyboard - a field
     * being typed in, an open dialog, an open menu - which is the same rule the
     * file explorer follows and the reason a task named "New plan" can be typed
     * at all. A handler answering false leaves the press to the browser.
     */
    useShortcuts(
        {
            "tasks.clearSelection": () => {
                if (selection.size === 0) return false;
                clearSelection();
            },
            // Select everything on screen, copy what is selected, paste it where
            // you are now - copying text out of a task name still works, since a
            // field has the keyboard then.
            "tasks.selectAll": () => {
                if (topLevel.length === 0) return false;
                hold(new Set(topLevel.map((task) => task.id)));
                setAnchor(null);
            },
            "tasks.copy": () => {
                if (selected.length === 0) return false;
                copySelection(selected);
            },
            // Nothing copied is not an error and not a swallowed key: the browser
            // keeps the press, which is what somebody pasting into this screen
            // from elsewhere would expect.
            "tasks.paste": () => {
                if (!context.canEdit || !createTarget || !readTaskClipboard()) return false;
                void pasteClipboard();
            },
            // What the bin in the selection bar does, and what the menu's Delete
            // does: it opens the confirmation rather than deleting. A key that
            // removed work on a single press would be the one gesture on this
            // screen with no undo, reachable by leaning on a keyboard.
            "tasks.delete": () => {
                if (selected.length === 0 || !context.canEdit) return false;
                setDeleting(selected);
            },
            "tasks.new": () => {
                if (!context.canEdit || !createTarget) return false;
                setCreating({ name: "", dueDate: null });
            }
        },
        { when: (event) => !keyboardIsBusy(event) }
    );

    /**
     * Whether this screen may change the columns at all.
     *
     * A status belongs to a space, so a screen that spans them all has nowhere
     * to put one and no single set to reorder - the same reason a tag cannot be
     * created there. The rest is offered only to whoever may change a space's
     * statuses; the actions enforce that too, this is what keeps the affordance
     * from appearing for somebody who would only be refused.
     */
    const canManageColumns = context.canModerate && context.spaceId !== "";

    /**
     * Subtasks under their parents, for the two views that draw them that way.
     * Built from what is already loaded - the screen fetches every task in
     * reach, subtasks included - so opening a parent costs no round trip.
     */
    const nested = useMemo(
        () => nestSubtasks(groups, subtaskMode, groupBy === "status"),
        [groups, subtaskMode, groupBy]
    );
    /**
     * What the screen counts and what "select all" takes: on a list or a board
     * a subtask is part of its parent, so only the work at the top is counted -
     * "To do 1" for a parent with three subtasks, as ClickUp says it.
     */
    const nests = (viewType === "list" || viewType === "board") && subtaskMode !== "separate";
    const topLevel = useMemo(() => {
        if (!nests) return visible;
        const shown = new Set(nested.groups.flatMap((group) => group.tasks.map((task) => task.id)));
        return visible.filter((task) => shown.has(task.id));
    }, [nests, visible, nested.groups]);
    const totalCount = useMemo(() => {
        if (!nests) return rows.length;
        const ids = new Set(rows.map((task) => task.id));
        return rows.filter((task) => !task.parentId || !ids.has(task.parentId)).length;
    }, [nests, rows]);

    const subtaskView = useMemo<SubtaskView>(
        () => ({
            mode: subtaskMode,
            children: nested.children,
            isOpen: openParents.isOpen,
            toggle: openParents.toggle
        }),
        [subtaskMode, nested.children, openParents.isOpen, openParents.toggle]
    );

    useEffect(() => {
        if (addAsked && space.canEdit) setCreating({ name: "", dueDate: null });
    }, [addAsked, space.canEdit]);

    const viewProps: ViewProps = {
        rows: visible,
        groups,
        context,
        canEdit: context.canEdit,
        // A search is ranked by how well each row matched, so a position among
        // those rows is not one anybody could keep.
        orderable: needle === "",
        selection,
        selected,
        lists,
        onOpen: setOpenTaskId,
        onSelect: select,
        onReplaceSelection: (taskIds) => {
            hold(new Set(taskIds));
            setAnchor(null);
        },
        onMove: move,
        onQuickCreate: quickCreate,
        onEdit: editTask,
        onApply: applyToTasks,
        onDuplicate: duplicateTask,
        onDelete: setDeleting,
        // This screen is the one that binds Ctrl+C, so this screen is the one
        // whose menu may say so.
        onCopy: copySelection,
        // A screen with no list of its own is showing work from several, so each
        // row has to name the one it came from.
        showLocation: listId === null,
        // A tag belongs to a space. A screen that spans them all has none of its
        // own, so there is nowhere to put a new one; the picker then offers
        // finding rather than creating, instead of refusing a typed name.
        onCreateTag: context.spaceId ? tagBook.create : undefined,
        groupBy,
        onCreateStatus: canManageColumns
            ? async (name, type, color) => {
                  const created = await runAction(
                      () => actions.createStatusAction(context.spaceId, { name, type, color }),
                      setError
                  );
                  if (created?.error) setError(created.error);
                  refresh();
                  return created?.id ?? null;
              }
            : undefined,
        onUpdateStatus: canManageColumns
            ? async (statusId, name, type, color) => {
                  const saved = await runAction(
                      () =>
                          actions.updateStatusAction(context.spaceId, statusId, {
                              name,
                              type,
                              color
                          }),
                      setError
                  );
                  if (saved?.error) setError(saved.error);
                  refresh();
                  return saved !== null && !saved.error;
              }
            : undefined,
        onDeleteStatus: canManageColumns
            ? async (statusId, fate) => {
                  const removed = await runAction(
                      () => actions.deleteStatusAction(context.spaceId, statusId, fate),
                      setError
                  );
                  if (removed?.error) setError(removed.error);
                  refresh();
                  return removed !== null && !removed.error;
              }
            : undefined,
        onReorderStatuses: canManageColumns
            ? async (orderedIds) => {
                  const moved = await runAction(
                      () => actions.reorderStatusesAction(context.spaceId, orderedIds),
                      setError
                  );
                  if (moved?.error) setError(moved.error);
                  refresh();
                  return moved !== null && !moved.error;
              }
            : undefined
    };

    const viewControls = (
        <>
                    {/* The design system's own segmented control, which brings the
                    arrow keys with it. Icons alone on a phone, each still named
                    by its title for a screen reader and on hover. */}
                    <SegmentedControl
                        size="sm"
                        value={viewType}
                        onValueChange={setViewType}
                        aria-label={t("toolbar.view")}
                        options={core.TASK_VIEW_TYPES.map((type) => {
                            const Icon = VIEW_ICONS[type];
                            const label = optionLabel(tt, "view", type);
                            return {
                                value: type,
                                title: label,
                                label: (
                                    <span className="inline-flex items-center gap-1.5">
                                        <Icon className="size-3.5" />
                                        <span className="hidden sm:inline">{label}</span>
                                    </span>
                                )
                            };
                        })}
                    />

                    {(viewType === "list" || viewType === "board") && (
                        <Select
                            value={groupBy}
                            onValueChange={(value) => setGroupBy(value as core.TaskGroupField)}
                            options={core.TASK_GROUP_FIELDS.map((field) => ({
                                value: field,
                                label: t("toolbar.group", {
                                    label: optionLabel(tt, "group", field)
                                })
                            }))}
                            aria-label={t("toolbar.groupBy")}
                            className="h-8 w-44 text-xs"
                        />
                    )}

                    {(viewType === "list" || viewType === "board") && (
                        <Select
                            value={subtaskMode}
                            onValueChange={(value) => {
                                setSubtaskMode(value as core.TaskSubtaskMode);
                                openParents.reset();
                            }}
                            options={core.TASK_SUBTASK_MODES.map((mode) => ({
                                value: mode,
                                label: t("toolbar.subtasks", { mode })
                            }))}
                            aria-label={t("toolbar.subtasksLabel")}
                            className="h-8 w-48 text-xs"
                        />
                    )}

                    <Select
                        value={sort.field}
                        onValueChange={(field) =>
                            setSort({ ...sort, field: field as core.TaskSortField })
                        }
                        options={core.TASK_SORT_FIELDS.map((field) => ({
                            value: field,
                            label: t("toolbar.sort", { label: optionLabel(tt, "sort", field) })
                        }))}
                        aria-label={t("toolbar.sortBy")}
                        className="h-8 w-44 text-xs"
                    />
                    {/* The direction as the arrow it is, named by what it is now. */}
                    <button
                        type="button"
                        onClick={() =>
                            setSort({
                                ...sort,
                                direction: sort.direction === "asc" ? "desc" : "asc"
                            })
                        }
                        aria-label={
                            sort.direction === "asc"
                                ? t("toolbar.ascending")
                                : t("toolbar.descending")
                        }
                        title={
                            sort.direction === "asc"
                                ? t("toolbar.ascending")
                                : t("toolbar.descending")
                        }
                        className="inline-flex size-8 items-center justify-center rounded-md border border-border text-muted-foreground transition-colors duration-fast hover:border-border-strong hover:bg-card-hover hover:text-foreground active:bg-muted"
                    >
                        {sort.direction === "asc" ? (
                            <ArrowUpNarrowWide className="size-4" />
                        ) : (
                            <ArrowDownWideNarrow className="size-4" />
                        )}
                    </button>

                    {/* Not offered while grouping by status, where closed work is in
                    a column of its own and the box would change nothing. A
                    control that does nothing is read as a broken one. */}
                    {groupBy === "status" ? null : (
                        <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                            <Checkbox
                                checked={showClosed}
                                onChange={(event) => setShowClosed(event.target.checked)}
                            />
                            {t("toolbar.showClosed")}
                        </label>
                    )}
        </>
    );
    const filterControls = (
                    <FilterBar
                        filter={filter}
                        onChange={setFilter}
                        context={{
                            statuses: context.statuses,
                            tags: context.tags,
                            people: context.people,
                            fields: context.fields,
                            lists
                        }}
                    />
    );

    return (
        // Room under the last row while the selection bar is up, so the bar never
        // sits over the task somebody is trying to reach.
        // flex-1, as on every other Tasks screen: the page lays this out in a row
        // beside the space tree, where without it the screen shrinks to its
        // content and the list stops halfway across.
        <TaskWritesContext.Provider value={taskWrites.states}>
            <div
                className={cn("flex min-w-0 flex-1 flex-col gap-4", selected.length > 0 && "pb-16")}
            >
                <header className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0">
                        <h1
                            title={title}
                            className="truncate text-[1.0625rem] font-semibold tracking-tight"
                        >
                            {title}
                        </h1>
                        {subtitle && (
                            <p title={subtitle} className="truncate text-sm text-muted-foreground">
                                {subtitle}
                            </p>
                        )}
                    </div>
                    <span className="flex-1" />
                    {context.canEdit && createTarget && (
                        <Button
                            size="sm"
                            className="max-sm:hidden"
                            title={t("toolbar.newTaskKey")}
                            onClick={() => setCreating({ name: "", dueDate: null })}
                        >
                            <Plus className="size-4" /> {t("toolbar.newTask")}
                        </Button>
                    )}
                </header>

                <div className="flex flex-wrap items-center gap-2">
                    {phone ? null : viewControls}

                    <div className="relative max-sm:min-w-0 max-sm:flex-1">
                        <Search className="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                        <input
                            value={search}
                            autoFocus={findAsked}
                            onChange={(event) => setSearch(event.target.value)}
                            onKeyDown={(event) => {
                                // Escape empties the box before it does anything else,
                                // the way every search field does.
                                if (event.key === "Escape" && search) {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    setSearch("");
                                }
                            }}
                            placeholder={t("toolbar.search")}
                            aria-label={t("toolbar.search")}
                            className="h-8 w-44 max-sm:h-11 max-sm:w-full max-sm:text-base rounded-md border border-border bg-field ps-7 pe-7 text-xs transition-colors duration-fast hover:border-border-strong focus:border-border-strong"
                        />
                        {search && (
                            <button
                                type="button"
                                aria-label={t("toolbar.clearSearch")}
                                title={t("toolbar.clearSearch")}
                                onClick={() => setSearch("")}
                                className="tap-target absolute end-1 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors duration-fast hover:bg-card-hover hover:text-foreground"
                            >
                                <X className="size-3.5" />
                            </button>
                        )}
                    </div>

                    {phone ? (
                        <Button
                            size="sm"
                            variant="ghost"
                            className="size-11 shrink-0 p-0"
                            aria-label={tt("phone.view")}
                            title={tt("phone.view")}
                            onClick={() => setViewSheet(true)}
                        >
                            <SlidersHorizontal className="size-5" />
                        </Button>
                    ) : (
                        filterControls
                    )}

                    <span className="text-xs tabular-nums text-muted-foreground">
                        {t("toolbar.count", { shown: topLevel.length, total: totalCount })}
                    </span>
                </div>

                {phone && (
                    <Dialog open={viewSheet} onOpenChange={setViewSheet}>
                        <DialogContent className="flex max-w-sm flex-col gap-3">
                            <DialogHeader>
                                <DialogTitle>{tt("phone.view")}</DialogTitle>
                                <DialogDescription className="sr-only">{tt("phone.view")}</DialogDescription>
                            </DialogHeader>
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                                {viewControls}
                                {filterControls}
                            </div>
                        </DialogContent>
                    </Dialog>
                )}

                {error && (
                    <p
                        role="alert"
                        className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                    >
                        {error}
                    </p>
                )}

                <TaskWritesNotice entries={taskWrites.entries} />

                <SelectionBar
                    count={selected.length}
                    total={topLevel.length}
                    onSelectAll={() => {
                        hold(new Set(topLevel.map((task) => task.id)));
                        setAnchor(null);
                    }}
                    onClear={clearSelection}
                >
                    {/* The same verbs the right-click menu applies, through the same
                    call: two ways in, one answer to what each one does - including
                    being absent for somebody who may read this work and not
                    change it. Selecting is still theirs: it is how a few tasks are
                    held together to be read, and taken away as a spreadsheet. */}
                    {context.canEdit && (
                        <>
                            <StatusPicker
                                statuses={context.statuses}
                                value={null}
                                onChange={(statusId) => void applyFromBar({ statusId })}
                                trigger={
                                    <BarButton label={t("bulk.status")} icon={<CircleDot />} />
                                }
                            />
                            <PriorityPicker
                                value={null}
                                onChange={(priority) => void applyFromBar({ priority })}
                                trigger={<BarButton label={t("bulk.priority")} icon={<Flag />} />}
                            />
                            <AssigneePicker
                                people={context.people}
                                selected={[]}
                                onChange={(ids) => void applyFromBar({ addAssigneeIds: ids })}
                                trigger={<BarButton label={t("bulk.assign")} icon={<UserPlus />} />}
                            />
                        </>
                    )}
                    {context.canEdit && (
                        <span title={handoff.reason ?? undefined} className="inline-flex">
                            <BarButton
                                label={t("bulk.agents")}
                                aria-description={handoff.reason ?? undefined}
                                icon={<Bot />}
                                disabled={!handoff.usable}
                                onClick={() => setHanding(selected)}
                            />
                        </span>
                    )}
                    <BarButton
                        label={t("bulk.export")}
                        icon={<FileSpreadsheet />}
                        onClick={exportSelection}
                    />
                    {context.canEdit && (
                        <>
                            <BarButton
                                label={t("bulk.archive")}
                                icon={<Archive />}
                                onClick={() => void applyFromBar({ archived: true })}
                            />
                            <BarButton
                                label={t("bulk.delete")}
                                icon={<Trash2 />}
                                danger
                                onClick={() => setDeleting(selected)}
                            />
                        </>
                    )}
                </SelectionBar>

                {/* Keyed by the view, so switching between them settles in rather than
                swapping in a single frame. */}
                <div key={viewType} className="min-w-0 animate-in fade-in-0 duration-fast">
                    {viewType === "board" && (
                        <BoardView {...viewProps} groups={nested.groups} subtasks={subtaskView} />
                    )}
                    {phone && (viewType === "list" || viewType === "table") ? (
                        <PhoneTaskList
                            // A table has no groups of its own; a phone reads it
                            // as the list it is, grouped the same way.
                            groups={(viewType === "list" ? nested.groups : groups).filter(
                                (group) => group.tasks.length > 0
                            )}
                            commandsFor={(task) => commandsFor(viewProps, task)}
                            showLocation={listId === null}
                        />
                    ) : (
                        <>
                            {viewType === "list" && (
                                <ListView {...viewProps} groups={nested.groups} subtasks={subtaskView} />
                            )}
                            {viewType === "table" && <TableView {...viewProps} />}
                        </>
                    )}
                    {viewType === "calendar" && <CalendarView {...viewProps} />}
                    {viewType === "gantt" && <GanttView {...viewProps} />}
                </div>

                {/* List and Table say so in their own rows; the board, the calendar
                and the timeline keep drawing their columns and days, so a
                search nothing carries would otherwise read as an empty board. */}
                {needle &&
                    rows.length > 0 &&
                    visible.length === 0 &&
                    viewType !== "list" &&
                    viewType !== "table" && (
                        <EmptyState
                            title={
                                searchFindsAny
                                    ? t("list.noMatch")
                                    : t("search.noMatch", { query: needle })
                            }
                            description={
                                searchFindsAny
                                    ? t("list.noMatchDescription")
                                    : t("search.noMatchDescription")
                            }
                        />
                    )}

                {rows.length === 0 && (
                    <EmptyState
                        title={t("empty.title")}
                        description={t("empty.description")}
                        // Saying "add the first task" and offering no way to add one
                        // has told somebody they are stuck. The key is printed
                        // beside it because it is the one people keep, and because
                        // the line under this screen is the only other place it is
                        // written down.
                        action={
                            createTarget ? (
                                <Button
                                    size="sm"
                                    onClick={() => setCreating({ name: "", dueDate: null })}
                                >
                                    <Plus className="size-4" />
                                    {t("empty.add")}
                                </Button>
                            ) : undefined
                        }
                    />
                )}

                <p className="text-[0.6875rem] text-muted-foreground max-sm:hidden">{t("hint")}</p>

                {phone && context.canEdit && createTarget && (
                    <PhoneAddButton
                        label={t("toolbar.newTask")}
                        onClick={() => setCreating({ name: "", dueDate: null })}
                    />
                )}

                {createTarget && (
                    <TaskCreateDialog
                        open={creating !== null}
                        spaceId={context.spaceId}
                        statuses={context.statuses}
                        tags={context.tags}
                        people={context.people}
                        lists={lists.length > 0 ? lists : [{ id: createTarget, name: title }]}
                        defaultListId={createTarget}
                        defaultName={creating?.name ?? ""}
                        defaultDueDate={creating?.dueDate ?? null}
                        // The statuses on a screen that spans spaces are every
                        // space's, so starting on one of them would be starting on
                        // another space's word. Left unset, the list it goes into
                        // decides.
                        defaultStatusId={(listId ?? defaultListId) ? undefined : null}
                        onClose={() => setCreating(null)}
                        onCreated={(id) => {
                            refresh();
                            // Straight into the new task: whoever just described it
                            // is the person most likely to keep working on it.
                            setOpenTaskId(id);
                        }}
                    />
                )}

                <TaskPanel
                    taskId={openTaskId}
                    context={context}
                    onClose={() => setOpenTaskId(null)}
                    onChanged={refresh}
                />

                {handing.length > 0 ? (
                    <HandSelectionDialog tasks={handing} onClose={() => setHanding([])} />
                ) : null}

                <ConfirmDeleteDialog
                    open={deleting.length > 0}
                    onOpenChange={(open) => (open ? undefined : setDeleting([]))}
                    // One task is named; a selection is counted, since a dialog
                    // listing forty names says less than the number does.
                    name={
                        deleting.length === 1
                            ? (deleting[0]?.name ?? "")
                            : t("bulk.tasks", { count: deleting.length })
                    }
                    kind={deleting.length === 1 ? "task" : "tasks"}
                    // One row of many is asked plainly, the way every other single
                    // delete is. A selection is not one row: it takes every subtask,
                    // comment and hour logged against forty at once, off one click on
                    // a screen where the click before it was a shift-click.
                    requireTyping={deleting.length > 1}
                    title={t("bulk.deleteTitle", { count: deleting.length })}
                    question={t.rich("bulk.deleteQuestion", {
                        name: deleting[0]?.name ?? "",
                        strong: (chunks) => (
                            <span key="name" className="font-medium text-foreground">
                                {chunks}
                            </span>
                        )
                    })}
                    description={t("bulk.deleteDescription")}
                    confirmLabel={t("bulk.deleteConfirm", { count: deleting.length })}
                    onConfirm={async () => {
                        const taskIds = deleting.map((task) => task.id);
                        if (taskIds.length === 0) return;
                        const result = await runAction(
                            () => actions.deleteTasksAction({ taskIds }),
                            setError
                        );
                        if (result?.error) setError(result.error);
                        else reportShortfall(result?.count, taskIds.length, "Deleted");
                        setDeleting([]);
                        clearSelection();
                        refresh();
                    }}
                />
            </div>
        </TaskWritesContext.Provider>
    );
}
