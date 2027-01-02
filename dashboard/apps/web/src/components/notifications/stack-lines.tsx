"use client";

/**
 * A stack of alerts, opened: one line for each, its message and when, leading
 * where that one leads. The bell wraps each line in a menu item so the arrow
 * keys reach it; the history draws them as they are.
 */

import Link from "next/link";
import { useState, type ReactElement, type ReactNode } from "react";
import { useNoticeTarget } from "./notice-detail";
import { RelativeTime } from "@/components/relative-time";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NotificationView } from "@/lib/notification-service";

/** How many lines are shown before asking for the rest. */
const SHOWN = 8;

/** `stays` is true for a control over the list itself, which leaves nowhere. */
type Wrap = (control: ReactElement, stays: boolean) => ReactNode;

const LINE = "flex w-full min-w-0 items-center gap-2 rounded px-2 py-1 text-start text-xs hover:bg-muted";

export function StackLines({
    rows,
    id,
    wrap = (control) => control
}: {
    rows: readonly NotificationView[];
    /** For the control that opened it to point `aria-controls` at. */
    id: string;
    wrap?: Wrap;
}) {
    const t = useTranslations("components");
    const [all, setAll] = useState(false);
    const shown = all ? rows : rows.slice(0, SHOWN);
    return (
        <ul id={id} aria-label={rows[0]?.title} className="flex min-w-0 flex-col">
            {shown.map((row) => (
                <li key={row.id}>
                    <Line row={row} wrap={wrap} />
                </li>
            ))}
            {rows.length > shown.length ? (
                <li>
                    {wrap(
                        <button type="button" className={`${LINE} text-muted-foreground`} onClick={() => setAll(true)}>
                            {t("bell.stackMore", { count: rows.length - shown.length })}
                        </button>,
                        true
                    )}
                </li>
            ) : null}
        </ul>
    );
}

function Line({ row, wrap }: { row: NotificationView; wrap: Wrap }) {
    const target = useNoticeTarget(row);
    const text = row.body || row.details?.[0]?.value || row.title;
    const inside = (
        <>
            <span className="min-w-0 flex-1 truncate" title={text}>
                {text}
            </span>
            <span className="shrink-0 text-muted-foreground">
                <RelativeTime iso={row.createdAt} />
            </span>
        </>
    );
    if (!target) return <span className={LINE}>{inside}</span>;
    return wrap(
        target.external ? (
            <a href={target.href} target="_blank" rel="noreferrer noopener" className={LINE}>
                {inside}
            </a>
        ) : (
            <Link href={target.href} className={LINE}>
                {inside}
            </Link>
        ),
        false
    );
}
