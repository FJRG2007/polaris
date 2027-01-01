"use client";

/**
 * One Code session in the sidebar: what it is called, what it is doing, which
 * agent does it, where, and the pull request it opened. A press previews it in
 * a tab, a double press keeps it, and the middle button opens it beside.
 */

import { NOTE_LENGTH, type CardPart } from "@/lib/polar/workbench/layout";
import * as ui from "@polaris/ui";
import dynamic from "next/dynamic";
import { useContext, useRef, useState } from "react";
import { sendAction } from "@/lib/poll-fetch";
import { agentCliById } from "@polaris/core";
import { AgentLogo } from "@/components/logos";
import { useAppUrl } from "@/components/app-url";
import type { PolarCodeRow } from "@/lib/polar/code";
import { copyText } from "@/lib/context-menu/editing";
import { forkSessionAction } from "@/components/agents/sessions/actions";
import { sessionViewSubject } from "@/lib/notifications/view-subject";
import { RelativeTime } from "@/components/relative-time";
import type { TabTarget } from "@/lib/polar/workbench/layout";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { SelectKeys } from "@/components/polar/thread-selection";
import type { SessionActivity } from "@/lib/polar/code-activity-shape";
import { sessionTabState, StateMark } from "@/components/polar/workbench/tab-state";
import { HoverInfo } from "./hover-info";
import { sessionDetails } from "./session-info";
import { SessionActivityLines } from "@/components/polar/workbench/activity";
import { SessionDrag, SIDE_ACTION, type OpenFromList } from "@/components/polar/workbench/side";
import { SidebarKept } from "./sidebar-kept";
import {
    Send,
    Archive,
    ArrowDown,
    ArrowUp,
    Bell,
    BellOff,
    Columns2,
    Copy,
    Ellipsis,
    Link2,
    GitBranch,
    GitFork,
    GitPullRequest,
    Mail,
    MailOpen,
    Moon,
    Pencil,
    Pin,
    PinOff,
    Share2,
    Square,
    Trash2,
    StickyNote
} from "lucide-react";

const SendToSessionDialog = dynamic(() =>
    import("@/components/polar/session-lifecycle/send-dialog").then(
        (module) => module.SendToSessionDialog
    )
);

/** What a card's menu does besides opening and renaming. */
export interface SessionActions {
    readonly pin: (row: PolarCodeRow, pinned: boolean) => void;
    readonly markUnread: (row: PolarCodeRow, unread: boolean) => void;
    readonly share: (row: PolarCodeRow) => void;
    readonly stop: (row: PolarCodeRow) => void;
    readonly archive: (row: PolarCodeRow) => void;
    readonly remove: (row: PolarCodeRow) => void;
    /** Places it a step up or down; absent where it cannot be placed. */
    readonly move?: (row: PolarCodeRow, way: -1 | 1) => void;
}

export function SessionCard({
    row,
    activity,
    unread,
    current,
    hasTab,
    canManage,
    renaming,
    chosen,
    selecting,
    onPress,
    onOpen,
    onRename,
    onRenamed,
    actions,
    compact
}: {
    row: PolarCodeRow;
    /** What it is doing, while it runs. */
    activity: SessionActivity | undefined;
    unread: boolean;
    current: boolean;
    hasTab: boolean;
    canManage: boolean;
    renaming: boolean;
    chosen: boolean;
    /** Something is chosen, so every box stays on screen. */
    selecting: boolean;
    /** A press with its keys; `toggle` for the box. True when it chose instead
     *  of opening. */
    onPress: (keys: SelectKeys, toggle?: boolean) => boolean;
    onOpen: OpenFromList;
    onRename: () => void;
    onRenamed: (title: string | null) => void;
    actions: SessionActions;
    /** The title's line alone. */
    compact?: boolean;
}) {
    const t = useTranslations("polar");
    const state = sessionTabState(row, unread);
    const kept = useContext(SidebarKept);
    const muted = kept?.muted.has(row.id) ?? false;
    const shows = (part: CardPart) => !kept?.cardHidden.has(part);
    const note = kept?.notes[row.id] ?? "";
    const [noting, setNoting] = useState(false);
    const notes = useRef(false);
    const [messaging, setMessaging] = useState(false);
    const messages = useRef(false);
    const busy = state === "working" || state === "asking";
    const target: TabTarget = { kind: "session", sessionId: row.id };
    const agent = row.cli ? (agentCliById(row.cli)?.label ?? row.cli) : null;
    const renames = useRef(false);
    const drag = useContext(SessionDrag);
    const toast = ui.useToast();
    const appUrl = useAppUrl();
    const afterMenu = (event: Event) => {
        if (notes.current) {
            event.preventDefault();
            notes.current = false;
            setNoting(true);
        }
        if (messages.current) {
            event.preventDefault();
            messages.current = false;
            setMessaging(true);
        }
        if (!renames.current) return;
        event.preventDefault();
        renames.current = false;
        onRename();
    };
    const sleep = async () => {
        const answer = await sendAction<{ error?: string }>("/api/polar/code/machine", {
            action: "pause",
            sessionId: row.id
        }).catch(() => ({ error: t("bench.sleepFailed") }));
        toast.show({ title: answer.error ?? t("bench.slept") });
    };
    const forking = useRef(false);
    const fork = async () => {
        if (forking.current) return;
        forking.current = true;
        const answer = await forkSessionAction(row.id, undefined, { carry: "fork" }).catch(
            () => ({ id: undefined, error: t("bench.forkFailed") })
        );
        forking.current = false;
        if (answer.id) onOpen({ kind: "session", sessionId: answer.id }, { title: row.title });
        else toast.show({ title: answer.error ?? t("bench.forkFailed") });
    };
    const menu = (
        Item: typeof ui.DropdownMenuItem | typeof ui.ContextMenuItem,
        Separator: typeof ui.DropdownMenuSeparator | typeof ui.ContextMenuSeparator
    ) => (
        <>
            <Item onSelect={() => onOpen(target, { title: row.title, beside: true })}>
                <Columns2 />
                {t("bench.openBeside")}
            </Item>
            {canManage ? (
                <Item
                    onSelect={() => {
                        renames.current = true;
                    }}
                >
                    <Pencil />
                    {t("history.rename")}
                </Item>
            ) : null}
            {canManage ? (
                <Item
                    onSelect={() => {
                        messages.current = true;
                    }}
                >
                    <Send />
                    {t("bench.sendMessage")}
                </Item>
            ) : null}
            {kept ? (
                <Item
                    onSelect={() => {
                        notes.current = true;
                    }}
                >
                    <StickyNote />
                    {t("bench.note.menu")}
                </Item>
            ) : null}
            <Item onSelect={() => actions.pin(row, !row.pinnedAt)}>
                {row.pinnedAt ? <PinOff /> : <Pin />}
                {t(row.pinnedAt ? "history.unpin" : "history.pin")}
            </Item>
            {row.live && busy ? null : (
                <Item onSelect={() => actions.markUnread(row, !unread)}>
                    {unread ? <MailOpen /> : <Mail />}
                    {t(unread ? "bench.markRead" : "bench.markUnread")}
                </Item>
            )}
            <Item onSelect={() => actions.share(row)}>
                <Share2 />
                {t("history.share")}
            </Item>
            <Item
                onSelect={() =>
                    void copyText(`${appUrl}${sessionViewSubject(row.id)}`).then(
                        (copied) => {
                            if (copied) toast.show({ title: t("bench.linkCopied") });
                        }
                    )
                }
            >
                <Link2 />
                {t("bench.copyLink")}
            </Item>
            {canManage && row.repo ? (
                <Item onSelect={() => void fork()}>
                    <GitFork />
                    {t("bench.fork")}
                </Item>
            ) : null}
            {actions.move ? (
                <>
                    <Item onSelect={() => actions.move!(row, -1)}>
                        <ArrowUp />
                        {t("bench.moveUp")}
                    </Item>
                    <Item onSelect={() => actions.move!(row, 1)}>
                        <ArrowDown />
                        {t("bench.moveDown")}
                    </Item>
                </>
            ) : null}
            {kept ? (
                <Item onSelect={() => kept.setMuted(row.id, !muted)}>
                    {muted ? <Bell /> : <BellOff />}
                    {t(muted ? "bench.unmute" : "bench.mute")}
                </Item>
            ) : null}
            {row.live && canManage && !row.asleep && !busy ? (
                <Item onSelect={() => void sleep()}>
                    <Moon />
                    {t("bench.sleep")}
                </Item>
            ) : null}
            {row.pull || row.branch ? <Separator /> : null}
            {row.pull ? (
                <Item asChild>
                    <a href={row.pull.url} target="_blank" rel="noreferrer">
                        <GitPullRequest />
                        {t("bench.openPull")}
                    </a>
                </Item>
            ) : null}
            {row.branch ? (
                <Item
                    onSelect={() =>
                        void copyText(row.branch!).then((copied) => {
                            if (copied) toast.show({ title: t("bench.branchCopied") });
                        })
                    }
                >
                    <Copy />
                    {t("bench.copyBranch")}
                </Item>
            ) : null}
            <Separator />
            {row.live && canManage ? (
                <Item onSelect={() => actions.stop(row)}>
                    <Square />
                    {t("bench.stop")}
                </Item>
            ) : null}
            {row.live ? null : (
                <Item onSelect={() => actions.archive(row)}>
                    <Archive />
                    {t("history.archive")}
                </Item>
            )}
            {canManage || !row.live ? (
                <Item variant="danger" onSelect={() => actions.remove(row)}>
                    <Trash2 />
                    {t(row.live ? "code.deleteLive" : "history.delete")}
                </Item>
            ) : null}
        </>
    );
    return (
        <ui.ContextMenu>
            <ui.ContextMenuTrigger asChild>
                <HoverInfo
                    side="right"
                    info={
                        renaming || selecting
                            ? null
                            : sessionDetails(row, row.title || t("board.untitled"))
                    }
                    data-session-id={row.id}
                    data-current={current || undefined}
                    className={ui.cn(
                        "group/card relative my-px flex min-w-0 flex-col gap-1 rounded-lg px-2 py-1.5 transition-colors duration-fast",
                        chosen
                            ? "bg-primary/15"
                            : current
                              ? "bg-foreground/10"
                              : "hover:bg-foreground/[0.06]"
                    )}
                >
                    <div className="flex h-5 min-w-0 items-center gap-2">
                        {selecting ? (
                            <ui.Checkbox
                                checked={chosen}
                                aria-label={t("history.selectRow", { title: row.title })}
                                onClick={(event) => {
                                    event.stopPropagation();
                                    onPress(event, true);
                                }}
                                onChange={() => undefined}
                                className="relative z-[1]"
                            />
                        ) : null}
                        {renaming ? (
                            <CardRename title={row.title} onDone={onRenamed} />
                        ) : (
                            <button
                                type="button"
                                aria-current={current ? "true" : undefined}
                                data-session-open
                                onPointerDown={(event) => drag?.start(row.id, event)}
                                onMouseDown={(event) => {
                                    // A stretch is chosen, not the text between the presses.
                                    if (event.shiftKey) event.preventDefault();
                                }}
                                onClick={(event) => {
                                    if (drag?.dragged()) return;
                                    if (!onPress(event))
                                        onOpen(target, { title: row.title, preview: !hasTab });
                                }}
                                onDoubleClick={() => onOpen(target, { title: row.title })}
                                onKeyDown={(event) => {
                                    if (event.key !== "F2" || !canManage) return;
                                    event.preventDefault();
                                    onRename();
                                }}
                                onAuxClick={(event) => {
                                    if (event.button === 1)
                                        onOpen(target, { title: row.title, beside: true });
                                }}
                                className={ui.cn(
                                    "min-w-0 flex-1 truncate text-start text-[0.8125rem] outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-1 focus-visible:after:ring-ring",
                                    unread || state === "asking"
                                        ? "font-semibold text-foreground"
                                        : "text-foreground"
                                )}
                            >
                                {row.title || t("board.untitled")}
                            </button>
                        )}
                        <span className="relative flex shrink-0 items-center justify-end">
                            <span className="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground group-focus-within/card:opacity-0 group-hover/card:opacity-0 [@media(pointer:coarse)]:pe-10 [@media(pointer:coarse)]:opacity-100">
                                {busy ? null : (
                                    <RelativeTime iso={row.lastAt ?? row.createdAt} micro />
                                )}
                                {state === "off" || state === "done" ? null : (
                                    <StateMark state={state} plan={activity?.plan} />
                                )}
                            </span>
                            <ui.DropdownMenu>
                                <ui.DropdownMenuTrigger asChild>
                                    <button
                                        type="button"
                                        aria-label={t("history.options")}
                                        className={ui.cn(
                                            SIDE_ACTION,
                                            "absolute -end-1 z-[1] opacity-0 focus-visible:opacity-100 group-hover/card:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:opacity-100"
                                        )}
                                    >
                                        <Ellipsis />
                                    </button>
                                </ui.DropdownMenuTrigger>
                                <ui.DropdownMenuContent align="end" onCloseAutoFocus={afterMenu}>
                                    {menu(ui.DropdownMenuItem, ui.DropdownMenuSeparator)}
                                </ui.DropdownMenuContent>
                            </ui.DropdownMenu>
                        </span>
                    </div>
                    <div
                        className={ui.cn(
                            "flex h-4 min-w-0 items-center gap-1.5 text-[0.6875rem] text-muted-foreground",
                            compact && "hidden"
                        )}
                    >
                        {row.cli && agent && shows("agent") ? (
                            <span className="flex shrink-0 items-center" title={agent}>
                                <AgentLogo id={row.cli} label={agent} className="size-3.5" />
                            </span>
                        ) : null}
                        {row.branch && shows("branch") ? (
                            <>
                                <GitBranch className="size-3 shrink-0" aria-hidden />
                                <span className="min-w-0 truncate font-mono" title={row.branch}>
                                    {row.branch}
                                </span>
                            </>
                        ) : (
                            <span className="min-w-0 truncate" title={row.stateLabel}>
                                {row.stateLabel}
                            </span>
                        )}
                        {muted ? (
                            <BellOff
                                role="img"
                                aria-label={t("bench.muted")}
                                className="size-3 shrink-0"
                            />
                        ) : null}
                        {row.pull && shows("pull") ? (
                            <a
                                href={row.pull.url}
                                target="_blank"
                                rel="noreferrer"
                                title={t("bench.openPull")}
                                className="relative z-[1] ms-auto flex shrink-0 items-center gap-1 rounded tabular-nums hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                            >
                                <GitPullRequest className="size-3" aria-hidden />#{row.pull.number}
                            </a>
                        ) : null}
                    </div>
                    {activity && !compact && shows("activity") ? (
                        <SessionActivityLines activity={activity} />
                    ) : null}
                    {note ? (
                        <p className="truncate text-[0.6875rem] italic text-muted-foreground">
                            {note}
                        </p>
                    ) : null}
                </HoverInfo>
            </ui.ContextMenuTrigger>
            <ui.ContextMenuContent onCloseAutoFocus={afterMenu}>
                {menu(ui.ContextMenuItem, ui.ContextMenuSeparator)}
            </ui.ContextMenuContent>
            {messaging ? (
                <SendToSessionDialog
                    open
                    onOpenChange={setMessaging}
                    from={null}
                    to={row.id}
                />
            ) : null}
            {noting && kept ? (
                <NoteDialog
                    note={note}
                    onClose={() => setNoting(false)}
                    onSave={(next) => {
                        kept.setNote(row.id, next);
                        setNoting(false);
                    }}
                />
            ) : null}
        </ui.ContextMenu>
    );
}

function NoteDialog({
    note,
    onSave,
    onClose
}: {
    note: string;
    onSave: (note: string) => void;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const [text, setText] = useState(note);
    return (
        <ui.Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <ui.DialogContent aria-describedby={undefined}>
                <ui.DialogTitle>{t("bench.note.menu")}</ui.DialogTitle>
                <form
                    className="space-y-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        onSave(text);
                    }}
                >
                    <ui.Input
                        autoFocus
                        value={text}
                        maxLength={NOTE_LENGTH}
                        aria-label={t("bench.note.menu")}
                        placeholder={t("bench.note.hint")}
                        onChange={(event) => setText(event.target.value)}
                    />
                    <div className="flex justify-end">
                        <ui.Button type="submit" size="sm">
                            {t("bench.note.save")}
                        </ui.Button>
                    </div>
                </form>
            </ui.DialogContent>
        </ui.Dialog>
    );
}

function CardRename({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
    const t = useTranslations("polar");
    const [name, setName] = useState(title);
    const done = useRef(false);
    const finish = (value: string | null) => {
        if (done.current) return;
        done.current = true;
        onDone(value);
    };
    return (
        <input
            autoFocus
            value={name}
            maxLength={200}
            aria-label={t("history.rename")}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => finish(name.trim())}
            onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) finish(name.trim());
                if (event.key === "Escape") finish(null);
            }}
            className="relative z-[1] h-5 min-w-0 flex-1 rounded bg-background px-1 text-[0.8125rem] text-foreground outline-none ring-1 ring-ring"
        />
    );
}
