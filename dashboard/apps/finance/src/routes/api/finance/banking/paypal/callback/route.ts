/**
 * GET /api/finance/banking/paypal/callback: where PayPal's consent page sends
 * the person back in partner mode. PayPal appends `merchantId` (our tracking
 * id, single use, belonging to whoever started it on that shelf) and
 * `permissionsGranted`; the merchant itself is asked of PayPal by the tracking
 * id, never read from this address. Always answers with the Bank connections
 * screen, saying how it went (`?bank=`), never PayPal's words.
 */

import { host } from "@polaris/app-host";
import { requireActor } from "../../../../../../lib/access";
import { FinanceRefusal } from "../../../../../../lib/errors";
import { syncConnection } from "../../../../../../lib/banking";
import { finishPayPalPartner } from "../../../../../../lib/bank-providers";

const PER_MINUTE = 30;

/** What the screen is told, by the refusal that ended the consent. */
const OUTCOMES: Partial<Record<string, string>> = {
    "banking.authExpired": "expired",
    "banking.paypalNoConsent": "paypalNoConsent",
    "banking.appMissing": "appMissing",
    "banking.appRejected": "paypalPartnerRejected",
    "errors.forbidden": "forbidden",
    "errors.notMember": "forbidden"
};

const back = (outcome: string) => new Response(null, { status: 303, headers: { location: `/finance/banking?bank=${outcome}`, "cache-control": "no-store" } });

export async function GET(request: Request): Promise<Response> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    const limit = await host.rateLimitService.rateLimit(`finance.bank-callback:${ip}`, PER_MINUTE, 60_000);
    if (!limit.ok) return new Response(null, { status: 429, headers: { "retry-after": "60" } });
    const query = new URL(request.url).searchParams;
    const trackingId = query.get("merchantId") ?? "";
    if (!/^[0-9a-f]{48}$/.test(trackingId)) return back("expired");
    // The person left PayPal's page without granting access.
    if (query.get("permissionsGranted") === "false") return back("cancelled");
    try {
        const actor = await requireActor("finance.manage");
        const id = await finishPayPalPartner(actor, trackingId);
        await syncConnection(actor, id).catch((caught: unknown) => console.error("polaris: the first sync of a new PayPal connection failed:", caught));
        return back("connected");
    } catch (caught) {
        // Anything else (a sign-in redirect among them) is the host's to answer.
        if (caught instanceof FinanceRefusal) return back(OUTCOMES[caught.key] ?? "failed");
        throw caught;
    }
}
