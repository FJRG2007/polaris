"use client";

/**
 * The groups of computers, beside the list: every computer, the ones in no
 * group, and each group with its count, the groups inside one folded under it.
 * Choosing one narrows the list to it (a group's own list includes the groups
 * inside it). Computers dragged from the list drop onto a group to be filed in
 * it, or onto "No group" to be taken out; the same is a menu in each row, so
 * nothing needs a pointer. Managers also make, rename, transfer and delete
 * groups here. The rail paints at once and the counts fill in behind it.
 */

import { useRemoteT } from "./i18n";
import { useState, type DragEvent, type ReactNode } from "react";
import { ALL_GROUPS, NO_GROUP, type GroupList, type GroupView } from "../model/groups";
import { ChevronDown, ChevronRight, Folder, FolderPlus, Monitor, MoreHorizontal } from "lucide-react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Skeleton, cn } from "@polaris/ui";

/** What a dragged row carries: the ids of the computers being moved. */
export const DRAG_TYPE = "application/x-polaris-computers";

export interface GroupsRailProps {
    readonly list: GroupList | null;
    readonly selected: string;
    readonly manager: boolean;
    readonly onSelect: (group: string) => void;
    readonly onCreate: (parent: GroupView | null) => void;
    readonly onRename: (group: GroupView) => void;
    readonly onTransfer: (group: GroupView) => void;
    readonly onDelete: (group: GroupView) => void;
    /** Computers were dropped on a group (null: out of every group). */
    readonly onDropComputers: (groupId: string | null, ids: string[]) => void;
}

/** The ids a drag carries, or null when it is not a drag of computers. */
function draggedIds(event: DragEvent): string[] | null {
    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return null;
    try {
        const parsed: unknown = JSON.parse(event.dataTransfer.getData(DRAG_TYPE) || "[]");
        return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
    } catch {
        return [];
    }
}

export function GroupsRail({ list, selected, manager, onSelect, onCreate, onRename, onTransfer, onDelete, onDropComputers }: GroupsRailProps) {
    const t = useRemoteT();
    const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
    // Narrow screens keep the rail folded away until it is asked for.
    const [shown, setShown] = useState(false);
    const [over, setOver] = useState<string | null>(null);
    const groups = list?.groups ?? [];
    const tops = groups.filter((group) => !group.parentId || !groups.some((one) => one.id === group.parentId));
    const inside = (parent: GroupView) => groups.filter((group) => group.parentId === parent.id);

    const fold = (id: string) =>
        setFolded((before) => {
            const next = new Set(before);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });

    /** A row that accepts dropped computers (a group, or "No group"), except where a drop cannot help. */
    const target = (id: string | null, key: string) => ({
        onDragOver: (event: DragEvent) => {
            if (!manager || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            setOver(key);
        },
        onDragLeave: () => setOver((current) => (current === key ? null : current)),
        onDrop: (event: DragEvent) => {
            const ids = draggedIds(event);
            setOver(null);
            if (!manager || !ids || ids.length === 0) return;
            event.preventDefault();
            onDropComputers(id, ids);
        }
    });

    const row = (key: string, label: string, count: number | null, icon: "all" | "none" | "group", extra?: { group: GroupView; indent: boolean; chevron?: ReactNode }) => {
        const on = selected === key;
        return (
            <div
                key={key}
                {...(key === ALL_GROUPS ? {} : target(key === NO_GROUP ? null : key, key))}
                className={cn(
                    "group/row flex min-w-0 items-center rounded-md text-sm",
                    extra?.indent ? "ms-5" : null,
                    on ? "bg-card-hover font-medium" : "hover:bg-card-hover",
                    over === key ? "outline outline-2 -outline-offset-2 outline-ring" : null
                )}
            >
                {extra?.chevron ?? <span className="size-6 shrink-0" aria-hidden />}
                <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pe-2 text-start"
                    aria-current={on ? "true" : undefined}
                    title={label}
                    onClick={() => onSelect(key)}
                >
                    {icon === "all" ? <Monitor className="size-4 shrink-0" aria-hidden /> : <Folder className="size-4 shrink-0" aria-hidden />}
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    {count !== null ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span> : null}
                </button>
                {extra && manager ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="sm" className="size-7 shrink-0 p-0" aria-label={t("groups.more", { name: extra.group.name })}>
                                <MoreHorizontal className="size-4 shrink-0" aria-hidden />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            {extra.group.parentId ? null : <DropdownMenuItem onSelect={() => onCreate(extra.group)}>{t("groups.newInside")}</DropdownMenuItem>}
                            <DropdownMenuItem onSelect={() => onRename(extra.group)}>{t("groups.rename")}</DropdownMenuItem>
                            {extra.group.parentId ? null : <DropdownMenuItem onSelect={() => onTransfer(extra.group)}>{t("actions.transfer")}</DropdownMenuItem>}
                            <DropdownMenuItem variant="danger" onSelect={() => onDelete(extra.group)}>{t("groups.delete")}</DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : null}
            </div>
        );
    };

    const group = (one: GroupView, indent: boolean) => {
        const children = indent ? [] : inside(one);
        const closed = folded.has(one.id);
        const chevron =
            children.length > 0 ? (
                <button
                    type="button"
                    className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                    aria-expanded={!closed}
                    aria-label={t(closed ? "groups.expand" : "groups.collapse", { name: one.name })}
                    onClick={() => fold(one.id)}
                >
                    {closed ? <ChevronRight className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
                </button>
            ) : undefined;
        return (
            <div key={one.id} className="flex min-w-0 flex-col">
                {row(one.id, one.name, one.count, "group", { group: one, indent, chevron })}
                {closed ? null : children.map((child) => group(child, true))}
            </div>
        );
    };

    return (
        <aside className="flex min-w-0 flex-col gap-1 lg:w-60 lg:shrink-0" aria-label={t("groups.title")}>
            <div className="flex items-center justify-between gap-2">
                <button type="button" className="flex min-w-0 items-center gap-1 text-xs font-medium uppercase text-muted-foreground lg:pointer-events-none" aria-expanded={shown} onClick={() => setShown((before) => !before)}>
                    <ChevronRight className={cn("size-3.5 shrink-0 transition-transform lg:hidden", shown ? "rotate-90" : null)} aria-hidden />
                    <span className="truncate">{t("groups.title")}</span>
                </button>
                {manager ? (
                    <Button variant="ghost" size="sm" className="shrink-0" onClick={() => onCreate(null)} aria-label={t("groups.new")} title={t("groups.new")}>
                        <FolderPlus className="size-4 shrink-0" aria-hidden />
                    </Button>
                ) : null}
            </div>
            <div className={cn("min-w-0 flex-col gap-0.5", shown ? "flex" : "hidden", "lg:flex")}>
                {row(ALL_GROUPS, t("groups.all"), list?.total ?? null, "all")}
                {row(NO_GROUP, t("groups.none"), list?.ungrouped ?? null, "none")}
                {list === null ? (
                    <div className="flex flex-col gap-2 px-2 py-1" aria-hidden>
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-4 w-1/2" />
                    </div>
                ) : (
                    tops.map((one) => group(one, false))
                )}
                {list !== null && groups.length === 0 && manager ? <p className="px-2 py-1 text-xs text-muted-foreground">{t("groups.empty")}</p> : null}
            </div>
        </aside>
    );
}
