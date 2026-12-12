"use client";

/**
 * Ordering for oneself: the guest menu (`public-menu`) with an Add button on
 * each dish, a picker for its choices, a basket with a note per line, and
 * Send. Used by a table's QR page on the guest's phone and by the counter's
 * kiosk; each brings how it sends a round (`send`) and what it shows on top.
 *
 * Nothing is priced here for good: the server checks and prices every round
 * and names what it could not take, which comes off the basket while the rest
 * stays. The round's id is made here, once per basket sent, so pressing Send
 * again after a lost answer stores it once.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BellRing, Minus, Plus, Receipt, ShoppingBasket, Trash2, X } from "lucide-react";
import { Button, clearWindowControls, cn } from "@polaris/ui";
import { chooseModifiers, openGroups, toggleModifier } from "../model/modifiers";
import { localized, type MenuLanguage } from "../model/menu-translations";
import type { PublicMenu as Menu, PublicMenuProduct } from "../model/public-menu";
import {
    addToBasket,
    basketTotal,
    basketUnit,
    MAX_ROUND_UNITS,
    NAME_MAX,
    NOTE_MAX,
    roundFromBasket,
    roundUnits,
    setBasketNote,
    setBasketQuantity,
    unavailableLines,
    withoutProducts,
    type BasketLine,
    type GuestRoundInput
} from "../model/self-order";
import type { GuestRoundView } from "../lib/self-order";
import { PublicMenu, type PublicMenuWords } from "./public-menu";
import { fill, type GuestWords } from "./self-order-words";

export type SendAnswer =
    | { readonly kind: "ok"; readonly round: GuestRoundView }
    | {
          readonly kind: "soldOut";
          readonly soldOut: string[];
          readonly unavailable: string[];
          readonly invalid: string[];
      }
    | { readonly kind: "busy" | "gone" | "slow" | "failed" };

function readStored<T>(key: string, fallback: T): T {
    try {
        const raw = sessionStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
        return fallback;
    }
}

function store(key: string, value: unknown): void {
    try {
        sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Storage blocked: the basket holds while the page is open.
    }
}

function newId(): string {
    return typeof crypto !== "undefined" && "randomUUID" in crypto
        ? randomUuid()
        : `${Date.now()}-${Math.random()}`;
}

/** The choices sheet for one dish: each group's options, required ones marked, a note, and Add. */
function OptionsSheet(props: {
    product: PublicMenuProduct;
    language: MenuLanguage | null;
    money: (cents: number) => string;
    words: GuestWords;
    onAdd: (modifierIds: string[], note: string) => void;
    onClose: () => void;
}) {
    const { product, words } = props;
    const groups = useMemo(() => product.groups ?? [], [product.groups]);
    const [ids, setIds] = useState<string[]>([]);
    const [note, setNote] = useState("");
    const choice = chooseModifiers(groups, ids);
    const fits = choice.ok;
    const name = localized(product, product.translations, props.language).name;
    const unit = choice.ok
        ? product.price + choice.modifiers.reduce((sum, m) => sum + m.price, 0)
        : product.price +
          groups
              .flatMap((g) => g.options)
              .filter((o) => ids.includes(o.id))
              .reduce((sum, o) => sum + o.price, 0);
    return (
        <div
            className={clearWindowControls(
                "fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center"
            )}
            role="dialog"
            aria-modal
            aria-label={name}
            data-options-sheet
        >
            <div className="flex max-h-[90dvh] w-full max-w-xl min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain rounded-t-xl bg-background p-4 sm:rounded-xl">
                <div className="flex min-w-0 items-start gap-2">
                    <h2 className="min-w-0 flex-1 text-lg font-semibold break-words">{name}</h2>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="min-h-11 min-w-11"
                        aria-label={words.cancel}
                        onClick={props.onClose}
                    >
                        <X aria-hidden />
                    </Button>
                </div>
                {openGroups(groups, ids).map((group) => (
                    <fieldset key={group.id} className="flex min-w-0 flex-col gap-1.5">
                        <legend className="flex min-w-0 flex-wrap items-baseline gap-2 pb-1 text-sm font-medium">
                            <span className="min-w-0 break-words">{group.name}</span>
                            <span className="text-xs text-muted-foreground">
                                {group.min > 0
                                    ? words.required
                                    : fill(words.upTo, { max: group.max })}
                            </span>
                        </legend>
                        {group.options.map((option) => {
                            const on = ids.includes(option.id);
                            return (
                                <button
                                    key={option.id}
                                    type="button"
                                    aria-pressed={on}
                                    onClick={() => setIds(toggleModifier(groups, ids, option.id))}
                                    className={cn(
                                        "flex min-h-11 min-w-0 items-center gap-2 rounded-md border px-3 text-start text-sm",
                                        on ? "border-primary bg-primary/10" : "bg-background"
                                    )}
                                >
                                    <span className="min-w-0 flex-1 break-words">
                                        {option.name}
                                    </span>
                                    {option.price !== 0 ? (
                                        <span className="shrink-0 tabular-nums text-muted-foreground">
                                            {props.money(option.price)}
                                        </span>
                                    ) : null}
                                </button>
                            );
                        })}
                    </fieldset>
                ))}
                <label className="flex min-w-0 flex-col gap-1 text-sm">
                    <span className="font-medium">{words.note}</span>
                    <input
                        className="min-h-11 rounded-md border bg-background px-3"
                        value={note}
                        maxLength={NOTE_MAX}
                        placeholder={words.notePlaceholder}
                        onChange={(e) => setNote(e.target.value)}
                    />
                </label>
                <Button
                    className="min-h-12"
                    disabled={!fits}
                    onClick={() => props.onAdd(ids, note)}
                >
                    <Plus aria-hidden /> {words.addToOrder} · {props.money(unit)}
                </Button>
            </div>
        </div>
    );
}

/**
 * The menu with Add buttons, the basket and Send. `storageKey` keeps the
 * basket across a reload of the page on this phone (a table's, or a kiosk's
 * until it is sent).
 */
export function Ordering(props: {
    slug: string;
    initial: Menu;
    language: MenuLanguage | null;
    locale: string;
    menuWords: PublicMenuWords;
    words: GuestWords;
    storageKey: string;
    poll?: () => Promise<Menu | null>;
    send: (round: GuestRoundInput) => Promise<SendAnswer>;
    onSent?: (round: GuestRoundView) => void;
    /** Ask the guest's name (a table; the kiosk calls a number instead). */
    askName: boolean;
    top?: ReactNode;
}) {
    const { words } = props;
    const [menu, setMenu] = useState<Menu>(props.initial);
    const [language, setLanguage] = useState<MenuLanguage | null>(props.language);
    const [basket, setBasket] = useState<BasketLine[]>([]);
    const [name, setName] = useState("");
    const [open, setOpen] = useState(false);
    const [picking, setPicking] = useState<PublicMenuProduct | null>(null);
    const [sending, setSending] = useState(false);
    const [notice, setNotice] = useState<{ text: string; tone: "info" | "error" } | null>(null);
    /** The id of the round this basket goes out as; a new one once it is stored. */
    const roundId = useRef<string>("");

    useEffect(() => {
        setBasket(readStored<BasketLine[]>(`${props.storageKey}:basket`, []));
        setName(readStored<string>(`${props.storageKey}:name`, ""));
        roundId.current = readStored<string>(`${props.storageKey}:round`, "") || newId();
    }, [props.storageKey]);

    const change = (next: BasketLine[]) => {
        setBasket(next);
        store(`${props.storageKey}:basket`, next);
    };

    const products = useMemo(() => new Map(menu.products.map((p) => [p.id, p])), [menu]);
    const money = useMemo(() => {
        const format = new Intl.NumberFormat(language ?? props.locale, {
            style: "currency",
            currency: menu.venue.currency
        });
        return (cents: number) => format.format(cents / 100);
    }, [language, props.locale, menu.venue.currency]);
    const units = roundUnits(basket);
    const total = basketTotal(basket, products);
    const stale = unavailableLines(basket, products);
    const nameOf = (productId: string) => {
        const p = products.get(productId);
        return p ? localized(p, p.translations, language).name : "";
    };

    const add = (product: PublicMenuProduct, modifierIds: string[], note: string) => {
        const next = addToBasket(
            basket,
            { productId: product.id, quantity: 1, modifierIds, note },
            newId()
        );
        if (roundUnits(next) === units) setNotice({ text: words.full, tone: "error" });
        else setNotice(null);
        change(next);
        setPicking(null);
    };

    const action = (product: PublicMenuProduct) => {
        if (product.orderable === false)
            return <span className="text-xs text-muted-foreground">{words.askWaiter}</span>;
        const label = fill(words.addNamed, {
            name: localized(product, product.translations, language).name
        });
        return (
            <Button
                variant="outline"
                className="min-h-11"
                disabled={product.soldOut || units >= MAX_ROUND_UNITS}
                aria-label={label}
                title={label}
                onClick={() =>
                    (product.groups ?? []).length > 0 ? setPicking(product) : add(product, [], "")
                }
            >
                <Plus aria-hidden /> {words.add}
            </Button>
        );
    };

    const submit = () => {
        if (basket.length === 0 || sending) return;
        const id = roundId.current || newId();
        roundId.current = id;
        store(`${props.storageKey}:round`, id);
        setSending(true);
        setNotice(null);
        props
            .send(roundFromBasket(id, name, basket))
            .then((answer) => {
                if (answer.kind === "ok") {
                    change([]);
                    roundId.current = newId();
                    store(`${props.storageKey}:round`, roundId.current);
                    setOpen(false);
                    setNotice({
                        text: `${words.sent}. ${answer.round.state === "received" ? words.sentApproval : words.sentKitchen}`,
                        tone: "info"
                    });
                    props.onSent?.(answer.round);
                    return;
                }
                if (answer.kind === "soldOut") {
                    const names = (ids: string[]) => ids.map(nameOf).filter(Boolean).join(", ");
                    const parts = [
                        answer.soldOut.length
                            ? fill(words.soldOut, { names: names(answer.soldOut) })
                            : "",
                        answer.unavailable.length
                            ? fill(words.unavailable, { names: names(answer.unavailable) })
                            : "",
                        answer.invalid.length
                            ? fill(words.invalid, { names: names(answer.invalid) })
                            : ""
                    ].filter(Boolean);
                    // What the server could not take comes off; the rest of the basket stays to send.
                    change(
                        withoutProducts(basket, [
                            ...answer.soldOut,
                            ...answer.unavailable,
                            ...answer.invalid
                        ])
                    );
                    setNotice({ text: parts.join(" "), tone: "error" });
                    return;
                }
                setNotice({ text: words[answer.kind], tone: "error" });
            })
            .catch(() => setNotice({ text: words.failed, tone: "error" }))
            .finally(() => setSending(false));
    };

    return (
        <div className="flex min-w-0 flex-col gap-4 pb-24">
            <PublicMenu
                slug={props.slug}
                initial={props.initial}
                language={props.language}
                locale={props.locale}
                words={props.menuWords}
                action={action}
                poll={props.poll}
                onMenu={setMenu}
                onLanguage={setLanguage}
                top={
                    <>
                        {props.top}
                        {notice && !open ? (
                            <p
                                role="status"
                                className={cn(
                                    "rounded-lg border p-3 text-sm",
                                    notice.tone === "error"
                                        ? "border-danger-edge bg-danger-soft"
                                        : "bg-background"
                                )}
                            >
                                {notice.text}
                            </p>
                        ) : null}
                    </>
                }
            />
            {picking ? (
                <OptionsSheet
                    product={picking}
                    language={language}
                    money={money}
                    words={words}
                    onAdd={(ids, note) => add(picking, ids, note)}
                    onClose={() => setPicking(null)}
                />
            ) : null}
            {basket.length > 0 && !open ? (
                <div className="fixed inset-x-0 bottom-0 z-40 flex justify-center bg-gradient-to-t from-background via-background/90 to-transparent px-4 pt-6 pb-4">
                    <Button
                        className="min-h-12 w-full max-w-xl justify-between"
                        onClick={() => setOpen(true)}
                        data-basket-bar
                    >
                        <span className="flex min-w-0 items-center gap-2">
                            <ShoppingBasket aria-hidden />
                            <span className="truncate">{words.viewBasket}</span>
                            <span className="shrink-0 text-xs opacity-80">
                                {words.items[units] ?? units}
                            </span>
                        </span>
                        <span className="shrink-0 tabular-nums">{money(total)}</span>
                    </Button>
                </div>
            ) : null}
            {open ? (
                <div
                    className={clearWindowControls(
                        "fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center"
                    )}
                    role="dialog"
                    aria-modal
                    aria-label={words.basket}
                    data-basket
                >
                    <div className="flex max-h-[92dvh] w-full max-w-xl min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain rounded-t-xl bg-background p-4 sm:rounded-xl">
                        <div className="flex min-w-0 items-center gap-2">
                            <h2 className="min-w-0 flex-1 text-lg font-semibold">{words.basket}</h2>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="min-h-11 min-w-11"
                                aria-label={words.cancel}
                                onClick={() => setOpen(false)}
                            >
                                <X aria-hidden />
                            </Button>
                        </div>
                        {basket.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{words.empty}</p>
                        ) : null}
                        <ul className="flex min-w-0 flex-col divide-y">
                            {basket.map((line) => {
                                const product = products.get(line.productId);
                                const lineName = nameOf(line.productId);
                                const unit = basketUnit(line, products);
                                const options = (product?.groups ?? [])
                                    .flatMap((g) => g.options)
                                    .filter((o) => line.modifierIds.includes(o.id));
                                return (
                                    <li
                                        key={line.key}
                                        data-line={line.productId}
                                        className={cn(
                                            "flex min-w-0 flex-col gap-2 py-3",
                                            stale.includes(line.key) && "opacity-60"
                                        )}
                                    >
                                        <div className="flex min-w-0 items-start gap-2">
                                            <div className="min-w-0 flex-1">
                                                <p className="font-medium break-words">
                                                    {lineName}
                                                </p>
                                                {options.length ? (
                                                    <p className="text-xs break-words text-muted-foreground">
                                                        {options.map((o) => o.name).join(", ")}
                                                    </p>
                                                ) : null}
                                            </div>
                                            <span className="shrink-0 tabular-nums">
                                                {unit === null ? "" : money(unit * line.quantity)}
                                            </span>
                                        </div>
                                        <div className="flex min-w-0 items-center gap-2">
                                            <Button
                                                variant="outline"
                                                size="icon"
                                                className="min-h-11 min-w-11"
                                                aria-label={fill(words.less, { name: lineName })}
                                                onClick={() =>
                                                    change(
                                                        setBasketQuantity(
                                                            basket,
                                                            line.key,
                                                            line.quantity - 1
                                                        )
                                                    )
                                                }
                                            >
                                                <Minus aria-hidden />
                                            </Button>
                                            <span className="min-w-6 text-center tabular-nums">
                                                {line.quantity}
                                            </span>
                                            <Button
                                                variant="outline"
                                                size="icon"
                                                className="min-h-11 min-w-11"
                                                aria-label={fill(words.more, { name: lineName })}
                                                onClick={() =>
                                                    change(
                                                        setBasketQuantity(
                                                            basket,
                                                            line.key,
                                                            line.quantity + 1
                                                        )
                                                    )
                                                }
                                            >
                                                <Plus aria-hidden />
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="icon"
                                                className="ms-auto min-h-11 min-w-11"
                                                aria-label={fill(words.remove, { name: lineName })}
                                                onClick={() =>
                                                    change(setBasketQuantity(basket, line.key, 0))
                                                }
                                            >
                                                <Trash2 aria-hidden />
                                            </Button>
                                        </div>
                                        <input
                                            className="min-h-11 rounded-md border bg-background px-3 text-sm"
                                            aria-label={`${words.note}: ${lineName}`}
                                            placeholder={words.note}
                                            maxLength={NOTE_MAX}
                                            value={line.note}
                                            onChange={(e) =>
                                                change(
                                                    setBasketNote(basket, line.key, e.target.value)
                                                )
                                            }
                                        />
                                    </li>
                                );
                            })}
                        </ul>
                        {props.askName ? (
                            <label className="flex min-w-0 flex-col gap-1 text-sm">
                                <span className="font-medium">{words.name}</span>
                                <input
                                    className="min-h-11 rounded-md border bg-background px-3"
                                    value={name}
                                    maxLength={NAME_MAX}
                                    autoComplete="given-name"
                                    onChange={(e) => {
                                        setName(e.target.value);
                                        store(`${props.storageKey}:name`, e.target.value);
                                    }}
                                />
                            </label>
                        ) : null}
                        {notice ? (
                            <p
                                role="alert"
                                className={cn(
                                    "text-sm",
                                    notice.tone === "error"
                                        ? "text-danger-ink"
                                        : "text-muted-foreground"
                                )}
                            >
                                {notice.text}
                            </p>
                        ) : null}
                        <div className="flex min-w-0 items-baseline justify-between gap-2 border-t pt-3">
                            <span className="font-medium">{words.total}</span>
                            <span className="text-lg font-semibold tabular-nums">
                                {money(total)}
                            </span>
                        </div>
                        <p className="text-xs text-muted-foreground">{words.payAtTill}</p>
                        <Button
                            className="min-h-12"
                            disabled={basket.length === 0 || sending || stale.length > 0}
                            onClick={submit}
                            data-send
                        >
                            {sending ? words.sending : words.send}
                        </Button>
                    </div>
                </div>
            ) : null}
        </div>
    );
}

/** This phone's rounds and where each is, newest first. */
export function GuestRounds(props: {
    rounds: readonly GuestRoundView[];
    words: GuestWords;
    money: (cents: number) => string;
}) {
    if (props.rounds.length === 0) return null;
    const { words } = props;
    return (
        <section
            className="flex min-w-0 flex-col gap-2"
            aria-label={words.yourRounds}
            data-guest-rounds
        >
            <h2 className="text-base font-semibold">{words.yourRounds}</h2>
            <ul className="flex min-w-0 flex-col gap-2">
                {props.rounds.map((round) => (
                    <li
                        key={round.id}
                        data-round-state={round.state}
                        className="flex min-w-0 flex-col gap-1 rounded-lg border bg-background p-3 text-sm"
                    >
                        <div className="flex min-w-0 items-center gap-2">
                            <span
                                className={cn(
                                    "shrink-0 rounded px-1.5 text-xs font-semibold",
                                    round.state === "rejected"
                                        ? "bg-danger-soft text-danger-ink"
                                        : round.state === "ready"
                                          ? "bg-green-100 text-green-800 dark:bg-green-500/20 dark:text-green-300"
                                          : "bg-muted"
                                )}
                            >
                                {words.state[round.state]}
                            </span>
                            {round.pickupNo !== null ? (
                                <span className="font-semibold tabular-nums">
                                    {fill(words.pickup, { no: round.pickupNo })}
                                </span>
                            ) : null}
                            <span className="ms-auto shrink-0 tabular-nums">
                                {props.money(round.total)}
                            </span>
                        </div>
                        <p className="break-words text-muted-foreground">
                            {round.lines.map((l) => `${l.quantity} × ${l.name}`).join(", ")}
                        </p>
                        {round.state === "rejected" && round.reason ? (
                            <p className="break-words">
                                {fill(words.reason, { reason: round.reason })}
                            </p>
                        ) : null}
                    </li>
                ))}
            </ul>
        </section>
    );
}

/** How often a table's page asks where its rounds are. */
export const STATUS_POLL_MS = 10_000;

interface TableStatusAnswer {
    readonly ordering: boolean;
    readonly rounds: GuestRoundView[];
    readonly calls: { readonly waiter: boolean; readonly bill: boolean };
}

const PHONE_KEY = "hospitality:selforder:phone";

/** The id this phone keeps for itself, so it reads back only what it sent. */
function phoneId(): string {
    try {
        const kept = localStorage.getItem(PHONE_KEY);
        if (kept && /^[A-Za-z0-9_-]{16,64}$/.test(kept)) return kept;
        const made = newId();
        localStorage.setItem(PHONE_KEY, made);
        return made;
    } catch {
        return newId();
    }
}

async function post(body: unknown): Promise<Response> {
    return fetch("/api/hospitality/self-order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store"
    });
}

/** A table's QR on the guest's phone: order, see this phone's rounds, call the waiter or ask for the bill. */
export function TableOrdering(props: {
    token: string;
    slug: string;
    tableName: string;
    initial: Menu;
    language: MenuLanguage | null;
    locale: string;
    menuWords: PublicMenuWords;
    words: GuestWords;
}) {
    const { words } = props;
    const phone = useRef<string>("");
    const [status, setStatus] = useState<TableStatusAnswer | null>(null);
    const [calling, setCalling] = useState<"waiter" | "bill" | null>(null);
    const money = useMemo(() => {
        const format = new Intl.NumberFormat(props.locale, {
            style: "currency",
            currency: props.initial.venue.currency
        });
        return (cents: number) => format.format(cents / 100);
    }, [props.locale, props.initial.venue.currency]);

    const readStatus = useRef<() => void>(() => undefined);
    readStatus.current = () => {
        if (!phone.current) return;
        fetch(
            `/api/hospitality/self-order?t=${encodeURIComponent(props.token)}&p=${encodeURIComponent(phone.current)}`,
            { cache: "no-store" }
        )
            .then((answer) => (answer.ok ? (answer.json() as Promise<TableStatusAnswer>) : null))
            .then((next) => next && setStatus(next))
            .catch(() => undefined);
    };

    useEffect(() => {
        phone.current = phoneId();
        readStatus.current();
        const timer = setInterval(() => {
            if (document.visibilityState === "visible") readStatus.current();
        }, STATUS_POLL_MS);
        return () => clearInterval(timer);
    }, []);

    const send = async (round: GuestRoundInput): Promise<SendAnswer> => {
        const answer = await post({
            action: "round",
            token: props.token,
            phoneId: phone.current || phoneId(),
            round
        });
        if (answer.status === 429) return { kind: "slow" };
        if (answer.status === 404) return { kind: "gone" };
        const body = (await answer.json().catch(() => null)) as {
            ok?: boolean;
            round?: GuestRoundView;
            error?: string;
            soldOut?: string[];
            unavailable?: string[];
            invalid?: string[];
        } | null;
        if (body?.ok && body.round) return { kind: "ok", round: body.round };
        if (body?.error === "soldOut")
            return {
                kind: "soldOut",
                soldOut: body.soldOut ?? [],
                unavailable: body.unavailable ?? [],
                invalid: body.invalid ?? []
            };
        if (body?.error === "busy") return { kind: "busy" };
        return { kind: "failed" };
    };

    const call = (kind: "waiter" | "bill") => {
        setCalling(kind);
        post({ action: "call", token: props.token, phoneId: phone.current || phoneId(), kind })
            .then(() => readStatus.current())
            .catch(() => undefined)
            .finally(() => setCalling(null));
    };

    const calls = status?.calls ?? { waiter: false, bill: false };
    const top = (
        <div className="flex min-w-0 flex-col gap-3">
            <p className="text-sm font-medium text-muted-foreground">
                {fill(words.table, { name: props.tableName })}
            </p>
            <div className="flex min-w-0 flex-wrap gap-2">
                <Button
                    variant={calls.waiter ? "secondary" : "outline"}
                    className="min-h-11"
                    disabled={calls.waiter || calling !== null}
                    onClick={() => call("waiter")}
                    data-call="waiter"
                >
                    <BellRing aria-hidden /> {calls.waiter ? words.called : words.callWaiter}
                </Button>
                <Button
                    variant={calls.bill ? "secondary" : "outline"}
                    className="min-h-11"
                    disabled={calls.bill || calling !== null}
                    onClick={() => call("bill")}
                    data-call="bill"
                >
                    <Receipt aria-hidden /> {calls.bill ? words.billAsked : words.askBill}
                </Button>
            </div>
            <GuestRounds rounds={status?.rounds ?? []} words={words} money={money} />
        </div>
    );

    return (
        <Ordering
            slug={props.slug}
            initial={props.initial}
            language={props.language}
            locale={props.locale}
            menuWords={props.menuWords}
            words={words}
            storageKey={`hospitality:selforder:${props.token}`}
            poll={() =>
                fetch(`/api/hospitality/self-order?t=${encodeURIComponent(props.token)}&menu=1`, {
                    cache: "no-store"
                }).then((a) => (a.ok ? (a.json() as Promise<Menu>) : null))
            }
            send={send}
            onSent={() => readStatus.current()}
            askName
            top={top}
        />
    );
}
