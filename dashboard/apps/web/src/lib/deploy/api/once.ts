/**
 * One change, however many times the request for it arrives.
 *
 * A script that never got its answer cannot tell whether the deploy started, and
 * sending it again used to start another. With an `Idempotency-Key` header the
 * second request is answered with what the first one was, for a day.
 *
 * Only what was carried out is remembered: a request that was refused or failed
 * can be corrected and sent again under the same key.
 */

import { canonicalApiPath } from "@/lib/api-addresses";
import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import { DeployApiRefusal } from "./refusal";
import { openText, sealText } from "@/lib/tls/managed-certificates";

const KEEP_MS = 24 * 60 * 60 * 1000;
/** A first request still open after this was cut by a restart. */
const LOST_AFTER_MS = 60 * 60 * 1000;
const MAX_KEY = 256;

export async function once(
    keyId: string,
    request: Request,
    work: () => Promise<Response>,
    now: number = Date.now()
): Promise<Response> {
    const sent = request.headers.get("idempotency-key")?.trim();
    if (!sent) return work();
    if (sent.length > MAX_KEY)
        throw new DeployApiRefusal(400, `Idempotency-Key: at most ${MAX_KEY} characters.`);
    const url = new URL(request.url);
    const name = createHash("sha256").update(sent).digest("hex");
    // One address for a route, so a retry through its other spelling is the same call.
    const target = `${request.method} ${canonicalApiPath(url.pathname)}${url.search}`;

    await prisma.apiKeyRequest.deleteMany({
        where: {
            keyId,
            OR: [
                { createdAt: { lt: new Date(now - KEEP_MS) } },
                { status: null, createdAt: { lt: new Date(now - LOST_AFTER_MS) } }
            ]
        }
    });
    // Whoever writes the row does the work; the unique index decides between two
    // that arrive together.
    const claimed = await prisma.apiKeyRequest.createMany({
        data: [{ keyId, name, target }],
        skipDuplicates: true
    });
    if (claimed.count === 0) return answered(keyId, name, target);

    const where = { keyId_name: { keyId, name } };
    let response: Response;
    try {
        response = await work();
    } catch (caught) {
        await prisma.apiKeyRequest.delete({ where }).catch(() => undefined);
        throw caught;
    }
    try {
        const body = JSON.stringify({
            type: response.headers.get("content-type"),
            text: await response.clone().text()
        });
        await prisma.apiKeyRequest.update({
            where,
            data: { status: response.status, answer: sealText(body) }
        });
    } catch (error) {
        // The change is made. Left open, so a repeat is told so instead of making it again.
        console.error("polaris: could not keep the answer to a repeatable request:", error);
    }
    return response;
}

async function answered(keyId: string, name: string, target: string): Promise<Response> {
    const first = await prisma.apiKeyRequest.findUnique({ where: { keyId_name: { keyId, name } } });
    if (first && first.target !== target)
        throw new DeployApiRefusal(422, "That Idempotency-Key was used for a different request.");
    const kept = openText(first?.answer ?? null);
    if (!first?.status || !kept)
        throw new DeployApiRefusal(409, "The first request with that Idempotency-Key is still being handled.");
    const { type, text } = JSON.parse(kept) as { type: string | null; text: string };
    return new Response(text || null, {
        status: first.status,
        headers: {
            ...(type ? { "content-type": type } : {}),
            "cache-control": "no-store",
            "idempotent-replayed": "true"
        }
    });
}
