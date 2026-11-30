"use client";

/**
 * The Security page's "Rotate my keys" (VULN-0058): replaces the account key
 * behind encrypted chats and Drive from this browser, keeping the old one
 * sealed inside the new so history stays readable. Marked as recommended
 * after a "Lost or compromised device" report. When the rotation is done the
 * old recovery kit opens only the old key, so the card hands straight over to
 * the recovery kit card to make a new one. See lib/chat/e2ee/key-rotation-client.ts.
 */

import { SettingCard, Feedback } from "./setting-card";
import * as keys from "@/lib/chat/e2ee/account-key-client";
import { useCallback, useEffect, useId, useState } from "react";
import * as rotation from "@/lib/chat/e2ee/key-rotation-client";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useStepUpGate } from "@/components/use-step-up-gate";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, settingType, useResetOnOpen } from "@polaris/ui";

/** Asks the recovery kit card to make a new kit (`chat-recovery-card.tsx`). */
export const NEW_KIT_EVENT = "polaris:recovery-kit-create";

interface Loaded {
    readonly held: boolean;
    readonly hasPasswordLock: boolean;
    readonly requested: boolean;
}

async function loadState(): Promise<Loaded | null> {
    const state = await keys.keyState();
    if (!state?.accountKey) return null;
    const [held, status] = await Promise.all([keys.publishedDeviceKey(state), rotation.rotationStatus()]);
    held?.accountKey.fill(0);
    return { held: held !== null, hasPasswordLock: state.accountKey.hasPasswordLock, requested: status?.requested === true };
}

export function KeyRotationCard() {
    const t = useTranslations("accountSecurity");
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [open, setOpen] = useState(false);
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [rotated, setRotated] = useState(false);
    const passwordId = useId();
    const gate = useStepUpGate("device-security");

    const load = useCallback(async () => setLoaded(await loadState().catch(() => null)), []);
    useEffect(() => {
        void load();
    }, [load]);

    const clear = () => {
        setPassword("");
        setError(null);
        setRotated(false);
    };
    // The dialog opens empty every time.
    useResetOnOpen(open, clear);

    const show = (next: boolean) => {
        setOpen(next);
        // A typed password never outlives the dialog.
        if (!next) clear();
    };

    const rotate = async () => {
        setBusy(true);
        setError(null);
        // The server asks this session to confirm it is its owner first; the proof is
        // asked in place of the form and the rotation runs again once it stands.
        const outcome = await gate.run(async () => {
            const answer = await rotation.rotateAccountKey({ password: password || undefined });
            return { answer, stepUp: answer === "step-up" };
        });
        setBusy(false);
        // Backed out of the proof: nothing happened, the form stays as it was.
        if (!outcome) return;
        const result = outcome.answer;
        setPassword("");
        if (result !== "rotated") return setError(t(`keyRotation.errors.${result}`));
        setRotated(true);
        await load();
    };

    const newKit = () => {
        show(false);
        document.getElementById("recovery-kit")?.scrollIntoView({ behavior: "smooth", block: "center" });
        window.dispatchEvent(new Event(NEW_KIT_EVENT));
    };

    // Nothing while sealed chat is not served here or the account has no key yet.
    if (!loaded) return null;
    const needsPassword = loaded.hasPasswordLock;
    return (
        <>
            <div id="rotate-keys">
                <SettingCard
                    title={t("keyRotation.title")}
                    description={loaded.requested ? t("keyRotation.recommended") : t("keyRotation.description")}
                    status={loaded.requested ? t("keyRotation.statusRecommended") : undefined}
                    statusTone="off"
                >
                    <div className="flex flex-col items-start gap-1 sm:items-end">
                        <Button size="sm" variant={loaded.requested ? "primary" : "outline"} disabled={!loaded.held} onClick={() => show(true)}>
                            {t("keyRotation.rotate")}
                        </Button>
                        {loaded.held ? null : <p className={`${settingType.body} text-muted-foreground`}>{t("keyRotation.errors.no-key")}</p>}
                    </div>
                </SettingCard>
            </div>

            <Dialog
                open={open}
                onOpenChange={(next) => {
                    // Busy while a proof is asked for too, and closing then is backing out of it.
                    if (busy && !gate.pending) return;
                    if (!next) gate.cancel();
                    show(next);
                }}
            >
                <DialogContent>
                    {rotated ? (
                        <div className="flex min-w-0 flex-col gap-4">
                            <DialogHeader>
                                <DialogTitle>{t("keyRotation.dialogTitle")}</DialogTitle>
                                <DialogDescription>{t("keyRotation.done")}</DialogDescription>
                            </DialogHeader>
                            <p className={settingType.body}>{t("keyRotation.newKit")}</p>
                            <DialogFooter>
                                <Button variant="outline" onClick={() => show(false)}>
                                    {t("keyRotation.close")}
                                </Button>
                                <Button onClick={newKit}>{t("keyRotation.createKit")}</Button>
                            </DialogFooter>
                        </div>
                    ) : gate.pending ? (
                        // Asked in place, so the proof never opens a second dialog over this one.
                        gate.panel
                    ) : (
                        <form
                            className="flex min-w-0 flex-col gap-4"
                            onSubmit={(event) => {
                                event.preventDefault();
                                if (!busy && (!needsPassword || password)) void rotate();
                            }}
                        >
                            <DialogHeader>
                                <DialogTitle>{t("keyRotation.dialogTitle")}</DialogTitle>
                                <DialogDescription>{t("keyRotation.dialogIntro")}</DialogDescription>
                            </DialogHeader>
                            <p className={`${settingType.body} text-muted-foreground`}>{t("keyRotation.dialogOthers")}</p>
                            {needsPassword ? (
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor={passwordId} className={`${settingType.body} font-medium`}>
                                        {t("keyRotation.password")} *
                                    </label>
                                    <Input
                                        id={passwordId}
                                        type="password"
                                        required
                                        autoComplete="current-password"
                                        value={password}
                                        onChange={(event) => setPassword(event.target.value)}
                                    />
                                    <p className={`${settingType.body} text-muted-foreground`}>{t("keyRotation.passwordHint")}</p>
                                </div>
                            ) : null}
                            {error ? <Feedback error={error} /> : null}
                            <DialogFooter>
                                <Button type="button" variant="outline" disabled={busy} onClick={() => show(false)}>
                                    {t("keyRotation.cancel")}
                                </Button>
                                <Button type="submit" aria-disabled={busy || (needsPassword && !password)} disabled={busy}>
                                    {busy ? t("keyRotation.working") : t("keyRotation.confirm")}
                                </Button>
                            </DialogFooter>
                        </form>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
