"use client";

/**
 * The owner's booking pages, as a table: one row per page with its address to
 * copy, who finds it, the switch that takes it off line without deleting it,
 * its length, what is booked on it and when it last changed, and a menu with
 * everything that can be done to it.
 *
 * Somebody with one page and a team with forty read the same screen, so the
 * table is searched by name or address and sorted by any column.
 */

import Link from "next/link";
import { useRef, useState } from "react";
import { useCalendarT } from "../i18n";
import { draftOf, inputOf } from "./model";
import { StatusNote } from "../public/kit";
import { hostUi } from "@polaris/app-host/client";
import type { BookingPageView } from "../../lib/scheduling-wire";
import { BookingOffNote } from "./booking-off-note";
import {
    bookingUrl,
    bookingDepartures,
    forgetBookingPages,
    useBookingPages,
    useBookingSwitch,
    useLinkBase
} from "./reads";
import { CalendarClock, Copy, CopyPlus, ExternalLink, MoreHorizontal, Pencil, Plus, Route, Trash2 } from "lucide-react";
import {
    Badge,
    Button,
    CopyIcon,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    EmptyState,
    SearchField,
    Skeleton,
    SortHeader,
    Switch,
    buttonVariants,
    cn,
    nextSort,
    settingType,
    useCopied,
    useToast,
    type TableSortDirection
} from "@polaris/ui";
import {
    deleteBookingPageAction,
    duplicateBookingPageAction,
    updateBookingPageAction
} from "../../actions/booking";

export type BookingPageSortKey =
    | "name"
    | "link"
    | "visibility"
    | "enabled"
    | "length"
    | "upcoming"
    | "updated";

/** The direction a column starts in: the newest change and the busiest page
 *  read best first. */
const FIRST_DIRECTION: Record<BookingPageSortKey, TableSortDirection> = {
    name: "asc",
    link: "asc",
    visibility: "asc",
    enabled: "asc",
    length: "asc",
    upcoming: "desc",
    updated: "desc"
};

export interface BookingPageSort {
    readonly order: BookingPageSortKey;
    readonly direction: TableSortDirection;
}

/** The pages shown: searched by name or address, then sorted. Pure, so it can
 *  be asserted without drawing the table. */
export function arrangeBookingPages(
    pages: readonly BookingPageView[],
    input: { query: string; sort: BookingPageSort }
): BookingPageView[] {
    const query = input.query.trim().toLocaleLowerCase();
    const shown = pages.filter(
        (page) =>
            query === "" ||
            page.title.toLocaleLowerCase().includes(query) ||
            page.slug.toLocaleLowerCase().includes(query)
    );
    const compare: Record<BookingPageSortKey, (a: BookingPageView, b: BookingPageView) => number> =
        {
            name: (a, b) => a.title.localeCompare(b.title),
            link: (a, b) => a.slug.localeCompare(b.slug),
            visibility: (a, b) => a.visibility.localeCompare(b.visibility),
            // Ascending puts the pages taking bookings first.
            enabled: (a, b) => Number(b.enabled) - Number(a.enabled),
            length: (a, b) => a.durationMinutes - b.durationMinutes,
            upcoming: (a, b) => a.upcoming - b.upcoming,
            updated: (a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt)
        };
    const sign = input.sort.direction === "asc" ? 1 : -1;
    return shown.sort(
        (a, b) => sign * compare[input.sort.order](a, b) || a.title.localeCompare(b.title)
    );
}

export function BookingPagesView() {
    const t = useCalendarT();
    const pages = useBookingPages();
    const base = useLinkBase();
    const switched = useBookingSwitch();
    const off = switched !== null && !switched.allowed;
    const [confirm, confirmNode] = hostUi.confirmDialog.useConfirm();
    const [problem, setProblem] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [query, setQuery] = useState("");
    const [sort, setSort] = useState<BookingPageSort>({ order: "name", direction: "asc" });

    const list = pages.data ?? [];
    // What the last write left, so two rows switched at once do not each put
    // back the list they started from and undo the other.
    const latest = useRef(list);
    latest.current = list;
    const put = (next: BookingPageView[]) => {
        latest.current = next;
        pages.replace(next);
    };
    const patch = (id: string, change: (page: BookingPageView) => BookingPageView) =>
        put(latest.current.map((entry) => (entry.id === id ? change(entry) : entry)));
    const leaving = bookingDepartures.useLeaving();
    const kept = list.filter((page) => !leaving.has(page.id));
    const rows = arrangeBookingPages(kept, { query, sort });

    async function run<T extends { ok: boolean }>(
        call: () => Promise<T>
    ): Promise<Extract<T, { ok: true }> | null> {
        setProblem(null);
        const answer = await hostUi.runAction.runAction(call, setProblem);
        if (!answer) return null;
        if (!answer.ok) {
            setProblem((answer as unknown as { error: string }).error);
            return null;
        }
        return answer as Extract<T, { ok: true }>;
    }

    async function toggle(page: BookingPageView, enabled: boolean) {
        patch(page.id, (entry) => ({ ...entry, enabled }));
        const answer = await run(() =>
            updateBookingPageAction(page.id, inputOf({ ...draftOf(page), enabled }))
        );
        patch(page.id, (entry) => (answer ? answer.page : { ...entry, enabled: page.enabled }));
    }

    async function duplicate(page: BookingPageView) {
        setBusy(page.id);
        const answer = await run(() => duplicateBookingPageAction(page.id));
        setBusy(null);
        if (answer) put([...latest.current, answer.page]);
    }

    async function remove(page: BookingPageView) {
        const sure = await confirm({
            title: t("bookingPage.deleteTitle", { title: page.title }),
            description: t("bookingPage.deleteBody"),
            confirmLabel: t("bookingPage.delete"),
            danger: true
        });
        if (!sure) return;
        const index = latest.current.findIndex((entry) => entry.id === page.id);
        put(latest.current.filter((entry) => entry.id !== page.id));
        const answer = await run(() => deleteBookingPageAction(page.id));
        if (!answer) {
            const back = [...latest.current];
            back.splice(index < 0 ? back.length : index, 0, page);
            put(back);
        }
        forgetBookingPages();
    }

    const header = (key: BookingPageSortKey, label: string, className?: string) => (
        <SortHeader
            label={label}
            order={key}
            sort={sort}
            onSort={(order) =>
                setSort((current) => nextSort(current, order, FIRST_DIRECTION[order]))
            }
            className={className}
        />
    );
    const create = off ? (
        <Button size="sm" disabled>
            <Plus />
            {t("bookingPage.new")}
        </Button>
    ) : (
        <Link href="/calendar/booking/new" className={buttonVariants({ size: "sm" })}>
            <Plus />
            {t("bookingPage.new")}
        </Link>
    );

    return (
        <div className={cn("flex min-w-0 flex-col gap-4", settingType.body)}>
            {confirmNode}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                {list.length > 1 ? (
                    <SearchField
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("bookingPage.searchPages")}
                        aria-label={t("bookingPage.searchPages")}
                        maxLength={200}
                        wrapperClassName="flex-1 basis-48 sm:max-w-xs"
                    />
                ) : null}
                <div className="ms-auto flex shrink-0 items-center gap-2">
                    <Link
                        href="/calendar/routing"
                        className={buttonVariants({ size: "sm", variant: "outline" })}
                    >
                        <Route />
                        {t("routing.pageTitle")}
                    </Link>
                    {create}
                </div>
            </div>
            {off ? <BookingOffNote canManage={switched?.canManage ?? false} /> : null}
            {problem ? <StatusNote tone="danger">{problem}</StatusNote> : null}
            {pages.error && !pages.data ? (
                <StatusNote tone="danger">
                    <span>{pages.error}</span>{" "}
                    <button
                        type="button"
                        className="underline underline-offset-2"
                        onClick={pages.refresh}
                    >
                        {t("bookingPage.retry")}
                    </button>
                </StatusNote>
            ) : null}
            {pages.loading ? (
                <BookingPagesSkeleton />
            ) : pages.data && kept.length === 0 ? (
                <EmptyState
                    icon={<CalendarClock />}
                    title={t("bookingPage.emptyTitle")}
                    description={t("bookingPage.emptyBody")}
                    action={off ? undefined : create}
                />
            ) : kept.length > 0 && rows.length === 0 ? (
                <EmptyState
                    title={t("bookingPage.noMatch")}
                    description={t("bookingPage.noMatchBody")}
                />
            ) : rows.length > 0 ? (
                <div className="overflow-x-auto overscroll-x-contain rounded-lg border border-border">
                    <table className="w-full text-sm" aria-label={t("bookingPage.allPages")}>
                        <thead className="bg-surface/60 text-start text-xs text-muted-foreground">
                            <tr>
                                {header("name", t("bookingPage.columnName"), "w-full max-w-0")}
                                {header(
                                    "link",
                                    t("bookingPage.columnLink"),
                                    "hidden sm:table-cell"
                                )}
                                {header(
                                    "visibility",
                                    t("bookingPage.columnVisibility"),
                                    "hidden lg:table-cell"
                                )}
                                {header("enabled", t("bookingPage.columnEnabled"))}
                                {header(
                                    "length",
                                    t("bookingPage.columnLength"),
                                    "hidden lg:table-cell"
                                )}
                                {header(
                                    "upcoming",
                                    t("bookingPage.columnUpcoming"),
                                    "hidden md:table-cell"
                                )}
                                {header(
                                    "updated",
                                    t("bookingPage.columnUpdated"),
                                    "hidden xl:table-cell"
                                )}
                                <th scope="col" className="w-0 px-1 py-2">
                                    <span className="sr-only">
                                        {t("bookingPage.columnActions")}
                                    </span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((page) => (
                                <BookingPageRow
                                    key={page.id}
                                    page={page}
                                    link={base ? bookingUrl(base, page.slug) : null}
                                    off={off}
                                    busy={busy === page.id}
                                    onToggle={(enabled) => void toggle(page, enabled)}
                                    onDuplicate={() => void duplicate(page)}
                                    onDelete={() => void remove(page)}
                                />
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : null}
        </div>
    );
}

/** Copy a page's address, said in a toast either way: the check mark alone is
 *  easy to miss from a menu that closes as it is pressed. */
function useCopyLink(): { copied: boolean; copyLink: (link: string) => void } {
    const t = useCalendarT();
    const toast = useToast();
    const { copied, copy } = useCopied();
    const copyLink = (link: string) =>
        void copy(link).then((done) =>
            toast.show({
                key: "booking-link-copied",
                title: done ? t("links.copiedLink") : t("links.copyFailed")
            })
        );
    return { copied, copyLink };
}

function BookingPageRow({
    page,
    link,
    off,
    busy,
    onToggle,
    onDuplicate,
    onDelete
}: {
    page: BookingPageView;
    /** The full public address, or null while the address it is built on is read. */
    link: string | null;
    off: boolean;
    busy: boolean;
    onToggle: (enabled: boolean) => void;
    onDuplicate: () => void;
    onDelete: () => void;
}) {
    const t = useCalendarT();
    const format = hostUi.displayFormat.useDisplayFormat();
    const { copied, copyLink } = useCopyLink();
    const path = `/cal/book/${page.slug}`;
    const length = t("bookingPage.minutes", { n: page.durationMinutes });
    const visibility =
        page.visibility === "public"
            ? t("bookingPage.visibilityPublic")
            : t("bookingPage.visibilityLink");
    const upcoming = t("bookingPage.upcoming", { n: page.upcoming });
    const updated = format.date(page.updatedAt);
    const more = t("bookingPage.moreFor", { title: page.title });
    const copyLabel = t("bookingPage.copyLink");

    return (
        <tr className="border-t border-border transition-colors hover:bg-surface/60">
            <td className="w-full max-w-0 px-3 py-2">
                <div className="flex min-w-0 flex-col">
                    <div className="flex min-w-0 items-center gap-2">
                        <Link
                            href={`/calendar/booking/${page.id}`}
                            className="min-w-0 truncate font-medium text-foreground hover:underline"
                            title={page.title}
                        >
                            {page.title}
                        </Link>
                        {page.shared ? (
                            <Badge variant="neutral" className="shrink-0 whitespace-nowrap">
                                {t("bookingPage.sharedWithYou")}
                            </Badge>
                        ) : null}
                    </div>
                    {/* What the narrower screens hide, kept on the first cell. */}
                    <span
                        className="min-w-0 truncate text-xs text-muted-foreground md:hidden"
                        title={`${length}, ${visibility}, ${upcoming}`}
                    >
                        {`${length}, ${visibility}, ${upcoming}`}
                    </span>
                    <span
                        className="hidden min-w-0 truncate text-xs text-muted-foreground md:block lg:hidden"
                        title={`${length}, ${visibility}`}
                    >
                        {`${length}, ${visibility}`}
                    </span>
                </div>
            </td>
            <td className="hidden max-w-[16rem] px-3 py-2 sm:table-cell">
                <div className="flex min-w-0 items-center gap-1">
                    <span
                        className="min-w-0 truncate font-mono text-xs text-muted-foreground"
                        title={link ?? path}
                    >
                        {path}
                    </span>
                    <Button
                        size="icon-sm"
                        variant="ghost"
                        className="shrink-0"
                        disabled={!link}
                        onClick={() => link && copyLink(link)}
                        aria-label={`${copyLabel}: ${page.title}`}
                        title={copyLabel}
                    >
                        <CopyIcon copied={copied} />
                    </Button>
                </div>
            </td>
            <td className="hidden whitespace-nowrap px-3 py-2 lg:table-cell">
                <Badge variant="neutral" className="whitespace-nowrap">
                    {visibility}
                </Badge>
            </td>
            <td className="px-3 py-2">
                <Switch
                    checked={page.enabled}
                    disabled={page.shared === "view" || (off && !page.enabled)}
                    onChange={onToggle}
                    aria-label={t("bookingPage.enabledFor", { title: page.title })}
                />
            </td>
            <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground lg:table-cell">
                {length}
            </td>
            <td className="hidden whitespace-nowrap px-3 py-2 tabular-nums md:table-cell">
                {page.upcoming}
            </td>
            <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground xl:table-cell">
                {updated}
            </td>
            <td className="px-1 py-1 text-end">
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="shrink-0"
                            aria-label={more}
                            title={more}
                        >
                            <MoreHorizontal className="size-4 shrink-0" />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuItem asChild>
                            <Link href={`/calendar/booking/${page.id}`}>
                                <Pencil className="size-4 shrink-0" />
                                {t("bookingPage.edit")}
                            </Link>
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={!link} onSelect={() => link && copyLink(link)}>
                            <Copy className="size-4 shrink-0" />
                            {copyLabel}
                        </DropdownMenuItem>
                        <DropdownMenuItem asChild>
                            <a href={path} target="_blank" rel="noopener noreferrer">
                                <ExternalLink className="size-4 shrink-0" />
                                {t("bookingPage.openPublic")}
                            </a>
                        </DropdownMenuItem>
                        {page.shared ? null : (
                            <>
                                <DropdownMenuItem disabled={busy} onSelect={onDuplicate}>
                                    <CopyPlus className="size-4 shrink-0" />
                                    {t("bookingPage.duplicate")}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    className="text-danger focus:text-danger"
                                    onSelect={onDelete}
                                >
                                    <Trash2 className="size-4 shrink-0" />
                                    {t("bookingPage.delete")}
                                </DropdownMenuItem>
                            </>
                        )}
                    </DropdownMenuContent>
                </DropdownMenu>
            </td>
        </tr>
    );
}

/** The table's frame while the pages are read: a header and three rows. */
function BookingPagesSkeleton() {
    return (
        <div className="overflow-hidden rounded-lg border border-border" aria-busy>
            <div className="flex items-center gap-4 bg-surface/60 px-3 py-2.5">
                <Skeleton className="h-3 w-24" />
                <span className="flex-1" />
                <Skeleton className="hidden h-3 w-20 sm:block" />
                <Skeleton className="h-3 w-16" />
                <Skeleton className="hidden h-3 w-16 md:block" />
            </div>
            {[0, 1, 2].map((row) => (
                <div
                    key={row}
                    className="flex items-center gap-3 border-t border-border px-3 py-2.5"
                >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <Skeleton className="h-3.5 w-48 max-w-full" />
                        <Skeleton className="h-3 w-32 max-w-full lg:hidden" />
                    </div>
                    <Skeleton className="hidden h-3.5 w-32 shrink-0 sm:block" />
                    <Skeleton className="h-5 w-9 shrink-0 rounded-full" />
                    <Skeleton className="hidden h-3.5 w-6 shrink-0 md:block" />
                    <Skeleton className="size-8 shrink-0 rounded-md" />
                </div>
            ))}
        </div>
    );
}
