/**
 * GET /api/finance/banking/callback: where Enable Banking sends the person
 * back after their bank. The state is single use and belongs to whoever
 * started the sign-in on that shelf; the code opens the session, which is
 * sealed on the connection and synced once. Always answers with the Bank
 * connections screen, saying how it went (`?bank=`), never a provider's words.
 */

import { host } from "@polaris/app-host";
import { requireActor } from "../../../../../lib/access";
import { FinanceRefusal } from "../../../../../lib/errors";
import { syncConnection } from "../../../../../lib/banking";
import { finishEnableBanking } from "../../../../../lib/bank-providers";

const PER_MINUTE = 30;

/** What the screen is told, by the refusal that ended the sign-in. */
const OUTCOMES: Partial<Record<string, string>> = {
    "banking.authExpired": "expired",
    "banking.noAccounts": "noAccounts",
    "banking.appMissing": "appMissing",
    "banking.appRejected": "appRejected",
    "errors.forbidden": "forbidden",
    "errors.notMember": "forbidden"
};

const back = (outcome: string) => new Response(null, { status: 303, headers: { location: `/finance/banking?bank=${outcome}`, "cache-control": "no-store" } });

export async function GET(request: Request): Promise<Response> {
    const ip = (await host.requestContext.clientIp()) ?? "unknown";
    const limit = await host.rateLimitService.rateLimit(`finance.bank-callback:${ip}`, PER_MINUTE, 60_000);
    if (!limit.ok) return new Response(null, { status: 429, headers: { "retry-after": "60" } });
    const query = new URL(request.url).searchParams;
    const state = query.get("state") ?? "";
    const code = query.get("code") ?? "";
    if (!state || state.length > 200) return back("expired");
    // The person said no at their bank, or the bank could not sign them in.
    if (query.get("error") || !code || code.length > 4000) return back("cancelled");
    try {
        const actor = await requireActor("finance.manage");
        const id = await finishEnableBanking(actor, state, code);
        await syncConnection(actor, id).catch((caught: unknown) => console.error("polaris: the first sync of a new bank connection failed:", caught));
        return back("connected");
    } catch (caught) {
        // Anything else (a sign-in redirect among them) is the host's to answer.
        if (caught instanceof FinanceRefusal) return back(OUTCOMES[caught.key] ?? "failed");
        throw caught;
    }
}
