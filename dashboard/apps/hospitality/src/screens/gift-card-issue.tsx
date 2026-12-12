"use client";

/**
 * Making gift cards and vouchers: selling a gift card (amount, how it was
 * paid, who it is for, when it expires), issuing vouchers with their rules,
 * and the sheet every new code lands on - printed on the till's thermal
 * printer, printed or saved as a PDF, or copied. The code is made here, on
 * the device, from a cryptographic source; the server keeps only its hash,
 * so this sheet is the one chance to print it.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { TOUCH } from "./touch";
import { CardQr } from "./card-qr";
import { Field } from "./menu-screen";
import * as gift from "../model/gift-cards";
import type { MenuView } from "../lib/catalog";
import { useMemo, useRef, useState } from "react";
import { parsePrice } from "../model/catalog-csv";
import { Chip, HoursFields } from "./pricing-panel";
import { Gift, Printer, Ticket } from "lucide-react";
import { readCache, unwrap, useHospitalityT } from "./i18n";
import { issueVouchersAction, printCardAction, sellGiftCardAction } from "../actions/gift-cards";
import {
    Button,
    CopyButton,
    DateInput,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    SegmentedControl,
    Textarea,
    useToast
} from "@polaris/ui";

/** A new code ready to hand over: its card, and what to print on the sheet. */
export interface IssuedCode {
    readonly id: string;
    readonly code: string;
    readonly kind: gift.CardKind;
    readonly title: string;
    readonly lines: readonly string[];
}

const AMOUNTS = [2000, 3000, 5000, 10_000] as const;
const EXPIRY = [0, 6, 12, 24] as const;

function today(): string {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function ExpiryChips(props: { months: number; onChange: (months: number) => void }) {
    const t = useHospitalityT();
    return (
        <fieldset className="flex min-w-0 flex-col gap-1.5">
            <legend className="text-sm font-medium">{t("gift.expiry")}</legend>
            <div className="flex flex-wrap gap-1.5">
                {EXPIRY.map((m) => (
                    <Chip key={m} on={props.months === m} onClick={() => props.onChange(m)}>
                        {m === 0 ? t("gift.expiryNone") : t("gift.expiryMonths", { count: m })}
                    </Chip>
                ))}
            </div>
        </fieldset>
    );
}

/** Selling a gift card at the till: the money goes into the shift, the card holds it. */
export function SellGiftCardDialog(props: {
    venueId: string;
    money: (cents: number) => string;
    onClose: () => void;
    onSold: (issued: IssuedCode) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    // One id, sale and code per open dialog: a retry after a lost answer sells the same card once.
    const ids = useRef({ id: randomUuid(), moveId: randomUuid(), code: gift.newCode() });
    const [preset, setPreset] = useState<number | null>(AMOUNTS[1]);
    const [typed, setTyped] = useState("");
    const [method, setMethod] = useState<gift.SaleMethod>("cash");
    const [recipient, setRecipient] = useState("");
    const [message, setMessage] = useState("");
    const [months, setMonths] = useState(12);
    const [pending, setPending] = useState(false);
    const amount = typed.trim() ? parsePrice(typed) : preset;
    const ready = amount !== null && amount >= 100 && !pending;
    const sell = () => {
        if (!ready || amount === null) return;
        setPending(true);
        const expiresOn = months ? gift.addMonths(today(), months) : null;
        const { id, moveId, code } = ids.current;
        unwrap(
            () =>
                sellGiftCardAction({
                    id,
                    moveId,
                    code,
                    venueId: props.venueId,
                    amount,
                    method,
                    recipient,
                    message,
                    expiresOn,
                    startsOn: null,
                    venueIds: []
                }),
            t("errors.saveFailed")
        )
            .then(() => {
                toast.show({ title: t("gift.sold") });
                props.onSold({
                    id,
                    code,
                    kind: "giftCard",
                    title: t("gift.giftCard"),
                    lines: [
                        props.money(amount),
                        recipient ? `${t("gift.for")}: ${recipient}` : "",
                        `${t("gift.until")}: ${expiresOn ?? t("gift.noExpiry")}`
                    ].filter(Boolean)
                });
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("gift.sell")}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(e) => {
                        e.preventDefault();
                        sell();
                    }}
                >
                    <fieldset className="flex min-w-0 flex-col gap-1.5">
                        <legend className="text-sm font-medium">{t("gift.amount")} *</legend>
                        <div className="grid grid-cols-4 gap-1.5">
                            {AMOUNTS.map((a) => (
                                <Chip
                                    key={a}
                                    on={!typed.trim() && preset === a}
                                    onClick={() => {
                                        setPreset(a);
                                        setTyped("");
                                    }}
                                >
                                    {props.money(a)}
                                </Chip>
                            ))}
                        </div>
                        <Input
                            inputMode="decimal"
                            value={typed}
                            onChange={(e) => setTyped(e.target.value)}
                            placeholder="0,00"
                            aria-label={t("gift.amount")}
                            aria-invalid={typed.trim() !== "" && (amount === null || amount < 100)}
                        />
                    </fieldset>
                    <fieldset className="flex min-w-0 flex-col gap-1.5">
                        <legend className="text-sm font-medium">{t("gift.paidWith")}</legend>
                        <SegmentedControl
                            aria-label={t("gift.paidWith")}
                            value={method}
                            onValueChange={(v) => setMethod(v as gift.SaleMethod)}
                            options={gift.SALE_METHODS.map((m) => ({
                                value: m,
                                label: t(`pay.methods.${m}`)
                            }))}
                        />
                    </fieldset>
                    <Field label={t("gift.recipient")}>
                        <Input
                            value={recipient}
                            onChange={(e) => setRecipient(e.target.value)}
                            maxLength={60}
                            placeholder={t("gift.optional")}
                        />
                    </Field>
                    <Field label={t("gift.message")}>
                        <Textarea
                            value={message}
                            onChange={(e) => setMessage(e.target.value)}
                            maxLength={140}
                            rows={2}
                            placeholder={t("gift.optional")}
                        />
                    </Field>
                    <ExpiryChips months={months} onChange={setMonths} />
                    <p className="text-xs text-muted-foreground">{t("gift.taxNote")}</p>
                    <DialogFooter>
                        <Button
                            type="button"
                            className={TOUCH}
                            variant="ghost"
                            onClick={props.onClose}
                        >
                            {t("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            className={TOUCH}
                            aria-disabled={!ready}
                            disabled={pending}
                        >
                            <Gift aria-hidden />{" "}
                            {amount && amount >= 100
                                ? `${t("gift.sell")} · ${props.money(amount)}`
                                : t("gift.sell")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

type Scope = "all" | "only" | "except";

/** Issuing vouchers with their rules: one, or a whole campaign at once. */
export function IssueVouchersDialog(props: {
    venueId: string;
    money: (cents: number) => string;
    onClose: () => void;
    onIssued: (issued: IssuedCode[]) => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const categories = useMemo(() => readCache<MenuView>("menu")?.categories ?? [], []);
    const batchId = useRef(randomUuid());
    const [label, setLabel] = useState("");
    const [discount, setDiscount] = useState<gift.VoucherDiscount>("percent");
    const [value, setValue] = useState("10");
    const [buy, setBuy] = useState(2);
    const [scope, setScope] = useState<Scope>("all");
    const [picked, setPicked] = useState<string[]>([]);
    const [minSpend, setMinSpend] = useState("");
    const [maxOff, setMaxOff] = useState("");
    const [covers, setCovers] = useState("");
    const [hours, setHours] = useState<{
        days: number[];
        from: number | null;
        to: number | null;
        channels: gift.VoucherRules["channels"];
    }>({ days: [], from: null, to: null, channels: [] });
    const [startsOn, setStartsOn] = useState("");
    const [expiresOn, setExpiresOn] = useState("");
    const [uses, setUses] = useState("1");
    const [count, setCount] = useState("1");
    const [pending, setPending] = useState(false);
    const codes = useRef<string[]>([]);

    const typedValue =
        discount === "percent"
            ? Math.round(Number(value.replace(",", ".")) * 100)
            : discount === "amount"
              ? parsePrice(value)
              : Number(value);
    const optionalCents = (text: string) => (text.trim() === "" ? null : parsePrice(text));
    const draft = {
        discount,
        value: discount === "multibuy" ? 0 : Number.isFinite(typedValue) ? (typedValue ?? 0) : 0,
        buy: discount === "multibuy" ? buy : 0,
        pay: discount === "multibuy" ? buy - 1 : 0,
        categoryIds: scope === "only" ? picked : [],
        excludeCategoryIds: scope === "except" ? picked : [],
        days: hours.days,
        fromMinute: hours.from,
        toMinute: hours.to,
        channels: hours.channels,
        minSpend: optionalCents(minSpend) ?? 0,
        maxOff: optionalCents(maxOff),
        maxCovers: covers.trim() ? Number(covers) : null
    };
    const rules = gift.voucherRules.safeParse(draft);
    const n = Number(count);
    const usesEach = uses === "0" ? 0 : Number(uses);
    const ready =
        label.trim() !== "" &&
        rules.success &&
        Number.isInteger(n) &&
        n >= 1 &&
        n <= 500 &&
        Number.isInteger(usesEach) &&
        usesEach >= 0 &&
        (scope === "all" || picked.length > 0) &&
        (!startsOn || !expiresOn || startsOn <= expiresOn) &&
        !pending;

    const issue = () => {
        if (!ready || !rules.success) return;
        setPending(true);
        // Codes are kept across retries of the same batch, so a lost answer never prints codes the server did not keep.
        if (codes.current.length !== n)
            codes.current = Array.from({ length: n }, () => gift.newCode());
        const body = {
            venueId: props.venueId,
            batchId: batchId.current,
            label: label.trim(),
            count: n,
            maxUses: usesEach,
            recipient: "",
            message: "",
            rules: rules.data,
            startsOn: startsOn || null,
            expiresOn: expiresOn || null,
            venueIds: [],
            codes: codes.current
        };
        unwrap(() => issueVouchersAction(body), t("errors.saveFailed"))
            .then((answer) => {
                toast.show({ title: t("gift.issued", { count: answer.ids.length }) });
                const lines = gift.ruleParts(rules.data).map((p) => ruleText(t, p, props.money));
                const until = `${t("gift.until")}: ${expiresOn || t("gift.noExpiry")}`;
                props.onIssued(
                    answer.ids.map((id, i) => ({
                        id,
                        code: codes.current[i] ?? "",
                        kind: "voucher",
                        title: label.trim(),
                        lines: [...lines, until]
                    }))
                );
            })
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPending(false));
    };

    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("gift.issue")}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex min-w-0 flex-col gap-4"
                    onSubmit={(e) => {
                        e.preventDefault();
                        issue();
                    }}
                >
                    <Field label={`${t("gift.label")} *`}>
                        <Input
                            value={label}
                            onChange={(e) => setLabel(e.target.value)}
                            maxLength={60}
                            placeholder={t("gift.labelPlaceholder")}
                            aria-required
                        />
                    </Field>
                    <fieldset className="flex min-w-0 flex-col gap-1.5">
                        <legend className="text-sm font-medium">{t("gift.discount")}</legend>
                        <SegmentedControl
                            aria-label={t("gift.discount")}
                            value={discount}
                            onValueChange={(v) => {
                                setDiscount(v as gift.VoucherDiscount);
                                setValue(v === "percent" ? "10" : v === "item" ? "1" : "");
                            }}
                            options={gift.VOUCHER_DISCOUNTS.map((d) => ({
                                value: d,
                                label: t(`gift.kinds.${d}`)
                            }))}
                        />
                        {discount === "multibuy" ? (
                            <div className="flex flex-wrap gap-1.5">
                                {[2, 3, 4].map((b) => (
                                    <Chip
                                        key={b}
                                        on={buy === b}
                                        onClick={() => setBuy(b)}
                                    >{`${b}x${b - 1}`}</Chip>
                                ))}
                            </div>
                        ) : (
                            <Input
                                inputMode={discount === "item" ? "numeric" : "decimal"}
                                value={value}
                                onChange={(e) => setValue(e.target.value)}
                                aria-label={t(`gift.kinds.${discount}`)}
                                aria-invalid={!rules.success && value.trim() !== ""}
                            />
                        )}
                    </fieldset>
                    <fieldset className="flex min-w-0 flex-col gap-1.5">
                        <legend className="text-sm font-medium">{t("gift.appliesTo")}</legend>
                        <SegmentedControl
                            aria-label={t("gift.appliesTo")}
                            value={scope}
                            onValueChange={(v) => setScope(v as Scope)}
                            options={[
                                { value: "all", label: t("gift.scopeAll") },
                                { value: "only", label: t("gift.scopeOnly") },
                                { value: "except", label: t("gift.scopeExcept") }
                            ]}
                        />
                        {scope === "all" ? null : (
                            <div className="flex flex-wrap gap-1.5">
                                {categories.map((c) => (
                                    <Chip
                                        key={c.id}
                                        on={picked.includes(c.id)}
                                        onClick={() =>
                                            setPicked((all) =>
                                                all.includes(c.id)
                                                    ? all.filter((x) => x !== c.id)
                                                    : [...all, c.id]
                                            )
                                        }
                                    >
                                        <span className="block max-w-48 truncate" title={c.name}>
                                            {c.name}
                                        </span>
                                    </Chip>
                                ))}
                            </div>
                        )}
                    </fieldset>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <Field label={t("gift.minSpend")}>
                            <Input
                                inputMode="decimal"
                                value={minSpend}
                                onChange={(e) => setMinSpend(e.target.value)}
                                placeholder={t("gift.optional")}
                                aria-invalid={
                                    minSpend.trim() !== "" && parsePrice(minSpend) === null
                                }
                            />
                        </Field>
                        <Field label={t("gift.maxOff")}>
                            <Input
                                inputMode="decimal"
                                value={maxOff}
                                onChange={(e) => setMaxOff(e.target.value)}
                                placeholder={t("gift.optional")}
                                aria-invalid={maxOff.trim() !== "" && !parsePrice(maxOff)}
                            />
                        </Field>
                        <Field label={t("gift.maxCovers")}>
                            <Input
                                inputMode="numeric"
                                value={covers}
                                onChange={(e) => setCovers(e.target.value.replace(/\D/g, ""))}
                                placeholder={t("gift.whole")}
                            />
                        </Field>
                    </div>
                    <HoursFields
                        days={hours.days}
                        from={hours.from}
                        to={hours.to}
                        channels={hours.channels}
                        onChange={setHours}
                    />
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field label={t("gift.from")}>
                            <DateInput value={startsOn} onValueChange={setStartsOn} clearable />
                        </Field>
                        <Field label={t("gift.until")}>
                            <DateInput
                                value={expiresOn}
                                onValueChange={setExpiresOn}
                                min={startsOn || undefined}
                                clearable
                            />
                        </Field>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <Field label={t("gift.usesEach")}>
                            <Input
                                inputMode="numeric"
                                value={uses}
                                onChange={(e) => setUses(e.target.value.replace(/\D/g, ""))}
                                placeholder="1"
                                aria-describedby="voucher-uses-hint"
                            />
                            <span id="voucher-uses-hint" className="text-xs text-muted-foreground">
                                {uses === "0" ? t("gift.unlimited") : null}
                            </span>
                        </Field>
                        <Field label={`${t("gift.count")} *`}>
                            <Input
                                inputMode="numeric"
                                value={count}
                                onChange={(e) => setCount(e.target.value.replace(/\D/g, ""))}
                                aria-invalid={!(n >= 1 && n <= 500)}
                            />
                        </Field>
                    </div>
                    <DialogFooter>
                        <Button
                            type="button"
                            className={TOUCH}
                            variant="ghost"
                            onClick={props.onClose}
                        >
                            {t("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            className={TOUCH}
                            aria-disabled={!ready}
                            disabled={pending}
                        >
                            <Ticket aria-hidden /> {t("gift.issue")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** One rule sentence, translated with its money and times. */
export function ruleText(
    t: ReturnType<typeof useHospitalityT>,
    part: gift.RulePart,
    money: (cents: number) => string
): string {
    return gift.ruleSentence(part, (key, values) => t(key as never, values), money);
}

/**
 * The new codes, shown once: each with its QR, printed on the till's printer
 * one by one, or all together as a page (print or save as PDF).
 */
export function IssuedSheet(props: {
    venueId: string;
    venueName: string;
    issued: readonly IssuedCode[];
    onClose: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [printing, setPrinting] = useState(false);
    const printAll = () => {
        setPrinting(true);
        // One at a time: the till printer takes them in order and none is lost to a busy port.
        props.issued
            .reduce<Promise<void>>(
                (chain, card) =>
                    chain.then(() =>
                        unwrap(
                            () =>
                                printCardAction({
                                    venueId: props.venueId,
                                    id: card.id,
                                    code: card.code
                                }),
                            t("errors.saveFailed")
                        ).then(() => undefined)
                    ),
                Promise.resolve()
            )
            .then(() => toast.show({ title: t("gift.printed") }))
            .catch((caught: Error) =>
                toast.show({ title: t("errors.saveFailed"), body: caught.message })
            )
            .finally(() => setPrinting(false));
    };
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>
                        {props.issued.length > 1 ? t("gift.sheet") : props.issued[0]?.title}
                    </DialogTitle>
                </DialogHeader>
                <p className="text-sm text-muted-foreground">{t("gift.keepCode")}</p>
                {/* Only the cards go on paper: everything else on the page is hidden while printing. */}
                <style>
                    {
                        "@media print { body * { visibility: hidden !important; } [data-gift-sheet], [data-gift-sheet] * { visibility: visible !important; } [data-gift-sheet] { position: absolute; inset: 0; } }"
                    }
                </style>
                <ul
                    data-gift-sheet
                    className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 print:grid-cols-2"
                >
                    {props.issued.map((card) => (
                        <li
                            key={card.id}
                            className="flex min-w-0 break-inside-avoid flex-col items-center gap-2 rounded-lg border p-4 text-center"
                        >
                            {props.venueName ? (
                                <span
                                    className="max-w-full truncate text-sm font-semibold"
                                    title={props.venueName}
                                >
                                    {props.venueName}
                                </span>
                            ) : null}
                            <span
                                className="max-w-full truncate text-base font-semibold"
                                title={card.title}
                            >
                                {card.title}
                            </span>
                            <CardQr value={card.code} />
                            <span className="font-mono text-lg font-semibold tracking-wider">
                                {gift.formatCode(card.code)}
                            </span>
                            {card.lines.map((line) => (
                                <span
                                    key={line}
                                    className="max-w-full text-xs text-muted-foreground"
                                >
                                    {line}
                                </span>
                            ))}
                            <CopyButton
                                value={gift.formatCode(card.code)}
                                label={t("gift.copyCode")}
                                className="print:hidden"
                            />
                        </li>
                    ))}
                </ul>
                <DialogFooter className="print:hidden">
                    <Button
                        type="button"
                        className={TOUCH}
                        variant="outline"
                        disabled={printing}
                        onClick={printAll}
                    >
                        <Printer aria-hidden /> {t("gift.printTicket")}
                    </Button>
                    <Button
                        type="button"
                        className={TOUCH}
                        variant="outline"
                        onClick={() => window.print()}
                    >
                        <Printer aria-hidden /> {t("gift.printPdf")}
                    </Button>
                    <Button type="button" className={TOUCH} onClick={props.onClose}>
                        {t("actions.close")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Selling a gift card from the till: the button, the sale, and the sheet with the new code. */
export function GiftSaleButton(props: {
    venueId: string;
    venueName?: string;
    money: (cents: number) => string;
    onSold: () => void;
}) {
    const t = useHospitalityT();
    const [selling, setSelling] = useState(false);
    const [issued, setIssued] = useState<IssuedCode[] | null>(null);
    return (
        <>
            <Button className={TOUCH} variant="outline" onClick={() => setSelling(true)}>
                <Gift aria-hidden /> {t("gift.sell")}
            </Button>
            {selling ? (
                <SellGiftCardDialog
                    venueId={props.venueId}
                    money={props.money}
                    onClose={() => setSelling(false)}
                    onSold={(card) => {
                        setSelling(false);
                        setIssued([card]);
                        props.onSold();
                    }}
                />
            ) : null}
            {issued ? (
                <IssuedSheet
                    venueId={props.venueId}
                    venueName={props.venueName ?? ""}
                    issued={issued}
                    onClose={() => setIssued(null)}
                />
            ) : null}
        </>
    );
}
