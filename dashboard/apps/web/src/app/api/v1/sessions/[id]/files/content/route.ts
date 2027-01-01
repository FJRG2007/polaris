/**
 * GET /api/v1/sessions/{id}/files/content?path= - a file's bytes. PUT writes
 * one, making the folders on the way; the body is the file as it is.
 */

import * as sdk from "@polaris/sdk";
import { sessionMachineRoute } from "@/lib/agents/session-machine-http";
import { answer, SessionApiRefusal } from "@/lib/agents/session-api-http";
import { openFile, UPLOAD_MOST_BYTES, writeFile } from "@/lib/agents/session-machine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = sessionMachineRoute(async (context, session) => {
    const { path } = sdk.fileQuery.parse(Object.fromEntries(context.url.searchParams));
    const file = await openFile(session.id, path);
    return new Response(file.body, {
        headers: {
            // Never a page: it is whatever the agent wrote, on this origin.
            "content-type": "application/octet-stream",
            "content-disposition": "attachment",
            "x-content-type-options": "nosniff",
            "content-length": String(file.size),
            "cache-control": "no-store"
        }
    });
});

export const PUT = sessionMachineRoute(async (context, session) => {
    const { path } = sdk.fileQuery.parse(Object.fromEntries(context.url.searchParams));
    const announced = context.request.headers.get("content-length");
    if (announced === null || !/^\d{1,15}$/.test(announced))
        // i18n-ignore: API status bodies read by programs, in English like the rest of the API
        throw new SessionApiRefusal(411, "Send the file's size as Content-Length.");
    const size = Number(announced);
    if (size > UPLOAD_MOST_BYTES)
        // i18n-ignore: as above
        throw new SessionApiRefusal(413, `A file can be ${UPLOAD_MOST_BYTES / 1024 / 1024} MB at most.`);
    return answer(await writeFile(session.id, path, context.request.body, size));
});
