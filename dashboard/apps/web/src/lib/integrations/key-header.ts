/**
 * How a provider is handed its key. Almost all read `Authorization: Bearer`; a
 * few read a header of their own, which their record names (`keyHeader`). Every
 * place that sends a stored key to a provider builds the header here.
 */

import { curatedProvider } from "@/lib/integrations/provider-catalog-snapshot";

/** The provider's own key header, or null when it reads the usual one. */
export function keyHeaderOf(provider: string): string | null {
    return curatedProvider(provider)?.keyHeader ?? null;
}

/** The headers that carry this key to this provider. */
export function keyHeaders(provider: string, key: string): Record<string, string> {
    const named = keyHeaderOf(provider);
    return named ? { [named]: key } : { authorization: `Bearer ${key}` };
}

/**
 * The fetch a client library calls this provider through. A library only sends
 * `Authorization`, so for a provider with its own header the key is moved
 * there. Redirects are refused then: unlike `Authorization`, a header of the
 * provider's own is not dropped when a redirect leaves for another host.
 * Any other provider gets `base` back untouched.
 */
export function keyedFetch<Base extends typeof fetch | undefined>(
    provider: string,
    key: string,
    base: Base
): Base | typeof fetch {
    const named = keyHeaderOf(provider);
    if (!named) return base;
    const send: typeof fetch = base ?? ((input, init) => fetch(input, init));
    return (input, init) => {
        const headers = new Headers(init?.headers);
        headers.delete("authorization");
        headers.set(named, key);
        return send(input, { ...init, headers, redirect: "error" });
    };
}
