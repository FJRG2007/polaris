"use client";

/**
 * "Confirm it is you", asked once and meant for a moment.
 *
 * The dialog around `StepUpFields`, for the screens whose gate is a window
 * rather than a single act: it takes the proof, opens the two minutes, and gets
 * out of the way. A screen with one irreversible button does not want this - it
 * wants the fields inside its own confirmation, which is what `StepUpFields` is
 * for on its own.
 *
 * Whatever the account armed is what it is asked for, in the order it would be
 * trusted, and never the password when it has something stronger. That decision
 * is the service's; this only draws it.
 */

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { StepUpProofInput } from "@polaris/core";
import { StepUpFields } from "@/components/step-up-fields";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import { stepUpProofToSend } from "@/lib/step-up-proof-client";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    useResetOnOpen
} from "@polaris/ui";

/** The server action, loaded when a proof is sent: importing it here would pull
 *  the server's session module into every screen that offers a step-up. */
const proveAction = async () =>
    (await import("@/app/(app)/account/step-up-actions")).proveStepUpAction;

export function StepUpDialog({
    open,
    purpose,
    title,
    description,
    onOpenChange,
    onProved
}: {
    open: boolean;
    /** One of the closed list in `step-up-grant`; the server refuses any other. */
    purpose: string;
    title: string;
    description: string;
    onOpenChange: (open: boolean) => void;
    onProved: () => void | Promise<void>;
}) {
    const t = useTranslations("components");
    const tc = useTranslations("common");
    const [proof, setProof] = useState<StepUpProofInput | null>(null);
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState("");
    useResetOnOpen(open, () => {
        setProof(null);
        setError("");
    });

    async function confirm(): Promise<void> {
        if (!proof || busy) return;
        setBusy(true);
        setProtecting(false);
        setError("");
        // A typed password is proven over OPAQUE when the account can, so it
        // never leaves this browser; loaded only when one was typed.
        const sent = await stepUpProofToSend(proof, () => setProtecting(true));
        const result = await (await proveAction())(purpose, sent);
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        onOpenChange(false);
        await onProved();
    }

    // A whole code confirms on its own, the way every code box does; a password
    // waits for the button. Each new code is its own proof object, so a refused
    // one is not sent again until it is retyped.
    const confirmNow = useRef(confirm);
    confirmNow.current = confirm;
    useEffect(() => {
        if (proof && proof.proof !== "password") void confirmNow.current();
    }, [proof]);

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                onOpenChange(next);
                if (!next) {
                    setProof(null);
                    setError("");
                }
            }}
        >
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <StepUpFields open={open} purpose={purpose} onChange={setProof} askAtOnce />
                {error ? (
                    <p role="alert" className="text-sm text-danger">
                        {error}
                    </p>
                ) : null}
                <DialogFooter>
                    <Button variant="ghost" onClick={() => onOpenChange(false)}>
                        {tc("actions.cancel")}
                    </Button>
                    <Button disabled={busy || proof === null} onClick={() => void confirm()}>
                        {busy && <Loader2 className="size-4 animate-spin" />}
                        {busy ? (
                            <SlowSubmitLabel busyLabel={t("actions.confirm")} protecting={protecting} />
                        ) : (
                            t("actions.confirm")
                        )}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
