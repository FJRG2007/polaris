"use client";

/**
 * One chat or session in a phone's list. A swipe to the right marks it read or
 * unread; one to the left shows pin and archive; holding it, or its button,
 * opens everything else.
 */

import * as ui from "@polaris/ui";
import { AgentLogo } from "@/components/logos";
import type { FeedItem } from "@/lib/polar/phone/feed";
import { haptic } from "@/components/polar/phone/sheet";
import { useRef, useState, type ReactNode } from "react";
import { RelativeTime } from "@/components/relative-time";
import { useLongPress } from "@/app/(app)/chat/long-press";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { StateMark } from "@/components/polar/workbench/tab-state";
import { Archive, Ellipsis, Mail, MailOpen, MessageSquare, Pin, PinOff } from "lucide-react";

/** How far a finger goes before the row follows it rather than the list. */
const SLOP = 12;
/** The width of one button a swipe uncovers. */
const ACTION = 76;
/** A swipe to the right past this marks the row. */
const MARK_AT = 64;

export interface RowHandlers {
    readonly open: (item: FeedItem) => void;
    readonly more: (item: FeedItem) => void;
    readonly read: (item: FeedItem) => void;
    readonly pin: (item: FeedItem) => void;
    readonly archive: (item: FeedItem) => void;
}

export function PhoneRow({
    item,
    title,
    subtitle,
    handlers
}: {
    item: FeedItem;
    title: string;
    subtitle: ReactNode;
    handlers: RowHandlers;
}) {
    const t = useTranslations("polar");
    const [offset, setOffset] = useState(0);
    const [dragging, setDragging] = useState(false);
    const from = useRef<{ x: number; y: number; at: number } | null>(null);
    const moved = useRef(false);
    // A running session cannot be archived, so only pin is offered for it.
    const archivable = !(item.kind === "session" && item.live);
    const width = ACTION * (archivable ? 2 : 1);
    const unread = item.unread || item.woke;
    const hold = useLongPress(() => handlers.more(item));
    const end = () => {
        setDragging(false);
        if (!from.current) return;
        from.current = null;
        if (offset >= MARK_AT) {
            haptic();
            handlers.read(item);
            return setOffset(0);
        }
        setOffset(offset <= -width / 2 ? -width : 0);
    };
    const act = (run: (item: FeedItem) => void) => () => {
        setOffset(0);
        haptic();
        run(item);
    };
    return (
        <li className="relative overflow-hidden">
            {offset > 0 ? (
                <span
                    aria-hidden
                    className={ui.cn(
                        "absolute inset-y-0 start-0 flex items-center gap-2 ps-5 text-[0.8125rem] font-semibold",
                        offset >= MARK_AT ? "text-primary" : "text-muted-foreground"
                    )}
                >
                    {unread ? <MailOpen className="size-5" /> : <Mail className="size-5" />}
                </span>
            ) : null}
            {offset < 0 ? (
                <span className="absolute inset-y-0 end-0 flex" style={{ width }}>
                    <SwipeButton
                        label={t(item.pinned ? "history.unpin" : "history.pin")}
                        onClick={act(handlers.pin)}
                        className="bg-primary text-primary-foreground"
                    >
                        {item.pinned ? <PinOff /> : <Pin />}
                    </SwipeButton>
                    {archivable ? (
                        <SwipeButton
                            label={t("history.archive")}
                            onClick={act(handlers.archive)}
                            className="bg-muted text-foreground"
                        >
                            <Archive />
                        </SwipeButton>
                    ) : null}
                </span>
            ) : null}
            <div
                {...hold}
                onPointerDown={(event) => {
                    hold.onPointerDown(event);
                    moved.current = false;
                    if (event.pointerType === "mouse" || !event.isPrimary) return;
                    from.current = { x: event.clientX, y: event.clientY, at: offset };
                }}
                onPointerMove={(event) => {
                    hold.onPointerMove(event);
                    const start = from.current;
                    if (!start) return;
                    const x = event.clientX - start.x;
                    const y = event.clientY - start.y;
                    if (!dragging) {
                        if (Math.abs(y) > SLOP) from.current = null;
                        else if (Math.abs(x) > SLOP) {
                            moved.current = true;
                            setDragging(true);
                            event.currentTarget.setPointerCapture?.(event.pointerId);
                        }
                        return;
                    }
                    setOffset(Math.max(-width, Math.min(MARK_AT + 24, start.at + x)));
                }}
                onPointerUp={() => {
                    hold.onPointerUp();
                    end();
                }}
                onPointerCancel={() => {
                    hold.onPointerCancel();
                    end();
                }}
                style={{ transform: offset ? `translateX(${offset}px)` : undefined }}
                className={ui.cn(
                    "relative flex min-h-16 touch-pan-y select-none items-center bg-surface [-webkit-touch-callout:none]",
                    !dragging && "motion-safe:transition-transform motion-safe:duration-fast"
                )}
            >
                <button
                    type="button"
                    onClick={() => {
                        if (moved.current) return;
                        if (offset !== 0) return setOffset(0);
                        handlers.open(item);
                    }}
                    className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2 ps-4 text-start active:opacity-70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                    <span className="relative flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                        {item.cli ? (
                            <AgentLogo id={item.cli} label="" className="size-[18px]" />
                        ) : (
                            <MessageSquare className="size-[18px]" aria-hidden />
                        )}
                        {item.state === "off" ? null : (
                            <StateMark state={item.state} className="absolute -bottom-0.5 -end-0.5 rounded-full bg-surface" />
                        )}
                    </span>
                    <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-baseline gap-2">
                            <span
                                title={title}
                                className={ui.cn(
                                    "min-w-0 flex-1 truncate text-[1.0625rem] leading-[1.375rem]",
                                    unread && "font-semibold"
                                )}
                            >
                                {title}
                            </span>
                            {item.pinned ? <Pin aria-hidden className="size-3 shrink-0 self-center text-muted-foreground" /> : null}
                            <RelativeTime
                                iso={item.at}
                                micro
                                className="shrink-0 text-[0.8125rem] tabular-nums text-muted-foreground"
                            />
                        </span>
                        <span className="block truncate text-[0.9375rem] leading-5 text-muted-foreground">
                            {subtitle}
                        </span>
                    </span>
                </button>
                <button
                    type="button"
                    aria-label={t("phone.actionsFor", { title })}
                    onClick={() => handlers.more(item)}
                    className="flex size-11 shrink-0 items-center justify-center text-muted-foreground active:opacity-70 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
                >
                    <Ellipsis className="size-5" />
                </button>
            </div>
        </li>
    );
}

function SwipeButton({
    label,
    onClick,
    className,
    children
}: {
    label: string;
    onClick: () => void;
    className: string;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            style={{ width: ACTION }}
            className={ui.cn("flex flex-col items-center justify-center gap-1 px-1 text-[0.6875rem] font-semibold [&_svg]:size-5", className)}
        >
            {children}
            <span className="max-w-full truncate" title={label}>{label}</span>
        </button>
    );
}
