"use client";

/**
 * Menus and extras on the order screen: the option groups a product offers
 * there (its own, the shared ones it uses, a buffet's prices), priced and
 * sold out the way the server will, and the buffet's own controls on a check
 * - the time left, a new round within its limits, and leftovers.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH } from "./touch";
import { useHospitalityT, unwrap } from "./i18n";
import { useEffect, useMemo, useState } from "react";
import type { MenuView, ProductView } from "../lib/catalog";
import { Clock, Minus, Plus, Send, Trash2 } from "lucide-react";
import { buffetRoundAction, buffetWasteAction } from "../actions/orders";
import type { OfflineQueue } from "./offline";
import {
    setRefsOf,
    withShared,
    type ChoiceContext,
    type ModifierChoiceGroup
} from "../model/modifiers";
import {
    inRounds,
    minutesLeft,
    roundLimit,
    tierGroup,
    wasteTotal,
    type Buffet
} from "../model/buffet";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    cn,
    useToast
} from "@polaris/ui";

/** The groups a product offers on the till: a buffet's prices first, then its own, then the shared ones (its own sets, then its category's). */
export function tillGroups(
    product: ProductView,
    menu: Pick<MenuView, "modifierSets"> & Partial<Pick<MenuView, "categories">>,
    price = product.price
): ModifierChoiceGroup[] {
    const tiers = product.buffet ? tierGroup(product.buffet, price) : null;
    const category = menu.categories?.find((c) => c.id === product.categoryId);
    return [
        ...(tiers ? [tiers] : []),
        ...withShared(
            product.modifiers,
            setRefsOf({ modifierSets: product.modifierSets, category }),
            menu.modifierSets ?? []
        )
    ];
}

/** What is sold out at the venue, and where an option's own price is looked up: the area's, then the venue's. */
export function tillContext(
    menu: Pick<MenuView, "venues">,
    venueId: string,
    areaId: string | null
): ChoiceContext {
    const venue = menu.venues.find((v) => v.id === venueId);
    return {
        soldOut: new Set(venue?.soldOutOptions ?? []),
        priceKeys: [...(areaId ? [areaId] : []), venueId]
    };
}

/**
 * A buffet on a check: the people on it, the time left, and its two actions.
 * `startedAt` is when its first line was taken.
 */
export function BuffetBar(props: {
    orderId: string;
    product: ProductView & { readonly buffet: Buffet };
    people: number;
    startedAt: number;
    rounds: number;
    menu: MenuView;
    money: (cents: number) => string;
    onChanged: () => void;
    /** The device's offline queue: a round sent with no connection waits there instead of in the dialog. */
    queue?: OfflineQueue;
}) {
    const t = useHospitalityT();
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 30_000);
        return () => window.clearInterval(timer);
    }, []);
    const [round, setRound] = useState(false);
    const [waste, setWaste] = useState(false);
    const left = minutesLeft(props.product.buffet, props.startedAt, now);
    const hasRounds =
        props.product.buffet.categoryIds.length > 0 || props.product.buffet.productIds.length > 0;
    return (
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 ps-8 text-xs">
            <span className="shrink-0">{t("buffet.people", { count: props.people })}</span>
            {left !== null ? (
                <span
                    className={cn(
                        "flex shrink-0 items-center gap-1 rounded px-1.5 font-semibold",
                        left === 0
                            ? "bg-danger-soft text-danger-ink"
                            : left <= 10
                              ? "bg-warning-soft text-warning-ink"
                              : "text-muted-foreground"
                    )}
                >
                    <Clock className="size-3.5" aria-hidden />{" "}
                    {left === 0 ? t("buffet.timeUp") : t("buffet.left", { count: left })}
                </span>
            ) : null}
            {props.rounds > 0 ? (
                <span className="shrink-0 text-muted-foreground">
                    {t("buffet.round", { n: props.rounds })}
                </span>
            ) : null}
            {props.product.buffet.drinksIncluded ? (
                <span className="shrink-0 text-muted-foreground">{t("buffet.drinksIncluded")}</span>
            ) : null}
            <span className="flex-1" />
            {hasRounds ? (
                <Button
                    size="sm"
                    variant="outline"
                    className={TOUCH}
                    disabled={left === 0}
                    onClick={() => setRound(true)}
                >
                    <Plus aria-hidden /> {t("buffet.newRound")}
                </Button>
            ) : null}
            {props.product.buffet.wasteCharge > 0 ? (
                <Button size="sm" variant="ghost" className={TOUCH} onClick={() => setWaste(true)}>
                    <Trash2 aria-hidden /> {t("buffet.waste")}
                </Button>
            ) : null}
            {round ? <RoundDialog {...props} onClose={() => setRound(false)} /> : null}
            {waste ? <WasteDialog {...props} onClose={() => setWaste(false)} /> : null}
        </div>
    );
}

function RoundDialog(props: {
    orderId: string;
    product: ProductView & { readonly buffet: Buffet };
    people: number;
    rounds: number;
    menu: MenuView;
    onChanged: () => void;
    onClose: () => void;
    queue?: OfflineQueue;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const buffet = props.product.buffet;
    const dishes = useMemo(
        () =>
            props.menu.products.filter(
                (p) => p.available && !p.setMenu && !p.buffet && inRounds(buffet, p)
            ),
        [props.menu.products, buffet]
    );
    // Kept while the dialog is open, so a refused round (no connection, too soon) is never lost.
    const [counts, setCounts] = useState<Record<string, number>>({});
    const [ids] = useState(() => new Map<string, string>());
    const [busy, setBusy] = useState(false);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const limit = roundLimit(buffet, props.people);
    const step = (id: string, delta: number) =>
        setCounts((c) => ({ ...c, [id]: Math.max(0, Math.min(99, (c[id] ?? 0) + delta)) }));
    const lineId = (productId: string) => {
        // One id per dish for this round: a retry after a lost answer adds the round once.
        if (!ids.has(productId)) ids.set(productId, randomUuid());
        return ids.get(productId)!;
    };
    const send = () => {
        const lines = Object.entries(counts)
            .filter(([, n]) => n > 0)
            .map(([productId, quantity]) => ({ id: lineId(productId), productId, quantity }));
        if (lines.length === 0) return;
        setBusy(true);
        const payload = { orderId: props.orderId, buffetId: props.product.id, lines };
        const done = () => {
            props.onChanged();
            props.onClose();
        };
        buffetRoundAction(payload)
            .then(
                (answer) => {
                    if (answer.ok) return done();
                    // The server answered and refused (too soon, over the limit): the choice stays to fix.
                    return unwrap(async () => answer, t("errors.saveFailed")).then(done);
                },
                async () => {
                    // No answer: with a queue the round waits on the device and is sent once when the server is back,
                    // under the ids the dialog made, so a replay adds it once.
                    if (!props.queue) throw new Error(t("errors.saveFailed"));
                    const queued = await props.queue.submit([
                        { id: `round:${lines[0]!.id}`, kind: "round", payload }
                    ]);
                    if (queued.refusedIds.length > 0) throw new Error(t("errors.saveFailed"));
                    // The queue reached the server at once: the round is on the check like any other.
                    if (queued.left === 0) return done();
                    toast.show({ title: t("offline.queued") });
                    props.onClose();
                }
            )
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setBusy(false));
    };
    return (
        <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
            <DialogContent className="flex flex-col overflow-hidden sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="truncate">{`${props.product.name} - ${t("buffet.round", { n: props.rounds + 1 })}`}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 items-center justify-between gap-2 text-sm">
                    <span>{t("buffet.people", { count: props.people })}</span>
                    {limit !== null ? (
                        <span
                            className={cn(
                                "tabular-nums",
                                total > limit && "font-semibold text-danger-ink"
                            )}
                        >{`${total} / ${limit}`}</span>
                    ) : null}
                </div>
                <ul className="-mx-1 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain px-1">
                    {dishes.map((dish) => {
                        const n = counts[dish.id] ?? 0;
                        return (
                            <li key={dish.id} className="flex min-w-0 items-center gap-2">
                                <span className="min-w-0 flex-1 truncate text-sm" title={dish.name}>
                                    {dish.name}
                                </span>
                                <Button
                                    variant="outline"
                                    size="icon"
                                    className={TOUCH}
                                    aria-label={t("order.less")}
                                    disabled={n === 0}
                                    onClick={() => step(dish.id, -1)}
                                >
                                    <Minus aria-hidden />
                                </Button>
                                <output className="w-6 text-center font-semibold tabular-nums">
                                    {n}
                                </output>
                                <Button
                                    variant="outline"
                                    size="icon"
                                    className={TOUCH}
                                    aria-label={t("order.more")}
                                    disabled={limit !== null && total >= limit}
                                    onClick={() => step(dish.id, 1)}
                                >
                                    <Plus aria-hidden />
                                </Button>
                            </li>
                        );
                    })}
                </ul>
                <Button
                    className={`mt-3 shrink-0 ${TOUCH}`}
                    data-primary-action
                    disabled={busy || total === 0 || (limit !== null && total > limit)}
                    onClick={send}
                >
                    <Send aria-hidden /> {t("buffet.send")}
                </Button>
            </DialogContent>
        </Dialog>
    );
}

function WasteDialog(props: {
    orderId: string;
    product: ProductView & { readonly buffet: Buffet };
    money: (cents: number) => string;
    onChanged: () => void;
    onClose: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [pieces, setPieces] = useState(1);
    const [id] = useState(() => randomUuid());
    const [busy, setBusy] = useState(false);
    const charge = () => {
        setBusy(true);
        unwrap(
            () =>
                buffetWasteAction({
                    orderId: props.orderId,
                    buffetId: props.product.id,
                    id,
                    pieces
                }),
            t("errors.saveFailed")
        )
            .then(() => {
                props.onChanged();
                props.onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setBusy(false));
    };
    return (
        <Dialog open onOpenChange={(open) => !open && !busy && props.onClose()}>
            <DialogContent className="flex flex-col gap-4 sm:max-w-sm">
                <DialogHeader>
                    <DialogTitle>{t("buffet.waste")}</DialogTitle>
                </DialogHeader>
                <label className="flex min-w-0 items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1">{t("buffet.wastePieces")}</span>
                    <Button
                        variant="outline"
                        size="icon"
                        className={TOUCH}
                        aria-label={t("order.less")}
                        disabled={pieces <= 1}
                        onClick={() => setPieces(pieces - 1)}
                    >
                        <Minus aria-hidden />
                    </Button>
                    <Input
                        className="w-16 text-center tabular-nums"
                        inputMode="numeric"
                        value={String(pieces)}
                        onChange={(e) =>
                            setPieces(
                                Math.min(
                                    200,
                                    Math.max(1, Number(e.target.value.replace(/[^\d]/g, "")) || 1)
                                )
                            )
                        }
                    />
                    <Button
                        variant="outline"
                        size="icon"
                        className={TOUCH}
                        aria-label={t("order.more")}
                        disabled={pieces >= 200}
                        onClick={() => setPieces(pieces + 1)}
                    >
                        <Plus aria-hidden />
                    </Button>
                </label>
                <Button className={TOUCH} data-primary-action disabled={busy} onClick={charge}>
                    {`${t("buffet.addWaste")} ${props.money(wasteTotal(props.product.buffet, pieces))}`}
                </Button>
            </DialogContent>
        </Dialog>
    );
}
