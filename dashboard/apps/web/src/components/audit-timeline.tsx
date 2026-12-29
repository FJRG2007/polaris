"use client";

/**
 * An account's history as a timeline: grouped by day, and inside a day by the
 * session that did it, each entry with an icon for its kind and a color when it
 * is about who can get into the account.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { cn, Skeleton } from "@polaris/ui";
import type { AuditEntry } from "@/lib/audit-query";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { auditLook, type AuditKind, type AuditTone } from "@/lib/audit-look";
import {
    Activity,
    FileText,
    KeyRound,
    LogIn,
    LogOut,
    MonitorSmartphone,
    ShieldAlert,
    ShieldX,
    Smartphone,
    UserRound,
    type LucideIcon
} from "lucide-react";

const ICONS: Readonly<Record<AuditKind, LucideIcon>> = {
    signIn: LogIn,
    signOut: LogOut,
    newDevice: Smartphone,
    risk: ShieldAlert,
    refused: ShieldX,
    key: KeyRound,
    session: MonitorSmartphone,
    account: UserRound,
    files: FileText,
    other: Activity
};

const TONES: Readonly<Record<AuditTone, string>> = {
    danger: "border-danger-edge text-danger",
    warning: "border-warning-edge text-warning",
    info: "border-primary/50 text-primary",
    neutral: "border-border text-muted-foreground"
};

interface Block {
    readonly sessionId: string | null;
    readonly entries: AuditEntry[];
}

interface Day {
    readonly day: string;
    readonly blocks: Block[];
}

/** Newest first, as they arrive: a day, then each unbroken run of one session. */
export function timelineDays(
    entries: readonly AuditEntry[],
    dayOf: (iso: string) => string
): Day[] {
    const days: Day[] = [];
    for (const entry of entries) {
        const day = dayOf(entry.at);
        let current = days.at(-1);
        if (current?.day !== day) days.push((current = { day, blocks: [] }));
        const block = current.blocks.at(-1);
        if (block && block.sessionId === entry.sessionId) block.entries.push(entry);
        else current.blocks.push({ sessionId: entry.sessionId, entries: [entry] });
    }
    return days;
}

export function AuditTimeline({
    entries,
    loading,
    error,
    emptyLabel,
    sessionTitle,
    sessionHref,
    detail
}: {
    entries: readonly AuditEntry[];
    loading: boolean;
    error: string | null;
    emptyLabel: string;
    /** Heads each run of one session. Left out where there is only one. */
    sessionTitle?: (sessionId: string | null) => ReactNode;
    sessionHref?: (sessionId: string | null) => string;
    detail?: (entry: AuditEntry) => string;
}) {
    const format = useDisplayFormat();

    if (loading) {
        return (
            <div className="flex flex-col gap-3 rounded-lg border border-border p-3" aria-busy="true">
                {Array.from({ length: 6 }).map((_, index) => (
                    <div key={index} className="flex items-center gap-3">
                        <Skeleton className="size-7 shrink-0 rounded-full" />
                        <Skeleton className="h-4 w-full max-w-md" />
                    </div>
                ))}
            </div>
        );
    }
    if (error || entries.length === 0) {
        return (
            <p
                className={cn(
                    "rounded-lg border border-border px-3 py-8 text-center text-sm",
                    error ? "text-danger" : "text-muted-foreground"
                )}
            >
                {error ?? emptyLabel}
            </p>
        );
    }

    return (
        <div className="flex flex-col gap-4">
            {timelineDays(entries, (iso) => format.date(iso)).map((day) => (
                <section key={`${day.day}-${day.blocks[0]!.entries[0]!.id}`} className="min-w-0">
                    <h2 className="mb-1.5 text-xs font-semibold text-muted-foreground">{day.day}</h2>
                    <div className="flex flex-col gap-2">
                        {day.blocks.map((block) => (
                            <div
                                key={block.entries[0]!.id}
                                className="min-w-0 rounded-lg border border-border"
                            >
                                {sessionTitle ? (
                                    <p className="truncate border-b border-border px-3 py-1.5 text-xs font-medium">
                                        {sessionHref ? (
                                            <Link
                                                href={sessionHref(block.sessionId)}
                                                className="underline-offset-2 hover:underline"
                                            >
                                                {sessionTitle(block.sessionId)}
                                            </Link>
                                        ) : (
                                            sessionTitle(block.sessionId)
                                        )}
                                    </p>
                                ) : null}
                                <ol className="flex flex-col py-1">
                                    {block.entries.map((entry) => (
                                        <TimelineEntry
                                            key={entry.id}
                                            entry={entry}
                                            line={detail?.(entry)}
                                        />
                                    ))}
                                </ol>
                            </div>
                        ))}
                    </div>
                </section>
            ))}
        </div>
    );
}

function TimelineEntry({ entry, line }: { entry: AuditEntry; line?: string }) {
    const t = useTranslations("components");
    const format = useDisplayFormat();
    const look = auditLook(entry.action, entry.metadata);
    const Icon = ICONS[look.kind];

    return (
        <li className="flex items-start gap-3 px-3 py-1.5">
            <span
                className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full border",
                    TONES[look.tone]
                )}
            >
                <Icon className="size-3.5 shrink-0" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
                <p className="break-words text-sm" title={entry.action}>
                    {entry.summary}
                </p>
                {line ? (
                    <p className="truncate text-xs text-muted-foreground" title={line}>
                        {line}
                    </p>
                ) : null}
                {entry.count > 1 ? (
                    <p className="text-xs text-muted-foreground">
                        {t("activityTable.run", {
                            count: format.number(entry.count),
                            from: format.time(entry.firstAt),
                            to: format.time(entry.at)
                        })}
                    </p>
                ) : null}
            </div>
            <time
                dateTime={entry.at}
                className="shrink-0 whitespace-nowrap pt-1 text-xs text-muted-foreground"
            >
                {format.time(entry.at)}
            </time>
        </li>
    );
}
