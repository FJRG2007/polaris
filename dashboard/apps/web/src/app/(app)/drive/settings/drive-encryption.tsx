"use client";

/**
 * End-to-end encryption for the personal Drive (docs/drive-e2ee-proposal.md).
 *
 * Renders nothing until the route says the feature is served here, and
 * nothing while it is off - which is every install until a release turns it
 * on - so a placeholder would only flash and vanish. Once served: the
 * recovery kit comes first (no kit, no encryption), then the Drive key is set
 * up from this browser, then the switch.
 *
 * The switch opens "Encrypted files". Nothing moves the rest of the Drive
 * into it yet, so the card says exactly that rather than show a migration's
 * progress; the progress line appears only while the ledger holds items a
 * migration is working through.
 */

import { useViewOnly } from "@/components/use-view-only";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import * as driveKeys from "@/lib/drive/e2ee/key-client";
import { ENCRYPTED_SOURCE } from "../types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Button, Card, CardBody, Switch, cn, settingType } from "@polaris/ui";

type Message = "noAccountKey" | "noRecoveryKit" | "purged" | "hasFiles" | "held" | "failed" | null;

export function DriveEncryption() {
    const viewOnly = useViewOnly();
    const t = useTranslations("drive");
    if (viewOnly) return <p className="text-sm text-muted-foreground">{t("encrypted.viewOnly")}</p>;
    return <OwnDriveEncryption />;
}

function OwnDriveEncryption() {
    const t = useTranslations("drive");
    const [state, setState] = useState<driveKeys.DriveState | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<Message>(null);

    const load = useCallback(async () => setState(await driveKeys.driveState()), []);
    useEffect(() => {
        void load();
    }, [load]);

    if (!state || state.served === "off") return null;

    const setUp = async () => {
        setBusy(true);
        setMessage(null);
        const result = await driveKeys.setUpDriveKey();
        setBusy(false);
        if (result === "no-account-key") setMessage("noAccountKey");
        else if (result === "failed" || result === "unavailable") setMessage("failed");
        await load();
    };

    const toggle = async (next: boolean) => {
        const before = state;
        setBusy(true);
        setMessage(null);
        // Shown at once; put back if the server refuses.
        setState({ ...state, state: next ? "on" : "off" });
        const result = await driveKeys.setEncryption(next);
        setBusy(false);
        if (result !== "ok") {
            setState(before);
            setMessage(
                result === "no-recovery-kit"
                    ? "noRecoveryKit"
                    : result === "purged"
                      ? "purged"
                      : result === "has-files"
                        ? "hasFiles"
                        : result === "held"
                          ? "held"
                          : "failed"
            );
        }
        await load();
    };

    const on = state.state === "migrating" || state.state === "on";
    const total =
        state.items.plain + state.items.sealed + state.items.verified + state.items.purged;
    const sealed = state.items.verified + state.items.purged;
    // Progress only while there is migration work in the ledger; otherwise the plain truth of what is encrypted.
    const migrating = state.state === "migrating" && total > 0;

    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-4">
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className={cn(settingType.body, "font-medium")}>
                            {t("settings.encryption.title")}
                        </span>
                        <span
                            id="drive-encryption-hint"
                            className={cn(settingType.body, "text-muted-foreground")}
                        >
                            {t("settings.encryption.hint")}
                        </span>
                    </div>
                    {state.key && state.hasRecoveryKit ? (
                        <Switch
                            checked={on}
                            onChange={(next) => void toggle(next)}
                            disabled={busy || state.served === "held"}
                            aria-label={t("settings.encryption.title")}
                            aria-describedby="drive-encryption-hint"
                        />
                    ) : null}
                </div>
                {!state.hasRecoveryKit ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                        <span className={cn(settingType.body, "min-w-0 flex-[1_1_16rem]")}>
                            {t("settings.encryption.kitFirst")}
                        </span>
                        <Button className="ms-auto" asChild size="sm" variant="secondary">
                            <Link href="/account/security">{t("settings.encryption.saveKit")}</Link>
                        </Button>
                    </div>
                ) : !state.key ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                        <span className={cn(settingType.body, "min-w-0 flex-[1_1_16rem]")}>
                            {t("settings.encryption.setUpHint")}
                        </span>
                        <Button
                            className="ms-auto"
                            size="sm"
                            onClick={() => void setUp()}
                            disabled={busy}
                        >
                            {t("settings.encryption.setUp")}
                        </Button>
                    </div>
                ) : migrating ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("settings.encryption.migrating", { sealed, total })}
                    </p>
                ) : on ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("settings.encryption.scope")}
                    </p>
                ) : state.state === "reverting" ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("settings.encryption.reverting")}
                    </p>
                ) : null}
                {state.key && on ? (
                    <div className="flex justify-end">
                        <Button asChild size="sm" variant="secondary">
                            <Link href={`/drive?c=${encodeURIComponent(ENCRYPTED_SOURCE)}`}>
                                {t("settings.encryption.openFiles")}
                            </Link>
                        </Button>
                    </div>
                ) : null}
                {state.served === "held" ? (
                    <p className={cn(settingType.body, "text-muted-foreground")}>
                        {t("settings.encryption.held")}
                    </p>
                ) : null}
                {message ? (
                    <p role="alert" className={settingType.error}>
                        {t(`settings.encryption.errors.${message}`)}
                    </p>
                ) : null}
            </CardBody>
        </Card>
    );
}
