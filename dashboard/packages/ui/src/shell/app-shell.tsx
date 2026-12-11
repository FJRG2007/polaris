/**
 * The dashboard chrome: a slim top bar carrying the app switcher on the left and
 * account/edition controls on the right, an optional left navigation rail, and
 * the scrolling content area. Kept presentational and responsive - on narrow
 * viewports the rail moves into a drawer behind the header's menu button, and
 * the bar sheds the wordmark and the search field before its controls collide;
 * callers supply the actual nav and account menu.
 */

import { cn } from "../lib/cn";
import { ShellMain } from "./shell-main";
import { TitlebarWidths } from "./titlebar-widths";
import type { ReactNode } from "react";

export function AppShell({
    mark,
    switcher,
    navButton,
    search,
    account,
    sidebar,
    aside,
    bottomBar,
    children
}: {
    /** The wordmark in the top-left. Callers pass it wrapped in their router's
     *  link so pressing it goes home the way a logo does everywhere else; the
     *  bare mark is the fallback for chrome with nowhere to go. */
    mark?: ReactNode;
    switcher: ReactNode;
    /** Opens the rail on viewports too narrow to show it beside the content
     *  (see MobileNav). Callers pass nothing for a section-less app. */
    navButton?: ReactNode;
    /** Global search, centered in the top bar. */
    search?: ReactNode;
    account: ReactNode;
    sidebar?: ReactNode;
    /** A panel on the right of the content (Polar), which places itself. */
    aside?: ReactNode;
    /** The tab bar along the bottom of a phone screen (see BottomTabs), under
     *  the content. It pads itself clear of the home indicator, so while it is
     *  drawn the content above it does not - see `data-shell-tabs`. */
    bottomBar?: ReactNode;
    children: ReactNode;
}) {
    return (
        // The window never scrolls: the shell is exactly the viewport, and the
        // content area under the header is the one thing that does. When the
        // document scrolled under a sticky header, the window's scrollbar ran
        // the full height of the screen - up beside the header, as if the bar
        // itself were part of what scrolls.
        <div className="group/shell relative flex h-[calc(100dvh-var(--connection-banner-height,0px))] flex-col overflow-hidden bg-background print:block print:h-auto print:overflow-visible">
            {/* The bar's background runs under the notch and the status bar; its
                controls start below them and inside the side insets of a phone
                held sideways (see --safe-top in tokens.css). The frame is what
                the bar's `tb-*` widths measure: the window less the desktop
                app's buttons, so the bar shows what a browser of that width
                shows (see `.app-titlebar-frame`). */}
            <div className="app-titlebar-frame z-40 h-[calc(var(--header-height)+var(--header-safe-top))] shrink-0 border-b border-border bg-surface pt-[var(--header-safe-top)]">
                <TitlebarWidths />
                <header className="app-titlebar flex h-full items-center justify-between gap-1 pe-[calc(0.5rem+var(--safe-end))] ps-[calc(0.5rem+var(--safe-start))] tb-sm:gap-4 tb-sm:pe-[calc(1rem+var(--safe-end))] tb-sm:ps-[calc(1rem+var(--safe-start))]">
                    {/* When the bar runs out of room - the desktop app's window
                        buttons take its right end at the same window width - this
                        side gives way, cut at its own edge; it never runs on under
                        the account controls, which always stay whole. */}
                    <div className="flex min-w-0 items-center gap-1 [overflow-clip-margin:0.5rem] [overflow:clip] tb-sm:gap-3">
                        {navButton}
                        {mark ?? <PolarisMark className="shrink-0" nameClassName="hidden tb-sm:inline" />}
                        {switcher}
                        {/* Pages portal contextual controls here (e.g. the Deploy project +
                            environment selectors), to the right of the app switcher. */}
                        <div
                            id="polaris-header-slot"
                            className="flex min-w-0 items-center gap-1 tb-sm:gap-2"
                        />
                    </div>
                    {/* The field only earns the middle of the bar once it renders as a
                        field; below that it is an icon and sits with the account controls.
                        `ms-auto` is what puts it there: the bar spreads its three
                        children apart (`justify-between`), so an icon left to it
                        landed halfway between the switcher and the controls -
                        nowhere near either. The auto margin takes that slack, so
                        the icon sits with the controls, and the negative end margin
                        trims the bar's gap between groups down to the controls' own
                        gap between each other. From `tb-lg` up the field grows into
                        the slack itself and is centered. */}
                    {search ? (
                        <div
                            data-shell-search=""
                            className="-me-0.5 ms-auto flex min-w-0 shrink-0 justify-end px-0 tb-sm:-me-2 tb-lg:me-0 tb-lg:ms-0 tb-lg:flex-1 tb-lg:shrink tb-lg:justify-center tb-lg:px-2"
                        >
                            {search}
                        </div>
                    ) : null}
                    {/* Ends where the desktop app's window buttons begin: the frame
                        keeps their width clear. */}
                    <div className="flex shrink-0 items-center gap-0.5 tb-sm:gap-2">
                        {account}
                    </div>
                </header>
            </div>
            {/* Clear of a cutout at either side in landscape and of the home
                indicator below; the strips they leave are the page's own color.
                On a phone with a tab bar at the bottom - the shell's or a
                screen's own - the bar is what clears the home indicator, so the
                content stops at the bar instead of doubling the inset. */}
            <div className="flex min-h-0 flex-1 pb-[var(--safe-bottom)] pe-[var(--safe-end)] ps-[var(--safe-start)] max-sm:group-has-[[data-shell-tabs]]/shell:pb-0 print:block print:p-0">
                {sidebar ? (
                    // Scrolling on its own beside the content, so the rail stays
                    // reachable however far down the content the user is. An app
                    // with no sections renders nothing, and `empty:hidden` keeps
                    // that from leaving a bare column beside the content.
                    // `overscroll-contain` keeps a wheel the rail cannot use from
                    // being handed on to the page.
                    <aside
                        data-tour="shell.sidebar"
                        className="hidden w-56 shrink-0 overflow-y-auto overscroll-contain border-e border-border bg-surface p-2 empty:hidden md:block"
                    >
                        {sidebar}
                    </aside>
                ) : null}
                {/* `--page-inset` is main's own vertical padding, published so a
                    page that wants to fill the viewport can subtract it without
                    hard-coding numbers that live here. See PAGE_FILL.
                    `data-shell-scroll` names the box that scrolls, for the few
                    screens that measure against it (see shellScroller). The
                    scroll padding matches the padding, so the router bringing a
                    new screen into view lands on its top rather than 20px into
                    it. */}
                <ShellMain className="min-w-0 flex-1 scroll-pt-3 overflow-y-auto overscroll-contain print:overflow-visible p-3 [--page-inset:1.5rem] sm:scroll-pt-4 sm:p-4 sm:[--page-inset:2rem] md:scroll-pt-5 md:px-6 md:py-5 md:[--page-inset:2.5rem]">
                    {children}
                </ShellMain>
                {aside}
            </div>
            {bottomBar}
        </div>
    );
}

/**
 * For a header control the shell's phone tab bar also carries (the bell, your
 * own face): hidden on a phone while that bar is drawn, so the header is not
 * spending its little width twice on the same thing. Back the moment a screen
 * takes the bottom bar for its own tabs, since the control is then nowhere else.
 */
export const PHONE_TABS_HIDE = "max-sm:group-has-[[data-shell-tabs=global]]/shell:hidden";

/**
 * The box a screen inside the shell scrolls in, or null outside the shell.
 *
 * The window does not scroll under AppShell, so anything that measures or
 * listens to "the page" - a windowed list, a region sized to the bottom of the
 * screen - has to ask this element instead of `window`.
 */
export function shellScroller(element: Element): HTMLElement | null {
    return element.closest<HTMLElement>("[data-shell-scroll]");
}

/**
 * A screen that fills what is left of the window and scrolls inside itself.
 *
 * For the handful of screens that are a workspace rather than a document - a
 * conversation with its composer pinned at the bottom, a terminal, a file
 * browser with its own panes. Everything else scrolls with the content area,
 * which is right for a page.
 *
 * It clips: whatever does not fit is cut off, not scrolled to. So the screen
 * inside must give itself a bounded pane that scrolls (`min-h-0` with
 * `overflow-auto`); a page that just grows downwards - a list, a report, a long
 * table - must not be wrapped in this at all, or nothing below the fold is ever
 * reachable. `test/app-bundles/page-fill.test.ts` holds the apps to that.
 *
 * The height is the viewport less the header less main's own padding, and that
 * last term is why this lives here: a page that did the arithmetic itself would
 * be silently a few pixels too tall the day the shell's padding changed, and the
 * symptom - a composer just below the fold, a scrollbar on the content area as
 * well as on the list - reads as a layout bug in the page rather than as the coupling it
 * is.
 *
 * Height and clipping only. It deliberately does not say `flex` or a direction:
 * a caller that wanted rows would have to override a direction set here, and two
 * Tailwind classes for the same property do not resolve by the order they are
 * written in the attribute - they resolve by stylesheet order, so the override
 * silently loses and a two-column screen comes out stacked.
 */
export const PAGE_FILL =
    "h-[calc(100dvh-var(--header-height)-var(--notice-height)-var(--page-inset))] overflow-hidden";

/**
 * A screen that fills what is left of the window edge to edge, with no margin
 * around it at all.
 *
 * For the one shape of screen that is not a page: an application inside the
 * application, with its own rails, its own headers and its own panels, each of
 * which draws its own border. Chat is that - and inside a page's padding it read
 * as a picture of a chat client pasted onto a page, with a strip of unused
 * background above it, below it and down both sides while its own panels ran out
 * of room.
 *
 * The negative margins are exactly `main`'s padding, which is why they are
 * written here beside it rather than in the screen that uses them: two sets of
 * numbers in two files drift, and the symptom is a one-sided gap nobody can
 * account for. A screen using this must not also be `w-full` - a block box with
 * auto width absorbs the negative margins and grows into them, and a fixed width
 * would push the same distance off the right-hand edge instead.
 *
 * `page-bleed` is a marker, not a style: while one is on the page the content
 * area itself does not scroll (see tokens.css), because a screen like this owns every
 * scrollbar in it and a second one on the window moves all of its panes at once.
 */
export const PAGE_BLEED =
    "page-bleed -m-3 h-[calc(100dvh-var(--header-height)-var(--notice-height))] overflow-hidden sm:-m-4 md:-mx-6 md:-my-5";

/**
 * The strip above a page for the shell's own notices - a disk warning, a refused
 * link. It sits in main's top padding and gives that padding back below itself,
 * so a page under it starts where it would have and a PAGE_BLEED screen's
 * negative margin stops at the notices instead of sliding under them.
 *
 * Whoever renders it publishes its height as `--page-notice-height` on the
 * root, `--notice-height` adds the connection strip's to it, and PAGE_FILL and
 * PAGE_BLEED subtract that: a screen that fills the window is that
 * much shorter while a notice is up, rather than pushed off the bottom of a
 * content area that does not scroll. Empty, it is not drawn and takes no room.
 */
export const PAGE_NOTICES =
    "flex flex-col gap-2 empty:hidden -mx-3 -mt-3 mb-3 px-3 pb-2 pt-3 sm:-mx-4 sm:-mt-4 sm:mb-4 sm:px-4 md:-mx-6 md:-mt-5 md:mb-5 md:px-6";

/** The Polaris star alone. Drawn centered in its 24-unit box (y 4 to 20), so it
 *  sits on the middle of a row like any other icon instead of riding high. */
export function PolarisStar({ className }: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
            <path d="M12 4l1.9 6.6L20 12l-6.1 1.4L12 20l-1.9-6.6L4 12l6.1-1.4L12 4z" />
        </svg>
    );
}

/** The Polaris wordmark: the star glyph plus the name. `nameClassName` lets a
 *  cramped bar drop the name and keep the glyph.
 *
 *  The glyph is drawn in the accent color rather than set on a gradient tile:
 *  the star IS the mark, and a colored square behind every logo is the house
 *  style of no house in particular.
 *
 *  `className` styles the row, not the star. A size utility on it - `size-6`,
 *  `size-8` - sets the width and height of a box holding both the glyph and the
 *  word, which does not shrink the mark: it prints the name on top of the star.
 *  A caller that wants the glyph alone says `nameClassName="hidden"`. */
export function PolarisMark({
    className,
    nameClassName
}: {
    className?: string;
    nameClassName?: string;
}) {
    return (
        <span className={cn("flex items-center gap-2", className)}>
            <PolarisStar className="size-[18px] shrink-0 text-primary" />
            <span className={cn("text-[0.8125rem] font-semibold tracking-tight", nameClassName)}>
                Polaris
            </span>
        </span>
    );
}

/** A page heading block for content areas. The title is the largest thing on the
 *  screen and the only one at that size; everything under it is body text. */
export function PageHeader({
    title,
    description,
    actions
}: {
    title: string;
    description?: string;
    actions?: ReactNode;
}) {
    return (
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
                <h1 className="text-[1.0625rem] font-semibold leading-tight tracking-tight">
                    {title}
                </h1>
                {description ? (
                    <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted-foreground">
                        {description}
                    </p>
                ) : null}
            </div>
            {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </div>
    );
}
