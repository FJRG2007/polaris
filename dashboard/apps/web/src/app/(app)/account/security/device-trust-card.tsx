"use client";

/**
 * The Security page's "End-to-end encryption: device trust": how a newly
 * signed-in device of this account reaches its end-to-end keys - encrypted
 * chats, sealed Drive and calls alike, one policy for all of them
 * (`device-handover-client.ts`).
 *
 * - Convenient (the default): any signed-in device gets them from another of
 *   the account's devices, and the others are told and can remove it.
 * - Strict: a person approves each new device on one that already has them,
 *   after comparing a code on both screens.
 *
 * Changed only from a browser holding the account key, since the choice is
 * signed with it. Going back to convenient asks first. On a browser still
 * waiting for the key it says where its request stands - in strict mode the
 * code to compare - as the chat's unlock dialog does.
 */

import { SettingCard } from "./setting-card";
import { useCallback, useEffect, useState } from "react";
import { KeyRequestLine } from "@/components/device-key-handover";
import { useTranslations } from "@/components/i18n/i18n-provider";
import * as handover from "@/lib/chat/e2ee/device-handover-client";
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, SegmentedControl, settingType } from "@polaris/ui";

type Loaded = NonNullable<Awaited<ReturnType<typeof handover.currentTrust>>>;

export function DeviceTrustCard() {
    const t = useTranslations("accountSecurity");
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const load = useCallback(async () => setLoaded(await handover.currentTrust().catch(() => null)), []);
    useEffect(() => {
        void load();
    }, [load]);

    const save = async (mode: handover.DeviceTrustMode) => {
        if (!loaded || mode === loaded.mode) return;
        setBusy(true);
        setError(null);
        const previous = loaded;
        // Shown at once, put back if the server refuses.
        setLoaded({ ...loaded, mode });
        const result = await handover.setTrustMode(mode);
        setBusy(false);
        setConfirming(false);
        if (result !== "saved") {
            setLoaded(previous);
            return setError(t(result === "no-key" ? "deviceTrust.noKey" : "deviceTrust.failed"));
        }
        await load();
    };

    const choose = (mode: handover.DeviceTrustMode) => {
        if (!loaded || mode === loaded.mode) return;
        // Strict to convenient lets any signed-in device in without asking: said first.
        if (mode === "convenient") return setConfirming(true);
        void save(mode);
    };

    // Nothing while encrypted chat is not served here or the account has no key yet.
    if (!loaded) return null;
    return (
        <>
            <div id="device-trust">
                <SettingCard
                    title={t("deviceTrust.title")}
                    description={t(loaded.mode === "strict" ? "deviceTrust.strictDescription" : "deviceTrust.convenientDescription")}
                >
                    <div className="flex flex-col items-start gap-1 sm:items-end">
                        <SegmentedControl<handover.DeviceTrustMode>
                            aria-label={t("deviceTrust.title")}
                            value={loaded.mode}
                            onValueChange={choose}
                            options={[
                                { value: "convenient", label: t("deviceTrust.convenient"), disabled: busy || !loaded.held },
                                { value: "strict", label: t("deviceTrust.strict"), disabled: busy || !loaded.held }
                            ]}
                        />
                        {loaded.held ? null : <p className={`${settingType.body} text-muted-foreground`}>{t("deviceTrust.noKey")}</p>}
                        {loaded.held ? null : <KeyRequestLine />}
                        {error ? <p className={settingType.error}>{error}</p> : null}
                    </div>
                </SettingCard>
            </div>
            <Dialog open={confirming} onOpenChange={(next) => !busy && setConfirming(next)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("deviceTrust.confirmTitle")}</DialogTitle>
                        <DialogDescription>{t("deviceTrust.confirmBody")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>
                            {t("deviceTrust.cancel")}
                        </Button>
                        <Button disabled={busy} onClick={() => void save("convenient")}>
                            {t("deviceTrust.confirmAction")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
