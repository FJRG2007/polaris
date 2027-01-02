"use client";

/**
 * The frame around one open tab on a phone: a header with the way back, the
 * full-screen switcher between tabs, a swipe to the next one, and room left
 * for the keyboard.
 */

import * as ui from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { TabFace } from "@/components/polar/workbench/tab-strip";
import { PhoneSheet, SheetItem, haptic } from "@/components/polar/phone/sheet";
import { StateMark, type TabState } from "@/components/polar/workbench/tab-state";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
    ArrowLeft,
    Ellipsis,
    FolderTree,
    GitBranch,
    GitPullRequest,
    Globe,
    Plus,
    SquareTerminal,
    X
} from "lucide-react";

/** The keyboard takes at least this much; less is a toolbar sliding. */
const KEYBOARD = 120;
/** How far sideways a finger goes to change tab. */
const SWIPE = 72;

export type SessionView = "files" | "changes" | "terminal" | "preview" | "pull";

export interface PhoneTab {
    readonly id: string;
    readonly face: TabFace;
}

/** What the keyboard covers of the page. An app shell that resizes the page
 *  for its keyboard covers nothing, so nothing is added there. */
export function useKeyboardInset(): number {
    const [inset, setInset] = useState(0);
    useEffect(() => {
        const viewport = window.visualViewport;
        if (!viewport) return;
        const read = () => {
            const covered = Math.round(window.innerHeight - viewport.height - viewport.offsetTop);
            setInset(covered >= KEYBOARD ? covered : 0);
        };
        read();
        viewport.addEventListener("resize", read);
        viewport.addEventListener("scroll", read);
        return () => {
            viewport.removeEventListener("resize", read);
            viewport.removeEventListener("scroll", read);
        };
    }, []);
    return inset;
}

/** Whether a sideways finger here means something to what it is on. */
export function ownsSwipe(target: Element | null, stop: Element): boolean {
    for (let at = target; at && at !== stop; at = at.parentElement) {
        if (at.matches("input, textarea, select, canvas, iframe, [contenteditable=true], [role=slider], .xterm, .cm-editor"))
            return true;
        if (at.scrollWidth > at.clientWidth + 1) {
            const overflow = getComputedStyle(at).overflowX;
            if (overflow === "auto" || overflow === "scroll") return true;
        }
    }
    return false;
}

/** Sideways swipes between tabs: 1 is the next one, -1 the one before. */
export function useTabSwipe(step: (by: 1 | -1) => void) {
    const from = useRef<{ x: number; y: number } | null>(null);
    return {
        onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => {
            from.current =
                event.pointerType === "touch" &&
                event.isPrimary &&
                !ownsSwipe(event.target as Element, event.currentTarget)
                    ? { x: event.clientX, y: event.clientY }
                    : null;
        },
        onPointerUpCapture: (event: ReactPointerEvent<HTMLElement>) => {
            const start = from.current;
            from.current = null;
            if (!start) return;
            const x = event.clientX - start.x;
            if (Math.abs(x) < SWIPE || Math.abs(x) < 2 * Math.abs(event.clientY - start.y)) return;
            if (window.getSelection()?.toString()) return;
            haptic();
            step(x < 0 ? 1 : -1);
        },
        onPointerCancelCapture: () => {
            from.current = null;
        }
    };
}

export function PhoneSessionHeader({
    face,
    tabs,
    active,
    session,
    slot,
    onBack,
    onTab,
    onClose,
    onNew,
    onView,
    onActions
}: {
    face: TabFace | null;
    tabs: readonly PhoneTab[];
    active: string | null;
    /** Set when the tab is about a session this account may steer. */
    session: boolean;
    /** Where the tab on screen puts its own buttons. */
    slot: (element: HTMLElement | null) => void;
    onBack: () => void;
    onTab: (id: string) => void;
    onClose: (id: string) => void;
    onNew: () => void;
    onView: (view: SessionView) => void;
    /** The row's actions for what is on screen, when it is a chat or session. */
    onActions: (() => void) | null;
}) {
    const t = useTranslations("polar");
    const [switching, setSwitching] = useState(false);
    const [more, setMore] = useState(false);
    const title = face?.title ?? t("page.title");
    const views = [
        { view: "files", icon: <FolderTree />, label: t("code.pane.files") },
        { view: "changes", icon: <GitBranch />, label: t("code.pane.changes") },
        { view: "terminal", icon: <SquareTerminal />, label: t("code.pane.terminal") },
        { view: "preview", icon: <Globe />, label: t("code.pane.preview") },
        { view: "pull", icon: <GitPullRequest />, label: t("code.pane.pull") }
    ] as const;
    const pick = (run: () => void) => () => {
        setMore(false);
        run();
    };
    return (
        <header className="flex h-[54px] shrink-0 items-center gap-1 border-b border-border bg-surface px-1">
            <button type="button" className={ROUND} aria-label={t("phone.back")} onClick={onBack}>
                <ArrowLeft className="size-7" />
            </button>
            <button
                type="button"
                onClick={() => setSwitching(true)}
                aria-label={t("phone.switchTabs", { title, count: tabs.length })}
                className="flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
                <span title={face?.full} className="max-w-full truncate text-[1.0625rem] font-semibold leading-[1.3125rem]">
                    {title}
                </span>
                <span className="flex items-center gap-1 text-[0.8125rem] leading-[1.0625rem] text-muted-foreground">
                    {face?.state ? <StateMark state={face.state} /> : null}
                    {t("phone.tabCount", { count: tabs.length })}
                </span>
            </button>
            <div ref={slot} className="flex shrink-0 items-center" />
            {session ? (
                <button type="button" className={ROUND} aria-label={t("code.pane.changes")} onClick={() => onView("changes")}>
                    <GitBranch className="size-[22px]" />
                </button>
            ) : null}
            <button type="button" className={ROUND} aria-label={t("phone.more.title")} onClick={() => setMore(true)}>
                <Ellipsis className="size-[22px]" />
            </button>

            <PhoneSheet open={more} onClose={() => setMore(false)} title={title}>
                {session
                    ? views.map((each) => (
                          <SheetItem key={each.view} icon={each.icon} label={each.label} onClick={pick(() => onView(each.view))} />
                      ))
                    : null}
                {onActions ? (
                    <SheetItem icon={<Ellipsis />} label={t("phone.moreActions")} onClick={pick(onActions)} />
                ) : null}
                <SheetItem icon={<Plus />} label={t("phone.newTab")} onClick={pick(onNew)} />
                {active ? <SheetItem icon={<X />} label={t("phone.closeTab")} onClick={pick(() => onClose(active))} /> : null}
            </PhoneSheet>

            <ui.Dialog open={switching} onOpenChange={setSwitching}>
                <ui.DialogContent
                    showClose={false}
                    aria-describedby={undefined}
                    className="left-0 top-0 flex h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 bg-surface p-0 pt-[var(--safe-top,0px)] data-[state=open]:zoom-in-100"
                >
                    <div className="flex h-[54px] shrink-0 items-center gap-2 ps-4 pe-1">
                        <ui.DialogTitle className="min-w-0 flex-1 truncate text-[1.1875rem] font-semibold">
                            {t("phone.tabCount", { count: tabs.length })}
                        </ui.DialogTitle>
                        <button type="button" className={ROUND} aria-label={t("phone.closeSwitcher")} onClick={() => setSwitching(false)}>
                            <X className="size-[22px]" />
                        </button>
                    </div>
                    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
                        {groupsOf(tabs).map(([name, group]) => (
                            <section key={name} aria-label={t(`phone.${name}`)}>
                                <h3 className="py-2 text-sm font-medium text-muted-foreground">{t(`phone.${name}`)}</h3>
                                <ul className="space-y-2">
                                    {group.map(({ id, face: each }) => (
                                        <li
                                            key={id}
                                            className={ui.cn(
                                                "flex min-h-[52px] items-center rounded-2xl border bg-card",
                                                id === active ? "border-primary" : "border-border"
                                            )}
                                        >
                                            <button
                                                type="button"
                                                aria-current={id === active ? "true" : undefined}
                                                onClick={() => {
                                                    setSwitching(false);
                                                    onTab(id);
                                                }}
                                                className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 ps-4 text-start focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [&>svg]:size-5 [&>svg]:shrink-0"
                                            >
                                                {each.icon}
                                                <span title={each.full} className="min-w-0 flex-1">
                                                    <span className="block truncate">{each.title}</span>
                                                    {each.full !== each.title ? (
                                                        <span className="block truncate text-[0.8125rem] text-muted-foreground">
                                                            {each.full}
                                                        </span>
                                                    ) : null}
                                                </span>
                                                {each.state ? <StateMark state={each.state} /> : null}
                                            </button>
                                            <button
                                                type="button"
                                                className={ROUND}
                                                aria-label={t("phone.closeNamed", { title: each.title })}
                                                onClick={() => onClose(id)}
                                            >
                                                <X className="size-4" />
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        ))}
                    </div>
                    <div className="shrink-0 p-4 pb-[calc(1rem+var(--safe-bottom,0px))]">
                        <ui.Button
                            className="h-12 w-full rounded-full"
                            onClick={() => {
                                setSwitching(false);
                                onNew();
                            }}
                        >
                            <Plus className="size-4" />
                            {t("phone.newTab")}
                        </ui.Button>
                    </div>
                </ui.DialogContent>
            </ui.Dialog>
        </header>
    );
}

const ROUND =
    "flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground active:opacity-70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

function groupsOf(tabs: readonly PhoneTab[]): [("needsYou" | "working" | "other"), PhoneTab[]][] {
    const of = (state: TabState | null): "needsYou" | "working" | "other" =>
        state === "asking" || state === "failed" ? "needsYou" : state === "working" ? "working" : "other";
    return (["needsYou", "working", "other"] as const)
        .map((name): ["needsYou" | "working" | "other", PhoneTab[]] => [
            name,
            tabs.filter((tab) => of(tab.face.state) === name)
        ])
        .filter(([, group]) => group.length > 0);
}
