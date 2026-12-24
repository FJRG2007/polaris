"use client";

/**
 * Two menu tools opened from the menu's "...":
 *
 * - Duplicates: the products that are the same beyond doubt
 *   (model/duplicates duplicateGroups - same code, or same name, category and
 *   price), each group with the product to keep and Merge, or Keep both.
 *   Nothing is merged on its own; "Keep both" is remembered on this browser.
 * - Copy prices to another venue: one venue's own prices and sold-out marks
 *   copied to another, previewed product by product, applied together, with Undo.
 * - Import or export items: a venue's items (categories, options, prices)
 *   saved to a file, or brought from another venue or a file into this one,
 *   previewed with the duplicate rule, written together, with Undo.
 */

import { TOUCH } from "./touch";
import { Field } from "./menu-screen";
import type { MenuView } from "../lib/catalog";
import { download } from "./stock-shared";
import { ArrowRight, Download, Undo2, Upload } from "lucide-react";
import { unwrap, useHospitalityT } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import type { VenueCopyRow } from "../lib/catalog-tools";
import type { ImportPreview } from "../lib/menu-transfer";
import { readMenuBundle, type ImportAction, type MenuBundle } from "../model/menu-bundle";
import { duplicateGroups, groupKey, type DuplicateGroup } from "../model/duplicates";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Select, cn, useToast } from "@polaris/ui";
import * as actions from "../actions/catalog";
import { hostUi } from "@polaris/app-host/client";

const { useChooseFiles } = hostUi.filePicker;

type Money = (cents: number) => string;

const KEPT_KEY = "hospitality:duplicates-kept";

function readKept(): Set<string> {
    try {
        const raw = window.localStorage.getItem(KEPT_KEY);
        return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
        return new Set();
    }
}

/** The groups the menu holds that nobody chose to keep apart. */
export function useDuplicateGroups(menu: MenuView | null) {
    const [kept, setKept] = useState<Set<string>>(() => new Set());
    useEffect(() => setKept(readKept()), []);
    const groups = useMemo(
        () => (menu ? duplicateGroups(menu.products.map((p) => ({ ...p, price: p.menuPrice }))).filter((g) => !kept.has(groupKey(g))) : []),
        [menu, kept]
    );
    const keepBoth = (group: DuplicateGroup) => {
        const next = new Set(kept).add(groupKey(group));
        setKept(next);
        try {
            window.localStorage.setItem(KEPT_KEY, JSON.stringify([...next].slice(-500)));
        } catch {
            // Not remembered: the group is offered again next time.
        }
    };
    return { groups, keepBoth };
}

export function DuplicatesDialog(props: { menu: MenuView; money: Money; onClose: () => void; onSaved: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const { groups, keepBoth } = useDuplicateGroups(props.menu);
    const [keep, setKeep] = useState<Record<string, string>>({});
    const [pending, setPending] = useState<string | null>(null);
    const categoryName = new Map(props.menu.categories.map((c) => [c.id, c.name]));

    const merge = async (group: DuplicateGroup) => {
        const key = groupKey(group);
        const keepId = keep[key] ?? group.products[0]!.id;
        setPending(key);
        try {
            for (const p of group.products) {
                if (p.id !== keepId) await unwrap(() => actions.mergeProductsAction({ keepId, dropId: p.id }), t("errors.saveFailed"));
            }
            toast.show({ title: t("duplicates.merged", { name: group.products[0]!.name }) });
            props.onSaved();
        } catch (caught) {
            toast.show({ title: t("errors.saveFailed"), body: (caught as Error).message });
            props.onSaved();
        } finally {
            setPending(null);
        }
    };

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("duplicates.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
                    <p className="text-sm text-muted-foreground">{t("duplicates.hint")}</p>
                    {groups.length === 0 ? (
                        <p className="rounded-md border border-dashed p-3 text-sm text-foreground">{t("duplicates.none")}</p>
                    ) : (
                        groups.map((group) => {
                            const key = groupKey(group);
                            const chosen = keep[key] ?? group.products[0]!.id;
                            return (
                                <section key={key} className="flex min-w-0 flex-col gap-2 rounded-md border p-3" data-duplicate-group={key}>
                                    <h3 className="text-sm font-medium text-foreground">{t(`duplicates.reason.${group.reason}`)}</h3>
                                    <div className="flex flex-col gap-1.5" role="radiogroup" aria-label={t("duplicates.keep")}>
                                        {group.products.map((p) => (
                                            <button
                                                key={p.id}
                                                type="button"
                                                role="radio"
                                                aria-checked={chosen === p.id}
                                                onClick={() => setKeep({ ...keep, [key]: p.id })}
                                                className={cn(
                                                    "flex min-w-0 items-center gap-3 rounded-md border px-3 py-2 text-start text-sm text-foreground",
                                                    TOUCH,
                                                    chosen === p.id ? "border-primary bg-primary/10" : "bg-background"
                                                )}
                                            >
                                                <span className="min-w-0 flex-1 truncate font-medium" title={p.name}>{p.name}</span>
                                                <span className="shrink-0 truncate text-xs text-muted-foreground">{categoryName.get(p.categoryId) ?? ""}</span>
                                                {p.sku ? <span className="shrink-0 text-xs text-muted-foreground">{p.sku}</span> : null}
                                                <span className="shrink-0 tabular-nums">{props.money(p.price)}</span>
                                                {chosen === p.id ? <span className="shrink-0 text-xs font-semibold">{t("duplicates.kept")}</span> : null}
                                            </button>
                                        ))}
                                    </div>
                                    <div className="flex flex-wrap justify-end gap-2">
                                        <Button variant="ghost" className={TOUCH} onClick={() => keepBoth(group)}>{t("duplicates.keepBoth")}</Button>
                                        <Button className={TOUCH} aria-disabled={pending !== null} onClick={() => pending === null && void merge(group)}>
                                            {t("duplicates.merge", { count: group.products.length - 1 })}
                                        </Button>
                                    </div>
                                </section>
                            );
                        })
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}

export function VenueCopyDialog(props: { menu: MenuView; money: Money; onClose: () => void; onSaved: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const venues = props.menu.venues;
    const [sourceId, setSourceId] = useState(props.menu.venueId ?? "");
    const [targetId, setTargetId] = useState("");
    const [rows, setRows] = useState<VenueCopyRow[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [pending, setPending] = useState(false);

    useEffect(() => {
        setRows(null);
        setFailed(null);
        if (!sourceId || !targetId || sourceId === targetId) return;
        let live = true;
        unwrap(() => actions.previewVenueCopyAction({ sourceId, targetId }), t("errors.loadFailed"))
            .then((answer) => live && setRows(answer.rows))
            .catch((caught: Error) => live && setFailed(caught.message));
        return () => {
            live = false;
        };
    }, [sourceId, targetId, t]);

    const price = (cents: number | null) => (cents === null ? t("venueCopy.menuPrice") : props.money(cents));
    const ready = !pending && rows !== null && rows.length > 0;
    const apply = () => {
        if (!ready || !rows) return;
        setPending(true);
        unwrap(() => actions.applyVenueCopyAction({ sourceId, targetId, seen: rows }), t("errors.saveFailed"))
            .then((answer) => {
                props.onSaved();
                props.onClose();
                const changeId = answer.changeId;
                toast.show({
                    title: t("venueCopy.done", { count: answer.changed }),
                    life: 15_000,
                    actions: changeId
                        ? [
                              {
                                  label: t("bulkEdit.undo"),
                                  icon: <Undo2 aria-hidden />,
                                  run: () =>
                                      unwrap(() => actions.undoVenueCopyAction({ changeId }), t("errors.saveFailed")).then(
                                          (undone) => (props.onSaved(), toast.show({ title: t("bulkEdit.undone", { count: undone.reverted }) }), null),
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

    const options = venues.map((v) => ({ value: v.id, label: v.name }));
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("venueCopy.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
                    <p className="text-sm text-muted-foreground">{t("venueCopy.hint")}</p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field label={`${t("venueCopy.from")} *`}>
                            <Select value={sourceId} onValueChange={setSourceId} options={options} placeholder={t("venueCopy.from")} />
                        </Field>
                        <Field label={`${t("venueCopy.to")} *`}>
                            <Select value={targetId} onValueChange={setTargetId} options={options.filter((o) => o.value !== sourceId)} placeholder={t("venueCopy.to")} />
                        </Field>
                    </div>
                    {failed ? <p className="text-sm text-danger-ink">{failed}</p> : null}
                    {rows === null ? null : rows.length === 0 ? (
                        <p className="rounded-md border border-dashed p-3 text-sm text-foreground">{t("venueCopy.same")}</p>
                    ) : (
                        <ul className="flex flex-col divide-y rounded-md border" aria-label={t("prices.preview")}>
                            {rows.map((r) => (
                                <li key={r.productId} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm text-foreground">
                                    <span className="min-w-0 flex-1 truncate" title={r.name}>{r.name}</span>
                                    {r.fromPrice !== r.toPrice ? (
                                        <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                                            <span className="line-through decoration-1">{price(r.fromPrice)}</span>
                                            <ArrowRight aria-label={t("prices.becomes")} className="size-3.5" />
                                            <span className="font-semibold">{price(r.toPrice)}</span>
                                        </span>
                                    ) : null}
                                    {r.fromAvailable !== r.toAvailable ? (
                                        <span className="shrink-0 text-xs font-semibold">{r.toAvailable ? t("menu.backOn") : t("menu.soldOut")}</span>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                <DialogFooter className="flex-wrap items-center gap-2">
                    <Button variant="ghost" className={TOUCH} onClick={props.onClose}>{t("actions.cancel")}</Button>
                    <Button aria-disabled={!ready} className={cn(TOUCH, ready ? undefined : "opacity-60")} onClick={apply} data-primary-action>
                        {t("venueCopy.apply", { count: rows?.length ?? 0 })}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

const FROM_FILE = "file";
/** Bigger than any menu file this writes (5,000 items), small enough to read in the browser. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

export function MenuTransferDialog(props: { menu: MenuView; money: Money; onClose: () => void; onSaved: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const venueId = props.menu.venueId ?? "";
    const others = props.menu.venues.filter((v) => v.id !== venueId);
    const [source, setSource] = useState(others[0]?.id ?? FROM_FILE);
    const [bundle, setBundle] = useState<MenuBundle | null>(null);
    const [fileName, setFileName] = useState<string | null>(null);
    const [choose, picker] = useChooseFiles();
    const [areas, setAreas] = useState<{ id: string; name: string }[]>([]);
    const [areaId, setAreaId] = useState("");
    const [preview, setPreview] = useState<ImportPreview | null>(null);
    const [choices, setChoices] = useState<Record<string, ImportAction>>({});
    const [failed, setFailed] = useState<string | null>(null);
    const [pending, setPending] = useState(false);

    useEffect(() => {
        let live = true;
        unwrap(() => actions.readOptionAreasAction(), t("errors.loadFailed"))
            .then((answer) => live && setAreas(answer.areas.filter((a) => a.venueId === venueId)))
            .catch(() => undefined);
        return () => {
            live = false;
        };
    }, [venueId, t]);

    // Another venue's items are read from it; a file's once it is picked.
    useEffect(() => {
        setBundle(null);
        setFailed(null);
        if (source === FROM_FILE) return;
        let live = true;
        unwrap(() => actions.exportMenuAction({ venueId: source }), t("errors.loadFailed"))
            .then((answer) => {
                if (!live) return;
                setBundle(answer.bundle);
                if (answer.left > 0) setFailed(t("menuTransfer.left", { count: answer.left }));
            })
            .catch((caught: Error) => live && setFailed(caught.message));
        return () => {
            live = false;
        };
    }, [source, t]);

    useEffect(() => {
        setPreview(null);
        setChoices({});
        if (!bundle || !venueId) return;
        let live = true;
        unwrap(() => actions.previewMenuImportAction({ bundle, venueId, areaId: areaId || null }), t("errors.loadFailed"))
            .then((answer) => live && setPreview(answer))
            .catch((caught: Error) => live && setFailed(caught.message));
        return () => {
            live = false;
        };
    }, [bundle, venueId, areaId, t]);

    const pickFile = async (file: File | undefined) => {
        setBundle(null);
        setFailed(null);
        setFileName(file?.name ?? null);
        if (!file) return;
        const read = file.size <= MAX_FILE_BYTES ? readMenuBundle(await file.text()) : null;
        if (read) setBundle(read);
        else setFailed(t("menuTransfer.badFile"));
    };

    const saveFile = () => {
        if (!venueId) return;
        unwrap(() => actions.exportMenuAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => {
                download(answer.fileName, JSON.stringify(answer.bundle, null, 2), "application/json;charset=utf-8");
                toast.show({
                    title: t("menuTransfer.exported", { count: answer.bundle.products.length }),
                    body: answer.left > 0 ? t("menuTransfer.left", { count: answer.left }) : undefined
                });
            })
            .catch((caught: Error) => toast.show({ title: t("errors.loadFailed"), body: caught.message }));
    };

    const items = preview?.plan.items ?? [];
    const actionOf = (key: string, fallback: ImportAction) => choices[key] ?? fallback;
    const writing = items.filter((i) => actionOf(i.key, i.action) !== "skip").length;
    const count = (status: string) => items.filter((i) => i.status === status).length;
    const ready = !pending && preview !== null && writing > 0;

    const apply = () => {
        if (!ready || !preview || !bundle) return;
        setPending(true);
        unwrap(
            () => actions.applyMenuImportAction({ bundle, venueId, areaId: areaId || null, signature: preview.signature, choices }),
            t("errors.saveFailed")
        )
            .then((answer) => {
                props.onSaved();
                props.onClose();
                const changeId = answer.changeId;
                toast.show({
                    title: t("menuTransfer.done", { added: answer.added, repriced: answer.repriced }),
                    life: 15_000,
                    actions: changeId
                        ? [
                              {
                                  label: t("bulkEdit.undo"),
                                  icon: <Undo2 aria-hidden />,
                                  run: () =>
                                      unwrap(() => actions.undoMenuImportAction({ changeId }), t("errors.saveFailed")).then(
                                          (undone) => (props.onSaved(), toast.show({ title: t("menuTransfer.undone", { removed: undone.removed, kept: undone.kept }) }), null),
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

    const sources = [...others.map((v) => ({ value: v.id, label: v.name })), { value: FROM_FILE, label: t("menuTransfer.fromFile") }];
    const destinations = [{ value: "", label: t("menuTransfer.sharedMenu") }, ...areas.map((a) => ({ value: a.id, label: a.name }))];
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t("menuTransfer.title")}</DialogTitle>
                </DialogHeader>
                <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
                    <p className="text-sm text-muted-foreground">{t("menuTransfer.hint")}</p>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="outline" className={TOUCH} onClick={saveFile} aria-disabled={!venueId} data-menu-export>
                            <Download aria-hidden /> {t("menuTransfer.export")}
                        </Button>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field label={`${t("menuTransfer.source")} *`}>
                            <Select value={source} onValueChange={setSource} options={sources} placeholder={t("menuTransfer.source")} />
                        </Field>
                        {areas.length > 0 ? (
                            <Field label={t("menuTransfer.into")}>
                                <Select value={areaId} onValueChange={setAreaId} options={destinations} placeholder={t("menuTransfer.sharedMenu")} />
                            </Field>
                        ) : null}
                    </div>
                    {source === FROM_FILE ? (
                        <Field label={`${t("menuTransfer.pickFile")} *`}>
                            <Button
                                type="button"
                                variant="outline"
                                className={cn(TOUCH, "min-w-0 self-start")}
                                onClick={() => void choose({ accept: ".json,application/json", title: t("menuTransfer.pickFile") }).then(([picked]) => (picked ? pickFile(picked) : undefined))}
                                data-menu-file
                            >
                                <Upload aria-hidden /> <span className="min-w-0 truncate" title={fileName ?? undefined}>{fileName ?? t("menuTransfer.pickFile")}</span>
                            </Button>
                            {picker}
                        </Field>
                    ) : null}
                    {failed ? <p className="text-sm text-danger-ink" role="alert">{failed}</p> : null}
                    {preview?.otherCurrency ? (
                        <p className="rounded-md border p-3 text-sm text-foreground">{t("menuTransfer.otherCurrency", { currency: preview.otherCurrency })}</p>
                    ) : null}
                    {preview === null ? null : items.length === 0 ? (
                        <p className="rounded-md border border-dashed p-3 text-sm text-foreground">{t("menuTransfer.empty")}</p>
                    ) : (
                        <>
                            <p className="text-sm font-medium text-foreground" data-import-summary>
                                {t("menuTransfer.summary", { added: count("new"), same: count("same"), similar: count("similar") })}
                            </p>
                            <ul className="flex flex-col divide-y rounded-md border" aria-label={t("prices.preview")}>
                                {items.map((item) => (
                                    <li key={item.key} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm text-foreground" data-import-row={item.status}>
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span className="truncate font-medium" title={item.name}>{item.name}</span>
                                            <span className="truncate text-xs text-muted-foreground">
                                                {item.category}
                                                {item.match ? ` - ${t("menuTransfer.like", { name: item.match.name, price: props.money(item.match.price) })}` : ""}
                                            </span>
                                        </span>
                                        <span className="shrink-0 tabular-nums">{props.money(item.price)}</span>
                                        <span className="shrink-0 rounded-full border px-2 text-xs font-semibold">{t(`menuTransfer.status.${item.status}`)}</span>
                                        {item.actions.length > 1 ? (
                                            <span className="w-36 shrink-0">
                                                <Select
                                                    value={actionOf(item.key, item.action)}
                                                    onValueChange={(value) => setChoices({ ...choices, [item.key]: value as ImportAction })}
                                                    options={item.actions.map((a) => ({ value: a, label: t(`menuTransfer.action.${a}`) }))}
                                                    aria-label={item.name}
                                                />
                                            </span>
                                        ) : null}
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                </div>
                <DialogFooter className="flex-wrap items-center gap-2">
                    <Button variant="ghost" className={TOUCH} onClick={props.onClose}>{t("actions.cancel")}</Button>
                    <Button aria-disabled={!ready} className={cn(TOUCH, ready ? undefined : "opacity-60")} onClick={apply} data-primary-action>
                        {t("menuTransfer.apply", { count: writing })}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
