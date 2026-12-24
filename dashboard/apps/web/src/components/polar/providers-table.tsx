"use client";

/**
 * Providers as a table, at whichever scope it is drawn for (an account, an
 * organization, the deployment): one row per provider with its keys, how many
 * are on, what the health probe said, the latest cool-down, when one was last
 * used, this month's spend and how calls spread over them.
 *
 * Paged, searched and sorted on the server (`lib/polar/providers-table.ts`),
 * and windowed as it scrolls, so it reads the same with three providers or
 * three hundred. Drawn inside the providers panel's connection hub: a row
 * opens the existing key editor on that provider's first key, and its actions
 * - test, edit, add a key - sit on one line. It fits the settings column's
 * normal width: the strategy and any cool-down read under the provider's name,
 * and the columns that matter least fold away on a narrow screen instead of
 * scrolling it sideways.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { KeyOwnerScope, Payer } from "@/lib/polar/shared";
import { formatScope, orgScope } from "@polaris/core";
import { IntegrationLogo } from "@/components/logos";
import { setWorkspaceScopeAction } from "@/app/(app)/scope-actions";
import { formatUsd } from "@/lib/polar/usage-format";
import { RelativeTime } from "@/components/relative-time";
import { testBlocked, tryProviderHref } from "@/lib/polar/try-provider";
import { useConnectionHub } from "@/components/model-keys/connection-hub";
import { useLocale, useTranslations } from "@/components/i18n/i18n-provider";
import { VirtualTableBody } from "@/components/paged-list/virtual-table-body";
import { Button, buttonVariants, cn, Input, Skeleton, settingType, useToast } from "@polaris/ui";
import { ArrowDown, ArrowUp, ArrowUpDown, FlaskConical, Pencil, Plus } from "lucide-react";
import type { ProviderSort, ProviderTableRow, ProvidersQuery } from "@/lib/polar/providers-table";
import { usePagedList, type ListPage, type LoadPage } from "@/components/paged-list/use-paged-list";

/** A row's height before it is measured. */
const ROW_ESTIMATE = 44;
/** How long typing pauses before the server is asked. */
const SEARCH_DELAY_MS = 250;

export const DEFAULT_QUERY: ProvidersQuery = { q: "", sort: "name", dir: "asc" };

/** What pressing a header does: sort by it, flip it, then back to by name.
 *  Words sort A-Z first, figures biggest first. Pure. */
export function nextProviderSort(current: ProvidersQuery, by: ProviderSort): ProvidersQuery {
    const first = by === "name" ? "asc" : "desc";
    if (current.sort !== by) return { ...current, sort: by, dir: first };
    if (current.dir === first) return { ...current, dir: first === "asc" ? "desc" : "asc" };
    return { ...current, sort: "name", dir: "asc" };
}

type ColumnId = "provider" | "keys" | "enabled" | "probe" | "lastUsed" | "spend";

/** The columns in order; `fold` hides the ones that matter least on a narrow
 *  screen, so the table never needs a sideways scroll. */
const COLUMNS: ReadonlyArray<{
    id: ColumnId;
    sort: ProviderSort | null;
    numeric?: boolean;
    fold?: string;
}> = [
    { id: "provider", sort: "name" },
    { id: "keys", sort: "keys", numeric: true },
    { id: "enabled", sort: null, numeric: true, fold: "hidden lg:table-cell" },
    { id: "probe", sort: null, fold: "hidden sm:table-cell" },
    { id: "lastUsed", sort: "lastUsed", fold: "hidden lg:table-cell" },
    { id: "spend", sort: "spend", numeric: true, fold: "hidden lg:table-cell" }
];

const foldOf = (id: ColumnId) => COLUMNS.find((column) => column.id === id)?.fold;

/** Whose keys a row's Test spends: the payer the chat is told to use, the one
 *  owner whose keys alone it may spend, and for an organization's table the
 *  organization whose shelf the chat acts from. */
export interface ProvidersTestScope {
    payer: Payer;
    keyOwner?: KeyOwnerScope;
    orgId?: string;
}

export function ProvidersTable({
    first,
    load,
    test
}: {
    /** The first page under the default order, rendered with the screen. */
    first: ListPage<ProviderTableRow>;
    load: LoadPage<ProviderTableRow, ProvidersQuery>;
    test: ProvidersTestScope;
}) {
    const t = useTranslations("components");
    const tp = useTranslations("polar");
    const locale = useLocale();
    const hub = useConnectionHub();
    const [typed, setTyped] = useState("");
    const [query, setQuery] = useState<ProvidersQuery>(DEFAULT_QUERY);
    useEffect(() => {
        const timer = setTimeout(() => {
            const q = typed.trim();
            setQuery((current) => (current.q === q ? current : { ...current, q }));
        }, SEARCH_DELAY_MS);
        return () => clearTimeout(timer);
    }, [typed]);
    const list = usePagedList({ first, params: query, initialParams: DEFAULT_QUERY, load });
    const span = COLUMNS.length + 1;
    const open = (row: ProviderTableRow) => hub?.open("edit", row.firstKeyId);

    return (
        <section className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-end justify-between gap-2">
                <div className="min-w-0">
                    <h3 className={cn(settingType.body, "font-medium")}>
                        {t("modelKeys.providersTable.title")}
                    </h3>
                    <p className={settingType.hint}>{t("modelKeys.providersTable.hint")}</p>
                </div>
                <Input
                    type="search"
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    placeholder={t("modelKeys.providersTable.search")}
                    aria-label={t("modelKeys.providersTable.search")}
                    maxLength={100}
                    className="w-full sm:w-64"
                />
            </div>
            <div className="rounded-lg border border-border" aria-busy={list.loading}>
                <table className={cn(settingType.body, "w-full")}>
                    <caption className="sr-only">{t("modelKeys.providersTable.title")}</caption>
                    <thead className={cn(settingType.small, "bg-surface/60 text-muted-foreground")}>
                        <tr>
                            {COLUMNS.map((column) => (
                                <Header
                                    key={column.id}
                                    label={t(`modelKeys.providersTable.columns.${column.id}`)}
                                    sortLabel={t("modelKeys.providersTable.sortBy")}
                                    by={column.sort}
                                    numeric={column.numeric}
                                    fold={column.fold}
                                    query={query}
                                    onSort={(by) => setQuery(nextProviderSort(query, by))}
                                />
                            ))}
                            <th scope="col" className="px-3 py-2">
                                <span className="sr-only">
                                    {t("modelKeys.providersTable.columns.actions")}
                                </span>
                            </th>
                        </tr>
                    </thead>
                    {list.items.length === 0 ? (
                        <tbody>
                            <tr className="border-t border-border">
                                <td
                                    colSpan={span}
                                    className="px-3 py-6 text-center text-muted-foreground"
                                >
                                    {list.loading ? (
                                        <Skeleton className="h-4 w-full" aria-hidden />
                                    ) : list.error ? (
                                        <span className="inline-flex flex-wrap items-center justify-center gap-2">
                                            {t("modelKeys.providersTable.failed")}
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                onClick={list.retry}
                                            >
                                                {t("modelKeys.providersTable.retry")}
                                            </Button>
                                        </span>
                                    ) : query.q ? (
                                        t("modelKeys.providersTable.noMatch")
                                    ) : (
                                        t("modelKeys.providersTable.empty")
                                    )}
                                </td>
                            </tr>
                        </tbody>
                    ) : (
                        <VirtualTableBody
                            items={list.items}
                            estimate={ROW_ESTIMATE}
                            colSpan={span}
                            getKey={(row) => row.slug}
                            onNearEnd={list.hasMore && !list.loading ? list.loadMore : undefined}
                            footer={
                                list.loading ? (
                                    <tr className="border-t border-border">
                                        <td colSpan={span} className="px-3 py-2.5">
                                            <Skeleton className="h-4 w-full" aria-hidden />
                                        </td>
                                    </tr>
                                ) : null
                            }
                            renderRow={(row, virtual) => (
                                <tr
                                    key={row.slug}
                                    {...virtual}
                                    tabIndex={0}
                                    aria-label={t("modelKeys.providersTable.open", {
                                        name: row.name
                                    })}
                                    className="cursor-pointer border-t border-border hover:bg-card-hover focus-visible:bg-card-hover focus-visible:outline-none"
                                    onClick={() => open(row)}
                                    onKeyDown={(event) => {
                                        if (event.target !== event.currentTarget) return;
                                        if (event.key === "Enter" || event.key === " ") {
                                            event.preventDefault();
                                            open(row);
                                        }
                                    }}
                                >
                                    <td className="w-full max-w-0 px-3 py-2">
                                        <span className="flex min-w-0 items-center gap-2 font-medium">
                                            <IntegrationLogo
                                                slug={row.slug}
                                                name={row.name}
                                                className="size-4 shrink-0"
                                            />
                                            <span
                                                className="min-w-0 truncate"
                                                title={`${row.name}\n${row.slug}`}
                                            >
                                                {row.name}
                                            </span>
                                        </span>
                                        <span
                                            className={cn(
                                                settingType.small,
                                                "block truncate ps-6 text-muted-foreground"
                                            )}
                                        >
                                            {tp(`gatewayKeys.strategy.${row.strategy}`)}
                                            {row.coolingUntil ? (
                                                <>
                                                    {" - "}
                                                    {t(
                                                        "modelKeys.providersTable.columns.cooling"
                                                    )}{" "}
                                                    <RelativeTime
                                                        iso={row.coolingUntil}
                                                        tense="future"
                                                    />
                                                </>
                                            ) : null}
                                        </span>
                                    </td>
                                    <td className="whitespace-nowrap px-3 py-2 text-end tabular-nums">
                                        {row.keys}
                                    </td>
                                    <td
                                        className={cn(
                                            "whitespace-nowrap px-3 py-2 text-end tabular-nums",
                                            foldOf("enabled")
                                        )}
                                    >
                                        {row.enabled}/{row.keys}
                                    </td>
                                    <td className={cn("px-3 py-2", foldOf("probe"))}>
                                        <ProbeCell probe={row.probe} />
                                    </td>
                                    <td
                                        className={cn(
                                            "whitespace-nowrap px-3 py-2",
                                            foldOf("lastUsed")
                                        )}
                                    >
                                        {row.lastUsedAt ? (
                                            <RelativeTime iso={row.lastUsedAt} />
                                        ) : (
                                            <span className="text-muted-foreground">
                                                {t("modelKeys.providersTable.never")}
                                            </span>
                                        )}
                                    </td>
                                    <td
                                        className={cn(
                                            "whitespace-nowrap px-3 py-2 text-end tabular-nums",
                                            foldOf("spend")
                                        )}
                                    >
                                        {row.monthSpendUsd === null ? (
                                            <span className="text-muted-foreground">-</span>
                                        ) : (
                                            formatUsd(row.monthSpendUsd, locale)
                                        )}
                                    </td>
                                    <td
                                        className="whitespace-nowrap px-3 py-2"
                                        onClick={(event) => event.stopPropagation()}
                                        onKeyDown={(event) => event.stopPropagation()}
                                    >
                                        <div className="flex flex-nowrap items-center justify-end gap-1">
                                            <TestAction row={row} test={test} />
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                aria-label={t(
                                                    "modelKeys.providersTable.editNamed",
                                                    { name: row.name }
                                                )}
                                                title={t("modelKeys.providersTable.editNamed", {
                                                    name: row.name
                                                })}
                                                onClick={() => open(row)}
                                            >
                                                <Pencil className="size-4" aria-hidden />
                                            </Button>
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                aria-label={t("modelKeys.providersTable.addNamed", {
                                                    name: row.name
                                                })}
                                                title={t("modelKeys.providersTable.addNamed", {
                                                    name: row.name
                                                })}
                                                onClick={() => hub?.open("key", row.slug)}
                                            >
                                                <Plus className="size-4" aria-hidden />
                                            </Button>
                                        </div>
                                    </td>
                                </tr>
                            )}
                        />
                    )}
                </table>
            </div>
        </section>
    );
}

/** Test: Polar's chat with the picker open on this provider. Shown disabled,
 *  with the reason, while no key of it can be spent. */
function TestAction({ row, test }: { row: ProviderTableRow; test: ProvidersTestScope }) {
    const t = useTranslations("components");
    const router = useRouter();
    const toast = useToast();
    const href = tryProviderHref(row.slug, test.payer, test.keyOwner ?? null);
    const orgId = test.orgId;
    const label = t("modelKeys.providersTable.testNamed", { name: row.name });
    const blocked = testBlocked(row);
    if (blocked) {
        const reason = t(
            blocked === "noKey"
                ? "modelKeys.providersTable.testUnavailable"
                : "modelKeys.providersTable.testNotForYou"
        );
        return (
            <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-disabled
                aria-label={`${label}. ${reason}`}
                title={reason}
                className="cursor-not-allowed opacity-50"
                onClick={(event) => event.preventDefault()}
            >
                <FlaskConical className="size-4" aria-hidden />
                <span className="hidden xl:inline">{t("modelKeys.providersTable.test")}</span>
            </Button>
        );
    }
    return (
        <Link
            href={href}
            onClick={
                orgId
                    ? (event) => {
                          event.preventDefault();
                          void setWorkspaceScopeAction(formatScope(orgScope(orgId)))
                              .then((outcome) => {
                                  if (outcome.error) toast.show({ title: outcome.error });
                                  else router.push(href);
                              })
                              .catch(() =>
                                  toast.show({ title: t("modelKeys.providersTable.testFailed") })
                              );
                      }
                    : undefined
            }
            aria-label={label}
            title={label}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
            <FlaskConical className="size-4" aria-hidden />
            <span className="hidden xl:inline">{t("modelKeys.providersTable.test")}</span>
        </Link>
    );
}

function Header({
    label,
    sortLabel,
    by,
    numeric,
    fold,
    query,
    onSort
}: {
    label: string;
    sortLabel: string;
    by: ProviderSort | null;
    numeric?: boolean;
    fold?: string;
    query: ProvidersQuery;
    onSort: (by: ProviderSort) => void;
}) {
    const active = by !== null && query.sort === by;
    const Icon = !active ? ArrowUpDown : query.dir === "asc" ? ArrowUp : ArrowDown;
    return (
        <th
            scope="col"
            aria-sort={active ? (query.dir === "asc" ? "ascending" : "descending") : undefined}
            className={cn(
                "whitespace-nowrap px-3 py-2 font-medium",
                numeric ? "text-end" : "text-start",
                fold
            )}
        >
            {by === null ? (
                label
            ) : (
                <button
                    type="button"
                    className={cn(
                        "inline-flex items-center gap-1 rounded hover:text-foreground",
                        active && "text-foreground"
                    )}
                    title={`${sortLabel}: ${label}`}
                    onClick={() => onSort(by)}
                >
                    {label}
                    <Icon className={cn("size-3 shrink-0", !active && "opacity-50")} aria-hidden />
                </button>
            )}
        </th>
    );
}

/** What the probe said, worst first: any refusal is what somebody needs to see. */
function ProbeCell({ probe }: { probe: ProviderTableRow["probe"] }) {
    const t = useTranslations("components");
    const parts = [
        probe.refused ? `${probe.refused} ${t("modelKeys.providersTable.probe.refused")}` : null,
        probe.ready ? `${probe.ready} ${t("modelKeys.providersTable.probe.ready")}` : null,
        probe.unknown ? `${probe.unknown} ${t("modelKeys.providersTable.probe.unknown")}` : null
    ].filter((part): part is string => part !== null);
    return (
        <span
            className={cn(
                probe.refused > 0
                    ? "text-danger"
                    : probe.ready > 0
                      ? "text-foreground"
                      : "text-muted-foreground"
            )}
        >
            {parts.join(" / ")}
        </span>
    );
}
