"use client";

/** A repository's Actions caches: how much they hold, and removing them. */

import { RowsWaiting } from "@/app/(app)/apps/runners/waiting";
import { Trash2 } from "lucide-react";
import { readPoll } from "@/lib/poll-fetch";
import { formatBytes } from "@polaris/core";
import { useState, useTransition } from "react";
import type { Read } from "@/lib/runners/actions-api";
import { SelectionBar } from "@/components/selection-bar";
import type { Locked } from "@/app/(app)/apps/runners/reads";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ProblemNote, useLive } from "@/app/(app)/apps/runners/live";
import type { Cache, CacheList, CacheSort } from "@/lib/runners/run-extras";
import { deleteCachesAction } from "@/app/(app)/apps/runners/manage-actions";
import { Button, Checkbox, ConfirmDeleteDialog, Select, useRowSelection } from "@polaris/ui";

const SORTS = [
    ["last_accessed_at", "view.caches.used"],
    ["created_at", "view.caches.created"],
    ["size_in_bytes", "view.caches.size"]
] as const;

export function CachesTab({ repo }: { repo: string }) {
    const t = useTranslations("runners");
    const format = useDisplayFormat();
    const [sort, setSort] = useState<CacheSort>("last_accessed_at");
    const [direction, setDirection] = useState("desc");
    const [page, setPage] = useState(1);
    const live = useLive<CacheList>(
        `caches:${repo}:${sort}:${direction}:${page}`,
        (signal) =>
            readPoll<Read<CacheList>>("/api/runners/caches", { repo, sort, direction, page: String(page) }, signal),
        () => null
    );
    const access = useLive<{ locked: Locked }>(
        `access:${repo}`,
        (signal) => readPoll<Read<{ locked: Locked }>>("/api/runners/access", { repo }, signal),
        () => null
    );
    const locked = access.data ? access.data.locked : "permission";
    const caches = live.data?.caches ?? [];
    const selection = useRowSelection(caches.map((cache) => String(cache.id)));
    const [asking, setAsking] = useState<Cache[] | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    function remove(chosen: Cache[]) {
        setError(null);
        startTransition(async () => {
            const result = await deleteCachesAction({ repo, caches: chosen.map((cache) => cache.id) });
            live.refresh();
            if (result.error) return setError(result.error);
            setAsking(null);
            selection.clear();
        });
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                {live.data?.usage ? (
                    <p className="me-auto text-sm">
                        {t("view.caches.usage", {
                            size: formatBytes(live.data.usage.size),
                            count: live.data.usage.count
                        })}
                    </p>
                ) : null}
                <Select
                    aria-label={t("view.caches.sort")}
                    className="w-44"
                    value={sort}
                    onValueChange={(value) => {
                        setSort(value as CacheSort);
                        setPage(1);
                    }}
                    options={SORTS.map(([value, label]) => ({ value, label: t(label) }))}
                />
                <Select
                    aria-label={t("view.caches.order")}
                    className="w-40"
                    value={direction}
                    onValueChange={(value) => {
                        setDirection(value);
                        setPage(1);
                    }}
                    options={[
                        { value: "desc", label: t("view.caches.descending") },
                        { value: "asc", label: t("view.caches.ascending") }
                    ]}
                />
            </div>
            {locked && access.data ? (
                <p className="text-xs text-muted-foreground">{t(`view.locked.${locked}`)}</p>
            ) : null}
            <ProblemNote problem={live.problem} />
            {selection.chosen.length > 0 ? (
                <SelectionBar
                    count={selection.chosen.length}
                    label={t("view.caches.chosen")}
                    busy={pending || locked !== null}
                    onDelete={() => {
                        setError(null);
                        setAsking(caches.filter((cache) => selection.chosen.includes(String(cache.id))));
                    }}
                    onClear={selection.clear}
                />
            ) : null}
            {!live.data ? (
                live.problem ? null : <RowsWaiting />
            ) : caches.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("view.caches.none")}</p>
            ) : (
                <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                    {caches.map((cache) => (
                        <li key={cache.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                            <Checkbox
                                readOnly
                                checked={selection.chosen.includes(String(cache.id))}
                                onClick={(event) => selection.pressBox(String(cache.id), event)}
                                aria-label={t("view.caches.pick", { key: cache.key })}
                            />
                            <span className="flex min-w-0 flex-1 basis-48 flex-col">
                                <span className="truncate font-mono" title={cache.key}>
                                    {cache.key}
                                </span>
                                <span className="truncate text-muted-foreground" title={cache.ref}>
                                    {cache.ref}
                                </span>
                            </span>
                            <span className="tabular-nums">{formatBytes(cache.size)}</span>
                            <span className="text-muted-foreground" title={t("view.caches.used")}>
                                {format.dateTime(cache.usedAt)}
                            </span>
                            <Button
                                size="icon-sm"
                                variant="ghost"
                                disabled={locked !== null}
                                aria-label={t("view.caches.delete")}
                                title={t("view.caches.delete")}
                                onClick={() => {
                                    setError(null);
                                    setAsking([cache]);
                                }}
                            >
                                <Trash2 className="size-4" />
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {page > 1 || live.data?.next ? (
                <div className="flex gap-1">
                    <Button size="sm" variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>
                        {t("view.list.previous")}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={!live.data?.next} onClick={() => setPage(page + 1)}>
                        {t("view.list.next")}
                    </Button>
                </div>
            ) : null}
            {asking ? (
                <ConfirmDeleteDialog
                    open
                    onOpenChange={(open) => (open ? undefined : setAsking(null))}
                    name={asking[0]!.key}
                    kind={t("view.caches.kind")}
                    requireTyping={false}
                    question={
                        asking.length === 1
                            ? t("view.caches.confirmOne", { key: asking[0]!.key })
                            : t("view.caches.confirm", { count: asking.length })
                    }
                    pending={pending}
                    error={error}
                    onConfirm={() => remove(asking)}
                />
            ) : null}
        </div>
    );
}
