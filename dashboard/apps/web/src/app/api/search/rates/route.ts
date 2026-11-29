/**
 * Exchange rates for the search calculator: `GET /api/search/rates` answers
 * `{ rates }`, the rates this Polaris last read (`lib/search/currency-rates`),
 * or `{ rates: null }` when none could be read, which the calculator shows as
 * the rate being missing rather than a wrong number.
 */

import { apiUser } from "@/lib/api-session";
import { currencyRates } from "@/lib/search/currency-rates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const rates = await currencyRates();
    return Response.json(
        { rates },
        { headers: { "cache-control": rates ? "private, max-age=3600" : "private, no-store" } }
    );
}
