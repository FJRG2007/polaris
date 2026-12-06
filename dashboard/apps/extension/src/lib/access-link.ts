/**
 * An access link pasted as the address of a Polaris reached on its bare public
 * IP, and the credential it is exchanged for.
 *
 * Such an address refuses anything without an access credential. An
 * administrator creates an access link for it in Admin > Domains
 * (`https://203.0.113.10/oauth/setup?access=<token>&ca=<sha256>`); typed into
 * the address field, `readOrigin` already reads its origin, and the token is
 * exchanged here at `/api/polaris/ip-access` for the credential, kept in
 * `storage.local` per address and sent as `X-Polaris-Ip-Access` on every request
 * the extension makes to that address (`installIpAccessFetch`). An extension
 * cannot set a Cookie header, which is why the edge also takes the header.
 *
 * The certificate is the browser's to judge: an extension cannot accept one,
 * and nothing here tries. Until the browser trusts the address's certificate
 * the check says it could not reach it, as it does for any such address.
 *
 * The desktop app keeps its own copy (`clients/desktop/src/shared/access-link.ts`):
 * the two are built and shipped apart. Keep them in step.
 */

import { z } from "zod";

import { domainToOffer, IP_ACCESS_HEADER, IP_ACCESS_PATH, ipAccessHeaderFor, isIpv4Host, type AccessLink } from "@/lib/access-link-parse";

export { parseAccessLink } from "@/lib/access-link-parse";

const entriesSchema = z.record(z.string(), z.string().min(1).max(512)).catch({});

/**
 * The credential kept per address, in `storage.local`. Read through the
 * `browser` global rather than WXT's `#imports` so the popup's modules load in
 * the unit tests, which stub `browser` by hand.
 */
const ENTRIES_KEY = "server.ipAccess";

async function readEntries(): Promise<Record<string, string>> {
    try {
        return entriesSchema.parse((await browser.storage.local.get(ENTRIES_KEY))[ENTRIES_KEY] ?? {});
    } catch {
        return {};
    }
}

let held: Record<string, string> = {};
let watching = false;

/**
 * Wrap this context's `fetch` so every request to an address with a kept
 * credential carries it. Installed once by the worker and by each page that
 * asks a server anything (the popup's address check), before they ask.
 */
export async function installIpAccessFetch(): Promise<void> {
    held = await readEntries();
    if (watching) return;
    watching = true;
    browser.storage.onChanged.addListener((changes, area) => {
        const change = changes[ENTRIES_KEY];
        if (area === "local" && change) held = entriesSchema.parse(change.newValue ?? {});
    });
    const plain = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const extra = ipAccessHeaderFor(url, held);
        if (!extra) return plain(input, init);
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        for (const [name, value] of Object.entries(extra)) headers.set(name, value);
        return plain(input, { ...init, headers });
    };
}

const redeemReplySchema = z.object({ credential: z.string().min(1).max(512) });
const domainReplySchema = z.object({ domain: z.string().trim().max(253).nullable() });

/**
 * Exchange the link's token for the credential and keep it. "ok", "refused" (the
 * link expired or was revoked) or "unreachable" (the network, or a certificate
 * the browser does not trust).
 */
export async function redeemAccessLink(link: AccessLink, signal?: AbortSignal): Promise<"ok" | "refused" | "unreachable"> {
    let response: Response;
    try {
        response = await fetch(`${link.origin}${IP_ACCESS_PATH}`, {
            method: "POST",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            // The token itself in the header for this one call: it is what lets the edge pass it.
            headers: { "content-type": "application/json", accept: "application/json", [IP_ACCESS_HEADER]: link.token },
            body: JSON.stringify({ token: link.token }),
            signal
        });
    } catch {
        return "unreachable";
    }
    const reply = redeemReplySchema.safeParse(await response.json().catch(() => null));
    if (!response.ok || !reply.success) return "refused";
    const next = { ...(await readEntries()), [link.origin]: reply.data.credential };
    held = next;
    await browser.storage.local.set({ [ENTRIES_KEY]: next });
    return "ok";
}

/** Whether a credential is kept for this address. */
export function hasIpAccess(origin: string): boolean {
    return Boolean(held[origin]);
}

/**
 * The domain to offer instead of `origin`: asked of the instance with the kept
 * credential, and only for a bare IPv4 address. Null for anything else.
 */
export async function domainOffer(origin: string, signal?: AbortSignal): Promise<string | null> {
    if (!held[origin]) return null;
    let host: string;
    try {
        host = new URL(origin).hostname;
    } catch {
        return null;
    }
    if (!isIpv4Host(host)) return null;
    const response = await fetch(`${origin}${IP_ACCESS_PATH}`, { credentials: "omit", headers: { accept: "application/json" }, signal }).catch(() => null);
    const reply = domainReplySchema.safeParse(response?.ok ? await response.json().catch(() => null) : null);
    return reply.success ? domainToOffer(origin, reply.data.domain) : null;
}

