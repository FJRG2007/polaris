"use client";

/**
 * Who a check is for: find a customer by name, phone or their card's code
 * (typed, or scanned into the search field), add a new one, and spend their
 * points or stamps on the check. The search runs on the server, a few at a
 * time; the reward goes through the check's own discounts, so the total the
 * waiter reads is the one the server charges.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { HINT, TOUCH, TOUCH_TALL } from "./touch";
import { ListSkeleton } from "./skeleton-shapes";
import { useMoney } from "./menu-screen";
import { unwrap, useHospitalityT } from "./i18n";
import type { OrderView } from "../lib/orders";
import { useEffect, useRef, useState } from "react";
import { Gift, Search, Stamp, UserPlus, UserX, X } from "lucide-react";
import type { CheckCustomer, CustomerCard } from "../lib/customers";
import { maxRedeemable, pointsValue, type LoyaltyProgram } from "../model/loyalty";
import {
    attachCustomerAction,
    cancelRewardAction,
    readCheckCustomerAction,
    redeemAction,
    saveCustomerAction,
    searchCustomersAction
} from "../actions/customers";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Switch,
    cn,
    useToast
} from "@polaris/ui";

/** A balance in the program's own words: "120 points", "4 of 9 stamps". */
export function useBalanceText() {
    const t = useHospitalityT();
    return (program: Pick<LoyaltyProgram, "kind" | "stampsForReward">, balance: number | null) =>
        balance === null || program.kind === "off"
            ? ""
            : program.kind === "points"
              ? t("loyalty.points", { count: balance })
              : t("loyalty.stamps", { count: balance, target: program.stampsForReward });
}

export function CheckCustomerDialog(props: {
    order: OrderView;
    venueId: string;
    currency: string;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [check, setCheck] = useState<CheckCustomer | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const [pending, setPending] = useState(false);
    const load = () =>
        unwrap(() => readCheckCustomerAction({ orderId: props.order.id }), t("errors.loadFailed"))
            .then((answer) => {
                setCheck(answer.check);
                setFailed(null);
            })
            .catch((caught: Error) => setFailed(caught.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => void load(), [props.order.id, props.order.version]);
    const run = (call: () => Promise<{ ok: boolean }>, done?: string) => {
        if (pending) return;
        setPending(true);
        unwrap(call, t("errors.saveFailed"))
            .then(() => {
                if (done) toast.show({ title: done });
                props.onChanged();
                return load();
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };
    const attach = (customerId: string | null) =>
        run(
            () => attachCustomerAction({ orderId: props.order.id, customerId }),
            customerId ? t("customers.added") : t("customers.removed")
        );
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("customers.checkTitle")}</DialogTitle>
                </DialogHeader>
                {failed && !check ? (
                    <div className="flex items-center gap-2 text-sm">
                        <span className="min-w-0 flex-1">{failed}</span>
                        <Button variant="outline" onClick={() => void load()}>
                            {t("actions.retry")}
                        </Button>
                    </div>
                ) : !check ? (
                    <ListSkeleton count={3} framed />
                ) : adding ? (
                    <CustomerForm
                        venueId={props.venueId}
                        customer={null}
                        onCancel={() => setAdding(false)}
                        onSaved={(saved) => {
                            setAdding(false);
                            attach(saved.id);
                        }}
                    />
                ) : check.customer ? (
                    <OnCheck
                        check={check}
                        customer={check.customer}
                        order={props.order}
                        currency={props.currency}
                        pending={pending}
                        run={run}
                        onRemove={() => attach(null)}
                    />
                ) : (
                    <CustomerSearch
                        venueId={props.venueId}
                        program={check.program}
                        pending={pending}
                        onPick={(c) => attach(c.id)}
                        onNew={() => setAdding(true)}
                    />
                )}
            </DialogContent>
        </Dialog>
    );
}

/** The search: names, phones and card codes, a few rows from the server; a scanned code and Enter adds it at once. */
function CustomerSearch(props: {
    venueId: string;
    program: LoyaltyProgram;
    pending: boolean;
    onPick: (c: CustomerCard) => void;
    onNew: () => void;
}) {
    const t = useHospitalityT();
    const balance = useBalanceText();
    const [query, setQuery] = useState("");
    const [found, setFound] = useState<CustomerCard[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const asked = useRef(0);
    useEffect(() => {
        const q = query.trim();
        if (q === "") {
            setFound(null);
            return;
        }
        const n = ++asked.current;
        const timer = window.setTimeout(() => {
            unwrap(
                () => searchCustomersAction({ venueId: props.venueId, query: q, take: 20 }),
                t("errors.loadFailed")
            )
                .then((answer) => {
                    if (n === asked.current) {
                        setFound(answer.customers);
                        setFailed(null);
                    }
                })
                .catch((caught: Error) => {
                    if (n === asked.current) setFailed(caught.message);
                });
        }, 250);
        return () => window.clearTimeout(timer);
    }, [query, props.venueId, t]);
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="relative">
                <Search
                    className="absolute start-2.5 top-1/2 size-4 shrink-0 -translate-y-1/2 text-muted-foreground"
                    aria-hidden
                />
                <Input
                    className="ps-8"
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                        // A scanner types the code and Enter: one match is the customer.
                        if (e.key === "Enter" && found?.length === 1 && found[0]) {
                            e.preventDefault();
                            props.onPick(found[0]);
                        }
                    }}
                    placeholder={t("customers.search")}
                    aria-label={t("customers.search")}
                />
            </div>
            {failed ? <p className="text-sm text-danger-ink">{failed}</p> : null}
            {found && found.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("customers.noMatch")}</p>
            ) : null}
            {found && found.length > 0 ? (
                <ul
                    className="flex max-h-72 min-w-0 flex-col gap-1 overflow-y-auto"
                    aria-label={t("customers.results")}
                >
                    {found.map((c) => (
                        <li key={c.id} className="flex min-w-0 items-center gap-2">
                            <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate font-medium" title={c.name}>
                                    {c.name}
                                </span>
                                <span className="truncate text-xs text-muted-foreground">
                                    {[c.phone, balance(props.program, c.balance)]
                                        .filter(Boolean)
                                        .join(" - ")}
                                </span>
                            </span>
                            <Button
                                className={TOUCH}
                                variant="outline"
                                disabled={props.pending}
                                onClick={() => props.onPick(c)}
                            >
                                {t("customers.add")}
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}
            <DialogFooter>
                <Button className={TOUCH} variant="outline" onClick={props.onNew}>
                    <UserPlus aria-hidden /> {t("customers.new")}
                </Button>
            </DialogFooter>
        </div>
    );
}

/** The customer on the check: their note and allergies, their balance, and the reward. */
function OnCheck(props: {
    check: CheckCustomer;
    customer: CustomerCard;
    order: OrderView;
    currency: string;
    pending: boolean;
    run: (call: () => Promise<{ ok: boolean }>, done?: string) => void;
    onRemove: () => void;
}) {
    const t = useHospitalityT();
    const money = useMoney(props.currency);
    const balance = useBalanceText();
    const { program, available, reward } = props.check;
    const c = props.customer;
    // What a reward may come off: the check before its own discount, as the server works it out.
    const due = props.order.totals.subtotal;
    const most = maxRedeemable(available, due, program);
    const [points, setPoints] = useState(() => String(most));
    const typed = Number.parseInt(points, 10);
    const pointsOk = Number.isFinite(typed) && typed >= program.minRedeem && typed <= most;
    const paidSome = props.order.paid > 0;
    const orderDiscount = props.order.discount !== null && props.order.rewardKind !== "points";
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="flex min-w-0 items-start gap-2">
                <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-base font-semibold" title={c.name}>
                        {c.name}
                    </span>
                    {c.phone || c.email ? (
                        <span className="truncate text-sm text-muted-foreground">
                            {[c.phone, c.email].filter(Boolean).join(" - ")}
                        </span>
                    ) : null}
                    {program.kind !== "off" ? (
                        <span
                            className="text-sm font-medium tabular-nums"
                            data-testid="customer-balance"
                        >
                            {balance(program, c.balance)}
                        </span>
                    ) : null}
                </div>
                <Button
                    className={TOUCH}
                    variant="ghost"
                    disabled={props.pending || reward !== null}
                    title={reward ? t("loyalty.rewardOnCheck") : undefined}
                    onClick={props.onRemove}
                >
                    <UserX aria-hidden /> {t("customers.remove")}
                </Button>
            </div>
            {c.allergies ? (
                <p
                    className="rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-sm"
                    role="note"
                >
                    {t("customers.allergiesSay", { text: c.allergies })}
                </p>
            ) : null}
            {c.note ? <p className="text-sm text-muted-foreground">{c.note}</p> : null}
            {reward ? (
                <div className="flex min-w-0 items-center gap-2 rounded-md border p-2">
                    <Gift className="size-4 shrink-0" aria-hidden />
                    <span className="min-w-0 flex-1 text-sm">
                        {reward.kind === "points"
                            ? t("loyalty.onCheckPoints", { count: reward.units })
                            : t("loyalty.onCheckStamps")}
                    </span>
                    <Button
                        className={TOUCH}
                        variant="outline"
                        disabled={props.pending || paidSome}
                        onClick={() =>
                            props.run(
                                () =>
                                    cancelRewardAction({
                                        orderId: props.order.id,
                                        version: props.order.version
                                    }),
                                t("loyalty.cancelled")
                            )
                        }
                    >
                        <X aria-hidden /> {t("loyalty.cancel")}
                    </Button>
                </div>
            ) : program.kind === "points" ? (
                <div className="flex min-w-0 flex-col gap-2">
                    <span className={HINT}>
                        {t("loyalty.redeemHint", {
                            min: program.minRedeem,
                            value: money(pointsValue(100, program))
                        })}
                    </span>
                    <div className="flex min-w-0 items-end gap-2">
                        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                            <span className="font-medium">{t("loyalty.pointsToUse")}</span>
                            <Input
                                inputMode="numeric"
                                value={points}
                                onChange={(e) => setPoints(e.target.value.replace(/\D/g, ""))}
                                disabled={most < program.minRedeem}
                                aria-invalid={points !== "" && !pointsOk}
                            />
                        </label>
                        <Button
                            className={TOUCH}
                            disabled={props.pending || !pointsOk || paidSome || orderDiscount}
                            onClick={() =>
                                props.run(
                                    () =>
                                        redeemAction({
                                            kind: "points",
                                            orderId: props.order.id,
                                            points: typed,
                                            version: props.order.version
                                        }),
                                    t("loyalty.redeemed")
                                )
                            }
                        >
                            <Gift aria-hidden />{" "}
                            {pointsOk
                                ? t("loyalty.redeemFor", {
                                      value: money(pointsValue(typed, program))
                                  })
                                : t("loyalty.redeem")}
                        </Button>
                    </div>
                    <RewardBlocked
                        paid={paidSome}
                        discount={orderDiscount}
                        short={most < program.minRedeem}
                    />
                </div>
            ) : program.kind === "stamps" ? (
                <div className="flex min-w-0 flex-col gap-2">
                    <Button
                        className={TOUCH}
                        disabled={props.pending || available < program.stampsForReward || paidSome}
                        onClick={() =>
                            props.run(
                                () =>
                                    redeemAction({
                                        kind: "stamps",
                                        orderId: props.order.id,
                                        lineId: null,
                                        version: props.order.version
                                    }),
                                t("loyalty.redeemed")
                            )
                        }
                    >
                        <Stamp aria-hidden /> {t("loyalty.freeItem")}
                    </Button>
                    <RewardBlocked
                        paid={paidSome}
                        discount={false}
                        short={available < program.stampsForReward}
                    />
                </div>
            ) : null}
        </div>
    );
}

function RewardBlocked(props: { paid: boolean; discount: boolean; short: boolean }) {
    const t = useHospitalityT();
    const why = props.paid
        ? t("loyalty.afterPayment")
        : props.discount
          ? t("loyalty.discountTaken")
          : props.short
            ? t("loyalty.notEnoughYet")
            : null;
    return why ? <p className={cn(HINT)}>{why}</p> : null;
}

/** A customer's details, with marketing consent off until they say yes. Used at the till and on the customers screen. */
export function CustomerForm(props: {
    venueId: string;
    customer: CustomerCard | null;
    onCancel: () => void;
    onSaved: (c: CustomerCard) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const c = props.customer;
    const id = useRef(c?.id ?? randomUuid());
    const [name, setName] = useState(c?.name ?? "");
    const [phone, setPhone] = useState(c?.phone ?? "");
    const [email, setEmail] = useState(c?.email ?? "");
    const [note, setNote] = useState(c?.note ?? "");
    const [allergies, setAllergies] = useState(c?.allergies ?? "");
    const [consent, setConsent] = useState(c?.marketingConsent ?? false);
    const [pending, setPending] = useState(false);
    const emailOk = email.trim() === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
    const ready = name.trim() !== "" && emailOk;
    const save = () => {
        if (!ready || pending) return;
        setPending(true);
        unwrap(
            () =>
                saveCustomerAction({
                    id: id.current,
                    venueId: props.venueId,
                    name,
                    phone,
                    email,
                    note,
                    allergies,
                    marketingConsent: consent
                }),
            t("errors.saveFailed")
        )
            .then((answer) => props.onSaved(answer.customer))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };
    return (
        <form
            className="flex min-w-0 flex-col gap-3"
            onSubmit={(e) => {
                e.preventDefault();
                save();
            }}
        >
            <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium">{`${t("customers.name")} *`}</span>
                <Input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={120}
                    autoFocus
                />
            </label>
            <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium">{t("customers.phone")}</span>
                <Input
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    maxLength={40}
                    inputMode="tel"
                />
            </label>
            <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium">{t("customers.email")}</span>
                <Input
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    maxLength={200}
                    inputMode="email"
                    aria-invalid={!emailOk}
                />
                {!emailOk ? (
                    <span className="text-xs text-danger-ink">{t("customers.badEmail")}</span>
                ) : null}
            </label>
            <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium">{t("customers.allergies")}</span>
                <Input
                    value={allergies}
                    onChange={(e) => setAllergies(e.target.value)}
                    maxLength={300}
                />
            </label>
            <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium">{t("customers.note")}</span>
                <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
            </label>
            <label
                className={`flex min-h-8 items-center justify-between gap-3 text-sm ${TOUCH_TALL}`}
            >
                <span className="min-w-0">
                    <span className="block font-medium">{t("customers.consent")}</span>
                    <span className="block text-muted-foreground">
                        {t("customers.consentHint")}
                    </span>
                </span>
                <Switch
                    checked={consent}
                    onChange={setConsent}
                    aria-label={t("customers.consent")}
                />
            </label>
            <DialogFooter>
                <Button type="button" variant="ghost" onClick={props.onCancel}>
                    {t("actions.cancel")}
                </Button>
                <Button
                    type="submit"
                    aria-disabled={!ready || pending}
                    className={ready ? undefined : "opacity-60"}
                >
                    {t("actions.save")}
                </Button>
            </DialogFooter>
        </form>
    );
}
