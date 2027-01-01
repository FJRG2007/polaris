"use client";

/**
 * Polar's page: every conversation and Code session as a tab, side by side in
 * as many panes as the screen holds, with the projects on the left and the
 * session's files and changes docked on the right. What is open is kept on the
 * server (`lib/polar/workbench/store`), so it is there on the next visit.
 */

import dynamic from "next/dynamic";
import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { sendAction } from "@/lib/poll-fetch";
import { useLayout } from "./use-layout";
import { announcePopped, onPopped } from "@/lib/polar/workbench/pop-out";
import { usePhone } from "@/components/use-phone";
import { PhoneHome } from "@/components/polar/phone/home";
import { markOf, type ItemMark } from "@/lib/polar/phone/marks";
import { usePhoneActions } from "@/components/polar/phone/actions";
import { OwnBottomTabs } from "@/components/phone-tabs-owner";
import { buildFeed, feedItems, type FeedItem } from "@/lib/polar/phone/feed";
import { usePhoneScreen, useWakingClock } from "@/components/polar/phone/use-screen";
import { currentMarks, saveMarks, useMarks, useMarksRead } from "@/components/polar/phone/use-marks";
import { PhoneSessionHeader, useKeyboardInset, useTabSwipe } from "@/components/polar/phone/session";
import { neighborSession, useCodeKeys } from "@/components/polar/polar-code-keys";
import { TabContent } from "./tab-content";
import { StatusBar, StepButtons, useSteps, WorkbenchRail } from "./chrome";
import { AgentLogo } from "@/components/logos";
import { useWide } from "@/components/polar/use-wide";
import * as bench from "@/lib/polar/workbench/layout";
import { useTabDrag, type TabDrop } from "./use-tab-drag";
import type { StoredLayout } from "@/lib/polar/workbench/layout-keeper";
import { chatTabState, sessionTabState } from "./tab-state";
import { useSessionsActivity } from "./activity";
import { WorkbenchTour } from "./tour";
import { TabSwitcher } from "./tab-switcher";
import { paletteActions } from "./palette-actions";
import { sessionDetails } from "./session-info";
import { usePolarCode } from "@/components/polar/polar-code";
import { usePolarRuns } from "@/components/polar/polar-runs";
import { usePageNavDrawer } from "@/components/page-nav-drawer";
import { PolarContext } from "@/components/polar/polar-state";
import { REPLY_PARAM } from "@/lib/notifications/view-subject";
import { PolarThreads } from "@/components/polar/polar-threads";
import { type OpenFromList, SessionDrag, sessionPlacer } from "./side";
import { ProjectTree } from "./project-tree";
import { SidebarKept } from "./sidebar-kept";
import { BenchAgents } from "@/components/polar/agents-bench/bench-agents";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { DOCK_VIEWS, WorkbenchDock, type DockView } from "./dock";
import { handTo, PolarPaneProvider, type PolarPane } from "./pane";
import { attentionItems } from "@/lib/polar/workbench/attention";
import { UnsavedDialog, useUnsavedGuard } from "./unsaved";
import { WorkbenchPalette, type PaletteTarget } from "./palette";
import { STRIP_BUTTON, TabStrip, type TabFace } from "./tab-strip";
import { fileKey, moveDrafts } from "@/lib/polar/workbench/file-drafts";
import { usePolarSidebar } from "@/components/polar/use-polar-sidebar";
import { tryProviderOf } from "@/lib/polar/try-provider";
import { trialFromAddress } from "@/components/polar/polar-skill-trial";
import { CHAT_MODEL_PARAM, modelFromAddress } from "@/lib/polar/chat-link";
import { readStored, REPLY_TO_KEY, SIDEBAR_KEY, takeStored, writeStored } from "@/lib/polar/stored";
import { parseCommands, withDeviceCommands, type QuickCommand } from "@/lib/polar/workbench/quick-commands";
import {
    Bot,
    Code2,
    FileBox,
    FileCode2,
    FolderTree,
    GitCompare,
    GitPullRequest,
    Globe,
    MessageSquare,
    MousePointer2,
    PanelLeft,
    PanelLeftClose,
    PanelRight,
    SquareTerminal,
    X
} from "lucide-react";
import {
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type PointerEvent as ReactPointerEvent
} from "react";

const DEVICE_COMMANDS_KEY = "polar-quick-commands";
const NO_COMMANDS: readonly QuickCommand[] = [];
const NO_ORDER: readonly string[] = [];
const DOCK_KEY = "polar.bench.dock";
const DOCK_WIDTH_KEY = "polar.bench.dockWidth";
const SIDE_WIDTH_KEY = "polar.bench.sideWidth";
/** Where unseen sessions were kept before they followed the person. */
const UNREAD_KEY = "polar.bench.unread";
const SIDE = { first: 280, min: 220, max: 500 };
const DOCK = { first: 350, min: 220, max: 720 };
/** Tabs looked at lately that stay running behind the ones on screen, so going
 *  back to one finds its terminal, its draft and its place. */
const KEPT_WARM = 12;
/** The longest text a page can hand over through the address. */
const MAX_HANDED_PROMPT = 6_000;
const NO_ACTIONS: readonly never[] = [];

const VIEW_ICONS = {
    files: FolderTree,
    changes: GitCompare,
    terminal: SquareTerminal,
    preview: Globe,
    browser: MousePointer2,
    artifacts: FileBox,
    pull: GitPullRequest
} as const;

function sizeOf(key: string, size: { first: number; min: number; max: number }): number {
    const kept = Number(readStored(key));
    return kept ? Math.min(size.max, Math.max(size.min, kept)) : size.first;
}

const FloatingTerminal = dynamic(
    () => import("./floating-terminal").then((module) => module.FloatingTerminal),
    { ssr: false }
);

interface FloatShell {
    readonly sessionId: string;
    readonly run?: { readonly command: string; readonly id: number };
}

/** Marks a drag that is a sidebar session rather than a tab. */
const DRAGGED_SESSION = "session:";

/** The session a tab is about, whichever way it shows it. */
function sessionOf(tab: bench.Tab | null): string | null {
    return tab && "sessionId" in tab.target ? tab.target.sessionId : null;
}

export function PolarWorkbench({
    first,
    saves,
    userId,
    userName,
    solo = null
}: {
    /** A window showing one tab, and the tab it came from. */
    solo?: { from: string } | null;
    /** What was left open, read with the page. */
    first: StoredLayout;
    saves: boolean;
    /** Whose tabs these are. */
    userId: string;
    userName: string | null;
}) {
    const t = useTranslations("polar");
    const wide = useWide();
    const phone = usePhone();
    const screen = usePhoneScreen();
    const keyboard = useKeyboardInset();
    const [layout, setLayout] = useLayout(userId, first, saves);
    const { change, unsaved, leaving, settle } = useUnsavedGuard(layout, setLayout);
    const sidebarKept = useMemo(
        () => ({
            muted: new Set(layout.muted),
            setMuted: (sessionId: string, on: boolean) =>
                change((now) => bench.setMuted(now, sessionId, on)),
            order: layout.order ?? NO_ORDER,
            setOrder: (order: readonly string[]) =>
                change((now) => ({ ...now, order: [...order] })),
            agentsFirst: layout.agentsFirst ?? false,
            setAgentsFirst: (agentsFirst: boolean) =>
                change((now) => ({ ...now, agentsFirst })),
            agentsHidden: layout.agentsHidden ?? false,
            setAgentsHidden: (agentsHidden: boolean) =>
                change((now) => ({ ...now, agentsHidden })),
            cardHidden: new Set(layout.cardHidden),
            toggleCardPart: (part: bench.CardPart) =>
                change((now) => bench.toggleCardPart(now, part)),
            notes: layout.notes ?? {},
            setNote: (sessionId: string, note: string) =>
                change((now) => bench.setNote(now, sessionId, note))
        }),
        [
            layout.muted,
            layout.order,
            layout.agentsFirst,
            layout.agentsHidden,
            layout.cardHidden,
            layout.notes,
            change
        ]
    );
    // Commands saved on this device before they were kept with the layout.
    useEffect(() => {
        if (!saves) return;
        const device = parseCommands(takeStored(DEVICE_COMMANDS_KEY));
        if (device.length > 0) setLayout((now) => withDeviceCommands(now, device));
    }, [saves, setLayout]);
    // A tab this window shows alone, or one another window took over.
    const popped = solo?.from;
    useEffect(() => {
        if (popped) announcePopped(userId, popped);
    }, [popped, userId]);
    useEffect(() => {
        if (solo) return;
        return onPopped(userId, (tabId) => change((now) => bench.closeTabs(now, [tabId])));
    }, [Boolean(solo), userId, change]);
    const root = useRef<HTMLDivElement>(null);
    const [slots, setSlots] = useState<Readonly<Record<string, HTMLElement | null>>>({});
    const onSlot = useCallback(
        (group: string, slot: HTMLElement | null) =>
            setSlots((now) => (now[group] === slot ? now : { ...now, [group]: slot })),
        []
    );

    const [sideHidden, setSideHidden] = useState(false);
    const [drawer, setDrawer] = useState(false);
    const [sideWidth, setSideWidth] = useState(SIDE.first);
    const [dock, setDock] = useState<DockView | null>(null);
    const [dockWidth, setDockWidth] = useState(DOCK.first);
    // Before the first paint, so the panels do not jump to the size they had.
    useLayoutEffect(() => {
        setSideHidden(readStored(SIDEBAR_KEY) === "hidden");
        setSideWidth(sizeOf(SIDE_WIDTH_KEY, SIDE));
        setDockWidth(sizeOf(DOCK_WIDTH_KEY, DOCK));
        const kept = readStored(DOCK_KEY);
        setDock(DOCK_VIEWS.find((view) => view === kept) ?? null);
    }, []);
    const showSide = useCallback((shown: boolean) => {
        setSideHidden(!shown);
        writeStored(SIDEBAR_KEY, shown ? "shown" : "hidden");
    }, []);
    const showDock = (view: DockView | null) => {
        setDock(view);
        writeStored(DOCK_KEY, view ?? "");
    };
    const openDrawer = useCallback(() => setDrawer(true), []);
    usePageNavDrawer(wide ? null : openDrawer);
    const toggleSidebar = useCallback(() => {
        if (wide) showSide(sideHidden);
        else setDrawer((open) => !open);
    }, [wide, sideHidden, showSide]);

    // The lists every tab shares.
    const code = usePolarCode({ always: true });
    const closeTarget = useRef<(target: bench.TabTarget) => void>(() => undefined);
    closeTarget.current = (target) =>
        change((now) => {
            const found = bench.findTarget(now, target);
            const next = found ? bench.closeTabs(now, [found.tab.id]) : now;
            // Deleted for good: there is nothing to reopen.
            const key = bench.targetKey(target);
            return next === now
                ? now
                : {
                      ...next,
                      closed: next.closed.filter((each) => bench.targetKey(each.tab.target) !== key)
                  };
        });
    const onGone = useCallback((target: bench.TabTarget) => closeTarget.current(target), []);
    const sidebar = usePolarSidebar({
        enabled: true,
        onRemoved: (threadId) => closeTarget.current({ kind: "chat", threadId })
    });
    const runs = usePolarRuns(true, layout.recent[0]);
    const { history } = code;
    const removeSession = useCallback(
        async (id: string) => {
            const ok = await history.remove(id);
            if (ok) closeTarget.current({ kind: "session", sessionId: id });
            return ok;
        },
        [history]
    );
    const shared = useMemo(() => ({ ...history, remove: removeSession }), [history, removeSession]);

    // What is on screen, and what stays running behind it.
    const focusedGroup = layout.groups.find((group) => group.id === layout.focused)!;
    const focusedTab = focusedGroup.tabs.find((tab) => tab.id === focusedGroup.active) ?? null;
    const shownGroups = wide ? layout.groups : [focusedGroup];
    // On a phone's lists no tab is on screen, so none counts as looked at.
    const listed = phone && !screen.viewing;
    const visible = new Set(listed ? [] : shownGroups.flatMap((group) => group.active ?? []));
    const visited = useRef(new Set<string>());
    visible.forEach((tab) => visited.current.add(tab));
    const warm = new Set(
        layout.recent.filter((tab) => visited.current.has(tab)).slice(0, KEPT_WARM)
    );
    const mounted = layout.groups
        .flatMap((group) => group.tabs.map((tab) => ({ tab, group: group.id })))
        .filter(({ tab }) => visible.has(tab.id) || warm.has(tab.id))
        // In one order for good: moving a frame in the page reloads it.
        .sort((a, b) => (a.tab.id < b.tab.id ? -1 : 1));

    // A session that stopped working while nobody was looking at it.
    const rows = code.history.rows;
    const marks = useMarks();
    const marksRead = useMarksRead();
    const unread = useMemo<ReadonlySet<string>>(
        () =>
            new Set(
                Object.values(marks).flatMap((mark) =>
                    mark.kind === "session" && mark.unread ? [mark.id] : []
                )
            ),
        [marks]
    );
    const markUnread = useCallback(
        (ids: readonly string[], on: boolean) =>
            void saveMarks(
                ids
                    .map((id) => markOf(currentMarks(), "session", id))
                    .filter((mark) => mark.unread !== on)
                    .map((mark) => ({ ...mark, unread: on }))
            ),
        []
    );
    useEffect(() => {
        const kept = (readStored(UNREAD_KEY) ?? "").split(",").filter(Boolean);
        if (kept.length === 0) return;
        writeStored(UNREAD_KEY, "");
        markUnread(kept, true);
    }, [markUnread]);
    const before = useRef(new Map<string, string>());
    const looking = [...visible]
        .map((tab) => sessionOf(bench.findTab(layout, tab)?.tab ?? null))
        .filter((id): id is string => id !== null);
    const lookingKey = looking.sort().join(",");
    useEffect(() => {
        const seen = new Set(lookingKey.split(",").filter(Boolean));
        const ended = (rows ?? []).filter((row) => {
            const was = before.current.get(row.id);
            before.current.set(row.id, row.state);
            return (was === "working" || was === "starting") && row.state === "idle";
        });
        markUnread([...seen], false);
        markUnread(ended.filter((row) => !seen.has(row.id)).map((row) => row.id), true);
    }, [rows, lookingKey]);

    // Opening a chat or session is seeing it: its mark and its snooze are over.
    const chats = [...visible].flatMap((id) => {
        const target = bench.findTab(layout, id)?.tab.target;
        return target?.kind === "chat" ? [target.threadId] : [];
    });
    const seenKey = [...chats.map((id) => `chat:${id}`), ...looking.map((id) => `session:${id}`)]
        .sort()
        .join(",");
    useEffect(() => {
        const over = seenKey.split(",").flatMap((key): ItemMark[] => {
            const mark = currentMarks()[key];
            if (!mark) return [];
            const woke = mark.snoozedUntil !== null && Date.parse(mark.snoozedUntil) <= Date.now();
            return woke || mark.unread
                ? [{ ...mark, unread: false, snoozedUntil: woke ? null : mark.snoozedUntil }]
                : [];
        });
        void saveMarks(over);
    }, [seenKey, marksRead]);

    // Opening things.
    const { show } = screen;
    const toast = ui.useToast();
    const open = useCallback<PolarPane["open"]>(
        (target, options = {}) => {
            show();
            change((now) => {
                const there = bench.findTarget(now, target);
                if (there) return bench.activate(now, there.tab.id);
                const fresh = target.kind === "new";
                // A phone draws one pane: what opened beside would hide the rest.
                if (!options.beside || !wide)
                    return bench.openTab(now, target, { title: options.title, again: fresh });
                // The pane to the right when there is one, else one split off.
                const order = bench.groupsOf(now.root);
                const next = order[order.indexOf(now.focused) + 1];
                return next
                    ? bench.openTab(now, target, { title: options.title, group: next })
                    : bench.splitWith(now, now.focused, "right", { target, title: options.title });
            });
        },
        [change, show, wide]
    );

    /** Carries a stopped task on, on its own conversation. */
    const restartSession = async (sessionId: string) => {
        const answer = await sendAction<{ id?: string; error?: string }>("/api/polar/code/continue", {
            sessionId
        }).catch(() => ({ id: undefined, error: t("code.unreachable") }));
        if (answer.id) open({ kind: "session", sessionId: answer.id });
        else toast.show({ title: answer.error ?? t("code.continueFailed") });
    };
    const fromList: OpenFromList = (target, how) => {
        setDrawer(false);
        show();
        if (how.beside && wide) return open(target, { title: how.title, beside: true });
        change((now) => bench.openTab(now, target, { title: how.title, preview: how.preview }));
    };
    const splitHere = (zone: "right" | "down") => {
        if (!wide) return false;
        change((now) =>
            bench.splitWith(now, now.focused, zone, { target: { kind: "new", mode: "chat" } })
        );
    };
    const startNew = (
        mode: "chat" | "code",
        projectId: string | null = null,
        repo: string | null = null
    ) => {
        setDrawer(false);
        show();
        change((now) => {
            // An untouched new one is used before another is added.
            const found = projectId || repo ? null : bench.findTarget(now, { kind: "new", mode });
            return found
                ? bench.activate(now, found.tab.id)
                : bench.openTab(now, { kind: "new", mode, projectId, repo }, { again: true });
        });
    };

    // What the address asks for: a chat, a session, a new one with its words.
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const thread = params.get("thread");
        const fresh = params.get("new");
        const session = params.get("session");
        const agentPage = params.get("agentPage");
        const tried = tryProviderOf(window.location.search) !== null;
        if (!thread && !fresh && !session && !agentPage) {
            change((now) =>
                now.groups.some((group) => group.tabs.length > 0) && !tried
                    ? now
                    : bench.openTab(now, { kind: "new", mode: "chat" })
            );
            return;
        }
        window.history.replaceState(null, "", window.location.pathname);
        if (session && session !== "new") {
            if (params.get(REPLY_PARAM) === "1") writeStored(REPLY_TO_KEY, session, "session");
            return open({ kind: "session", sessionId: session });
        }
        if (thread) return open({ kind: "chat", threadId: thread });
        if (agentPage) return open({ kind: "agent", agentId: agentPage });
        const target: bench.TabTarget = {
            kind: "new",
            mode: session ? "code" : "chat",
            projectId: fresh && fresh !== "1" ? fresh : null,
            repo: session ? (params.get("repo")?.slice(0, 200) ?? null) : null
        };
        show();
        const given = {
            prompt: params.get("prompt")?.slice(0, MAX_HANDED_PROMPT),
            model: modelFromAddress(params.get(CHAT_MODEL_PARAM)),
            agent: params.get("agent"),
            skill: trialFromAddress(params.get("skill"))
        };
        // With nothing to hand over, an untouched new one is used before
        // another is added, or every visit would leave a tab behind.
        const again = tried || Object.values(given).some(Boolean);
        let handed = false;
        change((now) => {
            const next = bench.openTab(now, target, { again });
            const tab = next.recent[0];
            if (again && tab && next !== now && !handed) {
                handed = true;
                handTo(tab, given);
            }
            return next;
        });
    }, []);
    // Words asked about from elsewhere go to the conversation on screen; with
    // a file or a terminal on screen there is none, so one is opened.
    const state = useContext(PolarContext);
    const waiting = Boolean(state?.asked || state?.drafted);
    const talks =
        focusedTab !== null && ["new", "chat", "session"].includes(focusedTab.target.kind);
    useEffect(() => {
        if (waiting && !talks) startNew("chat");
    }, [waiting, talks]);

    const drop = (tabId: string, to: TabDrop) => {
        if (to.kind === "list") {
            if (tabId.startsWith(DRAGGED_SESSION))
                sessionPlacer.current?.(
                    tabId.slice(DRAGGED_SESSION.length),
                    to.ids,
                    to.target,
                    to.after
                );
            return;
        }
        change((now) =>
            tabId.startsWith(DRAGGED_SESSION)
                ? bench.dropNew(
                      now,
                      { kind: "session", sessionId: tabId.slice(DRAGGED_SESSION.length) },
                      "",
                      wide || to.kind === "strip" ? to : { ...to, zone: "center" }
                  )
                : to.kind === "strip"
                ? bench.moveTab(now, tabId, to.group, to.index)
                : bench.dropTab(now, tabId, to.group, wide ? to.zone : "center")
        );
    };
    const { drag, start, dragged } = useTabDrag(root, drop);
    const sessionDrag = useMemo(
        () => ({
            start: (sessionId: string, event: ReactPointerEvent) =>
                start(DRAGGED_SESSION + sessionId, event),
            dragged
        }),
        // `dragged` reads a ref, so the first one stays good.
        [start]
    );

    // How each tab is named and marked, from the lists.
    const byRow = useMemo(() => new Map((rows ?? []).map((row) => [row.id, row])), [rows]);
    const byThread = useMemo(
        () => new Map((sidebar.rows ?? []).map((row) => [row.id, row])),
        [sidebar.rows]
    );
    // The plans of the turns running in open tasks, for their tabs' marks.
    const activity = useSessionsActivity(
        useMemo(
            () =>
                (layout?.groups ?? []).flatMap((group) =>
                    group.tabs.flatMap(({ target }) =>
                        target.kind === "session" &&
                        byRow.get(target.sessionId)?.state === "working"
                            ? [target.sessionId]
                            : []
                    )
                ),
            [layout, byRow]
        )
    );
    const faceOf = (tab: bench.Tab): TabFace => {
        const { target } = tab;
        if (target.kind === "new") {
            const title = t(target.mode === "code" ? "bench.newTask" : "bench.newChat");
            const Icon = target.mode === "code" ? Code2 : MessageSquare;
            return { icon: <Icon />, title, full: title, state: null };
        }
        if (target.kind === "chat") {
            const title = byThread.get(target.threadId)?.title || tab.title || t("bench.chat");
            return {
                icon: <MessageSquare />,
                title,
                full: title,
                state: chatTabState(runs[target.threadId])
            };
        }
        if (target.kind === "agent") {
            const title = tab.title || t("alwaysOn.title");
            return { icon: <Bot />, title, full: title, state: null };
        }
        const row = byRow.get(target.sessionId);
        const session = row?.title || tab.title || t("board.untitled");
        if (target.kind === "session")
            return {
                icon: row?.cli ? (
                    <AgentLogo id={row.cli} label="" className="size-3.5" />
                ) : (
                    <Code2 />
                ),
                title: session,
                full: row?.repo ? `${session} - ${row.repo}` : session,
                info: row ? sessionDetails(row, session) : undefined,
                state: row ? sessionTabState(row, unread.has(row.id)) : null,
                plan: activity.get(target.sessionId)?.plan
            };
        if (target.kind === "file")
            return {
                icon: <FileCode2 />,
                title: target.path.split("/").at(-1) ?? target.path,
                full: target.path,
                info: {
                    title: target.path.split("/").at(-1) ?? target.path,
                    lines: [{ text: target.path, code: true }, { text: session }]
                },
                state: null,
                unsaved: unsaved.has(fileKey(target.sessionId, target.path))
            };
        const Icon = VIEW_ICONS[target.view];
        const title = t(`code.pane.${target.view}`);
        return { icon: <Icon />, title, full: `${title} - ${session}`, state: null };
    };
    // The last known name of each open tab, kept for the next visit's first
    // paint and for one whose row is past the pages of the list that were read.
    useEffect(() => {
        const named = (now: bench.WorkbenchLayout) => {
            let next = now;
            for (const group of now.groups)
                for (const tab of group.tabs) {
                    const title = (
                        tab.target.kind === "chat"
                            ? byThread.get(tab.target.threadId)?.title
                            : byRow.get(sessionOf(tab) ?? "")?.title
                    )?.slice(0, 300);
                    if (title && title !== tab.title) next = bench.editTab(next, tab.id, { title });
                }
            return next;
        };
        setLayout(named, { minor: true });
    }, [byThread, byRow, setLayout, layout.groups.length]);

    const { groups: rects, seams } = bench.placed(
        wide ? layout.root : { type: "group", group: layout.focused }
    );
    const rectOf = new Map(rects.map((rect) => [rect.group, rect]));
    const session = sessionOf(focusedTab);
    const codeOpen = code.access === "manage";
    const openSessions = useMemo(
        () =>
            new Set(
                layout.groups.flatMap((group) =>
                    group.tabs.flatMap((tab) =>
                        tab.target.kind === "session" ? [tab.target.sessionId] : []
                    )
                )
            ),
        [layout.groups]
    );

    const list = (hide: Parameters<typeof PolarThreads>[0]["hide"]) => (
        <PolarThreads
            sidebar={sidebar}
            activeId={focusedTab?.target.kind === "chat" ? focusedTab.target.threadId : ""}
            runs={runs}
            hide={hide}
            onOpen={(threadId) =>
                fromList({ kind: "chat", threadId }, { title: byThread.get(threadId)?.title ?? "" })
            }
            onNew={(projectId) => startNew("chat", projectId)}
            searchesCode={code.access !== null && code.access !== "none"}
            bench={{
                steps: <StepButtons {...steps} />,
                repos: code.access !== null && code.access !== "none",
                projects: (slot) => {
                    const projects = (
                        <ProjectTree
                            key="projects"
                            history={code.access === "none" ? null : shared}
                            slot={slot}
                            canManage={codeOpen}
                            unread={unread}
                            current={session}
                            openTabs={openSessions}
                            onOpen={fromList}
                            onNew={(repo) => startNew("code", null, repo)}
                            onUnread={markUnread}
                        />
                    );
                    const agents = (
                        <BenchAgents
                            key="agents"
                            current={
                                focusedTab?.target.kind === "agent"
                                    ? focusedTab.target.agentId
                                    : null
                            }
                            onOpen={fromList}
                        />
                    );
                    if (layout.agentsHidden) return [projects];
                    return layout.agentsFirst ? [agents, projects] : [projects, agents];
                }
            }}
        />
    );
    const steps = useSteps(
        focusedTab?.id ?? null,
        (tab) => bench.findTab(layout, tab) !== null,
        (tab) => change((now) => bench.activate(now, tab))
    );
    const [palette, setPalette] = useState(false);
    const [switching, setSwitching] = useState<number | null>(null);
    const paletteEntries = useMemo<PaletteTarget[]>(
        () => [
            ...(rows ?? []).map((row) => ({
                target: { kind: "session" as const, sessionId: row.id },
                title: row.title || t("board.untitled"),
                note: row.repo ?? undefined,
                icon: row.cli ? <AgentLogo id={row.cli} label="" className="size-4" /> : <Code2 />
            })),
            ...(sidebar.rows ?? []).map((row) => ({
                target: { kind: "chat" as const, threadId: row.id },
                title: row.title || t("bench.chat"),
                icon: <MessageSquare />
            }))
        ],
        [rows, sidebar.rows, t]
    );
    const nextSession = (step: 1 | -1) => () => {
        const next = neighborSession(
            (rows ?? []).map((row) => row.id),
            session,
            step
        );
        if (next === null) return false;
        open({ kind: "session", sessionId: next });
    };
    /** The task on screen, opened as its terminal or its browser. */
    const openView = (view: "terminal" | "browser") => {
        if (!session || !codeOpen) return false;
        open({ kind: "view", view, sessionId: session });
    };
    useCodeKeys(root, true, {
        "code.newSession": () => startNew(codeOpen ? "code" : "chat"),
        "code.nextSession": nextSession(1),
        "code.previousSession": nextSession(-1),
        "code.toggleHistory": toggleSidebar,
        "code.toggleWorkspace": () => showDock(dock ? null : "files"),
        "code.goTo": () => setPalette(true),
        "code.floatingTerminal": () => toggleFloat(),
        "code.findInFiles": () => (wide ? showDock("find") : false),
        "code.sourceControl": () => (wide ? showDock("git") : false),
        "code.newTab": () => startNew("chat"),
        "code.closeTab": () => {
            if (!focusedTab) return false;
            change((now) => bench.closeTabs(now, [focusedTab.id]));
        },
        "code.reopenTab": () => change(bench.reopenClosed),
        "code.terminalTab": () => openView("terminal"),
        "code.browserTab": () => openView("browser"),
        "code.focusList": () => {
            // The session on screen, or else the first one listed.
            const cards = [...document.querySelectorAll<HTMLElement>("[data-session-id]")];
            const card = cards.find((one) => one.dataset.sessionId === session) ?? cards[0];
            const target = card?.querySelector<HTMLElement>("[data-session-open]");
            if (!target) return false;
            target.focus();
        },
        "code.nextTab": () => change((now) => bench.cycleTab(now, 1)),
        "code.previousTab": () => change((now) => bench.cycleTab(now, -1)),
        "code.splitRight": () => splitHere("right"),
        "code.splitDown": () => splitHere("down"),
        "code.nextPane": () => change((now) => bench.cycleGroup(now, 1)),
        "code.previousPane": () => change((now) => bench.cycleGroup(now, -1)),
        "code.switchTab": () => {
            const count = bench.switcherTabs(layout).length;
            if (count < 2) return false;
            setSwitching((at) => ((at ?? 0) + 1) % count);
        },
        "code.goToSession": (event) => {
            const row = (rows ?? [])[Number(event.code.replace("Digit", "")) - 1];
            if (!row) return false;
            open({ kind: "session", sessionId: row.id }, { title: row.title });
        },
        "code.goToTab": (event) => {
            const position = Number(event.code.replace("Digit", ""));
            if (!(position >= 1 && position <= 9)) return false;
            change((now) => bench.activateAt(now, position));
        }
    });
    // Shells that float over the tabs, one to a task, one of them on screen.
    // Opening another task's leaves the others running.
    const [floats, setFloats] = useState<readonly FloatShell[]>([]);
    const [floating, setFloating] = useState<string | null>(null);
    const openFloat = (sessionId: string, run?: FloatShell["run"]) => {
        setFloats((now) =>
            now.some((entry) => entry.sessionId === sessionId)
                ? now.map((entry) =>
                      entry.sessionId === sessionId && run ? { ...entry, run } : entry
                  )
                : [...now, { sessionId, run }]
        );
        setFloating(sessionId);
    };
    const toggleFloat = () => {
        if (!wide || !codeOpen) return false;
        // With no task on screen, the last one opened comes back.
        const target = session ?? floats.at(-1)?.sessionId;
        if (floating && (!session || floating === session)) setFloating(null);
        else if (target) openFloat(target);
        else return false;
    };
    // A saved command goes to the shell of the task on screen.
    const runSaved = (command: string) => openFloat(session!, { command, id: Date.now() });
    const waitingRows = (rows ?? []).filter((row) => row.state === "waiting");
    const openWaiting = () => {
        const row = waitingRows.at(-1);
        if (row) open({ kind: "session", sessionId: row.id }, { title: row.title });
    };
    const rail = (
        <WorkbenchRail
            code={code.access !== null && code.access !== "none"}
            asking={waitingRows.length}
            onHome={() => showSide(true)}
            hides={wide}
        />
    );
    // The phone's feed and the header over an open tab.
    const now = useWakingClock(Object.values(marks).map((mark) => mark.snoozedUntil));
    const items = phone
        ? feedItems({ sessions: rows ?? [], chats: sidebar.rows ?? [], runs, marks, now })
        : [];
    const openItem = (item: FeedItem) =>
        fromList(
            item.kind === "chat"
                ? { kind: "chat", threadId: item.id }
                : { kind: "session", sessionId: item.id },
            { title: item.title }
        );
    const phoneActions = usePhoneActions({
        history: shared,
        sidebar,
        canManage: codeOpen,
        refreshCode: code.refresh,
        open: openItem
    });
    const tabs = phone
        ? layout.groups.flatMap((group) => group.tabs.map((tab) => ({ id: tab.id, face: faceOf(tab) })))
        : [];
    const swipe = useTabSwipe((by) => {
        const at = tabs.findIndex((tab) => tab.id === focusedTab?.id);
        const next = tabs[at + by];
        if (at >= 0 && next) change((now) => bench.activate(now, next.id));
    });
    const phoneSlot = useCallback(
        (slot: HTMLElement | null) => onSlot(layout.focused, slot),
        [onSlot, layout.focused]
    );
    const current = items.find((item) =>
        item.kind === "chat"
            ? focusedTab?.target.kind === "chat" && focusedTab.target.threadId === item.id
            : item.id === session
    );
    const sideShown = wide && !sideHidden;
    const dockShown = wide && dock !== null;

    if (solo)
        return (
            <div ref={root} className="relative min-h-0 min-w-0 flex-1 overflow-hidden bg-card">
                {focusedTab ? (
                    <>
                        <div className="flex h-9 items-center gap-2 border-b border-border px-2 [@media(pointer:coarse)]:h-12">
                            <span className="min-w-0 flex-1 truncate text-sm font-medium">
                                {focusedTab.name || faceOf(focusedTab).title}
                            </span>
                            <div
                                ref={(node) => onSlot(layout.focused, node)}
                                className="flex shrink-0 items-center gap-0.5"
                            />
                        </div>
                        <TabFrame
                            key={focusedTab.id}
                            tab={focusedTab}
                            group={layout.focused}
                            rect={{ left: 0, top: 0, width: 1, height: 1 }}
                            focused
                            slot={slots[layout.focused] ?? null}
                            bare={false}
                            sidebar={sidebar}
                            access={code.access}
                            history={shared}
                            refreshCode={code.refresh}
                            open={open}
                            change={change}
                            onGone={onGone}
                            toggleSidebar={toggleSidebar}
                            userName={userName}
                        />
                    </>
                ) : (
                    <p className="p-4 text-sm text-muted-foreground">{t("bench.popped")}</p>
                )}
                <UnsavedDialog leaving={leaving} settle={settle} />
            </div>
        );
    return (
        <div
            ref={root}
            style={phone && keyboard ? { paddingBottom: keyboard } : undefined}
            className={ui.cn(
                "flex h-full min-h-0 min-w-0 flex-1 flex-col bg-muted",
                phone && screen.viewing && !keyboard && "pb-[var(--safe-bottom,0px)]"
            )}
        >
            {phone ? <OwnBottomTabs /> : null}
            {phone ? phoneActions.overlays : null}
            {listed ? (
                <PhoneHome
                    list={screen.list}
                    onList={screen.setList}
                    feed={buildFeed(items)}
                    items={items}
                    loading={rows === null || sidebar.rows === null}
                    codeShown={code.access !== null && code.access !== "none"}
                    codeOpen={codeOpen}
                    agents={
                        screen.list === "agents" ? <BenchAgents current={null} onOpen={fromList} /> : null
                    }
                    moreSessions={code.history.more}
                    moreChats={sidebar.hasMore("recent")}
                    onMoreSessions={code.history.loadMore}
                    onMoreChats={() => sidebar.loadMore("recent")}
                    onSearch={() => setDrawer(true)}
                    onNew={(mode) => startNew(mode)}
                    actions={phoneActions}
                />
            ) : phone ? (
                <PhoneSessionHeader
                    face={focusedTab ? faceOf(focusedTab) : null}
                    tabs={tabs}
                    active={focusedTab?.id ?? null}
                    session={session !== null && codeOpen}
                    slot={phoneSlot}
                    onBack={screen.back}
                    onTab={(id) => change((now) => bench.activate(now, id))}
                    onClose={(id) => change((now) => bench.closeTabs(now, [id]))}
                    onNew={() => startNew("chat")}
                    onView={(view) => {
                        if (session) open({ kind: "view", view, sessionId: session });
                    }}
                    onActions={current ? () => phoneActions.handlers.more(current) : null}
                />
            ) : null}
            <WorkbenchTour />
            <UnsavedDialog leaving={leaving} settle={settle} />
            <TabSwitcher
                entries={
                    switching === null
                        ? []
                        : bench.switcherTabs(layout).map((tab) => {
                              const face = faceOf(tab);
                              return { id: tab.id, icon: face.icon, title: tab.name || face.title };
                          })
                }
                at={switching}
                onAt={setSwitching}
                onChoose={(id) => change((now) => bench.activate(now, id))}
            />
            <WorkbenchPalette
                open={palette}
                onOpenChange={setPalette}
                sessionId={codeOpen ? session : null}
                entries={paletteEntries}
                actions={
                    palette
                        ? paletteActions({
                              t,
                              layout,
                              change,
                              wide,
                              codeOpen,
                              session,
                              focused: focusedTab,
                              waiting: waitingRows.length,
                              startNew: (mode) => startNew(mode),
                              findInFiles: () => showDock("find"),
                              floatTerminal: toggleFloat,
                              openWaiting,
                              ended: core.isSessionOver(
                                  byRow.get(session ?? "")?.state ?? "running"
                              ),
                              restart: (id) => void restartSession(id)
                          })
                        : NO_ACTIONS
                }
                onChoose={({ target, title }, beside) =>
                    fromList(target, { title: target.kind === "file" ? "" : title, beside })
                }
            />
            <div className={ui.cn("relative flex min-h-0 min-w-0 flex-1", listed && "hidden")}>
                {wide ? rail : null}
                {sideShown ? (
                    <>
                        <aside
                            style={{ width: sideWidth }}
                            className="flex min-h-0 shrink-0 flex-col bg-muted"
                        >
                            <SessionDrag.Provider value={wide ? sessionDrag : null}>
                                <SidebarKept.Provider value={sidebarKept}>
                                    {list({
                                        label: t("history.hide"),
                                        icon: PanelLeftClose,
                                        onClick: () => showSide(false)
                                    })}
                                </SidebarKept.Provider>
                            </SessionDrag.Provider>
                        </aside>
                        <ui.ResizeHandle
                            axis="x"
                            size={sideWidth}
                            min={SIDE.min}
                            max={SIDE.max}
                            label={t("bench.sideWidth")}
                            onChange={(size) => {
                                setSideWidth(size);
                                writeStored(SIDE_WIDTH_KEY, String(size));
                            }}
                            onReset={() => {
                                setSideWidth(SIDE.first);
                                writeStored(SIDE_WIDTH_KEY, "");
                            }}
                        />
                    </>
                ) : null}
                {!wide ? (
                    <ui.Dialog open={drawer} onOpenChange={setDrawer}>
                        <ui.DialogContent
                            showClose={false}
                            aria-describedby={undefined}
                            className="left-0 top-0 flex h-full max-h-none w-[22rem] max-w-[92vw] translate-x-0 translate-y-0 flex-row gap-0 overflow-hidden rounded-none rounded-r-xl border-y-0 border-l-0 bg-muted p-0 data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-left-4"
                        >
                            <ui.DialogTitle className="sr-only">
                                {t("history.title")}
                            </ui.DialogTitle>
                            {rail}
                            {list({
                                label: t("history.close"),
                                icon: X,
                                onClick: () => setDrawer(false)
                            })}
                        </ui.DialogContent>
                    </ui.Dialog>
                ) : null}

                <main
                    {...(phone ? swipe : {})}
                    className={ui.cn(
                        "relative min-h-0 min-w-0 flex-1 overflow-hidden bg-card",
                        // One card on the frame, rounded where the frame shows.
                        wide && "rounded-b-lg border-x border-b border-border"
                    )}
                >
                    {shownGroups.map((group) => {
                        const rect = rectOf.get(group.id)!;
                        const atLeft = rect.left < 0.001 && rect.top < 0.001;
                        const atRight = rect.left + rect.width > 0.999 && rect.top < 0.001;
                        return (
                            <section
                                key={group.id}
                                aria-label={t("bench.pane")}
                                data-focused={group.id === layout.focused || undefined}
                                onPointerDownCapture={() =>
                                    change((now) => bench.focusGroup(now, group.id))
                                }
                                onFocusCapture={() =>
                                    change((now) => bench.focusGroup(now, group.id))
                                }
                                style={{
                                    left: `${rect.left * 100}%`,
                                    top: `${rect.top * 100}%`,
                                    width: `${rect.width * 100}%`,
                                    height: `${rect.height * 100}%`
                                }}
                                className="pointer-events-none absolute flex flex-col overflow-hidden [&>*]:pointer-events-auto"
                            >
                                {phone ? null : <TabStrip
                                    layout={layout}
                                    group={group}
                                    faceOf={faceOf}
                                    change={change}
                                    drag={drag}
                                    onDragStart={start}
                                    dragged={dragged}
                                    onSlot={onSlot}
                                    codeOpen={codeOpen}
                                    session={
                                        codeOpen
                                            ? sessionOf(
                                                  group.tabs.find(
                                                      (tab) => tab.id === group.active
                                                  ) ?? null
                                              )
                                            : null
                                    }
                                    splits={wide}
                                    lead={
                                        wide && sideHidden && atLeft ? (
                                            <button
                                                type="button"
                                                className={STRIP_BUTTON}
                                                aria-label={t("history.show")}
                                                title={t("history.show")}
                                                onClick={() => showSide(true)}
                                            >
                                                <PanelLeft />
                                            </button>
                                        ) : null
                                    }
                                    trail={
                                        wide && dock === null && atRight ? (
                                            <button
                                                type="button"
                                                className={STRIP_BUTTON}
                                                aria-label={t("bench.dock.show")}
                                                title={t("bench.dock.show")}
                                                onClick={() => showDock("files")}
                                            >
                                                <PanelRight />
                                            </button>
                                        ) : null
                                    }
                                />}
                                <div
                                    data-pane-body={group.id}
                                    className="relative min-h-0 flex-1"
                                    // The tab itself is drawn over this, in one place for good.
                                    style={{ pointerEvents: group.active ? "none" : undefined }}
                                >
                                    {group.active ? null : (
                                        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                                            <p className="text-sm text-muted-foreground">
                                                {t("bench.empty")}
                                            </p>
                                            <div className="flex flex-wrap justify-center gap-2">
                                                <ui.Button
                                                    size="sm"
                                                    onClick={() => startNew("chat")}
                                                >
                                                    <MessageSquare className="size-4" />
                                                    {t("bench.newChat")}
                                                </ui.Button>
                                                {codeOpen ? (
                                                    <ui.Button
                                                        size="sm"
                                                        variant="outline"
                                                        onClick={() => startNew("code")}
                                                    >
                                                        <Code2 className="size-4" />
                                                        {t("bench.newTask")}
                                                    </ui.Button>
                                                ) : null}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </section>
                        );
                    })}

                    {mounted.map(({ tab, group }) => {
                        const rect = rectOf.get(group);
                        const shown = visible.has(tab.id) && rect !== undefined;
                        return (
                            <TabFrame
                                key={tab.id}
                                tab={tab}
                                group={group}
                                borrowed={
                                    tab.target.kind === "new" && wide
                                        ? bench.borrowedSession(layout, group)
                                        : null
                                }
                                rect={shown ? rect : null}
                                focused={shown && group === layout.focused}
                                slot={slots[group] ?? null}
                                bare={phone}
                                sidebar={sidebar}
                                access={code.access}
                                history={shared}
                                refreshCode={code.refresh}
                                open={open}
                                change={change}
                                onGone={onGone}
                                toggleSidebar={toggleSidebar}
                                userName={userName}
                            />
                        );
                    })}

                    {seams.map((seam) => (
                        <Seam
                            key={seam.path}
                            seam={seam}
                            change={change}
                            label={t("bench.resize")}
                        />
                    ))}

                    {drag && wide ? <DropShade drag={drag} rectOf={rectOf} /> : null}
                </main>

                {dockShown ? (
                    <>
                        <ui.ResizeHandle
                            axis="x"
                            side="end"
                            size={dockWidth}
                            min={DOCK.min}
                            max={DOCK.max}
                            label={t("bench.dockWidth")}
                            onChange={(size) => {
                                setDockWidth(size);
                                writeStored(DOCK_WIDTH_KEY, String(size));
                            }}
                            onReset={() => {
                                setDockWidth(DOCK.first);
                                writeStored(DOCK_WIDTH_KEY, "");
                            }}
                        />
                        <aside
                            aria-label={t("bench.dock.title")}
                            style={{ width: dockWidth }}
                            className="min-h-0 shrink-0"
                        >
                            <WorkbenchDock
                                sessionId={session}
                                file={
                                    focusedTab?.target.kind === "file"
                                        ? focusedTab.target.path
                                        : null
                                }
                                view={dock}
                                onView={showDock}
                                onOpen={(target, { preview, beside }) =>
                                    beside
                                        ? open(target, { beside })
                                        : change((now) => bench.openTab(now, target, { preview }))
                                }
                                onMoved={(sessionId, from, to) => {
                                    moveDrafts(sessionId, from, to);
                                    change((now) => bench.movePaths(now, sessionId, from, to));
                                }}
                                onHide={() => showDock(null)}
                            />
                        </aside>
                    </>
                ) : null}
            </div>
            {wide ? (
                <StatusBar
                    sessionId={session}
                    working={(rows ?? []).filter((row) => row.state === "working").length}
                    attention={attentionItems(rows ?? [], unread)}
                    onOpenAttention={(id, title) =>
                        open({ kind: "session", sessionId: id }, { title })
                    }
                    onMark={markUnread}
                    onTerminal={codeOpen && (session || floats.length > 0) ? toggleFloat : null}
                    repo={(session && byRow.get(session)?.repo) || null}
                    onRun={codeOpen && session ? runSaved : null}
                    commands={layout.commands ?? NO_COMMANDS}
                    onCommands={change}
                    live={(rows ?? []).filter((row) => row.live && !row.asleep)}
                    onOpenTask={(sessionId) => open({ kind: "session", sessionId })}
                    onPreview={
                        codeOpen && session
                            ? () =>
                                  open(
                                      { kind: "view", view: "preview", sessionId: session },
                                      { beside: true }
                                  )
                            : null
                    }
                />
            ) : null}
            {codeOpen
                ? floats.map((entry) => (
                      <FloatingTerminal
                          key={entry.sessionId}
                          sessionId={entry.sessionId}
                          shown={wide && floating === entry.sessionId}
                          run={entry.run}
                          onOpen={open}
                          onHide={() => setFloating(null)}
                          onClose={() => {
                              setFloating(null);
                              setFloats((now) =>
                                  now.filter((other) => other.sessionId !== entry.sessionId)
                              );
                          }}
                      />
                  ))
                : null}
            {drag ? (
                // Over everything while a tab is dragged, or a preview's frame
                // would take the pointer and the drag would stop there.
                <>
                    <div className="fixed inset-x-0 bottom-0 top-[var(--window-controls-height)] z-50 cursor-grabbing" />
                    {drag.drop?.kind === "list" ? (
                        <span
                            aria-hidden
                            className="pointer-events-none fixed z-50 h-0.5 bg-primary"
                            style={{
                                left: drag.drop.line.x,
                                top: drag.drop.line.y - 1,
                                width: drag.drop.line.width
                            }}
                        />
                    ) : null}
                    <span
                        aria-hidden
                        className="pointer-events-none fixed z-50 max-w-[220px] truncate rounded-lg border border-border bg-elevated px-2 py-1 text-[0.8125rem] text-foreground shadow-lg"
                        style={{ left: drag.x + 10, top: drag.y + 10 }}
                    >
                        {(() => {
                            if (drag.tabId.startsWith(DRAGGED_SESSION)) {
                                const id = drag.tabId.slice(DRAGGED_SESSION.length);
                                return byRow.get(id)?.title || t("board.untitled");
                            }
                            const tab = bench.findTab(layout, drag.tabId)?.tab;
                            return tab ? tab.name || faceOf(tab).title : null;
                        })()}
                    </span>
                </>
            ) : null}
        </div>
    );
}

/** One tab's content, laid over its pane. It is the same element wherever the
 *  tab goes, so nothing in it starts over when a pane is split or closed. */
function TabFrame({
    tab,
    group,
    rect,
    focused,
    slot,
    bare,
    sidebar,
    access,
    history,
    refreshCode,
    open,
    change,
    onGone,
    toggleSidebar,
    borrowed,
    userName
}: Omit<PolarPane, "visible" | "become" | "gone" | "borrow"> & {
    group: string;
    /** No strip of tabs above it. */
    bare: boolean;
    rect: bench.GroupRect | null;
    change: (step: (layout: bench.WorkbenchLayout) => bench.WorkbenchLayout) => void;
    onGone: (target: bench.TabTarget) => void;
    userName: string | null;
}) {
    const visible = rect !== null;
    const become = useCallback(
        (target: bench.TabTarget) => change((now) => bench.retarget(now, tab.id, target)),
        [change, tab.id]
    );
    const gone = useCallback(() => onGone(tab.target), [onGone, tab.target]);
    const borrow = useCallback<PolarPane["borrow"]>(
        (view) => {
            if (!borrowed) return;
            const target = { kind: "view" as const, sessionId: borrowed, view };
            change((now) => bench.borrowInto(now, tab.id, target));
        },
        [borrowed, change, tab.id]
    );
    const pane = useMemo<PolarPane>(
        () => ({
            tab,
            visible,
            focused,
            slot,
            sidebar,
            access,
            history,
            refreshCode,
            open,
            become,
            gone,
            borrowed,
            borrow,
            toggleSidebar
        }),
        [
            tab,
            visible,
            focused,
            slot,
            sidebar,
            access,
            history,
            refreshCode,
            open,
            become,
            gone,
            borrowed,
            borrow,
            toggleSidebar
        ]
    );
    const focus = () => change((now) => bench.focusGroup(now, group));
    return (
        <div
            role="tabpanel"
            hidden={!visible}
            inert={!visible}
            data-tab-panel={tab.id}
            onPointerDownCapture={focus}
            onFocusCapture={focus}
            style={
                rect
                    ? {
                          left: `${rect.left * 100}%`,
                          top: `calc(${rect.top * 100}% + var(--strip))`,
                          width: `${rect.width * 100}%`,
                          height: `calc(${rect.height * 100}% - var(--strip))`
                      }
                    : undefined
            }
            className={ui.cn(
                "absolute min-h-0 min-w-0 overflow-hidden bg-card",
                bare ? "[--strip:0px]" : "[--strip:36px] [@media(pointer:coarse)]:[--strip:48px]",
                visible && "flex"
            )}
        >
            <PolarPaneProvider value={pane}>
                <TabContent target={tab.target} userName={userName} />
            </PolarPaneProvider>
        </div>
    );
}

const RESIZE_STEP = 0.02;

/** The line between two panes, dragged or moved with the arrows. */
function Seam({
    seam,
    change,
    label
}: {
    seam: bench.SeamRect;
    change: (step: (layout: bench.WorkbenchLayout) => bench.WorkbenchLayout) => void;
    label: string;
}) {
    const row = seam.direction === "row";
    const { box, ratio, path } = seam;
    const set = (next: number) => change((now) => bench.resizeSplit(now, path, next));
    const move = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const stage = event.currentTarget.parentElement!.getBoundingClientRect();
        set(
            row
                ? ((event.clientX - stage.left) / stage.width - box.left) / box.width
                : ((event.clientY - stage.top) / stage.height - box.top) / box.height
        );
    };
    return (
        <div
            role="separator"
            tabIndex={0}
            aria-label={label}
            aria-orientation={row ? "vertical" : "horizontal"}
            aria-valuemin={Math.round(bench.MIN_RATIO * 100)}
            aria-valuemax={Math.round((1 - bench.MIN_RATIO) * 100)}
            aria-valuenow={Math.round(ratio * 100)}
            onPointerDown={(event) => {
                if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={move}
            onDoubleClick={() => set(0.5)}
            onKeyDown={(event) => {
                const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
                if (!step) return;
                event.preventDefault();
                set(ratio + step * RESIZE_STEP);
            }}
            style={
                row
                    ? {
                          left: `${(box.left + box.width * ratio) * 100}%`,
                          top: `${box.top * 100}%`,
                          height: `${box.height * 100}%`
                      }
                    : {
                          top: `${(box.top + box.height * ratio) * 100}%`,
                          left: `${box.left * 100}%`,
                          width: `${box.width * 100}%`
                      }
            }
            className={ui.cn(
                "group/seam absolute z-20 touch-none outline-none",
                row
                    ? "w-[7px] -translate-x-1/2 cursor-col-resize"
                    : "h-[7px] -translate-y-1/2 cursor-row-resize"
            )}
        >
            <span
                className={ui.cn(
                    "absolute bg-border-strong transition-colors delay-200 group-hover/seam:bg-muted-foreground group-focus-visible/seam:bg-ring group-active/seam:bg-muted-foreground group-active/seam:delay-0",
                    row ? "inset-y-0 start-1/2 w-px" : "inset-x-0 top-1/2 h-px"
                )}
            />
        </div>
    );
}

/** Where the dragged tab would go: the whole pane, or the half it splits. */
function DropShade({
    drag,
    rectOf
}: {
    drag: { readonly drop: TabDrop | null };
    rectOf: ReadonlyMap<string, bench.GroupRect>;
}) {
    if (drag.drop?.kind !== "body") return null;
    const rect = rectOf.get(drag.drop.group);
    if (!rect) return null;
    const { zone } = drag.drop;
    // Placed by inline offsets like the pane itself: a drop on the right is the
    // right of the screen, whichever way the language reads.
    const half = {
        left: zone === "right" ? "50%" : 0,
        right: zone === "left" ? "50%" : 0,
        top: zone === "down" ? "50%" : 0,
        bottom: zone === "up" ? "50%" : 0
    };
    return (
        <div
            aria-hidden
            className="pointer-events-none absolute z-30 p-1.5 pt-[42px]"
            style={{
                left: `${rect.left * 100}%`,
                top: `${rect.top * 100}%`,
                width: `${rect.width * 100}%`,
                height: `${rect.height * 100}%`
            }}
        >
            <div className="relative h-full w-full">
                <div
                    className="absolute rounded-lg border border-primary bg-primary/15 transition-all duration-fast"
                    style={half}
                />
            </div>
        </div>
    );
}
