/**
 * The captive portal's login page and what it posts. The edge carries
 * `/guest-portal` on port 80 here (lib/router/portal/edge.ts). No account and no
 * session: the guest has neither. Every input is validated before use, the source
 * must be a private address as the edge saw it, and attempts are rate limited per
 * address and per network. A network with no portal answers 404.
 */

import { NextResponse } from "next/server";
import type { z } from "zod";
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
    admitGrant,
    PortalRefusal,
    portalView,
    redeemVoucher,
    registerGuest,
    rememberedEntry,
    signInLink,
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
    const source = guestSource(request.headers);
    if (!source) return notFound();
    const query = new URL(request.url).searchParams;
    const ref = refSchema.safeParse({ r: query.get("r"), n: query.get("n") });
    if (!ref.success) return notFound();
    const view = await portalView(ref.data.r, ref.data.n);
    if (!view) return notFound();
    void sweepPortals().catch(() => undefined);
    const mac = normalizeMac(query.get("mac") ?? "");
    const dst = normalizeDestination(query.get("dst") ?? "");
    const redirect = (to: string) =>
        new NextResponse(null, { status: 303, headers: { ...HEADERS, location: to } });
    const show = async (problem: PortalProblem, status: number) =>
        new NextResponse(
            renderPortalPage({
                language: portalLanguage(request.headers.get("accept-language")),
                name: view.name,
                config: view.config,
                ref: ref.data,
                mac,
                dst,
                problem,
                signInUrl: await signInLink(ref.data, { address: source, dst })
            }),
            { status, headers: HEADERS }
        );
    // Back from the HTTPS sign-in page.
    const grant = query.get("g");
    if (grant) {
        try {
            return redirect(await admitGrant(ref.data, grant.slice(0, 4000), source));
        } catch (error) {
            const code = error instanceof PortalRefusal ? error.code : "router";
            if (!(error instanceof PortalRefusal))
                console.error("polaris: the captive portal could not answer:", error);
            if (code === "gone" || code === "mode") return notFound();
            if (code === "invite") return show("invite", 403);
            return code === "router" ? show("router", 503) : show("expired", 400);
        }
    }
    // The router came back with an error: show the page, or the two would loop.
    const failed = query.get("e") === "1";
    const to = failed ? null : await rememberedEntry(ref.data, { mac, address: source, dst });
    if (to) return redirect(to);
    return show(failed ? "refused" : null, 200);
}

function fields(form: FormData): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of form.entries()) if (typeof value === "string") out[key] = value.slice(0, 4000);
    return out;
}

/** Which field of the registration was wrong, so the page can say which. */
function formProblem(error: z.ZodError): PortalProblem {
    const fields = new Set(error.issues.map((issue) => String(issue.path[0] ?? "")));
    if (fields.has("name")) return "name";
    if (fields.has("contact")) return "contact";
    // Neither field: a hidden one of the page itself. Logged by name, never by value.
    console.warn(`polaris: a captive portal registration was refused on ${[...fields].join(", ") || "its shape"}`);
    return "form";
}

export async function POST(request: Request): Promise<Response> {
    const source = guestSource(request.headers);
    if (!source) return notFound();
    const language = portalLanguage(request.headers.get("accept-language"));
    const form = fields(await request.formData().catch(() => new FormData()));
    const ref = refSchema.safeParse(form);
    if (!ref.success) return notFound();
    // A password or a second factor is never taken over the guest network.
    const action = form.action;
    if (action !== "register" && action !== "voucher") return notFound();
    const view = await portalView(ref.data.r, ref.data.n);
    if (!view) return notFound();

    const dst = normalizeDestination(form.dst ?? "");
    const page = async (problem: PortalProblem, status: number) =>
        new NextResponse(
            renderPortalPage({
                language,
                name: view.name,
                config: view.config,
                ref: ref.data,
                mac: normalizeMac(form.mac ?? ""),
                dst,
                problem,
                typed: { name: form.name ?? "", contact: form.contact ?? "" },
                signInUrl: await signInLink(ref.data, { address: source, dst })
            }),
            { status, headers: HEADERS }
        );

    for (const limit of attemptLimits(action, source, ref.data))
        if (!(await rateLimit(limit.key, limit.limit, limit.windowMs)).ok) return page("limited", 429);

    const parsed = portalSubmitSchema.safeParse(form);
    if (!parsed.success) return page(action === "voucher" ? "badCode" : formProblem(parsed.error), 400);
    try {
        const data = parsed.data;
        const to =
            data.action === "voucher"
                ? await redeemVoucher(data, new Date(), source)
                : await registerGuest(data, new Date(), source);
        return new NextResponse(null, { status: 303, headers: { ...HEADERS, location: to } });
    } catch (error) {
        if (error instanceof PortalRefusal) {
            if (error.code === "gone" || error.code === "mode") return notFound();
            return page(
                error.code,
                error.code === "router" ? 503 : error.code === "limited" ? 429 : 400
            );
        }
        console.error("polaris: the captive portal could not answer:", error);
        return page("router", 500);
    }
}
