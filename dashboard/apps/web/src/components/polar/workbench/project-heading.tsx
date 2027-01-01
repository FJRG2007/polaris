"use client";

/** A group of the sidebar's tree: its name, what it can be asked to do, and the
 *  button that starts something in it. */

import * as ui from "@polaris/ui";
import { SIDE_ACTION } from "./side";
import { RepoMark } from "./repo-mark";
import { useRef, type ReactNode } from "react";
import type { PolarProjectRow } from "@/lib/polar/shared";
import type { TreeGroup } from "@/lib/polar/workbench/projects";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    ChevronRight,
    Copy,
    Ellipsis,
    EyeOff,
    MessageSquarePlus,
    Pencil,
    Plus,
    Share2,
    SquareTerminal,
    Trash2,
    Users
} from "lucide-react";

/** A project as the tree hands it back: one somebody made, or a repository that
 *  has no project of its own yet. */
export interface ProjectRef {
    readonly project: PolarProjectRow | null;
    readonly repo: string;
    readonly name: string;
}

/** What the chats' list lends the tree: the chats, and everything a project can
 *  be asked to do. */
export interface ProjectSlot {
    readonly projects: readonly PolarProjectRow[];
    /** The pinned chats; null for none. */
    readonly pinned: ReactNode;
    /** The chats filed under a project; null for none. */
    readonly chats: (projectId: string) => ReactNode;
    /** Reads a project's chats, the first time it is opened. */
    readonly show: (projectId: string, open: boolean) => void;
    /** The projects in the order they are drawn, for choosing a stretch. */
    readonly onOrder: (projectIds: readonly string[]) => void;
    /** Whether chats are chosen, and letting them go. */
    readonly choosing: boolean;
    readonly clear: () => void;
    readonly newChat: (ref: ProjectRef) => void;
    readonly newProject: () => void;
    readonly edit: (ref: ProjectRef) => void;
    readonly share: (project: PolarProjectRow) => void;
    readonly copy: (project: PolarProjectRow) => void;
    readonly remove: (project: PolarProjectRow) => void;
    /** Whether a drag carries chats, and which once it is dropped. */
    readonly drags: (data: DataTransfer) => boolean;
    readonly dragged: (data: DataTransfer) => string[] | null;
    readonly file: (ids: string[], ref: ProjectRef) => void;
}

const QUIET =
    "opacity-0 focus-visible:opacity-100 group-hover/head:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100";

export function ProjectHeading({
    group,
    target,
    open,
    canManage,
    slot,
    onToggle,
    onNew,
    onHide
}: {
    group: TreeGroup;
    target: ProjectRef;
    open: boolean;
    canManage: boolean;
    slot: ProjectSlot;
    onToggle: () => void;
    /** A new task in it. */
    onNew: () => void;
    onHide: () => void;
}) {
    const t = useTranslations("polar");
    const { project } = group;
    const { name } = target;
    const chosen = useRef<(() => void) | null>(null);
    /** Opens a dialog once the menu is gone, which would take the focus back. */
    const after = (run: () => void) => () => {
        chosen.current = run;
    };
    const own = project !== null && !project.shared;
    /** A task needs a place to work: a folder of chats has none. */
    const starts = canManage && !project?.shared && (group.repo !== "" || project === null);
    const adds = t(starts ? "bench.newTaskIn" : "history.projectNewChat", { name });
    return (
        <div className="group/head flex h-8 min-w-0 items-center rounded-lg pe-1 hover:bg-foreground/[0.06] [@media(pointer:coarse)]:h-11">
            <button
                type="button"
                aria-expanded={open}
                title={group.repo || name}
                onClick={onToggle}
                className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-start text-[0.8125rem] font-medium text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
                {group.kind === "project" ? (
                    <RepoMark
                        repo={group.repo}
                        name={name}
                        folder={project !== null && group.repo === ""}
                    />
                ) : null}
                <span className="min-w-0 truncate" title={name}>
                    {name}
                </span>
                {project?.shared ? (
                    <Users
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-label={t("history.projectShared")}
                    />
                ) : null}
                <ChevronRight
                    aria-hidden
                    className={ui.cn(
                        "size-3 shrink-0 text-muted-foreground transition-transform",
                        open && "rotate-90"
                    )}
                />
                {!open && group.rows.length > 0 ? (
                    <span className="ms-auto shrink-0 text-[0.6875rem] font-normal tabular-nums text-muted-foreground">
                        {group.rows.length}
                    </span>
                ) : null}
            </button>
            {group.kind === "project" ? (
                <ui.DropdownMenu>
                    <ui.DropdownMenuTrigger asChild>
                        <button
                            type="button"
                            aria-label={t("history.projectOptions")}
                            title={t("history.projectOptions")}
                            className={ui.cn(SIDE_ACTION, QUIET)}
                        >
                            <Ellipsis />
                        </button>
                    </ui.DropdownMenuTrigger>
                    <ui.DropdownMenuContent
                        align="end"
                        onCloseAutoFocus={(event) => {
                            const run = chosen.current;
                            if (!run) return;
                            chosen.current = null;
                            event.preventDefault();
                            run();
                        }}
                    >
                        {project?.shared ? (
                            <ui.DropdownMenuItem onSelect={() => slot.copy(project)}>
                                <Copy />
                                {t("history.projectCopy")}
                            </ui.DropdownMenuItem>
                        ) : null}
                        {starts ? (
                            <ui.DropdownMenuItem onSelect={onNew}>
                                <SquareTerminal />
                                {t("bench.newTask")}
                            </ui.DropdownMenuItem>
                        ) : null}
                        {own || (project === null && group.repo) ? (
                            <>
                                <ui.DropdownMenuItem onSelect={() => slot.newChat(target)}>
                                    <MessageSquarePlus />
                                    {t("bench.newChat")}
                                </ui.DropdownMenuItem>
                                <ui.DropdownMenuItem onSelect={after(() => slot.edit(target))}>
                                    <Pencil />
                                    {t("history.editProject")}
                                </ui.DropdownMenuItem>
                            </>
                        ) : null}
                        {own ? (
                            <ui.DropdownMenuItem onSelect={after(() => slot.share(project))}>
                                <Share2 />
                                {t("history.projectShare")}
                            </ui.DropdownMenuItem>
                        ) : null}
                        <ui.DropdownMenuItem onSelect={onHide}>
                            <EyeOff />
                            {t("bench.hideProject")}
                        </ui.DropdownMenuItem>
                        {own ? (
                            <>
                                <ui.DropdownMenuSeparator />
                                <ui.DropdownMenuItem
                                    variant="danger"
                                    onSelect={after(() => slot.remove(project))}
                                >
                                    <Trash2 />
                                    {t("history.projectDelete")}
                                </ui.DropdownMenuItem>
                            </>
                        ) : null}
                    </ui.DropdownMenuContent>
                </ui.DropdownMenu>
            ) : null}
            {group.kind === "project" && (starts || own) ? (
                <button
                    type="button"
                    aria-label={adds}
                    title={adds}
                    onClick={() => (starts ? onNew() : slot.newChat(target))}
                    className={ui.cn(SIDE_ACTION, QUIET)}
                >
                    <Plus />
                </button>
            ) : null}
        </div>
    );
}
