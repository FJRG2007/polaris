/**
 * The OPAQUE password proof of the guest portal (the same client the dashboard
 * sign-in runs). It ends in a grant for one device or in the second factor,
 * never in a session or a cookie.
 */

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { attemptLimits } from "@/lib/router/portal/vouchers";
import { portalProofSchema } from "@/lib/router/portal/schema";
import { SIGN_IN_PATH } from "@/lib/router/portal/hotspot";
import { edgeSource } from "@/lib/router/equipment/inform/source";
import { afterIdentified, allowed, portalClient, secureHost } from "@/lib/router/portal/request";
import { finishPortalProof, identifyProven, startPortalProof } from "@/lib/router/portal/identify";
import { PortalRefusal, portalView, readTicket, termsDigest } from "@/lib/router/portal/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const WINDOW_MS = 10 * 60_000;

const json = (body: object, status = 200) =>
    NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
const refused = (problem: string, status = 400) => json({ problem }, status);

export async function POST(request: Request): Promise<Response> {
    const host = await secureHost(request.headers);
    if (!host || request.headers.get("origin") !== `https://${host}`)
        return new NextResponse(null, { status: 404 });
    const parsed = portalProofSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return refused("account");
    const input = parsed.data;
    try {
        const ticket = await readTicket(input.ticket);
        const view = ticket ? await portalView(ticket.r, ticket.n) : null;
        if (!ticket || !view) return refused("expired");
        const bind = `portal:${ticket.r}:${ticket.n}:${ticket.mac}`;
        const source = edgeSource(request.headers) ?? "unknown";
        if (input.op === "start") {
            const named = createHash("sha256").update(input.identifier.toLowerCase()).digest("hex");
            const fine =
                (await allowed(attemptLimits("account", source, ticket))) &&
                (await allowed([{ key: `portal:password:${named}`, limit: 8, windowMs: WINDOW_MS }]));
            if (!fine) return refused("limited", 429);
            return json(await startPortalProof(input.identifier, input.startLoginRequest, bind));
        }
        if (view.config.terms !== "" && !input.accept) return refused("terms");
        const userId = await finishPortalProof(input.loginId, input.finishLoginRequest, bind);
        if (!userId) return refused("credentials");
        const who = await identifyProven(userId, await portalClient(request.headers), ticket.r);
        const next = await afterIdentified(ticket, termsDigest(view.config.terms), who);
        if (next.kind === "refused") return refused(next.problem);
        if (next.kind === "grant") return json({ next: next.url });
        return json({
            next: `${SIGN_IN_PATH}?${new URLSearchParams({ t: input.ticket, w: next.sealed })}`
        });
    } catch (error) {
        if (error instanceof PortalRefusal) return refused(error.code);
        console.error("polaris: the portal proof could not answer:", error);
        return refused("router", 500);
    }
}
