"use client";

/**
 * The delivery board: every delivery under way at the venue, in columns as
 * the work moves (received, in the kitchen, ready, on the way), the one
 * wanted soonest first in each, and the ones finished in the last two hours
 * under their own heading. The kitchen moves a delivery by itself (sent is in
 * the kitchen, the last dish bumped is ready); the counter picks the driver,
 * prints the slip and sends it out, and marks it delivered when the driver is
 * back, which takes the payment at the door through the till.
 *
 * Each step goes through the device's queue, so the board keeps working with
 * the server away for a moment; a step names where it comes from, so a
 * replay or a second screen never moves a delivery twice.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BoardSkeleton } from "./skeleton-shapes";
import {
    ArrowLeft,
    Ban,
    Bike,
    Check,
    ChefHat,
    Clock,
    MapPin,
    PackageCheck,
    Phone,
    Printer,
    TriangleAlert
} from "lucide-react";
import { Badge, Button, EmptyState, Select, cn, settingType, useToast } from "@polaris/ui";
import { HINT, TOUCH } from "./touch";
import { LoadFailed } from "./states";
import { useOfflineQueue } from "./offline";
import { useMoney } from "./menu-screen";
import { ApprovalDialog } from "./approval-dialog";
import { useReasons } from "./reason-picker";
import { voidAsksPin } from "../model/void-approval";
import { useWantedText } from "./delivery-parts";
import { usePrintNotice } from "./print-notice";
import { useDeviceCan } from "./device-grants";
import { useHospitalityFormat } from "./format";
import { useHospitalityLive } from "./live-client";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import { chosenVenue } from "./venue-choice";
import {
    cancelDeliveryAction,
    printDeliverySlipAction,
    readDeliveryBoardAction
} from "../actions/delivery";
import type { DeliveryBoard, DeliveryCard } from "../lib/delivery";
import {
    BOARD_COLUMNS,
    canMove,
    deliveryDone,
    nextStatus,
    type DeliveryStatus
} from "../model/delivery";

const COLUMN_ICON = { received: Clock, kitchen: ChefHat, ready: PackageCheck, out: Bike } as const;

/** The step back a card offers (undo), null where there is none. */
function previousStatus(status: DeliveryStatus): DeliveryStatus | null {
    const back = status === "ready" ? "kitchen" : status === "out" ? "ready" : null;
    return back && canMove(status, back) ? back : null;
}

export function DeliveryScreen({ manager }: { manager: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [venueId, setVenueId] = useState<string | null>(null);
    const [board, setBoard] = useState<DeliveryBoard | null>(() =>
        readCache<DeliveryBoard>("delivery")
    );
    const [currency, setCurrency] = useState(() => readCache<string>("delivery:currency") ?? "EUR");
    const [failed, setFailed] = useState<string | null>(null);
    const [canceling, setCanceling] = useState<DeliveryCard | null>(null);
    const shown = useRef(board);
    shown.current = board;
    const mayDispatch = useDeviceCan("pickup");
    // The venue's void reasons and PIN setting, as the table's check asks them (model/void-approval).
    const voidReasons = useReasons(board, "void");
    const cancelAsksPin =
        canceling !== null &&
        voidAsksPin({
            voidApproval: board?.voidApproval,
            fired: canceling.fired ?? canceling.status !== "received",
            manager
        });

    const load = useCallback(() => {
        unwrap(() => readDeliveryBoardAction({ venueId: chosenVenue() }), t("errors.loadFailed"))
            .then((answer) => {
                setVenueId(answer.venueId);
                setFailed(null);
                setBoard(answer.board);
                setCurrency(answer.currency);
                writeCache("delivery", answer.board);
                writeCache("delivery:currency", answer.currency);
            })
            .catch((caught: Error) =>
                shown.current === null
                    ? setFailed(caught.message)
                    : toast.show({ title: t("errors.loadFailed"), body: caught.message })
            );
    }, [t, toast]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load);
    // A wanted time passing makes a card late with nothing else changing: look again now and then.
    useEffect(() => {
        const timer = setInterval(load, 60_000);
        return () => clearInterval(timer);
    }, [load]);

    const queue = useOfflineQueue(load, (error) => {
        toast.show({ title: t("errors.saveFailed"), body: error });
        load();
    });

    const patch = (orderId: string, change: Partial<DeliveryCard>) =>
        setBoard(
            (b) =>
                b && {
                    ...b,
                    cards: b.cards.map((c) => (c.orderId === orderId ? { ...c, ...change } : c))
                }
        );

    const step = (card: DeliveryCard, to: DeliveryStatus) => {
        patch(card.orderId, { status: to });
        // The payment at the door gets its id here, so a replay of "delivered" pays once.
        const payload = {
            orderId: card.orderId,
            from: card.status,
            to,
            ...(to === "delivered" ? { paymentId: randomUuid() } : {})
        };
        void queue
            .submit([
                { id: `delivery:${card.orderId}:${card.status}:${to}`, kind: "delivery", payload }
            ])
            .then((result) => {
                if (result.left > 0) toast.show({ title: t("offline.queued") });
                else if (result.refused.length === 0)
                    toast.show({
                        title: t("delivery.board.moved", {
                            name: card.name,
                            status: t(`delivery.statuses.${to}`)
                        })
                    });
            })
            .catch((caught: Error) => {
                patch(card.orderId, { status: card.status });
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const driver = (card: DeliveryCard, driverId: string | null) => {
        const name = board?.drivers.find((d) => d.id === driverId)?.name ?? "";
        patch(card.orderId, { driverId, driverName: name });
        void queue
            .submit([
                {
                    id: `driver:${card.orderId}:${driverId ?? "none"}:${Date.now()}`,
                    kind: "driver",
                    payload: { orderId: card.orderId, driverId }
                }
            ])
            .then((result) => result.left > 0 && toast.show({ title: t("offline.queued") }))
            .catch((caught: Error) => {
                patch(card.orderId, { driverId: card.driverId, driverName: card.driverName });
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            });
    };

    const notice = usePrintNotice();
    const slip = (card: DeliveryCard) =>
        unwrap(() => printDeliverySlipAction({ orderId: card.orderId }), t("errors.saveFailed"))
            .then((answer) =>
                notice(t("delivery.board.slip"), "slip", answer.printed, () =>
                    printDeliverySlipAction({ orderId: card.orderId })
                )
            )
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            );

    const cards = useMemo(() => board?.cards ?? [], [board]);
    const finished = cards.filter((c) => deliveryDone(c.status));

    if (failed && board === null) return <LoadFailed message={failed} onRetry={load} />;
    if (board === null) {
        return (
            <div className="p-3 sm:p-4">
                <BoardSkeleton columns={BOARD_COLUMNS.length} />
            </div>
        );
    }
    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 p-3 sm:p-4">
            {cards.length === 0 ? (
                <EmptyState
                    title={t("delivery.board.empty")}
                    description={t("delivery.board.emptyHint")}
                />
            ) : (
                <div className="grid min-w-0 gap-3 md:grid-cols-2 xl:grid-cols-4">
                    {BOARD_COLUMNS.map((status) => {
                        const Icon = COLUMN_ICON[status];
                        const column = cards.filter((c) => c.status === status);
                        return (
                            <section
                                key={status}
                                className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-muted/30 p-2"
                                aria-labelledby={`delivery-${status}`}
                            >
                                <h2
                                    id={`delivery-${status}`}
                                    className="flex min-w-0 items-center gap-2 px-1 text-base font-semibold"
                                >
                                    <Icon className="size-5 shrink-0" aria-hidden />
                                    <span className="truncate">
                                        {t(`delivery.statuses.${status}`)}
                                    </span>
                                    <Badge className="ms-auto shrink-0 tabular-nums">
                                        {column.length}
                                    </Badge>
                                </h2>
                                {column.length === 0 ? (
                                    <p className={cn(HINT, "px-1 py-2")}>
                                        {t("delivery.board.column")}
                                    </p>
                                ) : null}
                                {column.map((card) => (
                                    <Card
                                        key={card.orderId}
                                        card={card}
                                        drivers={board.drivers}
                                        currency={currency}
                                        may={mayDispatch}
                                        onStep={(to) => step(card, to)}
                                        onDriver={(id) => driver(card, id)}
                                        onSlip={() => slip(card)}
                                        onCancel={() => setCanceling(card)}
                                    />
                                ))}
                            </section>
                        );
                    })}
                </div>
            )}
            {finished.length > 0 ? (
                <section
                    className="flex min-w-0 flex-col gap-2"
                    aria-labelledby="delivery-finished"
                >
                    <h2 id="delivery-finished" className="text-base font-semibold">
                        {t("delivery.board.done")}
                    </h2>
                    <ul className="flex min-w-0 flex-col divide-y rounded-lg border border-border bg-background">
                        {finished.map((card) => (
                            <Finished key={card.orderId} card={card} currency={currency} />
                        ))}
                    </ul>
                </section>
            ) : null}
            {canceling ? (
                <ApprovalDialog
                    title={t("delivery.cancel.title")}
                    body={
                        <p className={HINT}>
                            {t(cancelAsksPin ? "delivery.cancel.bodyPin" : "delivery.cancel.body")}
                        </p>
                    }
                    confirmLabel={t("delivery.cancel.confirm")}
                    manager={manager}
                    needsApproval={cancelAsksPin}
                    reasons={voidReasons}
                    onClose={() => setCanceling(null)}
                    run={(reason, pin) =>
                        unwrap(
                            () => cancelDeliveryAction({ orderId: canceling.orderId, reason, pin }),
                            t("errors.saveFailed")
                        ).then(() => {
                            toast.show({ title: t("delivery.cancel.done") });
                            load();
                        })
                    }
                />
            ) : null}
        </div>
    );
}

function Card(props: {
    card: DeliveryCard;
    drivers: DeliveryBoard["drivers"];
    currency: string;
    may: boolean;
    onStep: (to: DeliveryStatus) => void;
    onDriver: (driverId: string | null) => void;
    onSlip: () => void;
    onCancel: () => void;
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const money = useMoney(props.currency);
    const wanted = useWantedText();
    const { card } = props;
    const next = nextStatus(card.status);
    const back = previousStatus(card.status);
    // Out needs a driver: the button stays until one is chosen, and says why.
    const blocked = next === "out" && !card.driverId;
    return (
        <article
            className={cn(
                "flex min-w-0 flex-col gap-2 rounded-lg border bg-background p-3 shadow-sm",
                card.late ? "border-danger-solid" : "border-border"
            )}
            aria-label={card.name}
        >
            <header className="flex min-w-0 items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-base font-semibold" title={card.name}>
                        {card.name}
                    </span>
                    <span className="flex items-center gap-1 text-sm tabular-nums">
                        <Clock className="size-4 shrink-0" aria-hidden />
                        {card.wantedAt
                            ? t("delivery.board.wanted", { time: wanted(card.wantedAt) })
                            : wanted(null)}
                    </span>
                </div>
                {card.late ? (
                    <Badge className="shrink-0 bg-danger-solid text-danger-foreground">
                        <TriangleAlert className="size-3" aria-hidden /> {t("delivery.board.late")}
                    </Badge>
                ) : null}
            </header>
            {card.address ? (
                <p className="flex min-w-0 items-start gap-1 text-sm">
                    <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span className="min-w-0 break-words">{card.address}</span>
                </p>
            ) : null}
            {card.notes ? <p className={cn(HINT, "break-words")}>{card.notes}</p> : null}
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="text-muted-foreground">
                    {t("delivery.board.items", { count: card.items })}
                </span>
                <span className="font-semibold tabular-nums">{money(card.total)}</span>
                {card.paid || card.payment === "paid" ? (
                    <Badge className="bg-success-soft text-success-ink">
                        {card.paid ? t("delivery.board.paid") : t("delivery.payments.paid")}
                    </Badge>
                ) : (
                    <span
                        className="min-w-0 truncate"
                        title={t(`delivery.payments.${card.payment}`)}
                    >
                        {t("delivery.board.collect", { amount: money(card.collect) })} -{" "}
                        {t(`delivery.payments.${card.payment}`)}
                    </span>
                )}
                {card.change > 0 ? (
                    <span className="font-medium text-warning-ink">
                        {t("delivery.board.change", { amount: money(card.change) })}
                    </span>
                ) : null}
            </div>
            <span className={settingType.small}>
                {t("delivery.board.taken", { time: format.time(card.receivedAt) })}
            </span>
            {card.status === "out" ? (
                <p className="flex items-center gap-1 text-sm">
                    <Bike className="size-4" aria-hidden /> {card.driverName}
                </p>
            ) : (
                <Select
                    aria-label={t("delivery.board.driver")}
                    placeholder={t("delivery.board.noDriver")}
                    disabled={!props.may}
                    value={card.driverId ?? ""}
                    onValueChange={(v) => props.onDriver(v === "none" ? null : v)}
                    options={[
                        { value: "none", label: t("delivery.board.noDriver") },
                        ...props.drivers.map((d) => ({ value: d.id, label: d.name }))
                    ]}
                />
            )}
            <div className="flex min-w-0 flex-wrap gap-2">
                {next ? (
                    <Button
                        className={cn(TOUCH, "flex-1")}
                        variant="primary"
                        disabled={!props.may || blocked}
                        title={blocked ? t("delivery.noDriver") : undefined}
                        onClick={() => props.onStep(next)}
                    >
                        <Check aria-hidden />{" "}
                        {t(`delivery.steps.${next as "kitchen" | "ready" | "out" | "delivered"}`)}
                    </Button>
                ) : null}
                {back ? (
                    <Button
                        className={TOUCH}
                        variant="ghost"
                        size="icon"
                        aria-label={t("delivery.back")}
                        title={t("delivery.back")}
                        disabled={!props.may}
                        onClick={() => props.onStep(back)}
                    >
                        <ArrowLeft aria-hidden />
                    </Button>
                ) : null}
            </div>
            <div className="flex min-w-0 flex-wrap gap-1">
                {card.mapUrl ? (
                    <Button className={TOUCH} variant="outline" size="sm" asChild>
                        <a href={card.mapUrl} target="_blank" rel="noreferrer noopener">
                            <MapPin aria-hidden /> {t("delivery.board.map")}
                        </a>
                    </Button>
                ) : null}
                {card.phone ? (
                    <Button className={TOUCH} variant="outline" size="sm" asChild>
                        <a href={`tel:${card.phone.replace(/[^\d+]/g, "")}`}>
                            <Phone aria-hidden /> {t("delivery.board.call")}
                        </a>
                    </Button>
                ) : null}
                <Button
                    className={TOUCH}
                    variant="outline"
                    size="sm"
                    disabled={!props.may}
                    onClick={props.onSlip}
                >
                    <Printer aria-hidden /> {t("delivery.board.slip")}
                </Button>
                {card.paid ? null : (
                    <Button className={TOUCH} variant="ghost" size="sm" onClick={props.onCancel}>
                        <Ban aria-hidden /> {t("delivery.board.cancel")}
                    </Button>
                )}
            </div>
        </article>
    );
}

function Finished({ card, currency }: { card: DeliveryCard; currency: string }) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const money = useMoney(currency);
    const at = card.status === "delivered" ? card.times.deliveredAt : card.times.canceledAt;
    return (
        <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate font-medium" title={card.address}>
                {card.name}
            </span>
            <Badge
                className={
                    card.status === "delivered"
                        ? "bg-success-soft text-success-ink"
                        : "bg-muted text-muted-foreground"
                }
            >
                {t(`delivery.statuses.${card.status}`)}
            </Badge>
            {at ? (
                <span className="tabular-nums text-muted-foreground">{format.time(at)}</span>
            ) : null}
            {card.driverName ? (
                <span className="flex items-center gap-1">
                    <Bike className="size-4" aria-hidden /> {card.driverName}
                </span>
            ) : null}
            <span className="tabular-nums">{money(card.total)}</span>
        </li>
    );
}
