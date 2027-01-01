/**
 * Source map uploads, at the addresses sentry-cli builds from
 * `SENTRY_URL=https://<host>/api/telemetry`. See lib/telemetry/upload-api.
 */

import { withKeyUsage } from "@/lib/api-usage/recorder";
import { handleUploadApi } from "@/lib/telemetry/upload-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path: string[] }> };

async function handle(request: Request, { params }: Context): Promise<Response> {
    const { path } = await params;
    return withKeyUsage(async (received: Request) => handleUploadApi(received, path))(request);
}

export { handle as GET, handle as POST, handle as PUT };
