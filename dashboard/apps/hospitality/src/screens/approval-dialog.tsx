"use client";

/**
 * A step a manager signs off: voiding what the kitchen already has, reopening
 * a paid check, a walk-out. It asks for the reason, and - when the person on
 * this screen is not a manager - for a manager's PIN, typed on the same
 * device. The button stays off until both are there.
 */

import { TOUCH } from "./touch";
import { useState, type ReactNode } from "react";
import { useHospitalityT } from "./i18n";
import { ReasonPicker } from "./reason-picker";
import { ShieldCheck } from "lucide-react";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input, useToast } from "@polaris/ui";

export function ApprovalDialog(props: {
    title: string;
    body?: ReactNode;
    confirmLabel: string;
    /** Signed in as a manager: no PIN to type. */
    manager: boolean;
    /** Whether a manager's approval is needed at all (else only the reason, if asked). */
    needsApproval?: boolean;
    /** False while the step's own fields (an amount, the items) are not right yet. */
    ready?: boolean;
    /** The venue's reasons, one tap each; without them, a field to type one. */
    reasons?: readonly string[];
    onClose: () => void;
    run: (reason: string, pin: string | undefined) => Promise<unknown>;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [reason, setReason] = useState("");
    const [pin, setPin] = useState("");
    const [pending, setPending] = useState(false);
    // A signed-in manager refused on a check of their own types another manager's PIN on the retry.
    const [forcePin, setForcePin] = useState(false);
    const askPin = ((props.needsApproval ?? true) && !props.manager) || forcePin;
    const why = reason.trim();
    const pinOk = !askPin || /^\d{4,8}$/.test(pin);
    const ready = why !== "" && pinOk && !pending && (props.ready ?? true);
    const submit = () => {
        if (!ready) return;
        setPending(true);
        props
            .run(why, askPin ? pin : undefined)
            .then(props.onClose)
            .catch((caught: Error) => {
                setPin("");
                if (props.manager && (props.needsApproval ?? true)) setForcePin(true);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            })
            .finally(() => setPending(false));
    };
    return (
        <Dialog open onOpenChange={(open) => !open && props.onClose()}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="truncate">{props.title}</DialogTitle>
                </DialogHeader>
                <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
                    {props.body}
                    {props.reasons ? (
                        <ReasonPicker reasons={props.reasons} value={reason} onChange={setReason} label={t("approval.reason")} autoFocus />
                    ) : (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("approval.reason")} *</span>
                            <Input value={reason} maxLength={120} onChange={(e) => setReason(e.target.value)} aria-required autoFocus />
                        </label>
                    )}
                    {askPin ? (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("approval.pin")} *</span>
                            <Input
                                type="password"
                                inputMode="numeric"
                                autoComplete="off"
                                maxLength={8}
                                value={pin}
                                onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
                                aria-required
                                aria-describedby="approval-pin-hint"
                            />
                            <span id="approval-pin-hint" className="text-xs text-muted-foreground">{t("approval.pinHint")}</span>
                        </label>
                    ) : null}
                    <Button type="submit" className={TOUCH} size="lg" disabled={!ready} aria-disabled={!ready}>
                        <ShieldCheck aria-hidden /> {props.confirmLabel}
                    </Button>
                </form>
            </DialogContent>
        </Dialog>
    );
}
