"use client";

/** Every email that arrived for the applications of this server. */

import { useState } from "react";
import * as ui from "@polaris/ui";
import { formatBytes } from "@polaris/core";
import { Paperclip } from "lucide-react";
import { appReceivedAction } from "../actions";
import { useDisplayFormat } from "@/components/display-format";
import * as paged from "@/components/paged-list/paged-table";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ReceivedEmail } from "@/lib/mail-server/app-mail/records";

export function ReceivedLog({ serverId }: { serverId: string }) {
    const t = useTranslations("mailServer");
    const format = useDisplayFormat();
    const [open, setOpen] = useState<ReceivedEmail | null>(null);
    const state = paged.usePagedTable<ReceivedEmail, "all">({
        cacheKey: `app-mail-received:${serverId}`,
        filter: "all",
        load: (cursor, { query }, limit) =>
            appReceivedAction({ serverId, cursor, query, ...(limit ? { limit } : {}) })
    });
    const subjectOf = (email: ReceivedEmail) => email.subject || t("apps.noSubject");
    return (
        <>
            <paged.PagedTableToolbar
                query={state.query}
                setQuery={state.setQuery}
                searchLabel={t("apps.search")}
            />
            <paged.PagedTable
                state={state}
                columns={[
                    { label: t("apps.columns.email") },
                    { label: t("apps.columns.project"), className: "hidden sm:table-cell" },
                    { label: t("apps.columns.when") }
                ]}
                estimate={53}
                getKey={(email) => email.id}
                noMatch={t("apps.noMatch")}
                empty={
                    <p className="rounded-lg border border-border px-3 py-8 text-center text-[0.8125rem] text-muted-foreground">
                        {t("apps.nothingReceived")}
                    </p>
                }
                renderRow={(email, row) => {
                    const who = t("apps.fromTo", { from: email.from.address, to: email.address });
                    return (
                        <tr key={email.id} {...row} className="border-t border-border">
                            <td className="w-full max-w-0 px-3 py-2">
                                <button
                                    type="button"
                                    onClick={() => setOpen(email)}
                                    className="block w-full min-w-0 text-start"
                                >
                                    <span className="flex min-w-0 items-center gap-1.5">
                                        <span
                                            className="min-w-0 truncate text-foreground hover:underline"
                                            title={subjectOf(email)}
                                        >
                                            {subjectOf(email)}
                                        </span>
                                        {email.attachments ? (
                                            <Paperclip
                                                className="size-3.5 shrink-0 text-muted-foreground"
                                                aria-label={t("apps.hasAttachments")}
                                            />
                                        ) : null}
                                        {email.spam ? (
                                            <ui.Badge variant="warning" className="shrink-0">
                                                {t("apps.spam")}
                                            </ui.Badge>
                                        ) : null}
                                    </span>
                                    <span
                                        className="block truncate text-xs text-muted-foreground"
                                        title={who}
                                    >
                                        {who}
                                    </span>
                                </button>
                            </td>
                            <td className={ui.cn(paged.CELL, "hidden whitespace-nowrap text-xs sm:table-cell")}>
                                {email.project}
                            </td>
                            <td className={ui.cn(paged.CELL, "whitespace-nowrap text-xs text-muted-foreground")}>
                                {format.dateTime(email.receivedAt)}
                            </td>
                        </tr>
                    );
                }}
            />
            <ui.Dialog open={open !== null} onOpenChange={(next) => (next ? undefined : setOpen(null))}>
                <ui.DialogContent
                    className="w-[min(36rem,95vw)] max-w-[min(36rem,95vw)]"
                    aria-describedby={undefined}
                >
                    {open ? (
                        <>
                            <ui.DialogHeader>
                                <ui.DialogTitle className="break-words">{subjectOf(open)}</ui.DialogTitle>
                            </ui.DialogHeader>
                            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[0.8125rem]">
                                {(
                                    [
                                        [
                                            t("apps.columns.from"),
                                            [open.from.name, open.from.address].filter(Boolean).join(" \u00b7 ")
                                        ],
                                        [t("apps.columns.to"), open.address],
                                        [t("apps.columns.when"), format.dateTime(open.receivedAt)],
                                        [t("apps.columns.project"), open.project],
                                        [t("apps.columns.size"), formatBytes(open.size)],
                                        [t("apps.columns.id"), open.id]
                                    ] as const
                                ).map(([label, value]) => (
                                    <div key={label} className="contents">
                                        <dt className="text-muted-foreground">{label}</dt>
                                        <dd className="text-foreground [overflow-wrap:anywhere]">{value}</dd>
                                    </div>
                                ))}
                            </dl>
                        </>
                    ) : null}
                </ui.DialogContent>
            </ui.Dialog>
        </>
    );
}
