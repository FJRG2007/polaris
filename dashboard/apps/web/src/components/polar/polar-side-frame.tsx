"use client";

/**
 * The workbench's own frame around a Polar page that is not the workbench: its
 * rail and its sidebar, where a press goes to /polar. Putting the sidebar away
 * and its width are the choices made there; on a narrow screen it opens from
 * the top bar's menu button.
 */

import * as ui from "@polaris/ui";
import { useRouter } from "next/navigation";
import { useWide } from "@/components/polar/use-wide";
import { markOf } from "@/lib/polar/phone/marks";
import { usePolarCode } from "@/components/polar/polar-code";
import { usePolarRuns } from "@/components/polar/polar-runs";
import { PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import * as bench from "@/lib/polar/workbench/layout";
import { PolarThreads } from "@/components/polar/polar-threads";
import { usePageNavDrawer } from "@/components/page-nav-drawer";
import type { StoredLayout } from "@/lib/polar/workbench/layout-keeper";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { WorkbenchRail } from "@/components/polar/workbench/chrome";
import type { OpenFromList } from "@/components/polar/workbench/side";
import { useLayout } from "@/components/polar/workbench/use-layout";
import { BenchAgents } from "@/components/polar/agents-bench/bench-agents";
import { usePolarSidebar } from "@/components/polar/use-polar-sidebar";
import { ProjectTree } from "@/components/polar/workbench/project-tree";
import { SidebarKept } from "@/components/polar/workbench/sidebar-kept";
import { currentMarks, saveMarks, useMarks } from "@/components/polar/phone/use-marks";
import { useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { SIDEBAR_KEY, readStored, writeStored } from "@/lib/polar/stored";

/** As the workbench keeps and bounds its sidebar. */
const SIDE_WIDTH_KEY = "polar.bench.sideWidth";
const SIDE = { first: 280, min: 220, max: 500 };
const NO_ORDER: readonly string[] = [];

export function PolarSideFrame({
    first,
    saves,
    userId,
    here,
    children
}: {
    /** The page on screen, for the rail to mark. */
    here: string;
    /** The workbench's layout, which the sidebar keeps its choices with. */
    first: StoredLayout;
    saves: boolean;
    userId: string;
    children: ReactNode;
}) {
    const t = useTranslations("polar");
    const router = useRouter();
    const wide = useWide();
    const [hidden, setHidden] = useState(false);
    const [drawer, setDrawer] = useState(false);
    const [width, setWidth] = useState(SIDE.first);
    // Before the first paint, so a sidebar put away never flashes open.
    useLayoutEffect(() => {
        setHidden(readStored(SIDEBAR_KEY) === "hidden");
        const kept = Number(readStored(SIDE_WIDTH_KEY));
        if (kept) setWidth(Math.min(SIDE.max, Math.max(SIDE.min, kept)));
    }, []);
    const [layout, setLayout] = useLayout(userId, first, saves);
    const sidebarKept = useMemo(
        () => ({
            muted: new Set(layout.muted),
            setMuted: (sessionId: string, on: boolean) =>
                setLayout((now) => bench.setMuted(now, sessionId, on)),
            order: layout.order ?? NO_ORDER,
            setOrder: (order: readonly string[]) =>
                setLayout((now) => ({ ...now, order: [...order] })),
            agentsFirst: layout.agentsFirst ?? false,
            setAgentsFirst: (agentsFirst: boolean) =>
                setLayout((now) => ({ ...now, agentsFirst }))
        }),
        [layout.muted, layout.order, layout.agentsFirst, setLayout]
    );
    const sidebar = usePolarSidebar({
        enabled: wide ? !hidden : drawer,
        onRemoved: () => undefined
    });
    const runs = usePolarRuns(wide ? !hidden : drawer, null);
    const code = usePolarCode({ always: true });
    const marks = useMarks();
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
                ids.map((id) => ({ ...markOf(currentMarks(), "session", id), unread: on }))
            ),
        []
    );
    const openDrawer = useCallback(() => setDrawer(true), []);
    usePageNavDrawer(wide ? null : openDrawer);

    const hide = (next: boolean) => {
        setHidden(next);
        writeStored(SIDEBAR_KEY, next ? "hidden" : "shown");
    };
    const go = (href: string) => {
        setDrawer(false);
        router.push(href);
    };
    const fromList: OpenFromList = (target) => {
        if (target.kind === "session") go(`/polar?session=${encodeURIComponent(target.sessionId)}`);
        else if (target.kind === "chat") go(`/polar?thread=${encodeURIComponent(target.threadId)}`);
        else if (target.kind === "agent") go(`/polar?agentPage=${encodeURIComponent(target.agentId)}`);
        else go("/polar");
    };
    const mayCode = code.access !== null && code.access !== "none";
    const list = (close: Parameters<typeof PolarThreads>[0]["hide"]) => (
        <SidebarKept.Provider value={sidebarKept}>
            <PolarThreads
                sidebar={sidebar}
                activeId=""
                runs={runs}
                onOpen={(id) => go(`/polar?thread=${encodeURIComponent(id)}`)}
                onNew={(projectId) => go(`/polar?new=${encodeURIComponent(projectId ?? "1")}`)}
                hide={close}
                searchesCode={mayCode}
                bench={{
                    steps: null,
                    repos: mayCode,
                    projects: (slot) => {
                        const projects = (
                            <ProjectTree
                                key="projects"
                                history={code.access === "none" ? null : code.history}
                                slot={slot}
                                canManage={code.access === "manage"}
                                unread={unread}
                                current={null}
                                openTabs={new Set()}
                                onOpen={fromList}
                                onNew={(repo) =>
                                    go(
                                        `/polar?session=new${repo ? `&repo=${encodeURIComponent(repo)}` : ""}`
                                    )
                                }
                                onUnread={markUnread}
                            />
                        );
                        const agents = (
                            <BenchAgents key="agents" current={null} onOpen={fromList} />
                        );
                        return layout.agentsFirst ? [agents, projects] : [projects, agents];
                    }
                }}
            />
        </SidebarKept.Provider>
    );

    return (
        <>
            {wide ? (
                <WorkbenchRail
                    code={mayCode}
                    here={here}
                    asking={(code.history.rows ?? []).filter((row) => row.state === "waiting").length}
                    onHome={() => go("/polar")}
                />
            ) : null}
            {wide && !hidden ? (
                <>
                    <aside style={{ width }} className="flex min-h-0 shrink-0 flex-col bg-muted">
                        {list({
                            label: t("history.hide"),
                            icon: PanelLeftClose,
                            onClick: () => hide(true)
                        })}
                    </aside>
                    <ui.ResizeHandle
                        axis="x"
                        size={width}
                        min={SIDE.min}
                        max={SIDE.max}
                        label={t("bench.sideWidth")}
                        onChange={(size) => {
                            setWidth(size);
                            writeStored(SIDE_WIDTH_KEY, String(size));
                        }}
                        onReset={() => {
                            setWidth(SIDE.first);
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
                        className="left-0 top-0 flex h-full max-h-none w-72 max-w-[85vw] translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none rounded-r-xl border-y-0 border-l-0 bg-muted p-0 data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-left-4"
                    >
                        <ui.DialogTitle className="sr-only">{t("history.title")}</ui.DialogTitle>
                        {list({
                            label: t("history.close"),
                            icon: X,
                            onClick: () => setDrawer(false)
                        })}
                    </ui.DialogContent>
                </ui.Dialog>
            ) : null}
            <div
                data-shell-scroll
                // The app's own page padding, so a page that fills the window still does.
                className="relative min-w-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-4 md:px-6 md:py-5"
            >
                {wide && hidden ? (
                    <ui.Button
                        type="button"
                        size="icon-sm"
                        variant="ghost"
                        className="mb-2"
                        aria-label={t("history.show")}
                        title={t("history.show")}
                        onClick={() => hide(false)}
                    >
                        <PanelLeftOpen className="size-4 shrink-0" />
                    </ui.Button>
                ) : null}
                {children}
            </div>
        </>
    );
}
