"use client";

/**
 * An alert, opened: everything it says, in place.
 *
 * Pressing a notice used to follow its link, so the only words anybody saw were
 * the title - and the page it landed on often did not say why it was raised.
 * Like GitHub's inbox, Linear's and Slack's activity panes, the press now opens
 * the notice where it is: the whole message, the facts its producer recorded
 * (player, address, reason) and exactly when it arrived, with an
 * explicit "Open ..." that names the record it goes to.
 *
 * The bell and the history draw it alike; each wraps the actions in its own
 * controls (menu items in the bell, buttons on the page) because a menu only
 * moves focus between its own items.
 */

import { cn } from "@polaris/ui";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NotificationView } from "@/lib/notification-service";
import type { NoticeDetailKey } from "@/lib/notifications/notice-details";
import { noticeTargetKind, safeNoticeHref } from "@/lib/notifications/notice-target";

/** Where the notice's "Open ..." goes, and what it is called; null with no usable link. */
export function useNoticeTarget(row: Pick<NotificationView, "href">): {
    href: string;
    external: boolean;
    label: string;
} | null {
    const t = useTranslations("components");
    const safe = safeNoticeHref(row.href);
    if (!safe) return null;
    return { ...safe, label: t(`notice.open.${noticeTargetKind(safe.href)}` as const) };
}

/** The text a "Copy" puts on the clipboard: title, message and details. */
export function noticeText(
    row: Pick<NotificationView, "title" | "body" | "details">,
    label: (key: NoticeDetailKey) => string
): string {
    const lines = [row.title];
    if (row.body) lines.push("", row.body);
    const details = row.details ?? [];
    if (details.length > 0) lines.push("", ...details.map((one) => `${label(one.key)}: ${one.value}`));
    return lines.join("\n");
}

/** The opened notice's content: message, recorded facts, and when it arrived. */
export function NoticeDetail({
    row,
    id,
    className
}: {
    row: NotificationView;
    /** For the control that opened it to point `aria-controls` at. */
    id?: string;
    className?: string;
}) {
    const t = useTranslations("components");
    const format = useDisplayFormat();
    const details = row.details ?? [];

    return (
        <div
            id={id}
            role="region"
            aria-label={t("notice.region", { title: row.title })}
            className={cn("flex min-w-0 flex-col gap-2 text-[0.8125rem]", className)}
        >
            {/* The whole of it, as written: line breaks kept, long tokens (an
                address, a path) wrapped instead of pushing the panel wide. */}
            {row.body ? (
                <p className="whitespace-pre-wrap break-words text-foreground [overflow-wrap:anywhere]">
                    {row.body}
                </p>
            ) : details.length === 0 ? (
                <p className="text-muted-foreground">{t("notice.noMessage")}</p>
            ) : null}
            {details.length > 0 ? (
                <dl
                    aria-label={t("notice.details")}
                    className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border border-border px-2.5 py-2 text-xs"
                >
                    {details.map((detail) => (
                        <div key={detail.key} className="contents">
                            <dt className="text-muted-foreground">{t(`notice.fields.${detail.key}` as const)}</dt>
                            <dd className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                                {detail.value}
                            </dd>
                        </div>
                    ))}
                </dl>
            ) : null}
            {/* The exact moment: the list beside it already says how long ago. */}
            <p className="text-[0.6875rem] text-muted-foreground">
                {t("notice.received")} <time dateTime={row.createdAt}>{format.dateTime(row.createdAt)}</time>
            </p>
        </div>
    );
}
