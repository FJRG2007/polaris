/**
 * Where access points and switches managed by Polaris inform. The edge carries
 * `POST /inform` on port 80 here (lib/router/equipment/inform/edge.ts). No
 * session: a device has none. Everything it sends is checked before use, and
 * anything Polaris does not manage is answered 404, as a device expects.
 */

import { NextResponse } from "next/server";
import { lanSource } from "@/lib/router/equipment/inform/source";
import { MAX_PACKET_BYTES } from "@/lib/router/equipment/inform/packet";
import { handleInform, INFORM_MARKER } from "@/lib/router/equipment/inform/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEADERS = { [INFORM_MARKER]: "1", "cache-control": "no-store" };

/**
 * The address the edge saw: Traefik sets X-Real-Ip from the connection itself.
 * Null unless it is a device on the LAN - this path is also reachable through
 * the dashboard's public hostnames, and a device informs from the LAN only.
 * The refusal still carries the marker, so this server's own check, which
 * arrives from a container network, can tell the route reaches here.
 */
function lanSourceOf(request: Request): string | null {
    return lanSource(request.headers.get("x-real-ip"));
}

async function readCapped(request: Request): Promise<Buffer | null> {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MAX_PACKET_BYTES) return null;
    if (!request.body) return Buffer.alloc(0);
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_PACKET_BYTES) {
            await reader.cancel().catch(() => undefined);
            return null;
        }
        chunks.push(value);
    }
    return Buffer.concat(chunks);
}

export async function POST(request: Request): Promise<Response> {
    const source = lanSourceOf(request);
    if (!source) return new NextResponse(null, { status: 404, headers: HEADERS });
    const packet = await readCapped(request).catch(() => null);
    if (!packet) return new NextResponse(null, { status: 413, headers: HEADERS });
    try {
        const answer = await handleInform(packet, source);
        if (answer.status !== 200)
            return new NextResponse(null, { status: answer.status, headers: HEADERS });
        return new NextResponse(new Uint8Array(answer.body), {
            status: 200,
            headers: { ...HEADERS, "content-type": "application/x-binary" }
        });
    } catch (error) {
        console.error("polaris: an access point inform could not be answered:", error);
        return new NextResponse(null, { status: 500, headers: HEADERS });
    }
}
