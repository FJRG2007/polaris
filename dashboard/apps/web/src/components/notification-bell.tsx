"use client";

/**
 * Top-bar notification bell. Reads the shared live feed, so the badge follows
 * every change immediately - including one made on the notifications page - and
 * new alerts appear without a reload. The dropdown lists the most recent few and
 * links to the full history.
 *
 * Each unread alert can be cleared on its own here, not only all of them at once.
 * Opening one already marks it read, so without this the only way to put down an
 * alert you have read the whole of in the badge - most of them are one line - was
 * to follow it somewhere you did not want to go, or to clear the ones you had not
 * read with it.
 *
 * On a phone the bell opens the notification center itself: the full page,
 * with rows a finger can hit.
 */

import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { ArrowRight, Bell, Check, ChevronDown, Copy, ExternalLink, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { badgeLabel } from "@/lib/notification-badge";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { RelativeTime } from "@/components/relative-time";
import { NotificationRepeats } from "@/components/notifications/notification-repeats";
import { useNotificationFeed } from "@/components/notifications/notifications-provider";
import { NotificationFace } from "@/components/notifications/notification-face";
import { describeAudience } from "@/components/notifications/notification-visuals";
import { usePhone } from "@/components/use-phone";
import { copyText } from "@/lib/context-menu/editing";
import { NoticeDetail, noticeText, useNoticeTarget } from "@/components/notifications/notice-detail";
import type { NotificationView } from "@/lib/notification-service";
import { StackLines } from "@/components/notifications/stack-lines";
import { stackHead, stackNotices } from "@/lib/notifications/stacks";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    cn
} from "@polaris/ui";

/** How many alerts the dropdown previews before sending the user to the page. */
const PREVIEW_COUNT = 8;

/** A notice's face, title and the line under it, as the menu lists it. */
function NoticeSummary({ item }: { item: NotificationView }) {
    const t = useTranslations("components");
    const audience = describeAudience(item.audience, item.audienceLabel, t);
    return (
        <>
            <NotificationFace row={item} className="mt-0.5" />
            <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                    {!item.read ? <span className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
                    <span className="truncate text-[0.8125rem]" title={item.title}>
                        {item.title}
                    </span>
                </span>
                <span className="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
                    <RelativeTime iso={item.createdAt} />
                    <NotificationRepeats row={item} />
                    <span aria-hidden="true">-</span>
                    <span className="truncate" title={audience.text}>
                        {audience.text}
                    </span>
                    {item.actionRequired ? (
                        <span className="min-w-0 max-w-full shrink-0 truncate text-warning" title={t("bell.actionNeeded")}>
                            {t("bell.actionNeeded")}
                        </span>
                    ) : null}
                </span>
            </span>
        </>
    );
}

/**
 * One notice in the menu. Pressing it opens it in place - the whole message,
 * its details and an "Open ..." that names where it goes - instead of leaving
 * for a page that may not say why it was raised. Every control is a menu item,
 * so the arrow keys reach them the way they reach the rows.
 */
function NoticeRow({
    item,
    stack,
    expanded,
    onToggle,
    onRead,
    onRemove,
    onLeave
}: {
    item: NotificationView;
    /** Every alert drawn as this row, newest first; one, for an alert on its own. */
    stack: readonly NotificationView[];
    expanded: boolean;
    onToggle: () => void;
    onRead: () => void;
    onRemove: () => void;
    /** Closes the menu once a link has been followed. */
    onLeave: () => void;
}) {
    const t = useTranslations("components");
    const target = useNoticeTarget(item);
    const [copied, setCopied] = useState<"done" | "failed" | null>(null);
    const detailId = `notice-${item.id}`;
    const actionClass = "gap-1.5 text-xs";
    const many = stack.length > 1;

    return (
        <div className={cn(expanded && "rounded-md bg-muted/40")}>
            <div className="flex items-start">
                <DropdownMenuItem
                    aria-expanded={expanded}
                    aria-controls={expanded ? detailId : undefined}
                    // Which notice the row is, while it is folded: rows that share a
                    // title (every sign-in) are told apart without opening them.
                    data-notice-id={item.id}
                    title={expanded ? t("notice.hideDetails") : t("notice.showDetails")}
                    // Stays open: this unfolds the row, it does not leave.
                    onSelect={(event) => {
                        event.preventDefault();
                        onToggle();
                    }}
                    className="min-w-0 flex-1 items-start gap-2"
                >
                    <NoticeSummary item={item} />
                    <ChevronDown
                        aria-hidden="true"
                        className={cn(
                            "mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform",
                            expanded && "rotate-180"
                        )}
                    />
                </DropdownMenuItem>
                {!item.read ? (
                    <DropdownMenuItem
                        aria-label={t("bell.markReadNamed", {
                            title: item.title
                        })}
                        title={t("bell.markRead")}
                        // The menu stays open: this is a control over the list
                        // itself, and closing after each one would make
                        // clearing three alerts three trips.
                        onSelect={(event) => {
                            event.preventDefault();
                            onRead();
                        }}
                        // Drawn on every unread row rather than revealed on
                        // hover: a phone has no hover, and this is the same
                        // control the notifications page keeps visible.
                        className="mt-1 shrink-0 px-1.5 text-muted-foreground/70 hover:text-success"
                    >
                        <Check className="size-3.5" />
                    </DropdownMenuItem>
                ) : null}
            </div>
            {expanded ? (
                <div className="flex flex-col gap-2 px-2 pb-2 ps-7">
                    {many ? (
                        <StackLines
                            rows={stack}
                            id={detailId}
                            wrap={(control, stays) => (
                                <DropdownMenuItem
                                    asChild
                                    className="text-xs"
                                    onSelect={(event) => (stays ? event.preventDefault() : onLeave())}
                                >
                                    {control}
                                </DropdownMenuItem>
                            )}
                        />
                    ) : (
                        <NoticeDetail row={item} id={detailId} />
                    )}
                    <div className="flex flex-wrap items-center gap-1">
                        {target && !many ? (
                            <DropdownMenuItem asChild onSelect={onLeave} className={cn(actionClass, "font-medium text-primary")}>
                                {target.external ? (
                                    <a href={target.href} target="_blank" rel="noreferrer noopener">
                                        <ExternalLink className="size-3.5 shrink-0" />
                                        {target.label}
                                    </a>
                                ) : (
                                    <Link href={target.href}>
                                        <ArrowRight className="size-3.5 shrink-0" />
                                        {target.label}
                                    </Link>
                                )}
                            </DropdownMenuItem>
                        ) : null}
                        {many ? null : (
                            <DropdownMenuItem
                                className={actionClass}
                                onSelect={(event) => {
                                    event.preventDefault();
                                    void copyText(noticeText(item, (key) => t(`notice.fields.${key}` as const))).then(
                                        (done) => setCopied(done ? "done" : "failed")
                                    );
                                }}
                            >
                                <Copy className="size-3.5 shrink-0" />
                                <span aria-live="polite">
                                    {copied === "done"
                                        ? t("notice.copied")
                                        : copied === "failed"
                                          ? t("notice.copyFailed")
                                          : t("notice.copy")}
                                </span>
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                            className={cn(actionClass, "text-muted-foreground hover:text-danger")}
                            onSelect={(event) => {
                                event.preventDefault();
                                onRemove();
                            }}
                        >
                            <Trash2 className="size-3.5 shrink-0" />
                            {many ? t("bell.stackDelete", { count: stack.length }) : t("notice.delete")}
                        </DropdownMenuItem>
                    </div>
                </div>
            ) : null}
        </div>
    );
}

export function NotificationBell() {
    const { items, unread, markAllRead, markRead, markManyRead, remove, removeMany } = useNotificationFeed();
    const stacks = useMemo(() => stackNotices(items), [items]);
    const t = useTranslations("components");
    const badge = badgeLabel(unread);
    const [open, setOpen] = useState(false);
    // The one notice opened in place; closing the menu folds it back.
    const [openId, setOpenId] = useState<string | null>(null);
    const router = useRouter();
    const phone = usePhone();
    // The menu is named by its own heading, both drawn in the same client
    // render. Radix names it by the trigger's id instead, and the trigger keeps
    // the id the server rendered, which a page can hydrate under a different
    // one: the menu then pointed at an element that does not exist and had no
    // name at all for a screen reader (BUG-0329).
    const headingId = useId();

    // On a phone the bell IS the way into the notification center, as it is in
    // WhatsApp or Discord: one tap opens the page. A preview sheet over the
    // screen asked for a second tap that a phone has no gesture for - a double
    // tap on a modal lands on its overlay, so it never reached the bell.
    if (phone)
        return (
            <Link
                href="/account/notifications"
                data-tour="shell.notifications"
                className="relative grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground before:absolute before:-inset-1.5 before:content-['']"
                aria-label={t("bell.label", { unread })}
            >
                <Bell className="size-4" />
                {badge ? (
                    <span className="absolute -end-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[0.625rem] font-medium leading-4 text-white">
                        {badge}
                    </span>
                ) : null}
            </Link>
        );

    return (
        // Controlled and non-modal for the double press below, the same way the
        // account menu is: a modal menu takes the pointer away from everything
        // behind it, its own trigger included, so the second press of a double
        // never reaches the bell it was aimed at.
        <DropdownMenu
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) setOpenId(null);
            }}
            modal={false}
        >
            <DropdownMenuTrigger
                data-tour="shell.notifications"
                className="relative grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground "
                aria-label={t("bell.label", { unread })}
                title={t("bell.title", { unread })}
                // Straight to the full list, as your own face goes straight to
                // your own account. The dropdown previews eight; anybody pressing
                // twice wants the page, and going through a menu to press the
                // link named after the thing just pressed is a step for nothing.
                onDoubleClick={() => {
                    setOpen(false);
                    router.push("/account/notifications");
                }}
            >
                <Bell className="size-4" />
                {badge ? (
                    <span className="absolute -end-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[0.625rem] font-medium leading-4 text-white">
                        {badge}
                    </span>
                ) : null}
            </DropdownMenuTrigger>
            {/* A column, so on a short screen it is the list that gives up height
                and scrolls, while the heading and "View all" stay on screen. */}
            <DropdownMenuContent
                align="end"
                aria-labelledby={headingId}
                className="flex w-96 max-w-[calc(100vw-2rem)] flex-col"
            >
                <div className="flex items-center justify-between px-2 py-1.5">
                    <DropdownMenuLabel id={headingId} className="p-0">
                        {t("bell.heading")}
                    </DropdownMenuLabel>
                    {unread > 0 ? (
                        <button
                            type="button"
                            onClick={(event) => {
                                event.preventDefault();
                                markAllRead();
                            }}
                            className="text-xs text-primary hover:underline"
                        >
                            {t("bell.markAllRead")}
                        </button>
                    ) : null}
                </div>
                <DropdownMenuSeparator />
                {items.length === 0 ? (
                    <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                        {t("bell.empty")}
                    </p>
                ) : (
                    <div className="max-h-[min(32rem,70vh)] min-h-0 overflow-auto overscroll-contain">
                        {stacks.slice(0, PREVIEW_COUNT).map((stack) => {
                            const item = stackHead(stack);
                            // Its oldest: a new one arriving on top leaves it open.
                            const id = stack.at(-1)?.id ?? item.id;
                            const ids = stack.map((row) => row.id);
                            const one = stack.length === 1;
                            const read = () => (one ? markRead(item.id) : markManyRead(ids));
                            return (
                                <NoticeRow
                                    key={id}
                                    item={item}
                                    stack={stack}
                                    expanded={openId === id}
                                    onToggle={() => {
                                        const opening = openId !== id;
                                        setOpenId(opening ? id : null);
                                        // Reading it is what marks it read, as
                                        // opening a thread does in GitHub's inbox.
                                        if (opening && !item.read) read();
                                    }}
                                    onRead={read}
                                    onRemove={() => {
                                        setOpenId(null);
                                        if (one) remove(item.id);
                                        else removeMany(ids);
                                    }}
                                    onLeave={() => setOpen(false)}
                                />
                            );
                        })}
                    </div>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem asChild>
                    <Link
                        href="/account/notifications"
                        className="justify-center text-sm text-muted-foreground"
                    >
                        {t("bell.viewAll")}
                    </Link>
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
