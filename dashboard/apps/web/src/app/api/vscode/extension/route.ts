/**
 * GET /api/vscode/extension - the editor extension, as a `.vsix`. Open like the
 * page that offers it: it holds no secret, only this instance's public address.
 */

import { downloadTicketHeaders } from "@/lib/download-ticket";
import { appBaseUrl } from "@/lib/domain-service";
import { servedExtension } from "@/lib/vscode/bundle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
    const served = await servedExtension(await appBaseUrl());
    if (!served) return Response.json({ error: "This Polaris has no editor extension to serve." }, { status: 404 });
    return new Response(new Uint8Array(served.bytes), {
        headers: {
            "content-type": "application/octet-stream",
            "content-disposition": `attachment; filename="polaris-${served.version}.vsix"`,
            "content-length": String(served.bytes.length),
            "x-content-type-options": "nosniff",
            "cache-control": "no-store",
            ...downloadTicketHeaders(request)
        }
    });
}
