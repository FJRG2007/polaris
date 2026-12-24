/**
 * Whether this page can run sealed (end-to-end encrypted) chat at all.
 *
 * The browser only hands out its cryptography (`crypto.subtle`,
 * `crypto.randomUUID`) on a secure origin: https, or localhost. A Polaris
 * opened at its plain `http://` address - the Android app accepts one, and so
 * does any browser - has neither, so the device never opens: every sealed row
 * waits for good and every sealed send would wait in the outbox for ever.
 * Nothing retried here brings them; only opening the secure address does, so
 * the screen says that and a send is refused at once with the same words.
 *
 * A browser can also be on the secure address and still lack WebAssembly (a
 * hardened mode switches it off), which the message protocol runs on. That is
 * refused the same way, with its own words. A missing WebCrypto Ed25519 is not
 * a reason: `@polaris/chat-crypto/ed25519` makes those signatures itself.
 */

/** The name of the error a sealed operation fails with on such a page. */
export const INSECURE_ORIGIN = "InsecureOrigin";

/**
 * The reason a refused send is kept with in the outbox when it was refused for
 * this (`outbox.ts`): read back by the screen, which says it in the reader's
 * language rather than showing this.
 */
export const INSECURE_ORIGIN_REASON = "polaris:insecure-origin";

interface CryptoScope {
    readonly isSecureContext?: boolean;
    readonly crypto?: { readonly subtle?: unknown; readonly randomUUID?: unknown } | undefined;
}

interface Runtime {
    readonly WebAssembly?: unknown;
}

/** Whether this browser can run the message protocol at all, whatever address it is on. */
export function sealedRuntimeSupported(runtime: Runtime = globalThis as Runtime): boolean {
    return typeof runtime.WebAssembly === "object";
}

/**
 * Whether sealed chat can run here: a secure origin with the browser's
 * cryptography and WebAssembly present. True outside a browser (a server render, a test with
 * no window), where nothing sealed runs anyway.
 */
export function sealedCryptoAvailable(
    scope: CryptoScope | undefined = typeof window === "undefined"
        ? undefined
        : (globalThis as CryptoScope),
    runtime?: Runtime
): boolean {
    if (!scope) return true;
    if (!sealedRuntimeSupported(runtime)) return false;
    if (scope.isSecureContext === false) return false;
    return Boolean(scope.crypto?.subtle) && typeof scope.crypto?.randomUUID === "function";
}

/** The error a sealed operation is refused with on a page that cannot run it. */
export function insecureOriginError(): Error {
    return Object.assign(new Error("sealed chat needs a secure (https) origin"), {
        name: INSECURE_ORIGIN
    });
}

/** Whether `caught` is that refusal. */
export function isInsecureOrigin(caught: unknown): boolean {
    return (caught as { name?: unknown } | null)?.name === INSECURE_ORIGIN;
}

/**
 * The secure address of this same screen, when the server's configured
 * address is an https one other than the page's own: what the notice links to.
 * Null when none is known, or it is the page already open.
 */
export function secureAddressOf(
    configured: string,
    here: {
        readonly origin: string;
        readonly pathname: string;
        readonly search: string;
        readonly hash: string;
    } | null
): string | null {
    let base: URL;
    try {
        base = new URL(configured);
    } catch {
        return null;
    }
    if (base.protocol !== "https:") return null;
    if (!here) return base.origin;
    if (base.origin === here.origin) return null;
    return `${base.origin}${here.pathname}${here.search}${here.hash}`;
}
