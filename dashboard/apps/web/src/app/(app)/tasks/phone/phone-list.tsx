"use client";

/**
 * Tasks as a phone reads them: grouped under headers that fold, one compact row
 * each. A tap opens the task, the circle completes it, a swipe right completes
 * it, a swipe left or a long press opens its actions as a bottom sheet.
 */

import * as core from "@polaris/core";
import { optionLabel } from "../option-label";
import type { TaskRow } from "@/lib/tasks/facts";
import type { TaskCommands } from "../views/task-actions";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { cn, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@polaris/ui";
import { AvatarStack, DueBadge, fromDateInput, PriorityMark, StatusIcon, TaskLocation } from "../pickers";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
    ArrowLeft,
    CalendarDays,
    Check,
    ChevronDown,
    ChevronRight,
    CircleDot,
    ExternalLink,
    Flag,
    Plus,
    Trash2
} from "lucide-react";

export interface PhoneGroup {
    readonly key: string;
    readonly label: string;
    readonly color?: string | null;
    readonly tasks: readonly TaskRow[];
}

/** Rows drawn per group before more are asked for. */
const PAGE = 40;
const LONG_PRESS_MS = 450;
const SWIPE_PX = 72;
const MOVE_PX = 8;

const FINISHED: readonly core.TaskStatusType[] = ["done", "closed"];

/** The status a completion toggle moves to: finished work reopens, the rest is
 *  done. Null when the space has no status of that kind. */
export function toggleStatusId(commands: TaskCommands): string | null {
    const wanted: readonly core.TaskStatusType[] = FINISHED.includes(commands.task.statusType)
        ? ["open", "active"]
        : FINISHED;
    for (const type of wanted) {
        const status = commands.context.statuses.find((entry) => entry.type === type);
        if (status) return status.id;
    }
    return null;
}

export function PhoneTaskList({
    groups,
    commandsFor,
    showLocation = false
}: {
    groups: readonly PhoneGroup[];
    /** Null where a task's space offers nothing to change. */
    commandsFor: (task: TaskRow) => TaskCommands | null;
    showLocation?: boolean;
}) {
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
    const [acting, setActing] = useState<TaskRow | null>(null);
    const actingCommands = acting ? commandsFor(acting) : null;

    return (
        <div className="flex min-w-0 flex-col gap-3">
            {groups.map((group) => {
                const open = !folded.has(group.key);
                return (
                    <section key={group.key} className="min-w-0">
                        <h2 className="sticky top-0 z-10 bg-background">
                            <button
                                type="button"
                                aria-expanded={open}
                                onClick={() => {
                                    const next = new Set(folded);
                                    if (open) next.add(group.key);
                                    else next.delete(group.key);
                                    setFolded(next);
                                }}
                                className="flex min-h-11 w-full min-w-0 items-center gap-2 text-start text-sm font-semibold"
                            >
                                {open ? (
                                    <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                                ) : (
                                    <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" />
                                )}
                                {group.color && (
                                    <span
                                        aria-hidden="true"
                                        className="size-2.5 shrink-0 rounded-full"
                                        style={{ backgroundColor: group.color }}
                                    />
                                )}
                                <span className="min-w-0 truncate" title={group.label}>{group.label}</span>
                                <span className="shrink-0 text-xs font-normal text-muted-foreground">
                                    {group.tasks.length}
                                </span>
                            </button>
                        </h2>
                        {open && (
                            <Rows tasks={group.tasks}>
                                {(task) => (
                                    <PhoneRow
                                        key={task.id}
                                        task={task}
                                        commands={commandsFor(task)}
                                        showLocation={showLocation}
                                        onActions={() => setActing(task)}
                                    />
                                )}
                            </Rows>
                        )}
                    </section>
                );
            })}
            {actingCommands && <ActionSheet commands={actingCommands} onClose={() => setActing(null)} />}
        </div>
    );
}

/** A group's rows, a page at a time, the next one drawn as its end scrolls near. */
function Rows({ tasks, children }: { tasks: readonly TaskRow[]; children: (task: TaskRow) => ReactNode }) {
    const t = useTranslations("tasks");
    const [shown, setShown] = useState(PAGE);
    const more = useRef<HTMLButtonElement>(null);
    const hidden = tasks.length - shown;

    useEffect(() => {
        const node = more.current;
        if (!node || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) setShown((count) => count + PAGE);
            },
            { rootMargin: "400px" }
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [shown]);

    return (
        <>
            <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                {tasks.slice(0, shown).map(children)}
            </ul>
            {hidden > 0 && (
                <button
                    ref={more}
                    type="button"
                    onClick={() => setShown((count) => count + PAGE)}
                    className="min-h-11 w-full text-sm text-muted-foreground"
                >
                    {t("phone.more", { count: hidden })}
                </button>
            )}
        </>
    );
}

function PhoneRow({
    task,
    commands,
    showLocation,
    onActions
}: {
    task: TaskRow;
    commands: TaskCommands | null;
    showLocation: boolean;
    onActions: () => void;
}) {
    const t = useTranslations("tasks");
    const format = useDisplayFormat();
    const [offset, setOffset] = useState(0);
    const press = useRef<{ x: number; y: number; timer: number; swiping: boolean; dx: number } | null>(null);
    /** Set once a press became something else, so its click opens nothing. */
    const swallow = useRef(false);
    const editable = commands?.canEdit === true;
    const toggleId = commands && editable ? toggleStatusId(commands) : null;
    const finished = FINISHED.includes(task.statusType);
    const toggle = () => {
        if (toggleId) commands?.onEdit({ statusId: toggleId });
    };

    /** Drops the press and puts the row back; returns how far it was dragged. */
    function end(): number {
        const current = press.current;
        if (current) window.clearTimeout(current.timer);
        press.current = null;
        setOffset(0);
        return current?.dx ?? 0;
    }
    useEffect(() => () => window.clearTimeout(press.current?.timer), []);

    function down(event: ReactPointerEvent): void {
        swallow.current = false;
        if (!commands) return;
        const timer = window.setTimeout(() => {
            swallow.current = true;
            press.current = null;
            onActions();
        }, LONG_PRESS_MS);
        press.current = { x: event.clientX, y: event.clientY, timer, swiping: false, dx: 0 };
    }

    function move(event: ReactPointerEvent): void {
        const current = press.current;
        if (!current) return;
        const dx = event.clientX - current.x;
        const dy = event.clientY - current.y;
        if (!current.swiping) {
            if (Math.abs(dx) < MOVE_PX && Math.abs(dy) < MOVE_PX) return;
            window.clearTimeout(current.timer);
            swallow.current = true;
            // Mostly vertical is the list scrolling.
            if (Math.abs(dy) > Math.abs(dx) || !editable) {
                press.current = null;
                return;
            }
            current.swiping = true;
        }
        current.dx = dx;
        setOffset(Math.max(-SWIPE_PX * 1.5, Math.min(SWIPE_PX * 1.5, dx)));
    }

    function up(): void {
        const moved = end();
        if (moved >= SWIPE_PX) toggle();
        else if (moved <= -SWIPE_PX) onActions();
    }

    return (
        <li className="relative overflow-hidden">
            {offset !== 0 && (
                <div
                    aria-hidden="true"
                    className={cn(
                        "absolute inset-0 flex items-center px-4",
                        offset > 0 ? "justify-start bg-success-soft text-success-ink" : "justify-end bg-muted text-foreground"
                    )}
                >
                    {offset > 0 ? <Check className="size-5" /> : <CircleDot className="size-5" />}
                </div>
            )}
            <div
                className="relative flex min-w-0 touch-pan-y select-none items-center gap-1 bg-background pe-3 [-webkit-touch-callout:none]"
                style={offset ? { transform: `translateX(${offset}px)` } : undefined}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={() => void end()}
                onContextMenu={(event) => event.preventDefault()}
            >
                <button
                    type="button"
                    disabled={!toggleId}
                    aria-pressed={finished}
                    aria-label={
                        finished
                            ? t("phone.reopen", { name: task.name })
                            : t("phone.complete", { name: task.name })
                    }
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={toggle}
                    className="grid size-11 shrink-0 place-items-center"
                >
                    <StatusIcon color={task.statusColor} type={task.statusType} size={20} />
                </button>
                <button
                    type="button"
                    onClick={() => {
                        if (swallow.current) swallow.current = false;
                        else commands?.onOpen();
                    }}
                    className="flex min-h-14 min-w-0 flex-1 flex-col justify-center gap-1 py-2 text-start"
                >
                    <span
                        className={cn(
                            "line-clamp-2 break-words text-sm",
                            finished && "text-muted-foreground line-through"
                        )}
                    >
                        {task.name}
                    </span>
                    {(task.dueDate || task.priority !== "none") && (
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                            <DueBadge
                                dueDate={task.dueDate}
                                statusType={task.statusType}
                                timed={task.timed}
                                format={format.date}
                            />
                            <PriorityMark priority={task.priority} />
                        </span>
                    )}
                </button>
                <AvatarStack people={task.assignees} size={24} />
            </div>
            {showLocation && (
                <div className="min-w-0 pb-2 pe-3 ps-12">
                    <TaskLocation task={task} />
                </div>
            )}
        </li>
    );
}

const SHEET_ROW =
    "flex min-h-12 w-full min-w-0 items-center gap-3 rounded-md px-2 text-start text-sm active:bg-muted [&_svg]:shrink-0";

function ActionRow({
    icon,
    label,
    onClick,
    picked,
    danger
}: {
    icon: ReactNode;
    label: string;
    onClick: () => void;
    picked?: boolean;
    danger?: boolean;
}) {
    return (
        <button type="button" className={cn(SHEET_ROW, danger && "text-danger")} onClick={onClick}>
            {icon}
            <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
            {picked && <Check className="size-4 text-primary" />}
        </button>
    );
}

/** yyyy-mm-dd for a day `days` from today, on the reader's own clock. */
function dayFromNow(days: number): string {
    const day = new Date();
    day.setDate(day.getDate() + days);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

const DUE_CHOICES = [
    ["phone.today", 0],
    ["phone.tomorrow", 1],
    ["phone.nextWeek", 7]
] as const;

/** A task's actions. One sheet whose contents change, never one over another. */
function ActionSheet({ commands, onClose }: { commands: TaskCommands; onClose: () => void }) {
    const t = useTranslations("tasks");
    const [page, setPage] = useState<"root" | "status" | "priority" | "due">("root");
    const { task, context, canEdit } = commands;
    const choose = (run: () => void) => () => {
        onClose();
        run();
    };

    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent className="flex max-w-sm flex-col gap-1">
                <DialogHeader>
                    <DialogTitle className="truncate pe-8">{task.name}</DialogTitle>
                    <DialogDescription className="sr-only">{t("phone.actions")}</DialogDescription>
                </DialogHeader>
                {page !== "root" && (
                    <ActionRow
                        icon={<ArrowLeft className="size-4 rtl:rotate-180" />}
                        label={t("phone.back")}
                        onClick={() => setPage("root")}
                    />
                )}
                {page === "root" && (
                    <>
                        <ActionRow
                            icon={<ExternalLink className="size-4" />}
                            label={t("phone.open")}
                            onClick={choose(commands.onOpen)}
                        />
                        {canEdit && (
                            <>
                                <ActionRow
                                    icon={<CircleDot className="size-4" />}
                                    label={t("pickers.status")}
                                    onClick={() => setPage("status")}
                                />
                                <ActionRow
                                    icon={<Flag className="size-4" />}
                                    label={t("pickers.priority")}
                                    onClick={() => setPage("priority")}
                                />
                                <ActionRow
                                    icon={<CalendarDays className="size-4" />}
                                    label={t("pickers.dueDate")}
                                    onClick={() => setPage("due")}
                                />
                                <ActionRow
                                    danger
                                    icon={<Trash2 className="size-4" />}
                                    label={t("deleteTask.title")}
                                    onClick={choose(commands.onDelete)}
                                />
                            </>
                        )}
                    </>
                )}
                {page === "status" &&
                    context.statuses.map((status) => (
                        <ActionRow
                            key={status.id}
                            icon={<StatusIcon color={status.color} type={status.type} size={16} />}
                            label={status.name}
                            picked={status.id === task.statusId}
                            onClick={choose(() => commands.onEdit({ statusId: status.id }))}
                        />
                    ))}
                {page === "priority" &&
                    core.TASK_PRIORITIES.map((priority) => (
                        <ActionRow
                            key={priority}
                            icon={<PriorityMark priority={priority} />}
                            label={optionLabel(t, "priority", priority)}
                            picked={priority === task.priority}
                            onClick={choose(() => commands.onEdit({ priority }))}
                        />
                    ))}
                {page === "due" && (
                    <>
                        {DUE_CHOICES.map(([key, days]) => (
                            <ActionRow
                                key={key}
                                icon={<CalendarDays className="size-4" />}
                                label={t(key)}
                                onClick={choose(() =>
                                    commands.onEdit({ dueDate: fromDateInput(dayFromNow(days)) })
                                )}
                            />
                        ))}
                        {task.dueDate && (
                            <ActionRow
                                icon={<Trash2 className="size-4" />}
                                label={t("pickers.clearDueDate")}
                                onClick={choose(() => commands.onEdit({ dueDate: null }))}
                            />
                        )}
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}

/** The button a new task starts from, where a thumb already is. */
export function PhoneAddButton({ label, onClick }: { label: string; onClick: () => void }) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            onClick={onClick}
            className="fixed bottom-[calc(5rem+var(--safe-bottom))] end-[calc(1rem+var(--safe-end))] z-30 grid size-14 place-items-center rounded-full bg-primary text-primary-foreground shadow-modal sm:hidden"
        >
            <Plus className="size-6" aria-hidden="true" />
        </button>
    );
}
