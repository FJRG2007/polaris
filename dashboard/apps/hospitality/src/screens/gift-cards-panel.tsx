"use client";

/**
 * The venue's gift cards and vouchers: what it owes on gift cards (the
 * liability), the list of cards searchable by their last characters, a name
 * or a campaign, and each card's history with top up, a new code (reissue)
 * and void. The last page seen draws at once from this device's cache while
 * the fresh one loads; a void shows at once and is put back if refused.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { useMoney } from "./menu-screen";
import { TOUCH, TOUCH_ROW } from "./touch";
import { parsePrice } from "../model/catalog-csv";
import * as gift from "../model/gift-cards";
import { Gift, Plus, Ticket } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { readCache, unwrap, useHospitalityT, writeCache } from "./i18n";
import type { CardMove, CardView, GiftReport } from "../lib/gift-cards";
import {
    IssuedSheet,
    IssueVouchersDialog,
    SellGiftCardDialog,
    ruleText,
    type IssuedCode
} from "./gift-card-issue";
import {
    cardDetailAction,
    listCardsAction,
    reissueCardAction,
    topUpGiftCardAction,
    voidCardAction
} from "../actions/gift-cards";
import {
    Badge,
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    EmptyState,
    Input,
    SegmentedControl,
    Select,
    Skeleton,
    cn,
    useToast
} from "@polaris/ui";

type Status = "all" | "live" | "spent" | "expired" | "void";
interface Page {
    readonly cards: CardView[];
    readonly next: string | null;
    readonly report: GiftReport | null;
}

const TONE: Record<CardView["status"], "success" | "neutral" | "warning" | "danger"> = {
    live: "success",
    spent: "neutral",
    expired: "warning",
    void: "danger"
};

export function GiftCardsPanel(props: { venueId: string; venueName: string; currency: string }) {
    const t = useHospitalityT();
    const toast = useToast();
    const money = useMoney(props.currency);
    const [kind, setKind] = useState<gift.CardKind>("giftCard");
    const [status, setStatus] = useState<Status>("all");
    const [search, setSearch] = useState("");
    const [query, setQuery] = useState("");
    const cacheKey = `gifts:${props.venueId}:${kind}`;
    const plain = query === "" && status === "all";
    const [page, setPage] = useState<Page | null>(() => readCache<Page>(cacheKey));
    const [report, setReport] = useState<GiftReport | null>(
        () => readCache<Page>(cacheKey)?.report ?? null
    );
    const [failed, setFailed] = useState<string | null>(null);
    const [more, setMore] = useState(false);
    const [open, setOpen] = useState<CardView | null>(null);
    const [making, setMaking] = useState<"sell" | "vouchers" | null>(null);
    const [issued, setIssued] = useState<IssuedCode[] | null>(null);
    const asked = useRef(0);

    // Typing settles for a moment before it is searched: one request per pause, not per key.
    useEffect(() => {
        const timer = setTimeout(() => setQuery(search.trim()), 250);
        return () => clearTimeout(timer);
    }, [search]);

    const load = useCallback(() => {
        const ask = ++asked.current;
        unwrap(
            () =>
                listCardsAction({
                    venueId: props.venueId,
                    kind,
                    search: query,
                    status,
                    cursor: null
                }),
            t("errors.loadFailed")
        )
            .then((answer) => {
                if (ask !== asked.current) return;
                const next: Page = {
                    cards: answer.cards,
                    next: answer.next,
                    report: answer.report
                };
                setPage(next);
                if (answer.report) setReport(answer.report);
                setFailed(null);
                if (plain) writeCache(cacheKey, next);
            })
            .catch((caught: Error) => ask === asked.current && setFailed(caught.message));
    }, [props.venueId, kind, query, status, plain, cacheKey, t]);
    useEffect(load, [load]);

    const loadMore = () => {
        if (!page?.next || more) return;
        setMore(true);
        unwrap(
            () =>
                listCardsAction({
                    venueId: props.venueId,
                    kind,
                    search: query,
                    status,
                    cursor: page.next
                }),
            t("errors.loadFailed")
        )
            .then((answer) =>
                setPage((was) =>
                    was
                        ? { ...was, cards: [...was.cards, ...answer.cards], next: answer.next }
                        : was
                )
            )
            .catch((caught: Error) =>
                toast.show({ title: t("errors.loadFailed"), body: caught.message })
            )
            .finally(() => setMore(false));
    };

    /** A card changed in its dialog: the row shows it at once, and goes back if the server refuses. */
    const patch = (id: string, change: Partial<CardView>) => {
        const before = page?.cards.find((c) => c.id === id);
        setPage((was) =>
            was
                ? { ...was, cards: was.cards.map((c) => (c.id === id ? { ...c, ...change } : c)) }
                : was
        );
        return () =>
            before &&
            setPage((was) =>
                was ? { ...was, cards: was.cards.map((c) => (c.id === id ? before : c)) } : was
            );
    };

    const cards = page?.cards ?? null;
    return (
        <section className="flex min-w-0 flex-col gap-4" aria-labelledby="gifts-title">
            <h2 id="gifts-title" className="sr-only">
                {t("settingsPages.gifts")}
            </h2>
            <div className="grid min-w-0 grid-cols-2 gap-2 lg:grid-cols-4">
                <Tile
                    label={t("gift.report.owed")}
                    value={report ? money(report.outstanding) : null}
                    hint={report ? t("gift.report.owedCount", { count: report.live }) : undefined}
                    strong
                />
                <Tile
                    label={t("gift.report.expired")}
                    value={report ? money(report.expired) : null}
                />
                <Tile
                    label={t("gift.report.sold30")}
                    value={report ? money(report.sold30) : null}
                />
                <Tile
                    label={t("gift.report.redeemed30")}
                    value={report ? money(report.redeemed30) : null}
                />
            </div>
            <p className="text-xs text-muted-foreground">{t("gift.taxNote")}</p>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
                <SegmentedControl
                    aria-label={t("settingsPages.gifts")}
                    value={kind}
                    onValueChange={(v) => {
                        setKind(v as gift.CardKind);
                        setPage(readCache<Page>(`gifts:${props.venueId}:${v}`));
                    }}
                    options={[
                        { value: "giftCard", label: t("gift.giftCards") },
                        {
                            value: "voucher",
                            label: report
                                ? `${t("gift.vouchers")} (${report.vouchersLive})`
                                : t("gift.vouchers")
                        }
                    ]}
                />
                <div className="ms-auto flex min-w-0 max-w-full flex-wrap justify-end gap-2">
                    {kind === "giftCard" ? (
                        <Button className={TOUCH} onClick={() => setMaking("sell")}>
                            <Gift aria-hidden /> {t("gift.sell")}
                        </Button>
                    ) : (
                        <Button className={TOUCH} onClick={() => setMaking("vouchers")}>
                            <Plus aria-hidden /> {t("gift.issue")}
                        </Button>
                    )}
                </div>
            </div>
            <div className="flex min-w-0 flex-wrap gap-2">
                <Input
                    className="min-w-0 flex-1 basis-56"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("gift.search")}
                    aria-label={t("gift.search")}
                    type="search"
                />
                <div className="w-40 shrink-0">
                    <Select
                        value={status}
                        onValueChange={(v) => setStatus(v as Status)}
                        aria-label={t("gift.status.all")}
                        options={(["all", "live", "spent", "expired", "void"] as const).map(
                            (s) => ({ value: s, label: t(`gift.status.${s}`) })
                        )}
                    />
                </div>
            </div>
            {failed && !cards ? (
                <p className="text-sm text-danger" role="alert">
                    {failed}{" "}
                    <Button variant="ghost" size="sm" onClick={load}>
                        {t("actions.retry")}
                    </Button>
                </p>
            ) : cards === null ? (
                <div className="flex flex-col gap-2" aria-busy>
                    {[0, 1, 2, 3].map((i) => (
                        <Skeleton key={i} className="h-14 w-full" />
                    ))}
                </div>
            ) : cards.length === 0 ? (
                <EmptyState
                    icon={kind === "giftCard" ? <Gift aria-hidden /> : <Ticket aria-hidden />}
                    title={
                        query || status !== "all"
                            ? t("gift.noMatch")
                            : kind === "giftCard"
                              ? t("gift.empty")
                              : t("gift.emptyVouchers")
                    }
                />
            ) : (
                <ul className="flex min-w-0 flex-col divide-y rounded-lg border">
                    {cards.map((c) => (
                        <li key={c.id}>
                            <button
                                type="button"
                                onClick={() => setOpen(c)}
                                data-hosp-tap
                                className={cn(
                                    "flex w-full min-w-0 items-center gap-3 px-3 py-2 text-start hover:bg-card",
                                    TOUCH_ROW
                                )}
                            >
                                <span className="shrink-0 font-mono text-sm tabular-nums">
                                    ····{c.last4}
                                </span>
                                <span
                                    className="min-w-0 flex-1 truncate text-sm"
                                    title={c.recipient || c.label}
                                >
                                    {c.recipient || c.label || "-"}
                                </span>
                                <span className="shrink-0 text-sm tabular-nums">
                                    {c.kind === "giftCard"
                                        ? money(c.balance)
                                        : c.maxUses > 0
                                          ? t("gift.usesOf", { used: c.uses, max: c.maxUses })
                                          : t("gift.usesOpen", { used: c.uses })}
                                </span>
                                <Badge variant={TONE[c.status]} className="shrink-0">
                                    {t(`gift.status.${c.status}`)}
                                </Badge>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {page?.next ? (
                <Button
                    className={cn(TOUCH, "self-center")}
                    variant="outline"
                    disabled={more}
                    onClick={loadMore}
                >
                    {t("gift.more")}
                </Button>
            ) : null}
            {open ? (
                <CardDialog
                    venueId={props.venueId}
                    card={open}
                    money={money}
                    patch={patch}
                    onReissued={(card) => {
                        setOpen(null);
                        setIssued([card]);
                        load();
                    }}
                    onClose={() => setOpen(null)}
                    onChanged={load}
                />
            ) : null}
            {making === "sell" ? (
                <SellGiftCardDialog
                    venueId={props.venueId}
                    money={money}
                    onClose={() => setMaking(null)}
                    onSold={(card) => {
                        setMaking(null);
                        setIssued([card]);
                        load();
                    }}
                />
            ) : null}
            {making === "vouchers" ? (
                <IssueVouchersDialog
                    venueId={props.venueId}
                    money={money}
                    onClose={() => setMaking(null)}
                    onIssued={(all) => {
                        setMaking(null);
                        setIssued(all);
                        load();
                    }}
                />
            ) : null}
            {issued ? (
                <IssuedSheet
                    venueId={props.venueId}
                    venueName={props.venueName}
                    issued={issued}
                    onClose={() => setIssued(null)}
                />
            ) : null}
        </section>
    );
}

function Tile(props: { label: string; value: string | null; hint?: string; strong?: boolean }) {
    return (
        <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border bg-background p-3">
            <span className="truncate text-xs text-muted-foreground" title={props.label}>
                {props.label}
            </span>
            {props.value === null ? (
                <Skeleton className="h-6 w-20" />
            ) : (
                <span
                    className={cn(
                        "truncate tabular-nums",
                        props.strong ? "text-lg font-semibold" : "text-base"
                    )}
                >
                    {props.value}
                </span>
            )}
            {props.hint ? (
                <span className="truncate text-xs text-muted-foreground">{props.hint}</span>
            ) : null}
        </div>
    );
}

type Step = { kind: "view" } | { kind: "topUp" } | { kind: "void" } | { kind: "reissue" };

/** One card: its state, its rules, its history, and what a manager can do with it. */
function CardDialog(props: {
    venueId: string;
    card: CardView;
    money: (cents: number) => string;
    patch: (id: string, change: Partial<CardView>) => () => void;
    onReissued: (card: IssuedCode) => void;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [card, setCard] = useState(props.card);
    const [moves, setMoves] = useState<CardMove[] | null>(null);
    const [step, setStep] = useState<Step>({ kind: "view" });
    const [reason, setReason] = useState("");
    const [amount, setAmount] = useState("");
    const [code, setCode] = useState("");
    const [method, setMethod] = useState<gift.SaleMethod>("cash");
    const [pending, setPending] = useState(false);
    const moveId = useRef(randomUuid());
    const newCode = useRef(gift.newCode());

    useEffect(() => {
        unwrap(
            () => cardDetailAction({ venueId: props.venueId, id: props.card.id }),
            t("errors.loadFailed")
        )
            .then((answer) => {
                setCard(answer.card);
                setMoves(answer.moves);
            })
            .catch(() => setMoves([]));
    }, [props.venueId, props.card.id, t]);

    const live = card.status === "live" || (card.kind === "giftCard" && card.status === "spent");
    const cents = parsePrice(amount);
    const typed = cents !== null && cents > 0 ? cents : null;
    const done = (title: string) => {
        toast.show({ title });
        props.onChanged();
    };
    const fail = (caught: Error) =>
        toast.show({ title: t("errors.saveFailed"), body: caught.message });

    const voidIt = () => {
        if (!reason.trim() || pending) return;
        setPending(true);
        const undo = props.patch(card.id, { status: "void", balance: 0 });
        unwrap(
            () => voidCardAction({ venueId: props.venueId, id: card.id, reason: reason.trim() }),
            t("errors.saveFailed")
        )
            .then(() => {
                done(t("gift.voided", { reason: reason.trim() }));
                props.onClose();
            })
            .catch((caught: Error) => {
                undo();
                fail(caught);
            })
            .finally(() => setPending(false));
    };
    const reissue = () => {
        if (!reason.trim() || pending) return;
        setPending(true);
        unwrap(
            () =>
                reissueCardAction({
                    venueId: props.venueId,
                    id: card.id,
                    reason: reason.trim(),
                    code: newCode.current
                }),
            t("errors.saveFailed")
        )
            .then((answer) =>
                props.onReissued({
                    id: answer.id,
                    code: newCode.current,
                    kind: card.kind as gift.CardKind,
                    title: card.kind === "giftCard" ? t("gift.giftCard") : card.label,
                    lines: [
                        card.kind === "giftCard" ? props.money(card.balance) : "",
                        `${t("gift.until")}: ${card.expiresOn ?? t("gift.noExpiry")}`
                    ].filter(Boolean)
                })
            )
            .catch(fail)
            .finally(() => setPending(false));
    };
    const topUp = () => {
        if (!typed || !code.trim() || pending) return;
        setPending(true);
        // A top-up needs the code, which is never stored: it is read from the card in hand.
        unwrap(
            () =>
                topUpGiftCardAction({
                    moveId: moveId.current,
                    venueId: props.venueId,
                    cardId: card.id,
                    code,
                    amount: typed,
                    method
                }),
            t("errors.saveFailed")
        )
            .then((answer) => {
                moveId.current = randomUuid();
                setCard((c) => ({ ...c, balance: answer.balance }));
                props.patch(card.id, { balance: answer.balance, status: "live" });
                done(t("gift.toppedUp", { amount: props.money(answer.balance) }));
                setStep({ kind: "view" });
                setCode("");
                setAmount("");
            })
            .catch(fail)
            .finally(() => setPending(false));
    };

    const rules = card.rules
        ? gift.ruleParts(card.rules).map((p) => ruleText(t, p, props.money))
        : [];
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle className="flex min-w-0 items-center gap-2">
                        <span className="truncate">
                            {card.kind === "giftCard"
                                ? t("gift.giftCard")
                                : card.label || t("gift.voucher")}
                        </span>
                        <span className="shrink-0 font-mono text-sm text-muted-foreground">
                            ····{card.last4}
                        </span>
                        <Badge variant={TONE[card.status]} className="shrink-0">
                            {t(`gift.status.${card.status}`)}
                        </Badge>
                    </DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-4">
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                        {card.kind === "giftCard" ? (
                            <>
                                <dt className="text-muted-foreground">{t("gift.balance")}</dt>
                                <dd className="text-end text-lg font-semibold tabular-nums">
                                    {props.money(card.balance)}
                                </dd>
                            </>
                        ) : (
                            <>
                                <dt className="text-muted-foreground">{t("gift.uses")}</dt>
                                <dd className="text-end tabular-nums">
                                    {card.maxUses > 0
                                        ? t("gift.usesOf", { used: card.uses, max: card.maxUses })
                                        : t("gift.usesOpen", { used: card.uses })}
                                </dd>
                            </>
                        )}
                        {card.recipient ? (
                            <>
                                <dt className="text-muted-foreground">{t("gift.for")}</dt>
                                <dd className="truncate text-end" title={card.recipient}>
                                    {card.recipient}
                                </dd>
                            </>
                        ) : null}
                        {card.startsOn ? (
                            <>
                                <dt className="text-muted-foreground">{t("gift.from")}</dt>
                                <dd className="text-end">{card.startsOn}</dd>
                            </>
                        ) : null}
                        <dt className="text-muted-foreground">{t("gift.until")}</dt>
                        <dd className="text-end">{card.expiresOn ?? t("gift.noExpiry")}</dd>
                    </dl>
                    {rules.length ? (
                        <ul className="flex list-disc flex-col gap-0.5 ps-5 text-sm">
                            {rules.map((r) => (
                                <li key={r}>{r}</li>
                            ))}
                        </ul>
                    ) : null}
                    {card.status === "void" ? (
                        <p className="text-sm text-danger">
                            {card.replacedBy
                                ? t("gift.replaced")
                                : t("gift.voided", { reason: card.voidReason })}
                        </p>
                    ) : null}

                    {step.kind === "topUp" ? (
                        <form
                            className="flex min-w-0 flex-col gap-2 rounded-lg border p-3"
                            onSubmit={(e) => {
                                e.preventDefault();
                                topUp();
                            }}
                        >
                            <Input
                                autoFocus
                                value={code}
                                onChange={(e) => setCode(e.target.value.toUpperCase())}
                                placeholder={t("gift.codePlaceholder")}
                                aria-label={t("gift.code")}
                                autoComplete="off"
                                spellCheck={false}
                            />
                            <Input
                                inputMode="decimal"
                                value={amount}
                                onChange={(e) => setAmount(e.target.value)}
                                placeholder="0,00"
                                aria-label={t("gift.amount")}
                                aria-invalid={amount.trim() !== "" && !typed}
                            />
                            <SegmentedControl
                                aria-label={t("gift.paidWith")}
                                value={method}
                                onValueChange={(v) => setMethod(v as gift.SaleMethod)}
                                options={gift.SALE_METHODS.map((m) => ({
                                    value: m,
                                    label: t(`pay.methods.${m}`)
                                }))}
                            />
                            <Button
                                type="submit"
                                className={TOUCH}
                                aria-disabled={!typed || !code.trim()}
                                disabled={pending}
                            >
                                {t("gift.topUp")}
                            </Button>
                        </form>
                    ) : null}
                    {step.kind === "void" || step.kind === "reissue" ? (
                        <form
                            className="flex min-w-0 flex-col gap-2 rounded-lg border p-3"
                            onSubmit={(e) => {
                                e.preventDefault();
                                if (step.kind === "void") voidIt();
                                else reissue();
                            }}
                        >
                            <p className="text-sm">
                                {step.kind === "void" ? t("gift.voidBody") : t("gift.reissueBody")}
                            </p>
                            <label className="flex flex-col gap-1 text-sm">
                                <span className="font-medium">{t("gift.reason")} *</span>
                                <Input
                                    autoFocus
                                    value={reason}
                                    onChange={(e) => setReason(e.target.value)}
                                    maxLength={200}
                                    aria-required
                                />
                            </label>
                            <Button
                                type="submit"
                                className={TOUCH}
                                variant={step.kind === "void" ? "danger" : "primary"}
                                aria-disabled={!reason.trim()}
                                disabled={pending}
                            >
                                {step.kind === "void" ? t("gift.void") : t("gift.reissue")}
                            </Button>
                        </form>
                    ) : null}

                    <section
                        className="flex min-w-0 flex-col gap-1.5"
                        aria-labelledby="card-history"
                    >
                        <h3 id="card-history" className="text-sm font-semibold">
                            {t("gift.history")}
                        </h3>
                        {moves === null ? (
                            <div className="flex flex-col gap-1" aria-busy>
                                {[0, 1, 2].map((i) => (
                                    <Skeleton key={i} className="h-8 w-full" />
                                ))}
                            </div>
                        ) : moves.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("gift.noHistory")}</p>
                        ) : (
                            <ul className="flex min-w-0 flex-col divide-y text-sm">
                                {moves.map((m) => (
                                    <li
                                        key={m.id}
                                        className="flex min-w-0 items-center gap-2 py-1.5"
                                    >
                                        <span
                                            className="min-w-0 flex-1 truncate"
                                            title={m.reason || m.byName}
                                        >
                                            {t(`gift.moves.${m.kind as "issue"}`)}
                                            {m.method
                                                ? ` · ${t(`pay.methods.${m.method as gift.SaleMethod}`)}`
                                                : ""}
                                            {m.ticketNo
                                                ? ` · ${t("gift.ticket", { no: m.ticketNo })}`
                                                : ""}
                                            {m.byName ? ` · ${m.byName}` : ""}
                                        </span>
                                        <span className="shrink-0 text-xs text-muted-foreground">
                                            {new Date(m.at).toLocaleDateString()}
                                        </span>
                                        {m.amount !== 0 ? (
                                            <span
                                                className={cn(
                                                    "w-20 shrink-0 text-end tabular-nums",
                                                    m.amount < 0 && "text-muted-foreground"
                                                )}
                                            >
                                                {props.money(m.amount)}
                                            </span>
                                        ) : null}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                </div>
                <DialogFooter className="flex-wrap">
                    {card.kind === "giftCard" && live ? (
                        <Button
                            className={TOUCH}
                            variant="outline"
                            onClick={() => {
                                setCode("");
                                setStep({ kind: "topUp" });
                            }}
                        >
                            {t("gift.topUp")}
                        </Button>
                    ) : null}
                    {card.status !== "void" ? (
                        <Button
                            className={TOUCH}
                            variant="outline"
                            onClick={() => {
                                setReason("");
                                setStep({ kind: "reissue" });
                            }}
                        >
                            {t("gift.reissue")}
                        </Button>
                    ) : null}
                    {card.status !== "void" ? (
                        <Button
                            className={TOUCH}
                            variant="outline"
                            onClick={() => {
                                setReason("");
                                setStep({ kind: "void" });
                            }}
                        >
                            {t("gift.void")}
                        </Button>
                    ) : null}
                    <Button className={TOUCH} onClick={props.onClose}>
                        {t("actions.close")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
