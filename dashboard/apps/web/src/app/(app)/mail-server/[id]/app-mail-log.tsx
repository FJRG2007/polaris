"use client";

/** Every email applications sent, searched and narrowed on the server, and one opened. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { appMessagesAction } from "../actions";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as paged from "@/components/paged-list/paged-table";
import type { MessageStatus, RecipientStatus, SentMessage } from "@/lib/mail-server/app-mail/records";

const FILTERS = ["all", "delivered", "sent", "waiting", "delayed", "bounced", "complained", "failed"] as const;
type Filter = (typeof FILTERS)[number];

const TONES: Readonly<Record<MessageStatus | RecipientStatus, "success" | "warning" | "danger" | "neutral">> = {
    sending: "neutral",
    sent: "neutral",
    skipped: "neutral",
    waiting: "warning",
    delayed: "warning",
    delivered: "success",
    bounced: "danger",
    complained: "danger",
    failed: "danger"
};

function StatusOf({ status }: { status: MessageStatus | RecipientStatus }) {
    const t = useTranslations("mailServer");
    return (
        <ui.Badge variant={TONES[status]} className="shrink-0 whitespace-nowrap">
            {t(`apps.statuses.${status}`)}
        </ui.Badge>
    );
}

export function AppMailLog({ serverId }: { serverId: string }) {
    const t = useTranslations("mailServer");
    const format = useDisplayFormat();
    const [open, setOpen] = useState<SentMessage | null>(null);
    const state = paged.usePagedTable<SentMessage, Filter>({
        cacheKey: `app-mail:${serverId}`,
        filter: "all",
        load: (cursor, { query, filter }, limit) =>
            appMessagesAction({
                serverId,
                cursor,
                query,
                status: filter === "all" ? null : filter,
                ...(limit ? { limit } : {})
            })
    });
    return (
        <>
            <paged.PagedTableToolbar
                query={state.query}
                setQuery={state.setQuery}
                searchLabel={t("apps.search")}
            >
                <paged.PagedTableFilter
                    label={t("apps.status")}
                    value={state.filter}
                    onChange={state.setFilter}
                    options={FILTERS.map((value) => ({
                        value,
                        label: value === "all" ? t("apps.anyStatus") : t(`apps.statuses.${value}`)
                    }))}
                />
            </paged.PagedTableToolbar>
            <paged.PagedTable
                state={state}
                columns={[
                    { label: t("apps.columns.email") },
                    { label: t("apps.status") },
                    { label: t("apps.columns.when"), className: "hidden sm:table-cell" }
                ]}
                estimate={53}
                getKey={(message) => message.id}
                noMatch={t("apps.noMatch")}
                empty={
                    <p className="rounded-lg border border-border px-3 py-8 text-center text-[0.8125rem] text-muted-foreground">
                        {t("apps.nothingSent")}
                    </p>
                }
                renderRow={(message, row) => {
                    const people = message.recipients.map((one) => one.address).join(", ");
                    return (
                        <tr key={message.id} {...row} className="border-t border-border">
                            <td className="w-full max-w-0 px-3 py-2">
                                <button
                                    type="button"
                                    onClick={() => setOpen(message)}
                                    className="block w-full min-w-0 text-start"
                                >
                                    <span
                                        className="block truncate text-foreground hover:underline"
                                        title={message.subject}
                                    >
                                        {message.subject}
                                    </span>
                                    <span
                                        className="block truncate text-xs text-muted-foreground"
                                        title={people}
                                    >
                                        {t("forwards.to", { recipients: people })}
                                    </span>
                                </button>
                            </td>
                            <td className={paged.CELL}>
                                <StatusOf status={message.status} />
                            </td>
                            <td
                                className={ui.cn(
                                    paged.CELL,
                                    "hidden whitespace-nowrap text-xs text-muted-foreground sm:table-cell"
                                )}
                            >
                                {format.dateTime(message.createdAt)}
                            </td>
                        </tr>
                    );
                }}
            />
            <ui.Dialog open={open !== null} onOpenChange={(next) => (next ? undefined : setOpen(null))}>
                <ui.DialogContent className="w-[min(36rem,95vw)] max-w-[min(36rem,95vw)]">
                    {open ? <Detail message={open} /> : null}
                </ui.DialogContent>
            </ui.Dialog>
        </>
    );
}

function Detail({ message }: { message: SentMessage }) {
    const t = useTranslations("mailServer");
    const format = useDisplayFormat();
    const facts: [string, string][] = [
        [t("apps.columns.from"), message.from],
        [t("apps.columns.when"), format.dateTime(message.createdAt)],
        [t("apps.columns.project"), message.project ?? t("apps.withKey")],
        ...(message.openedAt
            ? ([[t("apps.opened"), t("apps.times", { count: message.opens, when: format.dateTime(message.openedAt) })]] as [string, string][])
            : []),
        ...(message.clickedAt
            ? ([[t("apps.clicked"), t("apps.times", { count: message.clicks, when: format.dateTime(message.clickedAt) })]] as [string, string][])
            : []),
        [t("apps.columns.id"), message.id]
    ];
    return (
        <>
            <ui.DialogHeader>
                <ui.DialogTitle className="break-words">{message.subject}</ui.DialogTitle>
                <ui.DialogDescription className="sr-only">{t("apps.detail")}</ui.DialogDescription>
            </ui.DialogHeader>
            <div className="flex min-w-0 flex-col gap-4">
                {message.error ? (
                    <p className="rounded-md border border-danger-edge bg-danger-soft px-3 py-2 text-[0.8125rem] text-danger-ink [overflow-wrap:anywhere]">
                        {message.error}
                    </p>
                ) : null}
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[0.8125rem]">
                    {facts.map(([label, value]) => (
                        <div key={label} className="contents">
                            <dt className="text-muted-foreground">{label}</dt>
                            <dd className="text-foreground [overflow-wrap:anywhere]">{value}</dd>
                        </div>
                    ))}
                </dl>
                <ul className="flex max-h-72 flex-col divide-y divide-border overflow-y-auto overscroll-contain rounded-lg border border-border">
                    {message.recipients.map((one) => (
                        <li key={one.address} className="flex items-start gap-3 px-3 py-2">
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <span className="text-[0.8125rem] text-foreground [overflow-wrap:anywhere]">
                                    {one.address}
                                </span>
                                {one.detail ? (
                                    <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                                        {one.detail}
                                    </span>
                                ) : null}
                            </div>
                            <StatusOf status={one.status} />
                        </li>
                    ))}
                </ul>
            </div>
        </>
    );
}
