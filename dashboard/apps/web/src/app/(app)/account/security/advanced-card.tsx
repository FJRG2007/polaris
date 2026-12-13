"use client";

/**
 * Polar's lockdown mode: the opt-in switch that keeps Polar and the agents
 * acting for this account off the network.
 *
 * Advanced protection used to sit beside it; it is part of the security profile
 * now (Lockdown, or a rule of Custom), on the profile card at the top.
 *
 * Proved in each direction with the account's strongest proof, as the account
 * lockdown below it is: a confirmation dialog would be answered by whoever is
 * holding the session just as easily as by its owner.
 */

import { Bot, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import type { SettingLock } from "./setting-card";
import { useEffect, useRef, useState } from "react";
import type { NamespaceKey } from "@/lib/i18n/types";
import type { StepUpProofInput } from "@polaris/core";
import { ADVANCED_PURPOSE } from "./advanced-purpose";
import { setPolarLockdownAction } from "./advanced-actions";
import { StepUpFields } from "@/components/step-up-fields";
import { stepUpProofToSend } from "@/lib/step-up-proof-client";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Card,
    CardBody,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    settingType,
    Switch,
    useResetOnOpen
} from "@polaris/ui";

type Asking = { on: boolean };

export function AdvancedCard({
    polarLockdown,
    lock
}: {
    polarLockdown: boolean;
    lock?: SettingLock;
}) {
    const router = useRouter();
    const t = useTranslations("accountSecurity");
    const [asking, setAsking] = useState<Asking | null>(null);

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div className="flex flex-wrap items-start gap-3">
                    <Bot className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                        <h2 className="text-sm font-medium">{t("polarLockdown.title")}</h2>
                        <p className={settingType.hint}>{t("polarLockdown.description")}</p>
                    </div>
                    <Switch
                        checked={polarLockdown}
                        disabled={Boolean(lock)}
                        aria-label={t("polarLockdown.title")}
                        onChange={(on) => setAsking({ on })}
                    />
                </div>

                <ProveDialog
                    asking={asking}
                    onClose={() => setAsking(null)}
                    onDone={() => {
                        setAsking(null);
                        router.refresh();
                    }}
                />
            </CardBody>
        </Card>
    );
}

function wording(asking: Asking): {
    title: NamespaceKey<"accountSecurity">;
    description: NamespaceKey<"accountSecurity">;
    confirm: NamespaceKey<"accountSecurity">;
} {
    return asking.on
        ? {
              title: "polarLockdown.confirm.onTitle",
              description: "polarLockdown.confirm.onDescription",
              confirm: "polarLockdown.confirm.on"
          }
        : {
              title: "polarLockdown.confirm.offTitle",
              description: "polarLockdown.confirm.offDescription",
              confirm: "polarLockdown.confirm.off"
          };
}

function ProveDialog({
    asking,
    onClose,
    onDone
}: {
    asking: Asking | null;
    onClose: () => void;
    onDone: () => void;
}) {
    const t = useTranslations("accountSecurity");
    const tc = useTranslations("common");
    const [proof, setProof] = useState<StepUpProofInput | null>(null);
    const [busy, setBusy] = useState(false);
    const [protecting, setProtecting] = useState(false);
    const [error, setError] = useState("");
    const open = asking !== null;
    useResetOnOpen(open, () => {
        setProof(null);
        setError("");
    });
    const words = asking ? wording(asking) : null;

    async function confirm(): Promise<void> {
        if (!asking || !proof) return;
        setBusy(true);
        setProtecting(false);
        setError("");
        const sent = await stepUpProofToSend(proof, () => setProtecting(true));
        const input = { on: asking.on, proof: sent };
        const result = await setPolarLockdownAction(input);
        setBusy(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        setProof(null);
        onDone();
    }

    // A whole code confirms on its own, as in every other confirmation that
    // asks for one; a password waits for the button. Each typed code is a new
    // proof object, so a refused one is not resent.
    const confirmNow = useRef(confirm);
    confirmNow.current = confirm;
    useEffect(() => {
        if (proof && proof.proof !== "password") void confirmNow.current();
    }, [proof]);

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (next) return;
                setProof(null);
                setError("");
                onClose();
            }}
        >
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle>{words ? t(words.title) : null}</DialogTitle>
                    <DialogDescription>{words ? t(words.description) : null}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-3">
                    <StepUpFields open={open} purpose={ADVANCED_PURPOSE} onChange={setProof} />
                    {error ? (
                        <p role="alert" className={settingType.error}>
                            {error}
                        </p>
                    ) : null}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>
                        {tc("actions.cancel")}
                    </Button>
                    <Button
                        variant="primary"
                        disabled={busy || proof === null}
                        onClick={() => void confirm()}
                    >
                        {busy && <Loader2 className="size-4 animate-spin" />}
                        {busy && words ? (
                            <SlowSubmitLabel busyLabel={t(words.confirm)} protecting={protecting} />
                        ) : words ? (
                            t(words.confirm)
                        ) : null}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
