"use client";

/**
 * Analytics, visitors: everyone the site can tell apart across days, newest
 * first, found by the start of their id or email.
 *
 * The page shell is on screen before anything is read. The list is a cursor walk
 * (a page at a time as the reader scrolls), the first page of each search is kept
 * for the next visit to paint at once and is read again behind it, and only the
 * rows wait behind a skeleton shaped like them.
 */

import { visitorName } from "./visitor-name";
import Link from "next/link";
import { LoadMore } from "../load-more";
import { useEffect, useState } from "react";
import { Merge, Search, Users } from "lucide-react";
import { listVisitorsAction } from "./actions";
import { PickFace } from "@/components/pick-face";
import { SessionAvatar } from "../sessions-panel";
import type { AnalyticsScope } from "../site-catalog";
import { RelativeTime } from "@/components/relative-time";
import { useCursorList } from "@/app/(app)/telemetry/use-cursor-list";
import type { VisitorRow } from "@/lib/analytics-visitor-reads";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, CountryFlag, EmptyState, flagKey, Input, SegmentedControl, Skeleton } from "@polaris/ui";
import { MergeDialog } from "./merge-dialog";

/** The address of a visitor's profile, carrying the site it was found on. */
export function visitorHref(scope: AnalyticsScope, siteId: string, visitorId: string): string {
    return `/analytics/visitors/${visitorId}?scope=${scope}&id=${encodeURIComponent(siteId)}`;
}

export function VisitorsView({ scope, siteId }: { scope: AnalyticsScope; siteId: string }) {
    const t = useTranslations("analytics");
    const [query, setQuery] = useState("");
    const [searched, setSearched] = useState("");
    const [sort, setSort] = useState<"lastSeen" | "firstSeen">("lastSeen");
    // Who can change what the site knows may also merge visitors; everybody else sees no boxes.
    const [canEdit, setCanEdit] = useState(false);
    const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
    const [merging, setMerging] = useState(false);

    // Typing does not ask the database anything until it pauses.
    useEffect(() => {
        const timer = setTimeout(() => setSearched(query.trim()), 250);
        return () => clearTimeout(timer);
    }, [query]);

    const list = useCursorList<VisitorRow>(
        async (cursor) => {
            const result = await listVisitorsAction({ scopeType: scope, scopeId: siteId, query: searched, sort, cursor });
            return result.data ? { data: result.data } : { error: result.error ?? t("visitors.failed") };
        },
        `${scope}:${siteId}:${searched}:${sort}`,
        (page) => setCanEdit((page as { canEdit?: boolean }).canEdit === true),
        "analytics-visitors"
    );

    const toggle = (id: string) =>
        setPicked((held) => {
            const next = new Set(held);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    const candidates = (list.items ?? [])
        .filter((visitor) => picked.has(visitor.id))
        .map((visitor) => ({
            id: visitor.id,
            label: visitorName(visitor) ?? t("visitors.anonymous"),
            detail: [visitor.email && visitor.email !== visitor.distinctId ? visitor.email : "", t("visitors.visitsCount", { count: visitor.sessions })]
                .filter(Boolean)
                .join(" - ")
        }));

    return (
        <div className="flex min-w-0 flex-col gap-4 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <h1 className="text-[1.0625rem] font-semibold leading-tight tracking-tight">{t("visitors.title")}</h1>
                    <p className="mt-1 text-[0.8125rem] text-muted-foreground">{t("visitors.intro")}</p>
                </div>
                <Link
                    href={`/analytics/sessions?scope=${scope}&id=${encodeURIComponent(siteId)}`}
                    className="text-sm text-muted-foreground underline-offset-4 hover:underline"
                >
                    {t("visitors.toSessions")}
                </Link>
            </div>

            <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-0 flex-1 basis-60">
                    <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                    <Input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("visitors.search")}
                        aria-label={t("visitors.search")}
                        className="ps-8"
                        maxLength={100}
                    />
                </div>
                <SegmentedControl
                    value={sort}
                    onValueChange={(next) => setSort(next === "firstSeen" ? "firstSeen" : "lastSeen")}
                    options={[
                        { value: "lastSeen", label: t("visitors.sortLast") },
                        { value: "firstSeen", label: t("visitors.sortFirst") }
                    ]}
                />
            </div>

            {canEdit && picked.size > 0 ? (
                <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2">
                    <span className="min-w-0 flex-1 basis-40 text-sm">{t("visitors.selected", { count: picked.size })}</span>
                    <Button type="button" size="sm" variant="secondary" onClick={() => setPicked(new Set())}>
                        {t("visitors.clearSelection")}
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        aria-disabled={candidates.length < 2}
                        title={candidates.length < 2 ? t("visitors.mergeNeedsTwo") : undefined}
                        onClick={() => candidates.length >= 2 && setMerging(true)}
                    >
                        <Merge aria-hidden />
                        {t("visitors.merge")}
                    </Button>
                </div>
            ) : null}
            <MergeDialog
                scope={scope}
                siteId={siteId}
                candidates={candidates}
                open={merging}
                onOpenChange={setMerging}
                onMerged={() => {
                    setMerging(false);
                    setPicked(new Set());
                    list.reload();
                }}
            />

            <Card>
                <CardBody className="p-0">
                    {list.items === null ? (
                        list.error ? (
                            <div className="flex flex-col items-center gap-2 py-8">
                                <p className="text-sm text-danger">{list.error}</p>
                                <Button size="sm" variant="secondary" onClick={list.reload}>
                                    {t("visitors.retry")}
                                </Button>
                            </div>
                        ) : (
                            <RowsSkeleton />
                        )
                    ) : list.items.length === 0 ? (
                        <EmptyState
                            bare
                            icon={<Users className="size-5" aria-hidden />}
                            title={searched ? t("visitors.noMatch") : t("visitors.empty")}
                            description={searched ? undefined : t("visitors.emptyHint")}
                        />
                    ) : (
                        <ul className="divide-y divide-border">
                            {list.items.map((visitor) => (
                                <li key={visitor.id} className="flex min-w-0 items-center">
                                    <span className="ps-3">
                                        {canEdit ? (
                                            <PickFace
                                                face={<SessionAvatar id={visitor.id} size={32} />}
                                                picked={picked.has(visitor.id)}
                                                label={t("visitors.select", { name: visitorName(visitor) ?? t("visitors.anonymous") })}
                                                onToggle={() => toggle(visitor.id)}
                                            />
                                        ) : (
                                            <SessionAvatar id={visitor.id} size={32} />
                                        )}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <VisitorLine visitor={visitor} href={visitorHref(scope, siteId, visitor.id)} />
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
                    {list.more ? <LoadMore onMore={list.loadMore} loading={list.paging} label={t("visitors.more")} /> : null}
                </CardBody>
            </Card>
        </div>
    );
}

function VisitorLine({ visitor, href }: { visitor: VisitorRow; href: string }) {
    const t = useTranslations("analytics");
    const name = visitorName(visitor) ?? t("visitors.anonymous");
    return (
        <Link href={href} className="group flex min-w-0 items-center gap-3 px-3 py-2.5 hover:bg-muted/40" prefetch={false}>
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium group-hover:underline" title={name}>
                    {name}
                </span>
                <span className="truncate text-xs text-muted-foreground" title={visitor.email ?? undefined}>
                    {visitor.email && visitor.email !== name ? visitor.email : visitor.distinctId ? "" : visitor.id.slice(0, 8)}
                </span>
            </span>
            {flagKey(visitor.country) ? <CountryFlag code={visitor.country} /> : null}
            <span className="hidden shrink-0 text-xs text-muted-foreground sm:block">
                {t("visitors.visitsCount", { count: visitor.sessions })}
            </span>
            <span className="w-28 shrink-0 text-end text-xs text-muted-foreground">
                <RelativeTime iso={visitor.lastSeen} />
            </span>
        </Link>
    );
}

function RowsSkeleton() {
    return (
        <div className="flex flex-col divide-y divide-border" aria-hidden>
            {Array.from({ length: 8 }, (_, index) => (
                <div key={index} className="flex items-center gap-3 px-3 py-2.5">
                    <Skeleton className="size-8 shrink-0 rounded-full" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <Skeleton className="h-3.5 w-40" />
                        <Skeleton className="h-3 w-56 max-w-full" />
                    </div>
                    <Skeleton className="h-3 w-20" />
                </div>
            ))}
        </div>
    );
}
