"use client";

/**
 * The offers on one check: a code the guest brings, and the offers staff put
 * on by hand. An offer limited to some roles asks for a PIN of someone in
 * them, unless a manager is signed in - the same rule the server applies.
 */

import { TOUCH } from "./touch";
import { useState } from "react";
import { Field } from "./menu-screen";
import { VoucherField } from "./voucher-field";
import { Chip } from "./pricing-panel";
import { BadgePercent } from "lucide-react";
import { unwrap, useHospitalityT } from "./i18n";
import { setOrderPromotionsAction } from "../actions/pricing";
import { offersNeedPin, type ManualOffer } from "../model/check-view";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, useToast } from "@polaris/ui";

export type { ManualOffer };

export function OffersDialog(props: {
    orderId: string;
    offers: readonly ManualOffer[];
    /** Whether any offer of the venue takes a code. */
    codes: boolean;
    code: string;
    promoIds: readonly string[];
    /** The voucher on the check, if any (lib/gift-cards). */
    voucherId?: string | null;
    manager: boolean;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [code, setCode] = useState(props.code);
    const [chosen, setChosen] = useState<string[]>(props.promoIds.filter((id) => props.offers.some((o) => o.id === id)));
    const [pin, setPin] = useState("");
    const [pending, setPending] = useState(false);
    const askPin = offersNeedPin(props.offers, props.promoIds, chosen, props.manager);
    const changed = code.trim().toUpperCase() !== props.code || chosen.length !== props.promoIds.length || chosen.some((id) => !props.promoIds.includes(id));
    const ready = changed && (!askPin || /^\d{4,8}$/.test(pin)) && !pending;
    const save = () => {
        if (!ready) return;
        setPending(true);
        unwrap(() => setOrderPromotionsAction({ orderId: props.orderId, code: code.trim(), promoIds: chosen, pin: askPin ? pin : undefined }), t("errors.saveFailed"))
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
    // Vouchers are always offered; "none" speaks of the venue's own offers.
    const empty = props.offers.length === 0 && !props.codes;
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("order.offers")}</DialogTitle>
                </DialogHeader>
                <VoucherField orderId={props.orderId} voucherId={props.voucherId ?? null} onSaved={props.onSaved} />
                <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
                    {empty ? <p className="text-sm text-muted-foreground">{t("order.offersNone")}</p> : null}
                    {props.codes ? (
                        <Field label={t("promotions.code")}>
                            <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={30} autoCapitalize="characters" autoComplete="off" />
                        </Field>
                    ) : null}
                    {props.offers.length ? (
                        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("order.offers")}>
                            {props.offers.map((o) => (
                                <Chip key={o.id} on={chosen.includes(o.id)} onClick={() => setChosen((all) => (all.includes(o.id) ? all.filter((x) => x !== o.id) : [...all, o.id]))}>
                                    <span className="block max-w-56 truncate" title={o.name}>{o.name}</span>
                                </Chip>
                            ))}
                        </div>
                    ) : null}
                    {askPin ? (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("approval.pin")} *</span>
                            <Input type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} aria-required />
                            <span className="text-xs text-muted-foreground">{t("promotions.needsApproval")}</span>
                        </label>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" className={TOUCH} variant="ghost" onClick={props.onClose}>{t("actions.cancel")}</Button>
                        {empty ? null : (
                            <Button type="submit" className={TOUCH} aria-disabled={!ready} disabled={pending}>
                                <BadgePercent aria-hidden /> {t("actions.save")}
                            </Button>
                        )}
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
