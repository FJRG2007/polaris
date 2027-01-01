"use client";

/** What frames the tabs: the rail of Polar's other pages, the back and forward
 *  buttons, and the bar along the bottom. */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { StatusPorts } from "./status-ports";
import { StatusResources, type LiveTask } from "./status-resources";
import { StatusConnections } from "./status-connections";
import { StatusCommands } from "./status-commands";
import { usePeek } from "@/lib/polar/workbench/ui-requests";
import { SIDE_ACTION } from "./side";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { readStored, writeStored } from "@/lib/polar/stored";
import * as status from "@/lib/polar/workbench/status-items";
import { PlanUsagePopover } from "@/components/polar/plan-usage/plan-usage-popover";
import {
    Activity,
    ArrowLeft,
    ArrowRight,
    CalendarClock,
    CircleDot,
    Check,
    FileBox,
    GitPullRequest,
    KanbanSquare,
    Layers,
    LoaderCircle,
    MessageCircleQuestion,
    Settings2,
    SquareTerminal,
    ListChecks
} from "lucide-react";

const LINKS = [
    { href: "/polar/live", icon: Activity, label: "live", code: true },
    { href: "/polar/board", icon: KanbanSquare, label: "board", code: true },
    { href: "/polar/scheduled", icon: CalendarClock, label: "scheduled", code: false },
    { href: "/polar/code-review", icon: GitPullRequest, label: "review", code: true },
    { href: "/polar/issues", icon: CircleDot, label: "issues", code: true },
    { href: "/polar/reviews", icon: ListChecks, label: "reviews", code: false },
    { href: "/polar/artifacts", icon: FileBox, label: "artifacts", code: false }
] as const;

const RAIL_HIDDEN_KEY = "polar-rail-hidden";
const RAIL_AWAY_KEY = "polar-rail-autohide";

const RAIL =
    "flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring aria-[current=page]:bg-foreground/10 aria-[current=page]:text-foreground [@media(pointer:coarse)]:size-11 [&_svg]:size-4";

export function WorkbenchRail({
    code,
    asking,
    onHome,
    here = null,
    hides = true
}: {
    /** Whether Code is open to them. */
    code: boolean;
    /** Sessions waiting for an answer. */
    asking: number;
    onHome: () => void;
    /** The page of the rail on screen, when it is not the workbench. */
    here?: string | null;
    /** Whether it may hide itself here: never inside a drawer. */
    hides?: boolean;
}) {
    const t = useTranslations("polar");
    // The destinations this person keeps off the rail, on this browser.
    const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
    // Out of the way until the edge is pointed at or tabbed to.
    const [away, setAway] = useState(false);
    useEffect(() => {
        setHidden(new Set((readStored(RAIL_HIDDEN_KEY) ?? "").split(",").filter(Boolean)));
        setAway(readStored(RAIL_AWAY_KEY) === "1");
    }, []);
    const toggle = (label: string) =>
        setHidden((now) => {
            const next = new Set(now);
            if (!next.delete(label)) next.add(label);
            writeStored(RAIL_HIDDEN_KEY, [...next].join(","));
            return next;
        });
    const links = LINKS.filter((link) => code || !link.code);
    const rail = (
        <nav
            aria-label={t("bench.rail.title")}
            className="flex w-10 shrink-0 flex-col items-center gap-1.5 border-e border-border py-1 [@media(pointer:coarse)]:w-14"
            onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                const items = [...event.currentTarget.querySelectorAll<HTMLElement>("a, button")];
                const at = items.indexOf(event.target as HTMLElement);
                if (at === -1) return;
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                items[(at + step + items.length) % items.length]?.focus();
            }}
        >
            <button
                type="button"
                aria-current={here === null ? "page" : undefined}
                aria-label={t("bench.rail.work")}
                title={t("bench.rail.work")}
                onClick={onHome}
                className={ui.cn(RAIL, "relative")}
            >
                <Layers />
                {asking > 0 ? (
                    <span className="absolute -end-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-warning px-0.5 text-[0.5625rem] font-semibold leading-none text-background">
                        {asking > 9 ? "9+" : asking}
                    </span>
                ) : null}
            </button>
            {links
                // The page on screen keeps its mark even when it is kept off.
                .filter((link) => !hidden.has(link.label) || link.href === here)
                .map(({ href, icon: Icon, label }) => (
                <Link
                    key={href}
                    href={href}
                    prefetch={false}
                    aria-current={href === here ? "page" : undefined}
                    aria-label={t(`bench.rail.${label}`)}
                    title={t(`bench.rail.${label}`)}
                    className={RAIL}
                >
                    <Icon />
                </Link>
            ))}
            <span className="flex-1" />
            <Link
                href="/polar/settings/providers"
                prefetch={false}
                aria-label={t("settings.open")}
                title={t("settings.open")}
                className={RAIL}
            >
                <Settings2 />
            </Link>
        </nav>
    );
    const framed =
        away && hides ? (
            <div className="group/rail relative w-2 shrink-0 border-e border-border [@media(pointer:coarse)]:w-6">
                <button
                    type="button"
                    aria-label={t("bench.rail.reveal")}
                    title={t("bench.rail.reveal")}
                    className="flex h-full w-full items-center justify-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                    <span aria-hidden className="h-10 w-1 rounded-full bg-muted-foreground/40" />
                    {asking > 0 ? (
                        <span aria-hidden className="absolute top-2 size-2 rounded-full bg-warning" />
                    ) : null}
                </button>
                <div className="absolute inset-y-0 start-0 z-40 hidden bg-muted shadow-lg group-focus-within/rail:flex group-hover/rail:flex">
                    {rail}
                </div>
            </div>
        ) : (
            rail
        );
    return (
        <ui.ContextMenu>
            <ui.ContextMenuTrigger asChild>{framed}</ui.ContextMenuTrigger>
            <ui.ContextMenuContent>
                <ui.ContextMenuLabel>{t("bench.rail.show")}</ui.ContextMenuLabel>
                {links.map(({ label }) => (
                    <ui.ContextMenuItem
                        key={label}
                        role="menuitemcheckbox"
                        aria-checked={!hidden.has(label)}
                        onSelect={() => toggle(label)}
                    >
                        <Check
                            className={ui.cn("size-4", hidden.has(label) && "invisible")}
                            aria-hidden
                        />
                        <span className="flex-1">{t(`bench.rail.${label}`)}</span>
                    </ui.ContextMenuItem>
                ))}
                <ui.ContextMenuItem
                    role="menuitemcheckbox"
                    aria-checked={away}
                    onSelect={() => {
                        writeStored(RAIL_AWAY_KEY, away ? "" : "1");
                        setAway(!away);
                    }}
                >
                    <Check className={ui.cn("size-4", !away && "invisible")} aria-hidden />
                    <span className="flex-1">{t("bench.rail.autoHide")}</span>
                </ui.ContextMenuItem>
            </ui.ContextMenuContent>
        </ui.ContextMenu>
    );
}

/** Back and forward through the tabs looked at, as a browser goes through pages. */
export function useSteps(
    current: string | null,
    exists: (tab: string) => boolean,
    go: (tab: string) => void
): { back: (() => void) | null; forward: (() => void) | null } {
    const [trail, setTrail] = useState<{ list: readonly string[]; at: number }>({
        list: [],
        at: -1
    });
    const going = useRef<string | null>(null);
    useEffect(() => {
        if (!current) return;
        if (going.current === current) {
            going.current = null;
            return;
        }
        setTrail((now) => {
            if (now.list[now.at] === current) return now;
            const list = [...now.list.slice(0, now.at + 1), current].slice(-50);
            return { list, at: list.length - 1 };
        });
    }, [current]);
    const step = (by: 1 | -1) => {
        let at = trail.at + by;
        // Closed since, or where it already is.
        while (trail.list[at] && (!exists(trail.list[at]!) || trail.list[at] === current)) at += by;
        const tab = trail.list[at];
        if (!tab) return null;
        return () => {
            going.current = tab;
            setTrail({ ...trail, at });
            go(tab);
        };
    };
    return { back: step(-1), forward: step(1) };
}

export function StepButtons({ back, forward }: ReturnType<typeof useSteps>) {
    const t = useTranslations("polar");
    return (
        <>
            <button
                type="button"
                className={ui.cn(SIDE_ACTION, "disabled:pointer-events-none disabled:opacity-40")}
                disabled={!back}
                aria-label={t("bench.back")}
                title={t("bench.back")}
                onClick={back ?? undefined}
            >
                <ArrowLeft className="rtl:rotate-180" />
            </button>
            <button
                type="button"
                className={ui.cn(SIDE_ACTION, "disabled:pointer-events-none disabled:opacity-40")}
                disabled={!forward}
                aria-label={t("bench.forward")}
                title={t("bench.forward")}
                onClick={forward ?? undefined}
            >
                <ArrowRight className="rtl:rotate-180" />
            </button>
        </>
    );
}

const HIDDEN_KEY = "polar-status-hidden";

/** The bar along the bottom: what is left of each plan, the ports of the task
 *  on screen, and what the agents are doing. Its menu chooses which of those
 *  it shows. */
export function StatusBar({
    sessionId,
    working,
    asking,
    onAsking,
    onPreview,
    onTerminal,
    repo,
    onRun,
    commands,
    onCommands,
    live,
    onOpenTask
}: {
    sessionId: string | null;
    working: number;
    asking: number;
    /** Goes to the session that has waited longest. */
    onAsking: () => void;
    /** Opens the preview of the session on screen; absent when Code is not theirs. */
    onPreview: (() => void) | null;
    /** Shows or hides the floating terminal; absent where there is none. */
    onTerminal: (() => void) | null;
    /** The repository of the session on screen. */
    repo: string | null;
    /** Types a command into its floating terminal; absent where there is none. */
    onRun: ((command: string) => void) | null;
    /** The saved commands, and how they are changed. */
    commands: ComponentProps<typeof StatusCommands>["list"];
    onCommands: ComponentProps<typeof StatusCommands>["onChange"];
    /** The tasks still running, and what opens one. */
    live: readonly LiveTask[];
    onOpenTask: (sessionId: string) => void;
}) {
    const t = useTranslations("polar");
    const [hidden, setHidden] = useState<readonly status.StatusItem[]>([]);
    useEffect(() => setHidden(status.parseHidden(readStored(HIDDEN_KEY))), []);
    const shown = (item: status.StatusItem) => !hidden.includes(item);
    const toggle = (item: status.StatusItem) => {
        const next = status.toggleHidden(hidden, item);
        setHidden(next);
        writeStored(HIDDEN_KEY, next.join(","));
    };
    // Asked for from the palette while hidden: it is shown again, and opens.
    const [revealed, setRevealed] = useState(false);
    useEffect(() => {
        if (revealed && hidden.includes("commands")) toggle("commands");
        setRevealed(false);
    }, [revealed, hidden]);
    usePeek("saved-command", () => setRevealed(true));
    return (
        <ui.ContextMenu>
            <ui.ContextMenuTrigger asChild>
                <footer className="flex h-6 shrink-0 items-center gap-3 overflow-x-auto overscroll-contain bg-muted px-2 text-[0.6875rem] text-muted-foreground">
                    {shown("usage") ? <PlanUsagePopover sessionId={sessionId} bar /> : null}
                    {shown("ports") && sessionId && onPreview ? (
                        <StatusPorts key={sessionId} sessionId={sessionId} onPreview={onPreview} />
                    ) : null}
                    {shown("resources") && sessionId && onPreview ? (
                        <StatusResources
                            key={`resources-${sessionId}`}
                            sessionId={sessionId}
                            live={live}
                            onOpen={onOpenTask}
                        />
                    ) : null}
                    {shown("connections") && onPreview ? <StatusConnections /> : null}
                    {shown("terminal") && onTerminal ? (
                        <button
                            type="button"
                            onClick={onTerminal}
                            className="flex h-6 shrink-0 items-center gap-1 rounded px-1 hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        >
                            <SquareTerminal className="size-3" aria-hidden />
                            {t("bench.float.title")}
                        </button>
                    ) : null}
                    {shown("commands") && sessionId && onRun ? (
                        <StatusCommands
                            key={sessionId}
                            sessionId={sessionId}
                            repo={repo}
                            onRun={onRun}
                            list={commands}
                            onChange={onCommands}
                        />
                    ) : null}
                    <span className="flex-1" />
                    {shown("asking") && asking > 0 ? (
                        <button
                            type="button"
                            onClick={onAsking}
                            className="flex h-6 shrink-0 items-center gap-1 rounded px-1 text-warning hover:bg-foreground/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        >
                            <MessageCircleQuestion className="size-3" aria-hidden />
                            {t("bench.asking", { count: asking })}
                        </button>
                    ) : null}
                    {shown("working") && working > 0 ? (
                        <span className="flex shrink-0 items-center gap-1">
                            <LoaderCircle
                                className="size-3 motion-safe:animate-spin"
                                aria-hidden
                            />
                            {t("bench.working", { count: working })}
                        </span>
                    ) : null}
                </footer>
            </ui.ContextMenuTrigger>
            <ui.ContextMenuContent>
                <ui.ContextMenuLabel>{t("bench.statusBar.show")}</ui.ContextMenuLabel>
                {status.STATUS_ITEMS.map((item) => (
                    <ui.ContextMenuItem key={item} onSelect={() => toggle(item)}>
                        <Check
                            className={ui.cn("size-4", !shown(item) && "invisible")}
                            aria-hidden
                        />
                        <span className="flex-1">{t(`bench.statusBar.item.${item}`)}</span>
                        <span className="sr-only">
                            {t(shown(item) ? "bench.statusBar.on" : "bench.statusBar.off")}
                        </span>
                    </ui.ContextMenuItem>
                ))}
            </ui.ContextMenuContent>
        </ui.ContextMenu>
    );
}
