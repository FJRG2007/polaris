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
import {
    Button,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    useToast
} from "@polaris/ui";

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
    /** The step asks no reason (closing the day): only the PIN. */
    noReason?: boolean;
    /** A correction: an optional note under the reason, kept with it in the audit trail. */
    withNote?: boolean;
    /** The reason already picked when the dialog opens (the step names it), still changeable. */
    defaultReason?: string;
    onClose: () => void;
    run: (reason: string, pin: string | undefined, note: string) => Promise<unknown>;
}) {
    const t = useHospitalityT();
    const toast = useToast();
    const [reason, setReason] = useState(props.defaultReason ?? "");
    const [pin, setPin] = useState("");
    const [note, setNote] = useState("");
    const [pending, setPending] = useState(false);
    const askPin = (props.needsApproval ?? true) && !props.manager;
    const why = props.noReason ? "-" : reason.trim();
    const pinOk = !askPin || /^\d{4,8}$/.test(pin);
    const ready = why !== "" && pinOk && !pending && (props.ready ?? true);
    const submit = () => {
        if (!ready) return;
        setPending(true);
        props
            .run(why, askPin ? pin : undefined, props.withNote ? note.trim() : "")
            .then(props.onClose)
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
                    <DialogTitle className="truncate">{props.title}</DialogTitle>
                </DialogHeader>
                <form
                    className="flex flex-col gap-3"
                    onSubmit={(e) => {
                        e.preventDefault();
                        submit();
                    }}
                >
                    {props.body}
                    {props.noReason ? null : props.reasons ? (
                        <ReasonPicker
                            reasons={props.reasons}
                            value={reason}
                            onChange={setReason}
                            label={t("approval.reason")}
                            autoFocus
                        />
                    ) : (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("approval.reason")} *</span>
                            <Input
                                value={reason}
                                maxLength={120}
                                onChange={(e) => setReason(e.target.value)}
                                aria-required
                                autoFocus
                            />
                        </label>
                    )}
                    {props.withNote ? (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("approval.note")}</span>
                            <Input
                                value={note}
                                maxLength={200}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder={t("approval.notePlaceholder")}
                            />
                        </label>
                    ) : null}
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
                                autoFocus={props.noReason}
                                aria-describedby="approval-pin-hint"
                            />
                            <span id="approval-pin-hint" className="text-xs text-muted-foreground">
                                {t("approval.pinHint")}
                            </span>
                        </label>
                    ) : null}
                    <Button
                        type="submit"
                        className={TOUCH}
                        disabled={!ready}
                        aria-disabled={!ready}
                    >
                        <ShieldCheck aria-hidden /> {props.confirmLabel}
                    </Button>
                </form>
            </DialogContent>
        </Dialog>
    );
}
