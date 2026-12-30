"use client";

/**
 * Run an action that may answer "confirm it is you first", ask for the proof,
 * and run it again once the proof stands.
 *
 * The server decides (`stepUpRefusal` in `lib/step-up-gate`): an action refused
 * with `stepUp: true` is waiting for a proof, not failing. `run` hands back the
 * second attempt's answer once the proof is given, or null when the reader
 * backed out, so a screen treats null as "nothing happened".
 *
 * Two ways to ask. `dialog` is its own modal, for a screen that is not already
 * one. `panel` is the same fields to draw inside a dialog the screen already has
 * open, in place of its body while `pending` is true, so a confirmation never
 * stacks a second modal on top of the first.
 */

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { StepUpProofInput } from "@polaris/core";
import { Button, settingType } from "@polaris/ui";
import { StepUpDialog } from "@/components/step-up-dialog";
import { StepUpFields } from "@/components/step-up-fields";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { stepUpProofToSend } from "@/lib/step-up-proof-client";

/** The server action, loaded when a proof is sent: importing it here would pull
 *  the server's session module into every screen that offers a step-up. */
const proveAction = async () =>
    (await import("@/app/(app)/account/step-up-actions")).proveStepUpAction;

type GatePurpose =
    | "device-security"
    | "breach-response"
    | "ownership-transfer"
    | "lower-security"
    | "account-profile"
    | "router-wifi"
    | "remote-unattended";

const COPY_KEY: Record<
    GatePurpose,
    | "deviceSecurity"
    | "breachResponse"
    | "ownershipTransfer"
    | "lowerSecurity"
    | "accountProfile"
    | "routerWifi"
    | "remoteUnattended"
> = {
    "device-security": "deviceSecurity",
    "breach-response": "breachResponse",
    "ownership-transfer": "ownershipTransfer",
    "lower-security": "lowerSecurity",
    "account-profile": "accountProfile",
    "router-wifi": "routerWifi",
    "remote-unattended": "remoteUnattended"
};

interface Waiting {
    retry: () => Promise<void>;
    cancel: () => void;
}

export function useStepUpGate(purpose: GatePurpose) {
    const t = useTranslations("components");
    const tc = useTranslations("common");
    const [open, setOpen] = useState(false);
    const waiting = useRef<Waiting | null>(null);
    const [proof, setProof] = useState<StepUpProofInput | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const copy = COPY_KEY[purpose];

    // Any answer shape: only one that says `stepUp: true` asks for the proof (a success often has no `stepUp` at all).
    async function run<T extends object>(attempt: () => Promise<T>): Promise<T | null> {
        const first = await attempt();
        if ((first as { stepUp?: unknown }).stepUp !== true) return first;
        return new Promise<T | null>((resolve) => {
            waiting.current = {
                retry: async () => resolve(await attempt()),
                cancel: () => resolve(null)
            };
            setProof(null);
            setError("");
            setOpen(true);
        });
    }

    /** Back out of a waiting proof; the waiting `run` answers null. A no-op when
     *  nothing waits, so a host dialog can call it whenever it closes. */
    function cancel(): void {
        const pending = waiting.current;
        waiting.current = null;
        setOpen(false);
        pending?.cancel();
    }

    async function proved(): Promise<void> {
        const pending = waiting.current;
        waiting.current = null;
        setOpen(false);
        await pending?.retry();
    }

    /** The inline variant's confirm; the dialog variant has its own. */
    async function confirmInline(): Promise<void> {
        if (!proof || busy) return;
        setBusy(true);
        setError("");
        const result = await (await proveAction())(
            purpose,
            await stepUpProofToSend(proof, () => undefined)
        );
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        await proved();
    }

    // As in the dialog: a passkey or a whole code confirms on its own; only a
    // typed password waits for the button.
    const confirmNow = useRef(confirmInline);
    confirmNow.current = confirmInline;
    useEffect(() => {
        if (proof && proof.proof !== "password") void confirmNow.current();
    }, [proof]);

    const dialog = (
        <StepUpDialog
            open={open}
            purpose={purpose}
            title={t(`stepUp.gate.${copy}.title`)}
            description={t(`stepUp.gate.${copy}.description`)}
            onOpenChange={(next) => {
                if (next) return;
                // A proof closes the dialog first and calls onProved right after,
                // in the same tick; only a close nothing followed is a cancel.
                const pending = waiting.current;
                setOpen(false);
                setTimeout(() => {
                    if (waiting.current === pending) cancel();
                }, 0);
            }}
            onProved={proved}
        />
    );

    const panel = (
        <div className="flex min-w-0 flex-col gap-3">
            <div className="min-w-0">
                <p className={settingType.title}>{t(`stepUp.gate.${copy}.title`)}</p>
                <p className="text-sm text-muted-foreground">
                    {t(`stepUp.gate.${copy}.description`)}
                </p>
            </div>
            <StepUpFields open={open} purpose={purpose} onChange={setProof} askAtOnce />
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
                <Button variant="ghost" disabled={busy} onClick={cancel}>
                    {tc("actions.cancel")}
                </Button>
                <Button disabled={busy || proof === null} onClick={() => void confirmInline()}>
                    {busy && <Loader2 className="size-4 animate-spin" />}
                    {t("actions.confirm")}
                </Button>
            </div>
        </div>
    );

    return { run, cancel, dialog, panel, pending: open };
}
