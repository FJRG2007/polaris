"use client";

/**
 * Paying with a gift card at the till: scan it (a scanner types the code and
 * Enter) or type it, see what it holds, and pay what it covers of the bill.
 * Reading it for this check holds that money for it, so another till cannot
 * spend it meanwhile; a card that cannot pay says why.
 */

import { TOUCH } from "./touch";
import { useState } from "react";
import { Button, Input } from "@polaris/ui";
import { ArrowLeft, Gift } from "lucide-react";
import { unwrap, useHospitalityT } from "./i18n";
import type { CardView } from "../lib/gift-cards";
import type { Refusal } from "../model/gift-cards";
import { lookUpCardAction } from "../actions/gift-cards";

export function GiftCardPay(props: {
    venueId: string;
    orderId: string;
    due: number;
    money: (cents: number) => string;
    disabled: boolean;
    onPay: (code: string, amount: number) => void;
    onBack: () => void;
}) {
    const t = useHospitalityT();
    const [code, setCode] = useState("");
    const [card, setCard] = useState<CardView | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    const check = () => {
        if (pending || code.trim() === "") return;
        setPending(true);
        setCard(null);
        setRefusal(null);
        unwrap(() => lookUpCardAction({ venueId: props.venueId, code, orderId: props.orderId, amount: props.due }), t("errors.loadFailed"))
            .then((answer) => {
                setCard(answer.card);
                setRefusal(answer.refusal ? t(`gift.refusals.${answer.refusal as Refusal}`) : null);
            })
            .catch((caught: Error) => setRefusal(caught.message))
            .finally(() => setPending(false));
    };
    const amount = card && !refusal ? Math.min(card.available, props.due) : 0;
    return (
        <div className="flex min-w-0 flex-col gap-3">
            <form className="flex min-w-0 gap-2" onSubmit={(e) => { e.preventDefault(); check(); }}>
                <Input
                    autoFocus
                    value={code}
                    onChange={(e) => { setCode(e.target.value.toUpperCase()); setCard(null); setRefusal(null); }}
                    placeholder={t("gift.codePlaceholder")}
                    aria-label={t("gift.code")}
                    autoCapitalize="characters"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={40}
                    aria-invalid={refusal !== null}
                    aria-describedby="gift-pay-state"
                />
                <Button type="submit" className={`${TOUCH} shrink-0`} variant="outline" disabled={pending || code.trim() === ""}>
                    {t("gift.lookUp")}
                </Button>
            </form>
            <div id="gift-pay-state" aria-live="polite" className="flex min-w-0 flex-col gap-2">
                {refusal ? <p className="text-sm text-danger">{refusal}</p> : null}
                {card && card.kind === "giftCard" ? (
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                        <dt className="text-muted-foreground">{t("gift.giftCard")}</dt>
                        <dd className="truncate text-end tabular-nums">····{card.last4}</dd>
                        <dt className="text-muted-foreground">{t("gift.balance")}</dt>
                        <dd className="text-end tabular-nums">{props.money(card.balance)}</dd>
                        {card.available !== card.balance ? (
                            <>
                                <dt className="text-muted-foreground">{t("gift.available")}</dt>
                                <dd className="text-end tabular-nums">{props.money(card.available)}</dd>
                            </>
                        ) : null}
                        <dt className="text-muted-foreground">{t("gift.until")}</dt>
                        <dd className="truncate text-end">{card.expiresOn ?? t("gift.noExpiry")}</dd>
                    </dl>
                ) : null}
            </div>
            {amount > 0 ? (
                <>
                    <Button className={TOUCH} data-primary-action disabled={props.disabled} onClick={() => props.onPay(code, amount)}>
                        <Gift aria-hidden /> {t("gift.payWith", { amount: props.money(amount) })}
                    </Button>
                    {amount < props.due ? <p className="text-sm text-muted-foreground">{t("gift.restOther", { amount: props.money(props.due - amount) })}</p> : null}
                </>
            ) : null}
            <Button className={TOUCH} variant="ghost" onClick={props.onBack}>
                <ArrowLeft aria-hidden /> {t("pay.otherWays")}
            </Button>
        </div>
    );
}
