"use client";

/** The router's recent log, newest first, filtered by topic and searched, a page at a time. */

import * as ui from "@polaris/ui";
import { RefreshCw } from "lucide-react";
import * as actions from "./system-actions";
import { ReadFailure } from "../read-failure";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { LOG_PAGE_DEFAULT, LOG_PAGE_MAX, type LogPage } from "@/lib/router/equipment/system";

const ALL = "all";

export function SystemLog({ routerId }: { routerId: string }) {
    const t = useTranslations("router");
    const [topic, setTopic] = useState(ALL);
    const [search, setSearch] = useState("");
    const [typed, setTyped] = useState("");
    const [limit, setLimit] = useState(LOG_PAGE_DEFAULT);
    const [page, setPage] = useState<LogPage | null>(null);
    const [topics, setTopics] = useState<readonly string[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [round, setRound] = useState(0);
    const latest = useRef(0);

    useEffect(() => {
        const timer = setTimeout(() => setSearch(typed.trim()), 300);
        return () => clearTimeout(timer);
    }, [typed]);

    useEffect(() => {
        const mine = ++latest.current;
        setLoading(true);
        actions
            .readLogAction({ routerId, topic: topic === ALL ? null : topic, search, limit })
            .then((answer) => {
                if (mine !== latest.current) return;
                if (answer.error !== undefined) return setError(answer.error);
                setError(null);
                setPage(answer.page);
                // Every topic seen in the unfiltered log stays pickable once filtered.
                if (topic === ALL && !search) setTopics(answer.page.topics);
            })
            .catch(() => mine === latest.current && setError(t("errors.generic")))
            .finally(() => mine === latest.current && setLoading(false));
    }, [routerId, topic, search, limit, round, t]);

    return (
        <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ui.Select
                    className="w-44 max-w-full"
                    aria-label={t("equipment.system.topic")}
                    value={topic}
                    onValueChange={(value) => {
                        setTopic(value);
                        setLimit(LOG_PAGE_DEFAULT);
                    }}
                    options={[
                        { value: ALL, label: t("equipment.system.allTopics") },
                        ...topics.map((one) => ({ value: one, label: one }))
                    ]}
                />
                <ui.Input
                    className="min-w-40 flex-1"
                    aria-label={t("equipment.system.searchLog")}
                    placeholder={t("equipment.system.searchLog")}
                    maxLength={100}
                    value={typed}
                    onChange={(event) => {
                        setTyped(event.target.value);
                        setLimit(LOG_PAGE_DEFAULT);
                    }}
                />
                <ui.Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("refresh")}
                    title={t("refresh")}
                    aria-disabled={loading}
                    onClick={() => !loading && setRound((one) => one + 1)}
                >
                    <RefreshCw className={ui.cn("size-4", loading && "animate-spin")} aria-hidden />
                </ui.Button>
            </div>
            <ReadFailure error={error} onRetry={() => setRound((one) => one + 1)} />
            {page === null ? (
                error ? null : (
                    <ui.Skeleton className="h-24 w-full" />
                )
            ) : page.entries.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("equipment.system.noLog")}</p>
            ) : (
                <ul className="flex max-h-96 min-w-0 flex-col overflow-y-auto overscroll-contain rounded-md border border-border">
                    {page.entries.map((entry) => (
                        <li
                            key={entry.id}
                            className="flex min-w-0 flex-col gap-0.5 border-b border-border px-2 py-1.5 last:border-b-0 sm:flex-row sm:gap-3"
                        >
                            <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                                {entry.time}
                            </span>
                            <span className="min-w-0 flex-1 break-words text-sm">
                                {entry.message}
                            </span>
                            <span
                                className="min-w-0 truncate text-xs text-muted-foreground sm:max-w-40"
                                title={entry.topics.join(", ")}
                            >
                                {entry.topics.join(", ")}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {page?.more && limit < LOG_PAGE_MAX ? (
                <div>
                    <ui.Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                            setLimit((now) => Math.min(LOG_PAGE_MAX, now + LOG_PAGE_DEFAULT))
                        }
                    >
                        {t("equipment.system.showMore")}
                    </ui.Button>
                </div>
            ) : null}
        </div>
    );
}
