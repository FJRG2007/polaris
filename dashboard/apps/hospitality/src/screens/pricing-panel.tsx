"use client";

/**
 * Prices and offers, for managers: areas (a terrace or an upstairs room with
 * its own prices, surcharge and minimum spend), offers (2x1, a menu at a fixed
 * price, a happy hour, a code) and the venue's charges (service charge, how
 * offers stack, the clock happy hours use).
 *
 * A venue that never adds an area or an offer never sees any of it on the
 * service screen: each tab starts on its empty state and its one action.
 * One modal at a time: editing an area or an offer swaps the dialog's content
 * instead of opening a second dialog over it.
 */

import Link from "next/link";
import { ListSkeleton } from "./skeleton-shapes";
import { TOUCH, TOUCH_ROW, TOUCH_TALL } from "./touch";
import { useHandSized } from "./view-prefs";
import { PickList } from "./pick-list";
import { Field, useMoney } from "./menu-screen";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { parsePrice } from "../model/catalog-csv";
import { ArrowLeft, Plus, Trash2, Undo2, Loader2 } from "lucide-react";
import type { CategoryView, ProductView } from "../lib/catalog";
import type { PricingView, AreaView } from "../lib/pricing-admin";
import { bulkPreview, minuteText, parseMinute } from "../model/check-view";
import { CHANNELS, type Channel, type Schedule } from "../model/availability";
import { DeliveryTermsForm } from "./delivery-settings";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
    PROMOTION_KINDS,
    promotionSchema,
    STACKING,
    type PromotionInput
} from "../model/promotions";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    SegmentedControl,
    Select,
    Switch,
    cn,
    useToast,
    useUiStrings
} from "@polaris/ui";
import {
    deleteAreaAction,
    deletePromotionAction,
    readPricingAction,
    saveAreaAction,
    saveChargesAction,
    savePromotionAction,
    setAreaHoursAction,
    setAreaPricesAction
} from "../actions/pricing";
import { AreaHoursButton, AreaHoursEditor, AreaHoursText } from "./area-hours";

type Tab = "areas" | "promotions" | "charges";
const DAYS = [1, 2, 3, 4, 5, 6, 0] as const;
const ROLES = ["manager", "cashier", "waiter", "bar"] as const;

/** A pressed / not pressed choice, 44 px tall. */
export function Chip(props: {
    on: boolean;
    onClick: () => void;
    children: ReactNode;
    label?: string;
}) {
    return (
        <button
            type="button"
            aria-pressed={props.on}
            aria-label={props.label}
            onClick={props.onClick}
            className={cn(
                "h-8 rounded-full border px-3 text-sm",
                TOUCH,
                props.on ? "border-primary bg-primary/10" : "bg-background"
            )}
        >
            {props.children}
        </button>
    );
}

/**
 * An editor's save row: pinned to the bottom of the dialog's scrolling body,
 * so Save is on screen however long the price list under the fields is.
 */
// The primary-action test reads this declaration on one line.
// prettier-ignore
const FOOT = "sticky bottom-0 z-10 -mx-1 mt-auto flex min-w-0 flex-wrap items-center gap-2 border-t bg-elevated px-1 py-3";

function toggle<T>(list: readonly T[], item: T): T[] {
    return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/** Days, hours and where: the shared editor of a product's selling hours and an offer's. */
export function HoursFields(props: {
    days: readonly number[];
    from: number | null;
    to: number | null;
    channels: readonly Channel[];
    onChange: (next: {
        days: number[];
        from: number | null;
        to: number | null;
        channels: Channel[];
    }) => void;
}) {
    const t = useHospitalityT();
    const [from, setFrom] = useState(minuteText(props.from));
    const [to, setTo] = useState(minuteText(props.to));
    const value = {
        days: [...props.days],
        from: props.from,
        to: props.to,
        channels: [...props.channels]
    };
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <fieldset className="flex min-w-0 flex-col gap-1.5">
                <legend className="text-sm font-medium">{t("schedule.days")}</legend>
                <div className="flex flex-wrap gap-1.5">
                    <Chip
                        on={props.days.length === 0}
                        onClick={() => props.onChange({ ...value, days: [] })}
                    >
                        {t("promotions.everyDay")}
                    </Chip>
                    {DAYS.map((d) => (
                        <Chip
                            key={d}
                            on={props.days.includes(d)}
                            onClick={() =>
                                props.onChange({ ...value, days: toggle(props.days, d) })
                            }
                        >
                            {t(`days.d${d}`)}
                        </Chip>
                    ))}
                </div>
            </fieldset>
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("schedule.from")}>
                    <Input
                        value={from}
                        inputMode="numeric"
                        placeholder="18:00"
                        aria-invalid={from.trim() !== "" && parseMinute(from) === null}
                        onChange={(e) => {
                            setFrom(e.target.value);
                            props.onChange({ ...value, from: parseMinute(e.target.value) });
                        }}
                    />
                </Field>
                <Field label={t("schedule.to")}>
                    <Input
                        value={to}
                        inputMode="numeric"
                        placeholder="20:00"
                        aria-invalid={to.trim() !== "" && parseMinute(to) === null}
                        onChange={(e) => {
                            setTo(e.target.value);
                            props.onChange({ ...value, to: parseMinute(e.target.value) });
                        }}
                    />
                </Field>
            </div>
            <fieldset className="flex min-w-0 flex-col gap-1.5">
                <legend className="text-sm font-medium">{t("schedule.channels")}</legend>
                <div className="flex flex-wrap gap-1.5">
                    {CHANNELS.map((c) => (
                        <Chip
                            key={c}
                            on={props.channels.includes(c)}
                            onClick={() =>
                                props.onChange({ ...value, channels: toggle(props.channels, c) })
                            }
                        >
                            {t(`promotions.${c}`)}
                        </Chip>
                    ))}
                </div>
            </fieldset>
        </div>
    );
}

export function PricingDialog(props: {
    venueId: string;
    currency: string;
    products: ProductView[];
    categories: CategoryView[];
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [tab, setTab] = useState<Tab>("areas");
    const handSized = useHandSized();
    const [view, setView] = useState<PricingView | null>(null);
    const [failed, setFailed] = useState(false);
    const [editingArea, setEditingArea] = useState<AreaView | "new" | null>(null);
    const [editingOffer, setEditingOffer] = useState<
        PricingView["promotions"][number] | "new" | null
    >(null);
    const load = useCallback(() => {
        setFailed(false);
        unwrap(() => readPricingAction({ venueId: props.venueId }), t("errors.generic"))
            .then((answer) => setView(answer.pricing))
            .catch(() => setFailed(true));
    }, [props.venueId, t]);
    useEffect(load, [load]);
    const saved = () => {
        load();
        props.onSaved();
    };
    const fail = (caught: Error) =>
        toast.show({ title: t("errors.saveFailed"), body: caught.message });
    const editing = editingArea !== null || editingOffer !== null;

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex max-h-[90vh] flex-col gap-3 overflow-hidden sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="flex min-w-0 items-center gap-2">
                        {editing ? (
                            <Button
                                className={TOUCH}
                                variant="ghost"
                                size="icon"
                                aria-label={t("pricing.back")}
                                onClick={() => {
                                    setEditingArea(null);
                                    setEditingOffer(null);
                                }}
                            >
                                <ArrowLeft aria-hidden />
                            </Button>
                        ) : null}
                        <span className="truncate">{t("pricing.open")}</span>
                    </DialogTitle>
                </DialogHeader>
                {editing ? null : (
                    <SegmentedControl
                        size={handSized ? "lg" : "md"}
                        aria-label={t("pricing.open")}
                        value={tab}
                        onValueChange={setTab}
                        options={[
                            { value: "areas", label: t("pricing.areas") },
                            { value: "promotions", label: t("pricing.promotions") },
                            { value: "charges", label: t("pricing.charges") }
                        ]}
                    />
                )}
                <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto pb-1">
                    {failed ? (
                        <EmptyState
                            title={t("pricing.loadFailed")}
                            action={
                                <Button className={TOUCH} variant="outline" onClick={load}>
                                    {t("actions.retry")}
                                </Button>
                            }
                        />
                    ) : !view ? (
                        <ListSkeleton count={3} />
                    ) : editingArea ? (
                        <AreaEditor
                            key={editingArea === "new" ? "new" : editingArea.id}
                            venueId={props.venueId}
                            currency={props.currency}
                            area={editingArea === "new" ? null : editingArea}
                            rooms={view.rooms}
                            products={props.products}
                            // A new area stays open on its price list, as saved.
                            onSaved={(area) => {
                                saved();
                                setEditingArea(area);
                            }}
                            onDone={() => {
                                setEditingArea(null);
                                saved();
                            }}
                            onFail={fail}
                        />
                    ) : editingOffer ? (
                        <OfferEditor
                            key={editingOffer === "new" ? "new" : editingOffer.id}
                            venueId={props.venueId}
                            currency={props.currency}
                            offer={editingOffer === "new" ? null : editingOffer}
                            products={props.products}
                            categories={props.categories}
                            areas={view?.areas ?? []}
                            onDone={() => {
                                setEditingOffer(null);
                                saved();
                            }}
                            onFail={fail}
                        />
                    ) : tab === "areas" ? (
                        <AreaList
                            view={view}
                            currency={props.currency}
                            onAdd={() => setEditingArea("new")}
                            onEdit={setEditingArea}
                        />
                    ) : tab === "promotions" ? (
                        <OfferList
                            view={view}
                            onAdd={() => setEditingOffer("new")}
                            onEdit={setEditingOffer}
                            onChanged={saved}
                            onFail={fail}
                        />
                    ) : (
                        <>
                            <ChargesForm
                                key={`${view.serviceBp}:${view.promoStacking}:${view.timeZone}`}
                                view={view}
                                onSaved={saved}
                                onFail={fail}
                            />
                            <DeliveryTermsForm venueId={props.venueId} onFail={fail} />
                        </>
                    )}
                </div>
            </DialogContent>
        </Dialog>
    );
}

function Row(props: { title: string; detail: string; onClick: () => void; aside?: ReactNode }) {
    return (
        <div className="flex min-w-0 items-center gap-2 rounded-lg border px-3">
            <button
                type="button"
                className={`flex min-w-0 flex-1 flex-col items-start justify-center py-2 text-start ${TOUCH_TALL}`}
                onClick={props.onClick}
            >
                <span className="w-full truncate font-medium" title={props.title}>
                    {props.title}
                </span>
                <span
                    className="w-full truncate text-sm text-muted-foreground"
                    title={props.detail}
                >
                    {props.detail}
                </span>
            </button>
            {props.aside}
        </div>
    );
}

function AreaList(props: {
    view: PricingView;
    currency: string;
    onAdd: () => void;
    onEdit: (area: AreaView) => void;
}) {
    const t = useHospitalityT();
    const money = useMoney(props.currency);
    const format = useHospitalityFormat();
    if (props.view.areas.length === 0) {
        return (
            <EmptyState
                title={t("areas.empty")}
                description={t("areas.emptyHint")}
                action={
                    <Button className={TOUCH} data-primary-action onClick={props.onAdd}>
                        <Plus aria-hidden /> {t("areas.add")}
                    </Button>
                }
            />
        );
    }
    const roomName = new Map(props.view.rooms.map((r) => [r.id, r.name]));
    return (
        <>
            <div className="flex justify-end">
                <Button className={TOUCH} data-primary-action onClick={props.onAdd}>
                    <Plus aria-hidden /> {t("areas.add")}
                </Button>
            </div>
            {props.view.areas.map((a) => {
                const surcharge =
                    a.surchargeKind === "percent"
                        ? format.rate(a.surchargeValue)
                        : a.surchargeKind === "amount"
                          ? money(a.surchargeValue)
                          : "";
                const detail = [
                    a.brand
                        ? t("brands.tag")
                        : a.roomIds
                              .map((id) => roomName.get(id) ?? "")
                              .filter(Boolean)
                              .join(", "),
                    surcharge && `${t("areas.surcharge")} ${surcharge}`,
                    t("areas.changed", { count: Object.keys(a.prices).length })
                ]
                    .filter(Boolean)
                    .join(" · ");
                return (
                    <Row
                        key={a.id}
                        title={a.name}
                        detail={detail}
                        onClick={() => props.onEdit(a)}
                    />
                );
            })}
        </>
    );
}

function AreaEditor(props: {
    venueId: string;
    currency: string;
    area: AreaView | null;
    rooms: PricingView["rooms"];
    products: ProductView[];
    onSaved: (area: AreaView) => void;
    onDone: () => void;
    onFail: (caught: Error) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const money = useMoney(props.currency);
    const a = props.area;
    const [name, setName] = useState(a?.name ?? "");
    const [floorLabel, setFloorLabel] = useState(a?.floorLabel ?? "");
    const [roomIds, setRoomIds] = useState<string[]>(a?.roomIds ?? []);
    /** A delivery-only brand: no rooms; picked on a takeaway or a delivery. */
    const [brand, setBrand] = useState(a?.brand === true);
    const [kind, setKind] = useState(a?.surchargeKind ?? "none");
    const [surcharge, setSurcharge] = useState(
        a && a.surchargeKind === "percent"
            ? String(a.surchargeValue / 100)
            : a && a.surchargeKind === "amount"
              ? format.typed(a.surchargeValue)
              : ""
    );
    const [minimum, setMinimum] = useState(a?.minimumSpend ? format.typed(a.minimumSpend) : "");
    const [pending, setPending] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const surchargeValue =
        kind === "percent"
            ? Math.round(Number(surcharge.replace(",", ".")) * 100)
            : kind === "amount"
              ? (parsePrice(surcharge) ?? NaN)
              : 0;
    const minimumSpend = minimum.trim() === "" ? 0 : (parsePrice(minimum) ?? NaN);
    const ready =
        name.trim() !== "" &&
        Number.isFinite(surchargeValue) &&
        surchargeValue >= 0 &&
        (kind === "none" || surchargeValue > 0) &&
        Number.isFinite(minimumSpend) &&
        minimumSpend >= 0;

    const save = () => {
        if (!ready || pending) return;
        setPending(true);
        unwrap(
            () =>
                saveAreaAction({
                    id: a?.id,
                    venueId: props.venueId,
                    name,
                    floorLabel,
                    surchargeKind: kind,
                    surchargeValue: kind === "none" ? 0 : surchargeValue,
                    minimumSpend,
                    roomIds: brand ? [] : roomIds,
                    brand
                }),
            t("errors.saveFailed")
        )
            .then((answer) => {
                toast.show({ title: t("pricing.saved") });
                if (a) props.onDone();
                else
                    props.onSaved({
                        id: answer.id,
                        name: name.trim(),
                        floorLabel: floorLabel.trim(),
                        surchargeKind: kind,
                        surchargeValue: kind === "none" ? 0 : surchargeValue,
                        minimumSpend,
                        roomIds: brand ? [] : roomIds,
                        brand,
                        prices: {}
                    });
            })
            .catch(props.onFail)
            .finally(() => setPending(false));
    };
    const words = useUiStrings();
    const remove = () => {
        if (!a) return;
        setPending(true);
        unwrap(() => deleteAreaAction({ id: a.id }), t("errors.saveFailed"))
            .then(props.onDone)
            .catch(props.onFail)
            .finally(() => setPending(false));
    };

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={`${t("areas.name")} *`}>
                    <Input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        maxLength={40}
                        autoFocus={!a}
                    />
                </Field>
                <Field label={t("areas.floor")}>
                    <Input
                        value={floorLabel}
                        onChange={(e) => setFloorLabel(e.target.value)}
                        maxLength={40}
                    />
                </Field>
            </div>
            <label
                className={`flex min-h-8 min-w-0 items-center justify-between gap-3 text-sm ${TOUCH_ROW}`}
            >
                <span className="min-w-0">
                    <span className="block font-medium">{t("brands.isBrand")}</span>
                    <span className="block text-muted-foreground">{t("brands.isBrandHint")}</span>
                </span>
                <Switch
                    checked={brand}
                    onChange={(on: boolean) => setBrand(on)}
                    aria-label={t("brands.isBrand")}
                />
            </label>
            {brand ? null : (
                <fieldset className="flex min-w-0 flex-col gap-1.5">
                    <legend className="text-sm font-medium">{t("areas.rooms")}</legend>
                    {props.rooms.length === 0 ? (
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <p className="text-sm text-muted-foreground">{t("areas.noRooms")}</p>
                            <Button asChild variant="outline" size="sm" className={TOUCH}>
                                <Link href="/hospitality?floor=edit">{t("floor.edit")}</Link>
                            </Button>
                        </div>
                    ) : (
                        <div className="flex flex-wrap gap-1.5">
                            {props.rooms.map((r) => (
                                <Chip
                                    key={r.id}
                                    on={roomIds.includes(r.id)}
                                    onClick={() => setRoomIds(toggle(roomIds, r.id))}
                                >
                                    <span className="block max-w-48 truncate" title={r.name}>
                                        {r.name}
                                    </span>
                                </Chip>
                            ))}
                        </div>
                    )}
                </fieldset>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label={t("areas.surcharge")}>
                    <Select
                        value={kind}
                        onValueChange={setKind}
                        options={[
                            { value: "none", label: t("areas.surchargeNone") },
                            { value: "percent", label: t("areas.surchargePercent") },
                            { value: "amount", label: t("areas.surchargeAmount") }
                        ]}
                    />
                </Field>
                {kind === "none" ? null : (
                    <Field label={`${t("areas.surchargeValue")} *`}>
                        <Input
                            value={surcharge}
                            onChange={(e) => setSurcharge(e.target.value)}
                            inputMode="decimal"
                            placeholder={kind === "percent" ? "10" : "0,50"}
                            aria-invalid={surcharge !== "" && !ready}
                        />
                    </Field>
                )}
                <Field label={t("areas.minimumSpend")}>
                    <Input
                        value={minimum}
                        onChange={(e) => setMinimum(e.target.value)}
                        inputMode="decimal"
                        placeholder="0,00"
                    />
                </Field>
            </div>
            <p className="text-sm text-muted-foreground">{t("areas.minimumHint")}</p>
            {a ? (
                <AreaPrices
                    area={a}
                    products={props.products}
                    money={money}
                    onFail={props.onFail}
                />
            ) : null}
            <div className={FOOT}>
                {a ? (
                    deleting ? (
                        <>
                            <span className="min-w-0 flex-1 text-sm text-muted-foreground">
                                {t("areas.deleteHint")}
                            </span>
                            <Button
                                className={TOUCH}
                                variant="ghost"
                                onClick={() => setDeleting(false)}
                            >
                                {t("actions.cancel")}
                            </Button>
                            <Button className={TOUCH} variant="danger" onClick={remove} disabled={pending}>
                                {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Trash2 aria-hidden />}{" "}
                                {pending ? words.deleting : t("areas.delete")}
                            </Button>
                        </>
                    ) : (
                        <Button className={TOUCH} variant="ghost" onClick={() => setDeleting(true)}>
                            <Trash2 aria-hidden /> {t("areas.delete")}
                        </Button>
                    )
                ) : null}
                <Button
                    className={cn("ms-auto", TOUCH, !ready && "opacity-60")}
                    data-primary-action
                    aria-disabled={!ready || pending}
                    onClick={save}
                >
                    {t("actions.save")}
                </Button>
            </div>
        </div>
    );
}

/**
 * An area's price list. Every product inherits the venue's price until it is
 * given its own; a bulk change shows how many prices move before it saves,
 * and the last change can be undone with the prices it replaced.
 */
function AreaPrices(props: {
    area: AreaView;
    products: ProductView[];
    money: (cents: number) => string;
    onFail: (caught: Error) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [own, setOwn] = useState<Record<string, number>>(props.area.prices);
    // The hours each product has in this area, on top of its own; `editing` is the row whose editor is open.
    const [hours, setHours] = useState<Record<string, Schedule>>(props.area.hours ?? {});
    const [editing, setEditing] = useState<string | null>(null);
    const [search, setSearch] = useState("");
    const [bulk, setBulk] = useState("");
    const [undo, setUndo] = useState<Array<{ productId: string; price: number | null }> | null>(
        null
    );
    const [busy, setBusy] = useState(false);
    const shown = useMemo(() => {
        const needle = search.trim().toLocaleLowerCase();
        return needle
            ? props.products.filter((p) => p.name.toLocaleLowerCase().includes(needle))
            : props.products;
    }, [props.products, search]);
    const percent = Number(bulk.replace(",", "."));
    const preview =
        bulk.trim() === "" || !Number.isFinite(percent)
            ? []
            : bulkPreview(shown, own, {
                  kind: "percent",
                  value: Math.round(percent * 100),
                  roundTo: 5
              });

    /** Saves prices optimistically; a refusal puts the list back as it was. */
    const write = (
        prices: Array<{ productId: string; price: number | null }>,
        after: (before: Array<{ productId: string; price: number | null }>) => void
    ) => {
        const previous = own;
        const next = { ...own };
        for (const p of prices) {
            if (p.price === null) delete next[p.productId];
            else next[p.productId] = p.price;
        }
        setOwn(next);
        setBusy(true);
        unwrap(() => setAreaPricesAction({ areaId: props.area.id, prices }), t("errors.saveFailed"))
            .then((answer) => after(answer.before))
            .catch((caught: Error) => {
                setOwn(previous);
                props.onFail(caught);
            })
            .finally(() => setBusy(false));
    };
    /** Saves a product's hours here optimistically; a refusal puts them back. */
    const saveHours = (productId: string, schedule: Schedule | null) => {
        const previous = hours;
        const next = { ...hours };
        if (schedule === null) delete next[productId];
        else next[productId] = schedule;
        setHours(next);
        setEditing(null);
        unwrap(() => setAreaHoursAction({ areaId: props.area.id, productId, schedule }), t("errors.saveFailed"))
            .then(() => toast.show({ title: schedule ? t("areas.hoursSaved") : t("areas.hoursCleared") }))
            .catch((caught: Error) => {
                setHours(previous);
                props.onFail(caught);
            });
    };
    const apply = () => {
        if (preview.length === 0 || busy) return;
        write(
            preview.map((r) => ({ productId: r.productId, price: r.after })),
            (before) => {
                setUndo(before);
                setBulk("");
                toast.show({ title: t("areas.changed", { count: preview.length }) });
            }
        );
    };
    const putBack = () =>
        undo &&
        write(undo, () => {
            setUndo(null);
            toast.show({ title: t("areas.undone") });
        });

    return (
        <section
            className="flex min-w-0 flex-col gap-2 border-t pt-3"
            aria-label={t("areas.prices")}
        >
            <h3 className="font-medium">{t("areas.prices")}</h3>
            <div className="flex min-w-0 flex-wrap items-end gap-2">
                <div className="min-w-0 flex-1 basis-40">
                    <Field label={t("areas.search")}>
                        <Input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            type="search"
                        />
                    </Field>
                </div>
                <div className="w-28 shrink-0">
                    <Field label={`${t("areas.bulk")} %`}>
                        <Input
                            value={bulk}
                            onChange={(e) => setBulk(e.target.value)}
                            inputMode="decimal"
                            placeholder="10"
                        />
                    </Field>
                </div>
                <Button
                    className={cn(TOUCH, preview.length === 0 && "opacity-60")}
                    aria-disabled={preview.length === 0 || busy}
                    onClick={apply}
                >
                    {t("areas.apply")}
                </Button>
                {undo ? (
                    <Button className={TOUCH} variant="outline" disabled={busy} onClick={putBack}>
                        <Undo2 aria-hidden /> {t("areas.undo")}
                    </Button>
                ) : null}
            </div>
            {bulk.trim() !== "" ? (
                <p className="text-sm text-muted-foreground" aria-live="polite">
                    {t("areas.preview", { count: preview.length })}
                </p>
            ) : null}
            {props.products.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("menu.empty")}</p>
            ) : null}
            <ul className="flex min-w-0 flex-col">
                {shown.map((p) => {
                    const after = preview.find((r) => r.productId === p.id)?.after;
                    return (
                        <li key={p.id} className="flex min-w-0 flex-col gap-2 border-b py-1 last:border-b-0">
                        <div className={`flex min-h-10 min-w-0 items-center gap-2 ${TOUCH_TALL}`}>
                            <span className="min-w-0 flex-1">
                                <span className="block truncate font-medium" title={p.name}>
                                    {p.name}
                                </span>
                                <span className="block truncate text-xs text-muted-foreground">
                                    {t("areas.inherit")} {props.money(p.price)}
                                    {after !== undefined ? ` -> ${props.money(after)}` : ""}
                                </span>
                                <AreaHoursText value={hours[p.id]} />
                            </span>
                            <AreaHoursButton name={p.name} set={hours[p.id] !== undefined} open={editing === p.id} onClick={() => setEditing(editing === p.id ? null : p.id)} />
                            <PriceInput
                                key={`${p.id}:${own[p.id] ?? ""}`}
                                label={p.name}
                                value={own[p.id] ?? null}
                                placeholder={format.typed(p.price)}
                                onCommit={(price) =>
                                    price !== (own[p.id] ?? null) &&
                                    write([{ productId: p.id, price }], () => undefined)
                                }
                            />
                            {own[p.id] !== undefined ? (
                                <Button
                                    className={TOUCH}
                                    variant="ghost"
                                    size="icon"
                                    aria-label={`${t("areas.reset")}: ${p.name}`}
                                    title={t("areas.reset")}
                                    onClick={() =>
                                        write([{ productId: p.id, price: null }], () => undefined)
                                    }
                                >
                                    <Undo2 aria-hidden />
                                </Button>
                            ) : (
                                <span className={`size-8 shrink-0 ${TOUCH}`} aria-hidden />
                            )}
                        </div>
                        {editing === p.id ? (
                            <AreaHoursEditor value={hours[p.id] ?? null} onSave={(next) => saveHours(p.id, next)} onCancel={() => setEditing(null)} />
                        ) : null}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

/** An area's own price: empty inherits the venue's; saved when the field is left or Enter is pressed. */
function PriceInput(props: {
    label: string;
    value: number | null;
    placeholder: string;
    onCommit: (price: number | null) => void;
}) {
    const format = useHospitalityFormat();
    const [text, setText] = useState(props.value === null ? "" : format.typed(props.value));
    const parsed = text.trim() === "" ? null : parsePrice(text);
    const invalid = text.trim() !== "" && (parsed === null || parsed < 0);
    const commit = () => !invalid && props.onCommit(parsed);
    return (
        <Input
            className="w-28 shrink-0 text-end tabular-nums"
            aria-label={props.label}
            aria-invalid={invalid}
            value={text}
            placeholder={props.placeholder}
            inputMode="decimal"
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === "Enter" && commit()}
        />
    );
}

function kindLabel(t: ReturnType<typeof useHospitalityT>, kind: string): string {
    return PROMOTION_KINDS.includes(kind as (typeof PROMOTION_KINDS)[number])
        ? t(`promotions.${kind as (typeof PROMOTION_KINDS)[number]}`)
        : kind;
}

function OfferList(props: {
    view: PricingView;
    onAdd: () => void;
    onEdit: (offer: PricingView["promotions"][number]) => void;
    onChanged: () => void;
    onFail: (caught: Error) => void;
}) {
    const t = useHospitalityT();
    /** Switched here at once; put back if the server refuses. */
    const [active, setActive] = useState<Record<string, boolean>>({});
    if (props.view.promotions.length === 0) {
        return (
            <EmptyState
                title={t("promotions.empty")}
                description={t("promotions.emptyHint")}
                action={
                    <Button className={TOUCH} data-primary-action onClick={props.onAdd}>
                        <Plus aria-hidden /> {t("promotions.add")}
                    </Button>
                }
            />
        );
    }
    const flip = (offer: PricingView["promotions"][number], on: boolean) => {
        setActive((all) => ({ ...all, [offer.id]: on }));
        const { id, ...rest } = offer;
        unwrap(
            () =>
                savePromotionAction({
                    id,
                    venueId: props.view.venueId,
                    promotion: { ...rest, active: on }
                }),
            t("errors.saveFailed")
        )
            .then(props.onChanged)
            .catch((caught: Error) => {
                setActive((all) => ({ ...all, [offer.id]: !on }));
                props.onFail(caught);
            });
    };
    return (
        <>
            <div className="flex justify-end">
                <Button className={TOUCH} data-primary-action onClick={props.onAdd}>
                    <Plus aria-hidden /> {t("promotions.add")}
                </Button>
            </div>
            {props.view.promotions.map((p) => (
                <Row
                    key={p.id}
                    title={p.name}
                    detail={[
                        kindLabel(t, p.kind),
                        p.code ?? "",
                        p.manual ? t("promotions.manual") : ""
                    ]
                        .filter(Boolean)
                        .join(" · ")}
                    onClick={() => props.onEdit(p)}
                    aside={
                        <Switch
                            checked={active[p.id] ?? p.active}
                            onChange={(on: boolean) => flip(p, on)}
                            aria-label={`${t("promotions.active")}: ${p.name}`}
                        />
                    }
                />
            ))}
        </>
    );
}

function OfferEditor(props: {
    venueId: string;
    currency: string;
    offer: PricingView["promotions"][number] | null;
    products: ProductView[];
    categories: CategoryView[];
    /** The venue's areas: an offer can run in some of them only (happy hour at the bar). */
    areas: ReadonlyArray<{ id: string; name: string }>;
    onDone: () => void;
    onFail: (caught: Error) => void;
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const o = props.offer;
    const [draft, setDraft] = useState<PromotionInput>(() => ({
        name: o?.name ?? "",
        kind: (o?.kind as PromotionInput["kind"]) ?? "multibuy",
        value: o?.value ?? 0,
        buy: o?.buy ?? 2,
        pay: o?.pay ?? 1,
        productIds: [...(o?.productIds ?? [])],
        categoryIds: [...(o?.categoryIds ?? [])],
        slots: (o?.slots ?? []).map((s) => ({
            productIds: [...s.productIds],
            categoryIds: [...s.categoryIds]
        })),
        days: [...(o?.days ?? [])],
        fromMinute: o?.fromMinute ?? null,
        toMinute: o?.toMinute ?? null,
        startsOn: o?.startsOn ?? null,
        endsOn: o?.endsOn ?? null,
        channels: [...((o?.channels ?? []) as Channel[])],
        code: o?.code ?? null,
        manual: o?.manual ?? false,
        roles: [...((o?.roles ?? []) as PromotionInput["roles"])],
        active: o?.active ?? true,
        areaIds: [...(o?.areaIds ?? [])]
    }));
    const [value, setValue] = useState(() =>
        !o
            ? ""
            : o.kind === "percent"
              ? String(o.value / 100)
              : o.kind === "multibuy"
                ? ""
                : format.typed(o.value)
    );
    const [pending, setPending] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const set = (patch: Partial<PromotionInput>) => setDraft((d) => ({ ...d, ...patch }));
    const cents =
        draft.kind === "percent"
            ? Math.round(Number(value.replace(",", ".")) * 100)
            : draft.kind === "multibuy"
              ? 0
              : (parsePrice(value) ?? NaN);
    const checked = promotionSchema.safeParse({
        ...draft,
        value: Number.isFinite(cents) ? cents : -1
    });
    const ready = checked.success;
    const dirtyName = draft.name.trim() !== "";

    const save = () => {
        if (!checked.success || pending) return;
        setPending(true);
        unwrap(
            () =>
                savePromotionAction({ id: o?.id, venueId: props.venueId, promotion: checked.data }),
            t("errors.saveFailed")
        )
            .then(props.onDone)
            .catch(props.onFail)
            .finally(() => setPending(false));
    };
    const words = useUiStrings();
    const remove = () => {
        if (!o) return;
        setPending(true);
        unwrap(() => deletePromotionAction({ id: o.id }), t("errors.saveFailed"))
            .then(props.onDone)
            .catch(props.onFail)
            .finally(() => setPending(false));
    };
    const scope = (slot: { categoryIds: string[] }, onChange: (ids: string[]) => void) => (
        <div className="flex flex-wrap gap-1.5">
            <Chip on={slot.categoryIds.length === 0} onClick={() => onChange([])}>
                {t("promotions.allProducts")}
            </Chip>
            {props.categories.map((c) => (
                <Chip
                    key={c.id}
                    on={slot.categoryIds.includes(c.id)}
                    onClick={() => onChange(toggle(slot.categoryIds, c.id))}
                >
                    <span className="block max-w-40 truncate" title={c.name}>
                        {c.name}
                    </span>
                </Chip>
            ))}
        </div>
    );

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={`${t("promotions.name")} *`}>
                    <Input
                        value={draft.name}
                        onChange={(e) => set({ name: e.target.value })}
                        maxLength={60}
                        autoFocus={!o}
                    />
                </Field>
                <Field label={t("promotions.kind")}>
                    <Select
                        value={draft.kind}
                        onValueChange={(kind) => {
                            set({
                                kind: kind as PromotionInput["kind"],
                                slots:
                                    kind === "combo" && draft.slots.length < 2
                                        ? [
                                              { productIds: [], categoryIds: [] },
                                              { productIds: [], categoryIds: [] }
                                          ]
                                        : draft.slots
                            });
                            setValue("");
                        }}
                        options={PROMOTION_KINDS.map((k) => ({ value: k, label: kindLabel(t, k) }))}
                    />
                </Field>
            </div>
            {draft.kind === "multibuy" ? (
                <div className="grid grid-cols-2 gap-3">
                    <Field label={t("promotions.buy")}>
                        <Input
                            value={String(draft.buy)}
                            inputMode="numeric"
                            onChange={(e) =>
                                set({
                                    buy: Math.min(
                                        20,
                                        Number(e.target.value.replace(/\D/g, "")) || 0
                                    )
                                })
                            }
                        />
                    </Field>
                    <Field label={t("promotions.pay")}>
                        <Input
                            value={String(draft.pay)}
                            inputMode="numeric"
                            onChange={(e) =>
                                set({
                                    pay: Math.min(
                                        19,
                                        Number(e.target.value.replace(/\D/g, "")) || 0
                                    )
                                })
                            }
                        />
                    </Field>
                </div>
            ) : (
                <Field
                    label={`${draft.kind === "percent" ? t("promotions.percentValue") : draft.kind === "amount" ? t("promotions.amountValue") : t("promotions.comboPrice")} *`}
                >
                    <Input
                        value={value}
                        onChange={(e) => setValue(e.target.value)}
                        inputMode="decimal"
                        placeholder={draft.kind === "percent" ? "20" : "12,00"}
                    />
                </Field>
            )}
            {draft.kind === "combo" ? (
                <fieldset className="flex min-w-0 flex-col gap-2">
                    <legend className="text-sm font-medium">{t("promotions.slots")}</legend>
                    {draft.slots.map((slot, i) => (
                        <div
                            key={i}
                            className="flex min-w-0 flex-col gap-1.5 rounded-lg border p-2"
                        >
                            <div className="flex min-w-0 items-center justify-between gap-2">
                                <span className="text-sm font-medium">
                                    {t("promotions.slot", { n: i + 1 })}
                                </span>
                                {draft.slots.length > 2 ? (
                                    <Button
                                        className={TOUCH}
                                        variant="ghost"
                                        size="icon"
                                        aria-label={t("promotions.removeSlot", { n: i + 1 })}
                                        onClick={() =>
                                            set({ slots: draft.slots.filter((_, j) => j !== i) })
                                        }
                                    >
                                        <Trash2 aria-hidden />
                                    </Button>
                                ) : null}
                            </div>
                            {scope(slot, (ids) =>
                                set({
                                    slots: draft.slots.map((s, j) =>
                                        j === i ? { ...s, categoryIds: ids } : s
                                    )
                                })
                            )}
                        </div>
                    ))}
                    {draft.slots.length < 8 ? (
                        <Button
                            className={cn("self-start", TOUCH)}
                            variant="outline"
                            onClick={() =>
                                set({
                                    slots: [...draft.slots, { productIds: [], categoryIds: [] }]
                                })
                            }
                        >
                            <Plus aria-hidden /> {t("promotions.addSlot")}
                        </Button>
                    ) : null}
                </fieldset>
            ) : (
                <fieldset className="flex min-w-0 flex-col gap-1.5">
                    <legend className="text-sm font-medium">{t("promotions.products")}</legend>
                    {scope(draft, (ids) => set({ categoryIds: ids, productIds: [] }))}
                </fieldset>
            )}
            <HoursFields
                days={draft.days}
                from={draft.fromMinute}
                to={draft.toMinute}
                channels={draft.channels}
                onChange={(next) =>
                    set({
                        days: next.days,
                        fromMinute: next.from,
                        toMinute: next.to,
                        channels: next.channels
                    })
                }
            />
            {props.areas.length >= 12 ? (
                <PickList
                    title={t("promotions.areas")}
                    noneText={t("promotions.allAreas")}
                    emptyText={t("promotions.allAreas")}
                    items={props.areas}
                    chosen={draft.areaIds}
                    onChange={(areaIds) => set({ areaIds })}
                />
            ) : props.areas.length > 0 ? (
                <fieldset className="flex min-w-0 flex-col gap-1.5">
                    <legend className="text-sm font-medium">{t("promotions.areas")}</legend>
                    <div className="flex min-w-0 flex-wrap gap-2">
                        <Chip on={draft.areaIds.length === 0} onClick={() => set({ areaIds: [] })}>
                            {t("promotions.allAreas")}
                        </Chip>
                        {props.areas.map((a) => (
                            <Chip
                                key={a.id}
                                on={draft.areaIds.includes(a.id)}
                                onClick={() =>
                                    set({
                                        areaIds: draft.areaIds.includes(a.id)
                                            ? draft.areaIds.filter((x) => x !== a.id)
                                            : [...draft.areaIds, a.id]
                                    })
                                }
                            >
                                {a.name}
                            </Chip>
                        ))}
                    </div>
                </fieldset>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
                <Field label={t("promotions.startsOn")}>
                    <Input
                        type="date"
                        value={draft.startsOn ?? ""}
                        onChange={(e) => set({ startsOn: e.target.value || null })}
                    />
                </Field>
                <Field label={t("promotions.endsOn")}>
                    <Input
                        type="date"
                        value={draft.endsOn ?? ""}
                        onChange={(e) => set({ endsOn: e.target.value || null })}
                    />
                </Field>
            </div>
            <Field label={t("promotions.code")}>
                <Input
                    value={draft.code ?? ""}
                    onChange={(e) => set({ code: e.target.value.toUpperCase() || null })}
                    maxLength={30}
                    autoCapitalize="characters"
                />
            </Field>
            <p className="-mt-2 text-sm text-muted-foreground">{t("promotions.codeHint")}</p>
            <label
                className={`flex min-h-8 min-w-0 items-center justify-between gap-3 text-sm ${TOUCH_ROW}`}
            >
                <span className="min-w-0">
                    <span className="block font-medium">{t("promotions.manual")}</span>
                    <span className="block text-muted-foreground">
                        {t("promotions.manualHint")}
                    </span>
                </span>
                <Switch
                    checked={draft.manual}
                    onChange={(on: boolean) => set({ manual: on })}
                    aria-label={t("promotions.manual")}
                />
            </label>
            {draft.manual ? (
                <fieldset className="flex min-w-0 flex-col gap-1.5">
                    <legend className="text-sm font-medium">{t("promotions.roles")}</legend>
                    <div className="flex flex-wrap gap-1.5">
                        <Chip on={draft.roles.length === 0} onClick={() => set({ roles: [] })}>
                            {t("promotions.anyone")}
                        </Chip>
                        {ROLES.map((r) => (
                            <Chip
                                key={r}
                                on={draft.roles.includes(r)}
                                onClick={() => set({ roles: toggle(draft.roles, r) })}
                            >
                                {t(`managers.roles.${r}`)}
                            </Chip>
                        ))}
                    </div>
                </fieldset>
            ) : null}
            <label
                className={`flex min-h-8 items-center justify-between gap-3 text-sm font-medium ${TOUCH_ROW}`}
            >
                {t("promotions.active")}
                <Switch
                    checked={draft.active}
                    onChange={(on: boolean) => set({ active: on })}
                    aria-label={t("promotions.active")}
                />
            </label>
            {dirtyName && !ready ? (
                <p className="text-sm text-danger" role="status">
                    {t("promotions.invalid")}
                </p>
            ) : null}
            <div className={FOOT}>
                {o ? (
                    deleting ? (
                        <>
                            <Button
                                className={TOUCH}
                                variant="ghost"
                                onClick={() => setDeleting(false)}
                            >
                                {t("actions.cancel")}
                            </Button>
                            <Button className={TOUCH} variant="danger" onClick={remove} disabled={pending}>
                                {pending ? <Loader2 aria-hidden className="animate-spin" /> : <Trash2 aria-hidden />}{" "}
                                {pending ? words.deleting : t("promotions.delete")}
                            </Button>
                        </>
                    ) : (
                        <Button className={TOUCH} variant="ghost" onClick={() => setDeleting(true)}>
                            <Trash2 aria-hidden /> {t("promotions.delete")}
                        </Button>
                    )
                ) : null}
                <Button
                    className={cn("ms-auto", TOUCH, !ready && "opacity-60")}
                    data-primary-action
                    aria-disabled={!ready || pending}
                    onClick={save}
                >
                    {t("actions.save")}
                </Button>
            </div>
        </div>
    );
}

function ChargesForm(props: {
    view: PricingView;
    onSaved: () => void;
    onFail: (caught: Error) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [service, setService] = useState(
        props.view.serviceBp ? String(props.view.serviceBp / 100) : ""
    );
    const [stacking, setStacking] = useState(props.view.promoStacking);
    const [zone, setZone] = useState(props.view.timeZone);
    const [endsText, setEndsText] = useState(minuteText(props.view.dayEndsAt));
    const dayEndsAt = parseMinute(endsText);
    const [pending, setPending] = useState(false);
    const serviceBp =
        service.trim() === "" ? 0 : Math.round(Number(service.replace(",", ".")) * 100);
    const valid =
        Number.isFinite(serviceBp) &&
        serviceBp >= 0 &&
        serviceBp <= 3000 &&
        STACKING.includes(stacking as (typeof STACKING)[number]) &&
        dayEndsAt !== null;
    const changed =
        serviceBp !== props.view.serviceBp ||
        stacking !== props.view.promoStacking ||
        zone.trim() !== props.view.timeZone ||
        dayEndsAt !== props.view.dayEndsAt;
    const ready = valid && changed;
    const save = () => {
        if (!ready || pending || dayEndsAt === null) return;
        setPending(true);
        unwrap(
            () =>
                saveChargesAction({
                    venueId: props.view.venueId,
                    serviceBp,
                    promoStacking: stacking,
                    timeZone: zone,
                    dayEndsAt
                }),
            t("errors.saveFailed")
        )
            .then(() => {
                toast.show({ title: t("pricing.saved") });
                props.onSaved();
            })
            .catch(props.onFail)
            .finally(() => setPending(false));
    };
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <Field label={`${t("charges.service")} %`}>
                <Input
                    value={service}
                    onChange={(e) => setService(e.target.value)}
                    inputMode="decimal"
                    placeholder="0"
                    aria-invalid={!valid}
                />
            </Field>
            <p className="-mt-2 text-sm text-muted-foreground">{t("charges.serviceHint")}</p>
            <Field label={t("promotions.stacking")}>
                <Select
                    value={stacking}
                    onValueChange={setStacking}
                    options={[
                        { value: "best", label: t("promotions.stackBest") },
                        { value: "stack", label: t("promotions.stackAll") }
                    ]}
                />
            </Field>
            <Field label={t("charges.zone")}>
                <Input
                    value={zone}
                    onChange={(e) => setZone(e.target.value)}
                    maxLength={60}
                    placeholder={props.view.zoneInUse}
                />
            </Field>
            <p className="-mt-2 text-sm text-muted-foreground">
                {t("charges.zoneHint", { zone: props.view.zoneInUse })}
            </p>
            <Field label={t("charges.dayEnds")}>
                <Input
                    value={endsText}
                    onChange={(e) => setEndsText(e.target.value)}
                    inputMode="numeric"
                    maxLength={5}
                    placeholder="06:00"
                    aria-invalid={dayEndsAt === null}
                />
            </Field>
            <p className="-mt-2 text-sm text-muted-foreground">
                {t("charges.dayEndsHint", { time: minuteText(dayEndsAt ?? props.view.dayEndsAt) })}
            </p>
            <div className={FOOT}>
                <Button
                    className={cn("ms-auto", TOUCH, !ready && "opacity-60")}
                    data-primary-action
                    aria-disabled={!ready || pending}
                    onClick={save}
                >
                    {t("actions.save")}
                </Button>
            </div>
        </div>
    );
}
