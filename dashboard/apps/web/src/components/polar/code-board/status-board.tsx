"use client";

/**
 * The board by the person's own statuses: a column each, and one for the tasks
 * not placed. A card is dragged between columns, or moved from its menu; both
 * show at once and are taken back if Polaris refuses.
 */

import * as ui from "@polaris/ui";
import { useEffect, useState } from "react";
import * as own from "@/lib/polar/board-statuses";
import type { BoardCard } from "@/lib/polar/code-board";
import { readPoll, sendAction } from "@/lib/poll-fetch";
import { useConfirm } from "@/components/confirm-dialog";
import { TAB_COLORS } from "@/lib/polar/workbench/layout";
import { readStored, writeStored } from "@/lib/polar/stored";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { tabColor } from "@/components/polar/workbench/tab-color";
import { SessionCard } from "@/components/polar/code-board/board-column";
import {
    ArrowLeft,
    ArrowRight,
    Check,
    Circle,
    CircleDot,
    Clock,
    Ellipsis,
    Eye,
    Flag,
    MoveRight,
    Pause,
    Pencil,
    Plus,
    Star,
    Trash2
} from "lucide-react";

const PATH = "/api/polar/board-statuses";
const CACHE_KEY = "polar.board.statuses";
const DRAGGED = "application/x-polar-task";

const ICONS: Record<own.StatusIcon, typeof Circle> = {
    dot: CircleDot,
    circle: Circle,
    clock: Clock,
    eye: Eye,
    flag: Flag,
    star: Star,
    check: Check,
    pause: Pause
};

function cached(): own.OwnBoard | null {
    try {
        const parsed = own.ownBoardSchema.safeParse(JSON.parse(readStored(CACHE_KEY) ?? ""));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** The board, drawn from what was last read, and changed at once. */
function useOwnBoard() {
    const t = useTranslations("polar");
    const toast = ui.useToast();
    const [board, setBoard] = useState<own.OwnBoard | null>(null);
    const [failed, setFailed] = useState(false);
    const [turn, setTurn] = useState(0);
    const keep = (next: own.OwnBoard) => {
        setBoard(next);
        writeStored(CACHE_KEY, JSON.stringify(next));
    };
    useEffect(() => {
        const controller = new AbortController();
        setBoard((now) => now ?? cached());
        setFailed(false);
        readPoll<own.OwnBoard>(PATH, {}, controller.signal)
            .then((fresh) => keep(own.storedBoard(fresh)))
            .catch(() => {
                if (!controller.signal.aborted) setFailed(true);
            });
        return () => controller.abort();
    }, [turn]);
    const apply = async (change: own.BoardChange) => {
        if (!board) return;
        keep(own.changedBoard(board, change));
        const answer = await sendAction<own.OwnBoard | { error: string }>(PATH, change).catch(
            () => null
        );
        if (answer && "statuses" in answer) return;
        // Read again: another change may have landed since the one refused.
        toast.show({ title: t("board.own.saveFailed") });
        setTurn((now) => now + 1);
    };
    return { board, failed, apply, retry: () => setTurn((now) => now + 1) };
}

export function StatusBoard({
    cards,
    loading,
    viewerId,
    more
}: {
    cards: readonly BoardCard[];
    loading: boolean;
    viewerId: string;
    /** Reads older finished tasks; null when there are none. */
    more: (() => void) | null;
}) {
    const t = useTranslations("polar");
    const { board, failed, apply, retry } = useOwnBoard();
    const [editing, setEditing] = useState<own.OwnStatus | "new" | null>(null);
    const [over, setOver] = useState<string | null>(null);
    const [confirm, confirmDialog] = useConfirm();

    if (!board)
        return failed ? (
            <div role="alert" className="space-y-2 text-[0.8125rem] text-muted-foreground">
                <p>{t("board.loadFailed")}</p>
                <ui.Button size="sm" variant="outline" onClick={retry}>
                    {t("code.retry")}
                </ui.Button>
            </div>
        ) : (
            <div className="flex gap-3" aria-busy>
                {[0, 1, 2].map((each) => (
                    <ui.Skeleton key={each} className="h-40 w-72 shrink-0 rounded-lg" />
                ))}
            </div>
        );

    const columns: (own.OwnStatus | null)[] = [null, ...board.statuses];
    const of = (status: own.OwnStatus | null) =>
        cards.filter((card) => (board.placed[card.id] ?? null) === (status?.id ?? null));
    const place = (sessionId: string, statusId: string | null) => {
        if ((board.placed[sessionId] ?? null) === statusId) return;
        void apply({ op: "place", sessionId, statusId });
    };
    const remove = async (status: own.OwnStatus) => {
        const yes = await confirm({
            title: t("board.own.removeTitle", { name: status.name }),
            description: t("board.own.removeBody"),
            confirmLabel: t("board.own.remove"),
            danger: true
        });
        if (yes) void apply({ op: "remove", statusId: status.id });
    };
    return (
        <div className="flex min-h-0 min-w-0 flex-1 gap-3 overflow-x-auto overscroll-x-contain">
            {confirmDialog}
            {columns.map((status, index) => {
                const key = status?.id ?? "";
                const Icon = status ? ICONS[status.icon] : Circle;
                const list = of(status);
                const name = status?.name ?? t("board.own.none");
                return (
                    <section
                        key={key}
                        aria-label={name}
                        onDragOver={(event) => {
                            if (!event.dataTransfer.types.includes(DRAGGED)) return;
                            event.preventDefault();
                            setOver(key);
                        }}
                        onDragLeave={(event) => {
                            if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                                setOver(null);
                        }}
                        onDrop={(event) => {
                            const id = event.dataTransfer.getData(DRAGGED);
                            setOver(null);
                            // Only a card of this board: anything can be dragged in.
                            if (!cards.some((card) => card.id === id)) return;
                            event.preventDefault();
                            place(id, status?.id ?? null);
                        }}
                        className={ui.cn(
                            "flex min-h-0 w-72 max-w-[85vw] shrink-0 flex-col rounded-lg bg-muted/40",
                            over === key && "ring-1 ring-inset ring-primary"
                        )}
                    >
                        <div className="flex min-w-0 shrink-0 items-center gap-2 px-3 pb-1 pt-2">
                            <span
                                aria-hidden
                                className={ui.cn(
                                    "flex size-5 shrink-0 items-center justify-center rounded-full",
                                    status ? "text-foreground" : "text-muted-foreground"
                                )}
                            >
                                <Icon className="size-3.5" />
                            </span>
                            {status ? (
                                <span
                                    aria-hidden
                                    className="h-3 w-[3px] shrink-0 rounded-full"
                                    style={tabColor(status.color)}
                                />
                            ) : null}
                            <h2 className="min-w-0 truncate text-[0.8125rem] font-medium" title={name}>
                                {name}
                            </h2>
                            {loading ? null : (
                                <span className="text-[0.75rem] tabular-nums text-foreground-subtle">
                                    {list.length}
                                </span>
                            )}
                            {status ? (
                                <ui.DropdownMenu>
                                    <ui.DropdownMenuTrigger asChild>
                                        <ui.Button
                                            variant="ghost"
                                            size="sm"
                                            aria-label={t("board.own.options", { name })}
                                            className="ms-auto size-7 p-0 [@media(pointer:coarse)]:size-11"
                                        >
                                            <Ellipsis className="size-4" />
                                        </ui.Button>
                                    </ui.DropdownMenuTrigger>
                                    <ui.DropdownMenuContent align="end">
                                        <ui.DropdownMenuItem onSelect={() => setEditing(status)}>
                                            <Pencil />
                                            {t("board.own.edit")}
                                        </ui.DropdownMenuItem>
                                        <ui.DropdownMenuItem
                                            disabled={index <= 1}
                                            onSelect={() =>
                                                void apply({ op: "shift", statusId: status.id, way: -1 })
                                            }
                                        >
                                            <ArrowLeft />
                                            {t("board.own.left")}
                                        </ui.DropdownMenuItem>
                                        <ui.DropdownMenuItem
                                            disabled={index === columns.length - 1}
                                            onSelect={() =>
                                                void apply({ op: "shift", statusId: status.id, way: 1 })
                                            }
                                        >
                                            <ArrowRight />
                                            {t("board.own.right")}
                                        </ui.DropdownMenuItem>
                                        <ui.DropdownMenuItem
                                            variant="danger"
                                            onSelect={() => void remove(status)}
                                        >
                                            <Trash2 />
                                            {t("board.own.remove")}
                                        </ui.DropdownMenuItem>
                                    </ui.DropdownMenuContent>
                                </ui.DropdownMenu>
                            ) : null}
                        </div>
                        <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-2">
                            {loading ? (
                                <ui.Skeleton className="h-24 rounded-lg" />
                            ) : (
                                list.map((card) => (
                                    <li
                                        key={card.id}
                                        draggable
                                        onDragStart={(event) => {
                                            event.dataTransfer.setData(DRAGGED, card.id);
                                            event.dataTransfer.effectAllowed = "move";
                                        }}
                                        onDragEnd={() => setOver(null)}
                                    >
                                        <SessionCard card={card} viewerId={viewerId} />
                                        {board.statuses.length > 0 ? (
                                            <MoveMenu
                                                statuses={board.statuses}
                                                at={board.placed[card.id] ?? null}
                                                onMove={(statusId) => place(card.id, statusId)}
                                            />
                                        ) : null}
                                    </li>
                                ))
                            )}
                            {!status && more ? (
                                <li>
                                    <ui.Button variant="ghost" size="sm" className="w-full" onClick={more}>
                                        {t("board.moreDone")}
                                    </ui.Button>
                                </li>
                            ) : null}
                        </ul>
                    </section>
                );
            })}
            {board.statuses.length < own.STATUSES_MOST ? (
                <ui.Button
                    variant="outline"
                    size="sm"
                    className="shrink-0 [@media(pointer:coarse)]:h-11"
                    onClick={() => setEditing("new")}
                >
                    <Plus className="size-4" />
                    {t("board.own.add")}
                </ui.Button>
            ) : null}
            {editing ? (
                <StatusDialog
                    status={editing === "new" ? null : editing}
                    onClose={() => setEditing(null)}
                    onSave={(status) => {
                        setEditing(null);
                        void apply({ op: "save", status });
                    }}
                />
            ) : null}
        </div>
    );
}

function MoveMenu({
    statuses,
    at,
    onMove
}: {
    statuses: readonly own.OwnStatus[];
    at: string | null;
    onMove: (statusId: string | null) => void;
}) {
    const t = useTranslations("polar");
    return (
        <ui.DropdownMenu>
            <ui.DropdownMenuTrigger asChild>
                <ui.Button
                    variant="ghost"
                    size="sm"
                    className="mt-0.5 h-7 text-xs text-muted-foreground [@media(pointer:coarse)]:h-11"
                >
                    <MoveRight className="size-3.5 rtl:rotate-180" />
                    {t("board.own.move")}
                </ui.Button>
            </ui.DropdownMenuTrigger>
            <ui.DropdownMenuContent align="start">
                {[{ id: null, name: t("board.own.none") }, ...statuses].map((each) => (
                    <ui.DropdownMenuItem
                        key={each.id ?? ""}
                        disabled={each.id === at}
                        onSelect={() => onMove(each.id)}
                    >
                        {each.name}
                    </ui.DropdownMenuItem>
                ))}
            </ui.DropdownMenuContent>
        </ui.DropdownMenu>
    );
}

function StatusDialog({
    status,
    onSave,
    onClose
}: {
    status: own.OwnStatus | null;
    onSave: (status: own.OwnStatus) => void;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const [name, setName] = useState(status?.name ?? "");
    const [color, setColor] = useState(status?.color ?? "blue");
    const [icon, setIcon] = useState<own.StatusIcon>(status?.icon ?? "dot");
    const ready = name.trim().length > 0;
    const title = t(status ? "board.own.edit" : "board.own.add");
    return (
        <ui.Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <ui.DialogContent aria-describedby={undefined}>
                <ui.DialogTitle>{title}</ui.DialogTitle>
                <form
                    className="space-y-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!ready) return;
                        onSave({
                            id: status?.id ?? crypto.randomUUID().replaceAll("-", ""),
                            name: name.trim(),
                            color,
                            icon
                        });
                    }}
                >
                    <ui.Input
                        autoFocus
                        value={name}
                        maxLength={40}
                        aria-label={t("board.own.name")}
                        placeholder={t("board.own.name")}
                        onChange={(event) => setName(event.target.value)}
                    />
                    <div role="radiogroup" aria-label={t("board.own.color")} className="flex flex-wrap gap-1">
                        {TAB_COLORS.map((each) => (
                            <button
                                key={each}
                                type="button"
                                role="radio"
                                aria-checked={color === each}
                                aria-label={t(`bench.colors.${each}`)}
                                onClick={() => setColor(each)}
                                className={ui.cn(
                                    "flex size-8 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11",
                                    color === each && "bg-foreground/10 ring-1 ring-foreground"
                                )}
                            >
                                <span className="size-4 rounded-full" style={tabColor(each)} />
                            </button>
                        ))}
                    </div>
                    <div role="radiogroup" aria-label={t("board.own.icon")} className="flex flex-wrap gap-1">
                        {own.STATUS_ICONS.map((each) => {
                            const Icon = ICONS[each];
                            return (
                                <button
                                    key={each}
                                    type="button"
                                    role="radio"
                                    aria-checked={icon === each}
                                    aria-label={t(`board.own.icons.${each}`)}
                                    onClick={() => setIcon(each)}
                                    className={ui.cn(
                                        "flex size-8 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11",
                                        icon === each && "bg-foreground/10 ring-1 ring-foreground"
                                    )}
                                >
                                    <Icon className="size-4" />
                                </button>
                            );
                        })}
                    </div>
                    <div className="flex justify-end">
                        <ui.Button type="submit" size="sm" disabled={!ready}>
                            {t("board.own.save")}
                        </ui.Button>
                    </div>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
