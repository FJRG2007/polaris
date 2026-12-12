"use client";

/**
 * Stock items at one venue: what is there, what it is worth, what is low.
 * Searched on the server; a row opens the item, or records waste, an
 * adjustment or a delivery outside an order. Items come in from a spreadsheet
 * as the menu does, and the venue's sold-out-by-stock switch lives here.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { ArrowLeftRight, Pencil, Plus, Upload } from "lucide-react";
import { ListSkeleton } from "./skeleton-shapes";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    Badge,
    Button,
    Checkbox,
    EmptyState,
    Input,
    Select,
    Skeleton,
    Switch,
    cn,
    settingType,
    useToast
} from "@polaris/ui";
import { TOUCH } from "./touch";
import { LoadFailed } from "./states";
import { hostUi } from "@polaris/app-host/client";
import { Field, FormDialog } from "./menu-screen";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { QuantityField, typedBase, useQuantity, download, type PickedItem } from "./stock-shared";
import {
    archiveStockItemAction,
    importStockAction,
    readStockItemsAction,
    readSuppliersAction,
    recordMovementAction,
    saveStockItemAction,
    searchStockProductsAction,
    setAutoSoldOutAction
} from "../actions/stock";
import { parseCsv, parsePrice } from "../model/catalog-csv";
import { xlsxToCsv } from "../model/catalog-xlsx";
import { readStockRows, type StockImportRead } from "../model/stock-import";
import { STOCK_UNITS, compatible, fromBase, type StockUnit } from "../model/stock-units";
import type { StockItemView, StockItemsView } from "../lib/stock";

const WASTE_REASONS = ["expired", "broken", "spoiled", "spilled", "staff"] as const;

export function ItemsSection({ venueId }: { venueId: string | null }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const qty = useQuantity();
    const [q, setQ] = useState("");
    const [category, setCategory] = useState("");
    const [low, setLow] = useState(false);
    const [view, setView] = useState<StockItemsView | null | undefined>(undefined);
    const [failed, setFailed] = useState<string | null>(null);
    const [editing, setEditing] = useState<StockItemView | "new" | null>(null);
    const [moving, setMoving] = useState<StockItemView | null>(null);
    const [importing, setImporting] = useState(false);
    const asked = useRef(0);

    const load = useCallback(() => {
        const ticket = ++asked.current;
        unwrap(
            () => readStockItemsAction({ venueId, q, category, low, take: 100 }),
            t("errors.loadFailed")
        )
            .then((answer) => {
                if (ticket !== asked.current) return;
                setFailed(null);
                setView(answer.view);
            })
            .catch((caught: Error) => ticket === asked.current && setFailed(caught.message));
    }, [venueId, q, category, low, t]);

    useEffect(() => {
        const timer = setTimeout(load, q ? 250 : 0);
        return () => clearTimeout(timer);
    }, [load, q]);

    if (failed && view === undefined) return <LoadFailed message={failed} onRetry={load} />;
    if (view === null)
        return <EmptyState title={t("stock.noVenue")} description={t("stock.noVenueHint")} />;
    const money = (cents: number) => format.money(cents, view?.venue.currency ?? "EUR");
    const toggleAuto = (on: boolean) => {
        if (!view) return;
        unwrap(() => setAutoSoldOutAction({ venueId: view.venue.id, on }), t("errors.saveFailed"))
            .then(load)
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );
    };

    return (
        <section className="flex min-w-0 flex-col gap-4" aria-label={t("stock.section.items")}>
            <header className="flex min-w-0 flex-wrap items-center gap-2">
                <div className="min-w-0 flex-[1_1_16rem]">
                    <h2 className="truncate text-lg font-semibold">{t("stock.items.title")}</h2>
                    <p
                        className={cn(settingType.small, "truncate text-muted-foreground")}
                        title={view?.venue.name}
                    >
                        {view?.venue.name ?? " "}
                    </p>
                </div>
                <Button
                    className={TOUCH}
                    variant="outline"
                    onClick={() => setImporting(true)}
                    disabled={!view}
                >
                    <Upload aria-hidden />{" "}
                    <span className="hidden sm:inline">{t("stock.import.open")}</span>
                </Button>
                <Button
                    className={TOUCH}
                    data-primary-action
                    onClick={() => setEditing("new")}
                    disabled={!view}
                >
                    <Plus aria-hidden /> {t("stock.item.new")}
                </Button>
            </header>

            <div className="grid min-w-0 grid-cols-2 gap-3">
                <div className="min-w-0 rounded-lg border p-3">
                    <p className={cn(settingType.small, "text-muted-foreground")}>
                        {t("stock.items.value")}
                    </p>
                    <p className="truncate text-xl font-semibold tabular-nums">
                        {view ? money(view.value) : <Skeleton className="h-7 w-24" />}
                    </p>
                </div>
                <button
                    type="button"
                    className={cn(
                        "min-w-0 rounded-lg border p-3 text-start",
                        low && "border-primary bg-primary/5"
                    )}
                    onClick={() => setLow(!low)}
                    aria-pressed={low}
                >
                    <p className={cn(settingType.small, "text-muted-foreground")}>
                        {t("stock.items.lowCount")}
                    </p>
                    <p
                        className={cn(
                            "text-xl font-semibold tabular-nums",
                            (view?.lowCount ?? 0) > 0 && "text-amber-700 dark:text-amber-400"
                        )}
                    >
                        {view ? format.number(view.lowCount) : <Skeleton className="h-7 w-10" />}
                    </p>
                </button>
            </div>

            {view ? (
                <label className="flex min-w-0 items-start gap-3 rounded-lg border p-3 text-sm">
                    <Switch
                        checked={view.venue.autoSoldOut}
                        onChange={toggleAuto}
                        aria-label={t("stock.autoSoldOut.label")}
                    />
                    <span className="min-w-0">
                        <span className="block font-medium">{t("stock.autoSoldOut.label")}</span>
                        <span className="block text-muted-foreground">
                            {t("stock.autoSoldOut.hint")}
                        </span>
                    </span>
                </label>
            ) : null}

            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Input
                    className="min-w-0 flex-1 basis-48"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder={t("stock.searchItems")}
                    aria-label={t("stock.searchItems")}
                />
                <Select
                    className="w-44"
                    value={category}
                    onValueChange={setCategory}
                    options={[
                        { value: "", label: t("stock.allCategories") },
                        ...(view?.categories ?? []).map((c) => ({ value: c, label: c }))
                    ]}
                    aria-label={t("stock.item.category")}
                />
                <label className="flex items-center gap-2 text-sm">
                    <Checkbox checked={low} onChange={(e) => setLow(e.target.checked)} />
                    {t("stock.items.lowOnly")}
                </label>
            </div>

            {view === undefined ? (
                <ListSkeleton count={3} framed />
            ) : view.items.length === 0 ? (
                <EmptyState
                    title={q || category || low ? t("stock.items.noMatch") : t("stock.items.empty")}
                    description={q || category || low ? undefined : t("stock.items.emptyHint")}
                />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                    {view.items.map((item) => (
                        <li key={item.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                            <div className="min-w-0 flex-1">
                                <p className="flex min-w-0 items-center gap-2">
                                    <span className="truncate font-medium" title={item.name}>
                                        {item.name}
                                    </span>
                                    {item.isLow ? (
                                        <Badge variant="warning" className="shrink-0">
                                            {t("stock.items.low")}
                                        </Badge>
                                    ) : null}
                                </p>
                                <p
                                    className={cn(
                                        settingType.small,
                                        "truncate text-muted-foreground"
                                    )}
                                >
                                    {[
                                        item.category,
                                        item.supplierName,
                                        item.productName
                                            ? t("stock.items.soldAs", { name: item.productName })
                                            : null
                                    ]
                                        .filter(Boolean)
                                        .join(" - ")}
                                </p>
                            </div>
                            <div className="shrink-0 text-end">
                                <p
                                    className={cn(
                                        "font-medium tabular-nums",
                                        item.onHand < 0 && "text-danger-ink"
                                    )}
                                >
                                    {qty(item.onHand, item.unit)}
                                </p>
                                <p
                                    className={cn(
                                        settingType.small,
                                        "tabular-nums text-muted-foreground"
                                    )}
                                >
                                    {money(item.value)}
                                </p>
                            </div>
                            <Button
                                variant="ghost"
                                className={TOUCH}
                                onClick={() => setMoving(item)}
                                aria-label={t("stock.move.open", { name: item.name })}
                                title={t("stock.move.open", { name: item.name })}
                            >
                                <ArrowLeftRight aria-hidden />
                            </Button>
                            <Button
                                variant="ghost"
                                className={TOUCH}
                                onClick={() => setEditing(item)}
                                aria-label={t("stock.item.edit", { name: item.name })}
                                title={t("stock.item.edit", { name: item.name })}
                            >
                                <Pencil aria-hidden />
                            </Button>
                        </li>
                    ))}
                </ul>
            )}
            {view?.more ? (
                <p className={cn(settingType.small, "text-muted-foreground")}>{t("stock.more")}</p>
            ) : null}

            {editing && view ? (
                <ItemDialog
                    item={editing === "new" ? null : editing}
                    venueId={view.venue.id}
                    currency={view.venue.currency}
                    onClose={() => setEditing(null)}
                    onSaved={load}
                />
            ) : null}
            {moving && view ? (
                <MovementDialog
                    item={moving}
                    venueId={view.venue.id}
                    onClose={() => setMoving(null)}
                    onSaved={load}
                />
            ) : null}
            {importing && view ? (
                <StockImportDialog
                    venueId={view.venue.id}
                    onClose={() => setImporting(false)}
                    onSaved={load}
                />
            ) : null}
        </section>
    );
}

/** Typed quantity text for a field: base units shown in `unit`, no grouping. */
function typedQuantity(
    format: ReturnType<typeof useHospitalityFormat>,
    base: number | null,
    unit: StockUnit
): string {
    return base === null
        ? ""
        : format.number(fromBase(base, unit), { maximumFractionDigits: 3, useGrouping: false });
}

function ItemDialog(props: {
    item: StockItemView | null;
    venueId: string;
    currency: string;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const i = props.item;
    const [name, setName] = useState(i?.name ?? "");
    const [unit, setUnit] = useState<StockUnit>(i?.unit ?? "unit");
    const [category, setCategory] = useState(i?.category ?? "");
    const [sku, setSku] = useState(i?.sku ?? "");
    const [barcode, setBarcode] = useState(i?.barcode ?? "");
    const [cost, setCost] = useState(i ? format.typed(i.cost) : "");
    const [supplierId, setSupplierId] = useState(i?.supplierId ?? "");
    const [productId, setProductId] = useState(i?.productId ?? "");
    const [low, setLow] = useState(typedQuantity(format, i?.low ?? null, unit));
    const [par, setPar] = useState(typedQuantity(format, i?.par ?? null, unit));
    const [suppliers, setSuppliers] = useState<Array<{ id: string; name: string }>>([]);
    const [productQ, setProductQ] = useState("");
    const [products, setProducts] = useState<Array<{ id: string; name: string }>>(
        i?.productId && i.productName ? [{ id: i.productId, name: i.productName }] : []
    );
    useEffect(() => {
        unwrap(() => readSuppliersAction({ take: 200 }), t("errors.loadFailed"))
            .then((a) => setSuppliers(a.suppliers))
            .catch(() => setSuppliers([]));
    }, [t]);
    useEffect(() => {
        const timer = setTimeout(
            () => {
                unwrap(
                    () => searchStockProductsAction({ q: productQ, take: 200 }),
                    t("errors.loadFailed")
                )
                    .then((a) =>
                        setProducts((was) => [
                            ...was.filter(
                                (p) => p.id === productId && !a.products.some((x) => x.id === p.id)
                            ),
                            ...a.products
                        ])
                    )
                    .catch(() => undefined);
            },
            productQ ? 250 : 0
        );
        return () => clearTimeout(timer);
    }, [productQ, productId, t]);
    const cents = cost.trim() === "" ? 0 : parsePrice(cost);
    const lowBase = low.trim() === "" ? null : typedBase(low, unit);
    const parBase = par.trim() === "" ? null : typedBase(par, unit);
    const ready =
        name.trim() !== "" &&
        cents !== null &&
        (low.trim() === "" || lowBase !== null) &&
        (par.trim() === "" || parBase !== null);
    const units = i ? STOCK_UNITS.filter((u) => compatible(u, i.unit)) : STOCK_UNITS;
    const archive = () =>
        i &&
        unwrap(() => archiveStockItemAction({ id: i.id }), t("errors.saveFailed"))
            .then(() => {
                props.onSaved();
                props.onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );
    return (
        <FormDialog
            title={i ? t("stock.item.editTitle") : t("stock.item.new")}
            ready={ready}
            onClose={props.onClose}
            submit={() =>
                unwrap(
                    () =>
                        saveStockItemAction({
                            id: i?.id ?? null,
                            name,
                            unit,
                            sku: sku || null,
                            barcode: barcode || null,
                            cost: cents ?? 0,
                            category,
                            productId: productId || null,
                            supplierId: supplierId || null,
                            venueId: props.venueId,
                            low: lowBase,
                            par: parBase
                        }),
                    t("errors.saveFailed")
                ).then(props.onSaved)
            }
        >
            <Field label={`${t("stock.item.name")} *`}>
                <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={120}
                    autoFocus
                />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("stock.item.unit")}>
                    <Select
                        value={unit}
                        onValueChange={(u) => setUnit(u as StockUnit)}
                        options={units.map((u) => ({ value: u, label: t(`stock.units.${u}`) }))}
                    />
                </Field>
                <Field label={t("stock.item.cost", { unit: t(`stock.unitShort.${unit}`) })}>
                    <Input
                        value={cost}
                        onChange={(e) => setCost(e.target.value)}
                        inputMode="decimal"
                        aria-invalid={cents === null || undefined}
                    />
                </Field>
            </div>
            <Field label={t("stock.item.category")}>
                <Input
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    maxLength={60}
                    placeholder={t("stock.item.categoryHint")}
                />
            </Field>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("stock.item.sku")}>
                    <Input value={sku} onChange={(e) => setSku(e.target.value)} maxLength={64} />
                </Field>
                <Field label={t("stock.item.barcode")}>
                    <Input
                        value={barcode}
                        onChange={(e) => setBarcode(e.target.value)}
                        maxLength={64}
                        inputMode="numeric"
                    />
                </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("stock.item.low")}>
                    <QuantityField
                        value={low}
                        onChange={setLow}
                        unit={unit}
                        itemUnit={unit}
                        label={t("stock.item.low")}
                    />
                </Field>
                <Field label={t("stock.item.par")}>
                    <QuantityField
                        value={par}
                        onChange={setPar}
                        unit={unit}
                        itemUnit={unit}
                        label={t("stock.item.par")}
                    />
                </Field>
            </div>
            <p className={cn(settingType.small, "text-muted-foreground")}>
                {t("stock.item.levelsHint")}
            </p>
            <Field label={t("stock.item.supplier")}>
                <Select
                    value={supplierId}
                    onValueChange={setSupplierId}
                    options={[
                        { value: "", label: t("stock.item.noSupplier") },
                        ...suppliers.map((s) => ({ value: s.id, label: s.name }))
                    ]}
                />
            </Field>
            <Field label={t("stock.item.product")}>
                <Input
                    value={productQ}
                    onChange={(e) => setProductQ(e.target.value)}
                    placeholder={t("stock.item.productSearch")}
                    aria-label={t("stock.item.productSearch")}
                />
                <Select
                    value={productId}
                    onValueChange={setProductId}
                    options={[
                        { value: "", label: t("stock.item.noProduct") },
                        ...products.map((p) => ({ value: p.id, label: p.name }))
                    ]}
                    aria-label={t("stock.item.product")}
                />
            </Field>
            <p className={cn(settingType.small, "text-muted-foreground")}>
                {t("stock.item.productHint")}
            </p>
            {i ? (
                <Button
                    type="button"
                    variant="outline"
                    className="self-start text-danger-ink"
                    onClick={() => void archive()}
                >
                    {t("stock.item.archive")}
                </Button>
            ) : null}
        </FormDialog>
    );
}

type MoveKind = "waste" | "adjust" | "purchase";

export function MovementDialog(props: {
    item: StockItemView | PickedItem;
    venueId: string;
    onClose: () => void;
    onSaved: () => void;
    kind?: MoveKind;
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const qty = useQuantity();
    const [kind, setKind] = useState<MoveKind>(props.kind ?? "waste");
    const [unit, setUnit] = useState<StockUnit>(props.item.unit);
    const [amount, setAmount] = useState("");
    const [reason, setReason] = useState<string>("expired");
    const [other, setOther] = useState("");
    const [cost, setCost] = useState(format.typed(props.item.cost));
    const id = useRef(randomUuid());
    const base = typedBase(amount, unit, kind === "adjust");
    const cents = cost.trim() === "" ? null : parsePrice(cost);
    const why =
        kind === "waste"
            ? reason === "other"
                ? other.trim()
                : t(`stock.waste.${reason as (typeof WASTE_REASONS)[number]}`)
            : other.trim();
    const ready =
        base !== null &&
        base !== 0 &&
        (kind !== "waste" || why !== "") &&
        (kind !== "purchase" || cents !== null);
    const onHand = "onHand" in props.item ? props.item.onHand : null;
    return (
        <FormDialog
            title={t("stock.move.title", { name: props.item.name })}
            ready={ready}
            onClose={props.onClose}
            submitLabel={t(`stock.move.save.${kind}`)}
            submit={() =>
                unwrap(
                    () =>
                        recordMovementAction({
                            id: id.current,
                            venueId: props.venueId,
                            itemId: props.item.id,
                            kind,
                            quantity: base ?? 0,
                            reason: why,
                            unitCost: kind === "purchase" ? cents : null
                        }),
                    t("errors.saveFailed")
                ).then(props.onSaved)
            }
        >
            {onHand !== null ? (
                <p className="text-sm text-muted-foreground">
                    {t("stock.move.onHand", { amount: qty(onHand, props.item.unit) })}
                </p>
            ) : null}
            <div
                className="flex min-w-0 gap-1 rounded-lg bg-muted/60 p-1"
                role="group"
                aria-label={t("stock.move.kind")}
            >
                {(["waste", "adjust", "purchase"] as const).map((k) => (
                    <Button
                        key={k}
                        type="button"
                        variant="ghost"
                        aria-pressed={kind === k}
                        className={cn(
                            TOUCH,
                            "flex-1",
                            kind === k && "bg-background shadow-sm hover:bg-background"
                        )}
                        onClick={() => setKind(k)}
                    >
                        {t(`stock.kinds.${k}`)}
                    </Button>
                ))}
            </div>
            <p className={cn(settingType.small, "text-muted-foreground")}>
                {t(`stock.move.hint.${kind}`)}
            </p>
            <Field label={t("stock.move.quantity")}>
                <QuantityField
                    value={amount}
                    onChange={setAmount}
                    unit={unit}
                    onUnit={setUnit}
                    itemUnit={props.item.unit}
                    label={t("stock.move.quantity")}
                    signed={kind === "adjust"}
                    autoFocus
                />
            </Field>
            {kind === "waste" ? (
                <Field label={t("stock.move.reason")}>
                    <Select
                        value={reason}
                        onValueChange={setReason}
                        options={[
                            ...WASTE_REASONS.map((r) => ({
                                value: r,
                                label: t(`stock.waste.${r}`)
                            })),
                            { value: "other", label: t("stock.waste.other") }
                        ]}
                    />
                </Field>
            ) : null}
            {kind !== "waste" || reason === "other" ? (
                <Field
                    label={kind === "waste" ? t("stock.move.reasonOther") : t("stock.move.note")}
                >
                    <Input
                        value={other}
                        onChange={(e) => setOther(e.target.value)}
                        maxLength={120}
                    />
                </Field>
            ) : null}
            {kind === "purchase" ? (
                <Field
                    label={t("stock.move.unitCost", {
                        unit: t(`stock.unitShort.${props.item.unit}`)
                    })}
                >
                    <Input
                        value={cost}
                        onChange={(e) => setCost(e.target.value)}
                        inputMode="decimal"
                        aria-invalid={cents === null || undefined}
                    />
                </Field>
            ) : null}
        </FormDialog>
    );
}

const { useChooseFiles } = hostUi.filePicker;
const STOCK_ACCEPT = ".csv,.xlsx,.xls,text/csv";

function StockImportDialog(props: { venueId: string; onClose: () => void; onSaved: () => void }) {
    const [choose, picker] = useChooseFiles();
    const t = useHospitalityT();
    const [read, setRead] = useState<StockImportRead | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const pickFile = async (file: File) => {
        try {
            const text = /\.xlsx?$/i.test(file.name)
                ? await xlsxToCsv(await file.arrayBuffer())
                : await file.text();
            const parsed = readStockRows(
                parseCsv(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
            );
            setRead(parsed);
            setFailed(parsed.named ? null : t("stock.import.noName"));
        } catch {
            setRead(null);
            setFailed(t("stock.import.unreadable"));
        }
    };
    const sample = () =>
        download(t("stock.import.sampleFile"), `﻿${t("stock.import.sampleCsv")}\r\n`);
    return (
        <FormDialog
            title={t("stock.import.title")}
            ready={Boolean(read && read.rows.length > 0)}
            onClose={props.onClose}
            submitLabel={
                read ? t("stock.import.apply", { count: read.rows.length }) : t("stock.import.open")
            }
            submit={() =>
                unwrap(
                    () => importStockAction({ venueId: props.venueId, rows: read?.rows ?? [] }),
                    t("errors.saveFailed")
                ).then(props.onSaved)
            }
        >
            <p className="text-sm text-muted-foreground">{t("stock.import.hint")}</p>
            <Button
                type="button"
                variant="outline"
                className="self-start"
                onClick={() =>
                    void choose({ accept: STOCK_ACCEPT, title: t("stock.import.title") }).then(
                        ([picked]) => (picked ? pickFile(picked) : undefined)
                    )
                }
            >
                <Upload aria-hidden /> {t("stock.import.file")}
            </Button>
            {picker}
            <Button type="button" variant="ghost" className="self-start" onClick={sample}>
                {t("stock.import.sample")}
            </Button>
            {failed ? (
                <p role="alert" className="text-sm text-danger-ink">
                    {failed}
                </p>
            ) : null}
            {read && read.named ? (
                <div className="flex flex-col gap-1 text-sm">
                    <p>{t("stock.import.ready", { count: read.rows.length })}</p>
                    {read.skipped.slice(0, 20).map((s) => (
                        <p key={s.line} className="text-muted-foreground">
                            {t("stock.import.skipped", {
                                line: s.line,
                                reason: t(`stock.import.why.${s.reason}`)
                            })}
                        </p>
                    ))}
                    {read.skipped.length > 20 ? (
                        <p className="text-muted-foreground">
                            {t("stock.import.moreSkipped", { count: read.skipped.length - 20 })}
                        </p>
                    ) : null}
                </div>
            ) : null}
        </FormDialog>
    );
}
