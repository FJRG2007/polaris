/**
 * `/api/hospitality/invoice`: a customer asking, from the receipt the QR
 * opened, for the full invoice of that check (POST `{ token, customer }`). No
 * sign-in: the receipt token is the only key, and it reaches that one check.
 * Issued at once and answered with the invoice's page; asking again answers
 * the invoice already issued. Limited per address, since anybody can ask.
 */

import { host } from "@polaris/app-host";
import { hospitalityT } from "../../../../lib/i18n";
import { HospitalityRefusal } from "../../../../lib/outcome";
import { requestInvoice } from "../../../../lib/invoices";
import { requestInvoiceInput } from "../../../../model/invoice-schemas";

/** A guest fixing a typo tries a few times; nobody needs more invoices a minute from one address. */
const PER_MINUTE = 6;

const NO_STORE = { "cache-control": "no-store" };

async function allowed(): Promise<boolean> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    return (await host.rateLimitService.rateLimit(`hospitality.invoice:${ip}`, PER_MINUTE, 60_000)).ok;
}

async function body(request: Request): Promise<unknown> {
    try {
        return await request.json();
    } catch {
        return null;
    }
}

export async function POST(request: Request): Promise<Response> {
    const t = await hospitalityT();
    if (!(await allowed())) return Response.json({ error: t("invoice.request.slow") }, { status: 429, headers: { ...NO_STORE, "retry-after": "60" } });
    const input = requestInvoiceInput.safeParse(await body(request));
    if (!input.success) return Response.json({ error: t("invoice.errors.check") }, { status: 400, headers: NO_STORE });
    try {
        const invoice = await requestInvoice(input.data.token, input.data.customer);
        return Response.json({ number: invoice.number, page: `/hospitality-link/f/${invoice.token}` }, { headers: NO_STORE });
    } catch (caught) {
        if (caught instanceof HospitalityRefusal) {
            const status = caught.key === "invoice.gone" ? 404 : 409;
            return Response.json({ error: t(caught.key, caught.values) }, { status, headers: NO_STORE });
        }
        console.error("polaris: a hospitality invoice request failed:", caught);
        return Response.json({ error: t("invoice.request.failed") }, { status: 500, headers: NO_STORE });
    }
}
