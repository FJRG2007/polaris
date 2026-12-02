"use client";

/**
 * Importing a bank statement: pick the account and the file (OFX, QIF, CAMT,
 * or a CaixaBank or Revolut CSV, recognised from its contents), and see what
 * was added and what was paired. Running
 * the same statement twice adds nothing the second time.
 */

import { useState } from "react";
import { Field, FormDialog } from "./parts";
import { unwrap, useFinanceT } from "./i18n";
import { Select, useToast } from "@polaris/ui";
import type { AccountView } from "../model/views";
import { IMPORT_FORMATS } from "../model/schemas";
import { importStatementAction } from "../actions/books";

const MAX_BYTES = 5_000_000;

export function ImportDialog(props: { accounts: readonly AccountView[]; onClose: () => void; onDone: () => void }) {
    const t = useFinanceT();
    const toast = useToast();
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
                    result.transfersToReview ? t("import.review", { count: result.transfersToReview }) : ""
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
                <input type="file" accept=".csv,.txt,.ofx,.qfx,.qif,.xml,.camt,.053,.052,text/csv,application/xml,text/xml" className="min-w-0 text-sm" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            </Field>
            <p className="text-sm text-muted-foreground">{t("import.hint")}</p>
        </FormDialog>
    );
}
