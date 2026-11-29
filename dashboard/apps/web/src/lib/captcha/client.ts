"use client";

/**
 * Earn a sign-in check in the browser. The proof of work runs without anything
 * to look at or click (no puzzle, nothing a screen reader or a keyboard has to
 * get past); with a third-party provider its widget runs invisibly too, and only
 * shows itself when the provider insists on an interaction. The proof of work is
 * solved either way, so the server can still decide when the provider cannot.
 */

import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/web/pbkdf2";
import { encodeProof, type CaptchaChallengeResponse, type CaptchaProvider } from "./shared";

const WIDGET_TIMEOUT_MS = 15_000;
const SOLVE_TIMEOUT_MS = 60_000;

/** A proof for the next guarded request, encoded for its header or field; null when none could be made. */
export async function captchaProof(identifier?: string): Promise<string | null> {
    const challenge = await fetchChallenge(identifier, false);
    if (!challenge) return null;
    const [solution, token] = await Promise.all([
        solve(challenge),
        challenge.provider === "pow" || !challenge.siteKey
            ? Promise.resolve(null)
            : widgetToken(challenge.provider, challenge.siteKey).catch(() => null)
    ]);
    if (token) return encodeProof({ token, ...(solution ? { pow: { challenge: challenge.pow, solution } } : {}) });
    if (challenge.provider === "pow") return solution ? encodeProof({ pow: { challenge: challenge.pow, solution } }) : null;
    // The widget gave nothing: the server holds the proof of work alone to a
    // harder level, so solve one handed out at that level.
    const harder = await fetchChallenge(identifier, true);
    const fallback = harder ? await solve(harder) : null;
    return harder && fallback ? encodeProof({ pow: { challenge: harder.pow, solution: fallback } }) : null;
}

async function fetchChallenge(identifier: string | undefined, withoutToken: boolean): Promise<CaptchaChallengeResponse | null> {
    return fetch("/api/captcha/challenge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...(identifier ? { identifier } : {}), ...(withoutToken ? { withoutToken } : {}) }),
        cache: "no-store"
    })
        .then((response) => (response.ok ? (response.json() as Promise<CaptchaChallengeResponse>) : null))
        .catch(() => null);
}

type DeriveKey = typeof deriveKey;

/**
 * PBKDF2 without Web Crypto, which a browser only offers on a secure page: a
 * Polaris opened by its LAN address over plain http has no `crypto.subtle`, and
 * its sign-in must still earn a proof. Slower, so loaded only there.
 */
const portableDeriveKey: DeriveKey = async (parameters, salt, password) => {
    const [{ pbkdf2Async }, sha2] = await Promise.all([import("@noble/hashes/pbkdf2.js"), import("@noble/hashes/sha2.js")]);
    const hashes = { "PBKDF2/SHA-256": sha2.sha256, "PBKDF2/SHA-384": sha2.sha384, "PBKDF2/SHA-512": sha2.sha512 } as const;
    const hash = hashes[parameters.algorithm as keyof typeof hashes];
    if (!hash) throw new Error(`unsupported algorithm ${parameters.algorithm}`);
    const derivedKey = await pbkdf2Async(hash, password, salt, { c: parameters.cost, dkLen: parameters.keyLength ?? 32 });
    return { parameters: {}, derivedKey };
};

/** The key derivation this page can run: Web Crypto when it has it. */
export function pageDeriveKey(scope: { crypto?: Crypto } = globalThis): DeriveKey {
    return scope.crypto?.subtle ? deriveKey : portableDeriveKey;
}

async function solve(challenge: CaptchaChallengeResponse) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SOLVE_TIMEOUT_MS);
    return solveChallenge({ challenge: challenge.pow, deriveKey: pageDeriveKey(), controller })
        .catch(() => null)
        .finally(() => clearTimeout(timer));
}

const SCRIPTS: Record<Exclude<CaptchaProvider, "pow">, (siteKey: string) => string> = {
    hcaptcha: () => "https://js.hcaptcha.com/1/api.js?render=explicit",
    turnstile: () => "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    "recaptcha-enterprise": (siteKey) => `https://www.google.com/recaptcha/enterprise.js?render=${encodeURIComponent(siteKey)}`
};

const loading = new Map<string, Promise<void>>();

function loadScript(src: string): Promise<void> {
    const known = loading.get(src);
    if (known) return known;
    const promise = new Promise<void>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src;
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => {
            loading.delete(src);
            reject(new Error("script"));
        };
        document.head.appendChild(script);
    });
    loading.set(src, promise);
    return promise;
}

/** A fixed host for a widget that has to show itself, above the page's own layers. */
function widgetHost(): HTMLElement {
    const host = document.createElement("div");
    host.setAttribute("data-captcha-widget", "");
    host.style.cssText = "position:fixed;bottom:16px;right:16px;z-index:2147483000;max-width:calc(100vw - 32px)";
    document.body.appendChild(host);
    return host;
}

interface WidgetApis {
    hcaptcha?: {
        render(host: HTMLElement, options: Record<string, unknown>): string;
        execute(id: string, options: { async: true }): Promise<{ response: string }>;
        remove(id: string): void;
    };
    turnstile?: {
        render(host: HTMLElement, options: Record<string, unknown>): string;
        execute(host: HTMLElement): void;
        remove(id: string): void;
    };
    grecaptcha?: {
        enterprise: { ready(callback: () => void): void; execute(siteKey: string, options: { action: string }): Promise<string> };
    };
}

async function widgetToken(provider: Exclude<CaptchaProvider, "pow">, siteKey: string): Promise<string | null> {
    await loadScript(SCRIPTS[provider](siteKey));
    const apis = window as unknown as WidgetApis;
    const run = async (): Promise<string | null> => {
        if (provider === "recaptcha-enterprise") {
            const recaptcha = apis.grecaptcha?.enterprise;
            if (!recaptcha) return null;
            await new Promise<void>((resolve) => recaptcha.ready(resolve));
            return recaptcha.execute(siteKey, { action: "polaris_sign_in" });
        }
        const host = widgetHost();
        try {
            if (provider === "hcaptcha" && apis.hcaptcha) {
                const id = apis.hcaptcha.render(host, { sitekey: siteKey, size: "invisible" });
                try {
                    return (await apis.hcaptcha.execute(id, { async: true })).response;
                } finally {
                    apis.hcaptcha.remove(id);
                }
            }
            if (provider === "turnstile" && apis.turnstile) {
                const turnstile = apis.turnstile;
                return await new Promise<string | null>((resolve) => {
                    const id = turnstile.render(host, {
                        sitekey: siteKey,
                        execution: "execute",
                        appearance: "interaction-only",
                        callback: (token: string) => {
                            resolve(token);
                            turnstile.remove(id);
                        },
                        "error-callback": () => resolve(null)
                    });
                    turnstile.execute(host);
                });
            }
            return null;
        } finally {
            host.remove();
        }
    };
    return Promise.race([run(), new Promise<null>((resolve) => setTimeout(() => resolve(null), WIDGET_TIMEOUT_MS))]);
}
