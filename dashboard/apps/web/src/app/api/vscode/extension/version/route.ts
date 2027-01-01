/** GET /api/vscode/extension/version - which extension is served, and its digest. */

import { appBaseUrl } from "@/lib/domain-service";
import { servedExtension } from "@/lib/vscode/bundle";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
    const served = await servedExtension(await appBaseUrl());
    if (!served) return Response.json({ error: "This Polaris has no editor extension to serve." }, { status: 404 });
    return Response.json(
        { version: served.version, sha256: served.sha256 },
        { headers: { "cache-control": "no-store" } }
    );
}
