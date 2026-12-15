"use client";

/**
 * Turning one passkey off or back on, with a fresh second step spent on that
 * change alone.
 *
 * The passkey itself is asked first: it is the strongest answer to "is this
 * key still yours", and it works while the key is turned off, since the key
 * still exists. When it is not at hand - another device, another address -
 * the account's other ways to confirm are one click away.
 */

import { passkeyWorksOn } from "@polaris/core";
import { KeyRound, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { StepUpProofInput } from "@polaris/core";
import type { PasskeyView } from "@/lib/passkey-directory";
import { StepUpFields } from "@/components/step-up-fields";
import { stepUpProofToSend } from "@/lib/step-up-proof-client";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { assertWithPasskey, passkeysSupported } from "@/lib/passkey-step-up-client";
import { passkeyToggleChallengeAction, setPasskeyEnabledAction } from "./passkey-actions";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    settingType,
    useResetOnOpen
} from "@polaris/ui";

export function PasskeyToggleDialog({
    passkey,
    here,
    relating = false,
    onClose,
    onDone
}: {
    /** The passkey being changed; the dialog is open while this is set. */
    passkey: PasskeyView | null;
    /** The relying party this browser is on, to say when the key cannot answer here. */
    here: string | null;
    /** Whether this browser uses the main host's passkeys here. */
    relating?: boolean;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("common");
    const open = passkey !== null;
    const enabling = Boolean(passkey?.disabledAt);
    const supported = passkeysSupported();
    const worksHere = Boolean(passkey && passkeyWorksOn(passkey, here, relating));
    const selfReason = !supported
        ? t("passkeys.toggle.unsupported")
        : !worksHere && passkey
          ? t("passkeys.toggle.otherHost", { host: passkey.host })
          : null;

    const [other, setOther] = useState(false);
    const [proof, setProof] = useState<StepUpProofInput | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useResetOnOpen(open, () => {
        setOther(selfReason !== null);
        setProof(null);
        setBusy(false);
        setError("");
    });

    async function apply(sent: unknown): Promise<void> {
        if (!passkey) return;
        const result = await setPasskeyEnabledAction({
            passkeyId: passkey.id,
            enabled: enabling,
            proof: sent
        });
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        onDone();
    }

    async function confirmWithSelf(): Promise<void> {
        if (!passkey || busy) return;
        setBusy(true);
        setError("");
        const challenge = await passkeyToggleChallengeAction(passkey.id);
        if (!challenge.options) {
            setBusy(false);
            setError(challenge.error ?? t("passkeys.notCompleted"));
            return;
        }
        const response = await assertWithPasskey(challenge.options);
        if (!response) {
            setBusy(false);
            setError(t("passkeys.cancelled"));
            return;
        }
        await apply({ proof: "passkey", response });
    }

    async function confirmOther(): Promise<void> {
        if (!proof || busy) return;
        setBusy(true);
        setError("");
        await apply(await stepUpProofToSend(proof, () => undefined));
    }

    // A whole code or a passkey answer confirms on its own, as in every step-up;
    // a password waits for the button.
    const confirmNow = useRef(confirmOther);
    confirmNow.current = confirmOther;
    useEffect(() => {
        if (proof && proof.proof !== "password") void confirmNow.current();
    }, [proof]);

    const name = passkey?.name ?? "";

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (!next && !busy) onClose();
            }}
        >
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>
                        {enabling
                            ? t("passkeys.toggle.onTitle", { name })
                            : t("passkeys.toggle.offTitle", { name })}
                    </DialogTitle>
                    <DialogDescription>
                        {enabling
                            ? t("passkeys.toggle.onDescription")
                            : t("passkeys.toggle.offDescription")}
                    </DialogDescription>
                </DialogHeader>

                {other ? (
                    <div className="flex min-w-0 flex-col gap-2">
                        <StepUpFields
                            open={open && other}
                            purpose={`passkey-toggle:${passkey?.id ?? ""}`}
                            onChange={setProof}
                        />
                        {selfReason === null ? (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="self-start"
                                onClick={() => setOther(false)}
                            >
                                {t("passkeys.toggle.useThis", { name })}
                            </Button>
                        ) : null}
                    </div>
                ) : (
                    <div className="flex min-w-0 flex-col gap-2">
                        <Button
                            type="button"
                            className="w-full min-w-0"
                            disabled={busy}
                            onClick={() => void confirmWithSelf()}
                        >
                            {busy ? (
                                <Loader2 className="size-4 shrink-0 animate-spin" />
                            ) : (
                                <KeyRound className="size-4 shrink-0" />
                            )}
                            <span className="truncate">
                                {t("passkeys.toggle.confirmWith", { name })}
                            </span>
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="self-start"
                            disabled={busy}
                            onClick={() => {
                                setError("");
                                setOther(true);
                            }}
                        >
                            {t("passkeys.toggle.useOther")}
                        </Button>
                    </div>
                )}

                {selfReason && other ? <p className={settingType.hint}>{selfReason}</p> : null}
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}

                <DialogFooter>
                    <Button variant="ghost" disabled={busy} onClick={onClose}>
                        {tc("actions.cancel")}
                    </Button>
                    {other ? (
                        <Button
                            disabled={busy || proof === null}
                            onClick={() => void confirmOther()}
                        >
                            {busy && <Loader2 className="size-4 animate-spin" />}
                            {enabling ? t("passkeys.toggle.enable") : t("passkeys.toggle.disable")}
                        </Button>
                    ) : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
