/**
 * The box every hospitality screen is drawn in, inside the dashboard and on a
 * linked device alike. A till is not a web page: the window never scrolls,
 * the tabs and every action bar stay where the hand expects them, and each
 * pane scrolls on its own and only that pane (the 2026-11-29 report: "many
 * scroll problems" - the whole page, tabs included, scrolled under a list that
 * scrolled as well).
 *
 * Two shapes of screen. A workspace (service, kitchen, calling, customer
 * display) takes exactly the height left and lays out its own scrolling panes;
 * a page (menu, till, reservations, devices) scrolls as one pane. Either way
 * there is one scroll region per axis per pane, and an overscroll never pulls
 * the page or the browser's refresh along with it.
 */
import Link from "next/link";
import type { ReactNode } from "react";
import { PAGE_BLEED } from "@polaris/ui";
import { TOUCH, TOUCH_PAGE } from "./touch";
import { DegradedBanner } from "./connection";
import { PhoneHint, ViewMenu } from "./view-menu";

/** The screens that lay out their own panes; every other one scrolls as a page. */
const WORKSPACES: ReadonlySet<string> = new Set(["", "service", "kitchen", "pass", "calling", "display"]);

/** Whether the screen at this tab lays out its own panes. */
export function isWorkspace(tab: string): boolean {
    return WORKSPACES.has(tab);
}

/** The work area under the tabs: the whole of the height left, and the one place the screen scrolls in. */
export function WorkArea(props: { tab: string; children: ReactNode }) {
    return isWorkspace(props.tab) ? (
        <div data-hospitality-work className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {props.children}
        </div>
    ) : (
        <div data-hospitality-work className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
            {props.children}
        </div>
    );
}

/** A linked device's whole window: exactly the screen, never taller, never scrolled as a page. */
export const DEVICE_FRAME = "flex h-dvh min-w-0 flex-col overflow-hidden bg-background";

/** The strip of tabs above the work area: never shrinks, scrolls sideways on a narrow screen. */
export const TAB_STRIP = "flex min-w-0 shrink-0 items-center gap-1 overflow-x-auto overscroll-x-contain border-b px-3 py-1.5";

/**
 * The row the tab strip sits in: tabs scroll sideways on their own, and the
 * screen's hint and the View button stay put at the end, never scrolled away.
 */
export const STRIP_ROW = "flex min-w-0 shrink-0 items-center border-b pe-3";

/** A tab of the dashboard's hospitality page, already translated. */
export type FrameTab = { readonly href: string; readonly label: string; readonly current: boolean };

/**
 * The hospitality page inside the dashboard: edge to edge in what the shell
 * leaves (PAGE_BLEED also stops the shell's own content area from scrolling),
 * the tabs fixed on top, the screen under them in its WorkArea.
 */
export function TabFrame(props: { label: string; tab: string; tabs: readonly FrameTab[]; hint?: string; children: ReactNode }) {
    return (
        <div className={`${PAGE_BLEED} flex flex-col ${TOUCH_PAGE}`}>
            <div className={STRIP_ROW}>
            <nav className={`${TAB_STRIP} flex-1 border-b-0`} aria-label={props.label}>
                {props.tabs.map((x) => (
                    <Link
                        key={x.href}
                        href={x.href}
                        aria-current={x.current ? "page" : undefined}
                        className={
                            x.current
                                ? `flex h-8 shrink-0 items-center rounded-md bg-muted px-3 text-sm font-medium ${TOUCH}`
                                : `flex h-8 shrink-0 items-center rounded-md px-3 text-sm text-muted-foreground hover:bg-muted ${TOUCH}`
                        }
                    >
                        {x.label}
                    </Link>
                ))}
            </nav>
            <ViewMenu hint={props.hint} />
            </div>
            <PhoneHint hint={props.hint} />
            <DegradedBanner />
            <WorkArea tab={props.tab}>{props.children}</WorkArea>
        </div>
    );
}
