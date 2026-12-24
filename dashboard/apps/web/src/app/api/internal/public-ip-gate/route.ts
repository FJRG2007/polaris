/**
 * The middleware's question about a request on the public address, answered
 * where the database is (lib/public-ip-access `decidePublicIpRequest`): the
 * middleware runs where Prisma cannot, and the policy, the access links and the
 * geo lookup all live there.
 *
 * Only the middleware may ask: the request carries `gateKey`, an HMAC of the
 * auth secret, compared in constant time. Anyone else gets a 404, so the route
 * is not an oracle for which addresses the rules let in.
 */

import { z } from "zod";
import { loadEnv } from "@polaris/config";
import { NextResponse } from "next/server";
import { decidePublicIpRequest } from "@/lib/public-ip-access";
import { gateKey, sameText, GATE_KEY_HEADER } from "@/lib/public-ip-access-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
    credential: z.string().trim().max(512).nullable(),
    accessToken: z.string().trim().max(512).nullable(),
    ip: z.string().trim().max(64).optional(),
    userAgent: z.string().trim().max(1024).optional()
});

export async function POST(request: Request): Promise<Response> {
    const secret = loadEnv().POLARIS_AUTH_SECRET;
    const key = request.headers.get(GATE_KEY_HEADER) ?? "";
    if (!secret || !sameText(key, await gateKey(secret))) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
    const verdict = await decidePublicIpRequest({
        credential: parsed.data.credential || null,
        accessToken: parsed.data.accessToken || null,
        ip: parsed.data.ip || undefined,
        userAgent: parsed.data.userAgent || undefined
    });
    return NextResponse.json(verdict, { headers: { "cache-control": "no-store" } });
}
