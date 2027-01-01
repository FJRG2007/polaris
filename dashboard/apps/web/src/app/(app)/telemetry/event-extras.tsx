"use client";

/** What came with an event: what somebody wrote about it, and the files the
 *  program attached. Draws nothing when there is neither. */

import * as actions from "./actions";
import { Paperclip } from "lucide-react";
import { useEffect, useState } from "react";
import { runAction } from "@/lib/run-action";
import { RelativeTime } from "@/components/relative-time";
import type { EventExtras as Extras } from "@/lib/telemetry/attachments";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";

export function EventExtras({
    projectId,
    eventId,
    issueId
}: {
    projectId: string;
    eventId: string | null;
    issueId?: string;
}) {
    const t = useTranslations("telemetry");
    const locale = useLocale();
    const [extras, setExtras] = useState<Extras | null>(null);
    const [error, setError] = useState("");

    useEffect(() => {
        let live = true;
        setExtras(null);
        setError("");
        void runAction(() => actions.eventExtrasAction({ projectId, eventId, issueId }), setError).then((result) => {
            if (!live || !result) return;
            if (result.error) setError(result.error);
            setExtras(result.extras ?? null);
        });
        return () => {
            live = false;
        };
    }, [projectId, eventId, issueId]);

    if (error) {
        return (
            <p role="alert" className="text-xs text-danger">
                {error}
            </p>
        );
    }
    if (!extras || (extras.attachments.length === 0 && extras.feedback.length === 0)) return null;
    const size = new Intl.NumberFormat(locale, { style: "unit", unit: "kilobyte", maximumFractionDigits: 0 });
    return (
        <>
            {extras.feedback.length > 0 && (
                <section className="overflow-hidden rounded-lg border border-border">
                    <h3 className="border-b border-border bg-surface px-3 py-1.5 text-xs font-medium">
                        {t("extras.feedback")}
                    </h3>
                    <ul className="divide-y divide-border">
                        {extras.feedback.map((one) => (
                            <li key={one.id} className="flex flex-col gap-1 px-3 py-2 text-xs">
                                <p className="whitespace-pre-wrap break-words text-sm">{one.message}</p>
                                <p className="flex flex-wrap gap-x-2 text-muted-foreground">
                                    <span className="break-all">
                                        {[one.name, one.email].filter(Boolean).join(" - ") || t("extras.anonymous")}
                                    </span>
                                    <RelativeTime iso={one.at} />
                                </p>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
            {extras.attachments.length > 0 && (
                <section className="overflow-hidden rounded-lg border border-border">
                    <h3 className="border-b border-border bg-surface px-3 py-1.5 text-xs font-medium">
                        {t("extras.attachments")}
                    </h3>
                    <ul className="divide-y divide-border">
                        {extras.attachments.map((file) => (
                            <li key={file.id}>
                                <a
                                    href={`/api/telemetry/attachment?projectId=${projectId}&id=${file.id}`}
                                    download={file.name}
                                    title={t("extras.download", { name: file.name })}
                                    className="flex min-w-0 items-center gap-2 px-3 py-1.5 text-xs transition-colors hover:bg-muted"
                                >
                                    <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                                    <span className="min-w-0 flex-1 truncate font-mono">{file.name}</span>
                                    <span className="tabular-nums text-muted-foreground">
                                        {size.format(Math.max(1, file.size / 1000))}
                                    </span>
                                </a>
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </>
    );
}
