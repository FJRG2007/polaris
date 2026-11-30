"use client";

/**
 * "Request a full invoice" on the receipt a customer opened from the QR: the
 * tax details, sent to `/api/hospitality/invoice`, which issues it at once and
 * answers with its page; the phone then opens it, to keep, print or save as
 * PDF. A receipt that already has an invoice links to it instead, so asking
 * twice never makes a second one. The words come from the server, in the
 * guest's language.
 */

import { useState } from "react";
import { FileText } from "lucide-react";
import { Button } from "@polaris/ui";
import { customerProblem } from "../model/invoice-schemas";
import { CustomerFields, EMPTY_CUSTOMER, type CustomerDraft, type CustomerWords } from "./invoice-fields";

export interface InvoiceRequestWords {
    readonly title: string;
    readonly hint: string;
    readonly open: string;
    readonly send: string;
    readonly sending: string;
    readonly failed: string;
    readonly fields: CustomerWords;
}

export function InvoiceRequest(props: { token: string; locale: string; words: InvoiceRequestWords }) {
    const { words } = props;
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<CustomerDraft>(EMPTY_CUSTOMER);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    const send = async () => {
        setTried(true);
        if (customerProblem(draft) || busy) return;
        setBusy(true);
        setFailure(null);
        try {
            const answer = await fetch("/api/hospitality/invoice", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ token: props.token, customer: draft }),
                cache: "no-store"
            });
            const body = (await answer.json().catch(() => null)) as { page?: unknown; error?: unknown } | null;
            if (answer.ok && typeof body?.page === "string" && body.page.startsWith("/hospitality-link/f/")) {
                window.location.assign(body.page);
                return;
            }
            setFailure(typeof body?.error === "string" ? body.error : words.failed);
        } catch {
            setFailure(words.failed);
        }
        setBusy(false);
    };

    return (
        <section className="flex min-w-0 flex-col gap-3 rounded-lg border bg-background p-4 print:hidden" aria-labelledby="invoice-request-title">
            <h2 id="invoice-request-title" className="text-base font-semibold">{words.title}</h2>
            <p className="text-sm text-muted-foreground">{words.hint}</p>
            {open ? (
                <form
                    className="flex min-w-0 flex-col gap-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void send();
                    }}
                >
                    <CustomerFields value={draft} onChange={setDraft} words={words.fields} locale={props.locale} tried={tried} disabled={busy} />
                    {failure ? <p role="alert" className="text-sm text-destructive">{failure}</p> : null}
                    <Button type="submit" className="min-h-11" aria-disabled={busy}>
                        {busy ? words.sending : words.send}
                    </Button>
                </form>
            ) : (
                <Button variant="outline" className="min-h-11 self-start" onClick={() => setOpen(true)}>
                    <FileText aria-hidden /> {words.open}
                </Button>
            )}
        </section>
    );
}
