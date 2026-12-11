"use client";

/**
 * A venue's delivery terms, beside its other charges: the fee on each
 * delivery, the subtotal from which it is free, and the smallest order sent
 * out. Each is off at 0, which is what a venue that never opens this has, and
 * a delivery already taken keeps the terms it was taken with.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { FieldsSkeleton } from "./skeleton-shapes";
import { Bike } from "lucide-react";
import { Button, Input, cn, useToast } from "@polaris/ui";
import { TOUCH } from "./touch";
import { Field } from "./menu-screen";
import { useHospitalityFormat } from "./format";
import { unwrap, useHospitalityT } from "./i18n";
import { readDeliveryTermsAction, saveDeliveryTermsAction } from "../actions/delivery";
import { parsePrice } from "../model/catalog-csv";
import type { DeliveryTerms } from "../model/delivery";

/** A typed amount: empty is 0 (off), anything else must read as a price. */
function amountOf(text: string): number | null {
    return text.trim() === "" ? 0 : parsePrice(text);
}

export function DeliveryTermsForm(props: { venueId: string; onFail: (caught: Error) => void }) {
    const t = useHospitalityT();
    const toast = useToast();
    const format = useHospitalityFormat();
    const [stored, setStored] = useState<DeliveryTerms | null>(null);
    const [fee, setFee] = useState("");
    const [freeOver, setFreeOver] = useState("");
    const [minimum, setMinimum] = useState("");
    const [pending, setPending] = useState(false);
    // The caller's handler changes with each of its renders: read the latest, load once per venue.
    const failRef = useRef(props.onFail);
    failRef.current = props.onFail;
    const onFail = useCallback((caught: Error) => failRef.current(caught), []);
    const shown = useCallback((cents: number) => (cents > 0 ? format.typed(cents) : ""), [format]);

    useEffect(() => {
        unwrap(() => readDeliveryTermsAction({ venueId: props.venueId }), t("errors.loadFailed"))
            .then((answer) => {
                setStored(answer.terms);
                setFee(shown(answer.terms.fee));
                setFreeOver(shown(answer.terms.freeOver));
                setMinimum(shown(answer.terms.minimum));
            })
            .catch(onFail);
    }, [props.venueId, t, onFail, shown]);

    const next = { fee: amountOf(fee), freeOver: amountOf(freeOver), minimum: amountOf(minimum) };
    const valid = next.fee !== null && next.freeOver !== null && next.minimum !== null;
    const changed = stored !== null && (next.fee !== stored.fee || next.freeOver !== stored.freeOver || next.minimum !== stored.minimum);
    const ready = valid && changed && !pending;

    const save = () => {
        if (!ready || next.fee === null || next.freeOver === null || next.minimum === null) return;
        const terms = { fee: next.fee, freeOver: next.freeOver, minimum: next.minimum };
        setPending(true);
        unwrap(() => saveDeliveryTermsAction({ venueId: props.venueId, ...terms }), t("errors.saveFailed"))
            .then(() => {
                setStored(terms);
                toast.show({ title: t("delivery.terms.saved") });
            })
            .catch(onFail)
            .finally(() => setPending(false));
    };

    if (stored === null) return <FieldsSkeleton count={4} />;
    return (
        <section className="mt-4 flex min-w-0 flex-col gap-3 border-t pt-4" aria-labelledby="delivery-terms">
            <h3 id="delivery-terms" className="flex items-center gap-2 font-semibold">
                <Bike className="size-4" aria-hidden /> {t("delivery.terms.title")}
            </h3>
            <div className="flex min-w-0 flex-wrap gap-3">
                <div className="w-32">
                    <Field label={t("delivery.terms.fee")}>
                        <Input value={fee} inputMode="decimal" maxLength={10} placeholder="0" aria-invalid={next.fee === null} onChange={(e) => setFee(e.target.value)} />
                    </Field>
                </div>
                <div className="w-32">
                    <Field label={t("delivery.terms.freeOver")}>
                        <Input value={freeOver} inputMode="decimal" maxLength={10} placeholder="0" aria-invalid={next.freeOver === null} onChange={(e) => setFreeOver(e.target.value)} />
                    </Field>
                </div>
                <div className="w-32">
                    <Field label={t("delivery.terms.minimum")}>
                        <Input value={minimum} inputMode="decimal" maxLength={10} placeholder="0" aria-invalid={next.minimum === null} onChange={(e) => setMinimum(e.target.value)} />
                    </Field>
                </div>
            </div>
            <p className="text-sm text-muted-foreground">{t("delivery.terms.hint")}</p>
            <div className="flex min-w-0 justify-end">
                <Button className={cn(TOUCH, !ready && "opacity-60")} aria-disabled={!ready} onClick={save}>{t("actions.save")}</Button>
            </div>
        </section>
    );
}
