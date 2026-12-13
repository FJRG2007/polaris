/**
 * "Test" on a providers table row: Polar's chat opened with the model picker
 * open on that provider's models and its first model picked, so somebody who
 * just added a key can send it a message straight away.
 *
 * Carried in the address (`/polar?try=<slug>&payer=<payer>`) so it works from
 * every scope's table alike and survives the navigation. The payer is the
 * table's own: an account's table tests that account's keys, the deployment's
 * tests the deployment's, so a key of another owner never answers in its place.
 * An organization's table tests from that organization's shelf, which is what
 * makes its keys reachable. The chat reads it once, acts on it, and drops it
 * from the address so a reload does not open the picker again.
 *
 * Pure and client-safe.
 */

import { PAYERS, type ModelChoice, type Payer } from "@/lib/polar/shared";

/** The address parameter. */
export const TRY_PARAM = "try";
/** Whose keys the test spends. */
export const TRY_PAYER_PARAM = "payer";

/** What a provider slug may look like: what the catalog and custom providers
 *  store. Anything else in the address is ignored. */
const SLUG = /^[a-z0-9][a-z0-9._-]{0,79}$/;

/** The chat's address that tests this provider with this payer's keys. */
export function tryProviderHref(slug: string, payer: Payer | null = null): string {
    const params = new URLSearchParams({ [TRY_PARAM]: slug });
    if (payer) params.set(TRY_PAYER_PARAM, payer);
    return `/polar?${params.toString()}`;
}

/** The provider an address asks to test, or null. */
export function tryProviderOf(search: string): string | null {
    const value = new URLSearchParams(search).get(TRY_PARAM);
    return value !== null && SLUG.test(value) ? value : null;
}

/** Whose keys an address asks the test to spend, or null for the usual order. */
export function tryPayerOf(search: string): Payer | null {
    const value = new URLSearchParams(search).get(TRY_PAYER_PARAM);
    return PAYERS.find((payer) => payer === value) ?? null;
}

/** The address with the test request taken out, for `history.replaceState`. */
export function withoutTry(pathname: string, search: string, hash = ""): string {
    const params = new URLSearchParams(search);
    params.delete(TRY_PARAM);
    params.delete(TRY_PAYER_PARAM);
    const rest = params.toString();
    return `${pathname}${rest ? `?${rest}` : ""}${hash}`;
}

/** The model a test picks: the provider's first model in the picker's order,
 *  at the effort the picker would have used, paid by the payer asked for. Null
 *  when the picker offers the provider nothing, or not with that payer - no
 *  usable key of that owner reaches it for this person. */
export function tryChoice(
    providers: ReadonlyArray<{
        provider: string;
        payers?: readonly Payer[];
        models: ReadonlyArray<{ provider: string; model: string }>;
    }>,
    slug: string,
    intelligence: ModelChoice["intelligence"],
    payer: Payer | null = null
): ModelChoice | null {
    const entry = providers.find((candidate) => candidate.provider === slug);
    if (payer && entry?.payers && !entry.payers.includes(payer)) return null;
    const model = entry?.models[0];
    return model
        ? { kind: "language", provider: model.provider, model: model.model, intelligence, payer }
        : null;
}

/** Whether a providers table row can be tested: at least one of its keys is on
 *  and not past its end date. */
export function testable(row: { usable: number }): boolean {
    return row.usable > 0;
}
