"use client";

/**
 * A signature, and where it sits on a reply.
 *
 * Save stays disabled until something actually differs from what was loaded, so
 * opening the screen and closing it writes nothing - and a value edited and put
 * back leaves it disabled too, because the mailbox is then exactly as it was.
 */

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useBusy } from "@/app/(app)/mail/use-busy";
import { AccountPicker } from "../account-picker";
import { refusalOf } from "@/app/(app)/mail/refusal";
import { editAccountAction } from "@/app/(app)/mail/actions";
import type { MailAccountView } from "@/lib/mailbox/accounts";
import * as core from "@polaris/core";
import { mailOptionLabel } from "@/app/(app)/mail/option-label";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { CodeEditor } from "@/components/json-view";
import { RichTextEditor } from "@/components/rich-text/rich-text-editor";
import { sanitizeSignatureHtml, signatureHtmlText } from "@/lib/mailbox/signature-html";
import { Button, cn, SegmentedControl, Select, settingType, Switch, useToast } from "@polaris/ui";

type SignatureFormat = MailAccountView["signatureFormat"];

/** Markup only, so nothing in it to translate. */
const HTML_EXAMPLE = "<p><strong>\u2026</strong><br>\u2026</p>";

/**
 * Pasted HTML as it will go out, drawn where it can run nothing: the frame has no
 * permissions at all, and what it is given is already cleaned.
 */
function HtmlPreview({ html, label, empty }: { html: string; label: string; empty: string }) {
    if (!html) return <p className={cn(settingType.hint, "rounded-md border border-dashed border-border p-3")}>{empty}</p>;
    const page = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:12px;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#202124;background:#ffffff;">${html}</body></html>`;
    return (
        <iframe
            title={label}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={page}
            className="h-48 w-full rounded-md border border-border bg-white"
        />
    );
}

export function SignatureView({ accounts }: { accounts: MailAccountView[] }) {
    const router = useRouter();
    const toast = useToast();
    const t = useTranslations("mailSettings");
    const tm = useTranslations("mail");
    const tc = useTranslations("common");
    const [accountId, setAccountId] = useState(accounts[0]!.id);
    const account = accounts.find((one) => one.id === accountId) ?? accounts[0]!;

    const [signature, setSignature] = useState(account.signature);
    const [format, setFormat] = useState<SignatureFormat>(account.signatureFormat);
    const [html, setHtml] = useState(account.signatureHtml);
    const cleaned = useMemo(() => sanitizeSignatureHtml(html), [html]);
    const plain = useMemo(() => signatureHtmlText(cleaned), [cleaned]);
    const [above, setAbove] = useState(account.signatureAboveQuote);
    const [auto, setAuto] = useState(account.signatureAuto);
    const [saving, startSaving] = useBusy();
    // Another mailbox's signature replaces the editor's text in place.
    const [resetAt, setResetAt] = useState(0);

    function pick(next: string): void {
        const chosen = accounts.find((one) => one.id === next);
        if (!chosen) return;
        setAccountId(next);
        setSignature(chosen.signature);
        setFormat(chosen.signatureFormat);
        setHtml(chosen.signatureHtml);
        setResetAt((at) => at + 1);
        setAbove(chosen.signatureAboveQuote);
        setAuto(chosen.signatureAuto);
    }

    const dirty =
        signature !== account.signature ||
        format !== account.signatureFormat ||
        html !== account.signatureHtml ||
        above !== account.signatureAboveQuote ||
        auto !== account.signatureAuto;

    return (
        <div>
            <AccountPicker accounts={accounts} value={accountId} onChange={pick} />

            <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={cn(settingType.hint, "min-w-0")}>
                        {t("signature.signedFrom", { address: account.address })}
                    </span>
                    <SegmentedControl<SignatureFormat>
                        size="sm"
                        value={format}
                        onValueChange={setFormat}
                        aria-label={t("signature.format")}
                        options={[
                            { value: "text", label: t("signature.formatEditor") },
                            { value: "html", label: t("signature.formatHtml") }
                        ]}
                    />
                </div>
                {format === "text" ? (
                    /* The composer's own editor: what is bold here is bold in the message. */
                    <div className="rounded-md border border-border px-2 py-1.5">
                        <RichTextEditor
                            value={signature}
                            framed
                            resetAt={resetAt}
                            onChange={setSignature}
                            placeholder={t("signature.placeholder")}
                            className="min-h-[8rem]"
                        />
                    </div>
                ) : (
                    <div className="grid min-w-0 gap-3">
                        <div className="grid min-w-0 gap-1">
                            <CodeEditor
                                value={html}
                                onChange={setHtml}
                                language="html"
                                label={t("signature.htmlLabel")}
                                placeholder={HTML_EXAMPLE}
                                maxLength={core.MAIL_SIGNATURE_HTML_MAX}
                                className="max-h-72"
                            />
                            <span className={settingType.hint}>{t("signature.htmlHint")}</span>
                        </div>
                        <div className="grid min-w-0 gap-1">
                            <span className={settingType.hint}>{t("signature.preview")}</span>
                            <HtmlPreview html={cleaned} label={t("signature.preview")} empty={t("signature.previewEmpty")} />
                        </div>
                        {plain ? (
                            <div className="grid min-w-0 gap-1">
                                <span className={settingType.hint}>{t("signature.plainText")}</span>
                                <p className={cn(settingType.body, "max-h-40 overflow-auto overscroll-contain whitespace-pre-wrap break-words rounded-md border border-border p-2")}>
                                    {plain}
                                </p>
                                <span className={settingType.hint}>{t("signature.plainTextHint")}</span>
                            </div>
                        ) : null}
                    </div>
                )}

                <label className="mb-3 block">
                    <span className={cn(settingType.hint, "mb-1 block")}>
                        {t("signature.when")}
                    </span>
                    <Select
                        value={auto}
                        onValueChange={setAuto}
                        aria-label={t("signature.whenLabel")}
                        className="w-64"
                        options={core.mailSignatureAuto.options.map((one) => ({
                            value: one,
                            label: one in core.MAIL_SIGNATURE_AUTO_LABELS ? mailOptionLabel(tm, "signatureAuto", one) : one
                        }))}
                    />
                    <span className={cn(settingType.hint, "mt-1 block")}>
                        {t("signature.whenHint")}
                    </span>
                </label>

                <label className={cn(settingType.body, "flex items-center gap-2 text-muted-foreground")}>
                    <Switch
                        checked={above}
                        onChange={setAbove}
                        aria-label={t("signature.aboveLabel")}
                    />
                    {t("signature.above")}
                </label>
                <p className={settingType.hint}>
                    {t("signature.aboveHint")}
                </p>

                <Button
                    disabled={!dirty || saving}
                    onClick={() =>
                        startSaving(async () => {
                            const answer = await editAccountAction(account.id, {
                                displayName: account.displayName,
                                label: account.label,
                                color: account.color,
                                notify: account.notify,
                                pollSeconds: account.pollSeconds,
                                unified: account.unified,
                                appendToSent: account.appendToSent,
                                signature,
                                signatureFormat: format,
                                signatureHtml: html,
                                signatureAboveQuote: above,
                                signatureAuto: auto
                            });
                            const said = refusalOf(answer);
                            if (said) {
                                toast.show({ title: said });
                                return;
                            }
                            // What was kept of pasted markup is what the box shows from now on.
                            if ("account" in answer && answer.account) setHtml(answer.account.signatureHtml);
                            toast.show({ title: t("signature.saved") });
                            router.refresh();
                        })
                    }
                >
                    {tc("actions.save")}
                </Button>
            </div>
        </div>
    );
}
