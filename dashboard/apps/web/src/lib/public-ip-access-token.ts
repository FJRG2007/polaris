/**
 * Reaching the dashboard on this server's public IPv4 address, before it has a
 * domain - a VPS whose `polaris.local` is on nobody's network.
 *
 * The edge refuses a bare public address (`polaris-web-ip`, behind the LAN
 * allow list), so that anything walking the IPv4 space finds no login form.
 * Two narrow routers let a public address through (docker-compose.yml,
 * `polaris-web-ip-open`): the first-run setup page with the build's own files,
 * and any request carrying the access cookie this module signs. Both stamp the
 * request with `PUBLIC_IP_HEADER`, and the middleware lets a stamped request
 * past only with a cookie that verifies, except on the setup page, which still
 * asks for the setup token itself.
 *
 * The cookie is handed out by the setup link the installer prints - the token
 * in it is what proves the reader holds the terminal that installed Polaris -
 * the way Portainer and Coolify open their first screen on the server's own
 * address, but with the token in front of it. Once the dashboard has a domain
 * the edge closes the public address again unless an administrator keeps it
 * (`renderDashboardConfig`, Admin > Domains).
 *
 * Edge-safe: Web Crypto only, no Node modules, so the middleware can verify.
 */

/** Set by the edge on a request to a bare public address. Never trusted for
 *  anything but refusing more: a browser that sends it only locks itself out. */
export const PUBLIC_IP_HEADER = "x-polaris-public-ip";

/** The access cookie; its name is also matched by the edge router. */
export const IP_ACCESS_COOKIE = "polaris.ip_access";

/** How long one browser keeps public-address access before it needs the link again. */
export const IP_ACCESS_MAX_AGE_S = 400 * 24 * 60 * 60;

const VERSION = "v1";
const encoder = new TextEncoder();

function base64url(bytes: ArrayBuffer): string {
    let binary = "";
    for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function mac(secret: string, payload: string): Promise<string> {
    const key = await crypto.subtle.importKey("raw", encoder.encode(`ip-access:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return base64url(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
}

/** Equal-length strings compared without an early exit. */
export function sameText(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let index = 0; index < a.length; index++) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
    return diff === 0;
}

/** A cookie value granting public-address access from `now`. */
export async function signIpAccess(secret: string, now = Date.now()): Promise<string> {
    const payload = `${VERSION}.${now}`;
    return `${payload}.${await mac(secret, payload)}`;
}

/** Whether `value` is a cookie this server signed, not older than the maximum age. */
export async function verifyIpAccess(secret: string | undefined, value: string | undefined, now = Date.now()): Promise<boolean> {
    if (!secret || !value) return false;
    const match = /^(v1)\.(\d{1,15})\.([A-Za-z0-9_-]{43})$/.exec(value);
    if (!match) return false;
    const issued = Number(match[2]);
    if (issued > now + 60_000 || now - issued > IP_ACCESS_MAX_AGE_S * 1000) return false;
    return sameText(match[3]!, await mac(secret, `${match[1]}.${match[2]}`));
}

/** The bare public IPv4 address a Host header names, or null for a name, a private address or a malformed one. */
export function publicIpv4Host(host: string | null | undefined): string | null {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d{1,5})?$/.exec((host ?? "").trim());
    if (!match) return null;
    const [a, b] = [Number(match[1]), Number(match[2])];
    if ([a, b, Number(match[3]), Number(match[4])].some((octet) => octet > 255)) return null;
    const isPrivate =
        a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    return isPrivate ? null : (host ?? "").trim();
}

/**
 * What the middleware does with a request the edge stamped as arriving on the
 * public address: let it through, let it through and hand out the cookie (the
 * setup link, with the right token), or refuse it.
 */
export type PublicIpDecision = "pass" | "grant" | "refuse";

export async function decidePublicIp(input: {
    readonly path: string;
    readonly token: string | null;
    readonly setupToken: string | undefined;
    readonly cookie: string | undefined;
    readonly secret: string | undefined;
    readonly now?: number;
}): Promise<PublicIpDecision> {
    if (await verifyIpAccess(input.secret, input.cookie, input.now)) return "pass";
    if (input.path !== "/oauth/setup" && !input.path.startsWith("/oauth/setup/")) return "refuse";
    // The setup page asks for the token itself; the cookie comes with the link that carries it.
    if (input.token && input.setupToken && input.secret && sameText(input.token, input.setupToken)) return "grant";
    return "pass";
}

/** "es" or "en", whichever the header ranks first; English when it names neither. */
export function refusedLanguage(header: string | null): "es" | "en" {
    const ranked = (header ?? "")
        .split(",")
        .map((part) => {
            const [tag, ...params] = part.trim().toLowerCase().split(";");
            const q = Number(params.find((param) => param.trim().startsWith("q="))?.trim().slice(2) ?? "1");
            return { primary: (tag ?? "").split("-")[0], q: Number.isFinite(q) ? q : 0 };
        })
        .filter((entry) => (entry.primary === "es" || entry.primary === "en") && entry.q > 0)
        .sort((a, b) => b.q - a.q);
    return ranked[0]?.primary === "es" ? "es" : "en";
}
