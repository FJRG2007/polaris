"use client";

/**
 * The voucher on a check: scan or type its code and Apply, or Remove the one
 * on it. A voucher that cannot apply says why ("already used", "below the
 * minimum spend") instead of a bare no.
 */

import { TOUCH } from "./touch";
import { useState } from "react";
import { Ticket, X } from "lucide-react";
import { unwrap, useHospitalityT } from "./i18n";
import { useHospitalityFormat } from "./format";
import { Button, Input, useToast } from "@polaris/ui";
import { setVoucherAction } from "../actions/gift-cards";

export function VoucherField(props: { orderId: string; voucherId: string | null; onSaved: () => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [code, setCode] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    const send = (typed: string) => {
        if (pending) return;
        setPending(true);
        setError(null);
        unwrap(() => setVoucherAction({ orderId: props.orderId, code: typed }), t("errors.saveFailed"))
            .then((answer) => {
                setCode("");
                toast.show({ title: typed ? t("gift.applied", { amount: format.money(answer.off, answer.currency) }) : t("gift.removed") });
                props.onSaved();
            })
            .catch((caught: Error) => setError(caught.message))
            .finally(() => setPending(false));
    };
    return (
        <div className="flex min-w-0 flex-col gap-1.5">
            <form className="flex min-w-0 gap-2" onSubmit={(e) => { e.preventDefault(); if (code.trim()) send(code.trim()); }}>
                <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                    <span className="font-medium">{t("gift.voucher")}</span>
                    <Input
                        value={code}
                        onChange={(e) => { setCode(e.target.value.toUpperCase()); setError(null); }}
                        placeholder={t("gift.codePlaceholder")}
                        autoCapitalize="characters"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={40}
                        aria-invalid={error !== null}
                        aria-describedby="voucher-state"
                    />
                </label>
                <Button type="submit" className={`${TOUCH} shrink-0 self-end`} variant="outline" disabled={pending || code.trim() === ""}>
                    <Ticket aria-hidden /> {t("gift.apply")}
                </Button>
            </form>
            <div id="voucher-state" aria-live="polite">
                {error ? <p className="text-sm text-danger">{error}</p> : null}
            </div>
            {props.voucherId ? (
                <Button type="button" className={`${TOUCH} self-start`} variant="ghost" size="sm" disabled={pending} onClick={() => send("")}>
                    <X aria-hidden /> {t("gift.remove")}
                </Button>
            ) : null}
        </div>
    );
}
