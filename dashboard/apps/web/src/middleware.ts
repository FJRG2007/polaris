/**
 * Hands every screen and server action its Polaris cookies under their stems,
 * and the page being rendered its own path, as `x-polaris-path`.
 *
 * Over HTTPS the browser holds `__Host-polaris.session_token` and the like
 * (`@polaris/core/host-cookies`); everything on the server reads the stem, so the
 * Cookie header is translated here, before any of it runs. A `__Host-` cookie
 * outranks the same stem under an old name, which is what keeps a cookie tossed
 * in from a sibling domain from shadowing the real one. The few cookies the
 * server believes only under their `__Host-` name (`HELD_AS_SENT`: the browser's
 * mark, the session rotor, the DBSC cookie) are handed on as the browser sent
 * them: stemmed, they read as missing, and the session is asked for its second
 * step again on every screen (docs/bugs/accounts-and-security/BUG-0388).
 *
 * The API is not matched, and must not be: a request through middleware has its
 * body cut at `middlewareClientMaxBodySize`, and uploads go through the API. Its
 * routes translate where they read: `getSession` in lib/session.ts, and
 * `stemmedHeaders` (lib/host-cookies.ts) where one hands its headers to auth.
 * better-auth's own route translates in `handle` (@polaris/auth), which also
 * moves cookies still held under an old name over.
 *
 * Next.js gives a server component no way to read the URL it is rendering, and
 * the session guard needs it to keep a PIN-locked app shut (see
 * `app-lock-service`): a layout persists across navigations inside it, so only
 * a per-request check, made from `requireUser`, sees every screen and every
 * server action (which post to the page they run on). A value the browser
 * sends under that name is overwritten, never trusted.
 *
 * It is also what keeps the developer API's own hostname to the API
 * (`lib/api-host.ts`): on a request the edge stamped as arriving there, only the
 * documented API answers, without a session cookie, and with CORS.
 */

import { NextResponse, type NextRequest } from "next/server";
import {
    cookieStem,
    wireCookies,
    HELD_AS_SENT,
    wireCookieName,
    cookieTransport,
    readWireCookies
} from "@polaris/core/host-cookies";
import {
    BROWSER_MARK_COOKIE,
    BROWSER_MARK_MAX_AGE_S,
    heldBrowserMark,
    newBrowserMark
} from "@/lib/device-sessions/browser-mark";
import { cspNonce, strictCsp } from "@/lib/integrity/csp";
import { API_HOST_HEADER, apiCorsHeaders, apiHostIndex, isApiHostPath } from "@/lib/api-host";
import enAuth from "../messages/en-US/auth.json";
import esAuth from "../messages/es-ES/auth.json";
import {
    ACCESS_LINK_PARAM,
    decidePublicIp,
    gateKey,
    GATE_KEY_HEADER,
    IP_ACCESS_COOKIE,
    IP_ACCESS_HEADER,
    IP_ACCESS_MAX_AGE_S,
    PUBLIC_IP_HEADER,
    PUBLIC_IP_POLICY_STAMP,
    publicIpv4Host,
    readIpAccess,
    refusedLanguage,
    signIpAccess
} from "@/lib/public-ip-access-token";
import { TRAIL_COOKIE, TRAIL_GAP_S, followHop, isPageLoad } from "@/lib/redirect-loop";

const PATH_HEADER = "x-polaris-path";
/** The query of that path, kept apart: readers of the path compare it bare, and
 *  only the sign-in return address needs the rest. Always set, so one sent by
 *  the browser never survives. */
const QUERY_HEADER = "x-polaris-query";

export function middleware(request: NextRequest) {
    if (request.headers.get(API_HOST_HEADER) === "1") return apiHost(request);
    // Stamped by the edge: this arrived on the server's bare public address (lib/public-ip-access-token).
    // Only that path is async, so every other request is answered as before.
    const stamp = request.headers.get(PUBLIC_IP_HEADER);
    // The API under the policy router only: there the rules answer for everything
    // on the address. Under the access-link routers the edge already asked for
    // the credential, and the API is left as it was.
    if (request.nextUrl.pathname.startsWith("/api/")) {
        return stamp === PUBLIC_IP_POLICY_STAMP ? publicIpApiGate(request) : NextResponse.next();
    }
    if (stamp === "1" || stamp === PUBLIC_IP_POLICY_STAMP) return publicIpGate(request, stamp);
    return pass(request);
}

async function publicIpGate(request: NextRequest, stamp: string): Promise<NextResponse> {
    const secret = process.env.POLARIS_AUTH_SECRET;
    const path = request.nextUrl.pathname;
    const onSetup = path === "/oauth/setup" || path.startsWith("/oauth/setup/");
    const accessToken = onSetup ? request.nextUrl.searchParams.get(ACCESS_LINK_PARAM) : null;
    // The header an app sends is the same credential as the cookie a browser holds.
    const credential =
        request.headers.get(IP_ACCESS_HEADER)?.trim() ||
        request.cookies.get(IP_ACCESS_COOKIE)?.value;
    const language = request.headers.get("accept-language");

    if (accessToken) return openAccessLink(request, accessToken, secret, language);

    // The setup link and its cookie are decided here, as before, with no round trip.
    const decision = await decidePublicIp({
        path,
        token: request.nextUrl.searchParams.get("token"),
        setupToken: process.env.POLARIS_SETUP_TOKEN,
        cookie: credential,
        secret
    });
    if (decision === "grant" && secret)
        return withAccessCookie(pass(request), await signIpAccess(secret));
    if (decision === "pass") return pass(request);
    // Nothing the server could let in: refused without asking it, which is every
    // scan of the address under the access-link policy.
    if (stamp !== PUBLIC_IP_POLICY_STAMP && !credential) return publicIpRefused(language);
    // A credential this server did not sign is refused here too, so a stream of
    // made-up values never turns into a stream of questions to the database.
    const held = await readIpAccess(secret, credential);
    if (stamp !== PUBLIC_IP_POLICY_STAMP && !held) return publicIpRefused(language);

    // An access link's credential (which may have been revoked) or the policy
    // (open, or by rules): the server decides, where the database is.
    const verdict = await askGate(secret, {
        credential: held ? (credential ?? null) : null,
        accessToken: null,
        ip: forwardedIp(request.headers),
        userAgent: request.headers.get("user-agent")?.trim() || undefined
    });
    return verdict?.action === "pass" ? pass(request) : publicIpRefused(language);
}

/**
 * An API request on the public address under an open or rules policy: the same
 * decision as a page - a credential, or the policy - so a client the rules
 * refuse gets nothing from this address, the API included. Refused as JSON, and
 * otherwise passed on untouched (the API translates its own cookies).
 * `/api/polaris/ip-access` stays reachable: it is how an app with an access link
 * gets its credential, and it checks the link itself.
 */
async function publicIpApiGate(request: NextRequest): Promise<NextResponse> {
    if (request.nextUrl.pathname === "/api/polaris/ip-access") return NextResponse.next();
    const secret = process.env.POLARIS_AUTH_SECRET;
    const credential =
        request.headers.get(IP_ACCESS_HEADER)?.trim() ||
        request.cookies.get(IP_ACCESS_COOKIE)?.value;
    const held = await readIpAccess(secret, credential);
    if (held?.kind === "setup") return NextResponse.next();
    const verdict = await askGate(secret, {
        credential: held ? (credential ?? null) : null,
        accessToken: null,
        ip: forwardedIp(request.headers),
        userAgent: request.headers.get("user-agent")?.trim() || undefined
    });
    if (verdict?.action === "pass") return NextResponse.next();
    return NextResponse.json(
        { error: "Not found" },
        { status: 403, headers: { "cache-control": "no-store" } }
    );
}

/** An administrator's access link: exchanged for the cookie, then on to the dashboard. */
async function openAccessLink(
    request: NextRequest,
    token: string,
    secret: string | undefined,
    language: string | null
): Promise<NextResponse> {
    const verdict = await askGate(secret, {
        credential: null,
        accessToken: token,
        ip: undefined,
        userAgent: undefined
    });
    const host = publicIpv4Host(request.headers.get("host"));
    if (verdict?.action !== "grant" || !host) return publicIpRefused(language, "linkInvalid");
    // Absolute and https: behind the edge the request itself reads as plain http.
    const response = NextResponse.redirect(new URL("/", `https://${host}`), 303);
    response.headers.set("cache-control", "no-store");
    return withAccessCookie(response, verdict.credential);
}

function withAccessCookie(response: NextResponse, value: string): NextResponse {
    response.cookies.set(IP_ACCESS_COOKIE, value, {
        httpOnly: true,
        // The edge only lets the public address through on https (:80 redirects).
        secure: true,
        sameSite: "lax",
        path: "/",
        maxAge: IP_ACCESS_MAX_AGE_S
    });
    return response;
}

/** The client address as the edge forwarded it (`originIp` in @polaris/core, kept out of this runtime). */
function forwardedIp(headers: Headers): string | undefined {
    return (
        headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
        headers.get("x-real-ip")?.trim() ||
        undefined
    );
}

type GateVerdict =
    { action: "pass" } | { action: "grant"; credential: string } | { action: "refuse" };

/** Answers reused briefly, so a page and its requests ask once. Never a link's exchange. */
const GATE_MEMORY_MS = 30_000;
const GATE_MEMORY_MAX = 1_000;
const gateMemory = new Map<string, { verdict: GateVerdict; until: number }>();

/**
 * Ask the server's decision route (`app/api/internal/public-ip-gate`) over the
 * loopback - never back out through the edge, which is where this came from.
 * Any failure refuses: a gate that cannot ask stays shut.
 */
async function askGate(
    secret: string | undefined,
    body: {
        credential: string | null;
        accessToken: string | null;
        ip: string | undefined;
        userAgent: string | undefined;
    }
): Promise<GateVerdict | null> {
    if (!secret) return null;
    const key = body.accessToken
        ? null
        : `${body.credential ?? ""}\n${body.ip ?? ""}\n${body.userAgent ?? ""}`;
    const held = key ? gateMemory.get(key) : undefined;
    if (held && held.until > Date.now()) return held.verdict;
    try {
        const response = await fetch(
            `http://127.0.0.1:${process.env.PORT || "3000"}/api/internal/public-ip-gate`,
            {
                method: "POST",
                headers: {
                    "content-type": "application/json",
                    [GATE_KEY_HEADER]: await gateKey(secret)
                },
                body: JSON.stringify(body),
                cache: "no-store",
                signal: AbortSignal.timeout(5_000)
            }
        );
        if (!response.ok) return null;
        const verdict = (await response.json()) as GateVerdict | null;
        if (
            verdict?.action !== "pass" &&
            verdict?.action !== "grant" &&
            verdict?.action !== "refuse"
        )
            return null;
        if (key) {
            if (gateMemory.size >= GATE_MEMORY_MAX) gateMemory.clear();
            gateMemory.set(key, { verdict, until: Date.now() + GATE_MEMORY_MS });
        }
        return verdict;
    } catch {
        return null;
    }
}
function pass(request: NextRequest): NextResponse {
    const hop = pageHop(request);
    if (hop?.loop) return redirectLoop(request);
    const headers = new Headers(request.headers);
    const read = readWireCookies(request.headers.get("cookie"));
    const transport = cookieTransport(
        request.headers,
        /^(1|true)$/i.test(process.env.POLARIS_SECURE_COOKIES ?? ""),
        request.url
    );
    // The browser's mark (lib/device-sessions/browser-mark): minted on the first
    // screen a browser loads without one under a name only this host can set,
    // and handed to this request as well, so the session guard records it on
    // the very request that set it. It is handed on under that same name, which
    // is the only one `heldBrowserMark` believes.
    const held = heldBrowserMark(request.headers.get("cookie"), transport);
    const mark = held ?? newBrowserMark();
    const minted = held ? null : mark;
    headers.set(
        "cookie",
        forwardedCookies(
            read.header,
            request.headers.get("cookie"),
            wireCookieName(BROWSER_MARK_COOKIE, transport),
            mark
        )
    );
    headers.set(PATH_HEADER, request.nextUrl.pathname);
    headers.set(QUERY_HEADER, request.nextUrl.search);
    // The strict script policy, report-only (lib/integrity/csp). On the request
    // too, which is where Next.js reads the nonce it puts on its own scripts.
    const policy = strictCsp(cspNonce());
    headers.set("content-security-policy-report-only", policy);
    const response = NextResponse.next({ request: { headers } });
    response.headers.set("Content-Security-Policy-Report-Only", policy);
    if (hop) {
        // Readable by the page, which clears it once it has rendered.
        response.cookies.set(TRAIL_COOKIE, hop.cookie, {
            sameSite: "lax",
            path: "/",
            maxAge: TRAIL_GAP_S
        });
    }
    if (minted) {
        const cookie = {
            name: BROWSER_MARK_COOKIE,
            value: minted,
            options: {
                httpOnly: true,
                sameSite: "lax" as const,
                path: "/",
                maxAge: BROWSER_MARK_MAX_AGE_S
            }
        };
        for (const wire of wireCookies(cookie, transport))
            response.cookies.set(wire.name, wire.value, wire.options);
    }
    return response;
}

const FILE_PATHS = /^\/(cli\/|c\/[^/]+\/files\/|p\/[^/]+\/raw$)/;

/** This page load against the loop breaker (lib/redirect-loop), or null when it
 *  is not one: a script's request, or a browser fetching ahead. */
function pageHop(request: NextRequest): { loop: boolean; cookie: string } | null {
    const headers = request.headers;
    const ahead = `${headers.get("sec-purpose") ?? ""}${headers.get("purpose") ?? ""}`;
    if (request.method !== "GET" || ahead.includes("prefetch") || !isPageLoad(headers))
        return null;
    const { pathname, search } = request.nextUrl;
    // A file handed over by its own address renders nothing, however often it is
    // asked for, and is no chain.
    if (FILE_PATHS.test(pathname)) return null;
    return followHop(
        request.cookies.get(TRAIL_COOKIE)?.value,
        `${pathname}${search}`,
        Date.now()
    );
}

/** A Cookie header's parts, each with the stem of its name ("" for a part with no name). */
function cookieParts(header: string | null): { part: string; stem: string }[] {
    return (header ?? "")
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part !== "")
        .map((part) => {
            const eq = part.indexOf("=");
            return { part, stem: eq > 0 ? cookieStem(part.slice(0, eq).trim()) : "" };
        });
}

/**
 * The Cookie header the server is handed: every Polaris cookie under its stem,
 * except the ones it believes only under their prefixed name (`HELD_AS_SENT`:
 * the session rotor and the DBSC cookie), which go on exactly as the browser
 * sent them; and the browser's mark, replaced by this one under this name.
 */
function forwardedCookies(
    stemmed: string | null,
    sent: string | null,
    markName: string,
    mark: string
): string {
    const others = cookieParts(stemmed).filter(({ stem }) => !HELD_AS_SENT.has(stem));
    const held = cookieParts(sent).filter(
        ({ stem }) => stem !== BROWSER_MARK_COOKIE && HELD_AS_SENT.has(stem)
    );
    return [...others, ...held]
        .map(({ part }) => part)
        .concat(`${markName}=${mark}`)
        .join("; ");
}

/** A message from the auth catalog in the browser's own first choice of the two
 *  shipped: there is no account to read a language from. */
function reader(acceptLanguage: string | null) {
    const spanish = refusedLanguage(acceptLanguage) === "es";
    const catalog: unknown = spanish ? esAuth : enAuth;
    const read = (key: string) =>
        String(
            key
                .split(".")
                .reduce<unknown>(
                    (node, part) => (node as Record<string, unknown> | undefined)?.[part],
                    catalog
                ) ?? ""
        );
    return { lang: spanish ? "es" : "en", read };
}

const escapeHtml = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A screen with no app shell and no script, answered by the middleware itself. */
function plainPage(
    status: number,
    lang: string,
    title: string,
    body: string,
    links: readonly { href: string; label: string }[] = []
): NextResponse {
    const buttons = links
        .map(
            (link) =>
                `<a href="${escapeHtml(link.href)}" style="display:inline-block;margin:0 .5rem .5rem 0;padding:.5rem 1rem;border:1px solid currentColor;border-radius:.5rem;color:inherit;text-decoration:none">${escapeHtml(link.label)}</a>`
        )
        .join("");
    const html =
        `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)}</title></head>` +
        `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5;overflow-wrap:anywhere">` +
        `<h1 style="font-size:1.25rem">${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>${buttons}</body></html>`;
    return new NextResponse(html, {
        status,
        headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            vary: "Accept-Language"
        }
    });
}

/**
 * The public address without access: no credential, an access link that expired
 * or was revoked, or rules that do not let this client in. The whole point is
 * that a scan of the address learns nothing about what is here. The person who
 * installed Polaris has the link that opens it.
 */
function publicIpRefused(
    acceptLanguage: string | null,
    variant: "default" | "linkInvalid" = "default"
): NextResponse {
    const { lang, read } = reader(acceptLanguage);
    return variant === "linkInvalid"
        ? plainPage(403, lang, read("publicIpRefused.linkTitle"), read("publicIpRefused.linkBody"))
        : plainPage(403, lang, read("publicIpRefused.title"), read("publicIpRefused.body"));
}

/** A chain of redirects, cut: what happened, and a way out of it either way. */
function redirectLoop(request: NextRequest): NextResponse {
    const { lang, read } = reader(request.headers.get("accept-language"));
    const { pathname, search } = request.nextUrl;
    console.warn(`polaris: cut a redirect loop at ${pathname}`);
    const response = plainPage(
        508,
        lang,
        read("redirectLoop.title"),
        read("redirectLoop.body"),
        [
            // Clears the session cookies, the usual thing a loop is made of.
            { href: "/oauth/reset", label: read("redirectLoop.signIn") },
            // A path of this origin, never read as another host's.
            { href: `/${pathname.replace(/^\/+/, "")}${search}`, label: read("redirectLoop.retry") }
        ]
    );
    response.cookies.delete(TRAIL_COOKIE);
    return response;
}

/**
 * A request on the API hostname. The root names the apps; anything else outside
 * the documented API is a JSON 404, the screens included; a preflight is answered here; and the cookie header
 * is removed before the route runs, so a session can never be what authenticates
 * a call on this host - only the key in its Authorization header can.
 */
function apiHost(request: NextRequest): NextResponse {
    const cors = apiCorsHeaders(request.headers.get("access-control-request-headers"));
    const { pathname } = request.nextUrl;
    if (pathname === "/" && (request.method === "GET" || request.method === "HEAD"))
        return NextResponse.json(apiHostIndex(), { headers: cors });
    if (!isApiHostPath(pathname)) {
        return NextResponse.json({ error: "Not found" }, { status: 404, headers: cors });
    }
    if (request.method === "OPTIONS") return new NextResponse(null, { status: 204, headers: cors });
    const headers = new Headers(request.headers);
    headers.delete("cookie");
    const response = NextResponse.next({ request: { headers } });
    for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
    return response;
}

export const config = {
    matcher: [
        // Everything but the API and the build's own files. A path with a dot in
        // it is still matched: an app's screen can end in a file name (Drive),
        // and one left unmatched would carry no path, and no lock.
        "/((?!api/|_next/).*)",
        // Everything at all on the API hostname, so nothing there - not the API
        // routes, not the build's files - is served without the check above.
        // `x-polaris-api-host` is API_HOST_HEADER; a matcher must be a literal.
        { source: "/:path*", has: [{ type: "header", key: "x-polaris-api-host", value: "1" }] },
        // The API on the public address under an open or rules policy, which the
        // rules answer for too (lib/public-ip-edge). `x-polaris-public-ip` is
        // PUBLIC_IP_HEADER and `policy` PUBLIC_IP_POLICY_STAMP. A request through
        // middleware has its body capped at `middlewareClientMaxBodySize`, which is
        // the price of that, and only there.
        {
            source: "/api/:path*",
            has: [{ type: "header", key: "x-polaris-public-ip", value: "policy" }]
        }
    ]
};
