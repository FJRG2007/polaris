"use client";

/**
 * My computers: `/remote-desktops`. A table of the computers the reader may
 * use, searched, filtered, sorted and paged by the server so it reads the same
 * at five computers or five thousand, and growing as it is scrolled; one click
 * on a row opens it over the whole window. The header and the toolbar paint at once, the first page from
 * what this tab kept last time for the same view, refreshed behind it.
 *
 * An administrator of the app also sees every computer and its address, adds,
 * imports (from Windows Remote Desktop files) and edits them, and shares each
 * with people, teams and roles (Polaris's one share dialog). The connection log
 * is the app's second section in the rail.
 */

import Link from "next/link";
import "../lib/share-subjects";
import { unwrap, useRemoteT } from "./i18n";
import { useRouter } from "next/navigation";
import * as actions from "../actions/computers";
import { hostUi } from "@polaris/app-host/client";
import { ImportDialog } from "./import-dialog";
import { ComputerDialog } from "./computer-dialog";
import { ListEnd } from "./list-end";
import { useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
import { FileUp, Monitor, MoreHorizontal, Plus, SearchX, SquareTerminal } from "lucide-react";
import * as model from "../model/computers";
import {
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    PageHeader,
    SearchField,
    Select,
    Skeleton,
    SortHeader,
    nextSort,
    rowClickIntent,
    useToast,
    type TableSortDirection as SortDirection
} from "@polaris/ui";

const { ShareDialog } = hostUi.accessShareDialog;
const { TransferDialog } = hostUi.transferDialog;

const SEARCH_DELAY_MS = 250;
const DEFAULT_SORT: { order: model.ComputerSort; direction: SortDirection } = { order: "name", direction: "asc" };

/** The pages past the first, for the view they were loaded in. */
interface MorePages {
    readonly view: string;
    readonly computers: model.ComputerCard[];
    readonly next: string | null;
}

function useDebounced<T>(value: T, delay: number): T {
    const [settled, setSettled] = useState(value);
    useEffect(() => {
        const timer = setTimeout(() => setSettled(value), delay);
        return () => clearTimeout(timer);
    }, [value, delay]);
    return settled;
}

const connectHref = (computer: model.ComputerCard) => `/remote-desktops/connect/${computer.id}`;

export function ComputersScreen({ manager: managerAtFirstPaint }: { manager: boolean }) {
    const t = useRemoteT();
    const toast = useToast();
    const router = useRouter();
    const [confirm, confirmDialog] = hostUi.confirmDialog.useConfirm();
    const [typed, setTyped] = useState("");
    const search = useDebounced(typed.trim(), SEARCH_DELAY_MS);
    const [picked, setPicked] = useState<Omit<model.ComputerFilters, "search">>(model.DEFAULT_FILTERS);
    const [sort, setSort] = useState(DEFAULT_SORT);
    const filters = useMemo<model.ComputerFilters>(() => ({ ...picked, search }), [picked, search]);
    const view = JSON.stringify({ ...filters, sort: sort.order, direction: sort.direction });

    const load = useCallback(
        () =>
            unwrap(() => actions.listComputersAction({ ...JSON.parse(view), cursor: null }), t("errors.loadFailed")).then(
                ({ computers, manager, next }): model.ComputerPage => ({ computers, manager, next })
            ),
        [view, t]
    );
    const reading = hostUi.liveRead.useLiveRead<model.ComputerPage>({ cacheKey: `remote-desktops:computers:${view}`, load });
    const manager = reading.data?.manager ?? managerAtFirstPaint;
    const [more, setMore] = useState<MorePages | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState<{ view: string; error: string } | null>(null);
    const extra = more?.view === view ? more : null;
    const first = reading.data?.computers ?? null;
    const computers = first ? [...first, ...(extra?.computers ?? []).filter((one) => !first.some((seen) => seen.id === one.id))] : null;
    const next = extra ? extra.next : (reading.data?.next ?? null);
    const narrowed = model.filtersActive({ ...filters, search: typed });

    const [editing, setEditing] = useState<{ id: string | null } | null>(null);
    const [sharing, setSharing] = useState<model.ComputerCard | null>(null);
    const [transferring, setTransferring] = useState<model.ComputerCard | null>(null);
    const [importing, setImporting] = useState(false);

    const startOver = () => {
        setMore(null);
        reading.refresh();
    };

    const loadMore = async () => {
        if (!next || loadingMore) return;
        setLoadingMore(true);
        setMoreFailed(null);
        try {
            const page = await unwrap(() => actions.listComputersAction({ ...JSON.parse(view), cursor: next }), t("errors.loadFailed"));
            setMore({ view, computers: [...(extra?.computers ?? []), ...page.computers], next: page.next });
        } catch (caught) {
            setMoreFailed({ view, error: caught instanceof Error ? caught.message : t("errors.loadFailed") });
        } finally {
            setLoadingMore(false);
        }
    };

    /** Put these rows on screen in place of what is shown, the first page and the rest alike. */
    const show = (change: (list: model.ComputerCard[]) => model.ComputerCard[]) => {
        if (reading.data) reading.replace({ ...reading.data, computers: change(reading.data.computers) });
        if (extra) setMore({ ...extra, computers: change(extra.computers) });
    };

    const saved = (computer: model.ComputerCard) => {
        // An edit stays where it is; a new one belongs wherever the order puts it.
        if (computers?.some((one) => one.id === computer.id)) show((list) => list.map((one) => (one.id === computer.id ? computer : one)));
        else startOver();
    };

    const remove = async (computer: model.ComputerCard) => {
        const ok = await confirm({
            title: t("remove.title", { name: computer.name }),
            description: t("remove.body"),
            confirmLabel: t("remove.confirm"),
            danger: true
        });
        if (!ok || !reading.data) return;
        const before = { page: reading.data, extra };
        // Optimistic: gone at once, back with the reason if the server says no.
        show((list) => list.filter((one) => one.id !== computer.id));
        try {
            await unwrap(() => actions.removeComputerAction({ id: computer.id }), t("errors.generic"));
        } catch (caught) {
            reading.replace(before.page);
            if (before.extra) setMore(before.extra);
            toast.show({ title: caught instanceof Error ? caught.message : t("errors.generic") });
        }
    };

    const clearFilters = () => {
        setTyped("");
        setPicked(model.DEFAULT_FILTERS);
    };

    const pick = <K extends keyof typeof picked>(key: K) => (value: string) => setPicked((before) => ({ ...before, [key]: value }) as typeof before);

    const openFromRow = (event: MouseEvent, computer: model.ComputerCard) => {
        const intent = rowClickIntent({
            target: event.target instanceof Element ? event.target : null,
            button: event.button,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            shiftKey: event.shiftKey,
            selection: window.getSelection()?.toString() ?? ""
        });
        if (intent === "open") router.push(connectHref(computer));
        else if (intent === "new-tab") window.open(connectHref(computer), "_blank", "noopener");
    };

    const addButtons = (
        <>
            <Button variant="outline" size="sm" onClick={() => setImporting(true)}>
                <FileUp className="size-4 shrink-0" aria-hidden />
                {t("actions.import")}
            </Button>
            <Button size="sm" onClick={() => setEditing({ id: null })}>
                <Plus className="size-4 shrink-0" aria-hidden />
                {t("actions.add")}
            </Button>
        </>
    );

    // Nothing here at all, and nothing narrowing it: the first-run screen, not a table.
    const nothingYet = computers !== null && computers.length === 0 && !narrowed && !reading.error;

    return (
        <div className="flex w-full min-w-0 flex-col">
            <PageHeader
                title={t("title")}
                description={manager ? t("manageDescription") : t("description")}
                actions={
                    manager ? (
                        <div className="flex flex-wrap gap-2">{addButtons}</div>
                    ) : null
                }
            />
            {computers === null && reading.error ? (
                <EmptyState
                    icon={<Monitor className="size-5" aria-hidden />}
                    title={reading.error}
                    action={<Button onClick={startOver}>{t("actions.retry")}</Button>}
                />
            ) : nothingYet ? (
                <EmptyState
                    icon={<Monitor className="size-5" aria-hidden />}
                    title={t("empty.title")}
                    description={manager ? t("empty.manageBody") : t("empty.body")}
                    action={manager ? <div className="flex flex-wrap justify-center gap-2">{addButtons}</div> : undefined}
                />
            ) : (
                <div className="flex min-w-0 flex-col gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <SearchField
                            wrapperClassName="grow basis-full sm:basis-64"
                            value={typed}
                            onChange={(event) => setTyped(event.target.value)}
                            placeholder={manager ? t("search.manage") : t("search.use")}
                            aria-label={manager ? t("search.manage") : t("search.use")}
                        />
                        <Select
                            className="w-full sm:w-44"
                            value={picked.protocol}
                            onValueChange={pick("protocol")}
                            aria-label={t("table.protocol")}
                            options={[
                                { value: model.ALL_PROTOCOLS, label: t("filters.allProtocols") },
                                ...model.PROTOCOLS.map((value) => ({ value, label: t(`protocol.${value}`) }))
                            ]}
                        />
                        <Select
                            className="w-full sm:w-40"
                            value={picked.used}
                            onValueChange={pick("used")}
                            aria-label={t("table.lastUsed")}
                            options={model.USE_FILTERS.map((value) => ({ value, label: t(`filters.used.${value}`) }))}
                        />
                        <Select
                            className="w-full sm:w-48"
                            value={picked.signIn}
                            onValueChange={pick("signIn")}
                            aria-label={t("filters.signIn.label")}
                            options={model.SIGN_IN_FILTERS.map((value) => ({ value, label: t(`filters.signIn.${value}`) }))}
                        />
                        {manager ? (
                            <Select
                                className="w-full sm:w-44"
                                value={picked.access}
                                onValueChange={pick("access")}
                                aria-label={t("filters.access.label")}
                                options={model.ACCESS_FILTERS.map((value) => ({ value, label: t(`filters.access.${value}`) }))}
                            />
                        ) : null}
                        {narrowed ? (
                            <Button variant="ghost" size="sm" onClick={clearFilters}>
                                {t("filters.clear")}
                            </Button>
                        ) : null}
                    </div>
                    {computers !== null && computers.length === 0 ? (
                        <EmptyState
                            icon={<SearchX className="size-5" aria-hidden />}
                            title={t("noResults.title")}
                            description={t("noResults.body")}
                            action={
                                <Button variant="outline" onClick={clearFilters}>
                                    {t("filters.clear")}
                                </Button>
                            }
                        />
                    ) : (
                        <div className="overflow-x-auto overscroll-x-contain rounded-lg border border-border">
                            <table className="w-full text-sm" aria-label={t("title")} aria-busy={computers === null}>
                                <thead className="bg-surface/60 text-start text-xs text-muted-foreground">
                                    <tr>
                                        <SortHeader
                                            className="w-full max-w-0"
                                            label={t("table.name")}
                                            order="name"
                                            sort={sort}
                                            onSort={(order) => setSort((before) => nextSort(before, order))}
                                        />
                                        <SortHeader
                                            className="hidden md:table-cell"
                                            label={t("table.protocol")}
                                            order="protocol"
                                            sort={sort}
                                            onSort={(order) => setSort((before) => nextSort(before, order))}
                                        />
                                        {manager ? (
                                            <SortHeader
                                                className="hidden lg:table-cell"
                                                label={t("table.address")}
                                                order="address"
                                                sort={sort}
                                                onSort={(order) => setSort((before) => nextSort(before, order))}
                                            />
                                        ) : null}
                                        <SortHeader
                                            className="hidden sm:table-cell"
                                            label={t("table.lastUsed")}
                                            order="lastUsed"
                                            sort={sort}
                                            onSort={(order) => setSort((before) => nextSort(before, order, "desc"))}
                                        />
                                        <th scope="col" className="w-0 px-1 py-2">
                                            <span className="sr-only">{t("table.actions")}</span>
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {computers === null
                                        ? Array.from({ length: 6 }, (_, index) => (
                                              <tr key={index} className="border-t border-border">
                                                  <td className="w-full max-w-0 px-3 py-2.5">
                                                      <Skeleton className="h-4 w-48 max-w-full" />
                                                  </td>
                                                  <td className="hidden px-3 py-2.5 md:table-cell">
                                                      <Skeleton className="h-4 w-24" />
                                                  </td>
                                                  {manager ? (
                                                      <td className="hidden px-3 py-2.5 lg:table-cell">
                                                          <Skeleton className="h-4 w-28" />
                                                      </td>
                                                  ) : null}
                                                  <td className="hidden px-3 py-2.5 sm:table-cell">
                                                      <Skeleton className="h-4 w-20" />
                                                  </td>
                                                  <td className="px-1 py-1" />
                                              </tr>
                                          ))
                                        : computers.map((computer) => (
                                              <ComputerRow
                                                  key={computer.id}
                                                  computer={computer}
                                                  manager={manager}
                                                  onOpen={openFromRow}
                                                  onEdit={() => setEditing({ id: computer.id })}
                                                  onShare={() => setSharing(computer)}
                                                  onTransfer={() => setTransferring(computer)}
                                                  onRemove={() => void remove(computer)}
                                              />
                                          ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                    {computers !== null && computers.length > 0 ? (
                        <ListEnd
                            hasMore={next !== null}
                            loading={loadingMore}
                            failed={moreFailed?.view === view ? moreFailed.error : null}
                            onMore={() => void loadMore()}
                            retryLabel={t("actions.retry")}
                        />
                    ) : null}
                </div>
            )}
            {editing ? (
                <ComputerDialog
                    computerId={editing.id}
                    onOpenChange={(open) => !open && setEditing(null)}
                    onSaved={(computer) => {
                        saved(computer);
                        setEditing(null);
                    }}
                />
            ) : null}
            {importing ? <ImportDialog onOpenChange={(open) => !open && setImporting(false)} onImported={startOver} /> : null}
            {sharing ? (
                <ShareDialog
                    open
                    onOpenChange={(open: boolean) => !open && setSharing(null)}
                    subject={model.COMPUTER_SUBJECT}
                    subjectId={sharing.id}
                    name={sharing.name}
                />
            ) : null}
            {transferring ? (
                <TransferDialog
                    open
                    onOpenChange={(open: boolean) => !open && setTransferring(null)}
                    kind="computer"
                    id={transferring.id}
                    name={transferring.name}
                    onDone={startOver}
                />
            ) : null}
            {confirmDialog}
        </div>
    );
}

function ComputerRow({
    computer,
    manager,
    onOpen,
    onEdit,
    onShare,
    onTransfer,
    onRemove
}: {
    computer: model.ComputerCard;
    manager: boolean;
    onOpen: (event: MouseEvent, computer: model.ComputerCard) => void;
    onEdit: () => void;
    onShare: () => void;
    onTransfer: () => void;
    onRemove: () => void;
}) {
    const t = useRemoteT();
    const lastUsed = computer.lastUsedAt ? <hostUi.relativeTime.RelativeTime iso={computer.lastUsedAt} /> : t("card.neverUsed");
    const notes = [
        computer.description,
        computer.storedSignIn ? "" : t("card.ownSignIn"),
        computer.via ? t("card.via", { name: computer.via.name }) : ""
    ]
        .filter(Boolean)
        .join(" · ");
    const unreachable = computer.reach && computer.reach !== "reachable" ? t(`reach.short.${computer.reach}`) : "";
    return (
        <tr className="cursor-pointer border-t border-border hover:bg-card-hover" onClick={(event) => onOpen(event, computer)}>
            <td className="w-full max-w-0 px-3 py-2">
                <div className="flex min-w-0 items-center gap-3">
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
                        {computer.protocol === "ssh" ? (
                            <SquareTerminal className="size-4 shrink-0" aria-hidden />
                        ) : (
                            <Monitor className="size-4 shrink-0" aria-hidden />
                        )}
                    </span>
                    <div className="flex min-w-0 flex-col">
                        <Link href={connectHref(computer)} className="truncate font-medium hover:underline" title={computer.name}>
                            {computer.name}
                        </Link>
                        {notes ? (
                            <span className="truncate text-xs text-muted-foreground" title={notes}>
                                {notes}
                            </span>
                        ) : null}
                        {unreachable ? (
                            <span className="truncate text-xs text-warning" title={unreachable}>
                                {unreachable}
                            </span>
                        ) : null}
                        {/* Where the columns are folded away, what they said, under the name. */}
                        <span className="truncate text-xs text-muted-foreground sm:hidden">
                            {t(`protocol.${computer.protocol}`)}
                            {" · "}
                            {lastUsed}
                        </span>
                    </div>
                </div>
            </td>
            <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground md:table-cell">{t(`protocol.${computer.protocol}`)}</td>
            {manager ? (
                <td className="hidden max-w-[16rem] px-3 py-2 lg:table-cell">
                    {computer.address ? (
                        <span className="block truncate font-mono text-xs" title={computer.address}>
                            {computer.address}
                        </span>
                    ) : (
                        <span className="text-muted-foreground" aria-hidden>
                            -
                        </span>
                    )}
                </td>
            ) : null}
            <td className="hidden whitespace-nowrap px-3 py-2 text-muted-foreground sm:table-cell">{lastUsed}</td>
            <td className="px-1 py-1 text-end">
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm" aria-label={t("actions.more", { name: computer.name })}>
                            <MoreHorizontal className="size-4 shrink-0" aria-hidden />
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        <DropdownMenuItem asChild>
                            <Link href={connectHref(computer)}>{t("actions.connect")}</Link>
                        </DropdownMenuItem>
                        {manager ? (
                            <>
                                <DropdownMenuItem onSelect={onEdit}>{t("actions.edit")}</DropdownMenuItem>
                                <DropdownMenuItem onSelect={onShare}>{t("actions.share")}</DropdownMenuItem>
                                <DropdownMenuItem onSelect={onTransfer}>{t("actions.transfer")}</DropdownMenuItem>
                                <DropdownMenuItem onSelect={onRemove}>{t("actions.remove")}</DropdownMenuItem>
                            </>
                        ) : null}
                    </DropdownMenuContent>
                </DropdownMenu>
            </td>
        </tr>
    );
}
