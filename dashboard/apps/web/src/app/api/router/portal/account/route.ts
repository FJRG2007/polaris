/**
 * Signing in at a captive portal with an account of this Polaris, on Polaris's
 * own HTTPS address: the only place a password or a second factor is asked for.
 * The link comes from the guest page with a signed ticket naming the network and
 * the device; what goes back is a one-use grant (lib/router/portal/tokens.ts).
 *
 * Signing in is the dashboard's own sign-in screen, with every way it offers
 * (password, passkey, a second factor, single sign-on): a visitor with no
 * session is sent there and comes back here, where the account only confirms.
 * Plain HTTP, and any hostname that is not the dashboard's, answers 404.
 */

import { NextResponse } from "next/server";
import { guardedUser } from "@/lib/session";
import { dashboardHosts } from "@/lib/domain-edge";
import { rateLimit } from "@/lib/rate-limit-service";
import { attemptLimits } from "@/lib/router/portal/vouchers";
import { signInHref } from "@/lib/safe-redirect";
import { accountSubmitSchema } from "@/lib/router/portal/schema";
import { edgeSource } from "@/lib/router/equipment/inform/source";
import { SIGN_IN_PATH } from "@/lib/router/portal/hotspot";
import {
    grantReturn,
    PortalRefusal,
    portalView,
    readTicket
} from "@/lib/router/portal/service";
import {
    portalLanguage,
    renderExpiredPage,
    renderReturnPage,
    renderSignInPage,
    type PortalLanguage,
    type PortalProblem
} from "@/lib/router/portal/pages";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEADERS = {
    "cache-control": "no-store",
    "content-type": "text/html; charset=utf-8",
    "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    "x-frame-options": "DENY",
    // Not "no-referrer": that would blank the Origin the form post is checked by.
    "referrer-policy": "same-origin"
};

const notFound = () =>
    new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });
const html = (body: string, status = 200) => new NextResponse(body, { status, headers: HEADERS });

/** The dashboard's public hostname this arrived on over HTTPS, or null. */
async function secureHost(headers: Headers): Promise<string | null> {
    if (headers.get("x-forwarded-proto")?.split(",")[0]?.trim() !== "https") return null;
    const host = (headers.get("host") ?? "").toLowerCase().replace(/:443$/, "");
    return (await dashboardHosts()).includes(host) ? host : null;
}

/** What a ticket opens: the network it names, or null when it no longer does. */
async function opened(token: string) {
    const ticket = await readTicket(token);
    const view = ticket ? await portalView(ticket.r, ticket.n) : null;
    return ticket && view ? { ticket, view } : null;
}

const back = async (language: PortalLanguage, to: Promise<string>) =>
    html(renderReturnPage(language, await to));

export async function GET(request: Request): Promise<Response> {
    if (!(await secureHost(request.headers))) return notFound();
    const language = portalLanguage(request.headers.get("accept-language"));
    const token = (new URL(request.url).searchParams.get("t") ?? "").slice(0, 3000);
    const open = await opened(token);
    if (!open) return html(renderExpiredPage(language), 400);
    const user = await guardedUser({ touch: false });
    // No session, or one viewing as somebody else: the real sign-in, then back here.
    if (!user || user.viewingAs)
        return new NextResponse(null, {
            status: 303,
            headers: {
                "cache-control": "no-store",
                // Relative: behind the edge, the request's own URL names an inner address.
                location: signInHref(`${SIGN_IN_PATH}?t=${encodeURIComponent(token)}`)
            }
        });
    const { name, config } = open.view;
    // One button, nothing to type: a link somebody else made for their own device
    // must not spend this account's session just by being opened.
    return html(
        renderSignInPage({ language, name, config, ticket: token, problem: null, signedIn: user.name })
    );
}

export async function POST(request: Request): Promise<Response> {
    const host = await secureHost(request.headers);
    if (!host || request.headers.get("origin") !== `https://${host}`) return notFound();
    const language = portalLanguage(request.headers.get("accept-language"));
    const form: Record<string, string> = {};
    for (const [key, value] of await request.formData().catch(() => new FormData()))
        if (typeof value === "string") form[key] = value.slice(0, 4000);
    const token = form.ticket ?? "";
    const open = await opened(token);
    if (!open) return html(renderExpiredPage(language), 400);
    const { ticket, view } = open;

    const user = await guardedUser();
    if (!user || user.viewingAs) return html(renderExpiredPage(language), 400);
    const page = (problem: PortalProblem, status: number) =>
        html(
            renderSignInPage({
                language,
                name: view.name,
                config: view.config,
                ticket: token,
                problem,
                signedIn: user.name
            }),
            status
        );

    const source = edgeSource(request.headers) ?? "unknown";
    for (const limit of attemptLimits("account", source, ticket))
        if (!(await rateLimit(limit.key, limit.limit, limit.windowMs)).ok) return page("limited", 429);

    const parsed = accountSubmitSchema.safeParse(form);
    if (!parsed.success) return page("account", 400);
    try {
        if (view.config.terms !== "" && parsed.data.accept !== "on") return page("terms", 400);
        return await back(language, grantReturn(ticket, user.id));
    } catch (error) {
        if (error instanceof PortalRefusal) {
            if (error.code === "gone" || error.code === "mode") return notFound();
            return page(
                error.code,
                error.code === "router" ? 503 : error.code === "limited" ? 429 : 400
            );
        }
        console.error("polaris: the portal sign-in page could not answer:", error);
        return page("router", 500);
    }
}
