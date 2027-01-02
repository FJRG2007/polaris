"use client";

/**
 * The tabs of one group: what each shows, its state, and everything that can be
 * done to it - drag, pin, color, rename, split, close by scope. The row to its
 * right holds the buttons of the tab on screen and the group's own.
 */

import { popOutUrl } from "@/lib/polar/workbench/pop-out";
import * as ui from "@polaris/ui";
import { tabColor } from "./tab-color";
import type { TabDrag } from "./use-tab-drag";
import { copyText } from "@/lib/context-menu/editing";
import { HoverInfo, type HoverDetails } from "./hover-info";
import type { ChangeLayout } from "@/lib/polar/workbench/layout-keeper";
import * as bench from "@/lib/polar/workbench/layout";
import { StateMark, type TabState, type TurnPlan } from "./tab-state";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type KeyboardEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    type RefObject
} from "react";
import {
    ArrowLeft,
    ArrowRight,
    ChevronLeft,
    ChevronRight,
    Code2,
    Columns2,
    Copy,
    CopyPlus,
    ExternalLink,
    FileCode2,
    FileX2,
    Fingerprint,
    Globe,
    FolderTree,
    GitCompare,
    Monitor,
    SquareTerminal,
    Ellipsis,
    MessageSquare,
    PanelRight,
    Pencil,
    Pin,
    PinOff,
    Plus,
    RotateCcw,
    Rows2,
    Search,
    SquareSplitHorizontal,
    X
} from "lucide-react";

/** What a tab is drawn with, worked out by the workbench from its lists. */
export interface TabFace {
    readonly icon: ReactNode;
    readonly title: string;
    /** The longer name, for the tooltip. */
    readonly full: string;
    readonly state: TabState | null;
    /** How far the turn's plan is, while one runs. */
    readonly plan?: TurnPlan | null;
    /** Something typed in it is not saved. */
    readonly unsaved?: boolean;
    /** What the card under the resting pointer says. */
    readonly info?: HoverDetails;
}

/** Icon buttons on the strip; full-size targets on a touch screen. */
export const STRIP_BUTTON =
    "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors duration-fast hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [@media(pointer:coarse)]:size-11 [&_svg]:size-4 [&_svg]:shrink-0";

/** Whether the tabs do not fit, and which way there are more. */
function useOverflow(row: RefObject<HTMLDivElement | null>, count: number) {
    const [more, setMore] = useState({
        over: false,
        back: false,
        forward: false,
        /** The thumb of the indicator, as shares of the strip. */
        from: 0,
        size: 1
    });
    useEffect(() => {
        const list = row.current;
        if (!list) return;
        const measure = () => {
            const hidden = list.scrollWidth - list.clientWidth;
            const at = Math.abs(list.scrollLeft);
            const all = list.scrollWidth || 1;
            const next = {
                over: hidden > 1,
                back: at > 1,
                forward: at < hidden - 1,
                from: at / all,
                size: Math.min(1, list.clientWidth / all)
            };
            setMore((now) =>
                now.over === next.over &&
                now.back === next.back &&
                now.forward === next.forward &&
                now.from === next.from &&
                now.size === next.size
                    ? now
                    : next
            );
        };
        measure();
        list.addEventListener("scroll", measure, { passive: true });
        const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
        observer?.observe(list);
        return () => {
            list.removeEventListener("scroll", measure);
            observer?.disconnect();
        };
    }, [row, count]);
    return more;
}

export function TabStrip({
    onGoTo,
    layout,
    group,
    faceOf,
    change,
    drag,
    onDragStart,
    dragged,
    onSlot,
    codeOpen,
    session,
    splits,
    lead,
    trail
}: {
    /** Finding anything by name, or an address to browse. */
    onGoTo: () => void;
    layout: bench.WorkbenchLayout;
    group: bench.TabGroup;
    faceOf: (tab: bench.Tab) => TabFace;
    change: ChangeLayout;
    drag: TabDrag | null;
    onDragStart: (tabId: string, event: ReactPointerEvent) => void;
    dragged: () => boolean;
    /** Where the tab on screen draws its own buttons. */
    onSlot: (group: string, slot: HTMLElement | null) => void;
    /** Whether Code tasks can be started here. */
    codeOpen: boolean;
    /** The Code task the tab on screen belongs to, if it belongs to one. */
    session: string | null;
    /** Whether the screen holds more than one pane. */
    splits: boolean;
    /** The buttons that bring a hidden sidebar back, at the strip's ends. */
    lead?: ReactNode;
    trail?: ReactNode;
}) {
    const t = useTranslations("polar");
    const focused = layout.focused === group.id;
    const split = layout.groups.length > 1;
    const [renaming, setRenaming] = useState<string | null>(null);
    const row = useRef<HTMLDivElement>(null);
    const more = useOverflow(row, group.tabs.length);
    const step = (way: -1 | 1) =>
        row.current?.scrollBy({ left: way * row.current.clientWidth * 0.8, behavior: "smooth" });
    // One function for good: a new one each render would let go of the slot and
    // take it again, and every tab drawn into it with it.
    const slotRef = useCallback(
        (slot: HTMLElement | null) => onSlot(group.id, slot),
        [onSlot, group.id]
    );
    const at =
        drag?.drop?.kind === "strip" && drag.drop.group === group.id ? drag.drop.index : null;

    // The tab on screen is never scrolled out of its strip.
    useEffect(() => {
        const strip = row.current;
        if (!group.active || !strip) return;
        const show = () =>
            strip
                .querySelector(`[data-tab-id="${CSS.escape(group.active!)}"]`)
                ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        show();
        // A split, the side panel or the tab's own buttons narrow the strip
        // after the tab was chosen.
        if (typeof ResizeObserver === "undefined") return;
        const watcher = new ResizeObserver(show);
        watcher.observe(strip);
        return () => watcher.disconnect();
    }, [group.active, group.tabs.length]);

    const onKey = (event: KeyboardEvent<HTMLElement>, index: number) => {
        const tab = group.tabs[index]!;
        const to =
            event.key === "ArrowRight"
                ? index + 1
                : event.key === "ArrowLeft"
                  ? index - 1
                  : event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? group.tabs.length - 1
                      : null;
        if (to !== null) {
            const next = group.tabs[(to + group.tabs.length) % group.tabs.length]!;
            event.preventDefault();
            change((now) => bench.activate(now, next.id));
            row.current
                ?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(next.id)}"] [role=tab]`)
                ?.focus();
        } else if (event.key === "Delete") {
            event.preventDefault();
            change((now) => bench.closeTabs(now, [tab.id]));
        } else if (event.key === "F2") {
            event.preventDefault();
            setRenaming(tab.id);
        }
    };

    return (
        <div
            data-tab-strip={group.id}
            className={ui.cn(
                "flex h-9 min-w-0 shrink-0 items-center gap-1 border-b border-border bg-background px-1.5 [@media(pointer:coarse)]:h-12",
                !focused && split && "[&_[data-strip-actions]]:opacity-60"
            )}
            onDoubleClick={(event) => {
                if ((event.target as Element).closest("[data-tab-id],button")) return;
                change((now) =>
                    bench.openTab(
                        now,
                        { kind: "new", mode: "chat" },
                        { group: group.id, again: true }
                    )
                );
            }}
        >
            {lead}
            {more.over ? (
                <button
                    type="button"
                    className={ui.cn(STRIP_BUTTON, "disabled:opacity-40")}
                    aria-label={t("bench.scrollBack")}
                    disabled={!more.back}
                    onClick={() => step(-1)}
                >
                    <ChevronLeft className="rtl:rotate-180" />
                </button>
            ) : null}
            <div className="relative flex min-w-0 flex-1 items-center self-stretch">
            <div
                ref={row}
                role="tablist"
                aria-label={t("bench.tabs")}
                className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                onWheel={(event) => {
                    if (event.deltaY && !event.deltaX)
                        event.currentTarget.scrollLeft += event.deltaY;
                }}
            >
                {group.tabs.map((tab, index) => {
                    const face = faceOf(tab);
                    const active = tab.id === group.active;
                    return (
                        <TabMenu
                            key={tab.id}
                            tab={tab}
                            layout={layout}
                            change={change}
                            splits={splits}
                            onRename={() => setRenaming(tab.id)}
                            title={tab.name || face.title}
                        >
                            <HoverInfo
                                info={drag || renaming ? null : (face.info ?? null)}
                                data-tab-id={tab.id}
                                data-active={active || undefined}
                                title={face.info ? undefined : face.full}
                                onPointerDown={(event) => {
                                    if ((event.target as Element).closest("[data-close],input"))
                                        return;
                                    onDragStart(tab.id, event);
                                }}
                                onAuxClick={(event) => {
                                    if (event.button !== 1) return;
                                    event.preventDefault();
                                    change((now) => bench.closeTabs(now, [tab.id]));
                                }}
                                // The middle button would start the browser's own scrolling.
                                onMouseDown={(event) => {
                                    if (event.button === 1) event.preventDefault();
                                }}
                                className={ui.cn(
                                    "group/tab relative flex h-[26px] max-w-[220px] shrink-0 items-center rounded-lg text-[0.8125rem] transition-colors duration-fast [@media(pointer:coarse)]:h-10",
                                    tab.pinned ? "min-w-0" : "min-w-[88px]",
                                    renaming === tab.id && "w-[220px]",
                                    drag?.tabId === tab.id && "opacity-50",
                                    active
                                        ? focused || !split
                                            ? "bg-foreground/[0.14] text-foreground"
                                            : "bg-foreground/[0.06] text-foreground/80"
                                        : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
                                )}
                            >
                                {at === index ? <InsertBar side="start" /> : null}
                                {at === group.tabs.length && index === group.tabs.length - 1 ? (
                                    <InsertBar side="end" />
                                ) : null}
                                {renaming === tab.id ? (
                                    <RenameTab
                                        title={tab.name || face.title}
                                        onDone={(name) => {
                                            setRenaming(null);
                                            if (name !== null)
                                                change((now) =>
                                                    bench.editTab(now, tab.id, {
                                                        name: name || null
                                                    })
                                                );
                                        }}
                                    />
                                ) : (
                                    <button
                                        type="button"
                                        role="tab"
                                        aria-selected={active}
                                        tabIndex={active ? 0 : -1}
                                        aria-label={tab.pinned ? face.title : undefined}
                                        onClick={() => {
                                            if (!dragged())
                                                change((now) => bench.activate(now, tab.id));
                                        }}
                                        onDoubleClick={() => setRenaming(tab.id)}
                                        onKeyDown={(event) => onKey(event, index)}
                                        className={ui.cn(
                                            "flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-lg ps-2 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                                            tab.pinned ? "pe-2" : "pe-6"
                                        )}
                                    >
                                        {tab.color ? (
                                            <span
                                                aria-hidden
                                                className="h-3 w-[3px] shrink-0 rounded-full"
                                                style={tabColor(tab.color)}
                                            />
                                        ) : null}
                                        <span className="flex size-3.5 shrink-0 items-center justify-center [&_svg]:size-3.5">
                                            {face.icon}
                                        </span>
                                        {tab.pinned ? null : (
                                            <span
                                                className={ui.cn(
                                                    "min-w-0 truncate",
                                                    tab.preview && "italic"
                                                )}
                                            >
                                                {tab.name || face.title}
                                            </span>
                                        )}
                                        {face.state &&
                                        face.state !== "off" &&
                                        face.state !== "done" ? (
                                            <StateMark state={face.state} plan={face.plan} />
                                        ) : null}
                                        {face.unsaved ? (
                                            <span
                                                role="img"
                                                aria-label={t("bench.editor.unsaved")}
                                                title={t("bench.editor.unsaved")}
                                                className="size-2 shrink-0 rounded-full bg-foreground/70"
                                            />
                                        ) : null}
                                    </button>
                                )}
                                {tab.pinned || renaming === tab.id ? null : (
                                    <button
                                        type="button"
                                        data-close
                                        tabIndex={-1}
                                        aria-label={t("bench.closeNamed", {
                                            name: tab.name || face.title
                                        })}
                                        onClick={() =>
                                            change((now) => bench.closeTabs(now, [tab.id]))
                                        }
                                        className={ui.cn(
                                            "absolute end-1 flex size-[18px] items-center justify-center rounded text-muted-foreground transition-opacity duration-fast hover:bg-foreground/10 hover:text-foreground group-hover/tab:pointer-events-auto group-hover/tab:opacity-100 [@media(pointer:coarse)]:size-8",
                                            active ? "opacity-100" : "pointer-events-none opacity-0"
                                        )}
                                    >
                                        <X className="size-3.5" />
                                    </button>
                                )}
                            </HoverInfo>
                        </TabMenu>
                    );
                })}
                <NewTabButton
                    onGoTo={onGoTo}
                    group={group.id}
                    change={change}
                    codeOpen={codeOpen}
                    session={session}
                />
            </div>
            {more.over ? (
                <span
                    aria-hidden
                    className="pointer-events-none absolute bottom-0 h-0.5 min-w-[18px] rounded-full bg-border"
                    style={{
                        insetInlineStart: `${more.from * 100}%`,
                        width: `${more.size * 100}%`
                    }}
                />
            ) : null}
            </div>
            {more.over ? (
                <button
                    type="button"
                    className={ui.cn(STRIP_BUTTON, "disabled:opacity-40")}
                    aria-label={t("bench.scrollForward")}
                    disabled={!more.forward}
                    onClick={() => step(1)}
                >
                    <ChevronRight className="rtl:rotate-180" />
                </button>
            ) : null}
            <div
                data-strip-actions
                className="flex shrink-0 items-center gap-0.5 transition-opacity"
            >
                <div
                    ref={slotRef}
                    className="flex min-w-0 shrink-0 items-center gap-0.5 text-xs text-muted-foreground empty:hidden"
                />
                <GroupMenu layout={layout} group={group} change={change} splits={splits} />
                {trail}
            </div>
        </div>
    );
}

/** Where a dragged tab lands: a bar in the middle of the gap. */
function InsertBar({ side }: { side: "start" | "end" }) {
    return (
        <span
            aria-hidden
            className={ui.cn(
                "pointer-events-none absolute inset-y-0.5 z-10 w-0.5 rounded-full bg-primary",
                side === "start" ? "-start-1" : "-end-1"
            )}
        />
    );
}

function RenameTab({ title, onDone }: { title: string; onDone: (name: string | null) => void }) {
    const t = useTranslations("polar");
    const [name, setName] = useState(title);
    // Enter and Escape take the field away, which blurs it: once is enough.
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
            aria-label={t("bench.rename")}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => finish(name.trim() === title ? null : name.trim())}
            onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter" && !event.nativeEvent.isComposing)
                    finish(name.trim() === title ? null : name.trim());
                if (event.key === "Escape") finish(null);
            }}
            className="h-full w-full min-w-0 rounded-lg bg-transparent px-2 text-[0.8125rem] text-foreground outline-none ring-1 ring-inset ring-ring"
        />
    );
}

function NewTabButton({
    onGoTo,
    group,
    change,
    codeOpen,
    session
}: {
    onGoTo: () => void;
    group: string;
    change: ChangeLayout;
    codeOpen: boolean;
    session: string | null;
}) {
    const t = useTranslations("polar");
    const add = (mode: "chat" | "code") =>
        change((now) => bench.openTab(now, { kind: "new", mode }, { group, again: true }));
    if (!codeOpen)
        return (
            <button
                type="button"
                className={STRIP_BUTTON}
                aria-label={t("bench.newTab")}
                title={t("bench.newTab")}
                onClick={() => add("chat")}
            >
                <Plus />
            </button>
        );
    return (
        <ui.DropdownMenu>
            <ui.DropdownMenuTrigger asChild>
                <button
                    type="button"
                    className={STRIP_BUTTON}
                    aria-label={t("bench.newTab")}
                    title={t("bench.newTab")}
                >
                    <Plus />
                </button>
            </ui.DropdownMenuTrigger>
            <ui.DropdownMenuContent align="start" className="min-w-48">
                <ui.DropdownMenuItem onSelect={() => add("chat")}>
                    <MessageSquare />
                    {t("bench.newChat")}
                </ui.DropdownMenuItem>
                <ui.DropdownMenuItem onSelect={() => add("code")}>
                    <Code2 />
                    {t("bench.newTask")}
                </ui.DropdownMenuItem>
                <ui.DropdownMenuItem onSelect={onGoTo}>
                    <Search />
                    {t("bench.goTo")}
                </ui.DropdownMenuItem>
                {session ? (
                    <>
                        <ui.DropdownMenuSeparator />
                        <ui.DropdownMenuLabel>{t("bench.inSession")}</ui.DropdownMenuLabel>
                        {SESSION_VIEWS.map(([view, Icon]) => (
                            <ui.DropdownMenuItem
                                key={view}
                                onSelect={() =>
                                    change((now) =>
                                        bench.openTab(
                                            now,
                                            { kind: "view", sessionId: session, view },
                                            { group }
                                        )
                                    )
                                }
                            >
                                <Icon />
                                {t(`code.pane.${view}`)}
                            </ui.DropdownMenuItem>
                        ))}
                    </>
                ) : null}
            </ui.DropdownMenuContent>
        </ui.DropdownMenu>
    );
}

/** What a task's checkout can be opened as, beside its conversation. */
const SESSION_VIEWS = [
    ["terminal", SquareTerminal],
    ["files", FolderTree],
    ["changes", GitCompare],
    ["preview", Monitor],
    ["browser", Globe],
    ["artifacts", FileCode2]
] as const;

/** The group's own menu: split it, join it, close what is in it. */
function GroupMenu({
    layout,
    group,
    change,
    splits
}: {
    layout: bench.WorkbenchLayout;
    group: bench.TabGroup;
    change: ChangeLayout;
    splits: boolean;
}) {
    const t = useTranslations("polar");
    const split = (zone: "right" | "down") =>
        change((now) =>
            bench.splitWith(now, group.id, zone, { target: { kind: "new", mode: "chat" } })
        );
    const several = layout.groups.length > 1;
    return (
        <ui.DropdownMenu>
            <ui.DropdownMenuTrigger asChild>
                <button
                    type="button"
                    className={STRIP_BUTTON}
                    aria-label={t("bench.paneMenu")}
                    title={t("bench.paneMenu")}
                >
                    <Ellipsis />
                </button>
            </ui.DropdownMenuTrigger>
            <ui.DropdownMenuContent align="end" className="min-w-52">
                {splits ? (
                    <>
                        <ui.DropdownMenuItem onSelect={() => split("right")}>
                            <Columns2 />
                            {t("bench.splitRight")}
                        </ui.DropdownMenuItem>
                        <ui.DropdownMenuItem onSelect={() => split("down")}>
                            <Rows2 />
                            {t("bench.splitDown")}
                        </ui.DropdownMenuItem>
                    </>
                ) : null}
                {splits && several ? (
                    <ui.DropdownMenuItem onSelect={() => change(bench.equalize)}>
                        <SquareSplitHorizontal />
                        {t("bench.equalize")}
                    </ui.DropdownMenuItem>
                ) : null}
                {several ? (
                    <ui.DropdownMenuItem
                        onSelect={() => change((now) => bench.mergeGroup(now, group.id))}
                    >
                        <PanelRight />
                        {t("bench.merge")}
                    </ui.DropdownMenuItem>
                ) : null}
                {splits || several ? <ui.DropdownMenuSeparator /> : null}
                <ui.DropdownMenuItem
                    disabled={layout.closed.length === 0}
                    onSelect={() => change(bench.reopenClosed)}
                >
                    <RotateCcw />
                    {t("bench.reopen")}
                </ui.DropdownMenuItem>
                <ui.DropdownMenuItem
                    disabled={!group.tabs.some((tab) => !tab.pinned)}
                    onSelect={() =>
                        change((now) =>
                            bench.closeTabs(now, bench.closeScope(now, group.tabs[0]!.id, "all"))
                        )
                    }
                >
                    <X />
                    {t("bench.closeAll")}
                </ui.DropdownMenuItem>
            </ui.DropdownMenuContent>
        </ui.DropdownMenu>
    );
}

/** A tab's right-click menu. */
function TabMenu({
    tab,
    layout,
    change,
    splits,
    onRename,
    title,
    children
}: {
    tab: bench.Tab;
    layout: bench.WorkbenchLayout;
    change: ChangeLayout;
    splits: boolean;
    onRename: () => void;
    title: string;
    children: ReactNode;
}) {
    const t = useTranslations("polar");
    const closable = (scope: bench.CloseScope) => bench.closeScope(layout, tab.id, scope);
    const close = (scope: bench.CloseScope) => ({
        disabled: closable(scope).length === 0,
        onSelect: () => change((now) => bench.closeTabs(now, bench.closeScope(now, tab.id, scope)))
    });
    const move = (zone: "right" | "down") => ({
        disabled: (bench.findTab(layout, tab.id)?.group.tabs.length ?? 0) < 2,
        onSelect: () =>
            change((now) => {
                const found = bench.findTab(now, tab.id);
                return found ? bench.splitWith(now, found.group.id, zone, { tabId: tab.id }) : now;
            })
    });
    // Renaming draws a field that takes the focus the closing menu would give
    // back to the tab.
    const renames = useRef(false);
    const toast = ui.useToast();
    const copy = (value: string) =>
        void copyText(value).then((copied) => {
            if (copied) toast.show({ title: t("bench.copied") });
        });
    const found = bench.findTab(layout, tab.id);
    const { target } = tab;
    const shownId =
        target.kind === "chat"
            ? target.threadId
            : target.kind === "session" || target.kind === "view" || target.kind === "file"
              ? target.sessionId
              : null;
    const files = (found?.group.tabs ?? [])
        .filter((each) => each.target.kind === "file" && !each.pinned)
        .map((each) => each.id);
    return (
        <ui.ContextMenu>
            <ui.ContextMenuTrigger asChild>{children}</ui.ContextMenuTrigger>
            <ui.ContextMenuContent
                className="min-w-56"
                onCloseAutoFocus={(event) => {
                    if (!renames.current) return;
                    event.preventDefault();
                    renames.current = false;
                    onRename();
                }}
            >
                <ui.ContextMenuItem
                    onSelect={() =>
                        change((now) => bench.editTab(now, tab.id, { pinned: !tab.pinned }))
                    }
                >
                    {tab.pinned ? <PinOff /> : <Pin />}
                    {t(tab.pinned ? "bench.unpin" : "bench.pin")}
                </ui.ContextMenuItem>
                <ui.ContextMenuItem
                    onSelect={() => {
                        renames.current = true;
                    }}
                >
                    <Pencil />
                    {t("bench.rename")}
                </ui.ContextMenuItem>
                <div
                    role="group"
                    aria-label={t("bench.color")}
                    className="flex items-center gap-1 px-2 py-1.5"
                >
                    {[null, ...bench.TAB_COLORS].map((color) => (
                        <ui.ContextMenuItem
                            key={color ?? "none"}
                            aria-label={t(`bench.colors.${color ?? "none"}`)}
                            title={t(`bench.colors.${color ?? "none"}`)}
                            onSelect={() => change((now) => bench.editTab(now, tab.id, { color }))}
                            className={ui.cn(
                                "flex size-5 min-h-0 items-center justify-center rounded-full p-0",
                                (tab.color ?? null) === color && "ring-1 ring-ring"
                            )}
                        >
                            {color ? (
                                <span className="size-3 rounded-full" style={tabColor(color)} />
                            ) : (
                                <X className="size-3 text-muted-foreground" />
                            )}
                        </ui.ContextMenuItem>
                    ))}
                </div>
                <ui.ContextMenuItem
                    disabled={!found || found.index === 0}
                    onSelect={() => change((now) => bench.shiftTab(now, tab.id, -1))}
                >
                    <ArrowLeft className="rtl:rotate-180" />
                    {t("bench.moveTabLeft")}
                </ui.ContextMenuItem>
                <ui.ContextMenuItem
                    disabled={!found || found.index === found.group.tabs.length - 1}
                    onSelect={() => change((now) => bench.shiftTab(now, tab.id, 1))}
                >
                    <ArrowRight className="rtl:rotate-180" />
                    {t("bench.moveTabRight")}
                </ui.ContextMenuItem>
                {target.kind === "view" &&
                (target.view === "terminal" || target.view === "browser") ? (
                    <ui.ContextMenuItem
                        onSelect={() =>
                            change((now) =>
                                bench.openTab(now, { ...target, at: bench.newId("v") })
                            )
                        }
                    >
                        <CopyPlus />
                        {t("bench.duplicate")}
                    </ui.ContextMenuItem>
                ) : null}
                {target.kind !== "new" ? (
                    <ui.ContextMenuItem
                        onSelect={() =>
                            window.open(
                                popOutUrl(tab, title),
                                `polar-${tab.id}`,
                                "popup,width=960,height=720"
                            )
                        }
                    >
                        <ExternalLink />
                        {t("bench.popOut")}
                    </ui.ContextMenuItem>
                ) : null}
                {target.kind === "file" ? (
                    <ui.ContextMenuItem onSelect={() => copy(target.path)}>
                        <Copy />
                        {t("bench.copyPath")}
                    </ui.ContextMenuItem>
                ) : null}
                {shownId ? (
                    <ui.ContextMenuItem onSelect={() => copy(shownId)}>
                        <Fingerprint />
                        {t("bench.copyTabId")}
                    </ui.ContextMenuItem>
                ) : null}
                {splits ? (
                    <>
                        <ui.ContextMenuSeparator />
                        <ui.ContextMenuItem {...move("right")}>
                            <Columns2 />
                            {t("bench.moveRight")}
                        </ui.ContextMenuItem>
                        <ui.ContextMenuItem {...move("down")}>
                            <Rows2 />
                            {t("bench.moveDown")}
                        </ui.ContextMenuItem>
                    </>
                ) : null}
                <ui.ContextMenuSeparator />
                <ui.ContextMenuItem
                    onSelect={() => change((now) => bench.closeTabs(now, [tab.id]))}
                >
                    <X />
                    {t("bench.close")}
                </ui.ContextMenuItem>
                <ui.ContextMenuItem className="ps-8" {...close("others")}>
                    {t("bench.closeOthers")}
                </ui.ContextMenuItem>
                <ui.ContextMenuItem className="ps-8" {...close("left")}>
                    {t("bench.closeLeft")}
                </ui.ContextMenuItem>
                <ui.ContextMenuItem className="ps-8" {...close("right")}>
                    {t("bench.closeRight")}
                </ui.ContextMenuItem>
                <ui.ContextMenuItem className="ps-8" {...close("all")}>
                    {t("bench.closeAll")}
                </ui.ContextMenuItem>
                {target.kind === "file" ? (
                    <ui.ContextMenuItem
                        disabled={files.length === 0}
                        onSelect={() => change((now) => bench.closeTabs(now, files))}
                    >
                        <FileX2 />
                        {t("bench.closeFiles")}
                    </ui.ContextMenuItem>
                ) : null}
            </ui.ContextMenuContent>
        </ui.ContextMenu>
    );
}
