"use client";

/**
 * The menu's bulk tools: changing many prices at once, importing a menu from
 * another program, and the side-by-side view of a likely duplicate that both
 * the product form and the import show.
 *
 * Everything is worked out from the menu the screen already holds, so the
 * preview and the duplicate check answer as the person types; the server
 * checks the same things again before it writes.
 */

import { z } from "zod";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, Camera, Check, Copy, Plus, RefreshCw, Undo2, Upload, X } from "lucide-react";
import { Badge, Button, Checkbox, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, Select, cn, useToast } from "@polaris/ui";
import {
    applyBulkPriceAction,
    applyImportAction,
    lastPriceChangeAction,
    readImportMappingAction,
    undoPriceChangeAction
} from "../actions/catalog";
import { hostUi } from "@polaris/app-host/client";
import { xlsxToCsv } from "../model/catalog-xlsx";
import { decodeSheet, parseCsv, parsePrice } from "../model/catalog-csv";
import type { Duplicate, DuplicateReason } from "../model/duplicates";
import { BULK_KINDS, previewBulkChange, ROUNDING_RULES, type BulkChange, type RoundingRule } from "../model/bulk-price";

type BulkKind = (typeof BULK_KINDS)[number];
import * as imp from "../model/catalog-import";
import { unwrap, useHospitalityT } from "./i18n";
import { readMenuText } from "../model/menu-photo";
import type { CategoryView, MenuView, ProductView } from "../lib/catalog";

type Money = (cents: number) => string;

function Label({ text, children }: { text: string; children: ReactNode }) {
    return (
        <label className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="font-medium text-foreground">{text}</span>
            {children}
        </label>
    );
}

const REASON_ICON: Record<DuplicateReason, ReactNode> = {
    code: <Copy aria-hidden className="size-3.5 shrink-0" />,
    name: <Copy aria-hidden className="size-3.5 shrink-0" />,
    similar: <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
};

/** What is being added next to the product it looks like, one row per field, the matching values marked. */
export function DuplicateCompare(props: {
    candidate: { name: string; category: string; sku: string | null; price: number };
    duplicate: Duplicate<{ id: string; categoryId: string; name: string; sku: string | null; price: number }>;
    categoryName: (id: string) => string;
    money: Money;
}) {
    const t = useHospitalityT();
    const d = props.duplicate.product;
    const rows: Array<[string, string, string]> = [
        [t("product.name"), props.candidate.name, d.name],
        [t("product.category"), props.candidate.category, props.categoryName(d.categoryId)],
        [t("product.sku"), props.candidate.sku ?? "-", d.sku ?? "-"],
        [t("product.price"), props.money(props.candidate.price), props.money(d.price)]
    ];
    return (
        <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-background p-3">
            <Badge variant="warning" className="self-start">
                {REASON_ICON[props.duplicate.reason]} {t(`dup.reason.${props.duplicate.reason}`)}
            </Badge>
            <table className="w-full table-fixed text-sm">
                <thead>
                    <tr className="text-start text-muted-foreground">
                        <th className="w-1/4 pb-1 font-medium" />
                        <th className="pb-1 font-medium">{t("dup.this")}</th>
                        <th className="pb-1 font-medium">{t("dup.existing")}</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map(([label, mine, theirs]) => (
                        <tr key={label} className="border-t border-border">
                            <th scope="row" className="py-1 pe-2 text-start font-medium text-muted-foreground">{label}</th>
                            <td className="truncate py-1 pe-2 text-foreground" title={mine}>{mine}</td>
                            <td className={cn("truncate py-1 text-foreground", mine === theirs && "font-semibold")} title={theirs}>
                                {mine === theirs ? <Check aria-label={t("dup.same")} className="me-1 inline size-3.5" /> : null}
                                {theirs}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

/** A signed amount typed by hand: "-0,50", "+1", "2.5". Null when it is not one. */
function typedSigned(raw: string, percent: boolean): number | null {
    const text = raw.trim();
    const negative = text.startsWith("-");
    const body = text.replace(/^[+-]/, "");
    if (percent) {
        const n = Number(body.replace(",", "."));
        if (body === "" || !Number.isFinite(n) || n > 1000) return null;
        return Math.round(n * 100) * (negative ? -1 : 1);
    }
    const cents = parsePrice(body);
    return cents === null ? null : cents * (negative ? -1 : 1);
}

export function BulkPriceDialog(props: {
    menu: MenuView;
    money: Money;
    onClose: () => void;
    onSaved: () => void;
    /** The products picked on the menu: the change covers these and nothing else. */
    productIds?: ReadonlySet<string>;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [categoryIds, setCategoryIds] = useState<string[]>([]);
    const [search, setSearch] = useState("");
    const [kind, setKind] = useState<BulkKind>(props.productIds ? "set" : "percent");
    const [value, setValue] = useState("");
    const [rule, setRule] = useState<RoundingRule>("step5");
    const [excluded, setExcluded] = useState<Set<string>>(new Set());
    const [pending, setPending] = useState(false);
    const [last, setLast] = useState<{ id: string; count: number; actorName: string; undone: boolean } | null>(null);

    useEffect(() => {
        unwrap(() => lastPriceChangeAction(), t("errors.loadFailed"))
            .then((answer) => setLast(answer.last))
            .catch(() => setLast(null));
    }, [t]);

    // A price set by hand is a price: never signed, and 0 (free) is one.
    const amount = kind === "set" ? (value.trim().startsWith("-") ? null : parsePrice(value.trim())) : typedSigned(value, kind === "percent");
    const change: BulkChange | null = amount === null || (amount === 0 && kind !== "set") ? null : { kind, value: amount, rule: kind === "set" ? "none" : rule };
    const picked = props.productIds;
    const rows = useMemo(
        () => (change ? previewBulkChange(props.menu.products, picked ? { productIds: picked, excluded } : { categoryIds, search, excluded }, change) : []),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [props.menu.products, picked, categoryIds, search, excluded, kind, amount, rule]
    );
    const chosen = rows.filter((r) => !r.excluded);
    const ready = change !== null && chosen.length > 0 && !pending;

    const undo = (changeId: string) =>
        unwrap(() => undoPriceChangeAction({ changeId }), t("errors.saveFailed")).then((answer) => {
            props.onSaved();
            setLast((l) => (l && l.id === changeId ? { ...l, undone: true } : l));
            return answer.kept > 0 ? t("prices.undoneKept", { reverted: answer.reverted, kept: answer.kept }) : t("prices.undone", { count: answer.reverted });
        });

    const apply = () => {
        if (!ready || !change) return;
        setPending(true);
        unwrap(
            () => applyBulkPriceAction({ ...change, seen: chosen.map((r) => ({ id: r.id, price: r.from })) }),
            t("errors.saveFailed")
        )
            .then((answer) => {
                props.onSaved();
                props.onClose();
                const changeId = answer.changeId;
                toast.show({
                    title: t("prices.done", { count: answer.changed }),
                    life: 15_000,
                    actions: changeId
                        ? [
                              {
                                  label: t("prices.undo"),
                                  icon: <Undo2 aria-hidden />,
                                  run: () =>
                                      undo(changeId).then(
                                          (message) => (toast.show({ title: message }), null),
                                          (caught: Error) => caught.message
                                      )
                              }
                          ]
                        : undefined
                });
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setPending(false));
    };

    const toggleCategory = (id: string) => setCategoryIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
    const toggleRow = (id: string) =>
        setExcluded((set) => {
            const next = new Set(set);
            if (!next.delete(id)) next.add(id);
            return next;
        });

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("prices.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
                    {picked ? (
                        <p className="text-sm font-medium text-foreground">{t("bulkEdit.picked", { count: picked.size })}</p>
                    ) : (
                    <>
                    <div className="flex flex-col gap-1.5">
                        <span className="text-sm font-medium text-foreground">{t("prices.which")}</span>
                        <div className="flex flex-wrap gap-1.5">
                            <CategoryToggle on={categoryIds.length === 0} label={t("menu.all")} onClick={() => setCategoryIds([])} />
                            {props.menu.categories.map((c) => (
                                <CategoryToggle key={c.id} on={categoryIds.includes(c.id)} label={c.name} onClick={() => toggleCategory(c.id)} />
                            ))}
                        </div>
                    </div>
                    <Label text={t("prices.search")}>
                        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("prices.searchHint")} maxLength={80} />
                    </Label>
                    </>
                    )}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <Label text={t("prices.how")}>
                            <Select
                                value={kind}
                                onValueChange={(k) => setKind(k as BulkKind)}
                                options={BULK_KINDS.map((k) => ({ value: k, label: t(`prices.kinds.${k}`) }))}
                            />
                        </Label>
                        <Label text={`${t("prices.value")} *`}>
                            <Input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" placeholder={kind === "percent" ? "5" : kind === "set" ? "2,50" : "0,50"} />
                        </Label>
                        <Label text={t("prices.rounding")}>
                            <Select value={kind === "set" ? "none" : rule} disabled={kind === "set"} onValueChange={(r) => setRule(r as RoundingRule)} options={ROUNDING_RULES.map((r) => ({ value: r, label: t(`prices.rule.${r}`) }))} />
                        </Label>
                    </div>
                    <p className="text-sm text-muted-foreground">{t("prices.hint")}</p>
                    {value.trim() !== "" && amount === null ? <p className="text-sm text-danger-ink">{t("prices.badValue")}</p> : null}
                    {change ? (
                        rows.length === 0 ? (
                            <p className="rounded-md border border-border p-3 text-sm text-foreground">{t("prices.nothing")}</p>
                        ) : (
                            <ul className="flex flex-col divide-y divide-border rounded-md border border-border" aria-label={t("prices.preview")}>
                                {rows.map((r) => (
                                    <li key={r.id} className="flex min-w-0 items-center gap-3 px-3 py-2">
                                        <Checkbox checked={!r.excluded} onChange={() => toggleRow(r.id)} aria-label={r.name} />
                                        <span className={cn("min-w-0 flex-1 truncate text-sm text-foreground", r.excluded && "line-through")} title={r.name}>
                                            {r.name}
                                        </span>
                                        <span className="flex shrink-0 items-center gap-1.5 text-sm tabular-nums text-foreground">
                                            <span className="line-through decoration-1">{props.money(r.from)}</span>
                                            <ArrowRight aria-label={t("prices.becomes")} className="size-3.5" />
                                            <span className="font-semibold">{props.money(r.to)}</span>
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        )
                    ) : null}
                    {last && !last.undone ? (
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3 text-sm">
                            <span className="min-w-0 text-foreground">{t("prices.last", { count: last.count, name: last.actorName || "-" })}</span>
                            <Button
                                variant="outline"
                                onClick={() =>
                                    void undo(last.id).then(
                                        (message) => toast.show({ title: message }),
                                        (caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message })
                                    )
                                }
                            >
                                <Undo2 aria-hidden /> {t("prices.undo")}
                            </Button>
                        </div>
                    ) : null}
                </div>
                <DialogFooter className="flex-wrap items-center gap-2">
                    <span className="me-auto text-sm text-foreground">{change ? t("prices.willChange", { count: chosen.length }) : t("prices.needValue")}</span>
                    <Button variant="ghost" onClick={props.onClose}>{t("actions.cancel")}</Button>
                    <Button aria-disabled={!ready} className={ready ? undefined : "opacity-60"} onClick={apply}>
                        {t("prices.apply")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function CategoryToggle(props: { on: boolean; label: string; onClick: () => void }) {
    return (
        <button
            type="button"
            aria-pressed={props.on}
            onClick={props.onClick}
            className={cn(
                "flex max-w-full items-center gap-1 truncate rounded-full border px-2.5 py-1 text-sm text-foreground",
                props.on ? "border-primary bg-primary/10 font-medium" : "border-border bg-background"
            )}
        >
            {props.on ? <Check aria-hidden className="size-3.5 shrink-0" /> : null}
            <span className="truncate" title={props.label}>{props.label}</span>
        </button>
    );
}

const IMPORT_ACCEPT = ".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const { useChooseFiles } = hostUi.filePicker;
const REQUIRED: readonly imp.ImportField[] = ["name", "category", "price"];
const MAX_ROWS = 5000;
const MENU_PHOTOS = "/api/hospitality/menu-photos";
const MAX_PHOTOS = 20;

/** Where a photo is read from; the server only knows the spreadsheet sources. */
type ImportMode = imp.ImportSource | "photos";

type PhotoError =
    | "notConfigured"
    | "unsupported"
    | "tooLarge"
    | "unreadable"
    | "limit"
    | "rateLimited"
    | "providerAuth"
    | "providerError"
    | "busy"
    | "forbidden";

/** The reader's refusal codes, as the keys of their sentences. */
const PHOTO_ERRORS: Record<string, PhotoError> = {
    "not-configured": "notConfigured",
    unsupported: "unsupported",
    "too-large": "tooLarge",
    unreadable: "unreadable",
    limit: "limit",
    "rate-limited": "rateLimited",
    "provider-auth": "providerAuth",
    "provider-error": "providerError",
    busy: "busy",
    forbidden: "forbidden"
};

const photoAnswer = z.object({ text: z.string() }).or(z.object({ error: z.string() }));

/** Reads one photo into text, or throws the key of the sentence that says why not. */
async function readMenuPhoto(photo: File): Promise<string> {
    const response = await fetch(MENU_PHOTOS, {
        method: "POST",
        body: photo,
        headers: { "content-type": photo.type || "application/octet-stream" }
    });
    const parsed = photoAnswer.safeParse(await response.json().catch(() => null));
    if (parsed.success && "text" in parsed.data) return parsed.data.text;
    const code = parsed.success && "error" in parsed.data ? parsed.data.error : "provider-error";
    throw new Error(PHOTO_ERRORS[code] ?? "providerError");
}

const STATUS_BADGE: Record<imp.PlanStatus, { variant: "success" | "primary" | "neutral" | "warning"; icon: ReactNode }> = {
    create: { variant: "success", icon: <Plus aria-hidden className="size-3.5" /> },
    update: { variant: "primary", icon: <RefreshCw aria-hidden className="size-3.5" /> },
    unchanged: { variant: "neutral", icon: <Check aria-hidden className="size-3.5" /> },
    review: { variant: "warning", icon: <AlertTriangle aria-hidden className="size-3.5" /> }
};

export function toMenuProducts(products: readonly ProductView[]): Array<imp.MenuProduct & { price: number }> {
    return products.map((p) => ({ ...p, price: p.menuPrice }));
}

/**
 * Import in four steps: the file (and the program it came from), the columns,
 * the review of what will change and of every likely duplicate, and the report.
 * Nothing is written before the person presses Import on the review.
 */
export function ImportDialog(props: { menu: MenuView; money: Money; onClose: () => void; onSaved: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [choose, picker] = useChooseFiles();
    const [step, setStep] = useState<"file" | "columns" | "review" | "done">("file");
    const [source, setSource] = useState<ImportMode>("auto");
    const [file, setFile] = useState("");
    const [rows, setRows] = useState<string[][] | null>(null);
    const [mapping, setMapping] = useState<imp.ColumnMapping>({});
    const [choices, setChoices] = useState<Map<number, imp.ReviewChoice>>(new Map());
    const [pending, setPending] = useState(false);
    const [report, setReport] = useState<imp.ImportReport | null>(null);
    const [photoRead, setPhotoRead] = useState<imp.ImportRead | null>(null);
    const [canReadPhotos, setCanReadPhotos] = useState<boolean | null>(null);
    const [reading, setReading] = useState<{ n: number; total: number } | null>(null);

    const photos = source === "photos";
    const sheet: imp.ImportSource = photos ? "generic" : source;
    const headers = rows?.[0] ?? [];
    const key = rows ? imp.mappingKey(sheet, headers) : "";
    const missing = REQUIRED.filter((f) => typeof mapping[f] !== "number");
    const products = useMemo(() => toMenuProducts(props.menu.products), [props.menu.products]);
    const categoryName = (id: string) => props.menu.categories.find((c: CategoryView) => c.id === id)?.name ?? "";
    const read = useMemo(() => {
        if (step === "file") return null;
        if (photos) return photoRead;
        return rows ? imp.readImportRows(rows, mapping, sheet) : null;
    }, [rows, mapping, sheet, step, photos, photoRead]);

    // Whether a vision model is set up is only asked once photos are picked as the source.
    useEffect(() => {
        if (!photos || canReadPhotos !== null) return;
        fetch(MENU_PHOTOS)
            .then((response) => response.json())
            .then((answer: unknown) => setCanReadPhotos(z.object({ images: z.boolean() }).safeParse(answer).data?.images ?? false))
            .catch(() => setCanReadPhotos(false));
    }, [photos, canReadPhotos]);

    const readPhotos = async (picked: File[]) => {
        if (picked.length === 0) return;
        if (picked.length > MAX_PHOTOS) return void toast.show({ title: t("import.photos.tooMany", { max: MAX_PHOTOS }) });
        const texts: string[] = [];
        try {
            for (const [index, photo] of picked.entries()) {
                setReading({ n: index + 1, total: picked.length });
                texts.push(await readMenuPhoto(photo));
            }
        } catch (caught) {
            // A dropped connection throws the browser's own message, which is no sentence of ours.
            const message = caught instanceof Error ? caught.message : "";
            const why = Object.values(PHOTO_ERRORS).find((key) => key === message) ?? "providerError";
            if (why === "notConfigured") setCanReadPhotos(false);
            return void toast.show({ title: t("import.photos.failed", { n: texts.length + 1 }), body: t(`import.photos.errors.${why}`) });
        } finally {
            setReading(null);
        }
        const labels = {
            category: t("import.photos.labels.category"),
            size: t("import.photos.labels.size"),
            variant: t("import.photos.labels.variant")
        };
        const result = readMenuText(texts.join("\n\n"), labels);
        if (result.rows.length === 0) return void toast.show({ title: t("import.photos.none") });
        setPhotoRead(result);
        setFile(t("import.photos.count", { count: picked.length }));
        setChoices(new Map());
        setStep("review");
    };
    const plan = useMemo(() => (read ? imp.planImport(read.rows, products, props.menu.categories) : []), [read, products, props.menu.categories]);
    const review = plan.filter((p) => p.status === "review");
    const undecided = review.filter((p) => !choices.has(p.row.row)).length;
    const count = (status: imp.PlanStatus) => plan.filter((p) => p.status === status).length;

    const load = (text: string) => {
        const parsed = parseCsv(text);
        if (parsed.length < 2) return void toast.show({ title: t("import.empty") });
        if (parsed.length - 1 > MAX_ROWS) return void toast.show({ title: t("import.tooMany", { max: MAX_ROWS }) });
        const head = parsed[0] ?? [];
        setRows(parsed);
        setMapping(imp.guessMapping(head, sheet));
        setChoices(new Map());
        setStep("columns");
        // A match kept from an earlier file with the same headers wins over the guess.
        unwrap(() => readImportMappingAction({ key: imp.mappingKey(sheet, head) }), t("errors.loadFailed"))
            .then((answer) => answer.columns && setMapping((m) => ({ ...m, ...(answer.columns as imp.ColumnMapping) })))
            .catch(() => undefined);
    };

    const run = () => {
        if (!read || undecided > 0 || pending || read.rows.length === 0) return;
        setPending(true);
        unwrap(
            () =>
                applyImportAction({
                    source: sheet,
                    rows: read.rows,
                    choices: [...choices.entries()].map(([row, choice]) => ({ row, choice })),
                    // A photo has no columns, so there is no match to keep for the next file.
                    mapping: photos ? null : { key, columns: mapping }
                }),
            t("errors.saveFailed")
        )
            .then((answer) => {
                setReport({ ...answer.report, skipped: [...read.skipped, ...answer.report.skipped].sort((a, b) => a.row - b.row) });
                setStep("done");
                props.onSaved();
            })
            .catch((caught: Error) => toast.show({ title: t("errors.saveFailed"), body: caught.message }))
            .finally(() => setPending(false));
    };

    const decideAll = (action: "keep" | "skip") => setChoices((c) => new Map([...c, ...review.map((p) => [p.row.row, { action }] as const)]));
    const decide = (row: number, choice: imp.ReviewChoice) => setChoices((c) => new Map(c).set(row, choice));
    const sample = (index: number) => (rows?.[1]?.[index] ?? "").slice(0, 40);

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90vh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t(`import.step.${step}`)}</DialogTitle>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
                    {step === "file" ? (
                        <>
                            <p className="text-sm text-muted-foreground">{t("import.hint")}</p>
                            <Label text={t("import.source")}>
                                <Select
                                    value={source}
                                    onValueChange={(s) => setSource(s as ImportMode)}
                                    options={[...imp.IMPORT_SOURCES, "photos" as const].map((s) => ({ value: s, label: t(`import.sources.${s}`) }))}
                                />
                            </Label>
                            <p className="text-sm text-foreground">{t(`import.about.${source}`)}</p>
                            {photos ? (
                                <>
                                    {canReadPhotos === false ? (
                                        <p className="text-sm text-muted-foreground">
                                            {t("import.photos.notConfigured")}{" "}
                                            <Link href="/admin/apps/polar/settings/providers" className="text-foreground underline underline-offset-2">
                                                {t("import.photos.openPolar")}
                                            </Link>
                                        </p>
                                    ) : null}
                                    <Button
                                        variant="outline"
                                        className={cn("self-start", (canReadPhotos !== true || reading) && "opacity-60")}
                                        aria-disabled={canReadPhotos !== true || reading !== null}
                                        onClick={() => {
                                            if (canReadPhotos !== true || reading) return;
                                            void choose({ accept: "image/*", multiple: true, title: t("import.title") }).then(readPhotos);
                                        }}
                                    >
                                        <Camera aria-hidden /> {t("import.photos.choose")}
                                    </Button>
                                    {reading ? (
                                        <p role="status" className="text-sm text-muted-foreground">
                                            {t("import.photos.reading", { n: reading.n, total: reading.total })}
                                        </p>
                                    ) : null}
                                </>
                            ) : (
                            <Button
                                variant="outline"
                                className="self-start"
                                onClick={() =>
                                    void choose({ accept: IMPORT_ACCEPT, title: t("import.title") }).then(([picked]) => {
                                        if (!picked) return;
                                        setFile(picked.name);
                                        const text = /\.xlsx$/i.test(picked.name) ? picked.arrayBuffer().then((bytes) => xlsxToCsv(bytes)) : picked.arrayBuffer().then(decodeSheet);
                                        text.then(load).catch(() => toast.show({ title: t("import.unreadable") }));
                                    })
                                }
                            >
                                <Upload aria-hidden /> {t("import.choose")}
                            </Button>
                            )}
                            {picker}
                        </>
                    ) : null}
                    {step === "columns" ? (
                        <>
                            <p className="truncate text-sm text-foreground" title={file}>{t("import.columnsHint", { file, rows: (rows?.length ?? 1) - 1 })}</p>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                {imp.IMPORT_FIELDS.filter((f) => f !== "type" || typeof mapping.type === "number").map((field) => (
                                    <Label key={field} text={`${t(`import.field.${field}`)}${REQUIRED.includes(field) ? " *" : ""}`}>
                                        <Select
                                            value={typeof mapping[field] === "number" ? String(mapping[field]) : "none"}
                                            onValueChange={(v) => setMapping((m) => ({ ...m, [field]: v === "none" ? null : Number(v) }))}
                                            options={[
                                                { value: "none", label: t("import.notInFile") },
                                                ...headers.map((h, i) => ({ value: String(i), label: sample(i) ? `${h || "-"} (${sample(i)})` : h || "-" }))
                                            ]}
                                        />
                                    </Label>
                                ))}
                            </div>
                            {missing.length > 0 ? (
                                <p className="flex items-center gap-1.5 text-sm text-foreground">
                                    <AlertTriangle aria-hidden className="size-4 shrink-0 text-warning-ink" />
                                    {t("import.needColumns", { fields: missing.map((f) => t(`import.field.${f}`)).join(", ") })}
                                </p>
                            ) : null}
                        </>
                    ) : null}
                    {step === "review" && read ? (
                        <>
                            <div className="flex flex-wrap gap-2" role="status">
                                {(["create", "update", "unchanged", "review"] as const).map((s) => (
                                    <Badge key={s} variant={STATUS_BADGE[s].variant}>
                                        {STATUS_BADGE[s].icon} {t(`import.status.${s}`, { count: count(s) })}
                                    </Badge>
                                ))}
                                {read.skipped.length > 0 ? (
                                    <Badge variant="danger">
                                        <X aria-hidden className="size-3.5" /> {t("import.status.skipped", { count: read.skipped.length })}
                                    </Badge>
                                ) : null}
                            </div>
                            {read.defaultTax ? <p className="text-sm text-foreground">{t("import.defaultTax")}</p> : null}
                            {read.ignored.length > 0 ? (
                                <p className="truncate text-sm text-muted-foreground" title={read.ignored.join(", ")}>
                                    {t("import.ignored", { columns: read.ignored.slice(0, 8).join(", ") })}
                                </p>
                            ) : null}
                            {review.length > 0 ? (
                                <>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="me-auto text-sm font-medium text-foreground">{t("import.reviewTitle", { count: review.length })}</span>
                                        <Button variant="outline" onClick={() => decideAll("keep")}>{t("dup.keepAll")}</Button>
                                        <Button variant="outline" onClick={() => decideAll("skip")}>{t("dup.skipAll")}</Button>
                                    </div>
                                    {review.map((p) => {
                                        const top = p.duplicates[0];
                                        if (!top) return null;
                                        const choice = choices.get(p.row.row);
                                        return (
                                            <div key={p.row.row} className="flex flex-col gap-2">
                                                <span className="text-sm text-muted-foreground">{t("import.row", { row: p.row.row })}</span>
                                                <DuplicateCompare
                                                    candidate={{ name: p.row.name, category: p.row.category, sku: p.row.sku, price: p.row.price }}
                                                    duplicate={top}
                                                    categoryName={categoryName}
                                                    money={props.money}
                                                />
                                                <div className="flex flex-wrap gap-2" role="group" aria-label={t("import.row", { row: p.row.row })}>
                                                    <ChoiceButton on={choice?.action === "merge"} onClick={() => decide(p.row.row, { action: "merge", productId: top.product.id })}>
                                                        <RefreshCw aria-hidden /> {t("dup.merge")}
                                                    </ChoiceButton>
                                                    <ChoiceButton on={choice?.action === "keep"} onClick={() => decide(p.row.row, { action: "keep" })}>
                                                        <Plus aria-hidden /> {t("dup.keep")}
                                                    </ChoiceButton>
                                                    <ChoiceButton on={choice?.action === "skip"} onClick={() => decide(p.row.row, { action: "skip" })}>
                                                        <X aria-hidden /> {t("dup.skip")}
                                                    </ChoiceButton>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </>
                            ) : null}
                            {read.skipped.length > 0 ? <SkippedList skipped={read.skipped} /> : null}
                        </>
                    ) : null}
                    {step === "done" && report ? (
                        <>
                            <div className="flex flex-wrap gap-2" role="status">
                                <Badge variant="success"><Plus aria-hidden className="size-3.5" /> {t("import.report.created", { count: report.created })}</Badge>
                                <Badge variant="primary"><RefreshCw aria-hidden className="size-3.5" /> {t("import.report.updated", { count: report.updated })}</Badge>
                                <Badge variant="neutral"><Check aria-hidden className="size-3.5" /> {t("import.report.unchanged", { count: report.unchanged })}</Badge>
                                {report.skipped.length > 0 ? (
                                    <Badge variant="danger"><X aria-hidden className="size-3.5" /> {t("import.status.skipped", { count: report.skipped.length })}</Badge>
                                ) : null}
                            </div>
                            {report.categories > 0 ? <p className="text-sm text-foreground">{t("import.report.categories", { count: report.categories })}</p> : null}
                            {report.skipped.length > 0 ? <SkippedList skipped={report.skipped} /> : null}
                        </>
                    ) : null}
                </div>
                <DialogFooter className="flex-wrap items-center gap-2">
                    {step === "review" && undecided > 0 ? (
                        <span className="me-auto text-sm text-foreground">{t("import.undecided", { count: undecided })}</span>
                    ) : null}
                    {step === "done" ? (
                        <Button onClick={props.onClose}>{t("actions.close")}</Button>
                    ) : (
                        <>
                            <Button variant="ghost" onClick={step === "file" ? props.onClose : () => setStep(step === "review" && !photos ? "columns" : "file")}>
                                {step === "file" ? t("actions.cancel") : t("import.back")}
                            </Button>
                            {step === "columns" ? (
                                <Button aria-disabled={missing.length > 0} className={missing.length > 0 ? "opacity-60" : undefined} onClick={() => missing.length === 0 && setStep("review")}>
                                    {t("import.next")}
                                </Button>
                            ) : null}
                            {step === "review" ? (
                                <Button aria-disabled={undecided > 0 || pending || !read?.rows.length} className={undecided > 0 || pending ? "opacity-60" : undefined} onClick={run}>
                                    {t("import.run")}
                                </Button>
                            ) : null}
                        </>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function ChoiceButton(props: { on: boolean; onClick: () => void; children: ReactNode }) {
    return (
        <Button variant={props.on ? "primary" : "outline"} aria-pressed={props.on} onClick={props.onClick}>
            {props.on ? <Check aria-hidden /> : null}
            {props.children}
        </Button>
    );
}

function SkippedList({ skipped }: { skipped: imp.ImportReport["skipped"] }) {
    const t = useHospitalityT();
    return (
        <details className="rounded-md border border-border p-3 text-sm">
            <summary className="cursor-pointer font-medium text-foreground">{t("import.skippedTitle", { count: skipped.length })}</summary>
            <ul className="mt-2 flex flex-col gap-1">
                {skipped.slice(0, 200).map((s) => (
                    <li key={`${s.row}-${s.reason}`} className="text-foreground">
                        {t("import.row", { row: s.row })}: {t(`import.reason.${s.reason}`)}
                    </li>
                ))}
            </ul>
        </details>
    );
}
