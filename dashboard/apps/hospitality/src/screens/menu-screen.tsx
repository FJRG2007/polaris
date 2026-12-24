"use client";

/**
 * The menu: categories and products of the shared menu, as the chosen venue
 * sells them. A waiter sees it and can mark a product sold out; a manager also
 * adds, edits, imports, exports and changes prices in bulk.
 *
 * Two densities from one flag (`useHospitalityMode`): the standard Polaris
 * look, and a basic one with big targets for a tablet at the bar. Same data
 * and the same actions in both.
 */

import { DIRECT_ROUTE, defaultRoute, type StationChoice } from "../model/stations";
import { MAX_PREP_MINUTES } from "../model/fire-by-prep";
import { ProductCardsSkeleton } from "./skeleton-shapes";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
    ArrowRightLeft,
    ArrowUpDown,
    BadgePercent,
    CopyCheck,
    Ban,
    Check,
    Clock,
    Copy,
    FolderInput,
    Square,
    SquareCheck,
    Landmark,
    Layers,
    ListChecks,
    MoreHorizontal,
    Pencil,
    Percent,
    Plus,
    Printer,
    Trash2,
    Upload
} from "lucide-react";
import {
    Button,
    Checkbox,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    EmptyState,
    FloatingSaveBar,
    Input,
    PageHeader,
    Select,
    Textarea,
    cn,
    settingType,
    useToast
} from "@polaris/ui";
import {
    deleteCategoryAction,
    deleteProductAction,
    duplicateProductAction,
    exportCatalogAction,
    readMenuAction,
    readOptionAreasAction,
    saveCategoryAction,
    saveProductAction,
    setAvailabilityAction
} from "../actions/catalog";
import { PictureField } from "./picture-field";
import { TranslationsField } from "./translations-field";
import type { MenuTranslations } from "../model/menu-translations";
import { VenueSettingsDialog } from "./venue-settings";
import { SetupStart } from "./states";
import { TAX_CLASSES, type TaxRates } from "../model/tax-presets";
import { parsePrice } from "../model/catalog-csv";
import { csvToXlsx } from "../model/catalog-xlsx";
import { findDuplicates } from "../model/duplicates";
import { searchProducts } from "../model/product-search";
import { Highlight, NoMatch, ProductSearch } from "./product-search";
import { BulkPriceDialog, DuplicateCompare, ImportDialog, toMenuProducts } from "./catalog-dialogs";
import {
    CATEGORY_COLORS,
    CATEGORY_ICONS,
    type CategoryIcon as CategoryIconName
} from "../model/schemas";
import type { Allergen } from "../model/allergens";
import { AllergenIcons, AllergenPicker } from "./allergen-icons";
import { useHospitalityLive, useHospitalityMode } from "./live-client";
import type { CategoryView, MenuView, ModifierSetView, ProductView } from "../lib/catalog";
import { useHospitalityFormat } from "./format";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { PricingDialog } from "./pricing-panel";
import { ScheduleField, scheduleText } from "./schedule-field";
import { CategoryIcon } from "./category-icon";
import { BulkEditDialog, type BulkEditMode, type BulkPatch } from "./bulk-edit-dialog";
import {
    DuplicatesDialog,
    MenuTransferDialog,
    VenueCopyDialog,
    useDuplicateGroups
} from "./catalog-tools";
import { setScheduleAction } from "../actions/pricing";
import type { Schedule } from "../model/availability";
import { TOUCH } from "./touch";
import { ExportSubmenu, type ExportFormat } from "./export-menu";
import { SWATCH, TILE_TINT, categoryColor } from "./swatch";
import { ModifierEditor } from "./modifier-editor";
import { RecipeField } from "./stock-recipes";
import { checkDrafts, toDrafts, toGroups, type GroupDraft } from "../model/modifier-draft";
import { SetMenuEditor } from "./set-menu-editor";
import { useProductExtras } from "./product-extras";
import { ArrangeDialog } from "./arrange-dialog";
import {
    checkSetDrafts,
    setMenusOffering,
    toSetDrafts,
    toSetMenu,
    type SetCourseDraft
} from "../model/set-menus";

const TAX_RATES = [0, 400, 1000, 2100];

/** Cents in the venue's currency, written the way the reader's display preferences say. */
export function useMoney(currency: string) {
    const format = useHospitalityFormat();
    return useMemo(() => (cents: number) => format.money(cents, currency), [format, currency]);
}

/** What an optimistic delete took out of a list, with where each one was, to put back if the server refuses. */
type Removed<T> = ReadonlyArray<{ readonly item: T; readonly index: number }>;

function removedFrom<T>(list: readonly T[], gone: (item: T) => boolean): Removed<T> {
    return list.flatMap((item, index) => (gone(item) ? [{ item, index }] : []));
}

/** The list with `removed` back where it was; one that came back meanwhile (a reload) is not added twice. */
function putBack<T extends { readonly id: string }>(list: readonly T[], removed: Removed<T>): T[] {
    const next = [...list];
    for (const { item, index } of removed) {
        if (!next.some((x) => x.id === item.id)) next.splice(Math.min(index, next.length), 0, item);
    }
    return next;
}

function download(name: string, content: string | Uint8Array) {
    const type =
        typeof content === "string"
            ? "text/csv;charset=utf-8"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const url = URL.createObjectURL(new Blob([content as BlobPart], { type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function HospitalityScreen({ manager }: { manager: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [mode] = useHospitalityMode();
    // The venue is picked in the app bar (BUG-0194); a new pick draws this screen afresh.
    const [venueId] = useState<string | null>(() => chosenVenue());
    const [menu, setMenu] = useState<MenuView | null>(() => readCache<MenuView>("menu"));
    const [failed, setFailed] = useState<string | null>(null);
    const [category, setCategory] = useState<string | null>(null);
    const [editing, setEditing] = useState<ProductView | "new" | "newSet" | null>(null);
    const [editingCategory, setEditingCategory] = useState<CategoryView | "new" | null>(null);
    /** The delete asked from an editor, waiting on its confirmation (the editor is closed: one dialog at a time). */
    const [deleting, setDeleting] = useState<
        { product: ProductView } | { category: CategoryView } | null
    >(null);
    const [pricing, setPricing] = useState(false);
    /** Areas, offers and charges: a manager's, and out of the way until opened. */
    const [offers, setOffers] = useState(false);
    const [importing, setImporting] = useState(false);
    /** The categories and products being put in an order of the manager's own. */
    const [arranging, setArranging] = useState(false);
    const [query, setQuery] = useState("");
    /** Products picked for one change to all of them; null when the menu is not being picked from. */
    const [picked, setPicked] = useState<Set<string> | null>(null);
    const [bulk, setBulk] = useState<BulkEditMode | "prices" | null>(null);
    const [tool, setTool] = useState<"duplicates" | "copy" | "transfer" | null>(null);
    const duplicates = useDuplicateGroups(manager ? menu : null).groups.length;
    const togglePick = (id: string) =>
        setPicked((set) => {
            const next = new Set(set ?? []);
            if (!next.delete(id)) next.add(id);
            return next;
        });
    /** Picks every listed product of a section, or lets them all go when every one is already picked. */
    const toggleSection = (ids: readonly string[]) =>
        setPicked((set) => {
            const next = new Set(set ?? []);
            const all = ids.every((id) => next.has(id));
            for (const id of ids)
                if (all) next.delete(id);
                else next.add(id);
            return next;
        });
    /** Shows a bulk change on the menu at once; the returned function puts the products back as they were. */
    const applyOptimistic = (
        ids: readonly string[],
        patch: BulkPatch | ((product: ProductView) => BulkPatch)
    ) => {
        const touched = new Set(ids);
        const old = new Map(
            (menu?.products ?? []).filter((p) => touched.has(p.id)).map((p) => [p.id, p])
        );
        setMenu(
            (m) =>
                m && {
                    ...m,
                    products: m.products.map((p) =>
                        touched.has(p.id)
                            ? { ...p, ...(typeof patch === "function" ? patch(p) : patch) }
                            : p
                    )
                }
        );
        return () => {
            setMenu((m) => m && { ...m, products: m.products.map((p) => old.get(p.id) ?? p) });
        };
    };

    const load = useCallback(() => {
        unwrap(() => readMenuAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => {
                setMenu(answer.menu);
                setFailed(null);
                writeCache("menu", answer.menu);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [venueId, t]);
    useEffect(load, [load]);
    useHospitalityLive(menu?.venueId ?? null, load);

    const venue = menu?.venues.find((v) => v.id === menu.venueId) ?? null;
    const money = useMoney(venue?.currency ?? "EUR");
    const [venueSettings, setVenueSettings] = useState(false);
    const basic = mode === "basic";
    const categories = menu?.categories ?? [];
    const nameOf = new Map(categories.map((c) => [c.id, c.name]));
    const searching = query.trim() !== "";
    const shown = searchProducts(
        (menu?.products ?? []).filter((p) => !category || p.categoryId === category),
        query,
        (id) => nameOf.get(id) ?? ""
    );
    // Under "All", the products stay under their category's heading, in the menu's order of categories.
    const categoryOf = new Map(categories.map((c) => [c.id, c]));
    const sections = category
        ? [{ id: category, name: null as string | null, products: shown }]
        : categories
              .map((c) => ({
                  id: c.id,
                  name: c.name as string | null,
                  products: shown.filter((p) => p.categoryId === c.id)
              }))
              .filter((section) => section.products.length > 0);

    const toggleAvailable = (product: ProductView) => {
        if (!menu?.venueId) return;
        const next = !product.available;
        // Optimistic: the card flips now and flips back if the server refuses.
        const flip = (available: boolean) =>
            setMenu(
                (m) =>
                    m && {
                        ...m,
                        products: m.products.map((p) =>
                            p.id === product.id ? { ...p, available } : p
                        )
                    }
            );
        flip(next);
        unwrap(
            () =>
                setAvailabilityAction({
                    productId: product.id,
                    venueId: menu.venueId,
                    available: next
                }),
            t("errors.saveFailed")
        ).catch((caught: Error) => {
            flip(!next);
            toast.show({ title: t("errors.saveFailed"), body: caught.message });
        });
    };

    /**
     * Optimistic: the product (or the category with its products) leaves the
     * screen now and comes back where it was if the server refuses, with the
     * reason it gave.
     */
    const remove = (what: { product: ProductView } | { category: CategoryView }) => {
        setDeleting(null);
        const productId = "product" in what ? what.product.id : null;
        const categoryId = "category" in what ? what.category.id : null;
        const gone = (p: ProductView) =>
            productId ? p.id === productId : p.categoryId === categoryId;
        const lostProducts = removedFrom(menu?.products ?? [], gone);
        const lostCategories = removedFrom(menu?.categories ?? [], (c) => c.id === categoryId);
        setMenu(
            (m) =>
                m && {
                    ...m,
                    products: m.products.filter((p) => !gone(p)),
                    categories: m.categories.filter((c) => c.id !== categoryId)
                }
        );
        if (categoryId && category === categoryId) setCategory(null);
        const call = productId
            ? () => deleteProductAction({ id: productId })
            : () => deleteCategoryAction({ id: categoryId, withProducts: lostProducts.length > 0 });
        unwrap(call, t("product.deleteFailed"))
            .then(load)
            .catch((caught: Error) => {
                setMenu(
                    (m) =>
                        m && {
                            ...m,
                            products: putBack(m.products, lostProducts),
                            categories: putBack(m.categories, lostCategories)
                        }
                );
                toast.show({ title: t("product.deleteFailed"), body: caught.message });
            });
    };

    /**
     * A product copied as a new one ("Name (copy)"), right after it; its editor
     * opens on the copy so what differs is changed at once.
     */
    const duplicate = (product: ProductView) => {
        setEditing(null);
        // A long name gives up its own end, never the "(copy)" that tells the two apart.
        const suffix = t("product.copyName", { name: "" }).length;
        const name = t("product.copyName", {
            name: product.name.slice(0, Math.max(1, 120 - suffix)).trim()
        });
        unwrap(() => duplicateProductAction({ id: product.id, name }), t("errors.saveFailed"))
            .then(async (made) => {
                const answer = await unwrap(
                    () => readMenuAction({ venueId }),
                    t("errors.loadFailed")
                );
                setMenu(answer.menu);
                writeCache("menu", answer.menu);
                toast.show({ title: t("product.duplicated", { name: product.name }) });
                const copy = answer.menu.products.find((p) => p.id === made.id);
                if (copy) setEditing(copy);
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );
    };

    const exportCatalog = (format: ExportFormat) =>
        unwrap(() => exportCatalogAction(), t("errors.loadFailed"))
            .then(async (answer) =>
                format === "csv"
                    ? download(t("menu.exportFile"), answer.csv)
                    : download(t("menu.exportXlsx"), await csvToXlsx(answer.csv, t("tabs.menu")))
            )
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );

    return (
        <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
            <PageHeader
                title={t("menu.title")}
                description={venue?.name}
                actions={
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {manager && menu && menu.venues.length > 0 ? (
                            // With no category yet a product has nowhere to go: the button opens the category first instead of sitting disabled.
                            <Button
                                className={TOUCH}
                                data-primary-action
                                onClick={() =>
                                    menu.categories.length
                                        ? setEditing("new")
                                        : setEditingCategory("new")
                                }
                            >
                                <Plus aria-hidden /> {t("menu.newProduct")}
                            </Button>
                        ) : null}
                        {manager && menu && menu.categories.length > 0 ? (
                            <Button
                                className={TOUCH}
                                variant="outline"
                                onClick={() => setEditing("newSet")}
                            >
                                <ListChecks aria-hidden /> {t("setMenu.new")}
                            </Button>
                        ) : null}
                        {manager && menu && menu.venues.length > 0 ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button
                                        className={TOUCH}
                                        variant="outline"
                                        size="icon"
                                        aria-label={t("menu.moreActions")}
                                    >
                                        <MoreHorizontal aria-hidden />
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="min-w-56">
                                    {venue ? (
                                        <DropdownMenuItem onSelect={() => setVenueSettings(true)}>
                                            <Landmark aria-hidden /> {t("venue.settings")}
                                        </DropdownMenuItem>
                                    ) : null}
                                    {menu.products.length > 0 ? (
                                        <DropdownMenuItem onSelect={() => setPicked(new Set())}>
                                            <SquareCheck aria-hidden /> {t("bulkEdit.select")}
                                        </DropdownMenuItem>
                                    ) : null}
                                    <DropdownMenuItem onSelect={() => setPricing(true)}>
                                        <Percent aria-hidden /> {t("menu.prices")}
                                    </DropdownMenuItem>
                                    {venue ? (
                                        <DropdownMenuItem onSelect={() => setOffers(true)}>
                                            <BadgePercent aria-hidden /> {t("pricing.open")}
                                        </DropdownMenuItem>
                                    ) : null}
                                    {menu.categories.length > 0 ? (
                                        <DropdownMenuItem onSelect={() => setArranging(true)}>
                                            <ArrowUpDown aria-hidden /> {t("arrange.open")}
                                        </DropdownMenuItem>
                                    ) : null}
                                    {menu.products.length > 1 ? (
                                        <DropdownMenuItem
                                            onSelect={() => setTool("duplicates")}
                                            data-duplicates-open
                                        >
                                            <CopyCheck aria-hidden /> {t("duplicates.open")}
                                            {duplicates > 0 ? (
                                                <span className="ms-auto rounded-full bg-primary/10 px-1.5 text-xs font-semibold tabular-nums">
                                                    {duplicates}
                                                </span>
                                            ) : null}
                                        </DropdownMenuItem>
                                    ) : null}
                                    {menu.venues.length > 1 ? (
                                        <DropdownMenuItem onSelect={() => setTool("copy")}>
                                            <ArrowRightLeft aria-hidden /> {t("venueCopy.open")}
                                        </DropdownMenuItem>
                                    ) : null}
                                    <DropdownMenuItem
                                        onSelect={() => setTool("transfer")}
                                        data-menu-transfer-open
                                    >
                                        <ArrowRightLeft aria-hidden /> {t("menuTransfer.open")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => setImporting(true)}>
                                        <Upload aria-hidden /> {t("menu.import")}
                                    </DropdownMenuItem>
                                    <ExportSubmenu onExport={exportCatalog} />
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : null}
                        {manager && venueSettings && venue ? (
                            <VenueSettingsDialog
                                venue={venue}
                                assignOrg={menu?.assignOrg}
                                onClose={() => setVenueSettings(false)}
                                onSaved={load}
                            />
                        ) : null}
                    </div>
                }
            />

            {failed && !menu ? (
                <EmptyState
                    title={t("errors.loadFailed")}
                    description={failed}
                    action={
                        <Button variant="outline" onClick={load}>
                            {t("actions.retry")}
                        </Button>
                    }
                />
            ) : menu === null ? (
                <ProductCardsSkeleton />
            ) : menu.venues.length === 0 ? (
                manager ? (
                    <SetupStart onReady={load} />
                ) : (
                    <EmptyState title={t("setup.title")} description={t("setup.askManager")} />
                )
            ) : (
                <>
                    {/* Pinned while the products scroll under it: with 200 products the search and the way to another category are never a long swipe back up. */}
                    <div className="sticky top-0 z-10 -mx-4 mb-4 flex min-w-0 flex-col gap-2 bg-background px-4 py-2 sm:-mx-6 sm:px-6">
                        <ProductSearch
                            value={query}
                            onChange={setQuery}
                            large={basic}
                            className="sm:max-w-md"
                        />
                        <div
                            className="flex min-w-0 gap-2 overflow-x-auto pb-1"
                            role="group"
                            aria-label={t("menu.categories")}
                        >
                            <CategoryChip
                                label={t("menu.all")}
                                active={category === null}
                                basic={basic}
                                onClick={() => setCategory(null)}
                            />
                            {menu.categories.map((c) => (
                                <CategoryChip
                                    key={c.id}
                                    label={c.name}
                                    color={c.color}
                                    imageUrl={c.imageUrl ?? null}
                                    icon={c.icon}
                                    active={category === c.id}
                                    basic={basic}
                                    onClick={() => setCategory(c.id)}
                                    onEdit={manager ? () => setEditingCategory(c) : undefined}
                                    editLabel={t("menu.editCategory", { name: c.name })}
                                />
                            ))}
                            {manager ? (
                                <Button
                                    variant="ghost"
                                    className={cn("shrink-0", TOUCH)}
                                    onClick={() => setEditingCategory("new")}
                                    aria-label={t("menu.newCategory")}
                                >
                                    <Plus aria-hidden /> {t("menu.newCategory")}
                                </Button>
                            ) : null}
                        </div>
                    </div>
                    {menu.categories.length === 0 ? (
                        <EmptyState
                            title={t("menu.noCategories")}
                            description={manager ? t("menu.noCategoriesHint") : undefined}
                            action={
                                manager ? (
                                    <Button
                                        className={TOUCH}
                                        onClick={() => setEditingCategory("new")}
                                    >
                                        <Plus aria-hidden /> {t("menu.newCategory")}
                                    </Button>
                                ) : undefined
                            }
                        />
                    ) : shown.length === 0 && searching ? (
                        <NoMatch
                            query={query}
                            onClear={() => {
                                setQuery("");
                                setCategory(null);
                            }}
                        />
                    ) : shown.length === 0 ? (
                        <EmptyState
                            title={t("menu.empty")}
                            description={manager ? t("menu.emptyManager") : undefined}
                            action={
                                manager ? (
                                    <div className="flex min-w-0 flex-wrap justify-center gap-2">
                                        <Button className={TOUCH} onClick={() => setEditing("new")}>
                                            <Plus aria-hidden /> {t("menu.newProduct")}
                                        </Button>
                                        <Button
                                            variant="outline"
                                            className={TOUCH}
                                            onClick={() => setImporting(true)}
                                        >
                                            <Upload aria-hidden /> {t("menu.import")}
                                        </Button>
                                    </div>
                                ) : undefined
                            }
                        />
                    ) : (
                        <div className="flex min-w-0 flex-col gap-6">
                            {searching ? (
                                <p className="text-sm text-muted-foreground" aria-live="polite">
                                    {t("search.count", { count: shown.length })}
                                </p>
                            ) : null}
                            {sections.map((section) => (
                                <section
                                    key={section.id}
                                    className="flex min-w-0 flex-col gap-2"
                                    aria-label={section.name ?? undefined}
                                >
                                    {section.name ? (
                                        <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-muted-foreground">
                                            <span
                                                className={cn(
                                                    "flex size-6 shrink-0 items-center justify-center rounded-full border text-foreground",
                                                    TILE_TINT[categoryColor(categories, section.id)]
                                                )}
                                            >
                                                <CategoryIcon
                                                    name={categoryOf.get(section.id)?.icon}
                                                    className="size-3.5"
                                                />
                                            </span>
                                            <span className="truncate" title={section.name}>
                                                {section.name}
                                            </span>
                                            {picked && section.products.length > 0 ? (
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    className={cn("ms-auto shrink-0", TOUCH)}
                                                    aria-pressed={section.products.every((p) =>
                                                        picked.has(p.id)
                                                    )}
                                                    onClick={() =>
                                                        toggleSection(
                                                            section.products.map((p) => p.id)
                                                        )
                                                    }
                                                >
                                                    {section.products.every((p) =>
                                                        picked.has(p.id)
                                                    ) ? (
                                                        <SquareCheck aria-hidden />
                                                    ) : (
                                                        <Square aria-hidden />
                                                    )}
                                                    <span className="truncate">
                                                        {section.products.every((p) =>
                                                            picked.has(p.id)
                                                        )
                                                            ? t("bulkEdit.unpickCategory")
                                                            : t("bulkEdit.pickCategory")}
                                                    </span>
                                                </Button>
                                            ) : null}
                                        </h2>
                                    ) : null}
                                    {categoryOf.get(section.id)?.schedule ? (
                                        <HoursNote
                                            text={scheduleText(
                                                categoryOf.get(section.id)?.schedule,
                                                t
                                            )}
                                        />
                                    ) : null}
                                    <div
                                        className={cn(
                                            "grid gap-3",
                                            basic
                                                ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4"
                                                : "grid-cols-2 sm:grid-cols-4 lg:grid-cols-6"
                                        )}
                                    >
                                        {section.products.map((p) => (
                                            <div
                                                key={p.id}
                                                data-picked={picked?.has(p.id) || undefined}
                                                className={cn(
                                                    "flex min-w-0 flex-col overflow-hidden rounded-lg border",
                                                    picked?.has(p.id) &&
                                                        "ring-2 ring-primary ring-offset-2 ring-offset-background",
                                                    // Sold out: the tile goes gray and its words go muted, but
                                                    // the button that brings it back keeps full contrast.
                                                    p.available
                                                        ? TILE_TINT[
                                                              categoryColor(
                                                                  categories,
                                                                  p.categoryId
                                                              )
                                                          ]
                                                        : "border-dashed bg-muted/40"
                                                )}
                                            >
                                                {p.imageUrl ? (
                                                    // eslint-disable-next-line @next/next/no-img-element
                                                    <img
                                                        src={p.imageUrl}
                                                        alt=""
                                                        loading="lazy"
                                                        className={cn(
                                                            "aspect-[16/9] w-full object-cover",
                                                            !p.available && "opacity-60 saturate-0"
                                                        )}
                                                        onError={(e) => {
                                                            e.currentTarget.hidden = true;
                                                        }}
                                                    />
                                                ) : null}
                                                <div
                                                    className={cn(
                                                        "flex min-w-0 flex-1 flex-col gap-1",
                                                        basic ? "p-3" : "p-2"
                                                    )}
                                                >
                                                    <span
                                                        className={cn(
                                                            "line-clamp-2 whitespace-normal break-words font-medium leading-snug",
                                                            basic && "text-lg",
                                                            !p.available && "text-muted-foreground"
                                                        )}
                                                        title={p.name}
                                                    >
                                                        <Highlight text={p.name} query={query} />
                                                    </span>
                                                    <span
                                                        className={cn(
                                                            "flex min-w-0 items-center gap-1.5 font-semibold tabular-nums",
                                                            basic && "text-lg",
                                                            !p.available && "text-muted-foreground"
                                                        )}
                                                    >
                                                        {p.openPrice
                                                            ? t("product.openPriceShort")
                                                            : money(p.price)}
                                                        {p.setMenu ? (
                                                            <span className="truncate rounded bg-muted px-1.5 text-xs font-medium text-muted-foreground">
                                                                {t("setMenu.badge")}
                                                            </span>
                                                        ) : null}
                                                    </span>
                                                    {p.schedule ? (
                                                        <HoursNote
                                                            text={scheduleText(p.schedule, t)}
                                                        />
                                                    ) : null}
                                                    {p.allergens.length ? (
                                                        <AllergenIcons
                                                            allergens={p.allergens}
                                                            name={(a) => t(`allergens.${a}`)}
                                                        />
                                                    ) : null}
                                                    {picked ? (
                                                        <Button
                                                            size={basic ? "lg" : "sm"}
                                                            variant={
                                                                picked.has(p.id)
                                                                    ? "primary"
                                                                    : "outline"
                                                            }
                                                            className={cn("mt-auto min-w-0", TOUCH)}
                                                            aria-pressed={picked.has(p.id)}
                                                            aria-label={t("bulkEdit.pick", {
                                                                name: p.name
                                                            })}
                                                            onClick={() => togglePick(p.id)}
                                                        >
                                                            {picked.has(p.id) ? (
                                                                <SquareCheck aria-hidden />
                                                            ) : (
                                                                <Square aria-hidden />
                                                            )}
                                                        </Button>
                                                    ) : (
                                                        <div className="mt-auto flex gap-1 pt-1">
                                                            <Button
                                                                size={basic ? "lg" : "sm"}
                                                                variant={
                                                                    p.available
                                                                        ? "ghost"
                                                                        : "primary"
                                                                }
                                                                className={cn(
                                                                    "min-w-0 flex-1",
                                                                    TOUCH
                                                                )}
                                                                onClick={() => toggleAvailable(p)}
                                                            >
                                                                {p.available ? (
                                                                    <Ban aria-hidden />
                                                                ) : (
                                                                    <Check aria-hidden />
                                                                )}
                                                                <span className="truncate">
                                                                    {p.available
                                                                        ? t("menu.markSoldOut")
                                                                        : t("menu.backOn")}
                                                                </span>
                                                            </Button>
                                                            {manager ? (
                                                                <Button
                                                                    size={basic ? "lg" : "sm"}
                                                                    variant="ghost"
                                                                    className={TOUCH}
                                                                    aria-label={t("menu.edit")}
                                                                    onClick={() => setEditing(p)}
                                                                >
                                                                    <Pencil aria-hidden />
                                                                </Button>
                                                            ) : null}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </section>
                            ))}
                        </div>
                    )}
                </>
            )}

            {picked && menu ? (
                <FloatingSaveBar
                    role="toolbar"
                    aria-label={t("bulkEdit.picked", { count: picked.size })}
                    data-bulk-bar
                    className="mt-4"
                    status={
                        <span className="text-sm font-medium text-foreground" aria-live="polite">
                            {t("bulkEdit.picked", { count: picked.size })}
                        </span>
                    }
                >
                    <Button
                        variant="ghost"
                        className={TOUCH}
                        onClick={() => setPicked(new Set([...picked, ...shown.map((p) => p.id)]))}
                    >
                        {t("bulkEdit.selectAll")}
                    </Button>
                    {picked.size > 0 ? (
                        <>
                            <Button
                                variant="ghost"
                                className={TOUCH}
                                onClick={() => setPicked(new Set())}
                            >
                                {t("bulkEdit.clear")}
                            </Button>
                            <Button
                                variant="outline"
                                className={TOUCH}
                                onClick={() => setBulk("prices")}
                            >
                                <Percent aria-hidden /> {t("bulkEdit.prices")}
                            </Button>
                            <Button
                                variant="outline"
                                className={TOUCH}
                                onClick={() => setBulk("move")}
                            >
                                <FolderInput aria-hidden /> {t("bulkEdit.move")}
                            </Button>
                            <Button
                                variant="outline"
                                className={TOUCH}
                                onClick={() => setBulk("soldOut")}
                            >
                                <Ban aria-hidden /> {t("bulkEdit.soldOut")}
                            </Button>
                            <Button
                                variant="outline"
                                className={TOUCH}
                                onClick={() => setBulk("backOn")}
                            >
                                <Check aria-hidden /> {t("bulkEdit.backOn")}
                            </Button>
                            <Button
                                variant="outline"
                                className={TOUCH}
                                onClick={() => setBulk("station")}
                            >
                                <Printer aria-hidden /> {t("bulkEdit.station")}
                            </Button>
                            <Button
                                variant="outline"
                                className={TOUCH}
                                onClick={() => setBulk("tax")}
                            >
                                <Landmark aria-hidden /> {t("bulkEdit.tax")}
                            </Button>
                            <Button
                                variant="outline"
                                className={TOUCH}
                                onClick={() => setBulk("hours")}
                            >
                                <Clock aria-hidden /> {t("bulkEdit.hours")}
                            </Button>
                            <Button
                                variant="outline"
                                className={TOUCH}
                                onClick={() => setBulk("sets")}
                            >
                                <Layers aria-hidden /> {t("bulkEdit.sets")}
                            </Button>
                        </>
                    ) : null}
                    <Button className={TOUCH} onClick={() => setPicked(null)}>
                        {t("bulkEdit.done")}
                    </Button>
                </FloatingSaveBar>
            ) : null}
            {bulk === "prices" && picked && menu ? (
                <BulkPriceDialog
                    menu={menu}
                    money={money}
                    productIds={picked}
                    onClose={() => setBulk(null)}
                    onSaved={load}
                />
            ) : bulk && bulk !== "prices" && picked && menu ? (
                <BulkEditDialog
                    mode={bulk}
                    menu={menu}
                    picked={picked}
                    onClose={() => setBulk(null)}
                    onSaved={load}
                    onOptimistic={applyOptimistic}
                />
            ) : null}
            {tool === "duplicates" && menu ? (
                <DuplicatesDialog
                    menu={menu}
                    money={money}
                    onClose={() => setTool(null)}
                    onSaved={load}
                />
            ) : null}
            {tool === "copy" && menu ? (
                <VenueCopyDialog
                    menu={menu}
                    money={money}
                    onClose={() => setTool(null)}
                    onSaved={load}
                />
            ) : null}
            {tool === "transfer" && menu ? (
                <MenuTransferDialog
                    menu={menu}
                    money={money}
                    onClose={() => setTool(null)}
                    onSaved={load}
                />
            ) : null}
            {editing && menu ? (
                <ProductDialog
                    key={typeof editing === "string" ? editing : editing.id}
                    product={typeof editing === "string" ? null : editing}
                    asSet={
                        editing === "newSet" ||
                        (typeof editing !== "string" && Boolean(editing.setMenu))
                    }
                    products={menu.products}
                    money={money}
                    onOpen={setEditing}
                    categories={menu.categories}
                    stations={menu.stations ?? []}
                    sets={menu.modifierSets ?? []}
                    venues={menu.venues.map((v) => ({ id: v.id, name: v.name }))}
                    defaultCategory={category ?? menu.categories[0]?.id ?? ""}
                    rates={venue?.taxRates ?? null}
                    onClose={() => setEditing(null)}
                    onSaved={load}
                    onDelete={(product) => {
                        setEditing(null);
                        setDeleting({ product });
                    }}
                    onDuplicate={duplicate}
                />
            ) : null}
            {arranging && menu ? (
                <ArrangeDialog
                    menu={menu}
                    category={category}
                    onClose={() => setArranging(false)}
                    onSaved={load}
                />
            ) : null}
            {editingCategory ? (
                <CategoryDialog
                    category={editingCategory === "new" ? null : editingCategory}
                    stations={menu?.stations ?? []}
                    sets={menu?.modifierSets ?? []}
                    onClose={() => setEditingCategory(null)}
                    onSaved={load}
                    onDelete={(c) => {
                        setEditingCategory(null);
                        setDeleting({ category: c });
                    }}
                />
            ) : null}
            {deleting && menu ? (
                <DeleteConfirm
                    what={deleting}
                    products={menu.products}
                    onCancel={() => setDeleting(null)}
                    onConfirm={() => remove(deleting)}
                />
            ) : null}
            {offers && menu && venue ? (
                <PricingDialog
                    venueId={venue.id}
                    currency={venue.currency}
                    products={menu.products}
                    categories={menu.categories}
                    onClose={() => setOffers(false)}
                    onSaved={load}
                />
            ) : null}
            {pricing && menu ? (
                <BulkPriceDialog
                    menu={menu}
                    money={money}
                    onClose={() => setPricing(false)}
                    onSaved={load}
                />
            ) : null}
            {importing && menu ? (
                <ImportDialog
                    menu={menu}
                    money={money}
                    onClose={() => setImporting(false)}
                    onSaved={load}
                />
            ) : null}
        </div>
    );
}

/** When something is sold, on one line under its name; the whole of it on hover and to a screen reader. */
function HoursNote({ text }: { text: string }) {
    const t = useHospitalityT();
    return (
        <span
            className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground"
            title={text}
            aria-label={t("schedule.summary", { text })}
            data-hours-note
        >
            <Clock aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{text}</span>
        </span>
    );
}

function CategoryChip(props: {
    label: string;
    color?: string;
    /** The category's picture, drawn in place of its color dot. */
    imageUrl?: string | null;
    /** Its icon, in its color, where it has no picture. */
    icon?: CategoryIconName;
    active: boolean;
    basic: boolean;
    onClick: () => void;
    onEdit?: () => void;
    editLabel?: string;
}) {
    return (
        <div className="flex shrink-0 items-center gap-1">
            <button
                type="button"
                onClick={props.onClick}
                onDoubleClick={props.onEdit}
                aria-pressed={props.active}
                data-hosp-tap
                className={cn(
                    "flex max-w-56 min-w-0 items-center gap-2 rounded-full border px-3",
                    props.basic ? "h-12 text-base" : cn("h-8 text-sm", TOUCH),
                    props.active ? "border-primary bg-primary/10" : "bg-background"
                )}
            >
                {props.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                        src={props.imageUrl}
                        alt=""
                        className={cn(
                            "-ms-2 shrink-0 rounded-full object-cover",
                            props.basic ? "size-9" : "size-8"
                        )}
                    />
                ) : props.color ? (
                    <span
                        className={cn(
                            "-ms-1.5 flex size-6 shrink-0 items-center justify-center rounded-full border",
                            TILE_TINT[props.color]
                        )}
                    >
                        <CategoryIcon name={props.icon} className="size-3.5" />
                    </span>
                ) : null}
                <span className="truncate" title={props.label}>
                    {props.label}
                </span>
            </button>
            {/* Double-click is a mouse shortcut only: the chosen category shows its edit button for a finger. */}
            {props.active && props.onEdit ? (
                <Button
                    variant="ghost"
                    className={TOUCH}
                    aria-label={props.editLabel}
                    title={props.editLabel}
                    onClick={props.onEdit}
                >
                    <Pencil aria-hidden />
                </Button>
            ) : null}
        </div>
    );
}

/** The common frame of every form here: a title, the fields, Cancel and Save. */
export function FormDialog(props: {
    title: string;
    ready: boolean;
    submit: () => Promise<unknown>;
    onClose: () => void;
    children: ReactNode;
    submitLabel?: string;
    /** A control on the footer's other end, away from Save (an editor's Delete). */
    aside?: ReactNode;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [pending, setPending] = useState(false);
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{props.title}</DialogTitle>
                </DialogHeader>
                {/* The fields scroll; Cancel and Save stay in view however long the form is. */}
                <form
                    className="flex min-h-0 flex-1 flex-col"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!props.ready || pending) return;
                        setPending(true);
                        props
                            .submit()
                            .then(props.onClose)
                            .catch((caught: Error) =>
                                toast.show({ title: t("errors.saveFailed"), body: caught.message })
                            )
                            .finally(() => setPending(false));
                    }}
                >
                    <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-1 pb-1">
                        {props.children}
                    </div>
                    <DialogFooter className="mt-4 shrink-0">
                        {props.aside ? (
                            <div className="me-auto flex min-w-0">{props.aside}</div>
                        ) : null}
                        <Button type="button" variant="ghost" onClick={props.onClose}>
                            {t("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            data-primary-action
                            aria-disabled={!props.ready || pending}
                            className={props.ready ? undefined : "opacity-60"}
                        >
                            {props.submitLabel ?? t("actions.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
    return (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium">{label}</span>
            {children}
        </label>
    );
}

function ProductDialog(props: {
    product: ProductView | null;
    /** A set menu ("menú del día"): its courses are edited instead of sizes and extras. */
    asSet?: boolean;
    /** The loaded menu: a likely duplicate is shown as the person types, before anything is sent. */
    products: ProductView[];
    money: (cents: number) => string;
    /** Edit the existing product instead of adding this one. */
    onOpen: (product: ProductView) => void;
    categories: CategoryView[];
    /** The venue's stations, for where this product is made. */
    stations: StationChoice[];
    /** The shared option groups it can use. */
    sets: ModifierSetView[];
    /** The venues an option can have a price of its own in. */
    venues: Array<{ id: string; name: string }>;
    defaultCategory: string;
    /** The venue's tax classes; null on a venue made before them. */
    rates: TaxRates | null;
    onClose: () => void;
    onSaved: () => void;
    /** Asks to delete the product being edited; the screen confirms it. */
    onDelete: (product: ProductView) => void;
    /** Copies the product being edited, as saved, into a new one. */
    onDuplicate: (product: ProductView) => void;
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const p = props.product;
    const [name, setName] = useState(p?.name ?? "");
    const [categoryId, setCategoryId] = useState(p?.categoryId ?? props.defaultCategory);
    const [price, setPrice] = useState(p ? format.typed(p.menuPrice) : "");
    // "class:reduced" pays the venue's rate for that class; "rate:1000" a fixed rate (products saved before classes).
    const rates: TaxRates = props.rates ?? {};
    const classes = TAX_CLASSES.filter((c) => rates[c] !== undefined);
    const [tax, setTax] = useState(
        p?.taxClass
            ? `class:${p.taxClass}`
            : p
              ? `rate:${p.ownTaxRateBp}`
              : classes.includes("reduced")
                ? "class:reduced"
                : classes[0]
                  ? `class:${classes[0]}`
                  : "rate:1000"
    );
    const taxClass = tax.startsWith("class:")
        ? (tax.slice(6) as (typeof TAX_CLASSES)[number])
        : null;
    const taxRateBp = taxClass ? (rates[taxClass] ?? p?.ownTaxRateBp ?? 0) : Number(tax.slice(5));
    const taxOptions = [
        ...classes.map((c) => ({
            value: `class:${c}`,
            label: `${t(`venue.classes.${c}`)} - ${format.rate(rates[c] ?? 0)}`
        })),
        ...[...new Set([...TAX_RATES, ...(p && !p.taxClass ? [p.ownTaxRateBp] : [])])].map((r) => ({
            value: `rate:${r}`,
            label: t("product.fixedRate", { rate: format.rate(r) })
        }))
    ];
    const [description, setDescription] = useState(p?.description ?? "");
    const [sku, setSku] = useState(p?.sku ?? "");
    // Minutes it takes to make, for firing a course by prep time; empty: not timed.
    const [prepMinutes, setPrepMinutes] = useState(p?.prepMinutes ? String(p.prepMinutes) : "");
    const prep = /^\d+$/.test(prepMinutes.trim())
        ? Number(prepMinutes.trim())
        : prepMinutes.trim() === ""
          ? null
          : undefined;
    const prepValid =
        prep === null || (prep !== undefined && prep >= 1 && prep <= MAX_PREP_MINUTES);
    // Null follows the category ("Drinks" go to the bar); set, this product goes elsewhere (a tapa already on the counter: served directly).
    const [route, setRoute] = useState<string | null>(p?.station ?? null);
    const categoryRoute = props.categories.find((c) => c.id === categoryId)?.station ?? "kitchen";
    const [imageUrl, setImageUrl] = useState(p?.imageUrl ?? "");
    const [allergens, setAllergens] = useState<Allergen[]>(p?.allergens ?? []);
    const [translations, setTranslations] = useState<MenuTranslations>(p?.translations ?? {});
    // A product drawn from a cached menu that predates translations sends none unless some were typed, so it keeps its own.
    const sendTranslations =
        !p || p.translations !== undefined || Object.keys(translations).length > 0;
    const [schedule, setSchedule] = useState<Schedule | null>(p?.schedule ?? null);
    const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(p?.schedule ?? null);
    const [groups, setGroups] = useState<GroupDraft[]>(() =>
        toDrafts(p?.modifiers ?? [], format.typed)
    );
    const groupCheck = useMemo(() => checkDrafts(groups), [groups]);
    const asSet = props.asSet === true;
    const [courses, setCourses] = useState<SetCourseDraft[]>(() =>
        p?.setMenu
            ? toSetDrafts(p.setMenu, format.typed)
            : [
                  {
                      id: crypto.randomUUID(),
                      name: t("setMenu.defaults.first"),
                      course: 1,
                      picks: 1,
                      required: true,
                      options: []
                  },
                  {
                      id: crypto.randomUUID(),
                      name: t("setMenu.defaults.second"),
                      course: 2,
                      picks: 1,
                      required: true,
                      options: []
                  },
                  {
                      id: crypto.randomUUID(),
                      name: t("setMenu.defaults.dessert"),
                      course: 3,
                      picks: 1,
                      required: true,
                      options: []
                  }
              ]
    );
    const setCheck = useMemo(() => checkSetDrafts(courses), [courses]);
    // Shared groups, prices by day, "Make it a meal", buffet, and a set menu's kind (screens/product-extras).
    const extras = useProductExtras({
        product: p,
        asSet: props.asSet === true,
        products: props.products,
        categories: props.categories,
        sets: props.sets,
        typed: format.typed,
        routes: routeOptions(t, props.stations, null)
    });
    // Areas an option can be priced in: read once the dialog is open; until then (or unreadable) venues alone.
    const [areas, setAreas] = useState<Array<{ id: string; name: string; venueId: string }>>([]);
    useEffect(() => {
        let live = true;
        unwrap(() => readOptionAreasAction(), t("errors.loadFailed"))
            .then((answer) => live && setAreas(answer.areas ?? []))
            .catch((caught: unknown) =>
                console.error("hospitality: areas for option prices could not be read:", caught)
            );
        return () => {
            live = false;
        };
    }, [t]);
    // A set menu offers dishes of the menu: never another set menu, nor itself.
    const offerable = useMemo(
        () =>
            props.products
                .filter((x) => !x.setMenu && x.id !== p?.id)
                .map((x) => ({ id: x.id, name: x.name })),
        [props.products, p?.id]
    );
    // "Varios": no price of its own, the till asks the amount each time. Never a set menu.
    const [openPrice, setOpenPrice] = useState(p?.openPrice === true);
    const cents = openPrice ? 0 : parsePrice(price);
    const [keepBoth, setKeepBoth] = useState(false);
    const existing = useMemo(() => toMenuProducts(props.products), [props.products]);
    const duplicates = useMemo(
        () =>
            findDuplicates(
                { id: p?.id ?? null, categoryId, name, sku: sku.trim() || null },
                existing,
                3
            ),
        [existing, p?.id, categoryId, name, sku]
    );
    const unresolved = duplicates.length > 0 && !keepBoth;
    const ready =
        name.trim() !== "" &&
        cents !== null &&
        categoryId !== "" &&
        !unresolved &&
        (asSet ? setCheck.ok : groupCheck.ok) &&
        extras.ok &&
        (!asSet || groupCheck.ok) &&
        prepValid;
    const categoryName = (id: string) => props.categories.find((c) => c.id === id)?.name ?? "";
    // A copy is made of the product as saved: with changes typed here, Duplicate waits for Save.
    const snapshot = JSON.stringify([
        name,
        categoryId,
        price,
        tax,
        description,
        sku,
        prepMinutes,
        imageUrl,
        allergens,
        translations,
        schedule,
        groups,
        courses,
        openPrice,
        extras.snapshot
    ]);
    const [saved] = useState(snapshot);
    const dirty = snapshot !== saved;
    return (
        <FormDialog
            title={
                asSet
                    ? p
                        ? t("setMenu.edit")
                        : t("setMenu.new")
                    : p
                      ? t("product.edit")
                      : t("product.new")
            }
            ready={ready}
            onClose={props.onClose}
            aside={
                p ? (
                    <div className="flex min-w-0 flex-wrap gap-1">
                        <DeleteButton
                            label={t("product.delete")}
                            onClick={() => props.onDelete(p)}
                        />
                        <Button
                            type="button"
                            variant="ghost"
                            className={cn("min-w-0", TOUCH)}
                            aria-disabled={dirty}
                            title={dirty ? t("product.duplicateSaveFirst") : undefined}
                            onClick={() => !dirty && props.onDuplicate(p)}
                        >
                            <Copy aria-hidden />{" "}
                            <span className="truncate">{t("product.duplicate")}</span>
                        </Button>
                    </div>
                ) : undefined
            }
            submit={() =>
                unwrap(
                    () =>
                        saveProductAction({
                            id: p?.id ?? null,
                            categoryId,
                            name,
                            description,
                            price: cents ?? 0,
                            taxRateBp,
                            taxClass,
                            // A set menu's allergens are its dishes', read from each dish chosen.
                            allergens: asSet ? [] : allergens,
                            sku: sku || null,
                            station: route,
                            // A screen from before prep times (no field on a cached product) leaves it as it is.
                            ...(p && p.prepMinutes === undefined && prep === null
                                ? {}
                                : { prepMinutes: prepValid ? prep : null }),
                            imageUrl: imageUrl || null,
                            // A set menu's own options are add-ons on the whole menu (a wine pairing).
                            modifiers: toGroups(groups),
                            setMenu: asSet ? { ...toSetMenu(courses), ...extras.setExtras } : null,
                            available: p?.available ?? true,
                            openPrice: asSet || extras.isBuffet ? false : openPrice,
                            ...extras.payload,
                            confirmDuplicate: keepBoth,
                            ...(sendTranslations ? { translations } : {})
                        }),
                    t("errors.saveFailed")
                )
                    // Selling hours are their own write: saved only when they changed.
                    .then((answer) =>
                        scheduleChanged
                            ? unwrap(
                                  () => setScheduleAction({ productId: answer.id, schedule }),
                                  t("errors.saveFailed")
                              )
                            : null
                    )
                    .then(props.onSaved)
            }
        >
            <Field label={`${t("product.name")} *`}>
                <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={120}
                    autoFocus
                />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                {openPrice ? (
                    <div className="flex min-w-0 flex-col gap-1 text-sm">
                        <span className="font-medium">{t("product.price")}</span>
                        <span className="flex min-h-9 items-center text-muted-foreground">
                            {t("product.openPriceShort")}
                        </span>
                    </div>
                ) : (
                    <Field label={`${t("product.price")} *`}>
                        <Input
                            value={price}
                            onChange={(e) => setPrice(e.target.value)}
                            inputMode="decimal"
                            placeholder="0,00"
                        />
                    </Field>
                )}
                <Field label={t("product.tax")}>
                    <Select value={tax} onValueChange={setTax} options={taxOptions} />
                </Field>
            </div>
            {asSet || extras.isBuffet ? null : (
                <label className="flex min-w-0 items-start gap-2 text-sm">
                    <Checkbox
                        checked={openPrice}
                        onChange={(e) => setOpenPrice(e.target.checked)}
                    />
                    <span className="flex min-w-0 flex-col">
                        <span>{t("product.openPrice")}</span>
                        <span className={settingType.hint}>{t("product.openPriceHint")}</span>
                    </span>
                </label>
            )}
            <Field label={`${t("product.category")} *`}>
                <Select
                    value={categoryId}
                    onValueChange={setCategoryId}
                    options={props.categories.map((c) => ({ value: c.id, label: c.name }))}
                />
            </Field>
            {duplicates.length > 0 && name.trim() !== "" ? (
                <section className="flex flex-col gap-2" aria-live="polite">
                    <p className="text-sm font-medium text-foreground">
                        {t("dup.title", { count: duplicates.length })}
                    </p>
                    {duplicates.map((d) => (
                        <div key={d.product.id} className="flex flex-col gap-2">
                            <DuplicateCompare
                                candidate={{
                                    name,
                                    category: categoryName(categoryId),
                                    sku: sku.trim() || null,
                                    price: cents ?? 0
                                }}
                                duplicate={d}
                                categoryName={categoryName}
                                money={props.money}
                            />
                            <Button
                                type="button"
                                variant="outline"
                                className="self-start"
                                onClick={() => {
                                    const open = props.products.find((x) => x.id === d.product.id);
                                    if (open) props.onOpen(open);
                                }}
                            >
                                <Pencil aria-hidden /> {t("dup.open")}
                            </Button>
                        </div>
                    ))}
                    <label className="flex items-center gap-2 text-sm text-foreground">
                        <Checkbox
                            checked={keepBoth}
                            onChange={(e) => setKeepBoth(e.target.checked)}
                        />
                        {t("dup.keepBoth")}
                    </label>
                </section>
            ) : null}
            <Field label={t("product.description")}>
                <Textarea
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    maxLength={500}
                    rows={2}
                />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("product.sku")}>
                    <Input value={sku} onChange={(e) => setSku(e.target.value)} maxLength={64} />
                </Field>
                <Field label={t("product.route")}>
                    <Select
                        value={route ?? FOLLOW}
                        onValueChange={(value) => setRoute(value === FOLLOW ? null : value)}
                        options={[
                            {
                                value: FOLLOW,
                                label: t("product.routeCategory", {
                                    route:
                                        routeOptions(t, props.stations, categoryRoute).find(
                                            (o) => o.value === categoryRoute
                                        )?.label ?? categoryRoute
                                })
                            },
                            ...routeOptions(t, props.stations, route)
                        ]}
                    />
                </Field>
            </div>
            <Field label={t("product.prepMinutes")}>
                <Input
                    className="w-28"
                    inputMode="numeric"
                    value={prepMinutes}
                    maxLength={3}
                    aria-invalid={!prepValid}
                    placeholder={t("product.prepNone")}
                    onChange={(e) => setPrepMinutes(e.target.value)}
                />
                <span className={settingType.hint}>{t("product.prepHint")}</span>
            </Field>
            <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">{t("product.image")}</span>
                <PictureField value={imageUrl} onChange={setImageUrl} query={name} />
            </div>
            <TranslationsField value={translations} onChange={setTranslations} description />
            <ScheduleField value={schedule} onChange={setSchedule} />
            {asSet ? (
                <SetMenuEditor
                    value={courses}
                    check={setCheck}
                    dishes={offerable}
                    onChange={setCourses}
                />
            ) : null}
            {extras.fields}
            <ModifierEditor
                value={groups}
                check={groupCheck}
                onChange={setGroups}
                routes={routeOptions(t, props.stations, null)}
                places={pricePlaces(props.venues, areas)}
            />
            {asSet ? null : (
                <RecipeField productId={p?.id ?? null} price={cents} taxRateBp={taxRateBp} />
            )}
            <fieldset className={cn("flex min-w-0 flex-col gap-2", asSet && "hidden")}>
                <legend className="mb-1 text-sm font-medium">{t("product.allergens")}</legend>
                <p className={settingType.hint}>
                    {t("product.allergensHint", { count: allergens.length })}
                </p>
                <AllergenPicker
                    value={allergens}
                    onChange={setAllergens}
                    name={(a) => t(`allergens.${a}`)}
                />
            </fieldset>
        </FormDialog>
    );
}

/** The product picker's "same as its category". */
const FOLLOW = "follow";

/**
 * Where a category or product can send its lines: the kitchen and the bar of
 * the room it is ordered in, served directly by whoever takes the order, or one
 * of the venue's own stations by name ("Pizza oven"). A route only the menu
 * uses (typed in an import) stays listed while it is chosen.
 */
export function routeOptions(
    t: ReturnType<typeof useHospitalityT>,
    stations: readonly StationChoice[],
    current: string | null
) {
    const own = stations.filter((s) => s.kind === "other");
    const options = [
        { value: "kitchen", label: t("stations.kitchen") },
        { value: "bar", label: t("stations.bar") },
        { value: DIRECT_ROUTE, label: t("stations.direct") },
        ...own.map((s) => ({ value: s.key, label: s.label }))
    ];
    return current && !options.some((o) => o.value === current)
        ? [...options, { value: current, label: current }]
        : options;
}

function CategoryDialog(props: {
    category: CategoryView | null;
    stations: StationChoice[];
    sets: ModifierSetView[];
    onClose: () => void;
    onSaved: () => void;
    onDelete: (category: CategoryView) => void;
}) {
    const t = useHospitalityT();
    const c = props.category;
    const [name, setName] = useState(c?.name ?? "");
    const [color, setColor] = useState(c?.color ?? "slate");
    // A new category follows its name (drinks to the bar) until a station is picked here.
    const [picked, setStation] = useState<string | null>(c?.station ?? null);
    const station = picked ?? defaultRoute(name);
    const [imageUrl, setImageUrl] = useState(c?.imageUrl ?? "");
    const [translations, setTranslations] = useState<MenuTranslations>(c?.translations ?? {});
    const [icon, setIcon] = useState<CategoryIconName>(c?.icon ?? "utensils");
    const [schedule, setSchedule] = useState<Schedule | null>(c?.schedule ?? null);
    // The shared groups every product in the category offers: one set edited once reaches all of them.
    const [sets, setSets] = useState<string[]>(c?.modifierSets ?? []);
    // A category from a cached menu that predates pictures and translations sends only what was changed here, so it keeps the rest.
    const extras = {
        ...(!c || c.imageUrl !== undefined || imageUrl ? { imageUrl: imageUrl || null } : {}),
        ...(!c || c.translations !== undefined || Object.keys(translations).length > 0
            ? { translations }
            : {}),
        ...(!c || c.icon !== undefined || icon !== "utensils" ? { icon } : {}),
        ...(!c || c.schedule !== undefined || schedule !== null ? { schedule } : {}),
        ...(!c || c.modifierSets !== undefined || sets.length > 0 ? { modifierSets: sets } : {})
    };
    return (
        <FormDialog
            title={c ? t("category.edit") : t("category.new")}
            ready={name.trim() !== ""}
            onClose={props.onClose}
            aside={
                c ? (
                    <DeleteButton label={t("category.delete")} onClick={() => props.onDelete(c)} />
                ) : undefined
            }
            submit={() =>
                unwrap(
                    () =>
                        saveCategoryAction({ id: c?.id ?? null, name, color, station, ...extras }),
                    t("errors.saveFailed")
                ).then(props.onSaved)
            }
        >
            <Field label={`${t("category.name")} *`}>
                <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={80}
                    autoFocus
                />
            </Field>
            <Field label={t("category.station")}>
                <Select
                    value={station}
                    onValueChange={setStation}
                    options={routeOptions(t, props.stations, station)}
                />
                <span className="text-xs text-muted-foreground">{t("category.stationHint")}</span>
            </Field>
            <fieldset className="flex flex-wrap gap-2">
                <legend className="mb-1 text-sm font-medium">{t("category.color")}</legend>
                {CATEGORY_COLORS.map((k) => (
                    <button
                        key={k}
                        type="button"
                        aria-label={t(`category.colors.${k}`)}
                        title={t(`category.colors.${k}`)}
                        aria-pressed={color === k}
                        onClick={() => setColor(k)}
                        className={cn(
                            "size-8 rounded-full ring-offset-2",
                            TOUCH,
                            SWATCH[k],
                            color === k && "ring-2 ring-primary"
                        )}
                    />
                ))}
            </fieldset>
            <fieldset className="flex flex-wrap gap-2">
                <legend className="mb-1 text-sm font-medium">{t("category.icon")}</legend>
                {CATEGORY_ICONS.map((k) => (
                    <button
                        key={k}
                        type="button"
                        aria-label={t(`category.icons.${k}`)}
                        title={t(`category.icons.${k}`)}
                        aria-pressed={icon === k}
                        onClick={() => setIcon(k)}
                        className={cn(
                            "flex size-9 items-center justify-center rounded-md border text-foreground",
                            TOUCH,
                            // The category's own tint with the ink at full contrast: it reads on the light theme and the dark one alike.
                            icon === k
                                ? cn(
                                      TILE_TINT[color],
                                      "ring-2 ring-primary ring-offset-2 ring-offset-background"
                                  )
                                : "bg-background"
                        )}
                    >
                        <CategoryIcon name={k} className="size-5" />
                    </button>
                ))}
            </fieldset>
            <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">{t("category.image")}</span>
                <PictureField value={imageUrl} onChange={setImageUrl} query={name} />
            </div>
            {props.sets.length > 0 ? (
                <fieldset className="flex min-w-0 flex-col gap-2">
                    <legend className="mb-1 text-sm font-medium">{t("extras.shared")}</legend>
                    <p className="text-xs text-muted-foreground">{t("category.setsHint")}</p>
                    <div className="flex min-w-0 flex-wrap gap-1.5">
                        {props.sets.map((set) => {
                            const on = sets.includes(set.id);
                            return (
                                <Button
                                    key={set.id}
                                    type="button"
                                    size="sm"
                                    variant={on ? "primary" : "outline"}
                                    aria-pressed={on}
                                    className={cn("min-w-0 max-w-full", TOUCH)}
                                    onClick={() =>
                                        setSets(
                                            on
                                                ? sets.filter((s) => s !== set.id)
                                                : [...sets, set.id].slice(0, 10)
                                        )
                                    }
                                >
                                    <span className="truncate" title={set.name}>
                                        {set.name}
                                    </span>
                                </Button>
                            );
                        })}
                    </div>
                </fieldset>
            ) : null}
            <ScheduleField
                value={schedule}
                onChange={setSchedule}
                hint={t("schedule.categoryHint")}
            />
            <TranslationsField value={translations} onChange={setTranslations} />
        </FormDialog>
    );
}

function DeleteButton(props: { label: string; onClick: () => void }) {
    return (
        <Button
            type="button"
            variant="ghost"
            className={cn("min-w-0 text-danger", TOUCH)}
            onClick={props.onClick}
        >
            <Trash2 aria-hidden /> <span className="truncate">{props.label}</span>
        </Button>
    );
}

/**
 * The confirmation of a delete from the menu. A product asks plainly; a
 * category with products in it says how many go with it and asks for its name
 * typed, as anything holding other work does. A dish a set menu still offers
 * cannot be deleted, and says which set menu to change first.
 */
function DeleteConfirm(props: {
    what: { product: ProductView } | { category: CategoryView };
    products: readonly ProductView[];
    onCancel: () => void;
    onConfirm: () => void;
}) {
    const t = useHospitalityT();
    const what = props.what;
    const product = "product" in what ? what.product : null;
    const category = "category" in what ? what.category : null;
    const name = product?.name ?? category?.name ?? "";
    const gone = new Set(
        product
            ? [product.id]
            : props.products.filter((p) => p.categoryId === category?.id).map((p) => p.id)
    );
    const held = product ? 0 : gone.size;
    const offering = setMenusOffering(gone, props.products);
    const text = product
        ? t("product.deleteHint")
        : held > 0
          ? t("category.deleteWith", { count: held })
          : t("category.deleteEmpty");
    return (
        <ConfirmDeleteDialog
            open
            onOpenChange={(open) => !open && props.onCancel()}
            name={name}
            kind={product ? t("product.delete") : t("category.delete")}
            title={
                product ? t("product.deleteTitle", { name }) : t("category.deleteTitle", { name })
            }
            requireTyping={held > 0}
            description={held > 0 ? text : undefined}
            question={text}
            blockedReason={offering.length > 0 ? t("menu.inSetMenu", { name: offering[0] }) : null}
            confirmLabel={
                product
                    ? t("product.delete")
                    : held > 0
                      ? t("category.deleteConfirmWith", { count: held })
                      : t("category.delete")
            }
            onConfirm={props.onConfirm}
        />
    );
}

/**
 * Where an option can have a price of its own: each venue when there is more
 * than one, and each area, named with its venue when there is more than one.
 */
function pricePlaces(
    venues: ReadonlyArray<{ id: string; name: string }>,
    areas: ReadonlyArray<{ id: string; name: string; venueId: string }>
): Array<{ id: string; name: string }> {
    const many = venues.length > 1;
    const venueName = new Map(venues.map((v) => [v.id, v.name]));
    return [
        ...(many ? venues.map((v) => ({ id: v.id, name: v.name })) : []),
        ...areas
            .filter((a) => venueName.has(a.venueId))
            .map((a) => ({
                id: a.id,
                name: many ? `${venueName.get(a.venueId)} - ${a.name}` : a.name
            }))
    ];
}
