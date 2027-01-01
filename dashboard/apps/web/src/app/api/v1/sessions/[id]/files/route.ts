/**
 * GET /api/v1/sessions/{id}/files?path= - what a folder on a session's machine
 * holds. DELETE removes a file or a folder with everything in it.
 */

import * as sdk from "@polaris/sdk";
import { answer } from "@/lib/agents/session-api-http";
import { listFolder, removePath } from "@/lib/agents/session-machine";
import { sessionMachineRoute } from "@/lib/agents/session-machine-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = sessionMachineRoute(async (context, session) => {
    const { path } = sdk.folderQuery.parse(Object.fromEntries(context.url.searchParams));
    return answer(await listFolder(session.id, path));
});

export const DELETE = sessionMachineRoute(async (context, session) => {
    const { path } = sdk.fileQuery.parse(Object.fromEntries(context.url.searchParams));
    await removePath(session.id, path);
    return answer({ removed: true });
});
