"use client";

/**
 * Importing a bank statement: pick the account and the file (OFX, QIF, CAMT,
 * or a CaixaBank or Revolut CSV, recognized from its contents), and see what
 * was added and what was paired. Running
 * the same statement twice adds nothing the second time.
 */

import { useState } from "react";
import { Upload } from "lucide-react";
import { Field, FormDialog } from "./parts";
import { unwrap, useFinanceT, useMoney } from "./i18n";
import { Button, Select, useToast } from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import type { AccountView } from "../model/views";
import { IMPORT_FORMATS } from "../model/schemas";
import { importStatementAction } from "../actions/books";

const MAX_BYTES = 5_000_000;
const ACCEPT = ".csv,.txt,.ofx,.qfx,.qif,.xml,.camt,.053,.052,text/csv,application/xml,text/xml";
const { useChooseFiles } = hostUi.filePicker;

export function ImportDialog(props: { accounts: readonly AccountView[]; onClose: () => void; onDone: () => void }) {
    const t = useFinanceT();
    const money = useMoney();
    const toast = useToast();
    const [choose, picker] = useChooseFiles();
    const [accountId, setAccountId] = useState(props.accounts[0]?.id ?? "");
    const [format, setFormat] = useState<(typeof IMPORT_FORMATS)[number]>("auto");
    const [file, setFile] = useState<File | null>(null);
    const tooBig = file !== null && file.size > MAX_BYTES;
    return (
        <FormDialog
            title={t("import.title")}
            submitLabel={t("import.run")}
            ready={Boolean(accountId && file && !tooBig)}
            onClose={props.onClose}
            submit={async () => {
                if (!file) return;
                const content = await file.text();
                const { result } = await unwrap(() => importStatementAction({ accountId, format, fileName: file.name, content }), t("errors.saveFailed"));
                const body = [
                    t("import.summary", { skipped: result.skipped, categorized: result.categorized, linked: result.linkedContacts }),
                    result.transfers || result.refunds || result.createdContacts ? t("import.paired", { transfers: result.transfers, refunds: result.refunds, created: result.createdContacts }) : "",
                    result.transfersToReview ? t("import.review", { count: result.transfersToReview }) : "",
                    // The bank's closing balance against the books' one for the same day.
                    result.reconciliation
                        ? result.reconciliation.differenceCents === 0
                            ? t("import.balanceMatches")
                            : t("import.balanceOff", { amount: money(result.reconciliation.differenceCents, props.accounts.find((one) => one.id === accountId)?.currency ?? "EUR") })
                        : ""
                ];
                toast.show({ title: t("import.done", { added: result.added }), body: body.filter(Boolean).join(" ") });
                props.onDone();
            }}
        >
            <Field label={t("movements.account")} required>
                <Select value={accountId} onValueChange={setAccountId} options={props.accounts.map((one) => ({ value: one.id, label: `${one.name} (${one.currency})` }))} />
            </Field>
            <Field label={t("import.format")}>
                <Select value={format} onValueChange={(value) => setFormat(value as typeof format)} options={IMPORT_FORMATS.map((value) => ({ value, label: t(`import.formats.${value}`) }))} />
            </Field>
            <Field label={t("import.file")} required error={tooBig ? t("import.tooBig") : null}>
                <Button type="button" variant="outline" className="min-w-0 self-start" title={file?.name} onClick={() => void choose({ accept: ACCEPT, title: t("import.title") }).then(([picked]) => (picked ? setFile(picked) : undefined))}>
                    <Upload aria-hidden /> <span className="truncate">{file ? file.name : t("import.choose")}</span>
                </Button>
                {picker}
            </Field>
            <p className="text-sm text-muted-foreground">{t("import.hint")}</p>
        </FormDialog>
    );
}
