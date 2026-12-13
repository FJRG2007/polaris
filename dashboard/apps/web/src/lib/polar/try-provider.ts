/**
 * "Test" on a providers table row: Polar's chat opened with the model picker
 * open on that provider's models and its first model picked, so somebody who
 * just added a key can send it a message straight away.
 *
 * Carried in the address (`/polar?try=<slug>`) so it works from every scope's
 * table alike and survives the navigation. The chat reads it once, acts on it,
 * and drops it from the address so a reload does not open the picker again.
 *
 * Pure and client-safe.
 */

import type { ModelChoice } from "@/lib/polar/shared";

/** The address parameter. */
export const TRY_PARAM = "try";

/** What a provider slug may look like: what the catalog and custom providers
 *  store. Anything else in the address is ignored. */
const SLUG = /^[a-z0-9][a-z0-9._-]{0,79}$/;

/** The chat's address that tests this provider. */
export function tryProviderHref(slug: string): string {
    return `/polar?${TRY_PARAM}=${encodeURIComponent(slug)}`;
}

/** The provider an address asks to test, or null. */
export function tryProviderOf(search: string): string | null {
    const value = new URLSearchParams(search).get(TRY_PARAM);
    return value !== null && SLUG.test(value) ? value : null;
}

/** The address with the test request taken out, for `history.replaceState`. */
export function withoutTry(pathname: string, search: string, hash = ""): string {
    const params = new URLSearchParams(search);
    params.delete(TRY_PARAM);
    const rest = params.toString();
    return `${pathname}${rest ? `?${rest}` : ""}${hash}`;
}

/** The model a test picks: the provider's first model in the picker's order,
 *  at the effort the picker would have used. Null when the picker offers the
 *  provider nothing - no usable key reaches it for this person. */
export function tryChoice(
    providers: ReadonlyArray<{ provider: string; models: ReadonlyArray<{ provider: string; model: string }> }>,
    slug: string,
    intelligence: ModelChoice["intelligence"]
): ModelChoice | null {
    const model = providers.find((entry) => entry.provider === slug)?.models[0];
    return model
        ? { kind: "language", provider: model.provider, model: model.model, intelligence, payer: null }
        : null;
}

/** Whether a providers table row can be tested: at least one of its keys is on
 *  and not past its end date. */
export function testable(row: { usable: number }): boolean {
    return row.usable > 0;
}
