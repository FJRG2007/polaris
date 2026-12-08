/**
 * The box every hospitality screen is drawn in, inside the dashboard and on a
 * linked device alike. A till is not a web page: the window never scrolls,
 * the title line and every action bar stay where the hand expects them, and each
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
import type { ReactNode } from "react";
import { PAGE_BLEED } from "@polaris/ui";
import { TOUCH_PAGE, TOUCH_ROW } from "./touch";
import { DegradedBanner } from "./connection";
import { PrintAgent } from "./print-agent";
import { PhoneHint, ViewMenu } from "./view-menu";
import { VENUE_KEY_ATTRIBUTE } from "./venue-choice";

/** The screens that lay out their own panes; every other one scrolls as a page. */
const WORKSPACES: ReadonlySet<string> = new Set(["", "service", "kitchen", "pass", "calling", "display"]);

/**
 * The screens whose title stands alone: Settings lists its own sections and
 * holds this device's view settings on its Device page, so a hint and the
 * Device button would only repeat what is already on screen.
 */
const BARE_TITLE: ReadonlySet<string> = new Set(["settings"]);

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

/**
 * The hospitality page inside the dashboard: edge to edge in what the shell
 * leaves (PAGE_BLEED also stops the shell's own content area from scrolling),
 * the screen's name, hint and View button on one fixed line, the screen under
 * them in its WorkArea. The screens themselves are listed by Polaris' own rail
 * and phone drawer (`sections.ts`), as every app's are: the page carries no
 * second list of them (BUG-0190). The venue is picked in the app bar
 * (`venue-picker.tsx`, passed as `picker`), which falls back to a row above the
 * title where the bar has no room.
 */
export function TabFrame(props: { title: string; tab: string; hint?: string; venueKey?: string; picker?: ReactNode; children: ReactNode }) {
    const bare = BARE_TITLE.has(props.tab);
    const hint = bare ? undefined : props.hint;
    return (
        // Where the screens find this account's remembered venue (`venue-choice`); a linked device's page has none.
        <div className={`${PAGE_BLEED} flex flex-col ${TOUCH_PAGE}`} {...(props.venueKey ? { [VENUE_KEY_ATTRIBUTE]: props.venueKey } : {})}>
            {props.picker}
            {/* On a phone with a check open, the title and the check's header read as one block: one rule under both, not two. */}
            <div data-hospitality-title-row className={`${STRIP_ROW} min-h-10 ${TOUCH_ROW} max-sm:[body:has([data-order-screen])_&]:border-b-0`}>
                <h1 className="min-w-0 truncate ps-3 text-sm font-semibold" title={props.title}>
                    {props.title}
                </h1>
                <ViewMenu hint={hint} menu={!bare} />
            </div>
            <PhoneHint hint={hint} />
            <DegradedBanner />
            <PrintAgent />
            <WorkArea tab={props.tab}>{props.children}</WorkArea>
        </div>
    );
}
