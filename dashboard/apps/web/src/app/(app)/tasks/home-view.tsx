"use client";

/**
 * Home: what this person has to do, not what the workspace contains.
 *
 * Work is grouped by when it is due rather than by which list it came from,
 * because "what should I do now" is a question about time. Overdue is first and
 * loud; everything with no date at all is last and quiet, which is the right
 * order for a screen somebody opens at nine in the morning.
 */

import { taskDepartures } from "./departures";
import Link from "next/link";
import * as actions from "./actions";
import * as core from "@polaris/core";
import { TaskPanel } from "./task-panel";
import { useRouter } from "next/navigation";
import { usePhone } from "@/components/use-phone";
import { PhoneAddButton, PhoneTaskList } from "./phone/phone-list";
import { runAction } from "@/lib/run-action";
import { writeTask, TASK_UPDATE } from "./offline-writes";
import { useStableOrder } from "./stable-order";
import { Fragment, useMemo, useState, useTransition } from "react";
import type { RunningTimer } from "@/lib/tasks/time-service";
import { useDisplayFormat } from "@/components/display-format";
import { optionLabel } from "./option-label";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { TaskMenu, type TaskCommands } from "./views/task-actions";
import {
    Button,
    Card,
    CardBody,
    cn,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    EmptyState
} from "@polaris/ui";
import { bulkOverlay, taskOverlay, type TaskOverlay } from "./optimistic";
import type { TaskBulkEdit, TaskEdit, TaskListRef } from "./views/shared";
import { CircleAlert, Clock, ListChecks, Loader2, Play, Plus, Square } from "lucide-react";
import { toFacts, type SpaceContext, type TaskRow } from "@/lib/tasks/facts";
import {
    AvatarStack,
    dayZone,
    DueBadge,
    PriorityMark,
    StatusDot,
    StatusMarker,
    TaskLocation
} from "./pickers";

export interface HomeCounts {
    readonly assigned: number;
    readonly overdue: number;
    readonly dueToday: number;
}

function Stat({
    label,
    value,
    tone,
    icon: Icon
}: {
    label: string;
    value: number;
    tone?: string;
    icon: typeof Clock;
}) {
    return (
        <Card>
            <CardBody className="flex items-center gap-3 p-4">
                <Icon className={cn("size-5", tone ?? "text-muted-foreground")} />
                <div>
                    <p className={cn("text-2xl font-semibold leading-none", tone)}>{value}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{label}</p>
                </div>
            </CardBody>
        </Card>
    );
}

export function HomeView({
    tasks,
    counts,
    timer,
    contexts,
    lists,
    hasSpaces,
    canManage
}: {
    tasks: readonly TaskRow[];
    counts: HomeCounts;
    timer: RunningTimer | null;
    /** One context per space the tasks come from, keyed by space id: home spans
     *  every space, and a task's statuses are its own space's. */
    contexts: Readonly<Record<string, SpaceContext>>;
    /** Where work can be moved to, so the menu here offers what it offers on a
     *  board. Empty until there is anywhere to move it. */
    lists: readonly TaskListRef[];
    /** Whether this account can reach any space at all. False is a first visit,
     *  and it needs a different sentence and a button rather than advice about
     *  a list that does not exist. */
    hasSpaces: boolean;
    /** Whether this account may make a space by hand - the space tree's form
     *  answers only to `tasks.manage`, so "Do it myself" is not offered without it. */
    canManage: boolean;
}) {
    const router = useRouter();
    const format = useDisplayFormat();
    const t = useTranslations("tasks");
    const tCommon = useTranslations("common");
    const leaving = taskDepartures.useLeaving();
    const [openTaskId, setOpenTaskId] = useState<string | null>(null);
    const [starting, startTransition] = useTransition();
    const [deleting, setDeleting] = useState<TaskRow | null>(null);
    const [error, setError] = useState("");
    const phone = usePhone();
    const [adding, setAdding] = useState(false);
    /** Make the first space and go straight into it. Landing back on this screen
     *  with a space that now exists somewhere off to the left would be the same
     *  empty page again, one press later. */
    function start(): void {
        startTransition(async () => {
            const result = await runAction(() => actions.startTasksAction(), setError);
            if (!result?.spaceId) return;
            router.push(result.listId ? `/tasks/l/${result.listId}` : `/tasks/s/${result.spaceId}`);
            router.refresh();
        });
    }

    // Optimistic overlay: what a menu changed before the server said so. Dropped
    // wholesale on the reload that follows, which is what the server derived from the
    // same change (a completion date, a recurrence) comes back in.
    const [pending, setPending] = useState<Record<string, TaskOverlay>>({});
    const rows = useMemo(
        () =>
            tasks
                .filter((task) => !leaving.has(task.id))
                .map((task) => ({ ...task, ...pending[task.id] })),
        [tasks, pending, leaving]
    );

    /** `settled` names the task the write covered, so a second row changed while
     *  the first is still reloading keeps the paint it was given. */
    const refresh = (settled?: string) => {
        setPending((current) => {
            if (!settled) return {};
            const next = { ...current };
            delete next[settled];
            return next;
        });
        router.refresh();
    };

    // Soonest first, which is what the screen says it is - and inside a pile
    // where the dates are equal or absent, most urgent first. "No due date" has
    // nothing else to go on, so without this it is in the order the database
    // happened to return.
    const sorted = useMemo(
        () => core.sortTasks(rows.map(toFacts), { field: "dueDate", direction: "asc" }),
        [rows]
    );

    // Held, for the same reason a board holds its arrangement: raising a task's
    // priority from the row's own menu breaks the tie it was sitting on, and a
    // row that jumps out from under the pointer is a row nobody can triage.
    // Nothing here chooses the arrangement, so there is only ever the one.
    const { items: arranged } = useStableOrder(sorted, "dueDate");

    const groups = useMemo(() => {
        const now = new Date();
        const byId = new Map(rows.map((task) => [task.id, task]));
        const buckets = new Map<core.DueBucket, TaskRow[]>();
        for (const facts of arranged) {
            const task = byId.get(facts.id);
            if (!task) continue;
            const bucket = core.dueBucket(
                facts,
                now,
                format.weekStartsOn,
                dayZone(format.preferences)
            );
            const existing = buckets.get(bucket);
            if (existing) existing.push(task);
            else buckets.set(bucket, [task]);
        }
        return core.DUE_BUCKETS.map((bucket) => ({
            bucket,
            tasks: buckets.get(bucket) ?? []
        })).filter((group) => group.tasks.length > 0);
    }, [arranged, rows, format.weekStartsOn]);

    // The panel belongs to the space of whatever task is open.
    const openSpaceId = rows.find((task) => task.id === openTaskId)?.spaceId;
    const openContext = openSpaceId ? contexts[openSpaceId] : undefined;

    /** A change made from a row's menu, applied here before it is sent so the row
     *  repaints on the click. A refused write reloads and the overlay goes with it. */
    const edit = async (task: TaskRow, change: TaskEdit) => {
        setError("");
        const context = contexts[task.spaceId];
        if (context) {
            setPending((current) => ({
                ...current,
                [task.id]: { ...current[task.id], ...taskOverlay(change, context) }
            }));
        }
        const result = await writeTask(TASK_UPDATE, { taskId: task.id, ...change }, setError);
        if (result?.error) setError(result.error);
        if (!result?.queued) refresh(task.id);
    };

    /**
     * The same verbs a task offers on a board or in a list. Work reached from
     * here is the work somebody is actually doing today, so reassigning it or
     * moving its date should not cost a trip into the list it came from.
     */
    /** The menu's own verbs, which speak about a set even where there is only
     *  ever one task: a move and an archive have no single-task write of their
     *  own, and folding them in here is one path fewer to keep in step. */
    const apply = async (task: TaskRow, change: TaskBulkEdit) => {
        setError("");
        const context = contexts[task.spaceId];
        // A move and an archive take the task off this screen, so nothing is
        // painted onto a row that is leaving.
        const leaves = change.archived !== undefined || change.listId !== undefined;
        if (context && !leaves) {
            setPending((current) => ({
                ...current,
                [task.id]: { ...current[task.id], ...bulkOverlay(task, change, context) }
            }));
        }
        const result = await runAction(
            () => actions.bulkUpdateAction({ taskIds: [task.id], ...change }),
            setError
        );
        if (result?.error) setError(result.error);
        refresh(task.id);
    };

    const commandsFor = (task: TaskRow): TaskCommands | null => {
        const context = contexts[task.spaceId];
        if (!context) return null;
        return {
            task,
            targets: [task],
            context,
            lists,
            canEdit: context.canEdit,
            onOpen: () => setOpenTaskId(task.id),
            onEdit: (change) => void edit(task, change),
            onApply: (change) => void apply(task, change),
            onDuplicate: async () => {
                setError("");
                const result = await runAction(
                    () => actions.duplicateTaskAction(task.id),
                    setError
                );
                if (result?.error) setError(result.error);
                refresh();
            },
            onDelete: () => setDeleting(task)
        };
    };

    return (
        <div className="flex min-w-0 flex-1 flex-col gap-5">
            <div>
                <h1 className="text-[1.0625rem] font-semibold tracking-tight">{t("home.title")}</h1>
                <p className="text-sm text-muted-foreground">{t("home.subtitle")}</p>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 max-sm:hidden">
                <Stat label={t("home.assigned")} value={counts.assigned} icon={ListChecks} />
                <Stat
                    label={t("home.dueToday")}
                    value={counts.dueToday}
                    icon={Clock}
                    tone="text-warning"
                />
                <Stat
                    label={t("home.overdue")}
                    value={counts.overdue}
                    icon={CircleAlert}
                    tone="text-danger"
                />
            </div>

            {timer && (
                <Card>
                    <CardBody className="flex flex-wrap items-center gap-3 p-4">
                        <Play className="size-4 text-primary" />
                        <div className="min-w-0 flex-[1_1_16rem]">
                            <p className="truncate text-sm font-medium">{timer.taskName}</p>
                            <p className="text-xs text-muted-foreground">
                                {t("home.runningSince", {
                                    time: format.time(timer.startedAt),
                                    elapsed: core.formatTimer(timer.elapsed)
                                })}
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={async () => {
                                await runAction(() => actions.stopTimerAction(), setError);
                                refresh();
                            }}
                            className="ms-auto inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs transition-colors hover:bg-muted"
                        >
                            <Square className="size-3.5" /> {t("timesheet.stop")}
                        </button>
                    </CardBody>
                </Card>
            )}

            {error && (
                <p
                    role="alert"
                    className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                >
                    {error}
                </p>
            )}

            {groups.length === 0 &&
                (hasSpaces ? (
                    <EmptyState
                        title={t("home.emptyTitle")}
                        description={t("home.emptyDescription")}
                    />
                ) : (
                    /* A first visit. "Open a list and put your name on
                       something" is advice about a list that does not exist -
                       and the hierarchy it assumes is obvious once you have seen
                       one of each and opaque before that, so the way out is a
                       press rather than an explanation. */
                    <EmptyState
                        title={t("home.firstTitle")}
                        description={t("home.firstDescription")}
                        action={
                            <>
                                <Button size="sm" disabled={starting} onClick={() => void start()}>
                                    {starting ? (
                                        <Loader2 className="size-4 animate-spin" />
                                    ) : (
                                        <Plus className="size-4" />
                                    )}
                                    {t("home.setUp")}
                                </Button>
                                {canManage && (
                                    <Button size="sm" variant="ghost" asChild>
                                        {/* The new-space form lives in the space tree beside this. */}
                                        <Link href="/tasks?new=space" scroll={false}>
                                            {t("home.doItMyself")}
                                        </Link>
                                    </Button>
                                )}
                            </>
                        }
                    />
                ))}

            {phone && (
                <PhoneTaskList
                    groups={groups.map((group) => ({
                        key: group.bucket,
                        label: optionLabel(t, "dueBucket", group.bucket),
                        tasks: group.tasks
                    }))}
                    commandsFor={commandsFor}
                    showLocation
                />
            )}
            {phone && lists.length > 0 && (
                <PhoneAddButton label={t("phone.newIn")} onClick={() => setAdding(true)} />
            )}
            {phone && (
                <Dialog open={adding} onOpenChange={setAdding}>
                    <DialogContent className="flex max-w-sm flex-col gap-1">
                        <DialogHeader>
                            <DialogTitle>{t("phone.newIn")}</DialogTitle>
                            <DialogDescription className="sr-only">
                                {t("phone.newIn")}
                            </DialogDescription>
                        </DialogHeader>
                        {lists.map((list) => (
                            <Link
                                key={list.id}
                                href={`/tasks/l/${list.id}?add=1`}
                                className="flex min-h-12 min-w-0 flex-col justify-center rounded-md px-2 py-1 text-sm active:bg-muted"
                            >
                                <span className="truncate">{list.name}</span>
                                {list.where && (
                                    <span className="truncate text-xs text-muted-foreground">
                                        {list.where}
                                    </span>
                                )}
                            </Link>
                        ))}
                    </DialogContent>
                </Dialog>
            )}

            {!phone &&
                groups.map((group) => (
                    <section key={group.bucket} className="flex flex-col gap-1 max-sm:hidden">
                        <h2
                            className={cn(
                                "text-sm font-medium",
                                group.bucket === "overdue" && "text-danger",
                                group.bucket === "today" && "text-warning"
                            )}
                        >
                            {optionLabel(t, "dueBucket", group.bucket)}
                            <span className="ms-2 text-xs font-normal text-muted-foreground">
                                {group.tasks.length}
                            </span>
                        </h2>
                        <ul className="divide-y divide-border rounded-lg border border-border">
                            {group.tasks.map((task) => {
                                const commands = commandsFor(task);
                                const row = (
                                    <li className="flex items-center gap-2 px-3 py-2">
                                        <StatusMarker
                                            statuses={contexts[task.spaceId]?.statuses ?? []}
                                            statusId={task.statusId}
                                            statusColor={task.statusColor}
                                            statusType={task.statusType}
                                            statusName={task.statusName}
                                            spaceId={task.spaceId}
                                            onChange={(statusId) => void edit(task, { statusId })}
                                        />
                                        {/* Name and where it lives, stacked: this
                                        screen mixes every space the reader can
                                        reach, and a task name on its own does
                                        not say which piece of work it is part
                                        of. The trail stays on a phone, where
                                        knowing that matters just as much. */}
                                        <div className="flex min-w-0 flex-1 flex-col">
                                            <button
                                                type="button"
                                                onClick={() => setOpenTaskId(task.id)}
                                                className="flex min-w-0 items-center gap-2 text-start"
                                            >
                                                <span className="hidden font-mono text-[0.6875rem] text-muted-foreground sm:inline">
                                                    {task.reference}
                                                </span>
                                                <span className="truncate text-sm">
                                                    {task.name}
                                                </span>
                                                <PriorityMark priority={task.priority} />
                                            </button>
                                            <TaskLocation task={task} />
                                        </div>
                                        <span className="hidden items-center gap-1 text-[0.6875rem] text-muted-foreground md:flex">
                                            <StatusDot color={task.statusColor} />
                                            {task.statusName}
                                        </span>
                                        <DueBadge
                                            dueDate={task.dueDate}
                                            statusType={task.statusType}
                                            timed={task.timed}
                                            format={format.date}
                                        />
                                        <AvatarStack people={task.assignees} size={20} />
                                    </li>
                                );
                                // Without its space's vocabulary there is nothing to
                                // offer on a right-click, so the row stays a row.
                                return commands ? (
                                    <TaskMenu key={task.id} commands={commands}>
                                        {row}
                                    </TaskMenu>
                                ) : (
                                    <Fragment key={task.id}>{row}</Fragment>
                                );
                            })}
                        </ul>
                    </section>
                ))}

            {openContext && (
                <TaskPanel
                    taskId={openTaskId}
                    context={openContext}
                    onClose={() => setOpenTaskId(null)}
                    onChanged={() => refresh()}
                />
            )}

            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => (open ? undefined : setDeleting(null))}
                name={deleting?.name ?? ""}
                kind="task"
                requireTyping={false}
                title={t("deleteTask.title")}
                question={t.rich("deleteTask.question", {
                    name: deleting?.name ?? "",
                    strong: (chunks) => (
                        <span key="name" className="font-medium text-foreground">
                            {chunks}
                        </span>
                    )
                })}
                description={t("deleteTask.description")}
                confirmLabel={t("deleteTask.title")}
                onConfirm={() => {
                    if (!deleting) return;
                    const id = deleting.id;
                    setDeleting(null);
                    void taskDepartures
                        .leave(id, () => actions.deleteTaskAction(id))
                        .then((said) => {
                            if (said === null) return refresh();
                            setError(said || tCommon("optimistic.failed"));
                        });
                }}
            />
        </div>
    );
}
