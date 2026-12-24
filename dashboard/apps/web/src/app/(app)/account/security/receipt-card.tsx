"use client";

/**
 * "Verify a message": paste the receipt at the bottom of a message that claims
 * to be from Polaris and see whether it really was, sent to this account.
 *
 * A mail's link carries the token after `#receipt=`, which the browser never
 * sends to the server; the card picks it up here, opens itself on it, checks
 * it, and takes it back off the address bar.
 */

import { Info } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { Feedback, SettingCard } from "./setting-card";
import { useDisplayFormat } from "@/components/display-format";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { verifyReceiptAction, type ReceiptCheckResult } from "./receipt-actions";
import { looksLikeReceipt } from "@/lib/receipts/format";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Textarea,
    cn,
    settingType
} from "@polaris/ui";

const HASH_PREFIX = "#receipt=";

export function ReceiptCard() {
    const t = useTranslations("accountSecurity");
    const format = useDisplayFormat();
    const fieldId = useId();
    const [open, setOpen] = useState(false);
    const [pasted, setPasted] = useState("");
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<ReceiptCheckResult | null>(null);

    const check = useCallback(
        async (value: string) => {
            // Only something shaped like a receipt is worth a trip to the server.
            if (!looksLikeReceipt(value)) return;
            setBusy(true);
            setResult(null);
            const answer = await verifyReceiptAction(value).catch(() => ({
                error: t("receipts.errors.failed")
            }));
            setBusy(false);
            setResult(answer);
        },
        [t]
    );

    // A link from a mail: open on its token, check it, and clear the address bar,
    // so this runs once - the hash is gone after it.
    useEffect(() => {
        if (!window.location.hash.startsWith(HASH_PREFIX)) return;
        // base64url never needs escaping; anything percent-encoded is not a token.
        const token = window.location.hash.slice(HASH_PREFIX.length);
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
        setPasted(token);
        setOpen(true);
        void check(token);
    }, [check]);

    const wellFormed = looksLikeReceipt(pasted);
    // Said once there is something to judge: an empty box is incomplete, not wrong.
    const malformed = pasted.trim() !== "" && !wellFormed;

    const show = (next: boolean) => {
        setOpen(next);
        if (!next) {
            setPasted("");
            setResult(null);
        }
    };

    return (
        <>
            <div id="verify-message" className="scroll-mt-20">
                <SettingCard title={t("receipts.title")} description={t("receipts.description")}>
                    <span
                        className="inline-flex text-muted-foreground"
                        title={t("receipts.info")}
                        aria-label={t("receipts.info")}
                        role="img"
                    >
                        <Info className="size-4" aria-hidden />
                    </span>
                    <Button size="sm" variant="outline" onClick={() => show(true)}>
                        {t("receipts.open")}
                    </Button>
                </SettingCard>
            </div>

            <Dialog open={open} onOpenChange={(next) => !busy && show(next)}>
                <DialogContent>
                    <form
                        className="flex min-w-0 flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (!busy) void check(pasted);
                        }}
                    >
                        <DialogHeader>
                            <DialogTitle>{t("receipts.title")}</DialogTitle>
                            <DialogDescription>{t("receipts.dialogIntro")}</DialogDescription>
                        </DialogHeader>
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor={fieldId} className={`${settingType.body} font-medium`}>
                                {t("receipts.field")} *
                            </label>
                            <Textarea
                                id={fieldId}
                                rows={3}
                                required
                                spellCheck={false}
                                autoComplete="off"
                                className="break-all font-mono"
                                placeholder="plr_..."
                                aria-invalid={malformed}
                                aria-describedby={malformed ? `${fieldId}-format` : undefined}
                                value={pasted}
                                onChange={(event) => {
                                    setPasted(event.target.value);
                                    setResult(null);
                                }}
                            />
                            {malformed ? (
                                <p
                                    id={`${fieldId}-format`}
                                    className={settingType.error}
                                >
                                    {t("receipts.notAReceipt")}
                                </p>
                            ) : null}
                        </div>
                        {result && "error" in result ? <Feedback error={result.error} /> : null}
                        {result && "valid" in result ? (
                            result.valid ? (
                                <div className="flex min-w-0 flex-col gap-2 rounded-md border border-success-edge bg-success-soft p-3">
                                    <p className={cn(settingType.body, "font-medium text-success")}>
                                        {t("receipts.valid")}
                                    </p>
                                    <dl
                                        className={cn(
                                            settingType.body,
                                            "grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1"
                                        )}
                                    >
                                        <dt className="text-muted-foreground">
                                            {t("receipts.kind")}
                                        </dt>
                                        <dd className="min-w-0">
                                            {t(`receipts.kinds.${result.kind}`)}
                                        </dd>
                                        <dt className="text-muted-foreground">
                                            {t("receipts.channel")}
                                        </dt>
                                        <dd className="min-w-0">
                                            {t(`receipts.channels.${result.channel}`)}
                                        </dd>
                                        <dt className="text-muted-foreground">
                                            {t("receipts.sent")}
                                        </dt>
                                        <dd className="min-w-0">
                                            {format.dateTime(new Date(result.issuedAt))}
                                        </dd>
                                        <dt className="text-muted-foreground">
                                            {t("receipts.to")}
                                        </dt>
                                        <dd
                                            className="min-w-0 truncate"
                                            title={result.recipient || undefined}
                                        >
                                            {result.recipient || t("receipts.noLongerYours")}
                                        </dd>
                                        <dt className="text-muted-foreground">
                                            {t("receipts.ref")}
                                        </dt>
                                        <dd className="min-w-0 font-mono">{result.ref}</dd>
                                    </dl>
                                </div>
                            ) : (
                                <div className="rounded-md border border-danger-edge bg-danger-soft p-3">
                                    <p className={cn(settingType.body, "font-medium text-danger")}>
                                        {t("receipts.invalid")}
                                    </p>
                                    <p className={cn(settingType.body, "text-muted-foreground")}>
                                        {t("receipts.invalidHint")}
                                    </p>
                                </div>
                            )
                        ) : null}
                        <DialogFooter>
                            <Button
                                type="button"
                                variant="outline"
                                disabled={busy}
                                onClick={() => show(false)}
                            >
                                {t("receipts.close")}
                            </Button>
                            <Button
                                type="submit"
                                aria-disabled={busy || !wellFormed}
                                disabled={busy}
                            >
                                {busy ? t("receipts.checking") : t("receipts.check")}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
