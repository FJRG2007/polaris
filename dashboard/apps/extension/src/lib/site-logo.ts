/**
 * A website's logo, for the popup's list, from the Polaris the extension is on.
 *
 * The same service every Polaris screen draws a site's logo from
 * (`/api/site-logo/<site>`): Polaris fetches it, so the site never sees this
 * browser and no icon service sees the vault's list. Asked by the worker with
 * the account key it already holds, because an `<img>` in the popup cannot send
 * one and the popup has no session cookie to send instead.
 *
 * What comes back is a `data:` URL the popup can draw without a second request,
 * or null for "draw letters". Answers are kept for the worker's life, missing
 * ones included, so a list opened twenty times is one request per site.
 */

/** Long enough for a server behind a tunnel, short enough that a row is not
 *  left waiting on a site that will not answer. */
const TIMEOUT_MS = 8_000;

/** Sites remembered at once. A vault of a few hundred logins fits; past it the
 *  oldest answer is asked again. */
const KEEP = 500;

/** The biggest logo kept. A favicon is a few kilobytes; anything near this is
 *  not one worth holding in memory for a 28-pixel square. */
const MAX_BYTES = 256 * 1024;

/** Settled answers by `origin|host`. A failed request is not kept, so a server
 *  that was briefly unreachable is asked again on the next open. */
const held = new Map<string, string | null>();

/** Questions in flight, so a site listed twice is asked once. */
const asking = new Map<string, Promise<string | null>>();

export interface SiteLogoDeps {
    readonly fetch: typeof fetch;
}

/** Forget every answer. For a sign-out or a switch to another server, and tests. */
export function forgetSiteLogos(): void {
    held.clear();
    asking.clear();
}

/** A host the server could fetch a logo for: a dotted name, not an address. */
export function askableHost(host: string | null): host is string {
    if (!host) return false;
    const name = host.trim().toLowerCase();
    if (!name.includes(".") || name.includes(":") || name.startsWith("[")) return false;
    return !/^[\d.]+$/.test(name);
}

export async function siteLogo(
    origin: string,
    key: string,
    host: string,
    deps: SiteLogoDeps = { fetch }
): Promise<string | null> {
    const name = host.trim().toLowerCase();
    if (!askableHost(name)) return null;
    const id = `${origin}|${name}`;
    if (held.has(id)) return held.get(id) ?? null;
    const pending = asking.get(id);
    if (pending) return pending;

    const question = ask(origin, key, name, deps)
        .then((answer) => {
            if (answer !== undefined) keep(id, answer);
            return answer ?? null;
        })
        .finally(() => asking.delete(id));
    asking.set(id, question);
    return question;
}

/** The logo, null when the site has none, undefined when the answer should not
 *  be kept (the server busy, unreachable or refusing this key). */
async function ask(
    origin: string,
    key: string,
    host: string,
    deps: SiteLogoDeps
): Promise<string | null | undefined> {
    try {
        const reply = await deps.fetch(`${origin}/api/site-logo/${encodeURIComponent(host)}`, {
            signal: AbortSignal.timeout(TIMEOUT_MS),
            headers: { authorization: `Bearer ${key}` },
            credentials: "omit"
        });
        if (reply.status === 404) return null;
        if (!reply.ok) return undefined;
        const type = (reply.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
        if (!type.startsWith("image/")) return null;
        const bytes = new Uint8Array(await reply.arrayBuffer());
        if (bytes.length === 0 || bytes.length > MAX_BYTES) return null;
        return `data:${type};base64,${base64(bytes)}`;
    } catch {
        return undefined;
    }
}

function keep(id: string, answer: string | null): void {
    held.delete(id);
    held.set(id, answer);
    if (held.size > KEEP) {
        const oldest = held.keys().next().value;
        if (oldest !== undefined) held.delete(oldest);
    }
}

function base64(bytes: Uint8Array): string {
    let text = "";
    for (let at = 0; at < bytes.length; at += 0x8000) {
        text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    }
    return btoa(text);
}
