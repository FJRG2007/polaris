/**
 * The providers Polar can call with no key at all, and which of them the
 * administrator switched on.
 *
 * Each one documents anonymous access: LLM7's basic models, AI Horde's
 * documented anonymous key, Kilo's free routes, OVHcloud's anonymous AI
 * Endpoints and Free.ai's anonymous free pool. Anonymous means shared - a
 * per-address allowance every account of this Polaris draws from, and prompts
 * some of them log - so none is on until an administrator turns it on in
 * Polar's AI providers screen. The list is written here, so a deployment that
 * never opened that screen has every one of them off and nothing to set up.
 *
 * A switched-on provider is a credential of the deployment's (`instance`)
 * with the anonymous secret, offered after every stored key: a person's own
 * key and the deployment's always come first, and the deployment's ceilings
 * hold it like any shared key.
 *
 * Server-only.
 */

import { getSetting, setSetting } from "@/lib/setting-store";

export interface KeylessProvider {
    slug: string;
    /** What is sent as the key: empty for no Authorization header at all, or
     *  the provider's documented anonymous key. */
    secret: string;
}

// i18n-ignore: provider slugs and documented anonymous keys, never shown.
export const KEYLESS_PROVIDERS: readonly KeylessProvider[] = [
    { slug: "llm7", secret: "" },
    { slug: "aihorde", secret: "0000000000" },
    { slug: "kilo", secret: "" },
    { slug: "ovhcloud", secret: "" },
    { slug: "free-ai", secret: "" }
];

const KEYLESS_SLUGS = new Set(KEYLESS_PROVIDERS.map((provider) => provider.slug));

export function isKeylessProvider(slug: string): boolean {
    return KEYLESS_SLUGS.has(slug);
}

const SETTING = "polar.keyless.enabled";

/** How long the switched-on list is trusted before the store is read again. */
const TTL_MS = 15_000;
let held: { at: number; enabled: Set<string> } | null = null;

/** The stored list read whole: only known slugs, anything unreadable none. Pure. */
export function keylessListOf(value: string | null | undefined): Set<string> {
    if (!value) return new Set();
    try {
        const parsed: unknown = JSON.parse(value);
        if (!Array.isArray(parsed)) return new Set();
        return new Set(
            parsed.filter(
                (slug): slug is string => typeof slug === "string" && KEYLESS_SLUGS.has(slug)
            )
        );
    } catch {
        return new Set();
    }
}

/** The keyless providers the administrator switched on. Never throws: a store
 *  that cannot be read has every one of them off. */
export async function enabledKeyless(now = Date.now()): Promise<Set<string>> {
    if (held && now - held.at < TTL_MS) return held.enabled;
    try {
        const enabled = keylessListOf(await getSetting(SETTING));
        held = { at: now, enabled };
        return enabled;
    } catch {
        return new Set();
    }
}

/** Switch these on and every other one off. Unknown slugs are dropped. */
export async function setEnabledKeyless(slugs: readonly string[]): Promise<Set<string>> {
    const enabled = new Set(slugs.filter((slug) => KEYLESS_SLUGS.has(slug)));
    await setSetting(SETTING, JSON.stringify([...enabled].sort()));
    held = { at: Date.now(), enabled };
    return enabled;
}

/** The anonymous secret for a switched-on keyless provider, or null. */
export async function keylessSecret(slug: string): Promise<string | null> {
    if (!KEYLESS_SLUGS.has(slug)) return null;
    if (!(await enabledKeyless()).has(slug)) return null;
    return KEYLESS_PROVIDERS.find((provider) => provider.slug === slug)?.secret ?? null;
}

/** Forget the held list. For tests. */
export function resetKeyless(): void {
    held = null;
}
