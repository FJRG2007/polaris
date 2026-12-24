/**
 * The password gate of a port share, asked by the edge's `forwardAuth` for every
 * request to a password-protected share (see `share-routes.ts`). Answers 200 to let
 * the request through, or 401 with a Basic challenge, which Traefik passes to the
 * browser so it asks for the password. The share's id comes from the edge config,
 * never from a visitor.
 */

import { z } from "zod";
import { clientIp } from "@/lib/request-context";
import { checkShareGate } from "@/lib/deploy/wireguard/share-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

async function answer(
    request: Request,
    segment: { params: Promise<{ id: string }> }
): Promise<Response> {
    const id = z.string().uuid().safeParse((await segment.params).id);
    if (!id.success) return new Response(null, { status: 404, headers: NO_STORE });
    const verdict = await checkShareGate(
        id.data,
        request.headers.get("authorization"),
        (await clientIp()) ?? "unknown"
    );
    if (verdict === "open") return new Response(null, { status: 200, headers: NO_STORE });
    if (verdict === "slow")
        return new Response("Too many attempts. Try again in a minute.", {
            status: 429,
            headers: { ...NO_STORE, "retry-after": "60" }
        });
    return new Response("This address is protected by a password.", {
        status: 401,
        headers: { ...NO_STORE, "www-authenticate": 'Basic realm="Polaris share", charset="UTF-8"' }
    });
}

export const GET = answer;
export const POST = answer;
export const PUT = answer;
export const PATCH = answer;
export const DELETE = answer;
export const HEAD = answer;
export const OPTIONS = answer;
