"use client";

/**
 * The till: open the shift with its float, put cash in or take it out, read
 * the X report at any time, and close with a blind count - the expected
 * figure appears only after the count is entered - which gives the Z report.
 * Orders still open stay open for the next shift (the handover).
 *
 * Also the payment and discount dialogs the order panel opens.
 */

import { useLatest } from "./latest";
import { queuedPayments } from "../model/offline-queue";
import { missingForReceipt } from "../model/business-data";
import { BusinessDataNotice } from "./business-data-notice";
import { HINT, TOUCH, TOUCH_ROW, TOUCH_TALL } from "./touch";
import { LinesSkeleton } from "./skeleton-shapes";
import { useMoney } from "./menu-screen";
import { parsePrice } from "../model/catalog-csv";
import { useHospitalityLive } from "./live-client";
import type { closeShift, xReport } from "../lib/till";
import { useCallback, useEffect, useRef, useState } from "react";
import type { OrderView } from "../lib/orders";
import { useOfflineQueue, type OfflineQueue } from "./offline";
import type { OpenCheck } from "../lib/service-load";
import { AccountPicker, AccountsPanel } from "./accounts-panel";
import { PaidChecks } from "./paid-checks";
import {
    cashSettlement,
    changeDue,
    evenShare,
    itemsDue,
    lineTotal,
    quickTenders,
    type OrderTotals
} from "../model/pricing";
import { unwrap, useHospitalityT } from "./i18n";
import { chosenVenue } from "./venue-choice";
import { offersBizum } from "../model/till-schemas";
import { splitBasisKey } from "../model/cash";
import {
    givesChange,
    methodLabel,
    offeredTips,
    tenderMethod,
    tipFor,
    type Tender
} from "../model/tenders";
import { useHospitalityFormat } from "./format";
import { LoadFailed, NoVenue } from "./states";
import { ReasonPicker, useReasons } from "./reason-picker";
import { ApprovalDialog } from "./approval-dialog";
import { useMayCorrect } from "./device-grants";
import { seatChosen, seatsOn, toggleSeat } from "../model/seats";
import { discountShare, mayGive, type DiscountLimits } from "../model/discount-limits";
import { voidOrderAction } from "../actions/orders";
import { GiftCardPay } from "./gift-card-pay";
import { GiftSaleButton } from "./gift-card-issue";
import {
    Banknote,
    CreditCard,
    Gift,
    Minus,
    NotebookPen,
    Percent,
    Plus,
    Printer,
    Smartphone,
    SplitSquareHorizontal,
    Undo2,
    Wallet,
    X
} from "lucide-react";
import { MIXED, chargeTotal, planCharge, type PlannedPayment } from "../model/charge";
import {
    closeShiftAction,
    openShiftAction,
    payAction,
    printReceiptAction,
    readTillScreenAction,
    reprintZAction,
    setDiscountAction,
    voidPaymentAction
} from "../actions/till";
import { usePaidNotice, paidExtras, type PaidExtras } from "./print-notice";
import { useInvoiceOffer } from "./invoice-dialog";
import { ClosedMethods, MethodCountFields, VoidSummary, typedCounts } from "./close-counts";
import { PastZReports, PrintXButton } from "./past-z-reports";
import { DrawerButton, drawerWords } from "./drawer-button";
import { CustomerScreenPicker, useCustomerScreen } from "./display-push";
import type { PrintOutcome } from "../lib/printing";
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    cn,
    settingType,
    useToast
} from "@polaris/ui";

type Till = Awaited<ReturnType<typeof xReport>>;
type Closed = Awaited<ReturnType<typeof closeShift>>;

/**
 * `device`: shown on a linked till (the pos role). It opens the shift, moves
 * cash and opens the drawer itself; closing the day asks a manager's PIN.
 */
export function TillScreen({ manager, device = false }: { manager: boolean; device?: boolean }) {
    const t = useHospitalityT();
    const toast = useToast();
    const paidNotice = usePaidNotice();
    const invoices = useInvoiceOffer();
    // `country`, the tenders and the tip settings are missing from a venue cached before they were read.
    const [venue, setVenue] = useState<{
        id: string;
        currency: string;
        cashRoundingCents: number;
        country?: string;
        businessName?: string;
        taxId?: string;
        tenders?: Tender[];
        tipsEnabled?: boolean;
        tipPercents?: number[];
        customerScreen?: { enabled: boolean };
    } | null>(null);
    const [till, setTill] = useState<Till | undefined>(undefined);
    const [float, setFloat] = useState("");
    const [move, setMove] = useState({ kind: "out", amount: "", reason: "" });
    const [count, setCount] = useState("");
    const [methodCount, setMethodCount] = useState<Record<string, string>>({});
    const [closed, setClosed] = useState<Closed | null>(null);
    // Closing with checks still open asks first: they pass to the next shift, outside this Z.
    const [confirmClose, setConfirmClose] = useState(false);
    // On a linked till the Z waits for a manager's PIN.
    const [askZPin, setAskZPin] = useState(false);
    const [reprinting, setReprinting] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const [checks, setChecks] = useState<OpenCheck[]>([]);
    const [collecting, setCollecting] = useState<OrderView | null>(null);
    const money = useMoney(venue?.currency ?? "EUR");
    const fail = (caught: Error) =>
        toast.show({ title: t("errors.saveFailed"), body: caught.message });
    // One id per cash movement being typed, so a retry is the same movement.
    const moveId = useRef(crypto.randomUUID());

    const latest = useLatest();
    const load = useCallback(() => {
        latest(unwrap(() => readTillScreenAction({ venueId: chosenVenue() }), t("errors.loadFailed")))
            .then((answer) => {
                setFailed(null);
                if (answer.venue) setVenue(answer.venue);
                setTill(answer.till);
                setChecks(answer.checks);
            })
            .catch((caught: Error) => setFailed(caught.message));
    }, [t, latest]);
    useEffect(load, [load]);
    const queue = useOfflineQueue(
        load,
        (error) => toast.show({ title: t("errors.saveFailed"), body: error }),
        (op, answer) => {
            // A cash move opens the drawer on the till printer; a venue without one has no drawer to mention.
            if (
                op.kind !== "cash" ||
                !("drawer" in answer) ||
                answer.drawer === null ||
                answer.drawer === "noPrinter"
            )
                return;
            const words = drawerWords(answer.drawer as PrintOutcome);
            if (words === "drawer.failed" || words === "drawer.noDrawer")
                toast.show({ title: t(words) });
        }
    );
    useHospitalityLive(venue?.id ?? null, load);

    if (failed && till === undefined) return <LoadFailed message={failed} onRetry={load} />;
    if (till === undefined)
        return (
            <div className="mx-auto w-full max-w-md p-4 sm:p-6">
                <LinesSkeleton count={6} />
            </div>
        );
    if (!venue) return <NoVenue manager={manager} onReady={load} />;

    if (closed) {
        return (
            <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4 sm:p-6">
                <h2 className="text-xl font-semibold">
                    {t("till.zTitle", { number: closed.zNumber })}
                </h2>
                <Row label={t("till.counted")} value={money(closed.counted)} />
                <Row label={t("till.expected")} value={money(closed.expected)} />
                <Row
                    label={closed.difference < 0 ? t("till.short") : t("till.over")}
                    value={money(Math.abs(closed.difference))}
                    strong
                />
                {closed.carried.count ? (
                    <Row
                        label={t("till.carried", { count: closed.carried.count })}
                        value={money(closed.carried.due)}
                    />
                ) : null}
                <ClosedMethods
                    methods={closed.methods}
                    tenders={venue.tenders ?? []}
                    money={money}
                />
                <VoidSummary voids={closed.report.voids} money={money} />
                <Report report={closed.report} money={money} tenders={venue.tenders ?? []} />
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                    <p
                        role="status"
                        className={cn(
                            settingType.small,
                            "min-w-0 flex-[1_1_16rem]",
                            closed.printed === "printed" || closed.printed === "backup"
                                ? "text-muted-foreground"
                                : "text-danger-ink"
                        )}
                    >
                        {closed.printed === "printed" || closed.printed === "backup"
                            ? t("till.zPrinted")
                            : `${t("till.zNotPrinted")} ${t(`print.slip.${closed.printed ?? "failed"}`)}`}
                    </p>
                    <Button
                        className={TOUCH}
                        variant="outline"
                        disabled={reprinting}
                        onClick={() => {
                            setReprinting(true);
                            unwrap(
                                () => reprintZAction({ shiftId: closed.shiftId }),
                                t("errors.saveFailed")
                            )
                                .then((x) => setClosed({ ...closed, printed: x.printed }))
                                .catch(fail)
                                .finally(() => setReprinting(false));
                        }}
                    >
                        <Printer aria-hidden /> {t("till.zPrintAgain")}
                    </Button>
                </div>
                <Button
                    className={TOUCH}
                    data-primary-action
                    onClick={() => {
                        setClosed(null);
                        load();
                    }}
                >
                    {t("till.next")}
                </Button>
            </div>
        );
    }

    if (!till) {
        // Empty is a till that starts with no change in it, not a reason to keep the button disabled.
        const cents = float.trim() === "" ? 0 : parsePrice(float);
        return (
            <div className="mx-auto flex w-full max-w-md flex-col gap-4 p-4 sm:p-6">
                <h2 className="text-xl font-semibold">{t("till.openTitle")}</h2>
                <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
                    {t("till.float")}
                    <Input
                        inputMode="decimal"
                        value={float}
                        onChange={(e) => setFloat(e.target.value)}
                        placeholder="0,00"
                    />
                    <span className={cn(HINT, "font-normal")}>{t("till.floatHint")}</span>
                </label>
                <Button
                    className={TOUCH}
                    data-primary-action
                    disabled={cents === null}
                    onClick={() =>
                        cents !== null &&
                        unwrap(
                            () => openShiftAction({ venueId: venue.id, float: cents }),
                            t("errors.saveFailed")
                        )
                            .then(load)
                            .catch(fail)
                    }
                >
                    {t("till.open")}
                </Button>
                {manager ? <PastZReports venueId={venue.id} money={money} /> : null}
            </div>
        );
    }

    const moveCents = parsePrice(move.amount);
    const countCents = parsePrice(count);
    const methodCents = typedCounts(methodCount);
    const closeWith = async (pin?: string) => {
        if (countCents === null || methodCents === null) return;
        const x = await unwrap(
            () =>
                closeShiftAction({
                    venueId: venue.id,
                    counted: countCents,
                    methods: methodCents,
                    pin
                }),
            t("errors.saveFailed")
        );
        setConfirmClose(false);
        setClosed(x.closed);
        setCount("");
        setMethodCount({});
    };
    const closeNow = () => {
        if (device) {
            setConfirmClose(false);
            setAskZPin(true);
            return;
        }
        closeWith().catch(fail);
    };
    return (
        <div className="mx-auto grid w-full max-w-5xl items-start gap-6 p-4 sm:p-6 lg:grid-cols-2">
            <section
                className="flex min-w-0 flex-col gap-4"
                aria-labelledby="hospitality-till-shift"
            >
                <h2 id="hospitality-till-shift" className="truncate text-lg font-semibold">
                    {t("till.openSince", { name: till.shift.openedByName })}
                </h2>
                <OpenChecks
                    checks={checks}
                    money={money}
                    onCollect={setCollecting}
                    onCloseEmpty={(order) =>
                        unwrap(
                            () => voidOrderAction({ orderId: order.id, version: order.version }),
                            t("errors.saveFailed")
                        )
                            .then(() => {
                                toast.show({ title: t("void.closed") });
                                load();
                            })
                            .catch(fail)
                    }
                />
                <Report
                    report={till.report}
                    money={money}
                    tenders={venue.tenders ?? []}
                    hideExpected
                />
                <VoidSummary voids={till.report.voids} money={money} />
                {manager || device ? (
                    <div className="flex min-w-0 justify-start">
                        <PrintXButton venueId={venue.id} />
                    </div>
                ) : null}
                {missingForReceipt(venue).length > 0 ? <BusinessDataNotice manager={manager} /> : null}
                <PaidChecks
                    venueId={venue.id}
                    money={money}
                    manager={manager}
                    refreshKey={
                        till.report.sales + till.report.refunded + till.report.walkouts.count
                    }
                    onChanged={load}
                    queue={queue}
                    tenders={venue.tenders ?? []}
                />
                <AccountsPanel
                    venueId={venue.id}
                    money={money}
                    currency={venue.currency}
                    country={venue.country ?? ""}
                />
                <div className="flex min-w-0 justify-start">
                    <GiftSaleButton venueId={venue.id} money={money} onSold={load} />
                </div>
            </section>
            {invoices.dialog}
            {collecting && venue ? (
                <PayDialog
                    order={collecting}
                    queue={queue}
                    currency={venue.currency}
                    venueId={venue.id}
                    cashRounding={venue.cashRoundingCents}
                    country={venue.country ?? ""}
                    business={venue}
                    manager={manager}
                    tenders={venue.tenders ?? []}
                    tipPercents={offeredTips(venue)}
                    customerScreen={venue.customerScreen?.enabled !== false}
                    onClose={() => {
                        setCollecting(null);
                        load();
                    }}
                    onPaid={(ticketNo, printed, extras) => {
                        const orderId = collecting.id;
                        setCollecting(null);
                        paidNotice(
                            t("pay.done", { ticket: ticketNo ?? "" }),
                            printed,
                            extras,
                            () => printReceiptAction({ orderId }),
                            () => invoices.offer(orderId, ticketNo)
                        );
                        load();
                    }}
                />
            ) : null}
            {/* Nothing left to collect: on a phone, closing the day is what this screen is for, so it comes first. */}
            <section
                className={cn(
                    "flex min-w-0 flex-col gap-4",
                    checks.length === 0 && "max-lg:order-first"
                )}
            >
                <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-4">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        <h3 className="text-base font-semibold">{t("till.moveTitle")}</h3>
                        {manager || device ? <DrawerButton venueId={venue.id} /> : null}
                    </div>
                    <div className="flex gap-2">
                        <Select
                            value={move.kind}
                            onValueChange={(kind) => setMove({ ...move, kind })}
                            options={[
                                { value: "in", label: t("till.in") },
                                { value: "out", label: t("till.out") },
                                { value: "drop", label: t("till.drop") }
                            ]}
                        />
                        <Input
                            inputMode="decimal"
                            value={move.amount}
                            onChange={(e) => setMove({ ...move, amount: e.target.value })}
                            placeholder="0,00"
                            aria-label={t("till.amount")}
                        />
                    </div>
                    <Input
                        value={move.reason}
                        maxLength={120}
                        onChange={(e) => setMove({ ...move, reason: e.target.value })}
                        placeholder={t("till.reason")}
                    />
                    <Button
                        className={TOUCH}
                        variant="outline"
                        disabled={!moveCents}
                        onClick={() =>
                            moveCents &&
                            // Recorded on this till even with the server away: the id it carries is stored once on replay.
                            queue
                                .submit([
                                    {
                                        id: `cash:${moveId.current}`,
                                        kind: "cash",
                                        payload: {
                                            id: moveId.current,
                                            venueId: venue.id,
                                            kind: move.kind,
                                            amount: moveCents,
                                            reason: move.reason,
                                            madeAt: Date.now()
                                        }
                                    }
                                ])
                                .then((result) => {
                                    if (result.refused.length > 0)
                                        return fail(new Error(result.refused[0]));
                                    moveId.current = crypto.randomUUID();
                                    setMove({ kind: "out", amount: "", reason: "" });
                                    if (result.left > 0) toast.show({ title: t("offline.queued") });
                                    else load();
                                })
                                .catch(fail)
                        }
                    >
                        {t("till.record")}
                    </Button>
                </div>
                <div
                    className={cn(
                        "flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-4",
                        checks.length === 0 && "max-lg:order-first"
                    )}
                >
                    <h3 className="text-base font-semibold">{t("till.closeTitle")}</h3>
                    <p className="text-sm text-muted-foreground">{t("till.closeHint")}</p>
                    <Input
                        inputMode="decimal"
                        value={count}
                        onChange={(e) => setCount(e.target.value)}
                        placeholder="0,00"
                        aria-label={t("till.counted")}
                    />
                    <MethodCountFields
                        methods={till.report.methodsExpected ?? []}
                        tenders={venue.tenders ?? []}
                        value={methodCount}
                        onChange={setMethodCount}
                    />
                    <Button
                        className={TOUCH}
                        data-primary-action={checks.length === 0 || undefined}
                        disabled={countCents === null || methodCents === null}
                        onClick={() => (checks.length > 0 ? setConfirmClose(true) : closeNow())}
                    >
                        {t("till.close")}
                    </Button>
                    <Dialog open={confirmClose} onOpenChange={setConfirmClose}>
                        <DialogContent className="max-w-md">
                            <DialogHeader>
                                <DialogTitle>{t("till.openWarnTitle")}</DialogTitle>
                            </DialogHeader>
                            <div className="flex min-w-0 flex-col gap-4">
                                <p className={settingType.body}>
                                    {t("till.openWarnBody", {
                                        count: checks.length,
                                        due: money(checks.reduce((sum, c) => sum + c.left, 0))
                                    })}
                                </p>
                                <div className="flex flex-wrap justify-end gap-2">
                                    <Button
                                        className={TOUCH}
                                        variant="outline"
                                        onClick={() => setConfirmClose(false)}
                                    >
                                        {t("till.goBack")}
                                    </Button>
                                    <Button className={TOUCH} onClick={closeNow}>
                                        {t("till.closeAnyway")}
                                    </Button>
                                </div>
                            </div>
                        </DialogContent>
                    </Dialog>
                    {askZPin ? (
                        <ApprovalDialog
                            title={t("till.zPinTitle")}
                            body={<p className={settingType.body}>{t("till.zPinBody")}</p>}
                            confirmLabel={t("till.close")}
                            manager={false}
                            noReason
                            onClose={() => setAskZPin(false)}
                            run={(_, pin) => closeWith(pin)}
                        />
                    ) : null}
                </div>
                {manager ? <PastZReports venueId={venue.id} money={money} /> : null}
            </section>
        </div>
    );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
    return (
        <div
            className={cn(
                "flex min-w-0 items-baseline justify-between gap-3",
                strong ? "font-semibold text-foreground" : "text-muted-foreground"
            )}
        >
            <span className="min-w-0 truncate" title={label}>
                {label}
            </span>
            <span className="shrink-0 tabular-nums text-foreground">{value}</span>
        </div>
    );
}

/** Checks still open, part-paid first, with what is left: settle a table that left it for later. */
function OpenChecks(props: {
    checks: OpenCheck[];
    money: (c: number) => string;
    onCollect: (order: OrderView) => void;
    onCloseEmpty: (order: OrderView) => void;
}) {
    const t = useHospitalityT();
    return (
        <div className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-4">
            <h3 className="text-base font-semibold">{t("till.checksTitle")}</h3>
            {props.checks.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("till.checksEmpty")}</p>
            ) : null}
            {props.checks.map((c, i) => (
                <div
                    key={c.order.id}
                    className={`flex min-h-8 min-w-0 items-center gap-3 border-t border-border/60 pt-3 first-of-type:border-t-0 first-of-type:pt-0 ${TOUCH_ROW}`}
                >
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium" title={c.place}>
                            {c.place || t("till.noPlace")}
                        </span>
                        {c.order.paid > 0 ? (
                            <span
                                className={cn(
                                    settingType.small,
                                    "truncate text-muted-foreground tabular-nums"
                                )}
                            >
                                {t("till.checkPaid", { paid: props.money(c.order.paid) })}
                            </span>
                        ) : null}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">
                        {props.money(c.left)}
                    </span>
                    {c.left === 0 ? (
                        // Nothing on it: the table was opened by mistake or the guests left. One tap frees it.
                        <Button
                            className={TOUCH}
                            variant="outline"
                            onClick={() => props.onCloseEmpty(c.order)}
                        >
                            <X aria-hidden /> {t("void.close")}
                        </Button>
                    ) : (
                        <Button
                            className={TOUCH}
                            variant="outline"
                            data-primary-action={i === 0 || undefined}
                            onClick={() => props.onCollect(c.order)}
                        >
                            <Banknote aria-hidden /> {t("till.collect")}
                        </Button>
                    )}
                </div>
            ))}
        </div>
    );
}

function Report({
    report,
    money,
    hideExpected,
    tenders
}: {
    report: NonNullable<Till>["report"];
    money: (c: number) => string;
    hideExpected?: boolean;
    tenders: readonly Tender[];
}) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    const method = (m: string) => methodLabel(m, tenders, t);
    const split = report.tipSplit;
    return (
        <div
            className={cn(
                settingType.body,
                "flex flex-col gap-1.5 rounded-lg border border-border bg-background p-4"
            )}
        >
            <Row label={t("till.orders")} value={String(report.orders)} />
            {report.covers ? <Row label={t("till.covers")} value={String(report.covers)} /> : null}
            <Row label={t("till.sales")} value={money(report.sales)} strong />
            {report.orders ? (
                <Row label={t("till.averageCheck")} value={money(report.averageCheck ?? 0)} />
            ) : null}
            {report.covers ? (
                <Row label={t("till.averageCover")} value={money(report.averageCover ?? 0)} />
            ) : null}
            {report.byMethod.map((m) => (
                <Row key={m.method} label={method(m.method)} value={money(m.amount)} />
            ))}
            {/* Sales per channel only once there is more than one: a bar with tables alone sees nothing new. */}
            {(report.channels?.length ?? 0) > 1 ||
            report.channels?.some((c) => c.channel === "delivery")
                ? report.channels!.map((c) => (
                      <Row
                          key={`channel:${c.channel}`}
                          label={t(`till.channels.${c.channel}`, { count: c.orders })}
                          value={money(c.sales)}
                      />
                  ))
                : null}
            {report.deliveryFees ? (
                <Row label={t("till.deliveryFees")} value={money(report.deliveryFees)} />
            ) : null}
            {(report.drivers ?? []).map((d) => (
                <Row
                    key={`driver:${d.name}`}
                    label={t("till.driverCash", { name: d.name, count: d.deliveries })}
                    value={money(d.cash)}
                />
            ))}
            {report.settled.map((s) => (
                <Row
                    key={`settled-${s.method}`}
                    label={t("till.settled", { method: method(s.method) })}
                    value={money(s.amount)}
                />
            ))}
            {(report.giftSales ?? []).map((s) => (
                <Row
                    key={`gift-${s.method}`}
                    label={t("till.giftSales", { method: method(s.method) })}
                    value={money(s.amount)}
                />
            ))}
            {report.refunds.map((r) => (
                <Row
                    key={`refund-${r.method}`}
                    label={t("till.refunds", { method: method(r.method) })}
                    value={money(-r.amount)}
                />
            ))}
            {report.refunded ? (
                <Row label={t("till.net")} value={money(report.net)} strong />
            ) : null}
            {report.walkouts.count ? (
                <Row
                    label={t("till.walkouts", { count: report.walkouts.count })}
                    value={money(report.walkouts.lost)}
                />
            ) : null}
            {report.voidedPayments?.count ? (
                <Row
                    label={t("till.voidedPayments", { count: report.voidedPayments.count })}
                    value={money(-report.voidedPayments.amount)}
                />
            ) : null}
            {report.unconfirmed?.count ? (
                <Row
                    label={t("till.unconfirmed", { count: report.unconfirmed.count })}
                    value={money(-report.unconfirmed.amount)}
                    strong
                />
            ) : null}
            {report.offlineRefused ? (
                <Row
                    label={t("till.offlineRefused", { count: report.offlineRefused })}
                    value=""
                    strong
                />
            ) : null}
            <Row label={t("till.discounts")} value={money(report.discounts)} />
            {report.promotions ? (
                <Row label={`- ${t("till.offers")}`} value={money(report.promotions)} />
            ) : null}
            {report.service ? (
                <Row label={t("till.service")} value={money(report.service)} />
            ) : null}
            <Row label={t("till.tips")} value={money(report.tips)} />
            {(report.tipsBy ?? []).map((x) => (
                <Row
                    key={`tip:${x.name}`}
                    label={`- ${x.name || t("till.tipsNobody")}`}
                    value={money(x.amount)}
                />
            ))}
            {(report.tipsByMethod ?? []).map((x) => (
                <Row
                    key={`tip-method:${x.method}`}
                    label={t("till.tipsByMethod", { method: method(x.method) })}
                    value={money(x.amount)}
                />
            ))}
            {report.tips && report.tipsCash !== undefined ? (
                <>
                    <Row label={t("till.tipsCash")} value={money(report.tipsCash)} />
                    <Row label={t("till.tipsCard")} value={money(report.tipsCard ?? 0)} />
                </>
            ) : null}
            {report.tipsRefunded ? (
                <Row label={t("till.tipsRefunded")} value={money(-report.tipsRefunded)} />
            ) : null}
            {split && split.shares.length > 0 ? (
                <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-2">
                    <Row
                        label={`${t("till.tipSplit", { count: split.shares.length })} - ${t(splitBasisKey(split))}`}
                        value={money(split.amount)}
                        strong
                    />
                    {split.shares.map((x) => (
                        <Row
                            key={`share:${x.name}`}
                            label={`- ${x.name}`}
                            value={money(x.amount)}
                        />
                    ))}
                </div>
            ) : null}
            {report.rounding ? (
                <Row label={t("till.rounding")} value={money(report.rounding)} />
            ) : null}
            <Row label={t("till.in")} value={money(report.cashIn)} />
            <Row label={t("till.out")} value={money(report.cashOut)} />
            {report.drops?.count ? (
                <Row
                    label={t("till.drops", { count: report.drops.count })}
                    value={money(report.drops.amount)}
                />
            ) : null}
            {report.taxes.map((x) => (
                <Row
                    key={x.rateBp}
                    label={t("till.tax", { rate: format.rate(x.rateBp) })}
                    value={money(x.amount)}
                />
            ))}
            {hideExpected ? null : (
                <Row label={t("till.expected")} value={money(report.expected)} />
            )}
        </div>
    );
}

type PayMode = "whole" | "items" | "even";

/**
 * Taking payment: the whole bill, some items (split by item) or one equal
 * part; a tip on top; then the way to pay on one tile each (cash, card, Bizum
 * in Spain, the venue's own, mixed, gift card, a tab), the cash handed over
 * with one-tap amounts and the change in large figures, and one Charge button
 * (model/charge). A mixed payment sends its cash part and the rest together.
 */
/** The tax rows of a check, one per rate, as its ticket prints them; with tax on top, the subtotal first. */
export function TaxRows({ totals, money }: { totals: OrderTotals; money: (c: number) => string }) {
    const t = useHospitalityT();
    const format = useHospitalityFormat();
    if (totals.taxes.length === 0) return null;
    return (
        <div className="flex flex-col gap-0.5 text-sm text-muted-foreground">
            {totals.taxIncluded ? null : (
                <Row
                    label={t("pay.subtotal")}
                    value={money(totals.total - totals.taxes.reduce((s, x) => s + x.amount, 0))}
                />
            )}
            {totals.taxes.map((x) => (
                <Row
                    key={x.rateBp}
                    label={t(totals.taxIncluded ? "pay.taxIn" : "pay.taxOn", {
                        rate: format.rate(x.rateBp),
                        base: money(x.base)
                    })}
                    value={money(x.amount)}
                />
            ))}
        </div>
    );
}

/**
 * Charging a check. A venue that may not issue a receipt yet
 * (model/business-data) is told what is missing instead; an empty check still
 * opens, since voiding it sells nothing.
 */
export function PayDialog(props: Parameters<typeof ChargeDialog>[0] & {
    /** The venue's legal data, as the screen holds it. */
    business?: { readonly businessName?: string; readonly taxId?: string } | null;
}) {
    const t = useHospitalityT();
    const { business, ...rest } = props;
    const blocked =
        missingForReceipt({ country: props.country, businessName: business?.businessName, taxId: business?.taxId }).length > 0 &&
        props.order.lines.some((l) => l.status !== "void");
    if (!blocked) return <ChargeDialog {...rest} />;
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="flex flex-col gap-3 sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("businessData.dialogTitle")}</DialogTitle>
                </DialogHeader>
                <BusinessDataNotice manager={props.manager === true} />
            </DialogContent>
        </Dialog>
    );
}

function ChargeDialog(props: {
    order: OrderView;
    currency: string;
    venueId: string;
    /** The venue's cash rounding step in cents (0: none). */
    cashRounding: number;
    /** The venue's country ("" never set): Bizum is offered in Spain. */
    country: string;
    /** The venue's own ways to pay; archived ones are not offered. */
    tenders?: readonly Tender[];
    /** Suggested tips in percent; empty: the venue takes no tips and none is asked. */
    tipPercents?: readonly number[];
    /** False when the venue has no customer screen: nothing is put on one and no screen is offered. */
    customerScreen?: boolean;
    queue: OfflineQueue;
    /** False when the till is known to be closed: a manager opens it here, as Square asks to start the drawer on Charge. */
    tillOpen?: boolean;
    manager?: boolean;
    onTillOpened?: () => void;
    /** One part of a split made on the check (model/bill-split): that amount is charged, and no other way to split is offered. */
    presetDue?: number;
    onClose: () => void;
    onPaid: (ticketNo: string | null, printed: PrintOutcome | null, extras?: PaidExtras) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const money = useMoney(props.currency);
    /** Payments voided here: gone from the check at once, and back if the server refuses. */
    const [voidedIds, setVoidedIds] = useState<ReadonlySet<string>>(new Set());
    const [voiding, setVoiding] = useState<TakenPayment | null>(null);
    const mayCorrect = useMayCorrect();
    const correctionReasons = useReasons(null, "correction");
    const taken = (props.order.payments ?? []).filter((p) => !voidedIds.has(p.id));
    const gone = (props.order.payments ?? []).filter((p) => voidedIds.has(p.id));
    const stored = props.order.paid - gone.reduce((s, p) => s + p.amount, 0);
    // Payments this device took with no network: already paid, only not sent yet.
    const waiting = queuedPayments(props.queue.ops ?? [], props.order.id, {
        total: props.order.totals.total,
        paid: stored,
        stored: new Set((props.order.payments ?? []).map((p) => p.id)),
        cashRounding: props.cashRounding
    });
    const paid = stored + waiting.covered;
    const paidLineIds = [
        ...props.order.paidLineIds.filter((id) => !gone.some((p) => p.lineIds?.includes(id))),
        ...waiting.lineIds
    ];
    const left = Math.max(0, props.order.totals.total - paid);
    // A set menu's dishes are paid with its line, never as items of their own.
    const live = props.order.lines.filter((l) => l.status !== "void" && !l.setOf);
    const open = live.filter((l) => !paidLineIds.includes(l.id));
    const [mode, setMode] = useState<PayMode>("whole");
    const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
    // As many parts as guests at the table, the usual case; 2 when nobody counted them.
    const [parts, setParts] = useState(() => Math.min(50, Math.max(2, props.order.covers)));
    const even = evenShare(props.order.totals.total, paid, parts);
    const [tipPercent, setTipPercent] = useState<number | null>(null);
    // A check reopened from a paid one is charged again with the tip it had, unless someone changes it.
    const formerTip =
        props.presetDue === undefined
            ? Math.max(
                  0,
                  (props.order.formerTip ?? 0) -
                      (props.order.payments ?? []).reduce((s, p) => s + p.tip, 0)
              )
            : 0;
    const [tipTyped, setTipTyped] = useState(() =>
        formerTip > 0 ? (formerTip / 100).toFixed(2) : ""
    );
    const [tendered, setTendered] = useState("");
    /** The way to pay picked on the tiles; cash until another is tapped. */
    const [method, setMethod] = useState<string>("cash");
    /** A mixed payment: the part paid in cash, and the way the rest is paid. */
    const [cashPart, setCashPart] = useState("");
    const [restMethod, setRestMethod] = useState<string>("card");
    const [pending, setPending] = useState(false);
    /** Choosing the tab to charge this payment to. */
    const [onAccount, setOnAccount] = useState(false);
    const [onGift, setOnGift] = useState(false);
    const [tillOpened, setTillOpened] = useState(false);
    const tillClosed = props.tillOpen === false && !tillOpened;
    // A ref, not state: two taps in one frame both see `pending` false.
    const busy = useRef(false);
    // One payment id per amount, method and tip while the dialog is open, so a
    // retry after a lost answer is the same payment, never a second one.
    const paymentIds = useRef(new Map<string, string>());
    const due = Math.min(
        left,
        props.presetDue !== undefined
            ? props.presetDue
            : mode === "items"
              ? itemsDue(live, props.order.totals.total, chosen)
              : mode === "even"
                ? even.due
                : left
    );
    const tipPercents = props.tipPercents ?? [];
    const tipsOn = tipPercents.length > 0;
    const offered = (props.tenders ?? []).filter((x) => !x.archived);
    // A typed tip that cannot be read blocks the charge; it is never taken as no tip.
    const tipUnreadable =
        tipsOn && tipPercent === null && tipTyped.trim() !== "" && parsePrice(tipTyped) === null;
    const tip = !tipsOn
        ? 0
        : tipPercent !== null
          ? tipFor(due, tipPercent)
          : (parsePrice(tipTyped) ?? 0);
    const total = due + tip;
    const [screen, setScreen] = useCustomerScreen(
        props.venueId,
        props.order.id,
        total,
        props.customerScreen !== false
    );
    // Cash that settles the whole rest of the check rounds to the venue's step; the
    // server works out the same rounding itself and never takes it from here.
    const settle =
        due === left ? cashSettlement(left, props.cashRounding) : { amount: due, rounding: 0 };
    const cashTotal = settle.amount + tip;
    const typed = parsePrice(tendered);
    // The ways to pay this venue takes, one tile each; a gift card and a tab open a step of their own.
    const restMethods = [
        { method: "card", label: t("pay.methods.card") },
        ...(offersBizum(props.country) ? [{ method: "bizum", label: t("pay.methods.bizum") }] : []),
        ...offered.map((x) => ({ method: tenderMethod(x.id), label: x.name }))
    ];
    const tiles: Array<{
        method: string;
        label: string;
        icon: typeof Banknote;
        flow?: () => void;
    }> = [
        { method: "cash", label: t("pay.methods.cash"), icon: Banknote },
        { method: "card", label: t("pay.methods.card"), icon: CreditCard },
        ...(offersBizum(props.country)
            ? [{ method: "bizum", label: t("pay.methods.bizum"), icon: Smartphone }]
            : []),
        ...offered.map((x) => ({ method: tenderMethod(x.id), label: x.name, icon: Wallet })),
        { method: MIXED, label: t("pay.methods.mixed"), icon: SplitSquareHorizontal },
        {
            method: "giftCard",
            label: t("pay.methods.giftCard"),
            icon: Gift,
            flow: () => setOnGift(true)
        },
        {
            method: "account",
            label: t("pay.methods.account"),
            icon: NotebookPen,
            flow: () => setOnAccount(true)
        }
    ];
    // An empty check is voided, not paid: nothing fired, so no reason or approval is asked.
    const closeEmpty = () => {
        if (busy.current) return;
        busy.current = true;
        setPending(true);
        unwrap(
            () => voidOrderAction({ orderId: props.order.id, version: props.order.version }),
            t("errors.saveFailed")
        )
            .then(() => {
                toast.show({ title: t("void.closed") });
                props.onClose();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => {
                busy.current = false;
                setPending(false);
            });
    };
    /**
     * Sends one charge: one payment, or the two of a mixed payment together.
     * Split by item, the lines go with the first payment, so they are paid once.
     */
    const send = (
        payments: ReadonlyArray<
            PlannedPayment & { readonly accountId?: string | null; readonly giftCode?: string }
        >,
        change: number
    ) => {
        // Nothing due only goes through to close a check with nothing left on it at all.
        if (
            busy.current ||
            payments.length === 0 ||
            (due <= 0 && (left > 0 || live.length === 0 || waiting.covered > 0))
        )
            return;
        busy.current = true;
        setPending(true);
        const lineIds = mode === "items" ? [...chosen] : [];
        const body = payments.map((p, index) => {
            const lines = index === 0 ? lineIds : [];
            const id = paymentId(
                `${index}:${p.method}:${p.amount}:${p.tip}:${lines.join(",")}:${p.accountId ?? ""}:${p.giftCode ?? ""}`
            );
            return {
                id,
                method: p.method,
                amount: p.amount,
                tip: p.tip,
                tendered: p.tendered,
                lineIds: lines,
                accountId: p.accountId ?? null,
                ...(p.giftCode ? { giftCode: p.giftCode } : {})
            };
        });
        const payload = { orderId: props.order.id, payments: body };
        const showChange = () =>
            change > 0 && toast.show({ title: t("pay.change", { amount: money(change) }) });
        // A payment is shown as done only once the server took it, or once it is in this
        // device's queue that replays it (same id, so it is stored once) when the server is back.
        // Anything already queued goes first, so the payment never overtakes the lines it pays.
        const queued = async () => {
            const result = await props.queue.submit([
                { id: `pay:${body[0]!.id}`, kind: "pay", payload }
            ]);
            if (result.refused.length > 0) throw new Error(result.refused[0]);
            showChange();
            if (result.left > 0) {
                toast.show({ title: t("offline.paymentQueued") });
                return props.onClose();
            }
            // Sent from the queue: ask again (the same id changes nothing) for the ticket number.
            const answer = await unwrap(() => payAction(payload), t("errors.saveFailed"));
            if (answer.closed) props.onPaid(answer.ticketNo, answer.printed, paidExtras(answer));
            else props.onClose();
        };
        const direct = async () => {
            let answer: Awaited<ReturnType<typeof payAction>>;
            try {
                answer = await payAction(payload);
            } catch {
                // No answer at all (no network, the server restarting): keep it on the device.
                return queued();
            }
            if (!answer.ok) throw new Error(answer.error);
            showChange();
            if (answer.closed) props.onPaid(answer.ticketNo, answer.printed, paidExtras(answer));
            else props.onClose();
        };
        (props.queue.waiting > 0 ? queued() : direct())
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => {
                busy.current = false;
                setPending(false);
            });
    };
    /** One payment by a way that has a flow of its own (a gift card, a tab) or closes a check with nothing to pay. */
    const pay = (
        method: string,
        handed: number,
        accountId: string | null = null,
        gift: { code: string; amount: number } | null = null
    ) => {
        const amount = gift ? gift.amount : method === "cash" ? settle.amount : due;
        // A tab carries no tip: it is added when the account is paid off, if at all.
        const tipped = method === "account" || gift || due === 0 ? 0 : tip;
        const paidWith = gift ? gift.amount : method === "cash" ? cashTotal : total;
        send(
            [
                {
                    method,
                    amount,
                    tip: tipped,
                    tendered: handed,
                    accountId,
                    ...(gift ? { giftCode: gift.code } : {})
                }
            ],
            handed > paidWith ? changeDue(paidWith, handed) : 0
        );
    };
    // The way to pay picked on the tiles, the cash handed over, and a mixed payment's cash part and other way.
    const plan = planCharge({
        method,
        due,
        cashDue: settle.amount,
        tip,
        tendered: typed,
        givesChange: givesChange(method, props.tenders ?? []),
        cashPart: parsePrice(cashPart),
        restMethod
    });
    const handedField =
        method === "cash" || (method !== MIXED && givesChange(method, props.tenders ?? []));
    const quick = quickTenders(chargeTotal({ method, due, cashDue: settle.amount, tip }));
    const charge = () => plan.ok && !tipUnreadable && send(plan.payments, plan.change);
    const paymentId = (key: string) => {
        const known = paymentIds.current.get(key);
        if (known) return known;
        const made = crypto.randomUUID();
        paymentIds.current.set(key, made);
        return made;
    };
    const toggle = (id: string) =>
        setChosen((all) => {
            const next = new Set(all);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    // Voiding a payment takes the dialog's place (one dialog at a time) and gives it back after.
    if (voiding) {
        const v = voiding;
        const way = methodLabel(v.method, props.tenders ?? [], t);
        return (
            <ApprovalDialog
                title={t("correction.voidTitle", { amount: money(v.amount + v.tip), method: way })}
                body={
                    <p className="text-sm text-muted-foreground">
                        {t("correction.voidHint", { method: way })}
                    </p>
                }
                confirmLabel={t("correction.voidConfirm")}
                manager={props.manager ?? false}
                reasons={correctionReasons}
                withNote
                onClose={() => setVoiding(null)}
                run={(reason, pin, note) => {
                    setVoidedIds((all) => new Set(all).add(v.id));
                    return unwrap(
                        () =>
                            voidPaymentAction({
                                id: crypto.randomUUID(),
                                paymentId: v.id,
                                reason,
                                note,
                                pin
                            }),
                        t("errors.saveFailed")
                    )
                        .then(() =>
                            toast.show({
                                title: t("correction.voided", { amount: money(v.amount + v.tip) })
                            })
                        )
                        .catch((caught: Error) => {
                            setVoidedIds((all) => {
                                const next = new Set(all);
                                next.delete(v.id);
                                return next;
                            });
                            throw caught;
                        });
                }}
            />
        );
    }
    return (
        <Dialog open onOpenChange={(isOpen) => !isOpen && props.onClose()}>
            <DialogContent className="flex flex-col overflow-hidden sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("pay.title", { amount: money(total) })}</DialogTitle>
                </DialogHeader>
                {/* The figure the customer is told: read at arm's length, like the pay screen of any till. */}
                <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border bg-background p-3">
                    <span className="truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        {t("order.due")}
                    </span>
                    <span
                        className="truncate text-4xl font-bold tabular-nums tracking-tight sm:text-5xl"
                        data-testid="pay-due"
                    >
                        {money(due)}
                    </span>
                    {waiting.covered > 0 ? (
                        <span className="text-xs text-muted-foreground" role="status">
                            {t("offline.paymentWaiting", { amount: money(waiting.covered) })}
                        </span>
                    ) : null}
                </div>
                {onGift ? (
                    <div className="max-h-[75dvh] overflow-y-auto">
                        <GiftCardPay
                            venueId={props.venueId}
                            orderId={props.order.id}
                            due={due}
                            money={money}
                            disabled={pending || tipUnreadable}
                            onPay={(code, amount) => pay("giftCard", 0, null, { code, amount })}
                            onBack={() => setOnGift(false)}
                        />
                    </div>
                ) : onAccount ? (
                    <div className="max-h-[75dvh] overflow-y-auto">
                        <AccountPicker
                            venueId={props.venueId}
                            amount={due}
                            money={money}
                            disabled={pending}
                            onPick={(account) => pay("account", 0, account.id)}
                            onBack={() => setOnAccount(false)}
                        />
                    </div>
                ) : tillClosed ? (
                    <ClosedTill
                        venueId={props.venueId}
                        manager={props.manager ?? false}
                        onOpened={() => {
                            setTillOpened(true);
                            props.onTillOpened?.();
                        }}
                    />
                ) : (
                    <div className="flex max-h-[75dvh] flex-col gap-4 overflow-y-auto">
                        <TaxRows totals={props.order.totals} money={money} />
                        {taken.length > 0 ? (
                            <TakenPayments
                                payments={taken}
                                money={money}
                                label={(m) => methodLabel(m, props.tenders ?? [], t)}
                                mayVoid={mayCorrect}
                                onVoid={setVoiding}
                            />
                        ) : null}
                        {props.customerScreen !== false && (
                            <CustomerScreenPicker screen={screen} onChange={setScreen} />
                        )}
                        <div
                            className={cn(
                                "grid grid-cols-3 gap-2",
                                props.presetDue !== undefined && "hidden"
                            )}
                            role="group"
                            aria-label={t("pay.modeLabel")}
                        >
                            {(["whole", "items", "even"] as const).map((m) => (
                                <Button
                                    className={cn(
                                        TOUCH,
                                        mode === m &&
                                            "border-foreground bg-foreground text-background hover:border-foreground hover:bg-foreground/90"
                                    )}
                                    key={m}
                                    size="sm"
                                    variant="outline"
                                    aria-pressed={mode === m}
                                    onClick={() => setMode(m)}
                                >
                                    <span className="truncate">{t(`pay.modes.${m}`)}</span>
                                </Button>
                            ))}
                        </div>
                        {mode === "items" && seatsOn(open).length > 0 ? (
                            <div
                                className="flex min-w-0 flex-wrap gap-1.5"
                                role="group"
                                aria-label={t("seats.split")}
                            >
                                {seatsOn(open).map((s) => (
                                    <Button
                                        className={TOUCH}
                                        key={s}
                                        size="sm"
                                        variant={
                                            seatChosen(open, s, chosen) ? "primary" : "outline"
                                        }
                                        aria-pressed={seatChosen(open, s, chosen)}
                                        onClick={() => setChosen((all) => toggleSeat(open, s, all))}
                                    >
                                        {t("seats.seat", { seat: s })}
                                    </Button>
                                ))}
                            </div>
                        ) : null}
                        {mode === "items" ? (
                            <ul className="flex flex-col gap-1">
                                {open.map((l) => (
                                    <li key={l.id}>
                                        <button
                                            type="button"
                                            aria-pressed={chosen.has(l.id)}
                                            onClick={() => toggle(l.id)}
                                            data-hosp-tap
                                            className={cn(
                                                "flex w-full min-w-0 items-center gap-2 rounded-md border border-border px-3 py-2 text-start text-sm",
                                                TOUCH_ROW,
                                                chosen.has(l.id) && "border-primary bg-primary/10"
                                            )}
                                        >
                                            <span className="w-6 shrink-0 text-end tabular-nums">
                                                {l.quantity}
                                            </span>
                                            <span
                                                className="min-w-0 flex-1 truncate"
                                                title={l.name}
                                            >
                                                {l.name}
                                            </span>
                                            {l.seat > 0 ? (
                                                <span className="shrink-0 text-xs text-muted-foreground">
                                                    {t("seats.short", { seat: l.seat })}
                                                </span>
                                            ) : null}
                                            <span className="shrink-0 tabular-nums">
                                                {money(lineTotal(l))}
                                            </span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                        {mode === "even" ? (
                            <div className="flex items-center gap-2">
                                <Button
                                    className={TOUCH}
                                    variant="outline"
                                    size="icon"
                                    aria-label={t("pay.fewer")}
                                    disabled={parts <= Math.max(2, even.paidShares + 1)}
                                    onClick={() => setParts(parts - 1)}
                                >
                                    <Minus aria-hidden />
                                </Button>
                                <span className="flex min-w-0 flex-1 flex-col items-center text-center">
                                    <span className="max-w-full truncate">
                                        {t("pay.parts", { count: parts, amount: money(due) })}
                                    </span>
                                    {even.paidShares > 0 ? (
                                        <span className="max-w-full truncate text-xs text-muted-foreground">
                                            {t("pay.partsPaid", {
                                                paid: even.paidShares,
                                                count: parts
                                            })}
                                        </span>
                                    ) : null}
                                </span>
                                <Button
                                    className={TOUCH}
                                    variant="outline"
                                    size="icon"
                                    aria-label={t("pay.more")}
                                    disabled={parts >= 50}
                                    onClick={() => setParts(parts + 1)}
                                >
                                    <Plus aria-hidden />
                                </Button>
                            </div>
                        ) : null}
                        {tipsOn && left > 0 ? (
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span className="me-1 text-sm text-muted-foreground">
                                    {t("pay.tip")}
                                </span>
                                <Button
                                    className={TOUCH}
                                    size="sm"
                                    variant={
                                        tipPercent === null && !tipTyped ? "primary" : "outline"
                                    }
                                    onClick={() => {
                                        setTipPercent(null);
                                        setTipTyped("");
                                    }}
                                >
                                    {t("pay.noTip")}
                                </Button>
                                {tipPercents.map((p) => (
                                    <Button
                                        className={TOUCH}
                                        key={p}
                                        size="sm"
                                        variant={tipPercent === p ? "primary" : "outline"}
                                        onClick={() => {
                                            setTipPercent(p);
                                            setTipTyped("");
                                        }}
                                    >
                                        {format.rate(p * 100)}
                                    </Button>
                                ))}
                                <Input
                                    className="w-24"
                                    inputMode="decimal"
                                    value={tipTyped}
                                    onChange={(e) => {
                                        setTipTyped(e.target.value);
                                        setTipPercent(null);
                                    }}
                                    placeholder="0,00"
                                    aria-label={t("pay.tip")}
                                    aria-invalid={tipUnreadable}
                                />
                            </div>
                        ) : null}
                        {due > 0 ? (
                            <>
                                <div
                                    className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3"
                                    role="group"
                                    aria-label={t("pay.methodLabel")}
                                    data-pay-methods
                                >
                                    {tiles.map((tile) => (
                                        <button
                                            key={tile.method}
                                            type="button"
                                            aria-pressed={
                                                tile.flow ? undefined : method === tile.method
                                            }
                                            disabled={pending}
                                            onClick={() =>
                                                tile.flow ? tile.flow() : setMethod(tile.method)
                                            }
                                            data-pay-method={tile.method}
                                            className={cn(
                                                "flex min-w-0 flex-col items-start justify-between gap-1 rounded-lg border px-3 py-2 text-start text-sm font-medium text-foreground transition-colors hover:bg-muted/50 disabled:opacity-60",
                                                TOUCH_TALL,
                                                !tile.flow && method === tile.method
                                                    ? "border-primary bg-primary/10 ring-2 ring-primary"
                                                    : "border-border bg-background"
                                            )}
                                        >
                                            <tile.icon className="size-5 shrink-0" aria-hidden />
                                            <span
                                                className="w-full min-w-0 truncate"
                                                title={tile.label}
                                            >
                                                {tile.label}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                                {handedField ? (
                                    <div className="flex min-w-0 flex-col gap-2">
                                        <label className="flex min-w-0 flex-col gap-1 text-sm">
                                            <span className="font-medium">{t("pay.tendered")}</span>
                                            <Input
                                                inputMode="decimal"
                                                value={tendered}
                                                onChange={(e) => setTendered(e.target.value)}
                                                placeholder={format.typed(plan.total)}
                                                aria-label={t("pay.tendered")}
                                                data-pay-tendered
                                            />
                                        </label>
                                        <div
                                            className="flex min-w-0 flex-wrap gap-1.5"
                                            role="group"
                                            aria-label={t("pay.quickCash")}
                                        >
                                            {quick.map((amount) => (
                                                <Button
                                                    className={TOUCH}
                                                    key={amount}
                                                    size="sm"
                                                    variant={
                                                        typed === amount ? "primary" : "outline"
                                                    }
                                                    disabled={pending}
                                                    onClick={() =>
                                                        setTendered(format.typed(amount))
                                                    }
                                                >
                                                    <Banknote aria-hidden />{" "}
                                                    {amount === quick[0]
                                                        ? t("pay.tenderExact", {
                                                              amount: money(amount)
                                                          })
                                                        : money(amount)}
                                                </Button>
                                            ))}
                                        </div>
                                    </div>
                                ) : null}
                                {method === MIXED ? (
                                    <div className="flex min-w-0 flex-col gap-2" data-pay-mixed>
                                        <label className="flex min-w-0 flex-col gap-1 text-sm">
                                            <span className="font-medium">{`${t("pay.cashPart")} *`}</span>
                                            <Input
                                                inputMode="decimal"
                                                value={cashPart}
                                                onChange={(e) => setCashPart(e.target.value)}
                                                placeholder="0,00"
                                                aria-label={t("pay.cashPart")}
                                                aria-invalid={
                                                    !plan.ok &&
                                                    plan.reason === "cashPart" &&
                                                    cashPart.trim() !== ""
                                                }
                                            />
                                        </label>
                                        <div
                                            className="flex min-w-0 flex-wrap gap-1.5"
                                            role="group"
                                            aria-label={t("pay.restBy")}
                                        >
                                            <span className="w-full text-sm text-muted-foreground">
                                                {t("pay.restBy")}
                                            </span>
                                            {restMethods.map((m) => (
                                                <Button
                                                    className={cn(TOUCH, "min-w-0")}
                                                    key={m.method}
                                                    size="sm"
                                                    variant={
                                                        restMethod === m.method
                                                            ? "primary"
                                                            : "outline"
                                                    }
                                                    aria-pressed={restMethod === m.method}
                                                    onClick={() => setRestMethod(m.method)}
                                                >
                                                    <span
                                                        className="min-w-0 truncate"
                                                        title={m.label}
                                                    >
                                                        {m.label}
                                                    </span>
                                                </Button>
                                            ))}
                                        </div>
                                        {plan.ok ? (
                                            <p className="text-sm text-muted-foreground">
                                                {t("pay.mixedSplit", {
                                                    cash: money(plan.payments[0]!.amount),
                                                    rest: money(
                                                        plan.payments[1]!.amount +
                                                            plan.payments[1]!.tip
                                                    ),
                                                    method:
                                                        restMethods.find(
                                                            (m) => m.method === restMethod
                                                        )?.label ?? ""
                                                })}
                                            </p>
                                        ) : cashPart.trim() !== "" && plan.reason === "cashPart" ? (
                                            <p className="text-sm text-danger-ink">
                                                {t("pay.cashPartRange", { amount: money(due) })}
                                            </p>
                                        ) : null}
                                    </div>
                                ) : null}
                                {settle.rounding !== 0 && method === "cash" ? (
                                    <p className="text-sm text-muted-foreground">
                                        {t("pay.cashRounded", {
                                            amount: money(cashTotal),
                                            rounding: money(-settle.rounding)
                                        })}
                                    </p>
                                ) : null}
                                {handedField ? (
                                    // What was handed over and the change, read at arm's length before the drawer opens.
                                    <div
                                        className="grid min-w-0 grid-cols-2 gap-2"
                                        aria-live="polite"
                                    >
                                        <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border bg-background p-3">
                                            <span className="truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                                {t("pay.tendered")}
                                            </span>
                                            <span className="truncate text-2xl font-semibold tabular-nums">
                                                {money(typed ?? plan.total)}
                                            </span>
                                        </div>
                                        <div
                                            className={cn(
                                                "flex min-w-0 flex-col gap-0.5 rounded-lg border p-3",
                                                plan.ok && plan.change > 0
                                                    ? "border-primary bg-primary/10"
                                                    : "border-border bg-background"
                                            )}
                                        >
                                            <span className="truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                                {t("pay.changeLabel")}
                                            </span>
                                            <span
                                                className="truncate text-3xl font-bold tabular-nums"
                                                data-testid="pay-change"
                                            >
                                                {money(plan.ok ? plan.change : 0)}
                                            </span>
                                        </div>
                                    </div>
                                ) : null}
                                {!plan.ok && plan.reason === "short" ? (
                                    <p className="text-sm font-medium text-danger-ink">
                                        {t("pay.short", { amount: money(plan.short) })}
                                    </p>
                                ) : null}
                                <Button
                                    className={cn(TOUCH_TALL, "w-full text-base font-semibold")}
                                    data-primary-action
                                    data-pay-charge
                                    disabled={pending || !plan.ok || tipUnreadable}
                                    onClick={charge}
                                >
                                    <span className="min-w-0 truncate">
                                        {t("pay.charge", { amount: money(plan.total) })}
                                    </span>
                                </Button>
                                {due < left ? (
                                    <p className="text-sm text-muted-foreground">
                                        {t("pay.partial", { amount: money(left - due) })}
                                    </p>
                                ) : null}
                            </>
                        ) : left === 0 && live.length > 0 ? (
                            // Everything on it was given away (an invitation, a 100% discount): it closes with nothing paid.
                            <Button
                                className={TOUCH}
                                data-primary-action
                                disabled={pending}
                                onClick={() => pay("cash", 0)}
                            >
                                {t("pay.closeFree")}
                            </Button>
                        ) : live.length === 0 ? (
                            // Nothing was ever rung up (or all of it was removed): there is nothing to pay,
                            // so the check is closed as empty instead of waiting for a payment (BUG-0226).
                            <Button
                                className={TOUCH}
                                data-primary-action
                                disabled={pending}
                                onClick={closeEmpty}
                            >
                                {t("pay.closeEmpty")}
                            </Button>
                        ) : (
                            <p className="text-sm text-muted-foreground">{t("pay.pickItems")}</p>
                        )}
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}

type TakenPayment = NonNullable<OrderView["payments"]>[number];

/**
 * What has been charged on the check so far, one row per payment, each with
 * the way to take it back: the wrong table or the wrong way to pay. Without
 * the permission to correct a check the button is there and off, and says why.
 */
function TakenPayments(props: {
    payments: readonly TakenPayment[];
    money: (c: number) => string;
    label: (method: string) => string;
    mayVoid: boolean;
    onVoid: (p: TakenPayment) => void;
}) {
    const t = useHospitalityT();
    return (
        <section
            className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-2"
            aria-label={t("correction.taken")}
        >
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t("correction.taken")}
            </h3>
            <ul className="flex min-w-0 flex-col divide-y divide-border/60">
                {props.payments.map((p) => (
                    <li key={p.id} className="flex min-w-0 flex-wrap items-center gap-2 py-1.5">
                        <span className="flex min-w-0 flex-1 basis-40 flex-col">
                            <span
                                className="truncate text-sm font-medium"
                                title={props.label(p.method)}
                            >
                                {props.label(p.method)}
                            </span>
                            {p.byName ? (
                                <span
                                    className="truncate text-xs text-muted-foreground"
                                    title={p.byName}
                                >
                                    {p.byName}
                                </span>
                            ) : null}
                        </span>
                        <span className="shrink-0 text-sm tabular-nums">
                            {props.money(p.amount + p.tip)}
                        </span>
                        <Button
                            className={TOUCH}
                            size="sm"
                            variant="outline"
                            disabled={!props.mayVoid}
                            aria-disabled={!props.mayVoid}
                            title={props.mayVoid ? undefined : t("correction.notAllowed")}
                            onClick={() => props.mayVoid && props.onVoid(p)}
                        >
                            <Undo2 aria-hidden /> {t("correction.void")}
                        </Button>
                    </li>
                ))}
            </ul>
            {props.mayVoid ? null : (
                <p className="text-xs text-muted-foreground">{t("correction.notAllowed")}</p>
            )}
        </section>
    );
}

/**
 * A discount on the whole order or on one line, with a reason; Remove takes it
 * off. Anyone on the floor asks; above what the waiters may give alone (the
 * venue's caps), someone whose role covers it types their PIN here.
 */
export function DiscountDialog(props: {
    orderId: string;
    version?: number;
    lineId?: string;
    lineName?: string;
    /** What the discount comes off, in cents: an amount is measured against it. */
    base: number;
    limits: DiscountLimits;
    /** Signed in as a manager: never a PIN to type. */
    manager: boolean;
    reasons: readonly string[];
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [kind, setKind] = useState<"percent" | "amount">("percent");
    const [value, setValue] = useState("");
    const [reason, setReason] = useState("");
    const [pin, setPin] = useState("");
    const [pending, setPending] = useState(false);
    const n =
        kind === "percent" ? Math.round(Number(value.replace(",", ".")) * 100) : parsePrice(value);
    const why = reason.trim();
    const typed = n !== null && Number.isFinite(n) && n > 0 && (kind === "amount" || n <= 10_000);
    const askPin = (share: number) => !props.manager && !mayGive("waiter", share, props.limits);
    const typedPin = typed && askPin(discountShare({ kind, value: n ?? 0 }, props.base));
    const compPin = askPin(10_000);
    const pinOk = /^\d{4,8}$/.test(pin);
    const ok = typed && why !== "" && (!typedPin || pinOk) && !pending;
    const compOk = why !== "" && (!compPin || pinOk) && !pending;
    const save = (
        discount: { kind: "percent" | "amount"; value: number; reason: string } | null,
        withPin: boolean
    ) => {
        setPending(true);
        unwrap(
            () =>
                setDiscountAction({
                    orderId: props.orderId,
                    version: props.version,
                    lineId: props.lineId ?? null,
                    discount,
                    pin: withPin ? pin : undefined
                }),
            t("errors.saveFailed")
        )
            .then(() => {
                props.onSaved();
                props.onClose();
            })
            .catch((caught: Error) => {
                setPin("");
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            })
            .finally(() => setPending(false));
    };
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="truncate">
                        {props.lineName
                            ? t("discount.line", { name: props.lineName })
                            : t("discount.title")}
                    </DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <div className="flex gap-2">
                        <Select
                            value={kind}
                            onValueChange={(k) => setKind(k as "percent" | "amount")}
                            options={[
                                { value: "percent", label: "%" },
                                { value: "amount", label: t("prices.amount") }
                            ]}
                        />
                        <Input
                            inputMode="decimal"
                            value={value}
                            onChange={(e) => setValue(e.target.value)}
                            placeholder={kind === "percent" ? "10" : "0,00"}
                            aria-label={t("prices.value")}
                        />
                    </div>
                    <ReasonPicker
                        reasons={props.reasons}
                        value={reason}
                        onChange={setReason}
                        label={t("discount.reason")}
                        max={80}
                    />
                    {why === "" ? (
                        <p className="text-xs text-muted-foreground">{t("discount.reasonHint")}</p>
                    ) : null}
                    {typedPin || compPin ? (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">
                                {t("discount.pin")}
                                {typedPin ? " *" : ""}
                            </span>
                            <Input
                                type="password"
                                inputMode="numeric"
                                autoComplete="off"
                                maxLength={8}
                                value={pin}
                                onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
                                aria-describedby="discount-pin-hint"
                            />
                            <span id="discount-pin-hint" className="text-xs text-muted-foreground">
                                {props.limits.waiter > 0
                                    ? t("discount.pinAbove", {
                                          cap: format.rate(props.limits.waiter)
                                      })
                                    : t("discount.pinAlways")}
                            </span>
                        </label>
                    ) : null}
                    <div className="flex gap-2">
                        <Button
                            className={TOUCH}
                            variant="outline"
                            disabled={pending}
                            onClick={() => save(null, false)}
                        >
                            {t("discount.remove")}
                        </Button>
                        {/* A comp: the whole line (or check) free, with its reason, audited like any discount. */}
                        <Button
                            className={TOUCH}
                            variant="outline"
                            disabled={!compOk}
                            aria-disabled={!compOk}
                            onClick={() =>
                                compOk &&
                                save({ kind: "percent", value: 10_000, reason: why }, compPin)
                            }
                        >
                            <Gift aria-hidden /> {t("discount.comp")}
                        </Button>
                        <Button
                            className={`flex-1 ${TOUCH}`}
                            disabled={!ok}
                            aria-disabled={!ok}
                            onClick={() =>
                                ok && n !== null && save({ kind, value: n, reason: why }, typedPin)
                            }
                        >
                            <Percent aria-hidden /> {t("discount.apply")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/**
 * Pay on a closed till: the server would refuse the payment, so the dialog says
 * so first. A manager opens it in place (the starting cash may stay at 0) and
 * carries on charging; anyone else is told who can.
 */
function ClosedTill(props: { venueId: string; manager: boolean; onOpened: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [float, setFloat] = useState("");
    const [opening, setOpening] = useState(false);
    const cents = float.trim() === "" ? 0 : parsePrice(float);
    const open = () => {
        if (cents === null) return;
        setOpening(true);
        unwrap(
            () => openShiftAction({ venueId: props.venueId, float: cents }),
            t("errors.saveFailed")
        )
            .then(props.onOpened)
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setOpening(false));
    };
    return (
        <div className="flex min-w-0 flex-col gap-3" role="status">
            <p className="font-medium">{t("pay.tillClosed")}</p>
            <p className={HINT}>
                {props.manager ? t("pay.tillClosedManager") : t("pay.tillClosedAsk")}
            </p>
            {props.manager ? (
                <>
                    <label className="flex min-w-0 flex-col gap-1 text-sm font-medium">
                        {t("till.float")}
                        <Input
                            inputMode="decimal"
                            value={float}
                            onChange={(e) => setFloat(e.target.value)}
                            placeholder="0,00"
                        />
                    </label>
                    <Button
                        className={TOUCH}
                        data-primary-action
                        disabled={opening || cents === null}
                        onClick={open}
                    >
                        <Banknote aria-hidden /> {t("pay.openTill")}
                    </Button>
                </>
            ) : null}
        </div>
    );
}
