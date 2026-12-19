/**
 * The captive portal's login page and what it posts. The edge carries
 * `/guest-portal` on port 80 here (lib/router/portal/edge.ts). No account and no
 * session: the guest has neither. Every input is validated before use, the source
 * must be a private address as the edge saw it, and attempts are rate limited per
 * address and per network. A network with no portal answers 404.
 */

import { NextResponse } from "next/server";
import { isPrivateIp } from "@polaris/core";
import { rateLimit } from "@/lib/rate-limit-service";
import { edgeSource } from "@/lib/router/equipment/inform/source";
import {
    portalLanguage,
    renderPortalPage,
    type PortalProblem
} from "@/lib/router/portal/pages";
import { normalizeDestination, normalizeMac, portalSubmitSchema, refSchema } from "@/lib/router/portal/schema";
import {
    PortalRefusal,
    portalView,
    redeemVoucher,
    registerGuest,
    sweepPortals
} from "@/lib/router/portal/service";
import { attemptLimits } from "@/lib/router/portal/vouchers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEADERS = {
    "cache-control": "no-store",
    "content-type": "text/html; charset=utf-8",
    "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer"
};

/** The address the edge saw, when it is a private one: a guest on a network behind the router. */
function guestSource(headers: Headers): string | null {
    const seen = edgeSource(headers);
    return seen && isPrivateIp(seen) ? seen : null;
}

const notFound = () => new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });

export async function GET(request: Request): Promise<Response> {
    if (!guestSource(request.headers)) return notFound();
    const query = new URL(request.url).searchParams;
    const ref = refSchema.safeParse({ r: query.get("r"), n: query.get("n") });
    if (!ref.success) return notFound();
    const view = await portalView(ref.data.r, ref.data.n);
    if (!view) return notFound();
    void sweepPortals().catch(() => undefined);
    return new NextResponse(
        renderPortalPage({
            language: portalLanguage(request.headers.get("accept-language")),
            name: view.name,
            config: view.config,
            ref: ref.data,
            mac: normalizeMac(query.get("mac") ?? ""),
            dst: normalizeDestination(query.get("dst") ?? ""),
            problem: query.get("e") === "1" ? "refused" : null
        }),
        { headers: HEADERS }
    );
}

function fields(form: FormData): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of form.entries()) if (typeof value === "string") out[key] = value.slice(0, 4000);
    return out;
}

export async function POST(request: Request): Promise<Response> {
    const source = guestSource(request.headers);
    if (!source) return notFound();
    const language = portalLanguage(request.headers.get("accept-language"));
    const form = fields(await request.formData().catch(() => new FormData()));
    const ref = refSchema.safeParse(form);
    if (!ref.success) return notFound();
    const view = await portalView(ref.data.r, ref.data.n);
    if (!view) return notFound();

    const page = (problem: PortalProblem, status: number) =>
        new NextResponse(
            renderPortalPage({
                language,
                name: view.name,
                config: view.config,
                ref: ref.data,
                mac: normalizeMac(form.mac ?? ""),
                dst: normalizeDestination(form.dst ?? ""),
                problem,
                typed: { name: form.name ?? "", contact: form.contact ?? "" }
            }),
            { status, headers: HEADERS }
        );

    const action = form.action === "register" ? "register" : "voucher";
    for (const limit of attemptLimits(action, source, ref.data))
        if (!(await rateLimit(limit.key, limit.limit, limit.windowMs)).ok) return page("limited", 429);

    const parsed = portalSubmitSchema.safeParse(form);
    if (!parsed.success) return page(action === "voucher" ? "badCode" : "form", 400);
    try {
        const to =
            parsed.data.action === "voucher"
                ? await redeemVoucher(parsed.data)
                : await registerGuest(parsed.data);
        return new NextResponse(null, { status: 303, headers: { ...HEADERS, location: to } });
    } catch (error) {
        if (error instanceof PortalRefusal) {
            if (error.code === "gone" || error.code === "mode") return notFound();
            return page(error.code === "badCode" ? "badCode" : error.code, error.code === "router" ? 503 : 400);
        }
        console.error("polaris: the captive portal could not answer:", error);
        return page("router", 500);
    }
}
