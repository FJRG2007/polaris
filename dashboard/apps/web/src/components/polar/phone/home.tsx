"use client";

/**
 * Polar's landing on a phone: what needs the person first, then what is
 * running and what finished, with a floating bar to the chats, the sessions,
 * the agents and the rest. It draws the workbench's own lists.
 */

import Link from "next/link";
import * as ui from "@polaris/ui";
import { usePhoneActions } from "./actions";
import { useEffect, useState, type ReactNode } from "react";
import type { FeedItem, Feed } from "@/lib/polar/phone/feed";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PhoneRow, type RowHandlers } from "@/components/polar/phone/row";
import { PhoneSheet, SheetItem, haptic } from "@/components/polar/phone/sheet";
import {
    Activity,
    Bot,
    CalendarClock,
    ChevronDown,
    Code2,
    Ellipsis,
    FileBox,
    House,
    KanbanSquare,
    ListChecks,
    MessageSquare,
    Plus,
    Rss,
    Search,
    Settings,
    SquareTerminal
} from "lucide-react";

export type PhoneList = "feed" | "chats" | "code" | "agents";

/** Rows of a section drawn before "Show more". */
const PAGE = 20;

export function PhoneHome({
    list,
    onList,
    feed,
    items,
    loading,
    codeShown,
    codeOpen,
    agents,
    moreSessions,
    moreChats,
    onMoreSessions,
    onMoreChats,
    onSearch,
    onNew,
    actions
}: {
    list: PhoneList;
    onList: (list: PhoneList) => void;
    feed: Feed;
    items: readonly FeedItem[];
    /** The lists have not answered yet and nothing is cached. */
    loading: boolean;
    /** Code sessions exist for this account. */
    codeShown: boolean;
    /** And it may start one. */
    codeOpen: boolean;
    agents: ReactNode;
    moreSessions: boolean;
    moreChats: boolean;
    onMoreSessions: () => void;
    onMoreChats: () => void;
    onSearch: () => void;
    onNew: (mode: "chat" | "code") => void;
    actions: ReturnType<typeof usePhoneActions>;
}) {
    const t = useTranslations("polar");
    const [more, setMore] = useState(false);
    const [starting, setStarting] = useState(false);
    const title = t(`phone.tabs.${list}`);
    const chats = items.filter((item) => item.kind === "chat").sort(pinnedFirst);
    const sessions = items.filter((item) => item.kind === "session").sort(pinnedFirst);
    const badge = (kind: FeedItem["kind"]) =>
        items.filter(
            (item) =>
                item.kind === kind &&
                !item.aside &&
                item.snoozedUntil === null &&
                (item.unread || item.state === "asking")
        ).length;
    const quiet =
        feed.needs.length + feed.failed.length + feed.working.length + feed.done.length === 0;

    return (
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
            <header className="flex h-[54px] shrink-0 items-center gap-2 ps-4 pe-2">
                <h1 className="min-w-0 flex-1 truncate text-[1.75rem] font-bold leading-[2.125rem]" title={title}>
                    {title}
                </h1>
                <button type="button" className={ROUND} aria-label={t("history.search")} title={t("history.search")} onClick={onSearch}>
                    <Search className="size-[22px]" />
                </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(9rem+var(--safe-bottom,0px))]">
                {loading && items.length === 0 ? (
                    <div className="space-y-3 p-4" aria-busy>
                        {[0, 1, 2, 3, 4].map((row) => (
                            <div key={row} className="flex items-center gap-3">
                                <ui.Skeleton className="size-8 rounded-lg" />
                                <div className="flex-1 space-y-1.5">
                                    <ui.Skeleton className="h-4 w-2/3" />
                                    <ui.Skeleton className="h-3 w-1/3" />
                                </div>
                            </div>
                        ))}
                    </div>
                ) : list === "feed" ? (
                    <>
                        {quiet ? <Empty text={t("phone.quiet")} /> : null}
                        <Section name={t("phone.needsYou")} items={feed.needs} actions={actions} />
                        <Section name={t("phone.failed")} items={feed.failed} actions={actions} />
                        <Section name={t("phone.working")} items={feed.working} actions={actions} />
                        <Section name={t("phone.done")} items={feed.done} actions={actions} paged />
                        <Section name={t("phone.away")} items={feed.away} actions={actions} folded />
                    </>
                ) : list === "agents" ? (
                    <div className="px-2">{agents}</div>
                ) : (
                    <>
                        <Rows items={list === "chats" ? chats : sessions} actions={actions} />
                        {(list === "chats" ? chats : sessions).length === 0 ? (
                            <Empty text={t(list === "chats" ? "history.empty" : "code.empty")} />
                        ) : null}
                        {(list === "chats" ? moreChats : moreSessions) ? (
                            <ui.Button
                                variant="ghost"
                                className="min-h-11 w-full"
                                onClick={list === "chats" ? onMoreChats : onMoreSessions}
                            >
                                {t("history.more")}
                            </ui.Button>
                        ) : null}
                    </>
                )}
            </div>

            <button
                type="button"
                aria-label={t("phone.start")}
                title={t("phone.start")}
                onClick={() => {
                    haptic(5);
                    if (codeOpen) setStarting(true);
                    else onNew("chat");
                }}
                className="absolute bottom-[calc(max(var(--safe-bottom,0px)+0.25rem,1rem)+74px)] end-5 flex size-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg active:opacity-70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
                <Plus className="size-6" />
            </button>
            <nav
                aria-label={t("phone.bar")}
                className="absolute inset-x-5 bottom-[max(var(--safe-bottom,0px)+0.25rem,1rem)] flex h-[62px] rounded-full border border-border bg-elevated p-1 shadow-lg"
            >
                <BarTab icon={<Rss />} label={t("phone.tabs.feed")} badge={feed.needs.length} on={list === "feed"} onClick={() => onList("feed")} />
                <BarTab icon={<MessageSquare />} label={t("phone.tabs.chats")} badge={badge("chat")} on={list === "chats"} onClick={() => onList("chats")} />
                {codeShown ? (
                    <>
                        <BarTab icon={<Code2 />} label={t("phone.tabs.code")} badge={badge("session")} on={list === "code"} onClick={() => onList("code")} />
                        <BarTab icon={<Bot />} label={t("phone.tabs.agents")} on={list === "agents"} onClick={() => onList("agents")} />
                    </>
                ) : null}
                <BarTab icon={<Ellipsis />} label={t("phone.tabs.more")} on={more} onClick={() => setMore(true)} />
            </nav>

            <PhoneSheet open={starting} onClose={() => setStarting(false)} title={t("phone.start")}>
                <SheetItem icon={<SquareTerminal />} label={t("bench.newTask")} onClick={() => (setStarting(false), onNew("code"))} />
                <SheetItem icon={<MessageSquare />} label={t("bench.newChat")} onClick={() => (setStarting(false), onNew("chat"))} />
            </PhoneSheet>
            <PhoneSheet open={more} onClose={() => setMore(false)} title={t("phone.tabs.more")}>
                <MoreLink href="/polar/sessions" icon={<ListChecks />} label={t("phone.more.sessions")} shown={codeShown} />
                <MoreLink href="/polar/live" icon={<Activity />} label={t("live.title")} shown={codeShown} />
                <MoreLink href="/polar/board" icon={<KanbanSquare />} label={t("phone.more.board")} shown={codeShown} />
                <MoreLink href="/polar/scheduled" icon={<CalendarClock />} label={t("phone.more.scheduled")} shown={codeShown} />
                <MoreLink href="/polar/reviews" icon={<ListChecks />} label={t("phone.more.reviews")} shown />
                <MoreLink href="/polar/artifacts" icon={<FileBox />} label={t("phone.more.artifacts")} shown />
                <MoreLink href="/polar/settings/display" icon={<Settings />} label={t("phone.more.settings")} shown />
                <MoreLink href="/" icon={<House />} label={t("phone.more.home")} shown />
            </PhoneSheet>
        </div>
    );
}

const ROUND =
    "flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground active:opacity-70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const pinnedFirst = (a: FeedItem, b: FeedItem) =>
    Number(b.pinned) - Number(a.pinned) || (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);

function Empty({ text }: { text: string }) {
    return <p className="px-6 py-10 text-center text-[0.9375rem] text-muted-foreground">{text}</p>;
}

function MoreLink({ href, icon, label, shown }: { href: string; icon: ReactNode; label: string; shown: boolean }) {
    if (!shown) return null;
    return (
        <Link
            href={href}
            prefetch={false}
            className="flex min-h-[52px] w-full items-center gap-3 rounded-xl px-3 text-[0.9375rem] active:bg-foreground/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
        >
            {icon}
            <span className="min-w-0 truncate" title={label}>{label}</span>
        </Link>
    );
}

function BarTab({
    icon,
    label,
    badge = 0,
    on,
    onClick
}: {
    icon: ReactNode;
    label: string;
    badge?: number;
    on: boolean;
    onClick: () => void;
}) {
    return (
        <button
            type="button"
            aria-current={on ? "page" : undefined}
            onClick={() => {
                haptic(5);
                onClick();
            }}
            className={ui.cn(
                "relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-0.5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-[22px]",
                on ? "bg-foreground/10 text-foreground" : "text-muted-foreground"
            )}
        >
            {icon}
            <span className="max-w-full truncate text-[0.625rem] font-semibold leading-3" title={label}>{label}</span>
            {badge > 0 ? (
                <span className="absolute start-1/2 top-1 ms-1.5 min-w-4 rounded-full bg-danger px-1 text-center text-[0.6875rem] font-semibold leading-4 tabular-nums text-danger-foreground">
                    {badge > 99 ? "99+" : badge}
                </span>
            ) : null}
        </button>
    );
}

function Rows({ items, actions }: { items: readonly FeedItem[]; actions: ReturnType<typeof usePhoneActions> }) {
    const t = useTranslations("polar");
    const handlers: RowHandlers = actions.handlers;
    return (
        <ul>
            {items.map((item) => {
                const status = item.woke
                    ? t("phone.woke")
                    : item.snoozedUntil
                      ? t("phone.snooze.done")
                      : item.aside
                        ? t("phone.setAsideDone")
                        : item.state === "off"
                          ? ""
                          : t(`bench.state.${item.state}`);
                return (
                    <PhoneRow
                        key={`${item.kind}:${item.id}`}
                        item={item}
                        title={actions.titleOf(item)}
                        subtitle={[status, item.note].filter(Boolean).join(" · ") || t("bench.chat")}
                        handlers={handlers}
                    />
                );
            })}
        </ul>
    );
}

function Section({
    name,
    items,
    actions,
    paged,
    folded
}: {
    name: string;
    items: readonly FeedItem[];
    actions: ReturnType<typeof usePhoneActions>;
    paged?: boolean;
    folded?: boolean;
}) {
    const t = useTranslations("polar");
    const [shown, setShown] = useState(PAGE);
    const [open, setOpen] = useState(!folded);
    useEffect(() => {
        if (items.length === 0) setShown(PAGE);
    }, [items.length]);
    if (items.length === 0) return null;
    return (
        <section aria-label={name}>
            <h2>
                <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => setOpen(!open)}
                    className="flex min-h-11 w-full items-center gap-2 px-4 text-start text-sm font-medium leading-[1.1875rem] text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                    <span className="min-w-0 truncate" title={name}>{name}</span>
                    <span className="tabular-nums">{items.length}</span>
                    <ChevronDown aria-hidden className={ui.cn("size-4 transition-transform", !open && "-rotate-90")} />
                </button>
            </h2>
            {open ? <Rows items={paged ? items.slice(0, shown) : items} actions={actions} /> : null}
            {open && paged && items.length > shown ? (
                <ui.Button variant="ghost" className="min-h-11 w-full" onClick={() => setShown(shown + PAGE)}>
                    {t("history.more")}
                </ui.Button>
            ) : null}
        </section>
    );
}
