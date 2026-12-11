"use client";

/**
 * Advanced protection and Polar's lockdown mode, the two opt-in switches for an
 * account that wants more than the defaults.
 *
 * Both are proved in each direction with the account's strongest proof, as the
 * account lockdown below them is: a confirmation dialog would be answered by
 * whoever is holding the session just as easily as by its owner.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SettingLock } from "./setting-card";
import { useEffect, useRef, useState } from "react";
import type { NamespaceKey } from "@/lib/i18n/types";
import type { StepUpProofInput } from "@polaris/core";
import { ADVANCED_PURPOSE } from "./advanced-purpose";
import { Bot, Loader2, ShieldCheck } from "lucide-react";
import { StepUpFields } from "@/components/step-up-fields";
import { stepUpProofToSend } from "@/lib/step-up-proof-client";
import { SlowSubmitLabel } from "@/components/slow-submit-label";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { setAdvancedProtectionAction, setPolarLockdownAction } from "./advanced-actions";
import {
    Button,
    Card,
    CardBody,
    cn,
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

type Asking = { kind: "advanced" | "polar"; on: boolean };

/** What enrolling changes, one line each. */
const ADVANCED_EFFECTS: readonly NamespaceKey<"accountSecurity">[] = [
    "advanced.effects.passkey",
    "advanced.effects.links",
    "advanced.effects.spare",
    "advanced.effects.open"
];

export function AdvancedCard({
    enrolled,
    passkeys,
    minPasskeys,
    polarLockdown,
    passkeySession,
    lock
}: {
    enrolled: boolean;
    /** How many passkeys the account has, so enrolling is offered only when it can work. */
    passkeys: number;
    minPasskeys: number;
    polarLockdown: boolean;
    /** Whether this session was opened with a passkey, which leaving needs. */
    passkeySession: boolean;
    lock?: SettingLock;
}) {
    const router = useRouter();
    const t = useTranslations("accountSecurity");
    const [asking, setAsking] = useState<Asking | null>(null);
    const locked = Boolean(lock);
    const short = !enrolled && passkeys < minPasskeys;
    const leaveHeld = enrolled && !passkeySession;

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div className="flex flex-wrap items-start gap-3">
                    <ShieldCheck
                        className={cn(
                            "mt-0.5 size-4 shrink-0",
                            enrolled ? "text-success" : "text-muted-foreground"
                        )}
                    />
                    <div className="min-w-0 flex-1 basis-64">
                        <h2 className="text-sm font-medium">
                            {enrolled ? t("advanced.enrolledTitle") : t("advanced.title")}
                        </h2>
                        <p className={settingType.hint}>{t("advanced.description")}</p>
                    </div>
                    <Button
                        variant={enrolled ? "secondary" : "primary"}
                        disabled={locked || short || leaveHeld}
                        title={leaveHeld ? t("advanced.leaveNeedsPasskey") : undefined}
                        onClick={() => setAsking({ kind: "advanced", on: !enrolled })}
                    >
                        {enrolled ? t("advanced.leave") : t("advanced.enroll")}
                    </Button>
                </div>
                <ul className={cn(settingType.hint, "flex flex-col gap-1")}>
                    {ADVANCED_EFFECTS.map((line) => (
                        <li key={line} className="flex gap-2">
                            <span aria-hidden>-</span>
                            <span>{t(line, { count: minPasskeys })}</span>
                        </li>
                    ))}
                </ul>
                {short ? (
                    <p
                        className={cn(
                            settingType.small,
                            "rounded-md bg-muted px-3 py-2 text-muted-foreground"
                        )}
                    >
                        {t("advanced.needsKeys", { count: minPasskeys })}{" "}
                        <Link
                            href="/account/security/passkeys"
                            className="underline underline-offset-2"
                        >
                            {t("advanced.addPasskey")}
                        </Link>
                    </p>
                ) : null}
                {leaveHeld ? (
                    <p
                        className={cn(
                            settingType.small,
                            "rounded-md bg-muted px-3 py-2 text-muted-foreground"
                        )}
                    >
                        {t("advanced.leaveNeedsPasskey")}
                    </p>
                ) : null}

                <div className="flex flex-wrap items-start gap-3 border-t border-border pt-4">
                    <Bot className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                        <h2 className="text-sm font-medium">{t("polarLockdown.title")}</h2>
                        <p className={settingType.hint}>{t("polarLockdown.description")}</p>
                    </div>
                    <Switch
                        checked={polarLockdown}
                        disabled={locked}
                        aria-label={t("polarLockdown.title")}
                        onChange={(on) => setAsking({ kind: "polar", on })}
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
    if (asking.kind === "advanced") {
        return asking.on
            ? {
                  title: "advanced.confirm.enrollTitle",
                  description: "advanced.confirm.enrollDescription",
                  confirm: "advanced.enroll"
              }
            : {
                  title: "advanced.confirm.leaveTitle",
                  description: "advanced.confirm.leaveDescription",
                  confirm: "advanced.leave"
              };
    }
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
        const result =
            asking.kind === "advanced"
                ? await setAdvancedProtectionAction(input)
                : await setPolarLockdownAction(input);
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
