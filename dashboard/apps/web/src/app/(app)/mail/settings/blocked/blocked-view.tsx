"use client";

/**
 * Who this mailbox refuses.
 *
 * Built for a list of any length: the server searches it (address, domain or
 * name, each a prefix on its own index) and hands it back a page at a time,
 * the next page asked for as the end of the list comes into view. The first
 * page of every mailbox arrives with the screen, and each list asked for is
 * kept for this visit, so switching mailbox or clearing a search shows what was
 * there at once and only refreshes behind it.
 */

import { Ban, Download, Globe, Plus, Search, Upload } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountPicker } from "../account-picker";
import { refusalOf } from "@/app/(app)/mail/refusal";
import { SenderFace } from "@/app/(app)/mail/sender-face";
import { PickFace } from "@/components/pick-face";
import { parseCsv } from "@/lib/vault/portability";
import { useConfirm } from "@/components/confirm-dialog";
import { useChooseFiles } from "@/components/file-picker/use-choose-files";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { MailAccountView } from "@/lib/mailbox/accounts";
import type { BlockedPage, BlockedSender } from "@/lib/mailbox/blocking";
import { blockValueOf, BLOCK_VALUE_MAX, type BlockAction } from "@/lib/mailbox/block-value";
import {
    Button,
    buttonVariants,
    Checkbox,
    cn,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    Select,
    settingType,
    Skeleton,
    useResetOnOpen,
    useToast
} from "@polaris/ui";
import {
    blockSenderAction,
    importBlockedAction,
    listBlockedAction,
    unblockSendersAction
} from "@/app/(app)/mail/actions";

/** How long the search waits for typing to stop before it asks. */
const SEARCH_SETTLE_MS = 250;
/** Rows sent per import call, and the largest file read. */
const IMPORT_CHUNK = 1000;
const IMPORT_MAX_BYTES = 20 * 1024 * 1024;

/** A list as this screen holds it: what the server sent, and whether more is
 *  on its way. */
interface Listed {
    readonly items: readonly BlockedSender[];
    readonly total: number;
    readonly next: string | null;
}

const listKey = (accountId: string, query: string) =>
    `${accountId}\u0000${query.trim().toLowerCase()}`;

export function BlockedView({
    accounts,
    firstPages
}: {
    accounts: MailAccountView[];
    /** The first page of each mailbox's list, read with the screen. */
    firstPages: Record<string, BlockedPage>;
}) {
    const toast = useToast();
    const t = useTranslations("mailSettings");
    const [confirm, confirmDialog] = useConfirm();
    const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
    const account = accounts.find((one) => one.id === accountId) ?? accounts[0];

    const [query, setQuery] = useState("");
    const [settled, setSettled] = useState("");
    useEffect(() => {
        const timer = setTimeout(() => setSettled(query), SEARCH_SETTLE_MS);
        return () => clearTimeout(timer);
    }, [query]);

    // Every list asked for this visit, by mailbox and search.
    const [lists, setLists] = useState<Record<string, Listed>>(() =>
        Object.fromEntries(Object.entries(firstPages).map(([id, page]) => [listKey(id, ""), page]))
    );
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState("");
    const key = account ? listKey(account.id, settled) : "";
    const listed = lists[key];
    const asked = useRef(0);

    const load = useCallback(
        async (accountKey: string, search: string, after: string | null) => {
            const question = ++asked.current;
            setLoading(true);
            setFailed("");
            const answer = await listBlockedAction(accountKey, { query: search, after }).catch(
                () => ({
                    error: t("blocked.unreachable")
                })
            );
            if (question !== asked.current) return;
            setLoading(false);
            if (!("page" in answer) || !answer.page) {
                setFailed(refusalOf(answer) || t("blocked.unreachable"));
                return;
            }
            const page = answer.page;
            setLists((current) => {
                const at = listKey(accountKey, search);
                const before = after ? current[at] : undefined;
                return {
                    ...current,
                    [at]: {
                        items: [...(before?.items ?? []), ...page.items],
                        total: page.total,
                        next: page.next
                    }
                };
            });
        },
        [t]
    );

    // A mailbox or search not yet seen is asked for; one already held is shown
    // as it is and refreshed behind it.
    useEffect(() => {
        if (!account) return;
        void load(account.id, settled, null);
    }, [account, settled, load]);

    const [adding, setAdding] = useState(false);
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    useEffect(() => setSelected(new Set()), [key]);

    /** The rows of every held list of this mailbox, changed the same way. */
    const editLists = (accountKey: string, change: (listed: Listed) => Listed) =>
        setLists((current) =>
            Object.fromEntries(
                Object.entries(current).map(([at, value]) => [
                    at,
                    at.startsWith(`${accountKey}\u0000`) ? change(value) : value
                ])
            )
        );

    const unblock = async (ids: readonly string[], label: string) => {
        if (!account || ids.length === 0) return;
        const sure = await confirm({
            title:
                ids.length === 1
                    ? t("blocked.unblockOneTitle", { value: label })
                    : t("blocked.unblockManyTitle", { count: ids.length }),
            description: t("blocked.unblockBody"),
            confirmLabel: t("blocked.unblock")
        });
        if (!sure) return;
        const accountKey = account.id;
        const before = lists;
        const gone = new Set(ids);
        editLists(accountKey, (one) => ({
            ...one,
            items: one.items.filter((row) => !gone.has(row.id)),
            total: Math.max(0, one.total - one.items.filter((row) => gone.has(row.id)).length)
        }));
        setSelected(new Set());
        const answer = await unblockSendersAction(accountKey, [...ids]).catch(() => ({
            error: t("blocked.unreachable")
        }));
        const said = refusalOf(answer);
        if (said) {
            setLists(before);
            toast.show({ title: said });
            return;
        }
        toast.show({
            title:
                ids.length === 1
                    ? t("blocked.unblocked", { address: label })
                    : t("blocked.unblockedMany", { count: ids.length })
        });
    };

    if (!account) {
        return (
            <EmptyState
                icon={<Ban className="size-5 shrink-0" aria-hidden />}
                title={t("blocked.noMailboxTitle")}
                description={t("blocked.noMailboxBody")}
            />
        );
    }

    const items = listed?.items ?? [];
    const allSelected = items.length > 0 && items.every((row) => selected.has(row.id));
    const someSelected = selected.size > 0;

    return (
        <div className="flex min-w-0 flex-col gap-4">
            {confirmDialog}
            <AccountPicker accounts={accounts} value={account.id} onChange={setAccountId} />
            <p className={cn(settingType.hint)}>{t("blocked.explain")}</p>

            <AddBlock
                open={adding}
                onOpenChange={setAdding}
                accountId={account.id}
                onAdded={(row) =>
                    editLists(account.id, (one) =>
                        one.items.some((held) => held.id === row.id)
                            ? one
                            : { ...one, items: [row, ...one.items], total: one.total + 1 }
                    )
                }
            />

            <section className="flex min-w-0 flex-col gap-2" aria-labelledby="blocked-title">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h2 id="blocked-title" className={cn(settingType.title, "font-medium")}>
                        {t("blocked.title")}
                    </h2>
                    <span className={cn(settingType.hint, "tabular-nums")} aria-live="polite">
                        {listed ? t("blocked.count", { count: listed.total }) : ""}
                    </span>
                    <div className="ms-auto flex flex-wrap items-center gap-2">
                        <Button size="sm" onClick={() => setAdding(true)}>
                            <Plus className="size-4 shrink-0" aria-hidden />
                            {t("blocked.addLabel")}
                        </Button>
                        <ImportBlocked
                            accountId={account.id}
                            onDone={() => void load(account.id, settled, null)}
                        />
                        {/* A plain link: a router link would prefetch the download. */}
                        <a
                            href={`/api/mail/blocked?accountId=${encodeURIComponent(account.id)}`}
                            download
                            className={buttonVariants({ variant: "secondary", size: "sm" })}
                        >
                            <Download className="size-4 shrink-0" aria-hidden />
                            {t("blocked.export")}
                        </a>
                    </div>
                </div>

                <div className="relative min-w-0">
                    <Search
                        className="pointer-events-none absolute start-2.5 top-1/2 size-4 shrink-0 -translate-y-1/2 text-foreground-subtle"
                        aria-hidden
                    />
                    <Input
                        type="search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("blocked.searchPlaceholder")}
                        aria-label={t("blocked.search")}
                        maxLength={BLOCK_VALUE_MAX}
                        className="ps-8"
                    />
                </div>

                {items.length > 0 ? (
                    <div className="flex min-w-0 items-center gap-3 px-3">
                        <Checkbox
                            checked={allSelected}
                            indeterminate={someSelected && !allSelected}
                            onChange={() =>
                                setSelected(
                                    allSelected ? new Set() : new Set(items.map((row) => row.id))
                                )
                            }
                            aria-label={t("blocked.selectAll")}
                        />
                        {someSelected ? (
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => void unblock([...selected], "")}
                            >
                                {t("blocked.unblockSelected", { count: selected.size })}
                            </Button>
                        ) : (
                            <span className={settingType.hint}>{t("blocked.selectHint")}</span>
                        )}
                    </div>
                ) : null}

                {failed ? (
                    <p role="alert" className={cn(settingType.hint, "text-danger-ink")}>
                        {failed}{" "}
                        <button
                            type="button"
                            className="underline"
                            onClick={() => void load(account.id, settled, null)}
                        >
                            {t("blocked.retry")}
                        </button>
                    </p>
                ) : null}

                {!listed ? (
                    <div className="flex flex-col gap-2" aria-busy="true">
                        <Skeleton className="h-12 w-full" />
                        <Skeleton className="h-12 w-full" />
                        <Skeleton className="h-12 w-full" />
                    </div>
                ) : items.length === 0 ? (
                    <p className={settingType.hint}>
                        {settled.trim()
                            ? t("blocked.noMatches", { query: settled.trim() })
                            : t("blocked.empty")}
                    </p>
                ) : (
                    <ul className="divide-y divide-border rounded-md border border-border">
                        {items.map((one) => (
                            <BlockedRow
                                key={one.id}
                                one={one}
                                checked={selected.has(one.id)}
                                onCheck={(on) =>
                                    setSelected((current) => {
                                        const next = new Set(current);
                                        if (on) next.add(one.id);
                                        else next.delete(one.id);
                                        return next;
                                    })
                                }
                                onUnblock={() => void unblock([one.id], one.value)}
                            />
                        ))}
                    </ul>
                )}

                {listed?.next ? (
                    <MoreRows
                        loading={loading}
                        onMore={() => {
                            if (!loading) void load(account.id, settled, listed.next);
                        }}
                    />
                ) : null}
            </section>
        </div>
    );
}

function BlockedRow({
    one,
    checked,
    onCheck,
    onUnblock
}: {
    one: BlockedSender;
    checked: boolean;
    onCheck: (on: boolean) => void;
    onUnblock: () => void;
}) {
    const t = useTranslations("mailSettings");
    return (
        <li className="flex min-w-0 items-center gap-3 px-3 py-2">
            {/* The face is the box, as in the inbox. */}
            <PickFace
                face={
                    one.kind === "domain" ? (
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted">
                            <Globe className="size-4 shrink-0 text-foreground-subtle" aria-hidden />
                        </span>
                    ) : (
                        <SenderFace name={one.name} address={one.value} size={28} className="shrink-0" />
                    )
                }
                picked={checked}
                label={t("blocked.selectOne", { value: one.value })}
                onToggle={() => onCheck(!checked)}
            />
            <span className="min-w-0 flex-1">
                <span className={cn(settingType.body, "block truncate")} title={one.value}>
                    {one.name ? `${one.name} ` : ""}
                    <span className={one.name ? "text-muted-foreground" : undefined}>
                        {one.kind === "domain"
                            ? t("blocked.domainValue", { domain: one.value })
                            : one.value}
                    </span>
                </span>
                <span className={cn(settingType.hint, "block truncate")}>
                    {one.as === "junk" ? t("blocked.toSpam") : t("blocked.toTrash")}
                    {t("blocked.caught", { count: one.caught })}
                </span>
            </span>
            <Button variant="secondary" size="sm" onClick={onUnblock}>
                {t("blocked.unblock")}
            </Button>
        </li>
    );
}

/** The next page, asked for when the end of the list scrolls into view - with
 *  a button for whoever does not scroll. */
function MoreRows({ loading, onMore }: { loading: boolean; onMore: () => void }) {
    const t = useTranslations("mailSettings");
    const sentinel = useRef<HTMLDivElement>(null);
    const more = useRef(onMore);
    more.current = onMore;
    useEffect(() => {
        const node = sentinel.current;
        if (!node || typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) more.current();
        });
        observer.observe(node);
        return () => observer.disconnect();
    }, []);
    return (
        <div ref={sentinel} className="flex justify-center">
            <Button variant="ghost" size="sm" disabled={loading} onClick={onMore}>
                {loading ? t("blocked.loading") : t("blocked.more")}
            </Button>
        </div>
    );
}

/** Block an address or a whole domain by typing it, in a dialog opened from
 *  the list's header. */
function AddBlock({
    open,
    onOpenChange,
    accountId,
    onAdded
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    accountId: string;
    onAdded: (row: BlockedSender) => void;
}) {
    const t = useTranslations("mailSettings");
    const toast = useToast();
    const [value, setValue] = useState("");
    const [as, setAs] = useState<BlockAction>("trash");
    const [pending, setPending] = useState(false);
    const parsed = useMemo(() => blockValueOf(value), [value]);
    // Empty is unfinished, not wrong: the complaint waits for something typed.
    const invalid = value.trim() !== "" && parsed === null;
    // A new block starts empty every time the dialog opens.
    useResetOnOpen(open, () => {
        setValue("");
        setAs("trash");
    });

    const submit = async () => {
        if (!parsed || pending) return;
        setPending(true);
        const answer = await blockSenderAction(accountId, { value: parsed.value, as }).catch(
            () => ({
                error: t("blocked.unreachable")
            })
        );
        setPending(false);
        const said = refusalOf(answer);
        if (said) {
            toast.show({ title: said });
            return;
        }
        if ("blocked" in answer && answer.blocked) onAdded(answer.blocked);
        toast.show({ title: t("blocked.added", { value: parsed.value }) });
        onOpenChange(false);
    };

    return (
        <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("blocked.addLabel")}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <label className="flex min-w-0 flex-col gap-1">
                        <span className={settingType.hint}>
                            {t("blocked.valueLabel")} <span aria-hidden>*</span>
                        </span>
                        <Input
                            value={value}
                            autoFocus
                            onChange={(event) => setValue(event.target.value)}
                            placeholder={t("blocked.addPlaceholder")}
                            maxLength={BLOCK_VALUE_MAX}
                            aria-invalid={invalid || undefined}
                            aria-describedby={invalid ? "block-value-error" : undefined}
                        />
                    </label>
                    {invalid ? (
                        <p id="block-value-error" className={settingType.error}>
                            {t("blocked.notBlockable")}
                        </p>
                    ) : null}
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className={settingType.hint}>{t("blocked.actionLabel")}</span>
                        <Select
                            value={as}
                            onValueChange={(next) => setAs(next === "junk" ? "junk" : "trash")}
                            aria-label={t("blocked.actionLabel")}
                            options={[
                                { value: "trash", label: t("blocked.toTrash") },
                                { value: "junk", label: t("blocked.toSpam") }
                            ]}
                        />
                    </div>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button
                            type="button"
                            variant="ghost"
                            disabled={pending}
                            onClick={() => onOpenChange(false)}
                        >
                            {t("blocked.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            disabled={pending}
                            aria-disabled={!parsed || pending}
                            aria-busy={pending}
                        >
                            {t("blocked.add")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** Read a CSV of addresses and domains - the export's own columns, or just one
 *  value per line - and add them a batch at a time. */
function ImportBlocked({ accountId, onDone }: { accountId: string; onDone: () => void }) {
    const t = useTranslations("mailSettings");
    const toast = useToast();
    const [chooseFiles, chooser] = useChooseFiles();
    const [pending, setPending] = useState(false);

    const read = async (file: File) => {
        if (file.size > IMPORT_MAX_BYTES) {
            toast.show({ title: t("blocked.importTooBig") });
            return;
        }
        setPending(true);
        try {
            const rows = parseCsv(await file.text())
                .filter(
                    (row, index) =>
                        !(
                            index === 0 &&
                            /^(value|address|email|domain)$/i.test(row[0]?.trim() ?? "")
                        )
                )
                .map((row) => ({
                    value: (row[0] ?? "").slice(0, BLOCK_VALUE_MAX * 2),
                    name: (row[1] ?? "").slice(0, 200),
                    as: row[2]?.trim().toLowerCase() === "junk" ? "junk" : "trash"
                }));
            let added = 0;
            for (let start = 0; start < rows.length; start += IMPORT_CHUNK) {
                const answer = await importBlockedAction(
                    accountId,
                    rows.slice(start, start + IMPORT_CHUNK)
                );
                const said = refusalOf(answer);
                if (said) {
                    toast.show({ title: said });
                    break;
                }
                if ("added" in answer) added += answer.added ?? 0;
            }
            toast.show({ title: t("blocked.imported", { added, skipped: rows.length - added }) });
            onDone();
        } catch {
            toast.show({ title: t("blocked.importFailed") });
        } finally {
            setPending(false);
        }
    };

    return (
        <>
            {chooser}
            <Button
                variant="secondary"
                size="sm"
                disabled={pending}
                onClick={() =>
                    void chooseFiles({
                        accept: ".csv,.txt,text/csv,text/plain",
                        title: t("blocked.import"),
                        onFailed: (message) => toast.show({ title: message })
                    }).then(([file]) => {
                        if (file) void read(file);
                    })
                }
            >
                <Upload className="size-4 shrink-0" aria-hidden />
                {pending ? t("blocked.importing") : t("blocked.import")}
            </Button>
        </>
    );
}
