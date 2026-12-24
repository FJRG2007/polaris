"use client";

/**
 * The vault on a phone: a list screen, an item screen with a back header, and
 * sheets for everything a right click or a row of icons does on a computer.
 *
 * Only the screens live here. Reading, decrypting, copying and writing stay in
 * `vault-app.tsx`, which hands this what to draw, so the two layouts cannot
 * disagree about what an action does.
 */

import Link from "next/link";
import { ItemIcon } from "./item-icon";
import { cipherTypeLabel } from "./vault-labels";
import { useLongPress } from "../chat/long-press";
import { SHEET_ROW, SheetGroup } from "@/components/sheet-rows";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { itemKind, ITEM_KINDS, type VaultItem } from "./vault-model";
import { useVirtualizer, defaultRangeExtractor, type Range } from "@tanstack/react-virtual";
import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { ArrowLeft, Ellipsis, FolderCog, Lock, MonitorSmartphone, Plus, Search, Star } from "lucide-react";
import {
    Button,
    cn,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    shellScroller,
    Skeleton
} from "@polaris/ui";

/** One thing that can be done with an item, drawn by the desktop menu and the phone sheet. */
export interface VaultAction {
    readonly id: string;
    /** Actions of one group sit together; a rule is drawn between groups. */
    readonly group: string;
    readonly label: string;
    readonly icon: ComponentType<{ className?: string }>;
    readonly disabled?: boolean;
    readonly danger?: boolean;
    /** The keyboard shortcut id the desktop menu prints. */
    readonly shortcut?: string;
    /** An address to open instead of running something. */
    readonly href?: string;
    readonly run?: () => void;
}

/** Heights the sticky search block and the rows are laid out by. */
const PINNED_PX = 104;
const HEADER_PX = 32;
const ROW_PX = 64;

export type PhoneRow =
    | { readonly kind: "header"; readonly id: string; readonly label: string }
    | { readonly kind: "item"; readonly id: string; readonly item: VaultItem };

/** The list with its headings: favorites first, then the rest by first letter. */
export function phoneRows(items: readonly VaultItem[], favoritesLabel: string): PhoneRow[] {
    const groups = new Map<string, VaultItem[]>();
    const favorites = items.filter((item) => item.favorite && !item.deleted);
    if (favorites.length > 0) groups.set(favoritesLabel, favorites);
    for (const item of items) {
        if (item.favorite && !item.deleted) continue;
        const first = item.name.trim().charAt(0).toLocaleUpperCase();
        const letter = /\p{L}/u.test(first) ? first : "#";
        const group = groups.get(letter);
        if (group) group.push(item);
        else groups.set(letter, [item]);
    }
    return [...groups].flatMap(([label, group]): PhoneRow[] => [
        { kind: "header", id: `header:${label}`, label },
        ...group.map((item): PhoneRow => ({ kind: "item", id: item.id, item }))
    ]);
}

function PhoneItemRow({
    item,
    detail,
    logos,
    onOpen,
    onActions
}: {
    item: VaultItem;
    detail: string;
    logos: boolean;
    onOpen: () => void;
    onActions: () => void;
}) {
    const t = useTranslations("vault");
    const hold = useLongPress(onActions);
    const name = item.name || t("labels.untitled");
    return (
        <div className="flex h-16 min-w-0 items-center gap-1">
            <button
                type="button"
                {...hold}
                onClick={onOpen}
                className="flex h-full min-w-0 flex-1 select-none items-center gap-3 rounded-lg px-1 text-start active:bg-muted [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none]"
            >
                <ItemIcon item={item} logos={logos} />
                <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[0.9375rem] font-medium" title={name}>{name}</span>
                    <span className="truncate text-xs text-muted-foreground" title={detail}>{detail}</span>
                </span>
                {item.favorite ? (
                    <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-400" />
                ) : null}
            </button>
            <Button
                size="icon"
                variant="ghost"
                className="size-11 shrink-0"
                aria-label={t("phone.actionsFor", { name })}
                onClick={onActions}
            >
                <Ellipsis className="size-5" />
            </Button>
        </div>
    );
}

export function PhoneVaultList({
    visible,
    total,
    loading,
    query,
    onQuery,
    filter,
    filters,
    onFilter,
    logos,
    detailOf,
    onOpen,
    actionsOf,
    onNew,
    onLock,
    onFolders
}: {
    visible: readonly VaultItem[];
    /** How many items the vault holds at all, which tells empty from no match. */
    total: number;
    loading: boolean;
    query: string;
    onQuery: (query: string) => void;
    filter: string;
    filters: ReadonlyArray<{ value: string; label: string }>;
    onFilter: (value: string) => void;
    logos: boolean;
    detailOf: (item: VaultItem) => string;
    onOpen: (item: VaultItem) => void;
    actionsOf: (item: VaultItem) => VaultAction[];
    onNew: (type: number) => void;
    onLock: () => void;
    onFolders: () => void;
}) {
    const t = useTranslations("vault");
    const [adding, setAdding] = useState(false);
    const [menu, setMenu] = useState(false);
    const [actingOn, setActingOn] = useState<VaultItem | null>(null);
    const [list, setList] = useState<HTMLDivElement | null>(null);
    const rows = phoneRows(visible, t("app.filters.favorites"));

    // The heading of the section at the top stays drawn so it can stick there.
    const sticky = useRef(0);
    const extract = useCallback(
        (range: Range) => {
            let at = range.startIndex;
            while (at > 0 && rows[at]?.kind !== "header") at--;
            sticky.current = at;
            return [...new Set([at, ...defaultRangeExtractor(range)])].sort((a, b) => a - b);
        },
        [rows]
    );
    const virtualizer = useVirtualizer({
        count: rows.length,
        getScrollElement: () => (list ? shellScroller(list) : null),
        estimateSize: (index) => (rows[index]?.kind === "header" ? HEADER_PX : ROW_PX),
        getItemKey: (index) => rows[index]!.id,
        rangeExtractor: extract,
        overscan: 8,
        scrollMargin: list?.offsetTop ?? 0,
        initialRect: { width: 390, height: 800 }
    });

    return (
        <div className="flex min-w-0 flex-col" data-vault-phone="list">
            <div className="sticky -top-3 z-20 -mx-3 -mt-3 flex flex-col gap-2 bg-background px-3 pb-2 pt-3">
                <h1 className="sr-only">{t("app.title")}</h1>
                <div className="flex min-w-0 items-center gap-2">
                    <div className="relative min-w-0 flex-1">
                        <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            type="search"
                            value={query}
                            onChange={(event) => onQuery(event.target.value)}
                            placeholder={t("app.search")}
                            aria-label={t("app.search")}
                            className="h-11 ps-9 text-base"
                        />
                    </div>
                    <Button
                        size="icon"
                        variant="secondary"
                        className="size-11 shrink-0"
                        aria-label={t("app.lock")}
                        onClick={onLock}
                    >
                        <Lock className="size-5" />
                    </Button>
                    <Button
                        size="icon"
                        variant="ghost"
                        className="size-11 shrink-0"
                        aria-label={t("phone.more")}
                        onClick={() => setMenu(true)}
                    >
                        <Ellipsis className="size-5" />
                    </Button>
                </div>
                <div
                    role="group"
                    aria-label={t("app.show")}
                    className="-mx-3 flex gap-2 overflow-x-auto px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                    {filters.map((chip) => (
                        <button
                            key={chip.value}
                            type="button"
                            aria-pressed={filter === chip.value}
                            onClick={() => onFilter(chip.value)}
                            className={cn(
                                "min-h-11 max-w-[60vw] shrink-0 truncate rounded-full border px-4 text-sm",
                                filter === chip.value
                                    ? "border-primary bg-primary/10 text-primary"
                                    : "border-border text-muted-foreground"
                            )}
                        >
                            {chip.label}
                        </button>
                    ))}
                </div>
            </div>

            {loading && total === 0 ? (
                <div aria-busy="true" aria-label={t("app.opening")} className="flex flex-col">
                    {Array.from({ length: 6 }, (_, at) => (
                        <div key={at} className="flex h-16 items-center gap-3 px-1">
                            <Skeleton className="size-9 rounded-lg" />
                            <div className="flex flex-1 flex-col gap-2">
                                <Skeleton className="h-3.5 w-2/3" />
                                <Skeleton className="h-3 w-1/3" />
                            </div>
                        </div>
                    ))}
                </div>
            ) : rows.length === 0 ? (
                <p className="p-8 text-center text-sm text-muted-foreground">
                    {total === 0 ? t("app.empty") : t("app.noMatch")}
                </p>
            ) : (
                // The space under the last row is what the floating button covers.
                <div className="pb-24">
                    <div ref={setList} className="relative" style={{ height: virtualizer.getTotalSize() }}>
                        {virtualizer.getVirtualItems().map((virtual) => {
                            const row = rows[virtual.index]!;
                            const stuck = virtual.index === sticky.current;
                            return (
                                <div
                                    key={virtual.key}
                                    className={cn("inset-x-0", stuck ? "sticky z-10" : "absolute top-0")}
                                    style={{
                                        height: virtual.size,
                                        ...(stuck
                                            ? { top: PINNED_PX }
                                            : {
                                                  transform: `translateY(${virtual.start - virtualizer.options.scrollMargin}px)`
                                              })
                                    }}
                                >
                                    {row.kind === "header" ? (
                                        <h2 className="flex h-8 items-center truncate bg-background px-1 text-xs font-medium uppercase text-muted-foreground">
                                            {row.label}
                                        </h2>
                                    ) : (
                                        <PhoneItemRow
                                            item={row.item}
                                            logos={logos}
                                            detail={detailOf(row.item)}
                                            onOpen={() => onOpen(row.item)}
                                            onActions={() => setActingOn(row.item)}
                                        />
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            <Button
                className="fixed bottom-[calc(var(--bottom-bar-height,0px)+var(--safe-bottom)+1rem)] end-[calc(1rem+var(--safe-end))] z-30 size-14 rounded-full p-0 shadow-modal"
                aria-label={t("app.newItem")}
                onClick={() => setAdding(true)}
            >
                <Plus className="size-6" />
            </Button>

            <Dialog open={adding} onOpenChange={setAdding}>
                <DialogContent aria-describedby={undefined}>
                    <DialogHeader>
                        <DialogTitle>{t("app.newItem")}</DialogTitle>
                    </DialogHeader>
                    <SheetGroup>
                        {ITEM_KINDS.map((type) => (
                            <button
                                key={type}
                                type="button"
                                className={SHEET_ROW}
                                onClick={() => {
                                    setAdding(false);
                                    onNew(type);
                                }}
                            >
                                <span className="min-w-0 flex-1 truncate">{cipherTypeLabel(t, type)}</span>
                            </button>
                        ))}
                    </SheetGroup>
                </DialogContent>
            </Dialog>

            <Dialog open={menu} onOpenChange={setMenu}>
                <DialogContent aria-describedby={undefined}>
                    <DialogHeader>
                        <DialogTitle>{t("app.title")}</DialogTitle>
                    </DialogHeader>
                    <SheetGroup>
                        <button
                            type="button"
                            className={SHEET_ROW}
                            onClick={() => {
                                setMenu(false);
                                onFolders();
                            }}
                        >
                            <FolderCog className="size-4 shrink-0" />
                            <span className="min-w-0 flex-1 truncate">{t("app.manageFolders")}</span>
                        </button>
                        <Link href="/vault/clients" className={SHEET_ROW}>
                            <MonitorSmartphone className="size-4 shrink-0" />
                            <span className="min-w-0 flex-1 truncate">{t("app.connectApp")}</span>
                        </Link>
                    </SheetGroup>
                </DialogContent>
            </Dialog>

            <PhoneActionSheet
                title={actingOn ? actingOn.name || t("labels.untitled") : ""}
                actions={actingOn ? actionsOf(actingOn) : null}
                onClose={() => setActingOn(null)}
            />
        </div>
    );
}

/** A bottom sheet of actions. Each runs inside the tap, which a copy on iOS needs. */
export function PhoneActionSheet({
    title,
    actions,
    onClose
}: {
    title: string;
    actions: VaultAction[] | null;
    onClose: () => void;
}) {
    const groups = [...new Set((actions ?? []).map((action) => action.group))];
    return (
        <Dialog open={actions !== null} onOpenChange={(open) => !open && onClose()}>
            <DialogContent aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle className="truncate">{title}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    {groups.map((group) => (
                        <SheetGroup key={group}>
                            {actions!
                                .filter((action) => action.group === group)
                                .map((action) => {
                                    const Icon = action.icon;
                                    const body = (
                                        <>
                                            <Icon className="size-4 shrink-0" />
                                            <span className="min-w-0 flex-1 truncate" title={action.label}>{action.label}</span>
                                        </>
                                    );
                                    return action.href ? (
                                        <a
                                            key={action.id}
                                            href={action.href}
                                            target="_blank"
                                            rel="noreferrer noopener"
                                            className={SHEET_ROW}
                                            onClick={onClose}
                                        >
                                            {body}
                                        </a>
                                    ) : (
                                        <button
                                            key={action.id}
                                            type="button"
                                            disabled={action.disabled}
                                            className={cn(
                                                SHEET_ROW,
                                                "disabled:opacity-50",
                                                action.danger && "text-danger"
                                            )}
                                            onClick={() => {
                                                action.run?.();
                                                onClose();
                                            }}
                                        >
                                            {body}
                                        </button>
                                    );
                                })}
                        </SheetGroup>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** The item screen: a back header that stays put over what the item holds. */
export function PhoneItemScreen({
    item,
    logos,
    detail,
    badges,
    onBack,
    onEdit,
    onFavorite,
    actions,
    children
}: {
    item: VaultItem;
    logos: boolean;
    detail: string;
    badges: ReactNode;
    onBack: () => void;
    onEdit: () => void;
    onFavorite: () => void;
    actions: VaultAction[];
    children: ReactNode;
}) {
    const t = useTranslations("vault");
    const [menu, setMenu] = useState(false);
    const [root, setRoot] = useState<HTMLDivElement | null>(null);
    const name = item.name || t("labels.untitled");

    useEffect(() => {
        if (root) shellScroller(root)?.scrollTo?.({ top: 0 });
    }, [root, item.id]);

    return (
        <div ref={setRoot} className="flex min-w-0 flex-col gap-4" data-vault-phone="item">
            <div className="sticky -top-3 z-20 -mx-3 -mt-3 flex min-w-0 items-center gap-1 border-b border-border bg-background px-1 py-2">
                <Button
                    size="icon"
                    variant="ghost"
                    className="size-11 shrink-0"
                    aria-label={t("phone.back")}
                    onClick={onBack}
                >
                    <ArrowLeft className="size-5 rtl:rotate-180" />
                </Button>
                <span className="min-w-0 flex-1 truncate text-base font-medium" title={name}>{name}</span>
                <Button
                    size="icon"
                    variant="ghost"
                    className="size-11 shrink-0"
                    aria-label={
                        item.favorite ? t("app.unstarNamed", { name }) : t("app.starNamed", { name })
                    }
                    onClick={onFavorite}
                >
                    <Star className={cn("size-5", item.favorite && "fill-amber-400 text-amber-400")} />
                </Button>
                <Button variant="ghost" className="min-h-11 shrink-0" onClick={onEdit}>
                    {t("app.edit")}
                </Button>
                <Button
                    size="icon"
                    variant="ghost"
                    className="size-11 shrink-0"
                    aria-label={t("phone.actionsFor", { name })}
                    onClick={() => setMenu(true)}
                >
                    <Ellipsis className="size-5" />
                </Button>
            </div>
            <div className="flex min-w-0 flex-col items-center gap-2 text-center">
                <ItemIcon item={item} logos={logos} size="header" />
                <h2 className="max-w-full break-words text-xl font-semibold">{name}</h2>
                <p className="max-w-full truncate text-sm text-muted-foreground">
                    {detail || cipherTypeLabel(t, itemKind(item))}
                </p>
                <div className="flex flex-wrap justify-center gap-1">{badges}</div>
            </div>
            {/* Every control drawn by the shared pieces is a finger's size here. */}
            <div className="flex min-w-0 flex-col gap-5 pb-6 [&_button]:min-h-11 [&_button]:min-w-11">
                {children}
            </div>
            <PhoneActionSheet title={name} actions={menu ? actions : null} onClose={() => setMenu(false)} />
        </div>
    );
}
