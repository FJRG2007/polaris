"use client";

/**
 * The alert history. The top of the list is the shared live feed, so it stays
 * current while open and any change here is reflected in the bell at once;
 * anything older than the feed holds is paged in from the server on demand.
 *
 * A history is something people come to looking for one thing they half
 * remember, so it is searched rather than only scrolled: the search is fuzzy and
 * runs over what a row actually says - its title, its body and the name of its
 * event - which is what makes a mistyped word still find the row. It is narrowed
 * by what state a row is in, ordered either way round, and rows can be picked
 * off and dealt with together, because clearing thirty of one kind one X at a
 * time is not clearing them.
 *
 * Everything here happens against the rows already loaded. The event filter
 * travels with the "load older" request as well, so a narrowed list can still be
 * answered from the pages behind it.
 */

import { searchItems, type SearchField } from "@polaris/core/search-text";
import Link from "next/link";
import { RelativeTime } from "@/components/relative-time";
import { NotificationRepeats } from "@/components/notifications/notification-repeats";
import { eventLabel } from "./event-names";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { loadNotificationHistoryAction } from "./actions";
import type { NotificationView } from "@/lib/notification-service";
import { notificationEvents } from "@polaris/core";
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { NotificationFace } from "@/components/notifications/notification-face";
import { describeAudience } from "@/components/notifications/notification-visuals";
import { NotificationGroupMark } from "@/components/notification-group-mark";
import { useNotificationFeed } from "@/components/notifications/notifications-provider";
import {
    Badge,
    Button,
    Card,
    CardBody,
    Checkbox,
    Input,
    Select,
    cn,
    settingType
} from "@polaris/ui";
import { ArrowRight, Bell, Check, CheckCheck, ChevronDown, Copy, ExternalLink, Loader2, Search, Trash2, X } from "lucide-react";
import { copyText } from "@/lib/context-menu/editing";
import { StackLines } from "@/components/notifications/stack-lines";
import { stackHead, stackNotices } from "@/lib/notifications/stacks";
import { NoticeDetail, noticeText, useNoticeTarget } from "@/components/notifications/notice-detail";

/**
 * The unfiltered choice. Radix forbids an empty-string item value, and event ids
 * are dotted names, so this cannot collide with one.
 */
const ALL_EVENTS = "*";

/** What a row is, beyond which event it came from. */
const STATES = ["all", "unread", "read", "action"] as const;

type StateFilter = (typeof STATES)[number];

const ORDERS = ["newest", "oldest", "unread"] as const;

type Order = (typeof ORDERS)[number];

/** A row with the name of its event folded in, which is what the search reads
 *  and what the row prints. Worked out once: twice is how the two come to
 *  disagree. */
type SearchableRow = NotificationView & { eventLabel: string };

/**
 * What a search reads of a row: the title, which is what people remember and
 * the only place a typo is forgiven, then the body, where the detail is, then
 * the name of its event. Never the id.
 */
const NOTIFICATION_FIELDS: readonly SearchField<SearchableRow>[] = [
    { text: (row) => row.title, weight: 3 },
    { text: (row) => row.body, weight: 2 },
    { text: (row) => row.eventLabel, weight: 1 }
];

export function NotificationsView() {
    const { items, unread, markRead, markAllRead, remove, clearAll, markManyRead, removeMany } =
        useNotificationFeed();
    const t = useTranslations("accountNotifications");
    const words = useTranslations("components");
    const [older, setOlder] = useState<NotificationView[]>([]);
    const [ended, setEnded] = useState(false);
    const [loading, startLoading] = useTransition();
    const [event, setEvent] = useState(ALL_EVENTS);
    const [state, setState] = useState<StateFilter>("all");
    const [order, setOrder] = useState<Order>("newest");
    const [query, setQuery] = useState("");
    const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
    // The one notice opened in place. `?notice=<id>` opens it on arrival, so a
    // link to one notice (a desktop notice, a phone's bell) lands on it.
    const [openId, setOpenId] = useState<string | null>(null);
    const [linked, setLinked] = useState<string | null>(null);

    useEffect(() => {
        const wanted = new URLSearchParams(window.location.search).get("notice");
        if (wanted) {
            setLinked(wanted);
            setOpenId(wanted);
        }
    }, []);

    function toggleOpen(stack: readonly NotificationView[], open: boolean) {
        setOpenId(open ? null : (stack.at(-1)?.id ?? null));
        // Reading it is what marks it read.
        if (!open && stack.some((row) => !row.read)) read(stack.map((row) => row.id));
    }

    // The older pages are held here, not by the feed, so they change here too.
    function read(ids: readonly string[]) {
        setOlder((rows) => rows.map((row) => (ids.includes(row.id) ? { ...row, read: true } : row)));
        const only = ids.length === 1 ? items.find((row) => row.id === ids[0]) : undefined;
        if (only) markRead(only.id);
        else markManyRead(ids);
    }

    function drop(ids: readonly string[]) {
        setOlder((rows) => rows.filter((row) => !ids.includes(row.id)));
        const [first, ...rest] = ids;
        if (first !== undefined && rest.length === 0) remove(first);
        else removeMany(ids);
    }

    // The live feed owns the recent end of the list, so anything paged in that
    // it also holds is dropped rather than shown twice - and a row deleted from
    // the feed must not reappear from the older page.
    const merged = useMemo<SearchableRow[]>(() => {
        const live = new Set(items.map((row) => row.id));
        return [...items, ...older.filter((row) => !live.has(row.id))].map((row) => ({
            ...row,
            eventLabel: eventLabel(t, row.type) ?? ""
        }));
    }, [items, older, t]);

    const narrowed = useMemo(
        () =>
            merged.filter((row) => {
                if (event !== ALL_EVENTS && row.type !== event) return false;
                if (state === "unread" && row.read) return false;
                if (state === "read" && !row.read) return false;
                if (state === "action" && !row.actionRequired) return false;
                return true;
            }),
        [merged, event, state]
    );

    // A search has an order of its own - how well each row matched - so it is
    // ranked by that first, and the order picker decides between rows that
    // matched equally well.
    const needle = query.trim();
    const rows = useMemo(() => {
        const sorted = [...narrowed];
        if (order === "oldest") sorted.reverse();
        // Stable, so the unread keep the order they were already in rather than
        // being shuffled among themselves.
        if (order === "unread")
            sorted.sort((left, right) => Number(left.read) - Number(right.read));
        return needle ? searchItems(sorted, needle, NOTIFICATION_FIELDS) : sorted;
    }, [needle, narrowed, order]);

    // Looking for one thing lists them one by one; otherwise the ones that say the
    // same are one row.
    const stacks = useMemo(
        () => (needle || event !== ALL_EVENTS ? rows.map((row) => [row]) : stackNotices(rows)),
        [needle, event, rows]
    );

    // Only what is on screen: an id a filter has since hidden is not something a
    // bulk verb should quietly write to.
    const shown = useMemo(() => new Set(rows.map((row) => row.id)), [rows]);
    const selected = useMemo(() => [...picked].filter((id) => shown.has(id)), [picked, shown]);
    const allShownPicked = rows.length > 0 && selected.length === rows.length;
    const narrowing = event !== ALL_EVENTS || state !== "all" || needle !== "";

    function toggle(ids: readonly string[]) {
        setPicked((current) => {
            const next = new Set(current);
            const all = ids.every((id) => next.has(id));
            for (const id of ids) {
                if (all) next.delete(id);
                else next.add(id);
            }
            return next;
        });
    }

    function loadOlder() {
        const oldest = merged.at(-1)?.createdAt ?? null;
        startLoading(async () => {
            const page = await loadNotificationHistoryAction({
                before: oldest,
                event: event === ALL_EVENTS ? null : event
            });
            setOlder((current) => [...current, ...page.items]);
            if (!page.cursor) setEnded(true);
        });
    }

    const eventOptions = [
        { value: ALL_EVENTS, label: t("history.allEvents") },
        ...notificationEvents().map((entry) => ({
            value: entry.id,
            label: eventLabel(t, entry.id) ?? entry.label,
            icon: <NotificationGroupMark group={entry.group} />
        }))
    ];

    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                {/* A line of its own. Sharing one with the three filters and the
                    two buttons left it whatever they did not want - and they
                    want 36rem of fixed width on a page 48rem wide, so `flex-1`
                    resolved to a box a few characters across. The filters wrap
                    underneath, where they fit. */}
                <label className="relative w-full">
                    <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 shrink-0 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={query}
                        onChange={(changed) => setQuery(changed.target.value)}
                        placeholder={t("history.search")}
                        aria-label={t("history.search")}
                        className="ps-8"
                    />
                </label>
                {/* Event names run long ("Someone locked out of their account"),
                    so the filter gets the room to show one whole on a laptop and
                    the full width of a phone. */}
                <div className="w-full sm:w-64">
                    <Select
                        value={event}
                        onValueChange={(value) => {
                            setEvent(value);
                            setOlder([]);
                            setEnded(false);
                        }}
                        options={eventOptions}
                        aria-label={t("history.filterEvent")}
                    />
                </div>
                <div className="w-full sm:w-40">
                    <Select
                        value={state}
                        onValueChange={(value) => setState(value as StateFilter)}
                        options={STATES.map((value) => ({
                            value,
                            label: t(`history.states.${value}` as const)
                        }))}
                        aria-label={t("history.filterState")}
                    />
                </div>
                <div className="w-full sm:w-40">
                    <Select
                        value={order}
                        onValueChange={(value) => setOrder(value as Order)}
                        // A search ranks by how well each row matched, so a
                        // position among those rows is not one anybody chose.
                        disabled={needle !== ""}
                        options={ORDERS.map((value) => ({
                            value,
                            label: t(`history.orders.${value}` as const)
                        }))}
                        aria-label={t("history.order")}
                    />
                </div>
                <Button size="sm" variant="ghost" onClick={markAllRead} disabled={unread === 0}>
                    <CheckCheck className="size-4" />
                    <span className="hidden sm:inline">{t("history.markAllRead")}</span>
                </Button>
                <Button size="sm" variant="ghost" onClick={clearAll} disabled={items.length === 0}>
                    <Trash2 className="size-4" />
                    <span className="hidden sm:inline">{t("history.clearAll")}</span>
                </Button>
            </div>

            {/* The bar for what is picked. It replaces nothing and hides nothing:
                the two buttons above act on the whole feed and these on the
                selection, and a screen where "Clear all" and "Delete" traded
                places depending on what was ticked is a screen somebody deletes
                the wrong thing from. */}
            {selected.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface/40 px-3 py-2">
                    <span className={settingType.body}>
                        {t("history.selected", { count: selected.length })}
                    </span>
                    <span className="flex-1" />
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            read(selected);
                            setPicked(new Set());
                        }}
                    >
                        <Check className="size-4" />
                        {t("history.markRead")}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            drop(selected);
                            setPicked(new Set());
                        }}
                    >
                        <Trash2 className="size-4" />
                        {t("history.delete")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
                        <X className="size-4" />
                        {t("history.clearSelection")}
                    </Button>
                </div>
            ) : null}

            {linked && !merged.some((row) => row.id === linked) ? (
                <p role="status" className={cn(settingType.hint, "rounded-md border border-border px-3 py-2")}>
                    {words("notice.missing")}
                </p>
            ) : null}

            {rows.length === 0 ? (
                <Card>
                    <CardBody className={cn(settingType.body, "flex flex-col items-center gap-2 p-10 text-center text-muted-foreground")}>
                        <Bell className="size-6" />
                        {narrowing ? t("history.noMatch") : t("history.empty")}
                    </CardBody>
                </Card>
            ) : (
                <Card>
                    <div className="flex items-center gap-2.5 border-b border-border px-3 py-2">
                        <Checkbox
                            checked={allShownPicked}
                            indeterminate={selected.length > 0 && !allShownPicked}
                            onChange={() =>
                                setPicked(
                                    allShownPicked ? new Set() : new Set(rows.map((row) => row.id))
                                )
                            }
                            aria-label={
                                allShownPicked
                                    ? t("history.clearSelection")
                                    : t("history.selectAll")
                            }
                        />
                        <span className={settingType.hint}>
                            {t("history.count", { count: rows.length })}
                        </span>
                    </div>
                    <ul className="divide-y divide-border">
                        {stacks.map((stack) => {
                            const ids = stack.map((row) => row.id);
                            const open = openId !== null && ids.includes(openId);
                            return (
                                <NotificationRow
                                    key={ids.at(-1)}
                                    row={stackHead(stack)}
                                    stack={stack}
                                    picked={ids.every((id) => picked.has(id))}
                                    onPick={() => toggle(ids)}
                                    expanded={open}
                                    onToggle={() => toggleOpen(stack, open)}
                                    scrollTo={linked !== null && ids.includes(linked)}
                                    onRead={() => read(ids)}
                                    onRemove={() => drop(ids)}
                                />
                            );
                        })}
                    </ul>
                </Card>
            )}

            {/* Still offered when the filters matched nothing on screen: the
                older pages are exactly where their matches would be. */}
            {!ended && (rows.length > 0 || narrowing) ? (
                <div className="flex justify-center">
                    <Button size="sm" variant="ghost" onClick={loadOlder} disabled={loading}>
                        {loading ? (
                            <Loader2 className="size-4 animate-spin" />
                        ) : (
                            <ChevronDown className="size-4" />
                        )}
                        {t("history.loadOlder")}
                    </Button>
                </div>
            ) : null}
        </div>
    );
}

function NotificationRow({
    row,
    stack,
    picked,
    onPick,
    onRead,
    onRemove,
    expanded,
    onToggle,
    scrollTo
}: {
    row: NotificationView;
    /** Every alert drawn as this row, newest first; one, for an alert on its own. */
    stack: readonly NotificationView[];
    picked: boolean;
    onPick: () => void;
    onRead: () => void;
    onRemove: () => void;
    /** Opened in place: the whole message, its details and where it goes. */
    expanded: boolean;
    onToggle: () => void;
    /** Brought into view on arrival: the row a `?notice=` link named. */
    scrollTo: boolean;
}) {
    const t = useTranslations("accountNotifications");
    const words = useTranslations("components");
    const audience = describeAudience(row.audience, row.audienceLabel, words);
    const label = eventLabel(t, row.type);
    const target = useNoticeTarget(row);
    const [copied, setCopied] = useState<"done" | "failed" | null>(null);
    const element = useRef<HTMLLIElement>(null);
    const detailId = `notice-${row.id}`;

    useEffect(() => {
        if (scrollTo) element.current?.scrollIntoView?.({ block: "center" });
    }, [scrollTo]);

    return (
        <li
            ref={element}
            className={cn(
                "flex flex-wrap gap-y-2 items-start gap-x-2.5 px-3 py-2.5",
                !row.read && "bg-primary/5",
                picked && "bg-primary/10",
                expanded && "bg-muted/40"
            )}
        >
            <Checkbox
                checked={picked}
                onChange={onPick}
                className="mt-0.5"
                aria-label={t("history.selectRow", { title: row.title })}
            />
            <NotificationFace row={row} className="mt-0.5" />
            <div className="min-w-0 flex-[1_1_16rem]">
                {/* The title opens the notice here rather than leaving for its
                    page: what happened is read first, and "Open ..." below goes
                    to the record once that is what is wanted. */}
                <button
                    type="button"
                    onClick={onToggle}
                    aria-expanded={expanded}
                    aria-controls={expanded ? detailId : undefined}
                    title={expanded ? words("notice.hideDetails") : words("notice.showDetails")}
                    className={cn(
                        settingType.body,
                        "flex w-full min-w-0 items-center gap-1.5 rounded text-start font-medium leading-5 hover:underline"
                    )}
                >
                    {!row.read ? <span className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
                    <span className={cn("min-w-0", expanded ? "break-words [overflow-wrap:anywhere]" : "truncate")}>
                        {row.title}
                    </span>
                    <ChevronDown
                        aria-hidden="true"
                        className={cn(
                            "size-3.5 shrink-0 text-muted-foreground transition-transform",
                            expanded && "rotate-180"
                        )}
                    />
                </button>
                {!expanded && row.body ? (
                    <p className={cn(settingType.hint, "mt-0.5 line-clamp-2")}>{row.body}</p>
                ) : null}
                <p
                    className={cn(
                        settingType.small,
                        "mt-1 flex flex-wrap items-center gap-1.5 text-muted-foreground/70"
                    )}
                >
                    <RelativeTime iso={row.createdAt} />
                    <NotificationRepeats row={row} />
                    <span aria-hidden="true">-</span>
                    <span title={audience.hint}>{audience.text}</span>
                    {label ? (
                        <>
                            <span aria-hidden="true">-</span>
                            <span>{label}</span>
                        </>
                    ) : null}
                    {row.actionRequired ? (
                        <Badge variant="warning" className="px-1.5 py-0">
                            {t("history.states.action")}
                        </Badge>
                    ) : null}
                </p>
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
                {!row.read ? (
                    <RowAction label={t("history.markAsRead")} onClick={onRead} className="hover:text-success">
                        <Check className="size-3.5" />
                    </RowAction>
                ) : null}
                <RowAction
                    label={
                        stack.length > 1
                            ? words("bell.stackDelete", { count: stack.length })
                            : t("history.delete")
                    }
                    onClick={onRemove}
                    className="hover:text-danger"
                >
                    <X className="size-3.5" />
                </RowAction>
            </div>
            {/* Under the whole row rather than in the title's column, so on a
                phone the message gets the width of the screen. */}
            {expanded && stack.length > 1 ? (
                <div className="mt-2 min-w-0 basis-full sm:ps-[3.25rem]">
                    <StackLines rows={stack} id={detailId} />
                </div>
            ) : expanded ? (
                <div className="mt-2 flex basis-full flex-col gap-2 sm:ps-[3.25rem]">
                    <NoticeDetail row={row} id={detailId} />
                    <div className="flex flex-wrap items-center gap-1">
                        {target ? (
                            <Button size="sm" variant="secondary" asChild>
                                {target.external ? (
                                    <a href={target.href} target="_blank" rel="noreferrer noopener">
                                        <ExternalLink className="size-4 shrink-0" />
                                        {target.label}
                                    </a>
                                ) : (
                                    <Link href={target.href}>
                                        <ArrowRight className="size-4 shrink-0" />
                                        {target.label}
                                    </Link>
                                )}
                            </Button>
                        ) : null}
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                                void copyText(
                                    noticeText(row, (key) => words(`notice.fields.${key}` as const))
                                ).then((done) => setCopied(done ? "done" : "failed"))
                            }
                        >
                            <Copy className="size-4 shrink-0" />
                            <span aria-live="polite">
                                {copied === "done"
                                    ? words("notice.copied")
                                    : copied === "failed"
                                      ? words("notice.copyFailed")
                                      : words("notice.copy")}
                            </span>
                        </Button>
                    </div>
                </div>
            ) : null}
        </li>
    );
}

/** An icon-only row control. Repeated per row, so it carries no text label. */
function RowAction({
    label,
    onClick,
    className,
    children
}: {
    label: string;
    onClick: () => void;
    className?: string;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-label={label}
            title={label}
            className={cn("rounded p-1 text-muted-foreground transition-colors ", className)}
        >
            {children}
        </button>
    );
}
